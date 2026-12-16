# AGENTS.md — MuxVault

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

## Honesty rules
- Yield is SIMULATED (treasury-funded simulated yield). Never claim market
  yield or any external lending integration. Event topic stays `sim_yield`.
- Never present saved/simulated data as live. Contract IDs and tx hashes in
  docs must come from real deployments.
- If a blueprint detail cannot compile on SDK 30, implement the closest
  honest equivalent and record the deviation in BUILD-REPORT.md.

## Deployment order (locked)
- `yield_adapter` is immutable in the omnibus-vault constructor (no
  setter). Deploy `yield-vault-adapter` first, then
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
| Contracts (`cargo test --workspace`) | 30/30 |
| cap84-kit | 18/18 |
| ledger-api | 21/21 |
| apps/web (tests + typecheck + production build) | 7/7, build clean |
| scripts (deploy-guard tests) | 4/4 |
| **Total unit/integration tests** | **80** |
| Read-only E2E checks (`cd scripts && npx tsx e2e-readonly.ts`) | 26 checks live-window, 32 forced-expired (`MUXVAULT_FORCE_EXPIRED=1`), exit 0 |
| Recorded tx hashes verified on Horizon | 15/15 successful |
| Reconciliation delta | 0 stroops |

Reconciliation equation (split lines):
`customers + undistributed simulated yield + unattributed = vault liquid + yield value`
(seed state: customers 110 + 80 = 190, + 5 undistributed simulated
yield + 0 unattributed = 195 XLM; right side 160 liquid + 35 yield).

Policy error codes: `VaultFrozen` #7, `RecipientNotAllowlisted` #9,
`ExceedsMaxTx` #10, `ReserveFloorBreach` #12. The last three are
simulation-only proofs (`deployments/policy-proofs.json`, nothing
submitted); `VaultFrozen` was a host-simulation rejection during seeding.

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
- Surplus-credit v2 path (documented, not deployed):
  authorize_as_current_contract exact-argument auth for adapter SAC
  pull; do not redeploy contracts for it before freeze.
