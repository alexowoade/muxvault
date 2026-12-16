import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReconciliationReceipt,
  customerMerkleRoot,
  verifyReconciliationReceipt,
} from "../src/reconcile.js";

const VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";
const customers = [
  { customerId: 42n, balance: 7_500_000n },
  { customerId: 7n, balance: 2_500_000n },
];

test("delta zero receipt reconciles and verifies", () => {
  const input = { vaultContractId: VAULT, customers, undistributed: 1_000_000n, onChainTotal: 11_000_000n, ledger: 555 };
  const receipt = buildReconciliationReceipt(input);
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.reconciled, true);
  assert.equal(receipt.customersTotal, "10000000");
  assert.equal(receipt.receiptHash.length, 64);
  assert.ok(verifyReconciliationReceipt(receipt, input));
  // Order of customers must not change hash/root (canonical sort).
  const shuffled = buildReconciliationReceipt({ ...input, customers: [...customers].reverse() });
  assert.equal(shuffled.receiptHash, receipt.receiptHash);
  assert.equal(shuffled.merkleRoot, receipt.merkleRoot);
});

test("non-zero delta is reported, tampered input fails verify", () => {
  const input = { vaultContractId: VAULT, customers, undistributed: 0n, onChainTotal: 9_000_000n };
  const receipt = buildReconciliationReceipt(input);
  assert.equal(receipt.delta, "1000000");
  assert.equal(receipt.reconciled, false);
  assert.equal(
    verifyReconciliationReceipt(receipt, { ...input, onChainTotal: 10_000_000n }),
    false,
  );
});

test("merkle root changes with balance; empty set stable; duplicates rejected", () => {
  assert.notEqual(
    customerMerkleRoot(customers),
    customerMerkleRoot([{ customerId: 42n, balance: 1n }, customers[1]!]),
  );
  assert.equal(customerMerkleRoot([]), customerMerkleRoot([]));
  assert.throws(
    () => buildReconciliationReceipt({ vaultContractId: VAULT, customers: [customers[0]!, customers[0]!], undistributed: 0n, onChainTotal: 0n }),
    /duplicate/,
  );
});

test("split undistributed: stray unattributed deposit is its own line, delta 0", () => {
  const receipt = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: [{ customerId: 1n, balance: 10_000_000n }],
    undistributedYield: 500_000n,
    unattributed: 250_000n,
    onChainTotal: 10_750_000n,
  });
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.undistributedYield, "500000");
  assert.equal(receipt.unattributed, "250000");
  assert.equal(receipt.undistributed, "750000");
  assert.ok(receipt.canonicalJson.includes('"unattributed":"250000"'));
});
