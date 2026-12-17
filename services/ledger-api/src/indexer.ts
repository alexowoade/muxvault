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
  /** Injectable sleep for rate-limit backoff (tests); default real timer. */
  rpcRetrySleep?: (ms: number) => Promise<void>;
}

export interface IngestSummary {
  inserted: LedgerEntry[];
  duplicates: number;
  skipped: number;
}

type FetchFn = typeof fetch;

/** Public testnet RPC throttling: HTTP 429, or JSON-RPC -32001
 *  "processing limit" after burst traffic. Retry at most 3 times with
 *  2s -> 4s -> 8s backoff; every other response/error passes through
 *  unchanged so real failures stay loud. */
export const RPC_RATE_LIMIT_RETRY_DELAYS_MS = [2000, 4000, 8000] as const;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRateLimitMessage(message: string): boolean {
  return /429|rate.?limit|processing limit|too many requests/i.test(message);
}

export async function fetchWithRateLimitRetry(
  fetchFn: FetchFn,
  url: string,
  init?: RequestInit,
  sleepFn: (ms: number) => Promise<void> = defaultSleep,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchFn(url, init);
    let limited = res.status === 429;
    if (!limited && typeof res.clone === "function") {
      try {
        const body = (await res.clone().json()) as {
          error?: { code?: number; message?: string };
        };
        limited =
          body.error?.code === -32001 ||
          (body.error?.message ? isRateLimitMessage(body.error.message) : false);
      } catch { /* non-JSON body: not a rate-limit signal */ }
    }
    if (!limited || attempt >= RPC_RATE_LIMIT_RETRY_DELAYS_MS.length) return res;
    const delay = RPC_RATE_LIMIT_RETRY_DELAYS_MS[attempt]!;
    console.warn(`RPC rate-limited (HTTP ${res.status}); retry ${attempt + 1}/3 in ${delay}ms`);
    await sleepFn(delay);
  }
}

/**
 * Cross-rail dedup key for SAC credits to the vault.
 *
 * Canonical form: `sac-credit:{op_toid}:{ordinal}` where op_toid is the
 * 64-bit operation TOID in the RPC event.id prefix (`{toid}-{event_index}`).
 * Horizon effect id/paging_token prefix is op_toid + 1 (verified live
 * 2026-12-16: deposit RPC event 0026949562572816384-0000000000 vs Horizon
 * effect 0026949562572816385-0000000002), so the Horizon rail subtracts 1
 * before keying. Ordinal is the 0-based count of
 * credits TO THE VAULT within that operation in emission order. The
 * suffixes do NOT match across rails (one SAC transfer is one RPC
 * contract event but two Horizon effects), so the suffix is never used.
 * Horizon derives contract_credited effects by walking the operation's
 * SAC events in order, so the k-th vault credit matches across rails
 * even when two transfers in one operation carry identical
 * (amount, customerId) — the old `xrail:txHash:amount:customerId` key
 * collided there and counted them once.
 *
 * Fallback: ids without a numeric TOID prefix (unit-test fixtures)
 * keep the legacy xrail key so synthetic dual-rail tests still dedup.
 */
export function sacCreditDedupKey(opToId: string, ordinal: number): string {
  return `sac-credit:${opToId}:${ordinal}`;
}

/** Operation TOID prefix of an RPC event.id / Horizon paging_token. */
export function parseOpToId(id: string | null | undefined): string | null {
  if (!id) return null;
  const match = /^0*(\d+)-\d+$/.exec(id);
  if (!match) return null;
  return BigInt(match[1]!).toString();
}

export function depositDedupKey(txHash: string, amount: bigint, customerId: bigint | null): string {
  return `xrail:${txHash}:${amount.toString()}:${customerId?.toString() ?? "unattributed"}`;
}

/** RPC getEvents start ledger has aged out of the retention window.
 *  Thrown instead of silently ingesting partial history; callers must
 *  replay a recorded checkpoint (see checkpoint.ts) and tail after it. */
export class RetentionWindowError extends Error {
  constructor(
    readonly startLedger: number,
    readonly oldestLedger: number,
    readonly latestLedger: number,
  ) {
    super(
      `RPC getEvents startLedger ${startLedger} is below oldest retained ledger ` +
        `${oldestLedger} (latest ${latestLedger}); replay a recorded checkpoint ` +
        `and tail strictly after it instead of ingesting partial history`,
    );
    this.name = "RetentionWindowError";
  }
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
  /** Per-rail vault-credit ordinal counters keyed by operation TOID.
   *  Separate per rail so the k-th credit in an operation gets the same
   *  sac-credit dedup key on either rail. Replay of the same event is
   *  still caught first by its rail idempotency key. */
  private rpcCreditOrdinals = new Map<string, number>();
  private horizonCreditOrdinals = new Map<string, number>();

  private creditDedupKey(
    rail: "rpc" | "horizon",
    eventOrPagingId: string | null | undefined,
    txHash: string | null,
    amount: bigint,
    customerId: bigint | null,
  ): string | null {
    const rawOpToId = parseOpToId(eventOrPagingId);
    // Horizon paging-token prefix is operation TOID + 1; RPC is exact.
    const opToId =
      rawOpToId === null ? null : rail === "horizon" ? (BigInt(rawOpToId) - 1n).toString() : rawOpToId;
    if (opToId !== null) {
      const counters = rail === "rpc" ? this.rpcCreditOrdinals : this.horizonCreditOrdinals;
      const ordinal = counters.get(opToId) ?? 0;
      counters.set(opToId, ordinal + 1);
      return sacCreditDedupKey(opToId, ordinal);
    }
    return txHash ? depositDedupKey(txHash, amount, customerId) : null;
  }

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
          dedupKey: this.creditDedupKey("rpc", event.id, txHash, decoded.amount, decoded.toMuxedId),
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
          dedupKey: this.creditDedupKey("rpc", event.id, txHash, decoded.amount, null),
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

  /** RPC getHealth: retention floor (oldestLedger) and latest ledger. */
  async rpcHealth(): Promise<{
    oldestLedger: number;
    latestLedger: number;
    ledgerRetentionWindow: number | null;
  }> {
    if (!this.config.rpcUrl) throw new Error("RPC_URL not configured");
    const res = await fetchWithRateLimitRetry(this.fetchFn, this.config.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
    }, this.config.rpcRetrySleep);
    if (!res.ok) throw new Error(`RPC getHealth HTTP ${res.status}`);
    const body = (await res.json()) as {
      result?: { oldestLedger?: number; latestLedger?: number; ledgerRetentionWindow?: number };
      error?: { message?: string };
    };
    if (body.error || body.result?.oldestLedger === undefined) {
      throw new Error(`RPC getHealth error: ${body.error?.message ?? "no oldestLedger"}`);
    }
    return {
      oldestLedger: body.result.oldestLedger,
      latestLedger: body.result.latestLedger ?? body.result.oldestLedger,
      ledgerRetentionWindow: body.result.ledgerRetentionWindow ?? null,
    };
  }

  async pollRpcOnce(): Promise<IngestSummary> {
    if (!this.config.rpcUrl) throw new Error("RPC_URL not configured");
    const { cursor, lastLedger } = this.db.getCursor("rpc");
    if (!cursor) {
      // Retention floor check: never start getEvents below the oldest
      // retained ledger (RPC errors there, and clamping would silently
      // drop history). Caller replays a checkpoint and tails after it.
      const startLedger = this.config.startLedger ?? lastLedger ?? 1;
      const health = await this.rpcHealth();
      if (startLedger < health.oldestLedger) {
        throw new RetentionWindowError(startLedger, health.oldestLedger, health.latestLedger);
      }
    }
    const contractIds = [this.config.tokenContractId, this.config.vaultContractId];
    if (this.config.adapterContractId) contractIds.push(this.config.adapterContractId);
    const params: Record<string, unknown> = {
      filters: [{ type: "contract", contractIds }],
      pagination: { limit: 200, ...(cursor ? { cursor } : {}) },
    };
    if (!cursor) {
      params.startLedger = this.config.startLedger ?? lastLedger ?? 1;
    }
    const res = await fetchWithRateLimitRetry(this.fetchFn, this.config.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getEvents", params }),
    }, this.config.rpcRetrySleep);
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
      dedupKey: this.creditDedupKey("horizon", paging, txHash, amount, customerId),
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
    const res = await fetchWithRateLimitRetry(this.fetchFn, url.toString(), undefined, this.config.rpcRetrySleep);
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
