import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReconciliationReceipt,
  customerMerkleRoot,
  reconcileTwoProof,
  verifyReconciliationReceipt,
  verifyTwoProof,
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

test("two-proof: recall > swept (interest realized) net swept negative, delta exactly 0", () => {
  // Principal: deposits 1000 - payouts 0 + unattributed 50 = 1050.
  // Swept 400, recalled 460 (all principal + 60 realized interest):
  // netSweptPrincipal = -60, liquid = 1050 - (-60) = 1110, blend empty.
  // Simulated yield 25 sits in the sim adapter: excluded from both proofs.
  const input = {
    liquid: 1110n, blendMtm: 0n, maxWithdrawable: 0n,
    deposits: 1000n, payouts: 0n, swept: 400n, recalled: 460n,
    unattributed: 50n, simulatedYield: 25n, cycles: 1,
  };
  const r = reconcileTwoProof(input);
  assert.equal(r.proofA.netSweptPrincipal, -60n);
  assert.equal(r.proofA.customerPrincipal, 1050n);
  assert.equal(r.proofA.cashflowDelta, 0n);
  assert.ok(r.proofA.verified);
  assert.equal(r.proofB.liabilities, 1050n);
  assert.equal(r.proofB.surplus, 60n); // realized interest, counted once (in liquid)
  assert.equal(r.classification, "SOLVENT_WITH_YIELD");
  assert.ok(r.verified);
  assert.equal(r.serviceableCoverageBps, 10571n); // floor(1110*10000/1050)
  assert.ok(verifyTwoProof(r, input));
  assert.equal(verifyTwoProof({ ...r, classification: "SOLVENCY_DEFICIT" }, input), false);
});

test("two-proof: dust boundary -k within, -k-1 deficit; 0 within; >0 yield", () => {
  // Principal 1000 all swept, liquid 0: delta 0 for any blendMtm.
  // cycles 3 * 2 stroops = k 6.
  const base = {
    liquid: 0n, deposits: 1000n, payouts: 0n, swept: 1000n, recalled: 0n, cycles: 3,
  };
  const atBound = reconcileTwoProof({ ...base, blendMtm: 994n }); // surplus -6 = -k
  assert.equal(atBound.proofB.dustBoundStroops, 6n);
  assert.equal(atBound.proofB.surplus, -6n);
  assert.equal(atBound.classification, "SOLVENT_WITHIN_DUST");
  assert.ok(atBound.verified);

  const pastBound = reconcileTwoProof({ ...base, blendMtm: 993n }); // surplus -7 = -k-1
  assert.equal(pastBound.proofB.surplus, -7n);
  assert.equal(pastBound.classification, "SOLVENCY_DEFICIT");
  assert.equal(pastBound.verified, false);
  assert.ok(pastBound.proofA.verified); // deficit is not drift

  assert.equal(reconcileTwoProof({ ...base, blendMtm: 1000n }).classification, "SOLVENT_WITHIN_DUST");
  assert.equal(reconcileTwoProof({ ...base, blendMtm: 1001n }).classification, "SOLVENT_WITH_YIELD");
  // Dust allowance is capped: cannot widen per-cycle past 2 to hide a deficit.
  assert.throws(
    () => reconcileTwoProof({ ...base, blendMtm: 0n, maxRoundingPerCycleStroops: 3n }),
    /0\.\.2/,
  );
  assert.throws(() => reconcileTwoProof({ ...base, blendMtm: 0n, cycles: -1 }), /cycles/);
  assert.throws(() => reconcileTwoProof({ ...base, blendMtm: 0n, swept: -1n }), /swept/);
});

test("two-proof: LEDGER_DRIFT takes precedence over yield and over deficit", () => {
  // Missing 100 of deposit entries: liquid 1000 vs principal 900, huge
  // blend value. Surplus is positive, but Proof A fails => drift.
  const rich = reconcileTwoProof({
    liquid: 1000n, blendMtm: 5000n,
    deposits: 900n, payouts: 0n, swept: 0n, recalled: 0n, cycles: 10,
  });
  assert.equal(rich.proofA.cashflowDelta, 100n);
  assert.ok(rich.proofB.surplus > 0n);
  assert.equal(rich.classification, "LEDGER_DRIFT");
  assert.equal(rich.verified, false);

  // Same drift with an MTM shortfall: still drift, not deficit.
  const poor = reconcileTwoProof({
    liquid: 1000n, blendMtm: 0n,
    deposits: 2000n, payouts: 0n, swept: 0n, recalled: 0n, cycles: 10,
  });
  assert.equal(poor.proofA.cashflowDelta, -1000n);
  assert.ok(poor.proofB.surplus < -poor.proofB.dustBoundStroops);
  assert.equal(poor.classification, "LEDGER_DRIFT");
});

test("two-proof: coverage is exact BigInt floor on maxWithdrawable, not blendMtm", () => {
  // Principal 3, liquid 2, swept 1 (delta 0), blendMtm 100 (illiquid:
  // maxWithdrawable 0). Coverage must use liquid + 0, not liquid + 100.
  const r = reconcileTwoProof({
    liquid: 2n, blendMtm: 100n, maxWithdrawable: 0n,
    deposits: 3n, payouts: 0n, swept: 1n, recalled: 0n,
  });
  assert.equal(r.serviceableAssets, 2n);
  assert.equal(r.serviceableCoverageBps, 6666n); // floor(2*10000/3), not 340000

  // maxWithdrawable unknown => coverage null, never substituted blendMtm.
  const unknown = reconcileTwoProof({
    liquid: 2n, blendMtm: 100n,
    deposits: 3n, payouts: 0n, swept: 1n, recalled: 0n,
  });
  assert.equal(unknown.serviceableAssets, null);
  assert.equal(unknown.serviceableCoverageBps, null);
});

test("two-proof: liabilities 0 handled (coverage null, surplus still classified)", () => {
  // Deposited and fully paid out; nothing owed, nothing held.
  const r = reconcileTwoProof({
    liquid: 0n, blendMtm: 0n, maxWithdrawable: 50n,
    deposits: 100n, payouts: 100n, swept: 0n, recalled: 0n,
  });
  assert.equal(r.proofA.cashflowDelta, 0n);
  assert.equal(r.proofB.liabilities, 0n);
  assert.equal(r.proofB.surplus, 0n);
  assert.equal(r.classification, "SOLVENT_WITHIN_DUST");
  assert.equal(r.serviceableAssets, 50n);
  assert.equal(r.serviceableCoverageBps, null); // undefined, not 10000/Infinity
});
