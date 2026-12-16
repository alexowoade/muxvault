import { deriveCustomerAddress } from "@muxvault/cap84-kit/dist/address.js";
import type { Customer, LedgerEntry, Reconcile, Snapshot } from "./types.js";

/**
 * Bundled DEMO FIXTURE data. Not live, not testnet, no real deployment.
 * The vault id below is the Phase 0 sample contract address, used only so
 * W... derivation is real; balances/entries are invented fixture numbers
 * that reconcile to delta 0. txHash is null everywhere: no fake hashes.
 */
export const FIXTURE_VAULT_ID = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";

export const fixtureSnapshot: Snapshot = {
  source: "fixture",
  liquid: "6500000",
  yieldBalance: "4000000",
  total: "10500000",
  frozen: false,
  policy: { maxTxAmount: "5000000", dailyLimit: "20000000", reserveFloorBps: 2000 },
  dailySpent: "500000",
  day: "0",
};

export function fixtureCustomers(): Customer[] {
  return [
    {
      id: "42",
      label: "fixture-shopkeeper",
      address: deriveCustomerAddress(FIXTURE_VAULT_ID, 42n),
      createdAt: "fixture",
      balanceStroops: "7500000",
    },
    {
      id: "7",
      label: "fixture-market-stall",
      address: deriveCustomerAddress(FIXTURE_VAULT_ID, 7n),
      createdAt: "fixture",
      balanceStroops: "2000000",
    },
  ];
}

export const fixtureEntries: LedgerEntry[] = [
  { id: 6, kind: "sweep", customerId: null, amountStroops: "4000000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
  { id: 5, kind: "yield", customerId: null, amountStroops: "400000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
  { id: 4, kind: "unattributed", customerId: null, amountStroops: "600000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
  { id: 3, kind: "payout", customerId: "42", amountStroops: "500000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
  { id: 2, kind: "deposit", customerId: "7", amountStroops: "2000000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
  { id: 1, kind: "deposit", customerId: "42", amountStroops: "8000000", ledgerSeq: null, txHash: null, rail: "fixture", createdAt: "fixture" },
];

export const fixtureReconcile: Reconcile = {
  delta: "0",
  reconciled: true,
  receiptHash: null,
  merkleRoot: null,
  customersTotal: "9500000",
  undistributed: "1000000",
  undistributedYield: "400000",
  unattributed: "600000",
  onChainTotal: "10500000",
  onChainTotalSource: "fixture",
};
