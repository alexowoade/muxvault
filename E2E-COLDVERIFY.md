# MuxVault E2E + cold-clone verification (2026-12-16)

Verdict: **PASS.** A fresh clone of the public repo builds and tests
green, and read-only checks against the live Stellar testnet deployment
match the recorded proof exactly. Nothing was submitted on-chain
(simulation + Horizon GET only), no keys read/created, no push.

## Cold clone

- `git clone https://github.com/alexowoade/muxvault` into a fresh dir,
  HEAD `b876f08`, 99 tracked files.
- No `deployments/testnet-keys.json` in the repo; no tracked
  `node_modules/` or `target/`.
- Suites from the clone only (npm ci per package, cap84-kit built first):
  - contracts `cargo test --workspace` (Rust 1.100.1): omnibus-vault
    19/19, pq-guardian-verifier 5/5, yield-vault-adapter 6/6 = **30/30**,
    no warnings.
  - cap84-kit: typecheck clean, **17/17** (18/18 after pending fixes).
  - ledger-api: typecheck clean, **12/12** (14/14 after pending fixes).
  - apps/web: typecheck clean, **7/7**, production build clean
    (288 kB JS / 89.5 kB gzip).
  - scripts: typecheck clean (4/4 guard tests after pending fixes).
- SDK instances: `npm ls` in apps/web resolves a single
  `@stellar/stellar-sdk@17.4.0` (via cap84-kit file: dependency); no
  duplicates, so no npm overrides pin added.
- README gap found and fixed (pending push): TypeScript install/test
  instructions were missing; added with cap84-kit-first build order.

## Live E2E (read-only)

Vault `CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`,
adapter `CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`,
verifier `CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`.

- Customer W addresses derived from clone cap84-kit match
  `deployments/testnet.json` (customers 1 and 2, parse round-trips).
- Live `snapshot()` via unsigned RPC simulation: liquid 160 XLM,
  yield_balance 35 XLM, total 195 XLM, frozen false. Identical to
  recorded (latest ledger 6274876 at check; deploy ledger 6274669).
- Indexer RPC rail into fresh temp SQLite: 6 entries (deposits 120/80,
  payout 10, sweep 50, simulated yield 5, recall 20 XLM), foreign SAC
  events skipped. Customer 1 = 110 XLM, customer 2 = 80 XLM,
  undistributed simulated yield = 5 XLM, **reconcile delta 0 stroops**.
- Horizon GET: all 15 recorded tx hashes (uploads, deploys, seed steps
  incl. guardian ML-DSA freeze `c4f36392…`) HTTP 200, successful=true.
- API/UI smoke in LEDGER-API mode: `/health` ok, `/customers` 110/80,
  `/reconcile` delta "0" reconciled true, web page 200 via proxy.
  Honest label: ledger-api has no live snapshot read, so `/snapshot`
  source was "fixture" (recorded values) and onChainTotalSource
  "fixture"; entries/balances were live-indexed. Servers killed after.
- Repeatable: `cd scripts && npx tsx e2e-readonly.ts` (cap84-kit built
  first). 25 checks, exit 0. Never imports keys, temp DB deleted.

## Policy rejection proofs (simulation-only, not submitted)

Unsigned `simulateTransaction` (auth-recording mode; require_auth
recorded, policy checks execute) against the live vault, captured by
`scripts/policy-rejection-proofs.ts` into
`deployments/policy-proofs.json`. No transaction signed or submitted:

- payout 51 XLM to allowlisted recipient -> `Error(Contract, #10)`
  ExceedsMaxTx (max_tx 50 XLM).
- payout 1 XLM to non-allowlisted address -> `Error(Contract, #9)`
  RecipientNotAllowlisted.
- sweep full liquid 160 XLM -> `Error(Contract, #12)`
  ReserveFloorBreach (reserve floor 2000 bps of 195 XLM total).

Same honest class as the recorded VaultFrozen simulation rejection.

## Adopted fixes (pending push, Alex pushes from his PC)

1. Recall filter counterparty pair: indexer skips only
   from=adapter AND to=vault. Tests: adapter->elsewhere same amount is
   not vault inflow and not counted unattributed; adapter->vault recall
   leg skipped; unrelated payer->vault same amount counted unattributed.
2. Split unattributed: cap84-kit receipt and ledger-api `/reconcile`
   surface `undistributedYield` (simulated yield) and `unattributed`
   as separate lines; delta = customers + undistributedYield +
   unattributed - onChainTotal. UI panel shows both lines. Tests:
   stray unattributed deposit keeps delta 0 with its own line.
3. Deploy guard fail-closed: recorded contract IDs in testnet.json
   refuse redeploy unless explicit `--force-redeploy` (manual-delete
   path removed); `saveState` writes atomically (temp + rename).
   Guard unit-tested (scripts 4/4). Deploy was NOT run.
4. Policy rejection simulation proofs above.
5. README/AGENTS full IDs: README already carried full contract IDs,
   W addresses, and linked full tx hashes; AGENTS now also carries
   W addresses and full linked seed tx hashes.
6. SDK single-instance verified; no overrides needed.

Pending-push files: AGENTS.md, README.md, E2E-COLDVERIFY.md,
BUILD-REPORT.md, apps/web/src/{App.tsx,fixture.ts,types.ts},
deployments/policy-proofs.json, packages/cap84-kit/src/reconcile.ts,
packages/cap84-kit/test/reconcile.test.ts,
scripts/{deploy-testnet.ts,e2e-readonly.ts,lib.ts,package.json,
policy-rejection-proofs.ts,test/deploy-guard.test.ts},
services/ledger-api/src/{db.ts,indexer.ts,server.ts},
services/ledger-api/test/ledger.test.ts.

## Limits

- RPC getEvents retention (120,960 ledgers): seed ages out ~Dec 23.
  SUPERSEDED 2026-12-16: recorded checkpoint + Horizon
  cross-verification + strict RPC tail; see pre-freeze section below.
  Skipped foreign SAC count grows with traffic.
- Cross-rail dedup collision: SUPERSEDED 2026-12-16 by
  sac-credit:{op_toid}:{ordinal} keys (Horizon prefix = TOID+1).
- ledger-api has no API auth (local demo only; binds 127.0.0.1 by
  default, READ_ONLY=true disables POST /customers) and no live
  snapshot read; snapshot source is labelled fixture/not_configured
  honestly.
- Simulated yield is treasury-funded and labelled simulated
  everywhere; it is not market yield.

## TTL extension note (2026-12-16)

Post-verification, all six contract instance/code entries were
extended from ~120,52x ledgers remaining to 3,110,399 remaining
(liveUntil 9,385,506, ~180 days), txs
[422d1bdf](https://stellar.expert/explorer/testnet/tx/422d1bdf2d2b272ef68e8d2bc3d40d1651f96fe26f433815e1333a01b0a5f991)
and
[9fc82375](https://stellar.expert/explorer/testnet/tx/9fc82375975b9f7460467973283f8b51cb47299853dd7bf8bd857d197a3cc2a2),
total fee charged 186.79 testnet XLM. Snapshot unchanged
160/35/195 XLM, frozen false. Details in BUILD-REPORT.md and
`deployments/testnet.json` (`ttlExtension`); repeatable via
`scripts/extend-ttl.ts`.

Persistent entries (vault Allowlist, adapter Balance, native SAC
Balance(vault)/Balance(adapter)) were extended separately to
liveUntil 9,385,836 (3,110,399 remaining), tx
[24547cd2](https://stellar.expert/explorer/testnet/tx/24547cd2014f244f9c66f04859217d322d6c5406c0f61abc789fba7be4eebe94),
fee 1.86 testnet XLM, snapshot unchanged 160/35/195. Record:
`deployments/testnet.json` (`persistentTtlExtension`).

## Pre-freeze patch verification (2026-12-16)

- Checkpoint captured live from RPC inside the retention window:
  `deployments/checkpoint.json`, 6 entries, captureLedger 6275233,
  oldest 6154274, retention 120960, checkpointLedger 6274689.
- Live-window E2E: 26 checks, exit 0, mode=live-rpc, delta 0,
  snapshot 160/35/195.
- Forced-expired E2E (`MUXVAULT_FORCE_EXPIRED=1`): 32 checks, exit 0.
  All 6 checkpoint entries Horizon-verified (2 deposits via
  contract_credited muxed id + amount; payout/sweep/simulated-yield/
  recall via invoke_host_function parameters), checkpoint replay
  inserted 6, RPC tail from 6274690 inserted 0, delta 0 vs live total.
- Suites: contracts 30/30, cap84-kit 18/18, ledger-api 21/21
  (incl. mocked-floor expired-path, identical-deposit dedup,
  cross-rail TOID+1, READ_ONLY tests), web 7/7 + build, scripts 4/4.
  Total 80.
- No contract redeploy, no submitted transaction, no keys touched.
  Simulated yield remains labelled simulated; Blend and
  authorize_as_current_contract are documented v2 paths only.
