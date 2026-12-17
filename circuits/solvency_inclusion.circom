pragma circom 2.1.6;

// MuxVault Sprint 2 (ZK kill gate) — solvency inclusion proof.
//
// Statement proved (Groth16 over BN254 / bn128):
//   "I know a customer record committed in the Merkle tree with public root
//    `merkleRoot`, whose balance is at least `minBalanceThreshold`, and
//    `nullifierHash` is that record's one-time nullifier."
//   The customer's identity, exact balance, salt and leaf position stay
//   private.
//
// Hash construction (circomlib Poseidon over the BN254 scalar field):
//   leaf          = Poseidon(customerId, customerBalance, salt)   [3 inputs]
//   nullifierHash = Poseidon(customerId, salt)                    [2 inputs]
//   internal node = Poseidon(left, right)                         [2 inputs]
//
// Design decision: `customerId` is PRIVATE.
//   - Making it public would link every proof to a known CAP-84 muxed id,
//     which defeats the privacy point of the proof for outside observers.
//   - Cost of private: the proof is a bearer instrument. Anyone who obtains
//     a valid (proof, public signals) pair could present it first. The
//     on-chain side MUST therefore record `nullifierHash` as spent on first
//     use (one-time nullifier), which bounds replay to a single use.
//   - Production hardening (not in this kill-gate circuit): bind the proof
//     to a context/recipient, e.g. an extra public `contextHash` folded into
//     the nullifier, so a leaked proof cannot be front-run for a different
//     action. Also add domain-separation tags to leaf/nullifier/node hashes;
//     today leaf (arity 3) is separated from nullifier/node (arity 2) only
//     by Poseidon input length.
//
// Ranges: customerId, customerBalance and minBalanceThreshold are each
// constrained to 64 bits. Balances are stroops; 2^64-1 stroops is far above
// total XLM supply in stroops, so the 64-bit cap is not a practical limit,
// and it makes the GreaterEqThan(64) comparison sound (no field wrap).
// `salt` is an unconstrained field element: in production it MUST be a
// fresh >=128-bit random value per customer record, kept secret by the
// customer/operator. A guessable salt makes the leaf brute-forceable
// (customerId and balance ranges are small).
//
// Tree: fixed depth 10 (1024 leaves) for the kill gate. Depth is a template
// parameter; changing it changes the circuit and needs a new trusted setup.

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

template SolvencyInclusion(depth) {
    // ---- private inputs ----
    signal input customerId;
    signal input customerBalance;
    signal input salt;
    signal input merklePathElements[depth];
    signal input merklePathIndices[depth]; // 0 = current is left, 1 = right

    // ---- public inputs ----
    signal input merkleRoot;
    signal input nullifierHash;
    signal input minBalanceThreshold;

    // ---- range checks (64-bit) ----
    component idBits = Num2Bits(64);
    idBits.in <== customerId;

    component balanceBits = Num2Bits(64);
    balanceBits.in <== customerBalance;

    component thresholdBits = Num2Bits(64);
    thresholdBits.in <== minBalanceThreshold;

    // ---- balance >= threshold ----
    component ge = GreaterEqThan(64);
    ge.in[0] <== customerBalance;
    ge.in[1] <== minBalanceThreshold;
    ge.out === 1;

    // ---- leaf commitment ----
    component leaf = Poseidon(3);
    leaf.inputs[0] <== customerId;
    leaf.inputs[1] <== customerBalance;
    leaf.inputs[2] <== salt;

    // ---- nullifier ----
    component nullifier = Poseidon(2);
    nullifier.inputs[0] <== customerId;
    nullifier.inputs[1] <== salt;
    nullifierHash === nullifier.out;

    // ---- Merkle inclusion: leaf -> root ----
    signal cur[depth + 1];
    signal left[depth];
    signal right[depth];
    component hashers[depth];

    cur[0] <== leaf.out;
    for (var i = 0; i < depth; i++) {
        // path index must be boolean
        merklePathIndices[i] * (1 - merklePathIndices[i]) === 0;

        left[i] <== cur[i]
            + merklePathIndices[i] * (merklePathElements[i] - cur[i]);
        right[i] <== merklePathElements[i]
            + merklePathIndices[i] * (cur[i] - merklePathElements[i]);

        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== left[i];
        hashers[i].inputs[1] <== right[i];
        cur[i + 1] <== hashers[i].out;
    }
    merkleRoot === cur[depth];
}

component main {public [merkleRoot, nullifierHash, minBalanceThreshold]} =
    SolvencyInclusion(10);
