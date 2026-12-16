# @muxvault/web — Control Room

Hosted-first landing + operator control room + customer checkout + Judge
Sandbox. React + Vite + TypeScript strict, black terminal-style UI.
Story first (exchange/agent-platform buyer: 1,000,000 customers, 1
contract, 0 rent per CAP-84 deposit address; capacity labelled design
capacity, not traction), proof second (+1,380 stroops/35s measured Blend
TestnetV2 interest, delta 0 SOLVENT_WITH_YIELD, 164 tests), then unit
economics, comparison vs per-customer contracts/memo deposits, and a
10-line integration snippet (`src/Landing.tsx`). V2 yield is real Blend
accrual labelled measured-stroops-only (no APY); the simulated adapter is
CI/v1 only and labelled simulated where it appears. No keys are held in
the UI; sandbox burner secrets exist only in browser memory.

## Modes (data honesty)

The header badge always says where the numbers come from:

- **DEMO FIXTURE** — bundled fixture data in `src/fixture.ts`, used when
  `VITE_DEMO=1` or when ledger-api is unreachable. Fixture entries have
  `txHash: null` (no fake hashes, no explorer links) and the fixture
  vault id is the Phase 0 sample address, not a deployment.
- **BROWSER-DIRECT** — hosted static build (`VITE_DATA_MODE=browser-direct`):
  bundled recorded proof manifest (labelled recorded seed) plus live
  RPC/Horizon reads and sandbox deposits direct from the browser. This is
  the hosted-first mode; see `docs/CLOUDFLARE-PAGES.md` (prepared, no
  signup/deploy performed).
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
Merkle root; verify button rebuilds the cap84-kit receipt in the
browser — the kit is browser-isomorphic, SHA-256 via `@noble/hashes`,
no `node:crypto`/`Buffer` — and compares delta/root/hash), policy
red-team panel, and a customer checkout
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

## Judge Sandbox (testnet only)

Lazy-loaded panel (`src/sandbox/`) below the control room, badged
**TESTNET ONLY** with no mainnet switcher. Sandbox actions hit testnet
RPC/Friendbot for real even when the panels above show DEMO FIXTURE
data, and each step labels what is live, simulated, or pending:

1. **Derive W address** for any uint64 customer id (0..2^64-1, strict
   decimal parse), round-trip verified locally via cap84-kit.
2. **Friendbot burner deposit**: ephemeral in-browser keypair (secret
   never shown/stored), Friendbot funding, SAC transfer of the vault
   token to the W address, simulate → sign → submit → poll
   `getTransaction` (success claimed only on SUCCESS) → poll SAC
   `getEvents` for `to_muxed_id` (attribution claimed only if the event
   is observed; otherwise "attribution pending"). Explorer link shown
   as pending until confirmed. Friendbot funds native XLM only; if the
   vault token is BlendUSDC (`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`,
   Blend's test token, never plain USDC) the burner holds none and
   simulation fails honestly. Blend TestnetV2 pool:
   `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`.
3. **Live policy red-team** via `simulateTransaction` against the
   deployed vault (unsigned, auth-recording, nothing submitted):
   ExceedsMaxTx #10, RecipientNotAllowlisted #9, ReserveFloorBreach
   #12, AmountNotPositive #8, amounts derived from live
   `snapshot()`/`policy()` and preconditions checked live
   ("inconclusive" instead of a fake pass). VaultFrozen #7 is not
   live-triggerable without actually freezing the vault, which the UI
   refuses; the older local mirror remains labelled SIMULATED POLICY
   CHECK.
4. **Merkle proof verifier drawer**: builds/verifies inclusion proofs
   with cap84-kit's own `buildInclusionProof`/`verifyInclusionProof`
   imported directly (browser-isomorphic kit; no local re-implementation).
   Paste ledger-api snake_case proof JSON from
   `GET /customers/:id/proof` to verify it as-is (the `/api` prefix in
   this app is only the Vite dev proxy, stripped before ledger-api);
   tamper check (+1 stroop) must fail.

Env (all testnet): `VITE_VAULT_CONTRACT_ID`, `VITE_TOKEN_CONTRACT_ID`,
`VITE_TOKEN_LABEL`, `VITE_ADAPTER_CONTRACT_ID`, `VITE_RPC_URL`,
`VITE_FRIENDBOT_URL`. `@stellar/stellar-sdk` is pinned 17.4.0 and
code-split into the sandbox chunk.

## Hosting proposal (free static, no signup performed)

The production build is fully static (`dist/`), and the sandbox talks
directly to public testnet RPC/Friendbot from the browser, so no
backend is required for the judge demo. Recommended, in order:

1. **Cloudflare Pages** (free tier): connect the GitHub repo, build
   `cd apps/web && npm install && npm run build`, output
   `apps/web/dist`. Free HTTPS + custom domain; ledger-api mode still
   needs a local API, so set `VITE_DEMO=1` for the hosted control room
   (DEMO FIXTURE badge stays honest) while the sandbox stays live
   testnet.
2. **GitHub Pages** (free with the repo): same static output via
   Actions; needs `base` set if served from a project subpath.
3. **Netlify / Vercel free tiers**: equivalent static hosting.

No account was created and nothing was deployed for this proposal;
Alex signs up / connects the repo himself if he wants it hosted.
