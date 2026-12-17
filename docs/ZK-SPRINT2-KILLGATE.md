# MuxVault Sprint 2 — ZK BN254 Groth16 kill gate

Date: 2026-12-17. Scope: preparation/kill gate only. No push, no deploy,
no mainnet, $0. Dev trusted setup is single-party and must never be trusted
with real funds.

## Verdict: PASS (with integration approval pending)

End to end proven locally: circom circuit compiles, dev Groth16 setup,
fixture proof generates and verifies in snarkjs, negative cases reject,
`soroban-verifier-gen` produces a BN254 verifier contract from the snarkjs
VK/proof, and that contract **compiles, passes its 3 tests, and builds to
wasm on soroban-sdk =30.0.0** after a one-line version bump (generator only
offers SDK v26/v27). No blocker found. Remaining work is application design
(root anchoring, nullifier storage, context binding, real ceremony), not
feasibility.

## Circuit

`circuits/solvency_inclusion.circom`, depth 10 (1024 leaves), design and
privacy decision (`customerId` private) in `circuits/README.md`.

- leaf = Poseidon(customerId, customerBalance, salt)
- nullifierHash = Poseidon(customerId, salt) (public, one-time)
- public: merkleRoot, nullifierHash, minBalanceThreshold
  (public.json order verified: exactly that order)
- constraints: inclusion leaf→root, balance >= threshold, nullifier,
  64-bit ranges on id/balance/threshold, boolean path indices

Fixture: customer 42, balance 5,000,000,000 stroops (500 XLM), threshold
1,000,000,000 stroops (100 XLM), full deterministic 1024-leaf tree
(`scripts/gen-fixture.mjs`; salts deterministic/public, test only).
merkleRoot `21183071030041436428602267565134239701573877970962598966327009521860620487134`,
nullifierHash `14118731077037139938058781511572120904234436502552592065231379412928652663838`.

## Measured results

Wall times are inflated by contention; user CPU in brackets where useful.

| Step | Result |
|---|---|
| npm install snarkjs/circomlib/circomlibjs | 68 s, node_modules 244 MB |
| circom download v2.2.3 linux-amd64 | 7 s, 13 MB, sha256 `85342c7f…fe53a3` |
| circom compile | 9.4 s |
| constraints | 3,224 non-linear / 6,586 total, 6,596 wires, 3 public + 23 private inputs |
| r1cs / sym / witness wasm | 870 KB / 435 KB / 2.1 MB |
| fixture tree (1024 leaves + fold) | ~1.3 s hashing (12 s wall incl. startup) |
| powersoftau new bn128 13 | 5.1 s |
| powersoftau contribute | 80 s |
| powersoftau prepare phase2 | 12 m 35 s wall (7 m 22 s user) — slowest step |
| groth16 setup | 29.2 s |
| zkey contribute | 17.8 s |
| ptau files | 3.1 MB / 3.1 MB / 9.1 MB final |
| zkey (0000 and final) | 2.8 MB each |
| verification_key.json | 3.3 KB |
| witness generation | 1.2 s, witness.wtns 207 KB |
| groth16 prove | 8.1 s wall (3.6 s user), proof.json 802 B, public.json 181 B |
| groth16 verify | 3.8 s wall, **OK** |
| negative tests (`scripts/negative-tests.sh`) | 4/4 correctly rejected: tampered threshold, balance < threshold, wrong path index, wrong salt |
| cargo install soroban-verifier-gen 0.5.1 | 8 m 22 s, binary 3.1 MB |
| verifier generation | instant; lib.rs 159 lines / 12 KB, manifest curve=bn254, public_inputs=3 |
| generated cargo test (SDK 27.0.1) | 3/3 pass, build 5 m 23 s |
| **cargo test after bump to soroban-sdk =30.0.0** | **3/3 pass** incl. `verifies_embedded_test_vectors`, build 2 m 46 s |
| stellar contract build (cli 30.0.1, SDK 30) | 1 m 52 s, wasm **9,162 B** optimized (17,748 B raw), hash `b96db2c880f9cb1ee1b8e8fa3150cdc4dfa63146274d6afcbfd982e62eedb903`, exports `verify_proof`, `vk_fingerprint` |

Powers-of-tau 13 (8,192) is the smallest fit for 6,586 constraints; 12
would be too small. On an uncontended machine the whole setup is a few
minutes; prepare-phase2 dominates.

Failures hit and fixed (environment, not ZK):
- `"type": "module"` in package.json breaks circom's CommonJS
  `generate_witness.js` (`require is not defined`). Keep package.json
  CommonJS; fixture script is `.mjs`.
- `soroban-verifier-gen` refuses group/other-writable output parents
  (shared workspace). Generate under a private `/tmp` dir, copy in
  (`scripts/gen-verifier.sh` does this).
- cargo/rustc/stellar are installed but not on PATH
  (`~/.cargo/bin`, phase0 bin for stellar-cli 30.0.1).

## Soroban verifier research

- `soroban-verifier-gen` (mysteryon88, MIT), crates.io current 0.5.1:
  `cargo install soroban-verifier-gen`, then `--vk/--proof/--public/--out`.
  BN254 + BLS12-381, snarkjs JSON, embedded VK, `verify_proof(proof,
  public_inputs: Vec<BytesN<32>>)` with canonical-field checks,
  `vk_fingerprint`. Stateless: it verifies, it does not authorize, store
  nullifiers, or anchor roots.
- Generated Cargo.toml: soroban-sdk 27.0.1 default, v26 optional, **no
  v30 option**, edition 2024, own `[workspace]` + release profile,
  dev-deps ark-*/serde (unused by the generated tests; trimmable).
  Bump to `=30.0.0` proven above. For MuxVault workspace integration:
  drop `[workspace]`/profile, use workspace version/edition/license and
  `soroban-sdk = { workspace = true }`, dev-dep testutils only.
- Why it works: BN254 host functions since Protocol 25 (CAP-0074 G1
  add/mul + pairing), CAP-0080 (Protocol 26) MSM/Fr arithmetic; SDK 30
  breaking changes (stellar-cli v30 required, spec naming, `#[contract]`
  field rejection, CAP-84/87) do not touch the bn254 API. Verified
  empirically, not just by changelog.
- Official fallback: stellar/soroban-examples `groth16_verifier`
  (BN254 + BLS12-381, demo-only/unaudited; BN254 exercised with Gnark
  fixtures, BLS12-381 with Circom) points to soroban-verifier-gen for
  VK-based generation. Hand-adapting a ~100-line verifier against
  `env.crypto().bn254()` remains the fallback; not needed.

## Kill-gate criteria for Sprint 2 proper

Go, subject to design decisions:
1. Root anchoring: who publishes/rotates merkleRoot on-chain, how often,
   and how judges verify the tree reflects vault balances.
2. Nullifier storage: spent-nullifier set in the consuming contract
   (proof is a bearer instrument because customerId is private).
3. Context binding against front-running (public contextHash in
   nullifier) — circuit change, do before any real ceremony.
4. Domain-separation tags for leaf/nullifier/node hashes — same.
5. Tree size: depth 10 = 1024 customers/root; deeper circuit or multiple
   roots if needed (depth change = new setup).
6. Real multi-party trusted setup; dev keys in `build/` are forgeable by
   construction and must be regenerated/discarded.
7. Salt custody: >=128-bit random per record, secret; fixture salts are
   deterministic test data.
8. On-chain cost measurement on testnet (pairing + 3 g1_mul/g1_add) —
   not measured here; no deploy in kill-gate scope.

## Integration into the repo

Integrated on branch `feat/v3-sprint1-sandbox`: `circuits/`,
`scripts/{gen-fixture.mjs,build-zk.sh,negative-tests.sh,gen-verifier.sh}`,
`fixtures/{input,expected-public,proof,public,verification_key}.json`,
`contracts/solvency-verifier/` (soroban-sdk 30.0.0 workspace pin), this
doc. Do not commit ptau/zkey/witness/node_modules. Regeneration via
`scripts/gen-verifier.sh` is guarded in the integrated repo
(`FORCE_REGEN=1` only, then re-apply SDK30/workspace/test patches).

## Live Proof Vault root (2026-12-17)

Anchored root rotated from the deterministic fixture root to a Poseidon
depth-10 tree over the real Proof Vault seed customer balances
(110 + 80 XLM) with fresh >=128-bit random salts kept only in
gitignored `build/` (`scripts/prove-live-vault.mjs`, VK export matched
`fixtures/verification_key.json` first; no redeploy, vault untouched).
Root `1c2fc7fa...f854` anchored in tx `fe653122...ce0a` (ledger
6296757); `verify_and_consume` tx `51921420...33a7` (ledger 6296758)
spent the live nullifier; replay simulates #4, flipped root #3,
threshold 500,000,000 stroops. Public artifact
`fixtures/live-proof-soroban.json`; operator anchor script
`scripts/anchor-live-vault-root.mjs`. Honest limits: balances are
public seed records (salt stops leaf brute-forcing; proof reveals only
balance >= threshold), consumption unauthenticated (bind caller/context
in production), single-party dev setup (mainnet needs multi-party
ceremony + audit). TTL liveUntil 9407162.
