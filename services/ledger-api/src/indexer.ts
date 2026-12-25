import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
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
  /** RPC rail: every ledger up to and including this one has been scanned. */
  scannedThrough?: number | null;
  /** RPC rail: latest ledger the RPC node reported for this poll. */
  latestLedger?: number | null;
}

/** Outcome of a full RPC scan up to the ledger that was latest at start. */
export interface RpcSyncResult {
  inserted: number;
  duplicates: number;
  skipped: number;
  polls: number;
  scannedThrough: number;
  targetLedger: number;
}

/** Ledgers per getEvents request. Unbounded requests scan 10,000 ledgers
 *  and hit the public RPC "processing limit" (-32001), and 5,000 still
 *  does at times; 2,500 took about 1.7s when measured on 2026-12-25. */
export const RPC_SCAN_CHUNK_LEDGERS = 2500;

type FetchFn = typeof fetch;

// Node gives each resolved address 250 ms to connect by default. On links
// with ~250 ms or more to the US-hosted testnet endpoints that fails at
// random with ETIMEDOUT, so allow a realistic connect time process-wide.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

/** Public testnet RPC throttling: HTTP 429, or JSON-RPC -32001
 *  "processing limit" after burst traffic. Dropped connections (fetch
 *  rejects before any response) are retried the same way: at most 3 times
 *  with 2s -> 4s -> 8s backoff. Every other response/error passes through
 *  unchanged so real failures stay loud. */
export const RPC_RATE_LIMIT_RETRY_DELAYS_MS = [2000, 4000, 8000] as const;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRateLimitMessage(message: string): boolean {
  return /429|rate.?limit|processing limit|too many requests/i.test(message);
}

/** Connection-level failure (no response received), safe to retry for the
 *  read-only calls in this repo. Walks `cause`, where undici puts the code. */
export function isTransientNetworkError(err: unknown): boolean {
  const pattern =
    /fetch failed|network error|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EPIPE|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET)/i;
  for (let e: unknown = err, depth = 0; e && depth < 5; depth++) {
    const { message, code, cause } = e as { message?: unknown; code?: unknown; cause?: unknown };
    if (pattern.test(`${String(code ?? "")} ${String(message ?? "")}`)) return true;
    e = cause;
  }
  return false;
}

export async function fetchWithRateLimitRetry(
  fetchFn: FetchFn,
  url: string,
  init?: RequestInit,
  sleepFn: (ms: number) => Promise<void> = defaultSleep,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(url, init);
    } catch (err) {
      if (!isTransientNetworkError(err) || attempt >= RPC_RATE_LIMIT_RETRY_DELAYS_MS.length) throw err;
      const delay = RPC_RATE_LIMIT_RETRY_DELAYS_MS[attempt]!;
      console.warn(`connection failed (${new URL(url).host}); retry ${attempt + 1}/3 in ${delay}ms`);
      await sleepFn(delay);
      continue;
    }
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

/** Ledger sequence of an RPC getEvents cursor (`{toid}-{index}`; the TOID
 *  keeps the ledger in its high 32 bits). */
export function cursorLedger(cursor: string | null | undefined): number | null {
  const toid = parseOpToId(cursor);
  return toid === null ? null : Number(BigInt(toid) >> 32n);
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

  /**
   * Server-side getEvents filters: SAC transfers whose recipient is the
   * vault, plus every event of the vault and adapter contracts. The native
   * XLM SAC emits dozens of events per ledger network-wide; without the
   * recipient topic, one 200-event page covers only ~4 ledgers. SAC
   * transfers OUT of the vault are not needed (see ingestRpcEvent).
   */
  private rpcFilters(): Record<string, unknown>[] {
    const own = [this.config.vaultContractId];
    if (this.config.adapterContractId) own.push(this.config.adapterContractId);
    return [
      {
        type: "contract",
        contractIds: [this.config.tokenContractId],
        topics: [[
          xdr.ScVal.scvSymbol("transfer").toXdr("base64"),
          "*",
          new Address(this.config.vaultContractId).toScVal().toXdr("base64"),
          "*",
        ]],
      },
      { type: "contract", contractIds: own },
    ];
  }

  /**
   * Scan one bounded ledger chunk (or, when a chunk overflowed one page,
   * its next page). An EMPTY result does not mean the scan has caught up:
   * compare `scannedThrough` with `latestLedger`, or use syncRpcToLatest().
   * Persisted state: cursor = null and lastLedger = last fully scanned
   * ledger between chunks; cursor set only in the middle of a chunk.
   */
  async pollRpcOnce(): Promise<IngestSummary> {
    if (!this.config.rpcUrl) throw new Error("RPC_URL not configured");
    const { cursor, lastLedger } = this.db.getCursor("rpc");
    const limit = 1000;
    const params: Record<string, unknown> = { filters: this.rpcFilters() };
    let chunkEnd: number | null = null;
    if (cursor) {
      params.pagination = { limit, cursor };
    } else {
      const health = await this.rpcHealth();
      const startLedger = lastLedger !== null ? lastLedger + 1 : (this.config.startLedger ?? 1);
      if (startLedger > health.latestLedger) {
        return {
          inserted: [], duplicates: 0, skipped: 0,
          scannedThrough: lastLedger, latestLedger: health.latestLedger,
        };
      }
      // Retention floor check: never start getEvents below the oldest
      // retained ledger (RPC errors there, and clamping would silently
      // drop history). Caller replays a checkpoint and tails after it.
      if (startLedger < health.oldestLedger) {
        throw new RetentionWindowError(startLedger, health.oldestLedger, health.latestLedger);
      }
      chunkEnd = Math.min(startLedger + RPC_SCAN_CHUNK_LEDGERS - 1, health.latestLedger);
      params.startLedger = startLedger;
      params.endLedger = chunkEnd + 1; // exclusive
      params.pagination = { limit };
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
    if (!body.result) throw new Error("RPC getEvents returned no result");
    const events = body.result.events ?? [];
    const nextCursor = body.result.cursor ?? null;
    const latestLedger = body.result.latestLedger ?? null;
    const summary = this.ingestRpcEvents(events);

    if (events.length >= limit) {
      // Page is full: the rest of this range is still unread.
      if (!nextCursor) throw new Error("RPC getEvents returned a full page without a cursor");
      this.db.setCursor("rpc", nextCursor, lastLedger);
      return { ...summary, scannedThrough: lastLedger, latestLedger };
    }
    // Page is not full: everything the request covered has been read. For
    // a cursor request the covered end is the cursor's own ledger (TOID
    // high 32 bits); if that is unreadable, keep the cursor and carry on.
    const scannedThrough = chunkEnd ?? cursorLedger(nextCursor);
    if (scannedThrough === null) {
      this.db.setCursor("rpc", nextCursor ?? cursor, lastLedger);
      return { ...summary, scannedThrough: lastLedger, latestLedger };
    }
    this.db.setCursor("rpc", null, scannedThrough);
    return { ...summary, scannedThrough, latestLedger };
  }

  /**
   * Poll until every ledger up to the one that was latest at the start has
   * been scanned. Throws if that is not reached within `maxPolls`, so a
   * partial scan can never be reported as a complete one.
   */
  async syncRpcToLatest(opts: { maxPolls?: number; paceMs?: number } = {}): Promise<RpcSyncResult> {
    const maxPolls = opts.maxPolls ?? 100;
    const targetLedger = (await this.rpcHealth()).latestLedger;
    const total = { inserted: 0, duplicates: 0, skipped: 0 };
    let scannedThrough = 0;
    for (let polls = 1; polls <= maxPolls; polls++) {
      const summary = await this.pollRpcOnce();
      total.inserted += summary.inserted.length;
      total.duplicates += summary.duplicates;
      total.skipped += summary.skipped;
      scannedThrough = summary.scannedThrough ?? scannedThrough;
      if (scannedThrough >= targetLedger) return { ...total, polls, scannedThrough, targetLedger };
      if (opts.paceMs) await (this.config.rpcRetrySleep ?? defaultSleep)(opts.paceMs);
    }
    throw new Error(
      `RPC scan incomplete: reached ledger ${scannedThrough} of ${targetLedger} after ${maxPolls} polls`,
    );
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
