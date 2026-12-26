# MuxVault v2 — Proof (Stellar testnet, 2026-12-16)

One page, every claim checkable. Values copied exactly from `deployments/testnet-v2.json`, `deployments/sandbox.json`, `deployments/checkpoint-v2.json`, `deployments/x402-live-demo.json`, and `docs/REGISTRY-DRY-RUN.md`. Testnet only, $0 spend, no mainnet. No users, revenue, or APY claimed.

## Verify in one command

```bash
./scripts/verify-all.sh          # 185 tests + web build + read-only E2E
./scripts/verify-all.sh --quick  # TS suites + web build only
```

Read-only: submits no transaction, needs no keys. Per-package commands: `docs/VERIFICATION.md`.

## Verified Proof Vault (immutable seed, judges read this)

Deposits disabled in UI; this vault is never polluted by judge deposits. Deploy ledger 6276419, deployed 2026-12-16T07:22:29.187Z.

| Contract | ID | WASM hash | WASM bytes | Upload tx | Deploy tx |
|---|---|---|---|---|---|
| omnibus-vault | [`CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD`](https://stellar.expert/explorer/testnet/contract/CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD) | `7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9` | 18261 | [`338c5a212172de0fe7b609191f24075deb1713e0c8c011ffc218a6a73bd6d9b5`](https://stellar.expert/explorer/testnet/tx/338c5a212172de0fe7b609191f24075deb1713e0c8c011ffc218a6a73bd6d9b5) | [`13f87d4ab97d16fb16007411125ed1d665c854aeb5fae4c47496195410df6975`](https://stellar.expert/explorer/testnet/tx/13f87d4ab97d16fb16007411125ed1d665c854aeb5fae4c47496195410df6975) |
| blend-adapter | [`CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD`](https://stellar.expert/explorer/testnet/contract/CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD) | `53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105` | 13325 | [`62b0a37977fddb5d76b28bb1111e02125a794b43bc62fd136b74abbf98e1a4e3`](https://stellar.expert/explorer/testnet/tx/62b0a37977fddb5d76b28bb1111e02125a794b43bc62fd136b74abbf98e1a4e3) | [`9695082bdf08ee0a9caf28dff3f838049ad5e2636a825909a617cb586bfee151`](https://stellar.expert/explorer/testnet/tx/9695082bdf08ee0a9caf28dff3f838049ad5e2636a825909a617cb586bfee151) |
| pq-guardian-verifier | [`CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR`](https://stellar.expert/explorer/testnet/contract/CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR) | `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb` | 2726 | [`926114027a207bdf9ddec4cfdba566c9dce14c8dc2c9670c3e07b8908817ec85`](https://stellar.expert/explorer/testnet/tx/926114027a207bdf9ddec4cfdba566c9dce14c8dc2c9670c3e07b8908817ec85) | [`6f40bfbe000a35e7571d974f9a3bd524b77b72f0f2b1fe1ded557fd227ea8f26`](https://stellar.expert/explorer/testnet/tx/6f40bfbe000a35e7571d974f9a3bd524b77b72f0f2b1fe1ded557fd227ea8f26) |

Blend TestnetV2 pool `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`, native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`. Policy: max tx 500000000 stroops, daily limit 1000000000 stroops, reserve floor 2000 bps.

Customer `W...` deposit addresses (CAP-84, derived from vault + u64 id):

- Customer 1: `WDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ6AAAAAAAAAAAAFMSW`
- Customer 2: `WDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ6AAAAAAAAAAAAI5BW`

Seed transactions:

| Step | Ledger | Tx |
|---|---|---|
| admin_set_recipient_allowlist | 6276422 | [`90b55759fc228e8ab971c117e344942354f8b59052b0978655e7a0a89126d2fd`](https://stellar.expert/explorer/testnet/tx/90b55759fc228e8ab971c117e344942354f8b59052b0978655e7a0a89126d2fd) |
| customer1_deposit_cap84 | 6276423 | [`815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543`](https://stellar.expert/explorer/testnet/tx/815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543) |
| customer2_deposit_cap84 | 6276424 | [`362ad9eb82442c17679c890a10eca1f78d7c9980fb874ad9af90ef7c8decf62c`](https://stellar.expert/explorer/testnet/tx/362ad9eb82442c17679c890a10eca1f78d7c9980fb874ad9af90ef7c8decf62c) |
| operator_payout_customer1 | 6276425 | [`eeb69afe3aaad88fbcb0bf4f58e865a9995dd77c1c9f7bc223a5bd7ad40a9210`](https://stellar.expert/explorer/testnet/tx/eeb69afe3aaad88fbcb0bf4f58e865a9995dd77c1c9f7bc223a5bd7ad40a9210) |
| operator_sweep_to_blend | 6276426 | [`0d7f4978a9c913bf4e305fbbb102c32f0904ff09fc80f8d4a37386c6e085ab1a`](https://stellar.expert/explorer/testnet/tx/0d7f4978a9c913bf4e305fbbb102c32f0904ff09fc80f8d4a37386c6e085ab1a) |
| operator_recall_from_blend | 6276434 | [`e2d8cbf63b14569963c19dca0b2ed74a11fcfb3b87cc2ded2222be0d264d3012`](https://stellar.expert/explorer/testnet/tx/e2d8cbf63b14569963c19dca0b2ed74a11fcfb3b87cc2ded2222be0d264d3012) |
| guardian_mldsa_set_frozen_true | 6276435 | [`11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b`](https://stellar.expert/explorer/testnet/tx/11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b) |
| operator_payout_while_frozen_must_fail | — | no tx: host simulation rejected (VaultFrozen); not submitted (`HostError: Error(Contract, #7)`) |
| admin_set_frozen_false | 6276436 | [`146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41`](https://stellar.expert/explorer/testnet/tx/146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41) |

Recorded seed snapshot: liquid 1600000000, yield 300001810, max_withdrawable 300001810, total 1900001810 stroops, frozen false. Live yield/total grow with the Blend b_rate; re-read with the E2E command below.

TTL: 11 entries extended to liveUntil ledger 9,386,843 in tx [`0ec7411720bffe6caba7dafabe984a9c1d715ee959b685d70aa3ef21e5eebab0`](https://stellar.expert/explorer/testnet/tx/0ec7411720bffe6caba7dafabe984a9c1d715ee959b685d70aa3ef21e5eebab0) (ledger 6276444).

## Judge Sandbox Vault (identical WASM, anyone can deposit)

Web/x402 defaults point here. Deploy ledger 6276472, deployed 2026-12-16T07:26:53.899Z.

| Contract | ID | WASM hash | WASM bytes | Upload tx | Deploy tx |
|---|---|---|---|---|---|
| omnibus-vault | [`CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`](https://stellar.expert/explorer/testnet/contract/CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q) | `7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9` | 18261 | [`9324198a45896fa69c582de498995339cc6a666462d36963407cd0bb7deee684`](https://stellar.expert/explorer/testnet/tx/9324198a45896fa69c582de498995339cc6a666462d36963407cd0bb7deee684) | [`f1e6ed6768b6692e615c28b683a37ee943f900ec6bca5661264251fbee924c04`](https://stellar.expert/explorer/testnet/tx/f1e6ed6768b6692e615c28b683a37ee943f900ec6bca5661264251fbee924c04) |
| blend-adapter | [`CCRFYRPL4V6VQO2LZNN322AROXJ7QIH5EN7I2G3LSFKBI5WZAVBDP5XR`](https://stellar.expert/explorer/testnet/contract/CCRFYRPL4V6VQO2LZNN322AROXJ7QIH5EN7I2G3LSFKBI5WZAVBDP5XR) | `53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105` | 13325 | [`4b5b96dc8a713bff6e8f8c0babeed3afeffda2fad9f4a5ecc732809b5e38ab8f`](https://stellar.expert/explorer/testnet/tx/4b5b96dc8a713bff6e8f8c0babeed3afeffda2fad9f4a5ecc732809b5e38ab8f) | [`90291976daf7503f10ac7286fb86256e0aa798211775b35d0c86fe325eede9a8`](https://stellar.expert/explorer/testnet/tx/90291976daf7503f10ac7286fb86256e0aa798211775b35d0c86fe325eede9a8) |
| pq-guardian-verifier | [`CBRRZEPAXTBODEXIRV2JL4QXJJXGMBUATMF3ZQVM64UOU4YBSVRVOTCG`](https://stellar.expert/explorer/testnet/contract/CBRRZEPAXTBODEXIRV2JL4QXJJXGMBUATMF3ZQVM64UOU4YBSVRVOTCG) | `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb` | 2726 | [`4539b5edac89d153e578035d03124fc1c3eac418bf0970e1def2a3096d2bb97b`](https://stellar.expert/explorer/testnet/tx/4539b5edac89d153e578035d03124fc1c3eac418bf0970e1def2a3096d2bb97b) | [`e183f14b52aac204983c016aa7b4e7075570382eef982c89c3760755eb71c874`](https://stellar.expert/explorer/testnet/tx/e183f14b52aac204983c016aa7b4e7075570382eef982c89c3760755eb71c874) |

Blend TestnetV2 pool `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`, native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`. Policy: max tx 500000000 stroops, daily limit 1000000000 stroops, reserve floor 2000 bps.

Customer `W...` deposit addresses (CAP-84, derived from vault + u64 id):

- Customer 1: `WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAAAAAAAAE3DA`
- Customer 2: `WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAAAAAAAAJKQA`

Seed transactions:

| Step | Ledger | Tx |
|---|---|---|
| admin_set_recipient_allowlist | 6276476 | [`cea77b8745b5f1c8a0ccb40db7785315573ac53c54d66714c12b3cb49bab7f12`](https://stellar.expert/explorer/testnet/tx/cea77b8745b5f1c8a0ccb40db7785315573ac53c54d66714c12b3cb49bab7f12) |
| customer1_deposit_cap84 | 6276477 | [`a55564066a87030ab59faaccf237cc509c4d7dc99fac50441890525a0878d145`](https://stellar.expert/explorer/testnet/tx/a55564066a87030ab59faaccf237cc509c4d7dc99fac50441890525a0878d145) |
| operator_sweep_to_blend | 6276478 | [`4b1fe26817c500a0c68040d0f909ff4738389ac503ddeb895294ad015e48a1fb`](https://stellar.expert/explorer/testnet/tx/4b1fe26817c500a0c68040d0f909ff4738389ac503ddeb895294ad015e48a1fb) |

Recorded seed snapshot: liquid 50000000, yield 49999999, max_withdrawable 49999999, total 99999999 stroops, frozen false. Live yield/total grow with the Blend b_rate; re-read with the E2E command below.

TTL: 11 entries extended to liveUntil ledger 9,386,843, 9,386,880 in tx [`c5e94adb93c943ff9afdf73ea2d1bb686af65acc504fc04a54fe7f51d25a9677`](https://stellar.expert/explorer/testnet/tx/c5e94adb93c943ff9afdf73ea2d1bb686af65acc504fc04a54fe7f51d25a9677) (ledger 6276481).

## Reconciliation and measured yield (proof vault, at seed record)

- Proof A cashflow delta: **0 stroops** (deposits 2000000000, payouts 100000000, swept 500000000, recalled 200000000, unattributed 0).
- Proof B classification: **SOLVENT_WITH_YIELD**, accrued yield 1810 stroops at seed record, serviceable coverage 10000 bps.
- Customer balances: customer 1 1100000000 stroops, customer 2 800000000 stroops; total 1900000000 stroops.
- Measured Blend interest: yield_balance 499999999 -> 500001379 stroops over 35s = **+1380 stroops measured**, no APY claimed. Real Blend TestnetV2 XLM reserve, Supply(0)/Withdraw(1) only; the simulated adapter is CI-only and labelled simulated.
- Guardian freeze honesty: the ML-DSA-65 `set_frozen(true)` tx above is on chain; the frozen payout was rejected in host simulation (`Error(Contract, #7)` VaultFrozen) and **not submitted**, so there is deliberately no rejected-withdrawal tx hash. Admin unfreeze tx is on chain above.
- Checkpoint: 5 recorded seed entries, checkpointLedger 6276434, captured 2026-12-16T07:24:24.814Z inside the RPC retention window (120960 ledgers); forced-expired E2E replays it with Horizon cross-verification.

## Stellar Registry (testnet, unverified subregistry, v2.0.0)

| Registry name | WASM hash | Publish tx | Page |
|---|---|---|---|
| `unverified/muxvault-omnibus@2.0.0` | `7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9` | [`a8f460642e3dbc98ed7c91882766a9f70c48f4c6538e9729da85b3cbc2a22138`](https://stellar.expert/explorer/testnet/tx/a8f460642e3dbc98ed7c91882766a9f70c48f4c6538e9729da85b3cbc2a22138) | https://testnet.rgstry.xyz/wasms/unverified/muxvault-omnibus |
| `unverified/muxvault-blend-adapter@2.0.0` | `53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105` | [`2f2a5e8500f18106af82d5a54ab55185b83b6cb487fc149bf34f5602e27eae3b`](https://stellar.expert/explorer/testnet/tx/2f2a5e8500f18106af82d5a54ab55185b83b6cb487fc149bf34f5602e27eae3b) | https://testnet.rgstry.xyz/wasms/unverified/muxvault-blend-adapter |
| `unverified/muxvault-pq-guardian@2.0.0` | `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb` | [`5d1682c38901e7d66d74f0fa6d93e31231f84651a5bad1cfed4e44f6c3a63ccf`](https://stellar.expert/explorer/testnet/tx/5d1682c38901e7d66d74f0fa6d93e31231f84651a5bad1cfed4e44f6c3a63ccf) | https://testnet.rgstry.xyz/wasms/unverified/muxvault-pq-guardian |

Author `GCLF4PIARQU2TAJSRTQHQSEEOICYDH3QP6W7KIPNCSRLMOAVQ2QYWCR2`. `unverified/` carries no trust: verify hash and author. No SEP-58 metadata, no reproducible-build claim. Full record: `docs/REGISTRY-DRY-RUN.md`.

## x402 live demo (sandbox vault)

402 challenge -> Friendbot-funded deposit of 200000 stroops to `WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAABLV7TW5P7M` (customer id 366474167) in tx [`a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da`](https://stellar.expert/explorer/testnet/tx/a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da) (ledger 6277306) -> unlock 200, idempotent replay 200, second unlock 200, third 402. Indexer source `live-rpc-events`, live=true, mocked=false; demo scope: resource content + in-memory challenge/spend tracking + bounded RPC event scan; ledger-api is the durable indexer. Record: `deployments/x402-live-demo.json`.

## Sandbox steps 5-7 (live on main and muxvault.pages.dev, testnet, 2026-12-17)

- Step 4 CAP-87 ML-DSA-65: browser keygen/sign, live Soroban
  simulateTransaction against stateless echo verifier
  [`CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56`](https://stellar.expert/explorer/testnet/contract/CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56):
  valid OK (cpuInstructions 3108431 at ledger 6295212), 1-byte tamper
  REJECTED `HostError: Error(Crypto, InvalidInput)`. Production guardian
  verifier stays locked to its stored key, never rotated.
- Step 5 x402: real testnet SAC settlement; the 402/200 messages are
  built in the page, not sent over HTTP (`services/x402-gateway` is the
  HTTP server). The receipt reports only verified settlement (tx, ledger, to_muxed_id,
  attributionObserved), no hardcoded vault delta.
- Step 7 Proof C BN254 Groth16 private balance threshold (one record in
  an operator-anchored root, not vault solvency), anchored-root + nullifier
  replay guard: solvency-verifier
  [`CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY`](https://stellar.expert/explorer/testnet/contract/CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY),
  WASM 7874 bytes, hash
  `6910ee133ca3010289a6f069ec2403979c184651b0825c25c27387eacd53230d`,
  upload tx [`0fc02b88b4b493376e46fc289bd017bdddd2c6a2dea08fd621e2298569930eec`](https://stellar.expert/explorer/testnet/tx/0fc02b88b4b493376e46fc289bd017bdddd2c6a2dea08fd621e2298569930eec),
  deploy tx [`5750b6e947d002c33d2bafae1ec4c79a87dfcc108860c852bd68b154807d1f57`](https://stellar.expert/explorer/testnet/tx/5750b6e947d002c33d2bafae1ec4c79a87dfcc108860c852bd68b154807d1f57)
  (ledger 6295474, constructor admin + initial fixture root
  `2ed5317d...e89de`, since rotated). Live Proof Vault root anchored
  2026-12-17: Poseidon depth-10 tree over the real Proof Vault seed
  customer balances (110 + 80 XLM, total 1,900,000,000 stroops; live
  snapshot total 1,902,420,178 incl. accrued Blend yield at ledger
  6296749) with fresh >=128-bit random salts kept only in gitignored
  `build/` (never committed or printed), threshold 500,000,000 stroops
  (both seed customers clear it). Public artifact
  `fixtures/live-proof-soroban.json`, operator scripts
  `scripts/prove-live-vault.mjs` + `scripts/anchor-live-vault-root.mjs`
  (VK export matched `fixtures/verification_key.json` before proving;
  no contract redeploy, vault untouched). Root
  `1c2fc7fa78c4b761194780293c17ef2ddb8427ef929acb117ce26054d899f854`
  anchored in tx
  [`fe6531221bb13a11dc1f6b47e1cadc7d55dec400b74492c49253d33a5b18ce0a`](https://stellar.expert/explorer/testnet/tx/fe6531221bb13a11dc1f6b47e1cadc7d55dec400b74492c49253d33a5b18ce0a)
  (ledger 6296757). One real on-chain `verify_and_consume` tx
  [`519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7`](https://stellar.expert/explorer/testnet/tx/519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7)
  (ledger 6296758) returned true and spent the live nullifier.
  Live simulateTransaction, all four proofs: `verify_proof` valid
  `Ok(true)`, threshold +1 stroop `Ok(false)`, `verify_and_consume`
  replay rejected `Error(Contract, #4)` NullifierAlreadySpent,
  flipped root rejected `Error(Contract, #3)` RootMismatch;
  `anchored_root` and `is_nullifier_spent=true` read back live.
  Earlier fixture consume tx `28e7c95a...` (ledger 6295475) is
  superseded by the live root. `verify_proof` stays stateless.
  Honest limits: balances are public seed records (the private salt
  stops leaf brute-forcing; the proof reveals only balance >=
  threshold, not which customer or exact balance); consumption is
  unauthenticated, so production must bind caller/context or anyone
  holding a valid proof can burn its nullifier; single-party dev
  Groth16 setup, mainnet needs a multi-party ceremony + audit;
  nullifier entry TTL extended to liveUntil 9407162 (replay possible
  again after expiry if not re-extended). DEV SINGLE-PARTY SETUP,
  NOT FOR REAL FUNDS; record `deployments/zk-solvency.json`, design
  `docs/ZK-SPRINT2-KILLGATE.md`. Superseded stateless-only verifier
  `CAEFIK7ALRPZUQLKNWHKL45X4YB3DNMYCQLWLPV3AIZUFEXDTNPSHUJU` is no longer wired in the sandbox.
- TTL: solvency-verifier instance/code/live-nullifier entries extended
  to liveUntil ledger 9407162 in tx
  [`8b0209655cf005dadd67b18900fe7c18049db7c45d73853082b7cf8195f87c88`](https://stellar.expert/explorer/testnet/tx/8b0209655cf005dadd67b18900fe7c18049db7c45d73853082b7cf8195f87c88)
  (ledger 6296763); ml-dsa-echo-verifier instance/code liveUntil
  9405606 (tx 81a6a6cd..., ledger 6295207).

## Pre-merge gate smoke + TTL audit (2026-12-17, testnet)

Live run of the actual sandbox TS (`apps/web/src/sandbox/`), not a
browser click-through; Steps 5/7 are simulateTransaction by design,
Steps 2/6 are real submitted testnet txs:

- Step 2 burner deposit, customer 42, 1 XLM: tx
  [`3a2fb32ee4b04c99c425ad2e8f728c0694fe936ea4701b95fb48adf80577a091`](https://stellar.expert/explorer/testnet/tx/3a2fb32ee4b04c99c425ad2e8f728c0694fe936ea4701b95fb48adf80577a091)
  ledger 6295364, raw SAC event value
  `{amount: 10000000, to_muxed_id: 42}` observed.
- Step 4 ML-DSA-65 echo simulate at ledger 6295364: valid OK
  (cpuInstructions 3108431), tamper REJECTED
  `HostError: Error(Crypto, InvalidInput)`.
- Step 5 x402 live: 402 challenge (0.1 XLM, invoice 357125281) ->
  settlement tx
  [`6d977f0ac6bfbba6a1dd86ab6e8e3ad61899326231e10f9c40e8543732c12a81`](https://stellar.expert/explorer/testnet/tx/6d977f0ac6bfbba6a1dd86ab6e8e3ad61899326231e10f9c40e8543732c12a81)
  ledger 6295366, `to_muxed_id=357125281` observed -> HTTP 200 receipt
  (verified settlement only).
- Step 7 ZK simulate at ledger 6295366: `Ok(true)`, +1 stroop
  threshold tamper `Ok(false)`, cpuInstructions 30780810.
- TTL audit at ledger 6295360: instance+code liveUntil 9386843
  (proof vault/adapter/guardian; sandbox instances 9386880) and
  9405606 (echo + solvency verifiers), ~179 days remaining at
  5s/ledger, well past mid-January 2027. No extension needed.

## Test totals

185 total (2026-12-25): contracts 68, cap84-kit 42, ledger-api 36, apps/web 24 (+ browser-direct build), x402-gateway 11, scripts 4.

E2E read-only, 2026-12-25: 36/36 on 2026-12-25: recorded checkpoint verified on Horizon + live RPC scan of 120,948 ledgers, exit 0. The seed events left the RPC window around 2026-12-23. Before that, on 2026-12-16, it passed 30/30 replaying them live and 35/35 with the expired path forced.
