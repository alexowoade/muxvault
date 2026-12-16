# Verification commands (per package, no npm workspaces)

There is no root `package.json` and no npm workspaces setup: each
TypeScript package installs and verifies independently. `apps/web` and
`services/ledger-api` consume `@muxvault/cap84-kit` through a symlinked
`file:` dependency and import its built `dist/`, so **build cap84-kit
first**. cap84-kit's own dependencies (including `@noble/hashes`) are
installed by cap84-kit's `npm ci`, not by the consuming packages.

Run from the repo root, in this order:

```bash
cd packages/cap84-kit && npm ci && npm run build && npm run typecheck && npm test && cd ../..
cd services/ledger-api && npm ci && npm run build && npm run typecheck && npm test && cd ../..
cd apps/web && npm ci && npm run typecheck && npm test && npm run build && cd ../..
```

Expected results (2026-12-16, Node 24):

| Package | Tests | Typecheck | Build |
|---|---|---|---|
| `packages/cap84-kit` | 42/42 | clean (`tsconfig.json` + `tsconfig.test.json`) | `tsc` -> `dist/` |
| `services/ledger-api` | 33/33 | clean (src + test) | `tsc` -> `dist/` |
| `apps/web` | 18/18 | clean (src + test) | `tsc --noEmit` + `vite build` |

Offline sample verification (recorded v2 seed data, labelled as such in
the files; no network, no transaction):

```bash
cd packages/cap84-kit
node dist/cli.js verify-proof ../../deployments/sample-proof-customer1.json   # exit 0, valid:true
node dist/cli.js verify-receipt ../../deployments/sample-receipt.json        # exit 0, valid+reconciled
cd ../..
```

Notes:

- cap84-kit `index.ts` is browser-isomorphic (SHA-256 via
  `@noble/hashes` 2.2.0; no `node:*`, no `Buffer` outside `src/cli.ts`),
  so `apps/web` imports `verifyInclusionProof` / `buildInclusionProof`
  and `buildReconciliationReceipt` from the kit directly; there is no
  duplicate Merkle implementation in the web app. `apps/web/vite.config.ts`
  dedupes `@stellar/stellar-sdk` to a single copy.
- The ledger-api proof route is `GET /customers/:id/proof`. The `/api`
  prefix seen in `apps/web` is only the Vite dev/preview proxy and is
  stripped before requests reach ledger-api.
- `cap84 inspect-tx` defaults to testnet Horizon; `--network mainnet`
  is a read-only Horizon lookup only. Nothing in these commands submits
  a transaction or spends anything.
