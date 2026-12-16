/**
 * Bundled proof manifest for VITE_DATA_MODE=browser-direct static hosting.
 * Recorded seed data from deployments/testnet-v2.json (2026-12-16),
 * labelled recorded. Live snapshot/red-team/deposit reads go RPC/Horizon
 * direct from the browser (Judge Sandbox panel); proof vault total grows
 * with Blend b_rate, so recorded total is a seed-time reading, not live.
 */
import { deriveCustomerAddress } from "@muxvault/cap84-kit/dist/address.js";
import { PROOF_VAULT_CONTRACT_ID } from "./sandbox/config.js";
import type { Customer, LedgerEntry, Reconcile, Snapshot } from "./types.js";

export const MANIFEST_VAULT_ID = PROOF_VAULT_CONTRACT_ID;
export const manifestSnapshot: Snapshot = {
  liquid: "1600000000",
  yieldBalance: "300001810",
  total: "1900001810",
  frozen: false,
  policy: { maxTxAmount: "500000000", dailyLimit: "1000000000", reserveFloorBps: 2000 },
  dailySpent: "100000000",
  day: "20803",
  source: "recorded-manifest",
};
export function manifestCustomers(): Customer[] {
  return [
    { id: "1", label: "Customer 1", address: deriveCustomerAddress(MANIFEST_VAULT_ID, 1n), createdAt: "recorded seed", balanceStroops: "1100000000" },
    { id: "2", label: "Customer 2", address: deriveCustomerAddress(MANIFEST_VAULT_ID, 2n), createdAt: "recorded seed", balanceStroops: "800000000" },
  ];
}
export const manifestEntries: LedgerEntry[] = [
  { id: 1, rail: "recorded-manifest", createdAt: "recorded seed", kind: "deposit", customerId: "1", amountStroops: "1200000000", txHash: "815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543", ledgerSeq: 6276423 },
  { id: 2, rail: "recorded-manifest", createdAt: "recorded seed", kind: "deposit", customerId: "2", amountStroops: "800000000", txHash: "362ad9eb82442c17679c890a10eca1f78d7c9980fb874ad9af90ef7c8decf62c", ledgerSeq: 6276424 },
  { id: 3, rail: "recorded-manifest", createdAt: "recorded seed", kind: "payout", customerId: "1", amountStroops: "100000000", txHash: "eeb69afe3aaad88fbcb0bf4f58e865a9995dd77c1c9f7bc223a5bd7ad40a9210", ledgerSeq: 6276425 },
  { id: 4, rail: "recorded-manifest", createdAt: "recorded seed", kind: "sweep", customerId: null, amountStroops: "500000000", txHash: "0d7f4978a9c913bf4e305fbbb102c32f0904ff09fc80f8d4a37386c6e085ab1a", ledgerSeq: 6276426 },
  { id: 5, rail: "recorded-manifest", createdAt: "recorded seed", kind: "recall", customerId: null, amountStroops: "200000000", txHash: "e2d8cbf63b14569963c19dca0b2ed74a11fcfb3b87cc2ded2222be0d264d3012", ledgerSeq: 6276434 },
  { id: 6, rail: "recorded-manifest", createdAt: "recorded seed", kind: "guardian_freeze", customerId: null, amountStroops: "0", txHash: "11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b", ledgerSeq: 6276435 },
  { id: 7, rail: "recorded-manifest", createdAt: "recorded seed", kind: "admin_unfreeze", customerId: null, amountStroops: "0", txHash: "146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41", ledgerSeq: 6276436 },
];
export const manifestReconcile: Reconcile = {
  customersTotal: "1900000000",
  undistributedYield: "1810",
  unattributed: "0",
  undistributed: "1810",
  onChainTotal: "1900001810",
  delta: "0",
  reconciled: true,
  merkleRoot: "2ca518093247d1e4fbe7cac5164464596c0ee7089b78a5694adcdc8010be786a",
  receiptHash: "073d2504e80e814695c1e11d2f1ba3b757dd17bad3eca4e7c1d51ce8fbfc299e",
  onChainTotalSource: "recorded-manifest",
};
