# AGENTS.md — MuxVault

Judge verification: `./scripts/verify-all.sh` (185 tests + web build +
read-only E2E; `--quick` skips cargo/E2E).
Expected exit status 0 on pass, non-zero on any failure.
No ZK toolchain needed to verify: `verify-all` uses committed circuit
fixtures/WASM only (no circom/snarkjs/soroban-verifier-gen on PATH).
Public RPC 429/-32001 throttling retries 2s->4s->8s (max 3) with
300ms E2E pacing; override endpoint via `STELLAR_RPC_URL=https://...`.
Closing line is a SCORECARD (contracts/TS/E2E/delta/verifiers); in
`--quick` mode it states contracts/E2E were skipped, never faked. Prerequisites:
Node.js + npm, Rust stable >= 1.91 with `wasm32v1-none`, stellar-cli
30.0.1+ (full mode). Hosted UI: https://muxvault.pages.dev
All contract IDs and tx hashes: [PROOF.md](PROOF.md).

## Stack (pinned)
- soroban-sdk `=30.0.0`, stellar-cli 30.0.1+, Rust stable >= 1.91, target `wasm32v1-none`.
- No OpenZeppelin crates: stellar-accounts 0.8.0 pins soroban-sdk ^28.
- JS (later stages): @stellar/stellar-sdk 17.4.0. CAP-84 helpers are
  top-level exports: `encodeMuxedContractAddress(C, idDecimalString)`,
  `extractBaseAddress(W)`. Id is a decimal string, not bigint/number.
- TS guardian signer (later): @noble/post-quantum
  `ml_dsa65.sign(payload32, secretKey, { context })`;
  `verify(sig, msg, publicKey, opts)` argument order differs.

## Auth rules (do not weaken)
- `__check_auth` is authentication + role/function scoping only, read-only,
  fail-closed, EVERY context checked (batch smuggling test exists).
- Signature variants carry NO caller-supplied public key. Verify only
  against stored role keys.
- Every context: `ctx.contract == current contract`, fn in role allowlist,
  non-contract contexts rejected, empty context rejected.
- Guardian: `set_frozen` only, exactly 1 arg, arg == true, ML-DSA-65 pure
  over raw 32-byte payload, context `muxvault-guardian-v1`, sig length
  pre-checked (3309) before host verify. Empty-context signatures must fail.
- Financial policy lives in entrypoints, never in `__check_auth`.
- `symbol_short!` max 9 chars: set_frozen / update_policy / sweep_to_yield /
  recall_from_yield / set_recipient_allowlist need `Symbol::new`.

## Honesty rules (v2, Alex 2026-12-16: mainnet dropped)
- TESTNET ONLY, $0 spend, no mainnet transaction or funding. Mainnet was
  adopted then dropped by Alex 2026-12-16; do not revive it without his
  explicit new word.
- v2 yield is real Blend TestnetV2 pool supply
  (`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`) in native XLM
  SAC (Friendbot sandbox + Blend same vault). BlendUSDC
  (`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`) is Blend's test
  token, never labelled plain USDC; Circle testnet USDC has no Blend
  reserve. Never quote an APY; report measured stroops only. The simulated adapter remains for CI
  only, labelled simulated, event topic `sim_yield`.
- Never present saved/simulated/mocked data as live. Contract IDs and tx
  hashes in docs must come from real deployments. x402 gateway mocked
  demo stays labelled mocked; live-rpc-events indexer demo is recorded
  in `deployments/x402-live-demo.json`.
- If a blueprint detail cannot compile on SDK 30, implement the closest
  honest equivalent and record the deviation in BUILD-REPORT.md.

## Deployment order (locked)
- `yield_adapter` is immutable in the omnibus-vault constructor (no
  setter). Deploy `blend-adapter` first (v2; v1 used yield-vault-adapter), then
  `pq-guardian-verifier`, then `omnibus-vault` with the adapter `C...` ID.
  Test fixtures and `deploy-testnet.ts` keep this exact order.
- Adapter `withdraw` enforces `owner.require_auth()`; the vault's direct
  1-hop call is authorized as invoker without invoking `__check_auth`.
- Admin and Operator both may authorize `recall_from_yield` (admin
  recovery while frozen). Guardian remains freeze-only.

## Workflow
- `cargo test --workspace` green before any deploy step.
- `stellar contract build` for wasm; record sizes/hashes in BUILD-REPORT.md.
- No mainnet, no spend, no key material in repo or chat. Test keys are
  deterministic seeds in test code only.

## Verified metrics (current, 2026-12-16)

| Suite / check | Result |
|---|---|
| Contracts (`cargo test --workspace`, v3 tree incl. proptest, echo + solvency verifiers) | 68/68 |
| cap84-kit (isomorphic @noble/hashes, CLI, fast-check, two-proof) | 42/42 |
| ledger-api | 36/36 |
| apps/web Judge Sandbox (tests + typecheck + browser-direct build) | 24/24, build clean |
| services/x402-gateway (mocked demo labelled; live-rpc-events indexer) | 11/11 |
| scripts (deploy-guard tests) | 4/4 |
| **Total unit/integration tests** | **185** |
| Proptest timing (2026-12-16, this VM) | default 64 cases/test: warm `cargo test` 56/56 in 14.0s; `PROPTEST_CASES=512` omnibus prop tests 2/2 in 15.6s; first opt-level=2 dependency compile 14m51s |


V3 (merged to main and hosted 2026-12-17): Sandbox Step 4 ML-DSA
echo verifier `CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56`,
Step 5 x402 (real settlement; 402/200 messages built in the page, not HTTP; receipt = verified settlement only, no
hardcoded delta), Step 7 Proof C BN254 Groth16 private balance threshold (never call it a solvency proof), solvency-verifier
`CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY` anchored-root + nullifier replay guard (DEV
SINGLE-PARTY SETUP, never real funds; verify_proof stateless
Ok(true)/tamper Ok(false); live Proof Vault nullifier spent on-chain in
consume tx `519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7`, replay simulate rejects #4, flipped root
#3; anchored root is live Proof Vault root (anchor tx `fe6531221bb13a11dc1f6b47e1cadc7d55dec400b74492c49253d33a5b18ce0a`,
real seed balances, private salts in gitignored build/), consumption
unauthenticated, production must bind caller/context; record
`deployments/zk-solvency.json`, admin key gitignored
`deployments/zk-solvency-keys.json`). Solvency instance/code/
nullifier TTL liveUntil 9407162, echo verifier 9405606.

Stellar Registry (testnet, `unverified` subregistry, published 2026-12-16): [`unverified/muxvault-omnibus@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-omnibus), [`unverified/muxvault-blend-adapter@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-blend-adapter), [`unverified/muxvault-pq-guardian@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-pq-guardian). WASM hashes match `deployments/testnet-v2.json`; verified by `stellar registry fetch-hash`/`current-version` (all `2.0.0`) and Horizon-successful publish txs recorded in `docs/REGISTRY-DRY-RUN.md`. `unverified/` carries no trust (anyone can publish lookalikes): verify hash and author `GCLF4PIARQU2TAJSRTQHQSEEOICYDH3QP6W7KIPNCSRLMOAVQ2QYWCR2` before use. Judges still only need standard stellar-cli v30 for the direct testnet deployment.
| Read-only E2E checks (`cd scripts && npx tsx e2e-readonly.ts`) | v2 `e2e-readonly-v2.ts`: 36/36 on 2026-12-25: recorded checkpoint verified on Horizon + live RPC scan of 120,948 ledgers, exit 0 |
| Recorded tx hashes verified on Horizon | v2 15/15 successful (incl. TTL) |
| Reconciliation delta | Proof A cashflow 0 stroops; Proof B SOLVENT_WITH_YIELD (accrued 1,810 at seed) |

V1 reconciliation equation (historical simulated deployment only):
`customers + undistributed simulated yield + unattributed = vault liquid + yield value`
(v1 seed: 110 + 80 + 5 = 195 XLM; 160 liquid + 35 yield). V2 uses the
two-proof model above.

Policy error codes: `VaultFrozen` #7, `RecipientNotAllowlisted` #9,
`ExceedsMaxTx` #10, `ReserveFloorBreach` #12. The last three are
simulation-only proofs (`deployments/policy-proofs.json`, nothing
submitted); `VaultFrozen` was a host-simulation rejection during seeding.

## V2 Blend deployment (verified live, 2026-12-16)

Real Blend TestnetV2 supply, XLM reserve, Supply(0)/Withdraw(1) only.
Mainnet dropped, testnet only, $0 spend.

| Contract | ID |
|---|---|
| Verified Proof omnibus-vault | [`CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD`](https://stellar.expert/explorer/testnet/contract/CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD) |
| blend-adapter | [`CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD`](https://stellar.expert/explorer/testnet/contract/CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD) |
| pq-guardian-verifier | [`CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR`](https://stellar.expert/explorer/testnet/contract/CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR) |
| Judge Sandbox vault (separate, identical WASM) | [`CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`](https://stellar.expert/explorer/testnet/contract/CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q) |
| Blend TestnetV2 pool | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |

Seed: deposits 120+80 XLM to W addresses, payout 10, sweep 50 XLM to
Blend, 35s wait (yield_balance 499,999,999 -> 500,001,379 stroops,
+1,380 measured interest, no APY claimed), recall 20, guardian freeze,
frozen payout host-simulation rejected `Error(Contract, #7)`, unfreeze.
Final recorded snapshot liquid 1,600,000,000, yield 300,001,810,
max_withdrawable 300,001,810, total 1,900,001,810 stroops (live total
grows with b_rate). Two-proof: Proof A cashflow delta **0 stroops**,
Proof B **SOLVENT_WITH_YIELD**, accrued 1,810 stroops at seed record.
Records: `deployments/testnet-v2.json`, `deployments/checkpoint-v2.json`,
sandbox `deployments/sandbox.json`. Verify:
`cd scripts && npx tsx e2e-readonly-v2.ts` and
`MUXVAULT_FORCE_EXPIRED=1 npx tsx e2e-readonly-v2.ts`.
All 11 proof-vault TTL entries liveUntil ledger 9,386,843; sandbox
entries 9,386,880 (code entries 9,386,843).

## V1 simulated deployment (historical fallback)

## Testnet deployment (verified 2026-12-16)
- omnibus-vault `CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`,
  yield-vault-adapter `CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`,
  pq-guardian-verifier `CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`,
  native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.
- Customer W addresses:
  customer 1 `WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAFCA6`
  customer 2 `WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAITT6`
- Seed transactions (Stellar Expert testnet):
  - admin_set_recipient_allowlist: [78189e6a92a177d2377c1826b050aca77910fb926f6ec59510195a356d337218](https://stellar.expert/explorer/testnet/tx/78189e6a92a177d2377c1826b050aca77910fb926f6ec59510195a356d337218)
  - customer1_deposit_cap84: [092ddd1577c3110a92e0b02334ec9dc6fcd148d9573e9ef9ed4b91527a9b3a2f](https://stellar.expert/explorer/testnet/tx/092ddd1577c3110a92e0b02334ec9dc6fcd148d9573e9ef9ed4b91527a9b3a2f)
  - customer2_deposit_cap84: [7765fa32f21cd92cc1ea390e0f02506ea1972939e61cfdc00a75b3c17ab67088](https://stellar.expert/explorer/testnet/tx/7765fa32f21cd92cc1ea390e0f02506ea1972939e61cfdc00a75b3c17ab67088)
  - operator_payout_customer1: [d298756839f6c61184a1c58f79e88c2f625c7525d205be03e3eb69cbe2ce04e2](https://stellar.expert/explorer/testnet/tx/d298756839f6c61184a1c58f79e88c2f625c7525d205be03e3eb69cbe2ce04e2)
  - operator_sweep_to_yield: [c98504b9fa441c090e00b249acc3f663dfdb64cb677bdadcf0f80913c8f1ece2](https://stellar.expert/explorer/testnet/tx/c98504b9fa441c090e00b249acc3f663dfdb64cb677bdadcf0f80913c8f1ece2)
  - treasury_accrue_simulated_yield: [a78fed9160891071a20b747bd77fc28809b772fc0d98ebaa9cbc53ab712b1493](https://stellar.expert/explorer/testnet/tx/a78fed9160891071a20b747bd77fc28809b772fc0d98ebaa9cbc53ab712b1493)
  - operator_recall_from_yield: [443e5502c013452fcfac4c80485c0753fe2db65030bf50ad30b83ba12a6b46fc](https://stellar.expert/explorer/testnet/tx/443e5502c013452fcfac4c80485c0753fe2db65030bf50ad30b83ba12a6b46fc)
  - guardian_mldsa_set_frozen_true: [c4f36392b8ea3c3a45668316b3f4786f8aa5a0d0c2cbc821cddc21c1b8324381](https://stellar.expert/explorer/testnet/tx/c4f36392b8ea3c3a45668316b3f4786f8aa5a0d0c2cbc821cddc21c1b8324381)
  - admin_set_frozen_false: [95792a2a6de9b5b45f32fa106dd391cee4c5266ef9d9f8f40dc88296808ed174](https://stellar.expert/explorer/testnet/tx/95792a2a6de9b5b45f32fa106dd391cee4c5266ef9d9f8f40dc88296808ed174)
- Host accepted ADDRESS_V2 custom-account credentials live; no legacy
  fallback needed. Seed tx hashes + reconcile delta 0 in
  `deployments/testnet.json`. Secrets only in gitignored
  `deployments/testnet-keys.json` (600), never in docs/chat.
- Live-found indexer rules: SAC `to_muxed_id` may be bytes/string
  (muxed-account ids) — only scvU64 is a CAP-84 customer; adapter->vault
  SAC transfer is the recall leg and must be skipped by the indexer
  (counterparty pair only: from adapter AND to vault).
- cap84-kit is a symlinked file: dependency with its own SDK copy;
  scripts round-trip auth entries/deposit txs through XDR before use.

- Retention: RPC getEvents retains 120,960 ledgers. Never start replay
  below getHealth().oldestLedger. Expired path = recorded checkpoint
  (deployments/checkpoint.json) + Horizon cross-verification + RPC tail
  strictly after checkpointLedger. Horizon has no result_meta_xdr;
  Horizon effect paging prefix = operation TOID + 1 (subtract 1 for
  sac-credit dedup keys). ledger-api binds 127.0.0.1 by default;
  READ_ONLY=true disables POST /customers.
- Surplus-credit is deleted in v2: sweep uses
  authorize_as_current_contract exact-argument auth, adapter is pull-based
  with depositor.require_auth, loose tokens are unclaimable. Blend adapter
  uses Supply(0)/Withdraw(1) only, never collateral.
