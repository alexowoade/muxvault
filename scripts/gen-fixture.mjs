// Deterministic DEV-ONLY fixture generator for solvency_inclusion.circom.
//
// Builds a full depth-10 Poseidon Merkle tree (1024 leaves) where
//   leaf(i) = Poseidon(i, balance_i, salt_i)
// with pseudo balances/salts derived deterministically from i, then emits
// the witness input for customer 42 plus the expected public signals.
//
// WARNING: salts here are deterministic and public. This fixture exists only
// to exercise compile/prove/verify and the Soroban verifier. Production
// salts must be fresh >=128-bit random secrets.
import { buildPoseidon } from "circomlibjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DEPTH = 10;
const N = 1 << DEPTH;
const CUSTOMER_ID = 42n;
const CUSTOMER_BALANCE = 5_000_000_000n; // 500 XLM in stroops
const THRESHOLD = 1_000_000_000n; //        100 XLM in stroops

const poseidon = await buildPoseidon();
const F = poseidon.F;
const hash = (inputs) => F.toObject(poseidon(inputs));

// Deterministic test-only salt (< 2^128) and balance per leaf.
const saltOf = (i) =>
  (BigInt(i + 1) * 0x9e3779b97f4a7c15n + 0x123456789abcdefn) % (1n << 128n);
const balanceOf = (i) =>
  i === Number(CUSTOMER_ID)
    ? CUSTOMER_BALANCE
    : BigInt(((i * 37) % 900) + 1) * 10_000_000n; // 1..900 XLM in stroops

const t0 = Date.now();
let level = [];
for (let i = 0; i < N; i++) {
  level.push(hash([BigInt(i), balanceOf(i), saltOf(i)]));
}
const leavesMs = Date.now() - t0;

// Capture the Merkle path for CUSTOMER_ID while folding the tree.
const pathElements = [];
const pathIndices = [];
let idx = Number(CUSTOMER_ID);
const t1 = Date.now();
while (level.length > 1) {
  const sibling = idx % 2 === 0 ? idx + 1 : idx - 1;
  pathElements.push(level[sibling].toString());
  pathIndices.push(idx % 2);
  const next = [];
  for (let i = 0; i < level.length; i += 2) {
    next.push(hash([level[i], level[i + 1]]));
  }
  level = next;
  idx = Math.floor(idx / 2);
}
const foldMs = Date.now() - t1;
const merkleRoot = level[0];
const nullifierHash = hash([CUSTOMER_ID, saltOf(Number(CUSTOMER_ID))]);

const input = {
  customerId: CUSTOMER_ID.toString(),
  customerBalance: CUSTOMER_BALANCE.toString(),
  salt: saltOf(Number(CUSTOMER_ID)).toString(),
  merklePathElements: pathElements,
  merklePathIndices: pathIndices,
  merkleRoot: merkleRoot.toString(),
  nullifierHash: nullifierHash.toString(),
  minBalanceThreshold: THRESHOLD.toString(),
};
const expectedPublic = {
  merkleRoot: merkleRoot.toString(),
  nullifierHash: nullifierHash.toString(),
  minBalanceThreshold: THRESHOLD.toString(),
  note: "public.json order verified 2026-12-17: [merkleRoot, nullifierHash, minBalanceThreshold]",
};

const root = dirname(dirname(fileURLToPath(import.meta.url)));
mkdirSync(`${root}/fixtures`, { recursive: true });
writeFileSync(`${root}/fixtures/input.json`, JSON.stringify(input, null, 2) + "\n");
writeFileSync(
  `${root}/fixtures/expected-public.json`,
  JSON.stringify(expectedPublic, null, 2) + "\n",
);
console.log(JSON.stringify({ leavesMs, foldMs, ...expectedPublic }, null, 2));
