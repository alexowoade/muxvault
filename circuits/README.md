# Solvency inclusion circuit (Sprint 2 ZK kill gate)

`solvency_inclusion.circom` — Groth16 over BN254 (bn128), circom 2.2.3,
circomlib Poseidon, snarkjs. **Dev/kill-gate only: the trusted setup in
`../build/` is a single-party local ceremony. Proofs from it must never be
trusted with real funds** — whoever ran the setup could forge proofs.
Production needs a real multi-party ceremony (or a transparent system).

## Statement

> I know a customer record committed in the Merkle tree with public root
> `merkleRoot`, whose balance is at least `minBalanceThreshold`, and
> `nullifierHash` is that record's one-time nullifier.

| Signal | Visibility | Meaning |
|---|---|---|
| `customerId` | private | CAP-84 muxed id (u64 range-checked) |
| `customerBalance` | private | balance in stroops (64-bit range-checked) |
| `salt` | private | per-record secret, >=128-bit random in production |
| `merklePathElements[10]` | private | sibling hashes, leaf level first |
| `merklePathIndices[10]` | private | 0 = current is left child, 1 = right |
| `merkleRoot` | **public** | root of the depth-10 (1024-leaf) Poseidon tree |
| `nullifierHash` | **public** | `Poseidon(customerId, salt)`, one-time |
| `minBalanceThreshold` | **public** | threshold in stroops (64-bit checked) |

Hashes: `leaf = Poseidon(customerId, customerBalance, salt)`,
`nullifier = Poseidon(customerId, salt)`, `node = Poseidon(left, right)`.
Constraints: leaf→root inclusion, `customerBalance >= minBalanceThreshold`
(`GreaterEqThan(64)` after explicit 64-bit range checks on id/balance/
threshold), nullifier derivation, boolean path indices.

## Why `customerId` is private

Public `customerId` would link each proof to a known muxed id and defeat
the privacy goal for outside observers. Private `customerId` makes the
proof a bearer instrument instead: anyone holding a valid proof + public
signals could present it first. Therefore the on-chain consumer **must**
record `nullifierHash` as spent on first use. Production hardening, not in
this circuit: bind the proof to a context/recipient (extra public
`contextHash` folded into the nullifier) against front-running, and add
domain-separation tags to leaf/nullifier/node hashes (today leaf arity 3
vs nullifier/node arity 2 is the only separation).

## Limits

- Fixed depth 10 = 1024 customers per tree/root. Larger sets need a deeper
  circuit (new setup) or multiple roots.
- Balance/threshold capped at 2^64-1 stroops (above total XLM supply in
  stroops, so not a practical cap).
- A guessable `salt` makes the leaf brute-forceable; salts must be secret
  and random. The fixture salt in `../fixtures/input.json` is deterministic
  and public — test data only.
- The root must be anchored on-chain by a trusted operator process; the
  circuit proves inclusion in *some* tree with that root, not that the
  tree honestly reflects vault balances. Root publication/rotation policy
  is an application-layer design item for Sprint 2 proper.

## Reproduce

See `../scripts/build-zk.sh` (compile → dev powers-of-tau 13 → Groth16
setup → fixture proof → verify) and `../docs/ZK-SPRINT2-KILLGATE.md` for
measured sizes/timings and the Soroban verifier findings.
