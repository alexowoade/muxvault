import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployGuardDecision, saveState, type DeploymentState } from "../lib.js";

const recorded = {
  network: "testnet",
  contracts: { omnibusVault: { contractId: "CEXAMPLE" } },
} as unknown as DeploymentState;

test("guard refuses redeploy over recorded contract IDs without flag", () => {
  assert.equal(deployGuardDecision(recorded, []).allowed, false);
  assert.match(deployGuardDecision(recorded, []).reason, /--force-redeploy/);
});

test("guard allows only with explicit --force-redeploy", () => {
  assert.equal(deployGuardDecision(recorded, ["--force-redeploy"]).allowed, true);
});

test("guard allows fresh deploy with no recorded contracts", () => {
  assert.equal(deployGuardDecision({ network: "testnet" } as DeploymentState, []).allowed, true);
});

test("saveState writes atomically via temp + rename, no tmp left", () => {
  const dir = mkdtempSync(join(tmpdir(), "muxvault-state-"));
  const path = join(dir, "testnet.json");
  saveState(recorded, path);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).contracts.omnibusVault.contractId, "CEXAMPLE");
  assert.deepEqual(readdirSync(dir), ["testnet.json"]);
});
