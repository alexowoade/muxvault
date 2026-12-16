export type EntryKind = "deposit" | "payout" | "sweep" | "recall" | "yield" | "unattributed" | "guardian_freeze" | "admin_unfreeze";

export interface Customer {
  id: string;
  label: string;
  address: string; // W... muxed contract deposit address
  createdAt: string;
  balanceStroops: string;
}

export interface LedgerEntry {
  id: number;
  kind: EntryKind;
  customerId: string | null;
  amountStroops: string;
  ledgerSeq: number | null;
  txHash: string | null;
  rail: string;
  createdAt: string;
}

/** Mirrors ledger-api SnapshotView. `live` is reserved for a future
 *  on-chain snapshot() read; the API currently returns fixture or
 *  not_configured, and the UI displays the source verbatim. */
export interface Snapshot {
  source: "fixture" | "not_configured" | "live" | "recorded-manifest";
  liquid: string;
  yieldBalance: string;
  total: string;
  frozen: boolean;
  policy: { maxTxAmount: string; dailyLimit: string; reserveFloorBps: number };
  dailySpent: string;
  day: string;
}

export interface Reconcile {
  delta: string;
  reconciled: boolean;
  receiptHash: string | null;
  merkleRoot: string | null;
  customersTotal: string;
  undistributed: string;
  undistributedYield?: string;
  unattributed?: string;
  onChainTotal: string;
  onChainTotalSource: string;
  ledger?: number | null;
}

export type Mode = "demo" | "api" | "browser";
