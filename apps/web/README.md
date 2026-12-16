# @muxvault/web — Control Room

Stage 4: React + Vite + TypeScript strict control room for MuxVault.
Black terminal-style UI. Yield is always labelled **treasury-funded
simulated yield**, never market yield. No keys are held in the UI and
nothing is submitted on-chain from it.

## Modes (data honesty)

The header badge always says where the numbers come from:

- **DEMO FIXTURE** — bundled fixture data in `src/fixture.ts`, used when
  `VITE_DEMO=1` or when ledger-api is unreachable. Fixture entries have
  `txHash: null` (no fake hashes, no explorer links) and the fixture
  vault id is the Phase 0 sample address, not a deployment.
- **LEDGER-API** — connected to a local `services/ledger-api`. The
  snapshot `source` (`fixture` / `not_configured` / future `live`) is
  displayed verbatim; fixture snapshots are never presented as live
  testnet reads. Entries update over SSE (`/events/stream`).

## Run

Demo fixture mode (no backend needed):

```bash
npm install
VITE_DEMO=1 npm run dev
```

Ledger-api mode (start the API first, then the UI):

```bash
# terminal 1: services/ledger-api (see its README for env)
cd ../../services/ledger-api && npm install && PORT=8787 npm start

# terminal 2: this app; /api/* is proxied to VITE_LEDGER_API_URL
cd ../../apps/web && npm install
VITE_LEDGER_API_URL=http://localhost:8787 npm run dev
```

The proxy exists because ledger-api intentionally has no CORS (local
demo only, no auth). Optional `VITE_VAULT_CONTRACT_ID=C...` sets the
header vault id when the API does not report one.

## Panels

Pooled liquidity bar (liquid vs deployed treasury-funded simulated
yield, reserve-floor marker), customers table with CAP-84 `W...`
addresses and provision form (POST /customers in API mode, local
fixture add in demo mode), entries feed (explorer link only when a real
tx hash is present), reconciliation panel (delta stroops, receipt hash,
Merkle root; verify button recomputes the delta locally — receipt-hash
verification stays in ledger-api/cap84-kit because cap84-kit reconcile
uses `node:crypto`), policy red-team panel, and a customer checkout
view that parses a `W...` address with cap84-kit
(`@muxvault/cap84-kit/dist/address.js`, browser-safe deep import) and
shows which customer a deposit would credit.

Red-team buttons run a **SIMULATED POLICY CHECK**: a local mirror of
the omnibus-vault entrypoint rules returning the exact `VaultError`
names (`ExceedsMaxTx`, `RecipientNotAllowlisted`, `ReserveFloorBreach`,
guardian freeze). Not on-chain; no transaction is built or submitted.

## Checks

```bash
npm test        # node:test + tsx: formatting, mode labelling, policy simulator
npm run typecheck
npm run build
```
