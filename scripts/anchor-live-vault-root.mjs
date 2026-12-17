// Operator: anchor the live Proof Vault Poseidon root on the deployed
// solvency-verifier, dry-run verify_proof, consume once, confirm replay
// rejects #4, extend TTLs. Testnet only. Admin secret from gitignored
// deployments/zk-solvency-keys.json, never printed. Idempotent: skips
// anchor if root already anchored, skips consume if nullifier spent.
// Run: cd scripts && node anchor-live-vault-root.mjs
import {
  Account, Address, Keypair, Networks, Operation, SorobanDataBuilder,
  TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const VERIFIER = "CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY";
const server = new rpc.Server(process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org");
const fixture = JSON.parse(readFileSync(join(repoRoot, "fixtures/live-proof-soroban.json"), "utf8"));
const keys = JSON.parse(readFileSync(join(repoRoot, "deployments/zk-solvency-keys.json"), "utf8"));
const admin = Keypair.fromSecret(keys.adminDeployerSecret);
const hex = (h) => Buffer.from(h, "hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(label, fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const msg = String(e?.message ?? e);
      if (i < 3 && (/429/.test(msg) || /-32001/.test(msg) || /processing limit/i.test(msg))) {
        await sleep([2000, 4000, 8000][i]); continue;
      }
      throw new Error(`${label}: ${msg}`);
    }
  }
}
function invokeTx(source, fn, args) {
  return new TransactionBuilder(source, { fee: "1000000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: VERIFIER, function: fn, args }))
    .setTimeout(300).build();
}
async function simulate(fn, args) {
  const tx = invokeTx(new Account(admin.publicKey(), "0"), fn, args);
  return withRetry(`simulate ${fn}`, () => server.simulateTransaction(tx));
}
async function read(fn, args = []) {
  const sim = await simulate(fn, args);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error}`);
  return scValToNative(sim.result.retval);
}
async function submit(fn, args) {
  const account = await withRetry("getAccount", () => server.getAccount(admin.publicKey()));
  const tx = invokeTx(account, fn, args);
  const sim = await withRetry(`simulate ${fn}`, () => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} simulation: ${sim.error}`);
  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(admin);
  const sent = await withRetry("sendTransaction", () => server.sendTransaction(assembled));
  if (sent.status === "ERROR") throw new Error(`send ${fn} ERROR ${sent.hash}`);
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${fn} FAILED on-chain: ${sent.hash}`);
    }
  }
  throw new Error(`${fn} ${sent.hash} not confirmed`);
}

const proofScVal = () => xdr.ScVal.scvMap(["a", "b", "c"].map((k) =>
  new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: nativeToScVal(hex(fixture.proof[k])) })));
const inputsScVal = (inputs) =>
  xdr.ScVal.scvVec(inputs.map((h) => nativeToScVal(hex(h))));

const result = { verifier: VERIFIER, root: fixture.publicInputs[0], nullifier: fixture.publicInputs[1] };

// 0. Admin must match on-chain admin.
const onChainAdmin = await read("admin");
if (onChainAdmin !== admin.publicKey()) throw new Error(`admin mismatch: chain ${onChainAdmin}`);
console.log("admin matches", onChainAdmin);

// 1. Anchor root (skip if already anchored).
const currentRoot = Buffer.from(await read("anchored_root")).toString("hex");
console.log("current anchored root", currentRoot);
if (currentRoot === fixture.publicInputs[0]) {
  console.log("root already anchored, skipping anchor_root");
} else {
  const r = await submit("anchor_root", [nativeToScVal(hex(fixture.publicInputs[0]))]);
  result.anchorTx = r.hash; result.anchorLedger = r.ledger;
  console.log("anchor_root tx", r.hash, "ledger", r.ledger);
}

// 2. Dry-run verify_proof must be true; tamper must be false.
const valid = await read("verify_proof", [proofScVal(), inputsScVal(fixture.publicInputs)]);
console.log("verify_proof simulate:", valid);
if (valid !== true) throw new Error("verify_proof did not return true, stop before consume");
const tampered = [...fixture.publicInputs];
tampered[2] = (BigInt("0x" + tampered[2]) + 1n).toString(16).padStart(64, "0");
const tamperResult = await read("verify_proof", [proofScVal(), inputsScVal(tampered)]);
console.log("verify_proof tamper +1 stroop simulate:", tamperResult);
if (tamperResult !== false) throw new Error("tamper did not return false");

// 3. Consume once (skip if already spent).
const spent = await read("is_nullifier_spent", [nativeToScVal(hex(fixture.publicInputs[1]))]);
console.log("is_nullifier_spent before consume:", spent);
if (spent) {
  console.log("nullifier already spent, skipping consume");
} else {
  const r = await submit("verify_and_consume", [proofScVal(), inputsScVal(fixture.publicInputs)]);
  result.consumeTx = r.hash; result.consumeLedger = r.ledger;
  console.log("verify_and_consume tx", r.hash, "ledger", r.ledger,
    "return", r.returnValue ? scValToNative(r.returnValue) : null);
}

// 4. Replay simulate must reject #4; flipped root must reject #3.
const replay = await simulate("verify_and_consume", [proofScVal(), inputsScVal(fixture.publicInputs)]);
console.log("replay simulate error:", rpc.Api.isSimulationError(replay) ? replay.error.slice(0, 300) : "NO ERROR (unexpected)");
if (!rpc.Api.isSimulationError(replay) || !/#4/.test(replay.error)) throw new Error("replay did not reject #4");
const flipped = [...fixture.publicInputs];
flipped[0] = (BigInt("0x" + flipped[0]) ^ 1n).toString(16).padStart(64, "0");
const mismatch = await simulate("verify_and_consume", [proofScVal(), inputsScVal(flipped)]);
console.log("flipped-root simulate error:", rpc.Api.isSimulationError(mismatch) ? mismatch.error.slice(0, 300) : "NO ERROR (unexpected)");
if (!rpc.Api.isSimulationError(mismatch) || !/#3/.test(mismatch.error)) throw new Error("flipped root did not reject #3");

// 5. Extend TTL: instance + code + spent-nullifier persistent entry.
const contractAddr = Address.fromString(VERIFIER).toScAddress();
const instanceKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: contractAddr, key: xdr.ScVal.scvLedgerKeyContractInstance(),
  durability: xdr.ContractDataDurability.persistent,
}));
const nullifierKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: contractAddr,
  key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("SpentNullifier"), nativeToScVal(hex(fixture.publicInputs[1]))]),
  durability: xdr.ContractDataDurability.persistent,
}));
const record = JSON.parse(readFileSync(join(repoRoot, "deployments/zk-solvency.json"), "utf8"));
const wasmHash = hex(record.solvencyVerifier.wasmHash);
const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
const allKeys = [instanceKey, codeKey, nullifierKey];
const before = await withRetry("getLedgerEntries all", () => server.getLedgerEntries(...allKeys));
console.log("TTL before:", before.entries.map((e) => e.liveUntilLedgerSeq), "latest", before.latestLedger);
// max_entry_ttl from config; extendTo max-1 (exact max is malformed).
const configKey = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({
  configSettingId: xdr.ConfigSettingId.configSettingStateArchival,
}));
const configRes = await withRetry("getLedgerEntries config", () => server.getLedgerEntries(configKey));
const maxTtl = configRes.entries[0]?.val?.configSetting?.stateArchivalSettings?.maxEntryTtl;
if (!maxTtl) throw new Error("could not read max_entry_ttl");
const extendTo = maxTtl - 1;
const account = await withRetry("getAccount", () => server.getAccount(admin.publicKey()));
const sorobanData = new SorobanDataBuilder().setReadOnly(allKeys).build();
const extendTx = new TransactionBuilder(account, {
  fee: "1000000", networkPassphrase: Networks.TESTNET, sorobanData,
}).addOperation(Operation.extendFootprintTtl({ extendTo })).setTimeout(300).build();
const sim = await withRetry("simulate extend", () => server.simulateTransaction(extendTx));
if (rpc.Api.isSimulationError(sim)) throw new Error(`extend simulation: ${sim.error}`);
const diskReadBytes = before.entries.reduce((s, e) => s + e.val.toXdr().length, 0) + 4096;
const fixed = new SorobanDataBuilder(sim.transactionData.build())
  .setResources(0, diskReadBytes, 0)
  .setResourceFee((BigInt(sim.minResourceFee) + 10_000_000n).toString()).build();
const account2 = await withRetry("getAccount", () => server.getAccount(admin.publicKey()));
const assembled = new TransactionBuilder(account2, {
  fee: "1000000", networkPassphrase: Networks.TESTNET, sorobanData: fixed,
}).addOperation(Operation.extendFootprintTtl({ extendTo })).setTimeout(300).build();
assembled.sign(admin);
const sent = await withRetry("send extend", () => server.sendTransaction(assembled));
if (sent.status === "ERROR") throw new Error(`extend send ERROR ${sent.hash}`);
let extendLedger = null;
for (let i = 0; i < 60; i++) {
  await sleep(2000);
  const got = await server.getTransaction(sent.hash);
  if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) { extendLedger = got.ledger; break; }
  if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`extend FAILED ${sent.hash}`);
}
result.ttlTx = sent.hash; result.ttlLedger = extendLedger;
const after = await withRetry("getLedgerEntries after", () => server.getLedgerEntries(...allKeys));
result.liveUntil = after.entries.map((e) => e.liveUntilLedgerSeq);
console.log("extend TTL tx", sent.hash, "ledger", extendLedger, "liveUntil", result.liveUntil);

writeFileSync(join(repoRoot, "build/live-anchor-result.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
