# MuxVault

CAP-84 (`W...`) programmable omnibus treasury for Stellar Hacks: Full Orbit.
One Soroban contract account holds pooled customer funds; each customer gets
a `W...` muxed contract address (base contract + u64 customer id), deposits
are attributed off-chain from SAC `to_muxed_id` event fields, and payouts are
gated by on-chain policy: per-transaction cap, recipient allowlist, rolling
daily limit, reserve floor, and a post-quantum guardian freeze.

**Status: deployed and seeded on Stellar testnet** (2026-12-16), with
contracts, cap84-kit TypeScript SDK, ledger-api indexer, and control-room
UI built. Submit target: Dec 28, 2026 (deadline Dec 29, 21:00 WAT).

## Testnet deployment (verified live)

| Contract | ID |
|---|---|
| omnibus-vault | [`CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`](https://stellar.expert/explorer/testnet/contract/CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF) |
| yield-vault-adapter | [`CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`](https://stellar.expert/explorer/testnet/contract/CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY) |
| pq-guardian-verifier | [`CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`](https://stellar.expert/explorer/testnet/contract/CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7) |
| native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

Customer deposit addresses: customer 1
`WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAFCA6`,
customer 2
`WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAITT6`.

Seed proof (all testnet, ADDRESS_V2 custom-account credentials accepted
by the host): admin allowlist
[`78189e6a`](https://stellar.expert/explorer/testnet/tx/78189e6a92a177d2377c1826b050aca77910fb926f6ec59510195a356d337218),
CAP-84 deposits 120 XLM
[`092ddd15`](https://stellar.expert/explorer/testnet/tx/092ddd1577c3110a92e0b02334ec9dc6fcd148d9573e9ef9ed4b91527a9b3a2f)
and 80 XLM
[`7765fa32`](https://stellar.expert/explorer/testnet/tx/7765fa32f21cd92cc1ea390e0f02506ea1972939e61cfdc00a75b3c17ab67088),
operator payout 10 XLM
[`d2987568`](https://stellar.expert/explorer/testnet/tx/d298756839f6c61184a1c58f79e88c2f625c7525d205be03e3eb69cbe2ce04e2),
sweep 50 XLM
[`c98504b9`](https://stellar.expert/explorer/testnet/tx/c98504b9fa441c090e00b249acc3f663dfdb64cb677bdadcf0f80913c8f1ece2),
treasury-funded **simulated** yield 5 XLM
[`a78fed91`](https://stellar.expert/explorer/testnet/tx/a78fed9160891071a20b747bd77fc28809b772fc0d98ebaa9cbc53ab712b1493),
recall 20 XLM
[`443e5502`](https://stellar.expert/explorer/testnet/tx/443e5502c013452fcfac4c80485c0753fe2db65030bf50ad30b83ba12a6b46fc),
guardian ML-DSA-65 freeze
[`c4f36392`](https://stellar.expert/explorer/testnet/tx/c4f36392b8ea3c3a45668316b3f4786f8aa5a0d0c2cbc821cddc21c1b8324381)
(payout while frozen rejected by host simulation, `VaultFrozen`),
admin unfreeze
[`95792a2a`](https://stellar.expert/explorer/testnet/tx/95792a2a6de9b5b45f32fa106dd391cee4c5266ef9d9f8f40dc88296808ed174).
Live `snapshot()`: liquid 160 XLM, yield balance 35 XLM, total 195 XLM.
Ledger-api indexer over live RPC events reconciles to **delta 0 stroops**
(customer 1: 110 XLM, customer 2: 80 XLM, undistributed simulated
yield: 5 XLM). Full record: `deployments/testnet.json`. Reproduce with
`cd scripts && npm install && npm run deploy && npm run seed`
(testnet only; keys generated into gitignored
`deployments/testnet-keys.json`).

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

## Contracts

| Contract | Purpose |
|---|---|
| `contracts/omnibus-vault` | Pooled treasury. Hand-rolled `__check_auth` with three roles (Admin / Operator Ed25519, Guardian ML-DSA-65 freeze-only). Policy enforced in entrypoints. |
| `contracts/yield-vault-adapter` | Deterministic testnet yield vault the omnibus sweeps to / recalls from. |
| `contracts/pq-guardian-verifier` | Standalone CAP-87 ML-DSA-65 verifier (fixed context `muxvault-guardian-v1`), independently testable. |

## Scope & limitations (honest)

- Implements a purpose-built `CustomAccountInterface` (`__check_auth`)
  natively on soroban-sdk 30 rather than OpenZeppelin `stellar-accounts`
  0.8.0 (currently pinned to soroban-sdk 28), keeping role scoping,
  recipient allowlisting, and CAP-87 ML-DSA-65 guardian verification in one
  zero-dependency crate.
- **Yield is simulated.** The yield adapter has no lending market and no
  external return source. `accrue_yield` is treasury-funded simulated
  yield, funded by a treasury account out of
  its own balance so sweep/recall/snapshot accounting can be exercised with
  real token movements on testnet. Accrued amounts are real tokens; they are
  not market return. The on-chain event topic is `sim_yield`.
- Adapter deposits credit against unaccounted surplus actually held
  (`balance - total_liabilities`), because the vault's `__check_auth`
  rejects non-self auth contexts and therefore cannot sign a SAC
  `transfer_from`. An uncredited surplus could in principle be claimed by a
  racing account; acceptable for testnet, not a mainnet design. Contract
  v2 upgrade path (documented, not deployed): `sweep_to_yield` calls
  `env.authorize_as_current_contract` with an exact-argument
  `InvokerContractAuthEntry` for the adapter's nested SAC
  `transfer(vault, adapter, amount)` pull, keeping `__check_auth` 100%
  self-only while the adapter becomes standard pull-based
  (`depositor.require_auth()` + transfer + exact credit). No surplus
  bucket, loose tokens stay unclaimable dust, authorization binds to the
  exact (vault, adapter, amount) tuple. The same pattern would unlock a
  real Blend v2 adapter later; simulated yield stays labelled simulated
  and no Blend integration is claimed for this deployment.
- Guardian can only freeze (`set_frozen(true)`). It cannot unfreeze, move
  funds, or rotate keys. Admin unfreezes.
- Recall from yield stays available while frozen (de-risking; funds remain
  in the vault). Payout and sweep are blocked while frozen. Both Operator
  and Admin may authorize recall, so Admin can pull funds back if the
  operator key leaked or expired, without unfreezing first.
- `yield_adapter` is set once in the omnibus-vault constructor and is
  immutable (no setter), closing the admin-compromise adapter-swap drain.
- Single operator key with an expiry ledger; no multi-operator map in
  Stage 1. Signature variants carry no caller-supplied public key;
  verification always uses stored role keys.
- **RPC event retention:** stock Stellar RPC `getEvents` retains 120,960
  ledgers (~7 days), so the Dec 16 seed events age out around Dec 23,
  before the Dec 29 deadline and January judging. `e2e-readonly.ts`
  checks `getHealth().oldestLedger` first: inside the window it replays
  live RPC events; after expiry it replays the recorded checkpoint in
  `deployments/checkpoint.json` (6 seed entries captured from RPC inside
  the window at ledger 6275233, labelled recorded data), cross-verifies
  every entry against Horizon (deposits via `contract_credited` effects
  with `contract_muxed_id` + amount; payout/sweep/recall/simulated-yield
  via successful `invoke_host_function` operations and decoded
  parameters; Horizon has no `result_meta_xdr`), tails RPC strictly
  after checkpoint ledger 6274689 (non-overlapping cutover), and
  reconciles against live `snapshot()` at delta 0. Prove the expired
  path now with `MUXVAULT_FORCE_EXPIRED=1 npx tsx e2e-readonly.ts`
  (32 checks). The indexer itself refuses a start ledger below the
  retention floor (`RetentionWindowError`) instead of silently ingesting
  partial history.
- **Dedup:** SAC credits key as `sac-credit:{op_toid}:{ordinal}` (RPC
  event.id TOID prefix; Horizon paging prefix is TOID+1, verified live,
  so the Horizon rail subtracts 1; ordinal counts vault credits within
  the operation). Two identical deposits to the same customer in one
  operation both count, and cross-rail duplicates still count once
  (regression-tested).
- **ledger-api:** no authentication, no signing keys, no
  payout/sweep/freeze endpoints; the only mutating route is
  `POST /customers`. It binds `127.0.0.1` by default (`HOST` overrides)
  and `READ_ONLY=true` disables `POST /customers` with 403.

## Deployment order

`yield_adapter` is immutable in the omnibus-vault constructor, so deploy
in this exact order (test fixtures and `scripts/deploy-testnet.ts`
follow the same order):

1. `yield-vault-adapter` (constructor: token SAC address) — its `C...` ID
   must exist first.
2. `pq-guardian-verifier` (constructor: guardian ML-DSA-65 public key,
   admin address).
3. `omnibus-vault` (constructor takes the adapter `C...` ID from step 1,
   plus role keys, token, and policy).

## Build & test

Requires Rust (stable, >= 1.91) with `wasm32v1-none` target and
stellar-cli 30.0.1+.

```bash
cargo test --workspace
stellar contract build   # builds all workspace contracts
```

TypeScript packages (Node 24; build cap84-kit first, the others consume
its `dist/` through `file:` dependencies):

```bash
cd packages/cap84-kit && npm ci && npm run build && npm test && cd ../..
cd services/ledger-api && npm ci && npm test && cd ../..
cd apps/web && npm ci && npm test && npm run build && cd ../..
cd scripts && npm ci && npm run typecheck && npm test && cd ..
```

See `BUILD-REPORT.md` for Stage 1 test counts, wasm sizes/hashes, and
deviations from the blueprint.
