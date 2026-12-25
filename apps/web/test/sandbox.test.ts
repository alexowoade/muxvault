import assert from "node:assert/strict";
import { test } from "node:test";
// cap84-kit is browser-isomorphic (@noble/hashes SHA-256, no
// node:crypto/Buffer), so the web app imports the kit proof code
// directly; there is no local re-implementation to cross-check.
import {
  buildInclusionProof,
  customerMerkleRoot,
  verifyInclusionProof,
} from "@muxvault/cap84-kit/dist/merkle.js";
import { buildReconciliationReceipt } from "@muxvault/cap84-kit/dist/reconcile.js";
import { runBurnerDeposit, type BurnerDeps, type BurnerState } from "../src/sandbox/burner.js";
import { sandboxConfig, DEFAULT_VAULT_CONTRACT_ID, SANDBOX_ALLOWLISTED_RECIPIENT, VAULTS } from "../src/sandbox/config.js";
import {
  buildRedTeamCases,
  evaluateCase,
  parseContractErrorCode,
  type LiveVaultState,
} from "../src/sandbox/redteam.js";
import { deriveWAddress, parseUint64, U64_MAX } from "../src/sandbox/uint64.js";

test("uint64 parsing accepts full range and rejects non-decimal", () => {
  assert.deepEqual(parseUint64("0"), { ok: true, value: 0n });
  assert.deepEqual(parseUint64(U64_MAX.toString()), { ok: true, value: U64_MAX });
  assert.deepEqual(parseUint64(" 0042 "), { ok: true, value: 42n });
  for (const bad of ["", "-1", "+1", "1.5", "0x10", "1e3", "1 2", (U64_MAX + 1n).toString()]) {
    assert.equal(parseUint64(bad).ok, false, `rejects ${JSON.stringify(bad)}`);
  }
});

test("derive W for any uint64 round-trips, including max", () => {
  for (const id of [0n, 1n, 42n, 9_000_000n, U64_MAX]) {
    const derived = deriveWAddress(DEFAULT_VAULT_CONTRACT_ID, id);
    assert.match(derived.wAddress, /^W/);
    assert.equal(derived.customerId, id);
    assert.equal(derived.baseContractId, DEFAULT_VAULT_CONTRACT_ID);
  }
  // Known seed customer 1 address from deployments/testnet.json.
  assert.equal(
    deriveWAddress(DEFAULT_VAULT_CONTRACT_ID, 1n).wAddress,
    "WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAAAAAAAAE3DA",
  );
});

const LEAVES = [
  { customerId: 1n, balance: 1_100_000_000n },
  { customerId: 2n, balance: 800_000_000n },
  { customerId: 42n, balance: 7_500_000n },
];

test("cap84-kit merkle root + proof + receipt agree in web bundle code path", () => {
  const root = customerMerkleRoot(LEAVES, DEFAULT_VAULT_CONTRACT_ID);
  const proof = buildInclusionProof(DEFAULT_VAULT_CONTRACT_ID, LEAVES, 2n);
  assert.equal(proof.merkleRoot, root);
  assert.equal(verifyInclusionProof(proof), true);
  // snake_case ledger-api shape (GET /customers/:id/proof) verifies too
  const snake = {
    vault: proof.vault,
    customer: proof.customer,
    balance: proof.balance,
    merkle_root: proof.merkleRoot,
    siblings: proof.siblings,
  };
  assert.equal(verifyInclusionProof(snake), true);
  // Receipt rebuilt from the same leaves carries the same root.
  const receipt = buildReconciliationReceipt({
    vaultContractId: DEFAULT_VAULT_CONTRACT_ID,
    customers: LEAVES,
    onChainTotal: LEAVES.reduce((sum, c) => sum + c.balance, 0n),
  });
  assert.equal(receipt.merkleRoot, root);
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.reconciled, true);
});

test("merkle verifier rejects tampered balance, vault, root, garbage", () => {
  const proof = buildInclusionProof(DEFAULT_VAULT_CONTRACT_ID, LEAVES, 1n);
  const tampered = { ...proof, balance: (BigInt(proof.balance) + 1n).toString() };
  assert.equal(verifyInclusionProof(tampered), false);
  const wrongVault = { ...proof, vault: "CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY" };
  assert.equal(verifyInclusionProof(wrongVault), false);
  assert.equal(verifyInclusionProof({ ...proof, merkleRoot: "0".repeat(64) }), false);
  assert.equal(verifyInclusionProof(null as never), false);
  assert.equal(verifyInclusionProof({ vault: "nope" } as never), false);
  assert.equal(verifyInclusionProof({ ...proof, customer: "001" }), false);
});

const LIVE_STATE: LiveVaultState = {
  frozen: false,
  liquid: 1_600_000_000n,
  yieldBalance: 350_000_000n,
  total: 1_950_000_000n,
  maxTxAmount: 500_000_000n,
  dailyLimit: 1_000_000_000n,
  reserveFloorBps: 2000,
  recipientAllowlisted: true,
  adapterAllowlisted: false,
  latestLedger: 6_275_704,
};

test("live red-team cases derive amounts from live state, 4 expected errors", () => {
  const cases = buildRedTeamCases(LIVE_STATE, "CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY", SANDBOX_ALLOWLISTED_RECIPIENT);
  assert.deepEqual(cases.map((c) => c.expectedCode), [10, 9, 12, 8]);
  assert.ok(cases.every((c) => c.inconclusiveReason === null));
  assert.match(cases[0]!.detail, /500000001/);
  const frozen = buildRedTeamCases({ ...LIVE_STATE, frozen: true }, "CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY", SANDBOX_ALLOWLISTED_RECIPIENT);
  assert.ok(frozen.every((c) => c.inconclusiveReason?.includes("VaultFrozen")));
  const noLiquid = buildRedTeamCases({ ...LIVE_STATE, liquid: 0n }, "CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY", SANDBOX_ALLOWLISTED_RECIPIENT);
  assert.match(noLiquid[2]!.inconclusiveReason!, /liquid/);
});

test("contract error parsing + evaluation matched/mismatched/inconclusive", () => {
  assert.equal(parseContractErrorCode("HostError: Error(Contract, #10)"), 10);
  assert.equal(parseContractErrorCode("something else"), null);
  assert.equal(parseContractErrorCode(null), null);
  const [first] = buildRedTeamCases(LIVE_STATE, "CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY", SANDBOX_ALLOWLISTED_RECIPIENT);
  const matched = evaluateCase(first!, "HostError: Error(Contract, #10)", 123);
  assert.equal(matched.status, "matched");
  assert.equal(matched.observedError, "ExceedsMaxTx");
  assert.equal(matched.submitted, false);
  assert.equal(evaluateCase(first!, null, 123).status, "mismatched");
  const inconclusive = evaluateCase(
    { ...first!, inconclusiveReason: "precondition" },
    "HostError: Error(Contract, #10)",
    123,
  );
  assert.equal(inconclusive.status, "inconclusive");
});

function mockDeps(overrides: Partial<BurnerDeps> = {}): BurnerDeps {
  return {
    generate: () => ({ publicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", sign: () => {} }),
    friendbotFund: async () => {},
    getSequence: async () => "100",
    simulate: async (tx) => ({ error: null, assembled: tx }),
    send: async () => ({ hash: "abc123", status: "PENDING", error: null }),
    pollTx: async () => ({ status: "SUCCESS", ledger: 999 }),
    pollEvent: async () => ({ found: true, ledger: 999 }),
    sleep: async () => {},
    ...overrides,
  };
}

const W42 = deriveWAddress(DEFAULT_VAULT_CONTRACT_ID, 42n).wAddress;

test("burner flow confirms only after SUCCESS + event observed", async () => {
  const stages: string[] = [];
  let polls = 0;
  const deps = mockDeps({
    pollTx: async () => (++polls < 3 ? { status: "NOT_FOUND", ledger: null } : { status: "SUCCESS", ledger: 999 }),
  });
  const final = await runBurnerDeposit(
    sandboxConfig(),
    deps,
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
    (s: BurnerState) => stages.push(s.stage),
    { pollIntervalMs: 0 },
  );
  assert.equal(final.stage, "confirmed");
  assert.equal(final.eventObserved, true);
  assert.equal(final.attributionPending, false);
  assert.equal(final.ledger, 999);
  assert.match(final.explorerUrl!, /stellar\.expert\/explorer\/testnet\/tx\/abc123/);
  assert.ok(stages.indexOf("polling-tx") < stages.indexOf("confirmed"));
  assert.equal(stages.filter((s) => s === "confirmed").length, 1);
});

test("burner flow: confirmed but attribution pending when event unseen", async () => {
  const deps = mockDeps({ pollEvent: async () => ({ found: false, ledger: null }) });
  const final = await runBurnerDeposit(
    sandboxConfig(),
    deps,
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
    () => {},
    { pollIntervalMs: 0, eventPollAttempts: 2 },
  );
  assert.equal(final.stage, "confirmed");
  assert.equal(final.eventObserved, false);
  assert.equal(final.attributionPending, true);
  assert.match(final.detail, /not claimed/);
});

test("burner flow failures name their stage and never confirm", async () => {
  const friendbotFail = await runBurnerDeposit(
    sandboxConfig(),
    mockDeps({ friendbotFund: async () => { throw new Error("Friendbot HTTP 400"); } }),
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
  );
  assert.equal(friendbotFail.stage, "failed");
  assert.match(friendbotFail.detail, /funding-friendbot/);

  const simFail = await runBurnerDeposit(
    sandboxConfig(),
    mockDeps({ simulate: async () => ({ error: "insufficient balance", assembled: null }) }),
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
  );
  assert.equal(simFail.stage, "failed");
  assert.match(simFail.detail, /simulating/);
  assert.equal(simFail.txHash, null);

  const txFail = await runBurnerDeposit(
    sandboxConfig(),
    mockDeps({ pollTx: async () => ({ status: "FAILED", ledger: null }) }),
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
    () => {},
    { pollIntervalMs: 0 },
  );
  assert.equal(txFail.stage, "failed");
  assert.match(txFail.error!, /FAILED on-chain/);

  const timeout = await runBurnerDeposit(
    sandboxConfig(),
    mockDeps({ pollTx: async () => ({ status: "NOT_FOUND", ledger: null }) }),
    { wAddress: W42, customerId: 42n, amountStroops: 10_000_000n },
    () => {},
    { pollIntervalMs: 0, txPollAttempts: 2 },
  );
  assert.equal(timeout.stage, "failed");
  assert.match(timeout.error!, /do not assume success/);

  const badAmount = await runBurnerDeposit(sandboxConfig(), mockDeps(), {
    wAddress: W42,
    customerId: 42n,
    amountStroops: 0n,
  });
  assert.equal(badAmount.stage, "failed");
});

test("sandbox config is testnet-only with BlendUSDC labelled", () => {
  const config = sandboxConfig();
  assert.equal(config.vaultContractId, DEFAULT_VAULT_CONTRACT_ID);
  assert.match(config.rpcUrl, /testnet/);
  assert.match(config.friendbotUrl, /friendbot/);
  const blend = sandboxConfig({
    VITE_TOKEN_CONTRACT_ID: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
  });
  assert.match(blend.tokenLabel, /^BlendUSDC \(Blend test token/);
});

import { runMlDsaDemo, flipOneByte } from "../src/sandbox/mldsa.js";
import { buildX402Challenge, unlockReceipt } from "../src/sandbox/x402.js";
test("ML-DSA-65 browser sign verify tamper", () => {
  const d = runMlDsaDemo(123);
  assert.equal(d.publicKey.length, 1952);
  assert.equal(d.signature.length, 3309);
  assert.equal(d.localVerify, true);
  assert.equal(d.tamperVerify, false);
  assert.notDeepEqual(flipOneByte(d.signature), d.signature);
});
test("x402 challenge and unlock receipt", () => {
  const ch = buildX402Challenge("CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", "WTEST", "777");
  assert.equal(ch.status, 402); assert.equal(ch.amount, "1000000");
  const r = unlockReceipt(ch, "abc", 1);
  assert.equal(r.status, 200); assert.equal(r.settlement.attributionObserved, true); assert.equal(r.settlement.to_muxed_id, "777"); assert.ok(!("vaultDeltaStroops" in r));
});

import { ZK_PROOF_HEX, ZK_PUBLIC_INPUTS_HEX, hexToBytes, zkConsumeInputs, zkPublicInputs } from "../src/sandbox/zk.js";
test("ZK Proof C fixture shape and threshold tamper", () => {
  assert.equal(hexToBytes(ZK_PROOF_HEX.a).length, 64);
  assert.equal(hexToBytes(ZK_PROOF_HEX.b).length, 128);
  assert.equal(hexToBytes(ZK_PROOF_HEX.c).length, 64);
  assert.equal(ZK_PUBLIC_INPUTS_HEX.length, 3);
  const good = zkPublicInputs(false); const bad = zkPublicInputs(true);
  assert.equal(good[2]![31], 0x00); assert.equal(bad[2]![31], 0x01);
  assert.deepEqual(bad[0], good[0]); assert.deepEqual(bad[1], good[1]);
  const replay = zkConsumeInputs("replay"); const flipped = zkConsumeInputs("rootMismatch");
  assert.deepEqual(replay, good);
  assert.equal(flipped[0]![31], (good[0]![31] ?? 0) ^ 0x01);
  assert.deepEqual(flipped[1], good[1]); assert.deepEqual(flipped[2], good[2]);
});

import { readFileSync } from "node:fs";
test("red-team uses the recipient each vault really allowlisted at seed", () => {
  for (const [choice, file] of [["proof", "testnet-v2.json"], ["sandbox", "sandbox.json"]] as const) {
    const record = JSON.parse(readFileSync(new URL(`../../../deployments/${file}`, import.meta.url), "utf8"));
    assert.equal(VAULTS[choice].vaultContractId, record.contracts.omnibusVault.contractId);
    assert.equal(VAULTS[choice].allowlistedRecipient, record.accounts.payoutRecipient);
  }
});
test("x402 browser receipt never presents itself as an HTTP response", () => {
  const ch = buildX402Challenge("CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", "WTEST", "777");
  assert.match(unlockReceipt(ch, "abc", 1).label, /not an HTTP response/);
});
