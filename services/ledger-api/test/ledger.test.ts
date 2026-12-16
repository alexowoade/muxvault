import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReconciliationReceipt } from "@muxvault/cap84-kit";
import { LedgerDb } from "../src/db.js";
import { Indexer, horizonAmountStroops } from "../src/indexer.js";
import {
  ADAPTER, PAYER, PAYEE, TOKEN, VAULT,
  horizonCreditedEffect, sacDepositEvent, sacPlainTransferEvent,
  simYieldEvent, vaultAmountEvent, vaultPayoutEvent,
} from "./fixtures.js";

function setup(): { db: LedgerDb; indexer: Indexer } {
  const db = new LedgerDb(":memory:");
  const indexer = new Indexer(db, {
    vaultContractId: VAULT, tokenContractId: TOKEN, adapterContractId: ADAPTER,
  });
  return { db, indexer };
}

test("provision customer derives W address, sequential ids", () => {
  const { db } = setup();
  const a = db.provisionCustomer(VAULT, "Ada");
  const b = db.provisionCustomer(VAULT, "Bola");
  assert.equal(a.id, "1");
  assert.equal(b.id, "2");
  assert.ok(a.address.startsWith("W"));
  assert.notEqual(a.address, b.address);
  assert.equal(db.customerBalance(a.id), 0n);
  db.close();
});

test("attributed deposit credits customer; unattributed tracked separately", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  const s = indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "tx1", customerId: 42n, amount: 7_500_000n }),
    sacPlainTransferEvent({ txHash: "tx2", from: PAYER, to: VAULT, amount: 100n }),
  ]);
  assert.equal(s.inserted.length, 2);
  assert.equal(db.customerBalance("42"), 7_500_000n);
  assert.equal(db.undistributed(), 100n);
  const unattr = db.listEntries({ kind: "unattributed" });
  assert.equal(unattr.length, 1);
  assert.equal(unattr[0]!.customerId, null);
  db.close();
});

test("payout debit from vault event; SAC payout leg skipped, no double count", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  indexer.ingestRpcEvents([sacDepositEvent({ txHash: "tx1", customerId: 42n, amount: 1_000n })]);
  const s = indexer.ingestRpcEvents([
    sacPlainTransferEvent({ txHash: "tx3", from: VAULT, to: PAYEE, amount: 250n }),
    vaultPayoutEvent({ txHash: "tx3", customerId: 42n, amount: 250n }),
  ]);
  assert.equal(s.skipped, 1);
  assert.equal(s.inserted.length, 1);
  assert.equal(db.customerBalance("42"), 750n);
  db.close();
});

test("sweep/recall/yield entries; yield adds to undistributed, sweep/recall neutral", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "tx1", customerId: 42n, amount: 10_000n }),
    vaultAmountEvent("sweep", { txHash: "tx4", amount: 4_000n }),
    simYieldEvent({ txHash: "tx5", amount: 300n }),
    vaultAmountEvent("recall", { txHash: "tx6", amount: 4_300n }),
  ]);
  assert.equal(db.customerBalance("42"), 10_000n);
  assert.equal(db.undistributed(), 300n);
  assert.deepEqual(
    db.listEntries().map((e) => e.kind),
    ["deposit", "sweep", "yield", "recall"],
  );
  db.close();
});

test("dual-rail duplicate: same deposit via Horizon counts once", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txdup", customerId: 42n, amount: 7_500_000n }),
  ]);
  const s = indexer.ingestHorizonEffects([
    horizonCreditedEffect({
      txHash: "txdup", customerId: 42n, amountDecimal: "0.7500000", pagingToken: "p1",
    }),
  ]);
  assert.equal(s.inserted.length, 0);
  assert.equal(s.duplicates, 1);
  assert.equal(db.customerBalance("42"), 7_500_000n);
  assert.equal(db.entryCount(), 1);
  db.close();
});

test("horizon-first then rpc duplicate also counts once; horizon unattributed", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  indexer.ingestHorizonEffects([
    horizonCreditedEffect({ txHash: "txh", customerId: 42n, amountDecimal: "1.0000000", pagingToken: "p1" }),
    horizonCreditedEffect({ txHash: "txh2", customerId: null, amountDecimal: "0.0000100", pagingToken: "p2" }),
  ]);
  const s = indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txh", customerId: 42n, amount: 10_000_000n }),
  ]);
  assert.equal(s.duplicates, 1);
  assert.equal(db.customerBalance("42"), 10_000_000n);
  assert.equal(db.undistributed(), 100n);
  db.close();
});

test("replay idempotency: re-ingesting same batch changes nothing", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  const batch = [
    sacDepositEvent({ txHash: "tx1", customerId: 42n, amount: 5_000n }),
    vaultPayoutEvent({ txHash: "tx2", customerId: 42n, amount: 1_000n }),
  ];
  indexer.ingestRpcEvents(batch);
  const before = { count: db.entryCount(), balance: db.customerBalance("42") };
  const s = indexer.ingestRpcEvents(batch);
  assert.equal(s.inserted.length, 0);
  assert.equal(s.duplicates, 2);
  assert.equal(db.entryCount(), before.count);
  assert.equal(db.customerBalance("42"), before.balance);
  db.close();
});

test("reconcile delta 0 and delta != 0 detection", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  db.provisionCustomer(VAULT, "Bola", 43n);
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "tx1", customerId: 42n, amount: 7_500_000n }),
    sacDepositEvent({ txHash: "tx2", customerId: 43n, amount: 2_500_000n }),
    sacPlainTransferEvent({ txHash: "tx3", from: PAYER, to: VAULT, amount: 100n }),
    simYieldEvent({ txHash: "tx4", amount: 300n }),
    vaultPayoutEvent({ txHash: "tx5", customerId: 42n, amount: 500_000n }),
  ]);
  // customers 7,000,000 + 2,500,000; undistributed 100 + 300
  const onChain = 7_000_000n + 2_500_000n + 400n;
  const receipt = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: db.allBalances(),
    undistributed: db.undistributed(),
    onChainTotal: onChain,
    ledger: 1005,
  });
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.reconciled, true);
  assert.match(receipt.receiptHash, /^[0-9a-f]{64}$/);
  assert.match(receipt.merkleRoot, /^[0-9a-f]{64}$/);

  const off = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: db.allBalances(),
    undistributed: db.undistributed(),
    onChainTotal: onChain + 1n,
  });
  assert.equal(off.delta, "-1");
  assert.equal(off.reconciled, false);
  db.close();
});

test("horizon amount parsing is exact stroops", () => {
  assert.equal(horizonAmountStroops({ amount: "0.7500000" }), 7_500_000n);
  assert.equal(horizonAmountStroops({ amount: "12" }), 120_000_000n);
  assert.equal(horizonAmountStroops({ amount: "0.0000001" }), 1n);
  assert.equal(horizonAmountStroops({ amount_stroops: "42" }), 42n);
  assert.throws(() => horizonAmountStroops({ amount: "1.00000001" }));
});

test("cursor persistence round-trip", () => {
  const { db } = setup();
  db.setCursor("rpc", "cursor-abc", 12345);
  assert.deepEqual(db.getCursor("rpc"), { cursor: "cursor-abc", lastLedger: 12345 });
  db.setCursor("rpc", "cursor-def", 12346);
  assert.deepEqual(db.getCursor("rpc"), { cursor: "cursor-def", lastLedger: 12346 });
  assert.deepEqual(db.getCursor("horizon"), { cursor: null, lastLedger: null });
  db.close();
});

test("recall SAC leg adapter->vault is skipped, not unattributed (live testnet regression)", () => {
  const { db, indexer } = setup();
  const s = indexer.ingestRpcEvents([
    sacPlainTransferEvent({ txHash: "txrecall", from: ADAPTER, to: VAULT, amount: 200n }),
    vaultAmountEvent("recall", { txHash: "txrecall", amount: 200n }),
  ]);
  assert.equal(s.skipped, 1);
  assert.deepEqual(db.listEntries().map((e) => e.kind), ["recall"]);
  assert.equal(db.undistributed(), 0n);
  db.close();
});

test("recall filter is counterparty pair adapter->vault only", () => {
  const { db, indexer } = setup();
  const s = indexer.ingestRpcEvents([
    // adapter -> somewhere else, same amount: not a recall leg, not vault
    // inflow either, so it must not land in unattributed/undistributed.
    sacPlainTransferEvent({ txHash: "txa", from: ADAPTER, to: PAYEE, amount: 200n }),
    // adapter -> vault: recall leg, skipped (vault Recall event records it)
    sacPlainTransferEvent({ txHash: "txb", from: ADAPTER, to: VAULT, amount: 200n }),
    vaultAmountEvent("recall", { txHash: "txb", amount: 200n }),
    // unrelated direct transfer to vault, same amount: counted unattributed
    sacPlainTransferEvent({ txHash: "txc", from: PAYER, to: VAULT, amount: 200n }),
  ]);
  assert.equal(s.skipped, 2);
  assert.deepEqual(db.listEntries().map((e) => e.kind).sort(), ["recall", "unattributed"]);
  assert.equal(db.unattributed(), 200n);
  assert.equal(db.undistributedYield(), 0n);
  assert.equal(db.undistributed(), 200n);
  db.close();
});

test("split reconciliation: stray unattributed + simulated yield, delta 0", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 1n);
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txd1", customerId: 1n, amount: 1_000n }),
    sacPlainTransferEvent({ txHash: "txd2", from: PAYER, to: VAULT, amount: 250n }),
    simYieldEvent({ txHash: "txd3", amount: 500n }),
  ]);
  const receipt = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: db.allBalances(),
    undistributedYield: db.undistributedYield(),
    unattributed: db.unattributed(),
    onChainTotal: 1_750n,
  });
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.unattributed, "250");
  assert.equal(receipt.undistributedYield, "500");
  db.close();
});

test("dedup: two identical W deposits same customer same operation both counted", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  // Same operation TOID prefix, distinct RPC event indexes, identical
  // amount and customer: the old xrail key counted these once.
  const toid = "0026949562572816384";
  const s = indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txbatch", customerId: 42n, amount: 5_000n, id: `${toid}-0000000000` }),
    sacDepositEvent({ txHash: "txbatch", customerId: 42n, amount: 5_000n, id: `${toid}-0000000001` }),
  ]);
  assert.equal(s.inserted.length, 2);
  assert.equal(db.customerBalance("42"), 10_000n);
  assert.deepEqual(
    db.listEntries().map((e) => e.dedupKey),
    ["sac-credit:26949562572816384:0", "sac-credit:26949562572816384:1"],
  );
  db.close();
});

test("dedup cross-rail: Horizon effects (TOID+1 prefix) match RPC sac-credit keys", () => {
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  const toid = "0026949562572816384";
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txbatch", customerId: 42n, amount: 5_000_000n, id: `${toid}-0000000000` }),
    sacDepositEvent({ txHash: "txbatch", customerId: 42n, amount: 5_000_000n, id: `${toid}-0000000001` }),
  ]);
  // Horizon expands each transfer to account_debited + contract_credited;
  // paging prefix is op TOID + 1, suffix is effect order (2, then 4).
  const horizonToid = "26949562572816385";
  const s = indexer.ingestHorizonEffects([
    horizonCreditedEffect({ txHash: "txbatch", customerId: 42n, amountDecimal: "0.5000000", pagingToken: `${horizonToid}-2` }),
    horizonCreditedEffect({ txHash: "txbatch", customerId: 42n, amountDecimal: "0.5000000", pagingToken: `${horizonToid}-4` }),
  ]);
  assert.equal(s.inserted.length, 0);
  assert.equal(s.duplicates, 2);
  assert.equal(db.customerBalance("42"), 10_000_000n);
  assert.equal(db.entryCount(), 2);
  db.close();
});

test("auto-recall: vault Recall event in a payout tx is indexed, SAC legs skipped", () => {
  // Payout that first auto-recalls from yield: one tx carries the vault
  // Recall event, the adapter->vault SAC leg, the vault Payout event and
  // the vault->payee SAC leg. The indexer must record recall + payout
  // (cashflow Proof A needs the recall) and skip both SAC legs.
  const { db, indexer } = setup();
  db.provisionCustomer(VAULT, "Ada", 42n);
  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txdep", customerId: 42n, amount: 10_000n }),
    vaultAmountEvent("sweep", { txHash: "txsweep", amount: 8_000n }),
  ]);
  const s = indexer.ingestRpcEvents([
    vaultAmountEvent("recall", { txHash: "txpay", amount: 3_000n, id: "txpay-0" }),
    sacPlainTransferEvent({ txHash: "txpay", from: ADAPTER, to: VAULT, amount: 3_000n }),
    vaultPayoutEvent({ txHash: "txpay", customerId: 42n, amount: 2_500n, id: "txpay-2" }),
    sacPlainTransferEvent({ txHash: "txpay", from: VAULT, to: PAYEE, amount: 2_500n }),
  ]);
  assert.equal(s.skipped, 2);
  assert.deepEqual(
    s.inserted.map((e) => e.kind),
    ["recall", "payout"],
  );
  assert.equal(db.customerBalance("42"), 7_500n);
  const totals = db.cashflowTotals();
  assert.equal(totals.swept, 8_000n);
  assert.equal(totals.recalled, 3_000n);
  assert.equal(totals.sweepCount, 1);
  assert.equal(totals.recallCount, 1);
  assert.equal(db.undistributed(), 0n);
  db.close();
});
