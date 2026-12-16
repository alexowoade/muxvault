# @muxvault/ledger-api

Stage 3: SQLite sub-ledger, dual-rail indexer, and HTTP API for MuxVault.
Consumes `@muxvault/cap84-kit` (file dependency) for CAP-84 `W...`
addresses, SAC transfer event decoding, and reconciliation receipts.

Stack choices, documented: **node:sqlite** (built into Node 24, no native
build, no better-sqlite3), **node:http** (no framework; the surface is
small), TypeScript strict, tests via node:test + tsx. All amounts are
stroops as decimal strings in JSON and TEXT in SQLite; kind determines
the sign.

## Run

```bash
npm install
npm test
npm run typecheck

VAULT_CONTRACT_ID=C... TOKEN_CONTRACT_ID=C... \
RPC_URL=https://soroban-testnet.stellar.org \
HORIZON_URL=https://horizon-testnet.stellar.org \
START_LEDGER=123456 DB_PATH=ledger.db PORT=8787 \
npm start
```

Indexer polling starts only when vault + token IDs and at least one rail
URL are set. Without them the API still serves the local sub-ledger.
`SNAPSHOT_JSON` supplies a fixture snapshot (labelled `source:"fixture"`)
until the vault is deployed and `snapshot()` is read on-chain.

## API (no auth — local demo only, never expose beyond localhost)

- `GET /health` — entry/customer counts, indexer cursors
- `GET /customers`, `POST /customers {label, customerId?}` (derives `W...`),
  `GET /customers/:id` — includes `balanceStroops`
- `GET /entries?customer=&kind=&limit=`
- `GET /customers/:id/proof` — Merkle inclusion proof for one customer
  (snake_case: `ledger_seq`, `vault`, `on_chain_total`, `merkle_root`,
  `customer`, `balance`, `siblings`, `leaf_index`, `leaf_count`);
  verifies offline with cap84-kit `verifyInclusionProof` or
  `cap84 verify-proof`. This is the ledger-api path; `/api/...` exists
  only as the apps/web Vite dev-proxy prefix and is stripped there.
- `GET /reconcile?onChainTotal=&ledger=` — cap84-kit receipt: delta
  stroops, receipt hash, Merkle root. Without `onChainTotal`, falls back
  to the fixture snapshot total and says so (`onChainTotalSource`).
- `GET /reconcile?mode=blend&liquid=&bTokens=&bRate=&netSuppliedPrincipal=&cycles=&max_withdrawable=`
  — Blend mark-to-market (old fields unchanged) plus additive two-proof
  fields: `classification` (`SOLVENT_WITH_YIELD` / `SOLVENT_WITHIN_DUST` /
  `SOLVENCY_DEFICIT` / `LEDGER_DRIFT`), `proof_a` (exact cashflow:
  `liquid + net_swept_principal - customer_principal == 0`, net swept =
  gross sweep entries - gross recall entries and may be negative once
  interest is realized; customer principal = deposits - payouts +
  unattributed; simulated yield excluded), `proof_b` (MTM surplus vs
  dust bound `k_sweeps` = cycles * per-cycle allowance capped at
  2 stroops), and `serviceable_coverage_bps` =
  floor((liquid + max_withdrawable) * 10000 / liabilities), null when
  `max_withdrawable` is not supplied or liabilities are 0.
  `netSuppliedPrincipal` may be negative (recall > swept);
  `net_supplied_principal_matches_ledger` flags when the caller's value
  disagrees with the ledger-derived net swept principal.
- `GET /snapshot` — contract Snapshot shape; `source` is `fixture` or
  `not_configured`, never presented as a live read.
- `GET /events/stream` — SSE `entry` events for newly inserted entries.

## Indexer design

Sources of truth, chosen so one token movement is never counted twice:

- SAC `transfer` to the vault (RPC rail) → `deposit` (attributed via
  `to_muxed_id`) or `unattributed` (no muxed id; tracked separately,
  never guessed).
- Vault `payout` event → `payout` debit (it carries `customer_id`; the
  SAC transfer-out leg is skipped).
- Vault `sweep` / `recall` events → internal liquid↔yield moves; they
  change neither customer balances nor the vault total.
- Adapter `sim_yield` event → `yield`: treasury-funded **simulated**
  yield, added to undistributed until allocated. Never market yield.
- Horizon `contract_credited` effects → same deposit/unattributed kinds.

Balances are derived from entries (`deposit − payout` per customer;
`unattributed + yield` = undistributed), never stored, so replay cannot
drift them. Reconciliation delta is
`customers + undistributed − onChainTotal`.

## Idempotency and dedup (honest limits)

- Same-rail replay: `idempotency_key` = rail + event id (RPC event id,
  or tx hash + batch index; Horizon paging token). Re-ingesting a batch
  changes nothing (tested).
- Cross-rail dedup: deposits carry
  `dedup_key = xrail:<txHash>:<amount>:<customerId|unattributed>`, so the
  same deposit seen via RPC and Horizon counts once (tested both orders).
  **Limit:** two genuinely distinct deposits in one transaction with the
  same amount to the same customer collide under this key and count once.
  Accepted for demo scope; a production indexer needs per-operation
  indexing from transaction results.
- Cursors persist per rail in `indexer_cursor` (RPC pagination cursor +
  last ledger; Horizon paging token). Polling backs off exponentially
  (1s → 60s cap) on errors. RPC `getEvents` retention is limited
  (~7 days on public endpoints): a long-stopped indexer can miss events
  and must resync from Horizon / transaction history. Not handled here.
- Horizon rail scans the global effects stream and filters client-side;
  fine for testnet demo volume, not for mainnet scale.
- No authentication on the API and no TLS. Local demo only.
- Live indexing is **not yet proven**: tests use fixture events in both
  SAC data shapes. First live proof belongs to the deploy/seed stage.
