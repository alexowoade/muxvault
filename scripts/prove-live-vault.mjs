// Builds a depth-10 Poseidon Merkle tree from the real Proof Vault
// customer balances, generates a Groth16 proof with the EXISTING dev
// proving key (build/solvency_final.zkey in $ZK_HOME), verifies it
// against fixtures/verification_key.json, and prints Soroban-ready hex.
//
// Operator-only: judges never need this (verify-all uses committed
// fixtures). $ZK_HOME must contain build/solvency_final.zkey,
// build/solvency_inclusion_js/ and node_modules/{snarkjs,circomlibjs}.
// Default: repo root if build/ exists there, else ../muxvault-zk-scratch.
// WARNING: re-running scripts/build-zk.sh creates a NEW verifying key
// and would force a solvency-verifier redeploy. This script refuses to
// run if the zkey's exported VK differs from fixtures/verification_key.json.
//
// Secrets: fresh >=128-bit random salt per customer, written only to
// gitignored build/live-salts.json + build/live-input.json. Never commit
// or print them. Only fixtures/live-proof-soroban.json (public proof +
// public inputs) is committed. Balances themselves are public seed
// records (deployments/testnet-v2.json); the salt is what stops leaf
// brute-forcing, and the proof reveals only balance >= threshold.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const zkHome = resolve(
  process.env.ZK_HOME ??
    (existsSync(join(repoRoot, "build/solvency_final.zkey"))
      ? repoRoot
      : join(repoRoot, "../muxvault-zk-scratch")),
);
const zkey = join(zkHome, "build/solvency_final.zkey");
const witnessJs = join(zkHome, "build/solvency_inclusion_js/generate_witness.js");
const witnessWasm = join(zkHome, "build/solvency_inclusion_js/solvency_inclusion.wasm");
const snarkjs = join(zkHome, "node_modules/.bin/snarkjs");
for (const p of [zkey, witnessJs, witnessWasm, snarkjs]) {
  if (!existsSync(p)) {
    console.error(`Missing proving artifact: ${p}\nSet ZK_HOME to the dir holding build/ + node_modules (snarkjs, circomlibjs). Stop: do not rebuild the setup, that changes the VK.`);
    process.exit(1);
  }
}

// Step 0 gate: exported VK must match the deployed verifier's VK.
mkdirSync(join(repoRoot, "build"), { recursive: true });
execFileSync(snarkjs, ["zkey", "export", "verificationkey", zkey, join(repoRoot, "build/check_vk.json")], { stdio: "inherit" });
const vkA = readFileSync(join(repoRoot, "fixtures/verification_key.json"), "utf8");
const vkB = readFileSync(join(repoRoot, "build/check_vk.json"), "utf8");
if (vkA !== vkB) {
  console.error("VK MISMATCH: zkey does not match fixtures/verification_key.json. Stop, do not anchor.");
  process.exit(1);
}
console.log("VK MATCHES DEPLOYED CONTRACT");

const { buildPoseidon } = await import(
  pathToFileURL(join(zkHome, "node_modules/circomlibjs/src/poseidon.js")).href
).catch(async () =>
  import(pathToFileURL(join(zkHome, "node_modules/circomlibjs/build/main.cjs")).href),
);

const DEPTH = 10;
const N = 1 << DEPTH;

// Balances: argv file [{customerId, balanceStroops}] or default recorded
// Proof Vault seed balances (deployments/testnet-v2.json).
let rawCustomers;
if (process.argv[2]) {
  rawCustomers = JSON.parse(readFileSync(process.argv[2], "utf8"));
} else {
  const state = JSON.parse(readFileSync(join(repoRoot, "deployments/testnet-v2.json"), "utf8"));
  rawCustomers = state.seed.reconcile.customerBalances.map((c) => ({
    customerId: String(c.id),
    balanceStroops: c.balanceStroops,
  }));
}
if (!Array.isArray(rawCustomers) || rawCustomers.length === 0 || rawCustomers.length > N) {
  throw new Error(`Expected 1..${N} customer records`);
}
const customers = rawCustomers
  .map((c) => ({ customerId: BigInt(c.customerId), balance: BigInt(c.balanceStroops ?? c.balance) }))
  .filter((c) => c.balance > 0n)
  .sort((a, b) => (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0));

const proveIndex = Number(process.argv[3] ?? 0);
const target = customers[proveIndex];
if (!target) throw new Error(`Invalid proveIndex ${proveIndex}`);
// Default threshold 50 XLM: both seed customers clear it, so the public
// threshold alone does not identify which customer proved.
const threshold = process.argv[4] ? BigInt(process.argv[4]) : 500_000_000n;
if (threshold <= 0n || threshold > target.balance) {
  throw new Error(`Threshold ${threshold} must be in 1..${target.balance}`);
}

const poseidon = await buildPoseidon();
const F = poseidon.F;
const H = (xs) => F.toObject(poseidon(xs));

const secrets = customers.map((c) => ({
  ...c,
  salt: BigInt("0x" + randomBytes(16).toString("hex")),
}));

let level = new Array(N).fill(0n);
for (let i = 0; i < secrets.length; i++) {
  level[i] = H([secrets[i].customerId, secrets[i].balance, secrets[i].salt]);
}
const pathElements = [];
const pathIndices = [];
let idx = proveIndex;
while (level.length > 1) {
  const sibling = idx % 2 === 0 ? idx + 1 : idx - 1;
  pathElements.push(level[sibling].toString());
  pathIndices.push(idx % 2);
  const next = new Array(level.length / 2);
  for (let i = 0; i < level.length; i += 2) next[i / 2] = H([level[i], level[i + 1]]);
  level = next;
  idx = Math.floor(idx / 2);
}
const merkleRoot = level[0];
const nullifierHash = H([target.customerId, secrets[proveIndex].salt]);

const witnessInput = {
  customerId: target.customerId.toString(),
  customerBalance: target.balance.toString(),
  salt: secrets[proveIndex].salt.toString(),
  merklePathElements: pathElements,
  merklePathIndices: pathIndices,
  merkleRoot: merkleRoot.toString(),
  nullifierHash: nullifierHash.toString(),
  minBalanceThreshold: threshold.toString(),
};

writeFileSync(join(repoRoot, "build/live-salts.json"),
  JSON.stringify(secrets.map((s) => ({
    customerId: s.customerId.toString(),
    balanceStroops: s.balance.toString(),
    salt: s.salt.toString(),
  })), null, 2) + "\n", { mode: 0o600 });
writeFileSync(join(repoRoot, "build/live-input.json"),
  JSON.stringify(witnessInput, null, 2) + "\n", { mode: 0o600 });

execFileSync("node", [witnessJs, witnessWasm,
  join(repoRoot, "build/live-input.json"), join(repoRoot, "build/live-witness.wtns")],
  { stdio: "inherit" });
execFileSync(snarkjs, ["groth16", "prove", zkey,
  join(repoRoot, "build/live-witness.wtns"),
  join(repoRoot, "build/live-proof.json"),
  join(repoRoot, "build/live-public.json")], { stdio: "inherit" });
execFileSync(snarkjs, ["groth16", "verify",
  join(repoRoot, "fixtures/verification_key.json"),
  join(repoRoot, "build/live-public.json"),
  join(repoRoot, "build/live-proof.json")], { stdio: "inherit" });

const be32 = (dec) => BigInt(dec).toString(16).padStart(64, "0");
const proof = JSON.parse(readFileSync(join(repoRoot, "build/live-proof.json"), "utf8"));
const pub = JSON.parse(readFileSync(join(repoRoot, "build/live-public.json"), "utf8"));
const soroban = {
  label: "Live Proof Vault Poseidon root, real seed customer balances, private random salts (gitignored build/). DEV SINGLE-PARTY SETUP, not for real funds.",
  vault: "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD",
  customerCount: customers.length,
  totalVaultCustomerStroops: customers.reduce((a, c) => a + c.balance, 0n).toString(),
  minBalanceThresholdStroops: threshold.toString(),
  proof: {
    a: be32(proof.pi_a[0]) + be32(proof.pi_a[1]),
    b: be32(proof.pi_b[0][1]) + be32(proof.pi_b[0][0]) + be32(proof.pi_b[1][1]) + be32(proof.pi_b[1][0]),
    c: be32(proof.pi_c[0]) + be32(proof.pi_c[1]),
  },
  publicInputs: pub.map(be32),
};
writeFileSync(join(repoRoot, "fixtures/live-proof-soroban.json"),
  JSON.stringify(soroban, null, 2) + "\n");
console.log("Wrote fixtures/live-proof-soroban.json");
console.log("Anchored root hex:", soroban.publicInputs[0]);
console.log("Nullifier hex:    ", soroban.publicInputs[1]);
console.log("Threshold hex:    ", soroban.publicInputs[2]);
