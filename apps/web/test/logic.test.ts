import assert from "node:assert/strict";
import { test } from "node:test";
import { explorerTxUrl, stroopsToXlm, truncateAddress, xlmToStroops } from "../src/format.js";
import { resolveDataMode, resolveMode, snapshotSourceLabel } from "../src/mode.js";
import { simulateGuardianFreeze, simulatePayout, simulateSweep, type PolicyState } from "../src/policy.js";
import { proofPath } from "../src/api.js";

test("stroops formatting is exact, no floats", () => {
  assert.equal(stroopsToXlm(0n), "0");
  assert.equal(stroopsToXlm(10_000_000n), "1");
  assert.equal(stroopsToXlm(7_500_000n), "0.75");
  assert.equal(stroopsToXlm(1n), "0.0000001");
  assert.equal(stroopsToXlm(12_345_678_900_000n), "1,234,567.89");
  assert.equal(stroopsToXlm(-5_000_000n), "-0.5");
});

test("xlm input parsing", () => {
  assert.equal(xlmToStroops("0.5"), 5_000_000n);
  assert.equal(xlmToStroops("12"), 120_000_000n);
  assert.equal(xlmToStroops("0.0000001"), 1n);
  assert.equal(xlmToStroops("0.00000001"), null);
  assert.equal(xlmToStroops("abc"), null);
  assert.equal(xlmToStroops("-1"), null);
});

test("explorer link only when tx hash present", () => {
  assert.equal(explorerTxUrl(null), null);
  assert.match(explorerTxUrl("abc123")!, /stellar\.expert\/explorer\/testnet\/tx\/abc123/);
  assert.equal(truncateAddress("WAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSAAAAAAE4OZJEAHUAY"), "WAAQEAYE…EAHUAY");
});

test("mode labelling: fixture never badged as api", () => {
  assert.equal(resolveMode({ demoFlag: true, apiReachable: true }).badge, "DEMO FIXTURE");
  assert.equal(resolveMode({ demoFlag: false, apiReachable: false }).badge, "DEMO FIXTURE");
  assert.equal(resolveMode({ demoFlag: false, apiReachable: true }).badge, "LEDGER-API");
  // Regression: plain production build (no VITE_DATA_MODE) must default
  // to browser-direct, never probe ledger-api and fall back to fixture.
  assert.equal(resolveDataMode(undefined, true), "browser-direct");
  assert.equal(resolveMode({ demoFlag: false, apiReachable: false, dataMode: resolveDataMode(undefined, true) }).badge, "BROWSER-DIRECT");
  assert.equal(resolveDataMode("ledger-api", true), "ledger-api");
  assert.equal(resolveDataMode(undefined, false), undefined);
  assert.equal(snapshotSourceLabel("fixture"), "snapshot source: fixture");
  assert.equal(snapshotSourceLabel("not_configured"), "snapshot source: not_configured");
});

const base: PolicyState = {
  frozen: false,
  liquid: 6_500_000n,
  yieldBalance: 4_000_000n,
  maxTxAmount: 5_000_000n,
  dailyLimit: 20_000_000n,
  dailySpent: 500_000n,
  reserveFloorBps: 2000,
  allowlisted: true,
};

test("policy simulator mirrors contract VaultError names and order", () => {
  assert.deepEqual(simulatePayout(base, 5_000_001n), {
    ok: false, error: "ExceedsMaxTx", detail: "amount > maxTxAmount (5000000)",
  });
  assert.equal((simulatePayout({ ...base, allowlisted: false }, 1n) as { error: string }).error, "RecipientNotAllowlisted");
  assert.equal((simulatePayout({ ...base, frozen: true }, 99_000_000n) as { error: string }).error, "VaultFrozen");
  assert.equal((simulatePayout(base, 0n) as { error: string }).error, "AmountNotPositive");
  assert.equal(simulatePayout(base, 1_000_000n).ok, true);
});

test("reserve floor sweep simulation", () => {
  // total 10.5M, floor 20% => liquid after sweep must stay >= 2.1M
  assert.equal((simulateSweep(base, 6_500_000n) as { error: string }).error, "ReserveFloorBreach");
  assert.equal(simulateSweep(base, 4_400_000n).ok, true); // leaves exactly 2.1M
  assert.equal((simulateSweep(base, 4_400_001n) as { error: string }).error, "ReserveFloorBreach");
});

test("guardian freeze simulation", () => {
  assert.equal(simulateGuardianFreeze(base).ok, true);
  assert.match(simulateGuardianFreeze({ ...base, frozen: true }).detail, /already frozen/);
});

test("proof path is the ledger-api route, not the vite proxy prefix", () => {
  assert.equal(proofPath("1"), "/customers/1/proof");
  assert.equal(proofPath("42"), "/customers/42/proof");
  assert.ok(!proofPath("1").startsWith("/api/"));
});

import { yieldNote } from "../src/format.js";
test("yield note shows live accrual only for a live snapshot", () => {
  assert.match(yieldNote("live", "318641744"), /^\+1\.8641744 XLM accrued on 30 XLM since 2026-12-16 · live/);
  for (const [source, value] of [["recorded-manifest", "318641744"], ["fixture", "318641744"], ["live", "300000000"]] as const) {
    assert.match(yieldNote(source, value), /1,810 stroops accrued at seed/);
  }
});
