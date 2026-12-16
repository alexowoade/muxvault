import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { verifyInclusionProof } from "@muxvault/cap84-kit";
import { LedgerDb } from "../src/db.js";
import { createLedgerServer } from "../src/server.js";
import { blendPositionValue, reconcileBlendMarkToMarket } from "../src/blend-reconcile.js";
import { evaluateDynamicInvariant } from "../src/dynamic-invariant.js";
import { VAULT } from "./fixtures.js";

async function withServer(
  db: LedgerDb,
  snapshotTotal: string | null,
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const { server } = createLedgerServer({
    db,
    vaultContractId: VAULT,
    snapshotFixture: snapshotTotal
      ? {
          source: "fixture",
          liquid: snapshotTotal, yieldBalance: "0", total: snapshotTotal, frozen: false,
          policy: { maxTxAmount: "0", dailyLimit: "0", reserveFloorBps: 0 },
          dailySpent: "0", day: "0",
        }
      : null,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function seedDb(): LedgerDb {
  const db = new LedgerDb(":memory:");
  db.provisionCustomer(VAULT, "one", 1n);
  db.provisionCustomer(VAULT, "two", 2n);
  db.insertEntry({ idempotencyKey: "d1", rail: "fixture", kind: "deposit", customerId: 1n, amountStroops: 110_000_000n, ledgerSeq: 100, rawEvent: null });
  db.insertEntry({ idempotencyKey: "d2", rail: "fixture", kind: "deposit", customerId: 2n, amountStroops: 80_000_000n, ledgerSeq: 101, rawEvent: null });
  // Judge deposit to a never-provisioned id: must be discovered.
  db.insertEntry({ idempotencyKey: "d3", rail: "fixture", kind: "deposit", customerId: 777n, amountStroops: 5_000_000n, ledgerSeq: 102, rawEvent: null });
  return db;
}

test("allBalances unions provisioned + entry-discovered ids, sorted", () => {
  const db = seedDb();
  assert.deepEqual(
    db.allBalances().map((c) => [c.customerId.toString(), c.balance.toString()]),
    [["1", "110000000"], ["2", "80000000"], ["777", "5000000"]],
  );
  assert.ok(db.knownCustomer("777"));
  assert.ok(!db.knownCustomer("778"));
  assert.equal(db.maxLedgerSeq(), 102);
  db.close();
});

test("GET /customers/:id/proof shape verifies offline; tamper/404/400", async () => {
  const db = seedDb();
  await withServer(db, "195000000", async (base) => {
    const res = await fetch(`${base}/customers/777/proof`);
    assert.equal(res.status, 200);
    const proof = (await res.json()) as Record<string, unknown>;
    assert.equal(proof.ledger_seq, 102);
    assert.equal(proof.vault, VAULT);
    assert.equal(proof.on_chain_total, "195000000");
    assert.equal(proof.on_chain_total_source, "fixture");
    assert.equal(proof.customer, "777");
    assert.equal(proof.balance, "5000000");
    assert.match(proof.merkle_root as string, /^[0-9a-f]{64}$/);
    assert.ok(Array.isArray(proof.siblings));
    assert.equal(proof.leaf_count, 3);
    // The API JSON verifies verbatim, offline.
    assert.ok(verifyInclusionProof(proof as never));
    assert.equal(
      verifyInclusionProof({ ...(proof as object), balance: "5000001" } as never),
      false,
    );
    // Root is the same root /reconcile publishes.
    const receipt = (await (await fetch(`${base}/reconcile`)).json()) as { merkleRoot: string; delta: string };
    assert.equal(receipt.merkleRoot, proof.merkle_root);
    assert.equal(receipt.delta, "0"); // 110+80+5 = 195 fixture total

    assert.equal((await fetch(`${base}/customers/778/proof`)).status, 404);
    const withParams = (await (
      await fetch(`${base}/customers/1/proof?onChainTotal=999&ledger=555`)
    ).json()) as Record<string, unknown>;
    assert.equal(withParams.ledger_seq, 555);
    assert.equal(withParams.on_chain_total, "999");
    assert.equal(withParams.on_chain_total_source, "query");
  });
  // No fixture and no query param -> 400, never an invented total.
  await withServer(db, null, async (base) => {
    assert.equal((await fetch(`${base}/customers/1/proof`)).status, 400);
  });
  db.close();
});

test("blend MTM: b_rate drift accrues, solvency, rounding bound capped at 2/cycle", () => {
  // Supply 100 BlendUSDC at b_rate 1.0 -> 100 bTokens; rate drifts to 1.02.
  assert.equal(blendPositionValue(1_000_000_000n, 1_000_000_000_000n), 1_000_000_000n);
  const r = reconcileBlendMarkToMarket({
    customersTotal: 1_000_000_000n,
    liquid: 0n,
    bTokens: 1_000_000_000n,
    bRate: 1_020_000_000_000n,
    netSuppliedPrincipal: 1_000_000_000n,
    cycles: 1,
  });
  assert.equal(r.blendValue, 1_020_000_000n);
  assert.equal(r.accruedYield, 20_000_000n);
  assert.equal(r.surplus, 20_000_000n);
  assert.equal(r.roundingBound, 2n);
  assert.ok(r.accruedNonNegative && r.solvent && r.reconciled);

  // Floor rounding: value just under principal by 1 stroop after 1 cycle.
  const dust = reconcileBlendMarkToMarket({
    customersTotal: 1_000_000_000n, liquid: 0n,
    bTokens: 999_999_999n, bRate: 1_000_000_000_000n,
    netSuppliedPrincipal: 1_000_000_000n, cycles: 1,
  });
  assert.equal(dust.accruedYield, -1n);
  assert.equal(dust.accruedNonNegative, false);
  assert.ok(dust.accruedWithinRounding && dust.solventWithinRounding && dust.reconciled);
  // Same dust with 0 cycles claimed: no allowance, fails.
  const noAllowance = reconcileBlendMarkToMarket({
    customersTotal: 1_000_000_000n, liquid: 0n,
    bTokens: 999_999_999n, bRate: 1_000_000_000_000n,
    netSuppliedPrincipal: 1_000_000_000n, cycles: 0,
  });
  assert.equal(noAllowance.reconciled, false);
  // Real shortfall beyond bound fails even with cycles.
  const short = reconcileBlendMarkToMarket({
    customersTotal: 1_000_000_000n, liquid: 0n,
    bTokens: 900_000_000n, bRate: 1_000_000_000_000n,
    netSuppliedPrincipal: 1_000_000_000n, cycles: 3,
  });
  assert.equal(short.roundingBound, 6n);
  assert.equal(short.reconciled, false);
  // Bound param is capped: cannot widen past 2 stroops/cycle.
  assert.throws(
    () => reconcileBlendMarkToMarket({
      customersTotal: 0n, liquid: 0n, bTokens: 0n, bRate: 1_000_000_000_000n,
      netSuppliedPrincipal: 0n, cycles: 1, maxRoundingPerCycleStroops: 3n,
    }),
    /0\.\.2/,
  );
  assert.throws(() => blendPositionValue(1n, 0n), /bRate/);
});

test("GET /reconcile?mode=blend wires sub-ledger customers; bad mode/params 400", async () => {
  const db = seedDb(); // customers total 195_000_000
  await withServer(db, null, async (base) => {
    const q = "mode=blend&liquid=95000000&bTokens=100000000&bRate=1020000000000&netSuppliedPrincipal=100000000&cycles=1";
    const res = await fetch(`${base}/reconcile?${q}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.mode, "blend-mark-to-market");
    assert.equal(body.customersTotal, "195000000");
    assert.equal(body.blendValue, "102000000");
    assert.equal(body.accruedYield, "2000000");
    assert.equal(body.assets, "197000000");
    assert.equal(body.surplus, "2000000");
    assert.equal(body.reconciled, true);
    assert.equal((await fetch(`${base}/reconcile?mode=blend&liquid=1`)).status, 400);
    assert.equal((await fetch(`${base}/reconcile?mode=bogus`)).status, 400);
    assert.equal(
      (await fetch(`${base}/reconcile?mode=blend&liquid=0&bTokens=0&bRate=1000000000000&netSuppliedPrincipal=0&maxRoundingPerCycleStroops=9`)).status,
      400,
    );
  });
  db.close();
});

// Recorded seed shape (units): customers 110 + 80, undistributed 5,
// total 195 = liquid 160 + yield 35. Stroops below.
const SEED = {
  customerBalances: [
    { id: "1", balanceStroops: 1_100_000_000n },
    { id: "2", balanceStroops: 800_000_000n },
  ],
  undistributedStroops: 50_000_000n,
  deltaStroops: 0n,
  snapshot: { liquid: 1_600_000_000n, yieldBalance: 350_000_000n, total: 1_950_000_000n },
};

test("dynamic invariant: judge deposits don't break it; missing entry does", () => {
  // Live = seed exactly.
  const exact = evaluateDynamicInvariant({
    historicalSeed: SEED,
    live: {
      customers: [
        { customerId: 1n, balance: 1_100_000_000n },
        { customerId: 2n, balance: 800_000_000n },
      ],
      undistributedYield: 50_000_000n, unattributed: 0n,
      onChainTotal: 1_950_000_000n, liquid: 1_600_000_000n, yieldBalance: 350_000_000n,
    },
  });
  assert.ok(exact.ok, JSON.stringify(exact.checks));
  assert.deepEqual(exact.newCustomerIds, []);

  // Judge deposits 3 units to new id 777 and 1 unit to seed customer 1:
  // on-chain total rises by 4 units, invariant still holds.
  const judged = evaluateDynamicInvariant({
    historicalSeed: SEED,
    live: {
      customers: [
        { customerId: 1n, balance: 1_110_000_000n },
        { customerId: 2n, balance: 800_000_000n },
        { customerId: 777n, balance: 30_000_000n },
      ],
      undistributedYield: 50_000_000n, unattributed: 0n,
      onChainTotal: 1_990_000_000n, liquid: 1_640_000_000n, yieldBalance: 350_000_000n,
    },
  });
  assert.ok(judged.ok, JSON.stringify(judged.checks));
  assert.deepEqual(judged.newCustomerIds, ["777"]);
  assert.deepEqual(judged.changedSeedCustomers.map((c) => c.id), ["1"]);
  assert.equal(judged.netChangeVsSeed, 40_000_000n);
  assert.ok(judged.historical.verbatim);

  // Same judge deposit but indexer missed it: live sum short -> fails.
  const missed = evaluateDynamicInvariant({
    historicalSeed: SEED,
    live: {
      customers: [
        { customerId: 1n, balance: 1_100_000_000n },
        { customerId: 2n, balance: 800_000_000n },
      ],
      undistributedYield: 50_000_000n, unattributed: 0n,
      onChainTotal: 1_980_000_000n,
    },
  });
  assert.equal(missed.ok, false);
  assert.equal(missed.live.delta, -30_000_000n);

  // Rewritten history: recorded seed equation no longer verbatim -> fails
  // even if live invariant holds.
  const rewritten = evaluateDynamicInvariant({
    historicalSeed: { ...SEED, undistributedStroops: 60_000_000n },
    live: {
      customers: [
        { customerId: 1n, balance: 1_100_000_000n },
        { customerId: 2n, balance: 800_000_000n },
      ],
      undistributedYield: 50_000_000n, unattributed: 0n,
      onChainTotal: 1_950_000_000n,
    },
  });
  assert.equal(rewritten.ok, false);
  assert.equal(rewritten.historical.verbatim, false);
});
