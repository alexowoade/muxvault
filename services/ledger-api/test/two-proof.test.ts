import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { LedgerDb } from "../src/db.js";
import { createLedgerServer } from "../src/server.js";
import { VAULT } from "./fixtures.js";

async function withServer(db: LedgerDb, fn: (base: string) => Promise<void>): Promise<void> {
  const { server } = createLedgerServer({ db, vaultContractId: VAULT, snapshotFixture: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function entry(db: LedgerDb, key: string, kind: "deposit" | "payout" | "sweep" | "recall" | "yield" | "unattributed", amount: bigint, customerId: bigint | null = null): void {
  db.insertEntry({ idempotencyKey: key, rail: "fixture", kind, customerId, amountStroops: amount, rawEvent: null });
}

test("two-proof API: recall > swept, interest realized, delta 0, SOLVENT_WITH_YIELD", async () => {
  const db = new LedgerDb(":memory:");
  entry(db, "d1", "deposit", 1000n, 1n);
  entry(db, "u1", "unattributed", 50n);
  entry(db, "s1", "sweep", 400n);
  entry(db, "r1", "recall", 460n); // principal + 60 realized interest
  entry(db, "y1", "yield", 25n); // simulated yield: excluded from both proofs
  assert.deepEqual(db.cashflowTotals(), {
    deposits: 1000n, payouts: 0n, swept: 400n, recalled: 460n,
    simulatedYield: 25n, unattributed: 50n, sweepCount: 1, recallCount: 1,
  });
  await withServer(db, async (base) => {
    const q = "mode=blend&liquid=1110&bTokens=0&bRate=1000000000000&netSuppliedPrincipal=-60&cycles=1&max_withdrawable=0";
    const res = await fetch(`${base}/reconcile?${q}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;
    // Old MTM fields unchanged in meaning.
    assert.equal(body.mode, "blend-mark-to-market");
    assert.equal(body.blendValue, "0");
    assert.equal(body.accruedYield, "60");
    assert.equal(body.surplus, "60");
    assert.equal(body.reconciled, true);
    // Additive two-proof fields.
    assert.equal(body.classification, "SOLVENT_WITH_YIELD");
    assert.equal(body.two_proof_verified, true);
    assert.equal(body.cashflow_delta, "0");
    assert.equal(body.net_swept_principal, "-60");
    assert.equal(body.customer_principal, "1050");
    assert.equal(body.blend_mtm, "0");
    assert.equal(body.proof_a.simulated_yield, "25");
    assert.equal(body.proof_b.liabilities, "1050");
    assert.equal(body.serviceable_coverage_bps, "10571"); // floor(1110*10000/1050)
    assert.equal(body.net_supplied_principal_matches_ledger, true);
  });
  db.close();
});

test("two-proof API: LEDGER_DRIFT precedence, old fields kept, coverage rules", async () => {
  const db = new LedgerDb(":memory:");
  entry(db, "d1", "deposit", 1000n, 1n); // no sweep entry recorded
  await withServer(db, async (base) => {
    // MTM alone looks solvent (950 liquid + 102 blend vs 1000 owed), but
    // liquid + net swept (0) != principal (1000): an entry is missing.
    const q = "mode=blend&liquid=950&bTokens=100&bRate=1020000000000&netSuppliedPrincipal=100&cycles=1&maxWithdrawable=50";
    const body = (await (await fetch(`${base}/reconcile?${q}`)).json()) as Record<string, any>;
    assert.equal(body.surplus, "52");
    assert.equal(body.reconciled, true); // old field: MTM-only view
    assert.equal(body.classification, "LEDGER_DRIFT"); // two-proof view wins
    assert.equal(body.two_proof_verified, false);
    assert.equal(body.cashflow_delta, "-50");
    assert.equal(body.net_supplied_principal_matches_ledger, false);
    assert.equal(body.serviceable_coverage_bps, "10000"); // (950+50)*10000/1000

    // No maxWithdrawable supplied => coverage null, never blendMtm.
    const noCov = (await (await fetch(
      `${base}/reconcile?mode=blend&liquid=950&bTokens=100&bRate=1020000000000&netSuppliedPrincipal=100&cycles=1`,
    )).json()) as Record<string, any>;
    assert.equal(noCov.max_withdrawable, null);
    assert.equal(noCov.serviceable_coverage_bps, null);

    // Conflicting spellings of the same input are rejected.
    assert.equal((await fetch(`${base}/reconcile?${q}&max_withdrawable=51`)).status, 400);
  });
  db.close();
});

test("two-proof API: dust boundary -k / -k-1 deficit; liabilities 0 coverage null", async () => {
  const db = new LedgerDb(":memory:");
  entry(db, "d1", "deposit", 1000n, 1n);
  entry(db, "s1", "sweep", 1000n);
  await withServer(db, async (base) => {
    const mk = (bTokens: number) =>
      `mode=blend&liquid=0&bTokens=${bTokens}&bRate=1000000000000&netSuppliedPrincipal=1000&cycles=3`;
    const atBound = (await (await fetch(`${base}/reconcile?${mk(994)}`)).json()) as Record<string, any>;
    assert.equal(atBound.surplus, "-6");
    assert.equal(atBound.k_sweeps, "6"); // 3 cycles * 2 stroops, capped per cycle
    assert.equal(atBound.dust_bound_stroops, "6");
    assert.equal(atBound.classification, "SOLVENT_WITHIN_DUST");
    assert.equal(atBound.two_proof_verified, true);

    const pastBound = (await (await fetch(`${base}/reconcile?${mk(993)}`)).json()) as Record<string, any>;
    assert.equal(pastBound.surplus, "-7");
    assert.equal(pastBound.classification, "SOLVENCY_DEFICIT");
    assert.equal(pastBound.two_proof_verified, false);
    assert.equal(pastBound.cashflow_delta, "0"); // deficit, not drift
  });
  db.close();

  const empty = new LedgerDb(":memory:");
  await withServer(empty, async (base) => {
    const body = (await (await fetch(
      `${base}/reconcile?mode=blend&liquid=0&bTokens=0&bRate=1000000000000&netSuppliedPrincipal=0&max_withdrawable=50`,
    )).json()) as Record<string, any>;
    assert.equal(body.proof_b.liabilities, "0");
    assert.equal(body.classification, "SOLVENT_WITHIN_DUST");
    assert.equal(body.serviceable_assets, "50");
    assert.equal(body.serviceable_coverage_bps, null);
  });
  empty.close();
});
