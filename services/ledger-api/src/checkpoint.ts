import { scValToNative, xdr } from "@stellar/stellar-sdk";
import type { LedgerDb } from "./db.js";
import { fetchWithRateLimitRetry, horizonAmountStroops } from "./indexer.js";
import type { EntryKind } from "./types.js";

/**
 * Recorded checkpoint: seed ledger entries captured from Soroban RPC
 * getEvents while they were still inside the RPC retention window
 * (120,960 ledgers, ~7 days on stock Stellar RPC). After the seed
 * ledgers age out of getEvents (~2026-12-23 for this deployment), a
 * cold replay replays this checkpoint instead, cross-verifies every
 * entry against Horizon (which keeps effects/operations for the
 * testnet epoch; Horizon has no result_meta_xdr), then tails RPC
 * getEvents strictly after the checkpoint ledger (non-overlapping
 * cutover, so no ledger is ingested from both rails).
 *
 * This is recorded data, labelled as such. It is never presented as a
 * live RPC read: replay only counts as verified after the Horizon
 * cross-checks below pass and the combined sub-ledger reconciles
 * against the live vault snapshot() with delta 0.
 */
export interface CheckpointEntry {
  kind: EntryKind;
  customerId: string | null;
  amountStroops: string;
  ledgerSeq: number;
  txHash: string;
  /** Canonical RPC event.id ({toid}-{event_index}) at capture time. */
  eventId: string;
  dedupKey: string | null;
  rawEvent: unknown;
}

export interface Checkpoint {
  kind: "muxvault-recorded-checkpoint";
  version: 1;
  label: string;
  capturedAt: string;
  captureLedger: number;
  rpcOldestLedgerAtCapture: number;
  rpcRetentionWindowLedgers: number;
  deployLedger: number;
  checkpointLedger: number;
  vaultContractId: string;
  adapterContractId: string;
  tokenContractId: string;
  entries: CheckpointEntry[];
}

export interface ReplayPlan {
  mode: "live-rpc" | "checkpoint-horizon";
  /** First ledger for RPC getEvents, or null to skip the RPC tail. */
  rpcStartLedger: number | null;
  reason: string;
}

/**
 * Decide replay mode from the RPC retention floor. Inside the window:
 * full live RPC replay from deployLedger-10 as before. Expired (or
 * forced): replay the checkpoint, then tail RPC from
 * max(checkpointLedger+1, oldestLedger+10); skip the tail if that is
 * past the latest ledger. The +10 buffer avoids boundary rejections
 * as the rolling window advances during pagination.
 */
/** Safety margin above the RPC retention floor for the tail scan. */
export const RETENTION_MARGIN_LEDGERS = 60;

export function planReplay(opts: {
  deployLedger: number;
  checkpointLedger: number;
  oldestLedger: number;
  latestLedger: number;
  forceExpired?: boolean;
}): ReplayPlan {
  const liveStart = Math.max(1, opts.deployLedger - 10);
  if (!opts.forceExpired && liveStart >= opts.oldestLedger) {
    return {
      mode: "live-rpc",
      rpcStartLedger: liveStart,
      reason: `deploy start ${liveStart} >= RPC oldest ${opts.oldestLedger} (inside retention window)`,
    };
  }
  // The retention floor advances about one ledger every 5s while the
  // checkpoint is being verified, so start a few minutes above it.
  const tailStart = Math.max(opts.checkpointLedger + 1, opts.oldestLedger + RETENTION_MARGIN_LEDGERS);
  return {
    mode: "checkpoint-horizon",
    rpcStartLedger: tailStart <= opts.latestLedger ? tailStart : null,
    reason: opts.forceExpired
      ? `forced expired-path verification (deploy start ${liveStart}, RPC oldest ${opts.oldestLedger})`
      : `deploy start ${liveStart} < RPC oldest ${opts.oldestLedger} ` +
        `(seed aged out of getEvents retention)`,
  };
}

/** Insert checkpoint entries into a fresh sub-ledger. Idempotent. */
export function replayCheckpoint(
  db: LedgerDb,
  checkpoint: Checkpoint,
): { inserted: number; duplicates: number } {
  let inserted = 0;
  let duplicates = 0;
  for (const entry of checkpoint.entries) {
    const result = db.insertEntry({
      idempotencyKey: `checkpoint:${entry.eventId}`,
      dedupKey: entry.dedupKey,
      rail: "checkpoint",
      kind: entry.kind,
      customerId: entry.customerId === null ? null : BigInt(entry.customerId),
      amountStroops: BigInt(entry.amountStroops),
      ledgerSeq: entry.ledgerSeq,
      txHash: entry.txHash,
      rawEvent: entry.rawEvent,
    });
    if (result.inserted) inserted++;
    else duplicates++;
  }
  return { inserted, duplicates };
}

export interface CheckpointVerifyResult {
  entry: CheckpointEntry;
  ok: boolean;
  detail: string;
}

type FetchFn = typeof fetch;

/** Expected top-level invocation per non-deposit entry kind. Parameter
 *  verification holds for direct top-level invocations like the seed
 *  proof, not nested sub-contract calls. */
function expectedInvocation(
  entry: CheckpointEntry,
  vaultContractId: string,
  adapterContractId: string,
): { contract: string; fn: string; customerId: string | null } | null {
  switch (entry.kind) {
    case "payout":
      return { contract: vaultContractId, fn: "payout", customerId: entry.customerId };
    case "sweep":
      return { contract: vaultContractId, fn: "sweep_to_yield", customerId: null };
    case "recall":
      return { contract: vaultContractId, fn: "recall_from_yield", customerId: null };
    case "yield":
      // treasury-funded SIMULATED yield, not market yield
      return { contract: adapterContractId, fn: "accrue_yield", customerId: null };
    default:
      return null;
  }
}

function decodeParam(param: { type?: string; value?: string }): unknown {
  if (!param.value) return null;
  try {
    return scValToNative(xdr.ScVal.fromXdr(param.value, "base64"));
  } catch {
    return null;
  }
}

/**
 * Cross-verify every checkpoint entry against live Horizon:
 * - deposit/unattributed: /transactions/{hash}/effects must contain a
 *   contract_credited to the vault with matching contract_muxed_id
 *   and amount.
 * - payout/sweep/recall/yield: /transactions/{hash}/operations must
 *   contain a successful invoke_host_function whose parameters decode
 *   to [contract, function, (customer_id), ..., amount] matching the
 *   entry. Amount is the last parameter in all four signatures.
 */
export async function verifyCheckpointAgainstHorizon(
  checkpoint: Checkpoint,
  opts: { horizonUrl: string; fetchFn?: FetchFn; paceMs?: number; sleepFn?: (ms: number) => Promise<void> },
): Promise<CheckpointVerifyResult[]> {
  const fetchFn = opts.fetchFn ?? fetch;
  const results: CheckpointVerifyResult[] = [];
  const pace = opts.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const entry of checkpoint.entries) {
    if (results.length && (opts.paceMs ?? 0) > 0) await pace(opts.paceMs!);
    const amount = BigInt(entry.amountStroops);
    if (entry.kind === "deposit" || entry.kind === "unattributed") {
      const res = await fetchWithRateLimitRetry(fetchFn,
        `${opts.horizonUrl}/transactions/${entry.txHash}/effects?limit=200`,
        undefined, opts.sleepFn);
      if (!res.ok) {
        results.push({ entry, ok: false, detail: `Horizon effects HTTP ${res.status}` });
        continue;
      }
      const body = (await res.json()) as {
        _embedded?: { records?: Record<string, unknown>[] };
      };
      const match = (body._embedded?.records ?? []).find((effect) => {
        if (effect.type !== "contract_credited") return false;
        if (effect.contract !== checkpoint.vaultContractId) return false;
        const muxed =
          effect.contract_muxed_id === undefined || effect.contract_muxed_id === null
            ? null
            : String(effect.contract_muxed_id);
        if (muxed !== entry.customerId) return false;
        try {
          return horizonAmountStroops(effect) === amount;
        } catch {
          return false;
        }
      });
      results.push({
        entry,
        ok: Boolean(match),
        detail: match
          ? `Horizon contract_credited muxed_id=${entry.customerId ?? "none"} amount=${amount} stroops`
          : "no matching Horizon contract_credited effect",
      });
      continue;
    }

    const expected = expectedInvocation(
      entry,
      checkpoint.vaultContractId,
      checkpoint.adapterContractId,
    );
    if (!expected) {
      results.push({ entry, ok: false, detail: `no Horizon verification rule for ${entry.kind}` });
      continue;
    }
    const res = await fetchWithRateLimitRetry(fetchFn,
      `${opts.horizonUrl}/transactions/${entry.txHash}/operations?limit=200`,
      undefined, opts.sleepFn);
    if (!res.ok) {
      results.push({ entry, ok: false, detail: `Horizon operations HTTP ${res.status}` });
      continue;
    }
    const body = (await res.json()) as {
      _embedded?: {
        records?: {
          type?: string;
          transaction_successful?: boolean;
          parameters?: { type?: string; value?: string }[];
        }[];
      };
    };
    const match = (body._embedded?.records ?? []).find((op) => {
      if (op.type !== "invoke_host_function" || op.transaction_successful !== true) return false;
      const params = (op.parameters ?? []).map(decodeParam);
      if (String(params[0]) !== expected.contract) return false;
      if (String(params[1]) !== expected.fn) return false;
      if (expected.customerId !== null && String(params[2]) !== expected.customerId) return false;
      return BigInt(String(params[params.length - 1])) === amount;
    });
    results.push({
      entry,
      ok: Boolean(match),
      detail: match
        ? `Horizon invoke_host_function ${expected.fn} amount=${amount} stroops successful`
        : `no matching Horizon ${expected.fn} operation`,
    });
  }
  return results;
}
