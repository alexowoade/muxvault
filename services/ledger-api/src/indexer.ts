import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { decodeRpcSacTransferEvent, type RpcEventLike } from "@muxvault/cap84-kit";
import type { LedgerDb } from "./db.js";
import type { EntryKind, InsertResult, LedgerEntry } from "./types.js";

export interface IndexerConfig {
  vaultContractId: string;
  tokenContractId: string;
  adapterContractId?: string | null;
  rpcUrl?: string | null;
  horizonUrl?: string | null;
  startLedger?: number | null;
  pollIntervalMs?: number;
}

export interface IngestSummary {
  inserted: LedgerEntry[];
  duplicates: number;
  skipped: number;
}

type FetchFn = typeof fetch;

/**
 * Cross-rail dedup key for deposits: same tx + amount + customer seen via
 * RPC SAC transfer event and via Horizon contract_credited counts once.
 * LIMIT: two genuinely distinct deposits in one transaction with the same
 * amount to the same customer would collide and count once. Accepted for
 * this demo scope; documented in README.
 */
export function depositDedupKey(txHash: string, amount: bigint, customerId: bigint | null): string {
  return `xrail:${txHash}:${amount.toString()}:${customerId?.toString() ?? "unattributed"}`;
}

function topicSymbol(v: unknown): string | null {
  try {
    const val = typeof v === "string" ? xdr.ScVal.fromXdr(v, "base64") : (v as xdr.ScVal);
    return val.type === "scvSymbol" ? val.sym.toString() : null;
  } catch {
    return null;
  }
}

function toScVal(v: unknown): xdr.ScVal {
  if (typeof v === "string") return xdr.ScVal.fromXdr(v, "base64");
  return v as xdr.ScVal;
}

/** Amount from a #[contractevent] data value: map with `amount`, or i128. */
function eventAmount(data: unknown): bigint {
  const val = toScVal(data);
  if (val.type === "scvI128") return BigInt(scValToNative(val));
  if (val.type === "scvMap") {
    for (const entry of val.map ?? []) {
      const key = entry.key.type === "scvSymbol" ? entry.key.sym.toString() : "";
      if (key === "amount") return BigInt(scValToNative(entry.val));
    }
  }
  throw new Error(`contract event data has no amount: ${val.type}`);
}

export class Indexer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  onEntry: ((entry: LedgerEntry) => void) | null = null;

  constructor(
    private db: LedgerDb,
    private config: IndexerConfig,
    private fetchFn: FetchFn = fetch,
  ) {}

  // ---- RPC rail ----

  /**
   * Ingest one RPC getEvents event. Sources of truth, to avoid double
   * counting the same token movement:
   * - SAC transfer to vault  -> deposit / unattributed (CAP-84 attribution)
   * - vault Payout event     -> payout debit (carries customer_id)
   * - vault Sweep/Recall     -> sweep/recall (internal moves)
   * - adapter sim_yield      -> yield (treasury-funded simulated yield)
   * SAC transfers OUT of the vault (payout/sweep legs) are skipped: the
   * vault/adapter events above already record those movements.
   */
  ingestRpcEvent(event: RpcEventLike & { id?: string }, indexInBatch = 0): InsertResult | "skipped" {
    const txHash = event.txHash ?? null;
    const eventId = event.id ?? `${txHash ?? "notx"}:${indexInBatch}`;
    const idempotencyKey = `rpc:${eventId}`;
    const topics = event.topic ?? event.topics ?? [];
    const name = topics.length ? topicSymbol(topics[0]) : null;
    const raw = event;

    if (event.contractId === this.config.tokenContractId && name === "transfer") {
      let decoded;
      try {
        decoded = decodeRpcSacTransferEvent(event, this.config.vaultContractId);
      } catch {
        return "skipped"; // one malformed/foreign SAC event must not kill indexing
      }
      if (decoded.kind === "deposit" && decoded.toMuxedId !== null) {
        return this.record({
          idempotencyKey,
          dedupKey: txHash ? depositDedupKey(txHash, decoded.amount, decoded.toMuxedId) : null,
          rail: "rpc",
          kind: "deposit",
          customerId: decoded.toMuxedId,
          amountStroops: decoded.amount,
          ledgerSeq: decoded.ledger ?? null,
          txHash,
          rawEvent: raw,
        });
      }
      if (
        this.config.adapterContractId &&
        decoded.from === this.config.adapterContractId &&
        decoded.to === this.config.vaultContractId
      ) {
        return "skipped"; // recall leg adapter->vault only; vault Recall event records it
      }
      if (decoded.kind === "deposit_unattributed") {
        return this.record({
          idempotencyKey,
          dedupKey: txHash ? depositDedupKey(txHash, decoded.amount, null) : null,
          rail: "rpc",
          kind: "unattributed",
          customerId: null,
          amountStroops: decoded.amount,
          ledgerSeq: decoded.ledger ?? null,
          txHash,
          rawEvent: raw,
        });
      }
      return "skipped"; // payout/sweep/recall SAC leg; vault event records it
    }

    if (event.contractId === this.config.vaultContractId && name) {
      const data = event.value ?? event.data;
      if (name === "payout") {
        // Payout { #[topic] customer_id, to, amount }
        const customerId = BigInt(scValToNative(toScVal(topics[1])));
        return this.record({
          idempotencyKey, rail: "rpc", kind: "payout", customerId,
          amountStroops: eventAmount(data), ledgerSeq: event.ledger ?? null, txHash, rawEvent: raw,
        });
      }
      if (name === "sweep" || name === "recall") {
        return this.record({
          idempotencyKey, rail: "rpc", kind: name, customerId: null,
          amountStroops: eventAmount(data), ledgerSeq: event.ledger ?? null, txHash, rawEvent: raw,
        });
      }
      return "skipped";
    }

    if (this.config.adapterContractId && event.contractId === this.config.adapterContractId && name === "sim_yield") {
      const data = event.value ?? event.data;
      return this.record({
        idempotencyKey, rail: "rpc", kind: "yield", customerId: null,
        amountStroops: eventAmount(data), ledgerSeq: event.ledger ?? null, txHash, rawEvent: raw,
      });
    }

    return "skipped";
  }

  ingestRpcEvents(events: (RpcEventLike & { id?: string })[]): IngestSummary {
    const summary: IngestSummary = { inserted: [], duplicates: 0, skipped: 0 };
    events.forEach((event, i) => {
      const result = this.ingestRpcEvent(event, i);
      if (result === "skipped") summary.skipped++;
      else if (result.inserted) summary.inserted.push(result.entry);
      else summary.duplicates++;
    });
    return summary;
  }

  async pollRpcOnce(): Promise<IngestSummary> {
    if (!this.config.rpcUrl) throw new Error("RPC_URL not configured");
    const { cursor, lastLedger } = this.db.getCursor("rpc");
    const contractIds = [this.config.tokenContractId, this.config.vaultContractId];
    if (this.config.adapterContractId) contractIds.push(this.config.adapterContractId);
    const params: Record<string, unknown> = {
      filters: [{ type: "contract", contractIds }],
      pagination: { limit: 200, ...(cursor ? { cursor } : {}) },
    };
    if (!cursor) {
      params.startLedger = this.config.startLedger ?? lastLedger ?? 1;
    }
    const res = await this.fetchFn(this.config.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getEvents", params }),
    });
    if (!res.ok) throw new Error(`RPC getEvents HTTP ${res.status}`);
    const body = (await res.json()) as {
      result?: { events?: (RpcEventLike & { id?: string })[]; cursor?: string; latestLedger?: number };
      error?: { message?: string };
    };
    if (body.error) throw new Error(`RPC getEvents error: ${body.error.message ?? "unknown"}`);
    const events = body.result?.events ?? [];
    const summary = this.ingestRpcEvents(events);
    const maxLedger = events.reduce((m, e) => Math.max(m, e.ledger ?? 0), lastLedger ?? 0);
    this.db.setCursor("rpc", body.result?.cursor ?? cursor, maxLedger || null);
    return summary;
  }

  // ---- Horizon rail ----

  /** Parse one Horizon contract_credited effect (tolerant field names:
   *  raw Horizon JSON and SDK-shaped records both accepted). */
  ingestHorizonEffect(effect: Record<string, unknown>): InsertResult | "skipped" {
    if (effect.type !== "contract_credited") return "skipped";
    const contract = (effect.contract ?? effect.contract_id) as string | undefined;
    if (contract !== this.config.vaultContractId) return "skipped";
    const muxedRaw = effect.contract_muxed_id ?? effect.contractMuxedId ?? effect.muxed_id;
    const customerId = muxedRaw === undefined || muxedRaw === null ? null : BigInt(String(muxedRaw));
    const amount = horizonAmountStroops(effect);
    const txHash = (effect.transaction_hash ?? effect.txHash ?? null) as string | null;
    const paging = (effect.paging_token ?? effect.id ?? `${txHash}:0`) as string;
    const kind: EntryKind = customerId !== null ? "deposit" : "unattributed";
    return this.record({
      idempotencyKey: `horizon:${paging}`,
      dedupKey: txHash ? depositDedupKey(txHash, amount, customerId) : null,
      rail: "horizon",
      kind,
      customerId,
      amountStroops: amount,
      ledgerSeq: typeof effect.ledger === "number" ? effect.ledger : null,
      txHash,
      rawEvent: effect,
    });
  }

  ingestHorizonEffects(effects: Record<string, unknown>[]): IngestSummary {
    const summary: IngestSummary = { inserted: [], duplicates: 0, skipped: 0 };
    for (const effect of effects) {
      const result = this.ingestHorizonEffect(effect);
      if (result === "skipped") summary.skipped++;
      else if (result.inserted) summary.inserted.push(result.entry);
      else summary.duplicates++;
    }
    return summary;
  }

  async pollHorizonOnce(): Promise<IngestSummary> {
    if (!this.config.horizonUrl) throw new Error("HORIZON_URL not configured");
    const { cursor } = this.db.getCursor("horizon");
    const url = new URL("/effects", this.config.horizonUrl);
    url.searchParams.set("order", "asc");
    url.searchParams.set("limit", "200");
    if (cursor) url.searchParams.set("cursor", cursor);
    const res = await this.fetchFn(url.toString());
    if (!res.ok) throw new Error(`Horizon effects HTTP ${res.status}`);
    const body = (await res.json()) as {
      _embedded?: { records?: Record<string, unknown>[] };
    };
    const records = body._embedded?.records ?? [];
    const summary = this.ingestHorizonEffects(records);
    const last = records[records.length - 1];
    if (last?.paging_token) {
      this.db.setCursor("horizon", String(last.paging_token), null);
    }
    return summary;
  }

  // ---- polling loop ----

  start(): void {
    this.stopped = false;
    let backoffMs = 1000;
    const tick = async (): Promise<void> => {
      if (this.stopped) return;
      try {
        if (this.config.rpcUrl) await this.pollRpcOnce();
        if (this.config.horizonUrl) await this.pollHorizonOnce();
        backoffMs = 1000;
        this.timer = setTimeout(tick, this.config.pollIntervalMs ?? 5000);
      } catch (err) {
        console.error("indexer poll failed:", err instanceof Error ? err.message : err);
        this.timer = setTimeout(tick, backoffMs);
        backoffMs = Math.min(backoffMs * 2, 60_000);
      }
    };
    void tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private record(entry: Parameters<LedgerDb["insertEntry"]>[0]): InsertResult {
    const result = this.db.insertEntry(entry);
    if (result.inserted && this.onEntry) this.onEntry(result.entry);
    return result;
  }
}

/** Horizon amounts are decimal strings (7 places); amount_stroops wins. */
export function horizonAmountStroops(effect: Record<string, unknown>): bigint {
  if (effect.amount_stroops !== undefined) return BigInt(String(effect.amount_stroops));
  const raw = String(effect.amount ?? "");
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(raw);
  if (!match) throw new Error(`unparseable Horizon amount: ${raw}`);
  const whole = BigInt(match[1]!) * 10_000_000n;
  const frac = BigInt((match[2] ?? "").padEnd(7, "0") || "0");
  return whole + frac;
}
