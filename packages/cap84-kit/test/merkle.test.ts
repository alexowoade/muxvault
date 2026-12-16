import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildInclusionProof,
  customerLeafHash,
  customerMerkleRoot,
  emptyMerkleRoot,
  verifyInclusionProof,
  type CustomerBalance,
} from "../src/merkle.js";

const VAULT = "CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF";
const OTHER_VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";

function customers(n: number): CustomerBalance[] {
  return Array.from({ length: n }, (_, i) => ({
    customerId: BigInt(i + 1),
    balance: BigInt((i + 1) * 1_000_000),
  }));
}

test("proof verifies for every leaf, sizes 1..9, root matches tree root", () => {
  for (let n = 1; n <= 9; n++) {
    const set = customers(n);
    const root = customerMerkleRoot(set, VAULT);
    for (const c of set) {
      const proof = buildInclusionProof(VAULT, set, c.customerId);
      assert.equal(proof.merkleRoot, root, `n=${n}`);
      assert.equal(proof.leafCount, n);
      assert.equal(proof.balance, c.balance.toString());
      assert.ok(verifyInclusionProof(proof), `n=${n} id=${c.customerId}`);
      // Ledger-api snake_case shape verifies verbatim too.
      assert.ok(
        verifyInclusionProof({
          vault: proof.vault,
          customer: proof.customer,
          balance: proof.balance,
          merkle_root: proof.merkleRoot,
          siblings: proof.siblings,
        }),
      );
    }
  }
});

test("sorted leaves: input order does not change root or proof", () => {
  const set = customers(7);
  const shuffled = [set[3]!, set[0]!, set[6]!, set[1]!, set[5]!, set[2]!, set[4]!];
  assert.equal(customerMerkleRoot(shuffled, VAULT), customerMerkleRoot(set, VAULT));
  assert.deepEqual(
    buildInclusionProof(VAULT, shuffled, 5n),
    buildInclusionProof(VAULT, set, 5n),
  );
});

test("domain separation: leaf hash is 0x00-prefixed, node is 0x01-prefixed", () => {
  // Recompute a 2-leaf root by hand from the documented preimages.
  const set = customers(2);
  const leaf1 = customerLeafHash(VAULT, set[0]!);
  const leaf2 = customerLeafHash(VAULT, set[1]!);
  const manualNode = createHash("sha256")
    .update(Buffer.concat([Buffer.from([0x01]), Buffer.from(leaf1, "hex"), Buffer.from(leaf2, "hex")]))
    .digest("hex");
  assert.equal(customerMerkleRoot(set, VAULT), manualNode);
  // Without the domain byte the root would differ (second-preimage guard).
  const undomained = createHash("sha256")
    .update(Buffer.concat([Buffer.from(leaf1, "hex"), Buffer.from(leaf2, "hex")]))
    .digest("hex");
  assert.notEqual(customerMerkleRoot(set, VAULT), undomained);
  // Single-leaf root is the leaf hash itself; empty root is distinct.
  assert.equal(customerMerkleRoot([set[0]!], VAULT), leaf1);
  assert.match(emptyMerkleRoot(), /^[0-9a-f]{64}$/);
  assert.equal(customerMerkleRoot([], VAULT), emptyMerkleRoot());
  assert.notEqual(emptyMerkleRoot(), createHash("sha256").update("").digest("hex"));
});

test("tamper: every field mutation fails verification", () => {
  const set = customers(5);
  const proof = buildInclusionProof(VAULT, set, 3n);
  assert.ok(verifyInclusionProof(proof));
  const tampered: [string, object][] = [
    ["balance +1 stroop", { ...proof, balance: (BigInt(proof.balance) + 1n).toString() }],
    ["balance -1 stroop", { ...proof, balance: (BigInt(proof.balance) - 1n).toString() }],
    ["other customer id", { ...proof, customer: "4" }],
    ["other vault", { ...proof, vault: OTHER_VAULT }],
    ["wrong root", { ...proof, merkleRoot: customerMerkleRoot(customers(6), VAULT) }],
    ["root of other vault", { ...proof, merkleRoot: customerMerkleRoot(set, OTHER_VAULT) }],
    ["sibling hash flipped byte", {
      ...proof,
      siblings: proof.siblings.map((s, i) =>
        i === 0 ? { ...s, hash: (s.hash[0] === "0" ? "1" : "0") + s.hash.slice(1) } : s,
      ),
    }],
    ["sibling side flipped", {
      ...proof,
      siblings: proof.siblings.map((s, i) =>
        i === 0 ? { ...s, position: s.position === "left" ? "right" : "left" } : s,
      ),
    }],
    ["siblings reordered", { ...proof, siblings: [...proof.siblings].reverse() }],
    ["sibling dropped", { ...proof, siblings: proof.siblings.slice(1) }],
    ["sibling appended", {
      ...proof,
      siblings: [...proof.siblings, { hash: "00".repeat(32), position: "right" as const }],
    }],
    ["non-canonical balance spelling", { ...proof, balance: `0${proof.balance}` }],
    ["bad hex root", { ...proof, merkleRoot: "zz" + proof.merkleRoot.slice(2) }],
    ["uppercase root", { ...proof, merkleRoot: proof.merkleRoot.toUpperCase() }],
    ["garbage vault", { ...proof, vault: "not-an-address" }],
    ["customer out of u64", { ...proof, customer: (1n << 64n).toString() }],
  ];
  for (const [label, p] of tampered) {
    assert.equal(verifyInclusionProof(p as never), false, label);
  }
});

test("build rejects unknown customer, duplicates, out-of-range values", () => {
  const set = customers(3);
  assert.throws(() => buildInclusionProof(VAULT, set, 99n), /not in merkle tree/);
  assert.throws(() => customerMerkleRoot([set[0]!, set[0]!], VAULT), /duplicate/);
  assert.throws(() => customerMerkleRoot([{ customerId: 1n, balance: 1n << 127n }], VAULT), /i128/);
  assert.throws(() => customerMerkleRoot(set, "GARBAGE"), /C\.\.\./);
  // Negative balance inside i128 still hashes/proves (deficit is data).
  const deficit = [{ customerId: 1n, balance: -5n }, { customerId: 2n, balance: 10n }];
  assert.ok(verifyInclusionProof(buildInclusionProof(VAULT, deficit, 1n)));
});
