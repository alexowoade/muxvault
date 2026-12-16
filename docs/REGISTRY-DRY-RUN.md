# Stellar Registry publish-hash — PUBLISHED on testnet (2026-12-16)

All three MuxVault v2 WASM hashes from `deployments/testnet-v2.json` are
published in the Stellar Registry `unverified` subregistry on **testnet**
at version `2.0.0`, sourced/authored by the existing testnet deployer
`GCLF4PIARQU2TAJSRTQHQSEEOICYDH3QP6W7KIPNCSRLMOAVQ2QYWCR2`.
Testnet only, $0 spend, no mainnet. `unverified/` carries no trust:
anyone can publish lookalikes, so verify the WASM hash and author above
before trusting a name. (This file keeps its original filename; it is no
longer only a dry-run. The earlier Option B "not published" note is
superseded by the verified record below. Published names are
`muxvault-omnibus` / `muxvault-pq-guardian`, not the
`muxvault-omnibus-vault` / `muxvault-pq-guardian-verifier` names in the
earlier draft commands.)

## Published entries

| Registry name | WASM hash | Contract using it | Publish tx (Horizon: successful) | Ledger | Fee (stroops) | Registry page |
|---|---|---|---|---|---|---|
| `unverified/muxvault-omnibus@2.0.0` | `7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9` | `CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD` | [`a8f460642e3dbc98ed7c91882766a9f70c48f4c6538e9729da85b3cbc2a22138`](https://stellar.expert/explorer/testnet/tx/a8f460642e3dbc98ed7c91882766a9f70c48f4c6538e9729da85b3cbc2a22138) | 6277311 | 172,986 | https://testnet.rgstry.xyz/wasms/unverified/muxvault-omnibus |
| `unverified/muxvault-blend-adapter@2.0.0` | `53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105` | `CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD` | [`2f2a5e8500f18106af82d5a54ab55185b83b6cb487fc149bf34f5602e27eae3b`](https://stellar.expert/explorer/testnet/tx/2f2a5e8500f18106af82d5a54ab55185b83b6cb487fc149bf34f5602e27eae3b) | 6277313 | 176,629 | https://testnet.rgstry.xyz/wasms/unverified/muxvault-blend-adapter |
| `unverified/muxvault-pq-guardian@2.0.0` | `bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb` | `CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR` | [`5d1682c38901e7d66d74f0fa6d93e31231f84651a5bad1cfed4e44f6c3a63ccf`](https://stellar.expert/explorer/testnet/tx/5d1682c38901e7d66d74f0fa6d93e31231f84651a5bad1cfed4e44f6c3a63ccf) | 6277315 | 174,943 | https://testnet.rgstry.xyz/wasms/unverified/muxvault-pq-guardian |

Total publish fees: 524,558 stroops (0.0524558 testnet XLM), paid by the
deployer above. Publish events were emitted by the `unverified`
subregistry contract
`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`
(`Publish` event with matching `wasm_name`, `wasm_hash`, `version`
`2.0.0`, `author` deployer, for each entry). Publish times (UTC,
2026-12-16): 08:36:49, 08:36:59, 08:37:09.

## Verification (2026-12-16, after publish)

- Before publishing, `stellar registry fetch-hash <name> --version 2.0.0`
  failed for all three names with `Error(Contract, #1)` (not found).
- Dry-run first: `stellar registry publish-hash --dry-run` succeeded for
  all three (`Dry Run: Successfully published hash … as
  muxvault-…@2.0.0`); the CLI printed no simulated fee in dry-run mode,
  so fees above are the actual Horizon `fee_charged` values.
- After publishing, `stellar registry fetch-hash <name> --version 2.0.0`
  returned exactly the WASM hashes in the table for all three names, and
  `stellar registry current-version <name>` returned `2.0.0` for all
  three.
- Horizon testnet confirms all three publish txs `successful=true` with
  source account = deployer above (ledgers/fees in table).
- https://testnet.rgstry.xyz/wasms?query=unverified already indexes all
  three entries at v2.0.0 with the exact hashes, and each registry page
  in the table resolves showing version, hash, publish ledger/time, Rust
  1.100.1, Soroban SDK 30.0.0, Stellar CLI 30.0.1. The pages also note
  no SEP-58 build metadata is embedded, so no reproducible-build claim
  is made.

## How it was installed and run (this VM)

- Toolchain: phase0 `stellar 30.0.1`, cargo/rustc 1.100.1
  (`~/workspace/muxvault-phase0/bin`, `~/workspace/muxvault-phase0/.cargo/bin`).
- `cargo-binstall` 1.30.0 installed via the official release script
  `https://raw.githubusercontent.com/cargo-bins/cargo-binstall/main/install-from-binstall-release.sh`,
  downloaded and inspected before running (sha256
  `6e4d2df1a14d00bab151248fca123d1dea1d3bc72f333879684947c741e34d68`;
  it downloads the `x86_64-unknown-linux-musl` tarball from
  `github.com/cargo-bins/cargo-binstall/releases` and self-installs into
  `CARGO_HOME`). Run with `TMPDIR=~/workspace/muxvault-v2/.tmp` (the
  512M `/tmp` caused the earlier failure) and
  `TAR_OPTIONS=--no-same-owner` (tar ownership change is not permitted
  in this workspace).
- `cargo binstall -y stellar-registry-cli` installed prebuilt
  `stellar-registry-cli` v0.3.2 (x86_64-unknown-linux-gnu) as the
  `stellar registry` plugin; `stellar registry version` reports
  `stellar registry 0.3.2`.
- The Rust HTTP client in `stellar`/`stellar-registry` cannot traverse
  this VM's egress proxy (`error: client error (Connect)` even for
  `stellar contract info hash`, while curl/node reach the same RPC).
  Publishing therefore went through a throwaway local bridge
  (`127.0.0.1:18787` -> `https://soroban-testnet.stellar.org`, forwarding
  JSON-RPC via curl, logging method names only), with
  `--rpc-url http://127.0.0.1:18787` and
  `--network-passphrase "Test SDF Network ; September 2015"`. This is
  the same public testnet RPC; on a normal machine
  `--network testnet` alone is equivalent.
- Deployer secret was read from gitignored
  `deployments/testnet-v2-keys.json` by a wrapper script and passed only
  via the `STELLAR_ACCOUNT` environment variable to the CLI subprocess;
  it was never printed. `--author` was set explicitly to the deployer
  public address above.

Reproduce the read-only check on any machine with the plugin installed:

```bash
cargo binstall stellar-registry-cli
stellar registry fetch-hash --network testnet unverified/muxvault-omnibus --version 2.0.0
stellar registry fetch-hash --network testnet unverified/muxvault-blend-adapter --version 2.0.0
stellar registry fetch-hash --network testnet unverified/muxvault-pq-guardian --version 2.0.0
stellar registry current-version --network testnet unverified/muxvault-omnibus
```
