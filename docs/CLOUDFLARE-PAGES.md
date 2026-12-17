# Cloudflare Pages hosting (prepared, not deployed)

Alex signs up / connects his own Cloudflare account. No signup or deploy
was done by Muse.

## Two-vault model
- Verified Proof Vault (immutable seed, cold-clone e2e target):
  `CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD`
  adapter `CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD`,
  record `deployments/testnet-v2.json`, checkpoint
  `deployments/checkpoint-v2.json`.
- Judge Sandbox Vault (judge deposits land here, never pollute proof):
  `CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`
  adapter `CCRFYRPL4V6VQO2LZNN322AROXJ7QIH5EN7I2G3LSFKBI5WZAVBDP5XR`,
  record `deployments/sandbox.json`.
- Identical WASM hashes both vaults: vault
  `7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9`,
  blend-adapter
  `53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105`,
  verifier `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb`.

## Pages build settings
- Framework preset: Vite (or None)
- Root directory: `apps/web` — NOTE cap84-kit is a `file:` dependency at
  `../../packages/cap84-kit`; build it first. If Pages root is repo root,
  build command:
  `cd packages/cap84-kit && npm ci && npm run build && cd ../../apps/web && npm ci && VITE_DATA_MODE=browser-direct npm run build`
  output directory `apps/web/dist`.
- Environment: `VITE_DATA_MODE=browser-direct` (static, RPC/Horizon
  direct, bundled manifests). This is now the production default
  (`apps/web/.env.production` + `resolveDataMode`), so a plain
  `npm run build` can no longer ship the DEMO FIXTURE fallback.
  Local ledger-api mode remains for dev: unset in dev, or explicit
  `VITE_DATA_MODE=ledger-api` with the vite `/api` proxy.
  Proof endpoint path is `/customers/:id/proof` on ledger-api.
- SPA fallback: `apps/web/public/_redirects` (`/* /index.html 200`).
- Vite dedupes `@stellar/stellar-sdk` (single copy; see vite.config.ts).

## Deferred
- Pages Functions: not needed for browser-direct mode; optional later.
- KV sandbox deposit log: deferred/documented only. Sandbox deposits are
  discoverable from chain events; KV would be a convenience index, never
  source of truth.
- VaultFrozen red-team: recorded host-simulation trace from seed
  (`Error(Contract, #7)`), labelled recorded, not fake live. Other
  red-team checks simulate live against sandbox vault.
