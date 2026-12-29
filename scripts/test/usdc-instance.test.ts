import { test } from "node:test";
import assert from "node:assert/strict";
import { BLEND_USDC_LABEL, BLEND_USDC_TOKEN_ID, resolveInstance, SEED_AMOUNTS } from "../lib.js";

test("default instance preserves XLM proof paths", () => {
  const inst = resolveInstance([]);
  assert.equal(inst.mode, "proof");
  assert.match(inst.statePath, /testnet-v2\.json$/);
  assert.match(inst.keysPath, /testnet-v2-keys\.json$/);
  assert.equal(inst.assetLabel, "XLM SAC (testnet)");
});

test("--blend-usdc selects separate BlendUSDC instance", () => {
  const inst = resolveInstance(["--blend-usdc"]);
  assert.equal(inst.mode, "blend-usdc");
  assert.equal(inst.tokenId, BLEND_USDC_TOKEN_ID);
  assert.match(inst.statePath, /usdc-testnet\.json$/);
  assert.match(inst.keysPath, /usdc-testnet-keys\.json$/);
  assert.match(inst.assetLabel, /BlendUSDC \(Blend test token, testnet\)/);
  assert.notEqual(inst.assetLabel, "USDC");
});

test("--sandbox unchanged and mutually exclusive with --blend-usdc", () => {
  assert.equal(resolveInstance(["--sandbox"]).mode, "sandbox");
  assert.throws(() => resolveInstance(["--sandbox", "--blend-usdc"]), /mutually exclusive/);
});

test("seed amounts cover payout, sweep and recall shape", () => {
  assert.equal(SEED_AMOUNTS.customer1 + SEED_AMOUNTS.customer2, 200n * 10_000_000n);
  assert.ok(SEED_AMOUNTS.sweep < SEED_AMOUNTS.customer1 + SEED_AMOUNTS.customer2 - SEED_AMOUNTS.payout);
  assert.ok(SEED_AMOUNTS.recall < SEED_AMOUNTS.sweep);
  assert.match(BLEND_USDC_LABEL, /test token/);
});
