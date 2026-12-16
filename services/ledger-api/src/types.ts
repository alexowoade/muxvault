export type EntryKind =
  | "deposit"
  | "payout"
  | "sweep"
  | "recall"
  | "yield"
  | "unattributed";

export type Rail = "rpc" | "horizon" | "fixture" | "checkpoint";

export interface Customer {
  /** CAP-84 u64 customer id, decimal string in JSON. */
  id: string;
  label: string;
  /** W... muxed contract deposit address. */
  address: string;
  createdAt: string;
}

export interface LedgerEntry {
  id: number;
  /** tx hash + event index/id; replaying the same event is a no-op. */
  idempotencyKey: string;
  /** Cross-rail dedup key for deposits (see README limits); null otherwise. */
  dedupKey: string | null;
  rail: Rail;
  kind: EntryKind;
  customerId: string | null;
  /** Stroops, always positive; kind determines the sign. Decimal string. */
  amountStroops: string;
  ledgerSeq: number | null;
  txHash: string | null;
  rawEvent: unknown;
  createdAt: string;
}

export interface NewEntry {
  idempotencyKey: string;
  dedupKey?: string | null;
  rail: Rail;
  kind: EntryKind;
  customerId?: bigint | null;
  amountStroops: bigint;
  ledgerSeq?: number | null;
  txHash?: string | null;
  rawEvent: unknown;
}

export interface InsertResult {
  inserted: boolean;
  entry: LedgerEntry;
}

/** Shape mirrors omnibus-vault Snapshot (contracts/omnibus-vault/src/lib.rs).
 *  All i128 fields are decimal strings. `source` is explicit so fixture
 *  data is never presented as a live on-chain read. */
export interface SnapshotView {
  source: "fixture" | "not_configured";
  liquid: string;
  yieldBalance: string;
  total: string;
  frozen: boolean;
  policy: { maxTxAmount: string; dailyLimit: string; reserveFloorBps: number };
  dailySpent: string;
  day: string;
}

/** Gross per-kind entry sums (stroops, each >= 0) for two-proof
 *  reconciliation. `yield` entries are simulated yield only; real Blend
 *  yield has no entry (unrealized in b_rate, realized via recall amount). */
export interface CashflowTotals {
  deposits: bigint;
  payouts: bigint;
  swept: bigint;
  recalled: bigint;
  simulatedYield: bigint;
  unattributed: bigint;
  sweepCount: number;
  recallCount: number;
}
