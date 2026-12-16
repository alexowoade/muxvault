import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { deriveCustomerAddress, parseCustomerAddress, U64_MAX } from "../src/address.js";
import { formatAmount, parseAmount } from "../src/assets.js";
import {
  buildInclusionProof,
  customerMerkleRoot,
  verifyInclusionProof,
} from "../src/merkle.js";

/** fast-check property tests, fixed seed for reproducibility. */
const SEED = 20261216;
const VAULT = "CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF";

test("property: parseAmount(formatAmount(x)) === x for all stroop values", () => {
  fc.assert(
    fc.property(fc.bigInt({ min: -(1n << 120n), max: 1n << 120n }), (x) => {
      assert.equal(parseAmount(formatAmount(x)), x);
      assert.equal(parseAmount(formatAmount(x, 7, { trimTrailingZeros: true })), x);
    }),
    { seed: SEED, numRuns: 200 },
  );
});

test("property: CAP-84 encode/decode roundtrips every u64 customer id", () => {
  fc.assert(
    fc.property(fc.bigInt({ min: 0n, max: U64_MAX }), (id) => {
      const w = deriveCustomerAddress(VAULT, id);
      const parsed = parseCustomerAddress(w);
      assert.equal(parsed.customerId, id);
      assert.equal(parsed.baseContractId, VAULT);
    }),
    { seed: SEED, numRuns: 100 },
  );
});

const customerSet = fc
  .uniqueArray(
    fc.record({
      customerId: fc.bigInt({ min: 0n, max: U64_MAX }),
      balance: fc.bigInt({ min: 0n, max: 10n ** 15n }),
    }),
    { selector: (c) => c.customerId.toString(), minLength: 1, maxLength: 24 },
  );

test("property: every inclusion proof verifies; root is order-independent", () => {
  fc.assert(
    fc.property(customerSet, fc.nat(), (set, pick) => {
      const root = customerMerkleRoot(set, VAULT);
      assert.equal(customerMerkleRoot([...set].reverse(), VAULT), root);
      const target = set[pick % set.length]!;
      const proof = buildInclusionProof(VAULT, set, target.customerId);
      assert.equal(proof.merkleRoot, root);
      assert.ok(verifyInclusionProof(proof));
    }),
    { seed: SEED, numRuns: 100 },
  );
});

test("property: any balance tamper breaks the proof", () => {
  fc.assert(
    fc.property(
      customerSet,
      fc.nat(),
      fc.bigInt({ min: 1n, max: 10n ** 12n }),
      (set, pick, delta) => {
        const target = set[pick % set.length]!;
        const proof = buildInclusionProof(VAULT, set, target.customerId);
        assert.equal(
          verifyInclusionProof({ ...proof, balance: (target.balance + delta).toString() }),
          false,
        );
        assert.equal(
          verifyInclusionProof({ ...proof, balance: (target.balance - delta).toString() }),
          false,
        );
      },
    ),
    { seed: SEED, numRuns: 100 },
  );
});

import { reconcileTwoProof } from "../src/reconcile.js";

test("property: merkle sibling flip/reorder/root tamper always breaks proof", () => {
  fc.assert(
    fc.property(customerSet, fc.nat(), (set, pick) => {
      const target = set[pick % set.length]!;
      const proof = buildInclusionProof(VAULT, set, target.customerId);
      assert.ok(verifyInclusionProof(proof));
      // Root tamper (flip first hex char deterministically).
      const badRoot = (proof.merkleRoot[0] === "0" ? "1" : "0") + proof.merkleRoot.slice(1);
      assert.equal(verifyInclusionProof({ ...proof, merkleRoot: badRoot }), false);
      if (proof.siblings.length > 0) {
        // Sibling hash tamper.
        const tampered = proof.siblings.map((s, i) =>
          i === 0 ? { ...s, hash: (s.hash[0] === "0" ? "1" : "0") + s.hash.slice(1) } : s,
        );
        assert.equal(verifyInclusionProof({ ...proof, siblings: tampered }), false);
        // Sibling side flip.
        const flipped = proof.siblings.map((s, i) =>
          i === 0 ? { ...s, position: s.position === "left" ? ("right" as const) : ("left" as const) } : s,
        );
        assert.equal(verifyInclusionProof({ ...proof, siblings: flipped }), false);
      }
      if (proof.siblings.length > 1) {
        // Reordered siblings fold to a different root (unless the two
        // siblings happen to be identical, which distinct leaves prevent
        // at adjacent levels in practice; guard anyway).
        const reordered = [...proof.siblings].reverse();
        if (JSON.stringify(reordered) !== JSON.stringify(proof.siblings)) {
          assert.equal(verifyInclusionProof({ ...proof, siblings: reordered }), false);
        }
      }
    }),
    { seed: SEED, numRuns: 100 },
  );
});

test("property: two-proof MTM classification matches spec on random cashflows", () => {
  const amount = fc.bigInt({ min: 0n, max: 10n ** 15n });
  fc.assert(
    fc.property(
      fc.record({
        deposits: amount,
        payouts: amount,
        swept: amount,
        recalled: amount,
        unattributed: amount,
        simulatedYield: amount,
        blendMtm: amount,
        cycles: fc.nat({ max: 50 }),
        // liquid chosen relative to the identity so Proof A is sometimes
        // exact, sometimes drifted by a known amount.
        drift: fc.bigInt({ min: -1000n, max: 1000n }),
      }),
      (r) => {
        const customerPrincipal = r.deposits - r.payouts + r.unattributed;
        const netSwept = r.swept - r.recalled;
        const exactLiquid = customerPrincipal - netSwept;
        fc.pre(exactLiquid + r.drift >= 0n);
        const liquid = exactLiquid + r.drift;
        const result = reconcileTwoProof({
          liquid,
          blendMtm: r.blendMtm,
          deposits: r.deposits,
          payouts: r.payouts,
          swept: r.swept,
          recalled: r.recalled,
          unattributed: r.unattributed,
          simulatedYield: r.simulatedYield,
          cycles: r.cycles,
        });
        assert.equal(result.proofA.cashflowDelta, r.drift);
        assert.equal(result.proofA.netSweptPrincipal, netSwept);
        assert.equal(result.proofA.customerPrincipal, customerPrincipal);
        const surplus = liquid + r.blendMtm - customerPrincipal;
        const dust = BigInt(r.cycles) * 2n;
        assert.equal(result.proofB.surplus, surplus);
        assert.equal(result.proofB.dustBoundStroops, dust);
        const expected =
          r.drift !== 0n
            ? "LEDGER_DRIFT"
            : surplus > 0n
              ? "SOLVENT_WITH_YIELD"
              : surplus >= -dust
                ? "SOLVENT_WITHIN_DUST"
                : "SOLVENCY_DEFICIT";
        assert.equal(result.classification, expected);
        assert.equal(
          result.verified,
          expected === "SOLVENT_WITH_YIELD" || expected === "SOLVENT_WITHIN_DUST",
        );
      },
    ),
    { seed: SEED, numRuns: 200 },
  );
});
