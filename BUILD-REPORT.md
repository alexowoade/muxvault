# MuxVault Stage 1 Build Report

Date: 2026-12-15/16. Scope: Rust workspace + three Soroban contracts,
tests, wasm. No deployment, no accounts/keys outside unit tests, no spend.

## Toolchain
- rustc/cargo 1.100.1, target `wasm32v1-none` (phase0-local install)
- stellar-cli 30.0.1, soroban-sdk `=30.0.0` pinned workspace-wide
- Dev-only: ed25519-dalek 3.0.0, fips204 0.5.1 (`ml-dsa-65`, no default
  features; deterministic seed keygen, context signing, no RNG)

## Tests: 27 passed, 0 failed (`cargo test --workspace`, no warnings)
- omnibus-vault: 18 — 3 auth happy paths (operator/admin/guardian),
  adversarial 1-12 from AUTH-DESIGN (operator governance, direct SAC drain,
  batch smuggling, expired operator, guardian fund-move, guardian unfreeze,
  bad ML-DSA sig/wrong key/mutated payload/bad length, empty +
  CreateContract contexts, policy bypasses incl. daily-limit reset,
  freeze precedence, wrong signer, empty-context guardian signature),
  payout+snapshot, sweep/recall/reserve-floor, admin governance.
  Auth cases run through `try_invoke_contract_check_auth` with real
  Ed25519 and real ML-DSA-65 signatures (fips204, context
  `muxvault-guardian-v1`); entrypoint policy tests use a real SAC token
  and the real yield adapter contract.
- pq-guardian-verifier: 5 — valid sig, bad length, empty-context sig,
  wrong payload + wrong key, admin pk rotation.
- yield-vault-adapter: 4 — deposit/withdraw roundtrip, surplus bound,
  balance bound, treasury-funded simulated accrual.

## Wasm (`stellar contract build`, optimized)
| Contract | Size | SHA-256 |
|---|---|---|
| omnibus_vault.wasm | 17,000 B | f07fff786caebad0cc140a7b352bf240b0b8415ab5f749772d146bdc834fd7fb |
| yield_vault_adapter.wasm | 4,874 B | 7e29f6b6fa326bf6f19d84b53dce26d1f855cd827b606ad8e9dfd498d46c4ecd |
| pq_guardian_verifier.wasm | 2,726 B | bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb |

`BytesN<1952>` / `BytesN<3309>` compile fine on SDK 30; guardian pk is
stored as `BytesN<1952>`, signature length pre-checked then converted.

## Deviations from blueprint / design (honest equivalents)
1. **Constructor takes `yield_adapter` address** in addition to the listed
   params (admin, operator, expiry, guardian pk, token, policy); sweep
   needs it and a setter would widen admin auth scope.
2. **VaultSignature carries no public_key** (Alex's implementation detail,
   supersedes the stored-key-equality wording): verification always uses
   stored role keys. Wrong-signer test therefore fails in host signature
   verification rather than a typed `UnknownSigner` error (variant removed).
3. **Adapter deposit is surplus-credit**, not `transfer_from`: the vault's
   self-only `__check_auth` cannot authorize a SAC `transfer_from`, so the
   vault transfers first and `deposit` credits only up to unaccounted
   surplus actually held. Racing-claim limitation documented in README.
4. **`accrue_yield(from, account, amount)`** is treasury-funded simulated
   yield, labelled in code, README, and the `SimYield` event. Treasury-
   funded simulated yield only; no external lending integration and no
   market yield claim.
5. **Recall allowed while frozen** (de-risking; funds stay in vault).
   Payout and sweep blocked while frozen.
6. **Events via `#[contractevent]`** structs (SDK 30 deprecates
   `events().publish`): Payout, Sweep, Recall, PolicyUpdated,
   AllowlistUpdated, OperatorUpdated, FrozenChanged, Deposit, Withdraw,
   SimYield, GuardianPkRotated.
7. Single operator key + expiry (no multi-operator map in Stage 1).

## Next stage inputs
- cap84-kit must encode `VaultSignature` enum (AdminEd25519/OperatorEd25519
  = 64-byte sig, GuardianMlDsa65 = 3309-byte sig) into Soroban authorization
  entries; JS spike still open.
- TS guardian signer: @noble/post-quantum
  `ml_dsa65.sign(payload32, secretKey, { context })`.

## Stage 2: packages/cap84-kit (2026-12-15/16)

TypeScript strict, @stellar/stellar-sdk pinned 17.4.0,
@noble/post-quantum 0.6.1. Tests: node:test via tsx.
`npm run typecheck` clean (src + test), `npm run build` clean,
**16/16 tests passed, 0 failed**. Offline construction only:
no deployment, no submitted transactions, test keypairs only.

Modules: address (derive/parse W..., u64 validation), deposit
(buildSacDepositTx via addSacTransferOperation), events (SAC transfer
decode, i128 and {amount, to_muxed_id} map shapes, RPC getEvents shape,
unattributed reported as null), auth (VaultSignature ScVal + signed
authorization entries), reconcile (canonical JSON, SHA-256 receipt,
Merkle root, delta).

### Spike outcome: VaultSignature authorization entries — PROVEN offline
- Rust tuple-variant layout encoded as ScVec [Symbol(variant), Bytes(sig)]
  for AdminEd25519 / OperatorEd25519 (64 B) / GuardianMlDsa65 (3309 B),
  no caller-supplied public key. XDR base64 round-trip preserves variant
  and signature bytes for all three roles.
- Payload is host-exact: sha256(HashIdPreimage XDR) via SDK-exported
  buildAuthorizationEntryPreimage. Default ADDRESS_V2 credentials use
  envelopeTypeSorobanAuthorizationWithAddress (CAP-71 address-bound);
  authV2:false uses legacy ADDRESS + envelopeTypeSorobanAuthorization.
  Both paths tested; Ed25519 signatures verify over recomputed payload
  and fail on a mutated payload.
- Signing uses SDK authorizeEntry custom-account callback returning
  { signatureScVal, address }; no hand-built XDR was needed beyond the
  VaultSignature ScVal itself and the invocation/credentials structs.
- Guardian ML-DSA-65 via @noble/post-quantum
  sign(payload, secretKey, { context: "muxvault-guardian-v1" }) verifies
  with the same context and fails under empty context (domain separation).
- Not yet proven: live testnet submission of an entry (simulation ->
  assemble -> submit) and host acceptance of ADDRESS_V2 for this custom
  account. That is the Dec 24 deploy/seed step, not claimed here.

### Deviations
- Test runner is node:test + tsx (not vitest); documented in package README.
- Reconciliation Merkle tree duplicates the last node on odd levels;
  empty customer set root is sha256("").

## Stage 3: services/ledger-api (2026-12-15/16)

TypeScript strict, consumes @muxvault/cap84-kit via file dependency,
@stellar/stellar-sdk 17.4.0. Stack: node:sqlite (Node 24 built-in, no
better-sqlite3), node:http (no framework). `npm run typecheck` clean
(src + test), `npm run build` clean, **11/11 tests passed, 0 failed**.
Fixture/offline only: no deployment, no transactions, no keys, no live
indexing claimed.

Modules: db (SQLite customers / ledger_entries / indexer_cursor,
derived balances, idempotent insert), indexer (RPC getEvents rail +
Horizon contract_credited rail, polling with cursor persistence and
exponential backoff, env config), server (node:http API + SSE), config,
main.

Design points:
- Sources of truth avoid double counting: SAC transfer to vault =
  deposit/unattributed (CAP-84 to_muxed_id attribution, missing id
  tracked as unattributed, never guessed); vault Payout event = payout
  debit (carries customer_id; SAC transfer-out leg skipped); vault
  Sweep/Recall = internal moves; adapter sim_yield = treasury-funded
  simulated yield into undistributed.
- Balances derived from entries, never stored: customer =
  deposit − payout; undistributed = unattributed + yield. Amounts are
  positive stroops TEXT in SQLite, decimal strings in JSON.
- Idempotency: idempotency_key (rail + event id / paging token) makes
  same-rail replay a no-op (tested). Cross-rail deposit dedup_key =
  xrail:txHash:amount:customerId, tested in both rail orders.
- API: GET /health, /customers, POST /customers (provisions id, derives
  W... via cap84-kit), GET /customers/:id, /entries?customer=&kind=,
  /reconcile (cap84-kit receipt; onChainTotal from query or labelled
  fixture), /snapshot (contract Snapshot shape, source fixture /
  not_configured, never presented as live), SSE /events/stream.
  No auth: local demo only, stated in README and startup log.
- Tests: both SAC data shapes, dual-rail duplicate both orders,
  unattributed, payout debit without double count, sweep/recall/yield,
  replay idempotency, reconcile delta 0 and delta −1, Horizon amount
  parsing exactness, cursor persistence, plus HTTP integration (boot on
  ephemeral port, provision, ingest, balances, reconcile, SSE delivery).

### Honest limits / deviations
- Cross-rail dedup key collides for two distinct same-amount deposits
  to the same customer in one transaction (counts once). SUPERSEDED
  2026-12-16 by sac-credit TOID keys; see pre-freeze patch section.
- RPC getEvents retention (~7 days public) means a long-stopped indexer
  can miss events; resync path not built. SUPERSEDED 2026-12-16 by the
  recorded checkpoint + Horizon cross-verification; see below. Horizon
  rail still filters the global effects stream client-side (testnet
  demo volume only).
- Snapshot/reconcile on-chain total comes from query param or fixture
  until deploy/seed reads snapshot() live. Live indexing proof belongs
  to that stage.
- The last external-lending wording in this report's Stage 1 deviations
  was cleaned to treasury-funded simulated-yield phrasing in this stage.

## Stage 4: apps/web Control Room UI (2026-12-15/16)

React 19 + Vite 6 + TypeScript strict, black terminal-style UI.
`npm run typecheck` clean (src + test), `npm run build` clean
(dist JS 288 kB / 89.5 kB gzip, includes @stellar/stellar-sdk via
cap84-kit address module), **7/7 unit tests passed** (node:test + tsx:
stroops/XLM formatting, mode labelling, policy simulator). Preview
server smoke-checked (serves index). No deployment/hosting, no testnet
transactions, no keys in UI, no spend. Grep for external-lending
wording in apps/web: zero; yield labelled treasury-funded simulated
yield everywhere.

Data honesty: header badge is DEMO FIXTURE (bundled fixture, used when
VITE_DEMO=1 or ledger-api unreachable) or LEDGER-API (connected local
ledger-api via Vite /api proxy, needed because ledger-api has no CORS).
Snapshot source (fixture / not_configured / future live) displayed
verbatim; header states "not deployed yet" unless source is live.
Fixture entries carry txHash null (no fake hashes, no explorer links);
explorer links render only when a real tx hash is present. Fixture
vault id is the Phase 0 sample address; fixture W... addresses are
really derived from it via cap84-kit.

Panels: pooled liquidity bar (liquid vs deployed treasury-funded
simulated yield, reserve-floor marker), customers table + provision
(POST /customers in API mode, labelled local fixture add in demo mode),
entries feed (SSE in API mode), reconciliation panel (delta stroops
green/red, receipt hash, Merkle root, totals; verify button recomputes
delta locally and says receipt-hash verification stays in
ledger-api/cap84-kit), policy red-team panel, customer checkout view
(parses W... via @muxvault/cap84-kit/dist/address.js deep import,
browser-safe; shows customer id a deposit would credit).

### Honest limits / deviations
- Red-team buttons are a SIMULATED POLICY CHECK: local mirror of
  omnibus-vault entrypoint rules returning exact VaultError names
  (ExceedsMaxTx, RecipientNotAllowlisted, ReserveFloorBreach, guardian
  freeze). Nothing is built or submitted on-chain.
- cap84-kit reconcile uses node:crypto, so the full package is not
  browser-importable; the UI deep-imports only dist/address.js and
  does not recompute receipt hashes in the browser.
- API mode is unproven against a live deployed vault (none exists yet);
  snapshot source remains fixture/not_configured until deploy/seed.
- No screenshot taken; visual check is preview-server smoke only.

## Stage 5: testnet deploy + seed-and-prove (2026-12-16)

Deployed to Stellar TESTNET only via `scripts/deploy-testnet.ts`
(order adapter -> verifier -> vault, Friendbot-funded testnet accounts,
secrets in gitignored `deployments/testnet-keys.json` chmod 600, never
logged). Public record: `deployments/testnet.json`.

- yield-vault-adapter `CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`
  deploy tx `d17ba6ee53b2fb4d36d2ccfe43aca4ece6adcb4bc8b991174175df4716ad88c8`
- pq-guardian-verifier `CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`
  deploy tx `765472fafca251a27411f6fd5010f042f51163be6b5fe8c0aae86ae3ed55ea96`
- omnibus-vault `CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`
  deploy tx `bc59efcbc8a7d11015d9c36963f07abc5dc63f6348aa942b04f142055d109435`
  (ledger 6274669; policy max_tx 50 XLM, daily 100 XLM, reserve floor 2000 bps)

Seed sequence (`scripts/seed-and-prove.ts`), all successful on-chain
unless noted: admin allowlist `78189e6a...`, customer 1 CAP-84 deposit
120 XLM `092ddd15...`, customer 2 deposit 80 XLM `7765fa32...`, operator
payout 10 XLM `d2987568...`, sweep 50 XLM `c98504b9...`, treasury
accrue **simulated** yield 5 XLM `a78fed91...`, recall 20 XLM
`443e5502...`, guardian ML-DSA-65 freeze `c4f36392...`, operator payout
while frozen rejected by host simulation `Error(Contract, #7)`
VaultFrozen (not submitted, recorded honestly), admin unfreeze
`95792a2a...`. **ADDRESS_V2 custom-account credentials accepted by the
live host**; legacy fallback not needed. Live snapshot: liquid
1,600,000,000 stroops, yield_balance 350,000,000, total 1,950,000,000,
frozen false.

Ledger-api indexer (RPC rail, fresh SQLite) over live events:
6 entries inserted (2 deposits, payout, sweep, simulated yield, recall),
3,223 foreign native-SAC events skipped, customer balances
1,100,000,000 / 800,000,000 stroops, undistributed 50,000,000,
**reconcile delta 0 stroops** vs live snapshot total.

Live-found fixes (historical counts at that stage; cap84-kit then 17/17,
ledger-api then 12/12; current counts in Verified metrics above): (1) SAC `to_muxed_id` can be bytes/string for
muxed-account transfers — only scvU64 is a CAP-84 customer id, other
shapes report unattributed instead of throwing; indexer also skips
undecodable foreign SAC events. (2) Recall SAC leg adapter->vault was
counted as unattributed deposit (delta +200,000,000); indexer now skips
adapter-sourced transfers, Recall event is source of truth.
(3) Scripts round-trip cap84-kit auth entries/deposit txs through XDR
because the symlinked file: dependency resolves a second SDK copy and
XDR class identity differs.
- Incident note: during idempotency verification an RPC read flake made
  the deploy script redeploy an empty vault
  (`CAWYUKZ3DAD645GN2FWHTQSIMHJLA3JARAEHJWXAQTEN75CFOCVWSSDP`, orphaned,
  unused) and overwrite `deployments/testnet.json`. The seeded deployment
  above remained live on-chain; its record was restored verbatim and
  re-verified (`snapshot()` total 1,950,000,000 stroops). Deploy guard
  hardened: never redeploy over recorded state on a read failure.

## Verified metrics (current, 2026-12-16)

| Suite / check | Result |
|---|---|
| Contracts (`cargo test --workspace`, v2 tree incl. proptest) | 56/56 |
| cap84-kit (isomorphic @noble/hashes, CLI, fast-check, two-proof) | 42/42 |
| ledger-api | 33/33 |
| apps/web Judge Sandbox (tests + typecheck + browser-direct build) | 18/18, build clean |
| services/x402-gateway (mocked demo labelled; live-rpc-events indexer) | 11/11 |
| scripts (deploy-guard tests) | 4/4 |
| **Total unit/integration tests** | **164** |
| Proptest timing (2026-12-16, this VM) | default 64 cases/test: warm `cargo test` 56/56 in 14.0s; `PROPTEST_CASES=512` omnibus prop tests 2/2 in 15.6s; first opt-level=2 dependency compile 14m51s |

Stellar Registry (testnet, `unverified` subregistry, published 2026-12-16): [`unverified/muxvault-omnibus@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-omnibus), [`unverified/muxvault-blend-adapter@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-blend-adapter), [`unverified/muxvault-pq-guardian@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-pq-guardian). WASM hashes match `deployments/testnet-v2.json`; verified by `stellar registry fetch-hash`/`current-version` (all `2.0.0`) and Horizon-successful publish txs recorded in `docs/REGISTRY-DRY-RUN.md`. `unverified/` carries no trust (anyone can publish lookalikes): verify hash and author `GCLF4PIARQU2TAJSRTQHQSEEOICYDH3QP6W7KIPNCSRLMOAVQ2QYWCR2` before use. Judges still only need standard stellar-cli v30 for the direct testnet deployment.
| Read-only E2E checks (`cd scripts && npx tsx e2e-readonly.ts`) | v1 23/29; v2 `e2e-readonly-v2.ts` 30 live-window, 35 forced-expired, exit 0 |
| Recorded tx hashes verified on Horizon | v2 15/15 successful (incl. TTL) |
| Reconciliation delta | Proof A cashflow 0 stroops; Proof B SOLVENT_WITH_YIELD (accrued 1,810 at seed) |

Reconciliation equation (split lines):
`customers + undistributed simulated yield + unattributed = vault liquid + yield value`
(seed state: customers 110 + 80 = 190, + 5 undistributed simulated
yield + 0 unattributed = 195 XLM; right side 160 liquid + 35 yield).

Policy error codes: `VaultFrozen` #7, `RecipientNotAllowlisted` #9,
`ExceedsMaxTx` #10, `ReserveFloorBreach` #12. The last three are
simulation-only proofs (`deployments/policy-proofs.json`, nothing
submitted); `VaultFrozen` was a host-simulation rejection during seeding.

## E2E + cold-clone verification (2026-12-16)

Fresh clone of public repo (b876f08, pre-fix historical counts) builds/tests green: contracts
30/30, cap84-kit 17/17, ledger-api 12/12, web 7/7 + production build,
scripts typecheck clean. Read-only live checks match recorded proof:
snapshot liquid 160 / yield 35 / total 195 XLM not frozen, indexer
reconcile delta 0 stroops (110 + 80 + 5 undistributed simulated
yield), all 15 recorded tx hashes successful on Horizon. Repeatable
via `scripts/e2e-readonly.ts`. Full record: `E2E-COLDVERIFY.md`.

Policy rejection proofs, simulation-only (unsigned simulateTransaction,
nothing submitted; `deployments/policy-proofs.json`): payout 51 XLM
-> ExceedsMaxTx Error(Contract, #10); payout to non-allowlisted ->
RecipientNotAllowlisted #9; sweep 160 XLM -> ReserveFloorBreach #12.

Adopted fixes pending push: recall filter counterparty pair
(adapter->vault only), split undistributed simulated yield vs
unattributed in receipt/API/UI, deploy guard fail-closed
(--force-redeploy only, atomic testnet.json write), README TS run
instructions, AGENTS full W addresses + linked tx hashes. Suites
after fixes: cap84-kit 18/18, ledger-api 14/14, web 7/7, scripts 4/4.

## TTL extension (2026-12-16)

All six Soroban entries (instance + WASM code for omnibus-vault,
yield-vault-adapter, pq-guardian-verifier) had ~120,52x ledgers
remaining (~7 days, expiring before the Dec 29 deadline). Extended
with `scripts/extend-ttl.ts` to 3,110,399 ledgers remaining
(network `max_entry_ttl` 3,110,400; extendTo exactly at max was
rejected malformed, max-1 accepted), liveUntil ledger 9,385,506,
~180 days at ~5s/ledger, well past January judging. Two testnet
transactions from the deployer account, total fee charged
1,867,905,498 stroops (186.79 testnet XLM):
[422d1bdf](https://stellar.expert/explorer/testnet/tx/422d1bdf2d2b272ef68e8d2bc3d40d1651f96fe26f433815e1333a01b0a5f991)
(ledger 6275104, to 3,000,000) and
[9fc82375](https://stellar.expert/explorer/testnet/tx/9fc82375975b9f7460467973283f8b51cb47299853dd7bf8bd857d197a3cc2a2)
(ledger 6275107, top-up to 3,110,399). Snapshot verified unchanged
after: liquid 160 / yield 35 / total 195 XLM, frozen false. Full
before/after entry record in `deployments/testnet.json`
(`ttlExtension`). Note: simulation leaves `diskReadBytes=0` for
extend-footprint ops, which the network rejects malformed; the
script sets it to cover serialized entry sizes.

## Persistent-entry TTL extension (2026-12-16)

Persistent entries expire independently of the contract instance.
Checked live at ledger 6275435: vault `Allowlist(payoutRecipient)`
120,207 ledgers remaining and adapter `Balance(vault)` (the 35 XLM
simulated-yield liability) 120,211 remaining, both archiving ~Dec 23;
native SAC `Balance(vault)` / `Balance(adapter)` 517,649 / 517,652
remaining (~30 days, included to match the network max). Recipient
has no SAC balance entry. `DailyOutflow(day)` is disposable by
design and was skipped. All four extended in one permissionless
ExtendFootprintTTL transaction to 3,110,399 ledgers remaining,
liveUntil ledger 9,385,836, tx
[24547cd2](https://stellar.expert/explorer/testnet/tx/24547cd2014f244f9c66f04859217d322d6c5406c0f61abc789fba7be4eebe94)
(ledger 6275437, fee 18,586,436 stroops = 1.86 testnet XLM).
Instance/WASM entries re-queried unchanged at liveUntil 9,385,506.
Snapshot verified unchanged: liquid 160 / yield 35 / total 195 XLM,
frozen false. Record in `deployments/testnet.json`
(`persistentTtlExtension`); `scripts/extend-ttl.ts` now covers all
10 entries and extends only those below target.

## Pre-freeze patch: retention, dedup, API hardening (2026-12-16)

Zero contract redeploy, no submitted transaction, live deployment
untouched (snapshot 160/35/195, delta 0).

1. **Retention trap fixed.** Stock RPC `getEvents` retains 120,960
   ledgers; deploy ledger 6274669 ages out around Dec 23, before the
   Dec 29 deadline. `scripts/capture-checkpoint.ts` captured the 6 seed
   entries from RPC inside the window into
   `deployments/checkpoint.json` (captured at ledger 6275233, oldest
   6154274, checkpointLedger 6274689, labelled recorded data).
   `e2e-readonly.ts` now reads `getHealth().oldestLedger`: inside the
   window, full live RPC replay (26 checks); expired or
   `MUXVAULT_FORCE_EXPIRED=1`, Horizon cross-verification of every
   checkpoint entry (deposits via `contract_credited` muxed id +
   amount; payout/sweep/recall/simulated-yield via successful
   `invoke_host_function` parameters contract/function/customer/amount;
   Horizon has no `result_meta_xdr`), checkpoint replay, RPC tail from
   max(checkpointLedger+1, oldest+10) skipping if past latest, strict
   non-overlapping cutover, reconcile delta 0 vs live snapshot
   (32 checks, proven live forced-expired 2026-12-16). Indexer
   `pollRpcOnce` throws `RetentionWindowError` below the floor instead
   of silently clamping. Mocked-floor unit tests prove the expired path
   offline.
2. **Dedup fixed.** `sac-credit:{op_toid}:{ordinal}` replaces
   `xrail:txHash:amount:customerId`. Live-verified subtlety: Horizon
   effect paging prefix is operation TOID + 1 (deposit RPC event
   0026949562572816384-0000000000 vs Horizon effect
   0026949562572816385-0000000002), so the Horizon rail subtracts 1;
   suffixes never used. Regression tests: two identical W deposits,
   same customer, same operation both count; Horizon duplicates of both
   count once. Legacy xrail fallback remains only for non-TOID fixture
   ids in unit tests.
3. **API hardening.** ledger-api binds 127.0.0.1 by default (`HOST`
   overrides); `READ_ONLY=true` disables `POST /customers` (403). No
   signing keys or payout endpoints exist in the server. Tested.
4. **Documented, not deployed:** `authorize_as_current_contract` v2
   path eliminating surplus-credit (exact-argument one-shot auth for
   the adapter SAC pull, `__check_auth` stays self-only), and Blend v2
   as a future adapter behind the same interface with mark-to-market
   reconciliation. Yield in this deployment remains treasury-funded
   SIMULATED yield, labelled everywhere.

Suites after patch: contracts 30/30, cap84-kit 18/18, ledger-api
21/21, web 7/7 + build, scripts 4/4, total 80. E2E 26 checks
live-window and 32 forced-expired, both exit 0, delta 0.

## v2 Stage 1 contracts (2026-12-16, this tree only; NOT deployed)

No deployment, no transactions, no keys, no push. The live testnet
deployment above remains v1. soroban-sdk =30.0.0, stellar-cli 30.0.1.

1. **Pull-based adapter, zero surplus-credit.** `yield-vault-adapter`
   `deposit(depositor, amount)`: `depositor.require_auth()`, SAC
   `transfer(depositor, adapter, amount)`, exact credit. Surplus logic and
   `InsufficientSurplus` deleted (Overflow keeps code 4); loose tokens are
   unclaimable. Added `redeemable_value(account)` (= credited balance).
   `accrue_yield` kept, treasury-funded simulated, labelled, for CI.
2. **Vault sweep exact-arg one-shot auth.** `sweep_to_yield` calls
   `env.authorize_as_current_contract` with a single entry for the nested
   SAC `transfer(vault, adapter, amount)` (exact contract/function/args,
   consumed on use), then `adapter.deposit(vault, amount)`. `__check_auth`
   unchanged, 100% self-only, same roles. Recall needs no entry: adapter
   `withdraw` authorizes the vault as direct caller and the nested SAC
   transfer is adapter -> vault. Vault adapter interface now
   deposit/withdraw/redeemable_value (snapshot/reserve-floor/recall use
   redeemable value, so the Blend adapter is a drop-in `yield_adapter`).
3. **New `contracts/blend-adapter`** (workspace member): constructor
   `(pool, asset)`, both immutable, no vault restriction (pull-based +
   per-account b-token attribution makes it unnecessary). Deposit pulls
   from depositor, authorizes exactly one nested
   `transfer(adapter, pool, amount)`, `pool.submit` Supply; withdraw
   pre-checks redeemable value, submits Withdraw, post-checks tokens
   received (Blend clips over-withdrawals; a shortfall rolls back), debits
   exact b-tokens burned, pays account. `redeemable_value(account)` =
   floor(account b_tokens * reserve b_rate / 1_000_000_000_000);
   `total_redeemable_value()` reads pool positions directly. Dust deposit
   minting 0 b-tokens rolls back (`ZeroBTokensMinted`).
   Blend interface verified against blend-capital/blend-contracts-v2
   @ 0bf9b74d22affa230554c0422d29936011c61e75: `submit(from, spender, to,
   Vec<Request>) -> Positions`, `Request{request_type:u32,address,amount}`,
   Supply=0, Withdraw=1, `get_positions`, `get_reserve` (config.index,
   data.b_rate, 12 decimals). Tested against a mock pool implementing that
   interface and Blend's floor-mint/ceil-burn/clip semantics; NOT tested
   against a live Blend pool, no live integration claimed.

### Tests: 43/43 (`cargo test --workspace`, no warnings)
- omnibus-vault 22: all 19 v1 tests adapted/pass, plus malicious-adapter
  exact-auth (over-pull / second pull / redirect all trap, enforcing auth
  with a real operator ADDRESS_V2 signature — recording auth bypasses
  invoker-entry matching), honest sweep+recall under enforcing auth, and
  Blend-adapter drop-in (reserve floor, b_rate mark-up, frozen
  payout/sweep blocked + recall of grown value allowed).
- yield-vault-adapter 9: roundtrip, exact pull/credit, racing-claim
  impossible (loose tokens unclaimable by attacker or sender), depositor
  auth, bounds, simulated accrual, owner auth, no claimable surplus, and
  a deterministic fixed-seed stateful sequence (200 ops, invariants after
  every op) in place of proptest (no new dependency; reproducible).
- blend-adapter 7: supply/withdraw at par, b_rate growth (1.0 -> 1.1)
  mark-to-market + grown withdrawal, withdraw bound, loose tokens never
  supplied/claimable, auth, dust rollback, evil-pool over-pull rejected
  under enforcing auth.
- pq-guardian-verifier 5: unchanged.

### Wasm (`stellar contract build`, optimized)
| Contract | Size | SHA-256 |
|---|---|---|
| omnibus_vault.wasm | 17,364 B | 911a23433c4d504241644d65ba6ba8ae5eb4495733f33eccd3f6ed260857f6c8 |
| yield_vault_adapter.wasm | 5,498 B | 02b1339e6100ba8b8fad9e3b82429cf464d39d473f5b86a3f45e7e3bac03d38f |
| blend_adapter.wasm | 10,943 B | fe29d5e3b98d8772c5166ae50dfc82d18176dafb13563cb1e85601da8b5b0512 |
| pq_guardian_verifier.wasm | 2,726 B | bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb |

Deviations: proptest replaced by deterministic stateful sequence (above);
blend constructor has no vault parameter (above); per-account redeemable
value uses attributed b-tokens (aggregate pool-position value exposed as
`total_redeemable_value`, equal up to per-account floor dust).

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

## Market-fit polish (2026-12-16, testnet $0, no new contract features)

Hosted-first landing in `apps/web/src/Landing.tsx` above the operator
control room: buyer story first (exchange/agent platform, 1,000,000
customers / 1 contract / 0 rent per address, capacity labelled design
capacity not traction), proof strip (+1,380 stroops/35s measured Blend
interest, delta 0 SOLVENT_WITH_YIELD, 164 tests), operator/customer
sections, unit-economics table (zero rent/address, measured interest
only, no APY), comparison vs per-customer contracts and memo deposits,
10-line integration snippet. Recorded-manifest labels fixed (Blend
accrual, deployed) so the hosted page never calls the v2 seed simulated
or undeployed. No hosting signup/deploy performed.

x402 live demo: `services/x402-gateway` gained a `live-rpc-events`
indexer (SAC getEvents scan, sums only matching `to_muxed_id` deposits)
and `npm run demo:live`. Recorded run against Judge Sandbox vault
`CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`: customer
366474167, price 100,000 stroops, pre-deposit unlock 402 (live scan 0),
Friendbot burner deposit 200,000 stroops tx
`a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da`
ledger 6277306 SUCCESS, unlocks 200 / idempotent replay / 200 / 402.
Record: `deployments/x402-live-demo.json` (burner public key only, secret
never printed/stored). Mocked demo remains labelled mocked. x402 tests
9 -> 11; total 162 -> **164** (README/AGENTS/BUILD-REPORT parity).
