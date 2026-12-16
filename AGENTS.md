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

## Testnet deployment (verified 2026-12-16)
- omnibus-vault `CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`,
  yield-vault-adapter `CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`,
  pq-guardian-verifier `CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`,
  native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.
- Host accepted ADDRESS_V2 custom-account credentials live; no legacy
  fallback needed. Seed tx hashes + reconcile delta 0 in
  `deployments/testnet.json`. Secrets only in gitignored
  `deployments/testnet-keys.json` (600), never in docs/chat.
- Live-found indexer rules: SAC `to_muxed_id` may be bytes/string
  (muxed-account ids) — only scvU64 is a CAP-84 customer; adapter->vault
  SAC transfer is the recall leg and must be skipped by the indexer.
- cap84-kit is a symlinked file: dependency with its own SDK copy;
  scripts round-trip auth entries/deposit txs through XDR before use.
