# Stage 1 invariant audit (2026-12-15)

Audit of the three Stage 1 contracts against Alex's four deviation
invariants. Code read directly; fixes applied where an invariant failed;
tests added; `cargo test --workspace` and `stellar contract build` rerun
green. BUILD-REPORT.md not edited. packages/ not touched.

## 1. Immutable `yield_adapter` — already held, docs added

- Already held: `yield_adapter` is set once in `__constructor`
  (`contracts/omnibus-vault/src/lib.rs`), stored in
  `DataKey::YieldAdapter`, and there is no setter entrypoint anywhere in
  the contract. Admin-compromise adapter-swap drain is closed.
- Fixed (docs): deployment order section added to `README.md` and
  `AGENTS.md` — deploy `yield-vault-adapter` first (its `C...` ID must
  exist), then `pq-guardian-verifier`, then `omnibus-vault`. Test fixture
  already registers adapter before vault; locked in docs for the future
  `deploy-testnet.ts`.

## 2. Surplus-credit adapter

- (a) `accrue_yield` atomicity — already held: `from.require_auth()`,
  then `token.transfer(from -> adapter)`, then `credit()` increments both
  the account balance and `total_liabilities` in the same call; distinct
  `SimYield` event emitted (topic `sim_yield`). Yield never appears as
  unclaimed surplus. Test added: `accrue_yield_never_appears_as_surplus`
  (after accruing 700, `deposit` of 1 by the vault and of 700 by a
  stranger both fail `InsufficientSurplus`; liabilities == 700).
- (b) `deposit` fails above surplus, never clips — already held:
  `if surplus < amount { return Err(InsufficientSurplus) }`, no `min()`
  crediting. Existing test `deposit_cannot_exceed_surplus` covers
  no-transfer, over-by-1, and surplus-consumed cases.
- (c) `withdraw` owner auth — FAILED, fixed: `withdraw` had no
  `require_auth` (anyone could trigger a withdrawal to the owner).
  Added `account.require_auth()` as the first statement, with doc comment
  noting the vault's direct 1-hop call is invoker-authorized without
  invoking vault `__check_auth`. Test added:
  `withdraw_requires_owner_auth` (auths cleared via `set_auths(&[])`,
  `try_withdraw` fails, balance and liabilities unchanged). Existing
  roundtrip and omnibus sweep/recall tests still pass under the new auth.
- (d) Shares — not applicable: the adapter has no pro-rata shares. It is
  a 1:1 liability ledger (`Balance(Address)` + `TotalLiabilities`), so
  there is no `total_shares == 0` case and no share-mint/withdraw
  division or dust. `total_liabilities` can never exceed held tokens:
  credit is bounded by surplus on deposit and matched by an in-call
  transfer on `accrue_yield`; all arithmetic is checked i128.

## 3. Recall while frozen — partially held, role scope fixed

- Already held: `recall_from_yield` has no frozen guard (de-risking,
  funds stay in the vault); `payout` and `sweep_to_yield` both check
  `is_frozen` first, immediately after `require_auth`, before any other
  policy or transfer.
- FAILED, fixed: Admin was not permitted `recall_from_yield` in
  `__check_auth` (operator-only). Added `"recall_from_yield"` to
  `ADMIN_FNS` with rationale comment; role docs in lib.rs header, README
  scope notes, and AGENTS.md updated. Guardian still cannot recall
  (adv5 covers guardian on payout/sweep/recall).
- Test added: `frozen_recall_succeeds_for_operator_and_admin` — sweep
  4,000; guardian ML-DSA-65 `set_frozen(true)` authorized via
  `try_invoke_contract_check_auth`, entrypoint freezes; payout and sweep
  fail `VaultFrozen`; operator-signed recall succeeds (liquid
  6,000 -> 7,500); admin-signed recall succeeds while still frozen
  (liquid -> 10,000, yield 0). Note: entrypoint calls run under
  `mock_all_auths`; the guardian/admin/operator signature paths are
  asserted separately through `check_auth` in the same test.

## 4. No Blend / simulated-yield labelling — fixed in scoped files

- Grep found `Blend` in `README.md`, `AGENTS.md`, and the adapter module
  comment (all in "no Blend integration" phrasing). All three replaced
  with treasury-funded simulated-yield labelling. Scoped grep
  (`README.md`, `AGENTS.md`, `contracts/*/src/`) now returns zero Blend
  references. `accrue_yield` is labelled simulated in code comments,
  README, AGENTS, and the `SimYield`/`sim_yield` event.
- Not edited per instructions: `BUILD-REPORT.md` still contains one
  "No Blend" line in its deviations list. Flagged here; remove when
  BUILD-REPORT is next legitimately updated.

## Results

- Tests: 30/30 green (was 27/27), zero warnings.
  omnibus-vault 19 (+1), yield-vault-adapter 6 (+2),
  pq-guardian-verifier 5 (unchanged).
- Wasm (`stellar contract build`, stellar-cli 30.0.1):
  - omnibus_vault: 17,008 B (was 17,000),
    sha256 `dc1af6aeab9e9220ae8ad54943c7bd6913d3b2d80d3d3c7146b2b50f782b6f93`
  - yield_vault_adapter: 5,067 B (was 4,874),
    sha256 `5572c4679565368cf41eae299c0859018de5dd5a85fef325fa0de5388f438409`
  - pq_guardian_verifier: 2,726 B, unchanged,
    sha256 `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb`
- No deployment, no GitHub, no spend.
