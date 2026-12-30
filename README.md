<img src="docs/brand/logo.png" alt="MuxVault logo" width="96" />

# MuxVault — Zero-Rent Omnibus Custody & Blend Yield on Stellar Protocol 30

## 1,000,000 customers. 1 contract. 0 rent per deposit address.

**Customer forgot the memo. MuxVault still knows whose money arrived.**

Built for a fintech or anchor receiving deposits from many customers.
Customer 42 gets their own deposit address, pays it, and the payment
itself carries customer number 42 into one pooled vault. No memo to
forget, no rent per customer, books reconciled to the last stroop.

[![CI](https://github.com/alexowoade/muxvault/actions/workflows/ci.yml/badge.svg)](https://github.com/alexowoade/muxvault/actions/workflows/ci.yml)

## Verify in 60 seconds

1. **Live vault, install nothing:** pooled total and reconciliation
   delta 0 at https://muxvault.pages.dev
2. **Try it:** derive customer 42's own deposit address in the Judge
   Sandbox at https://muxvault.pages.dev/#sandbox
3. **Watch the flow (2:40):** https://youtu.be/x4dQdxTIp4g
4. **CI already ran Node and Rust for you:** click the CI badge above.
   CI covers the offline suites; the live testnet E2E stays out of CI
   so public RPC throttling cannot turn CI red.

Deeper checks, only if you want them:

- Node only, no Rust: `./scripts/verify-all.sh --quick`
  (TypeScript suites and web build; skips cargo and chain reads)
- Full proof: `./scripts/verify-all.sh`
  (Node 24 plus Rust; 199 tests plus live testnet E2E, 3 to 7 minutes)

Testnet only. Unaudited. No users, revenue or APY claimed.

Second instance, same vault code, BlendUSDC test token: vault
`CBC34A4XVNLKG3WR4VY7CCT4L7T5ABDU4OXDGDAIC7ZAWMPPSN32GWQZ`,
deposits 120 + 80 BlendUSDC to customer W addresses, payout 10,
three policy rejections, sweep 50 to Blend TestnetV2 BlendUSDC
reserve, recall 20, guardian freeze proof, reconciliation cashflow
delta 0, accrued 187 stroops measured, no APY claimed. BlendUSDC is
Blend's testnet test token, never plain USDC. Circle mainnet USDC
is the production configuration path, not yet proven. Proof record:
`deployments/usdc-testnet.json`.

## One buyer, six jobs

For one buyer: a fintech or anchor receiving deposits from many
customers. MuxVault gives that buyer six jobs in one vault: customer
deposits without memos, policy-guarded payouts, measured Blend yield,
guardian freeze, private balance proof, and delta-0 reconciliation.

## Distribution

- Anchor example: `examples/anchor-integration` derives W addresses,
  attributes deposits, checks payout policy and verifies delta-0
  reconciliation. No keys, no signing, testnet only.
- Read-only MCP: `services/muxvault-mcp` exposes derive, live snapshot,
  recorded balance, reconciliation and proof links over stdio JSON-RPC.
  No signing, no operator keys, nothing submitted.
- npm package: `cap84-kit` 0.1.0 in `packages/cap84-kit`, published on npm. Install: `npm install cap84-kit`
  published on npm: https://www.npmjs.com/package/cap84-kit.

## The problem

Customer sends money to a pooled account but forgets the memo. The fintech receives funds, cannot tell whose money arrived, support searches manually, customer waits, and funds can be stuck or lost. Separate account per customer avoids the memo, but locks 1.5 XLM each: 15,000 XLM at 10,000 customers. MuxVault gives each customer their own W address, customer id inside the address, 0 XLM locked. SEP-29 exists for this memo failure. Stellar's own
Protocol 30 post puts the contract version plainly: one contract per
customer "works for ten customers. It doesn't work for a million."
CAP-84 lets one contract carry a customer ID in the address itself.
Sources: [Stellar pooled accounts guide](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos),
[Introducing Bell, Protocol 30](https://stellar.org/blog/developers/introducing-bell-protocol-30-on-stellar).

## Unit economics and proposed pricing

A classic Stellar account per customer locks a minimum balance of
1 XLM, plus 0.5 XLM for one USDC trustline: **1.5 XLM locked per
customer** before any deposit arrives. That is 15,000 XLM locked at
10,000 customers and 1,500,000 XLM locked at 1,000,000 customers.
Reserve is recoverable, not a fee, but it is capital the operator
cannot use. A MuxVault W address is derived locally and locks
**0 XLM per customer address**. Source:
[Stellar lumens and reserves](https://developers.stellar.org/docs/learn/fundamentals/lumens).

Proposed pricing, not claimed revenue: self-host free under MIT;
hosted operator service $49/month for up to 10,000 active customer
addresses, $0.001 per proof or reconciliation API call over x402,
and an optional 10% share of measured yield only. No customers or
revenue are claimed today.

Imagine a bank with a million customers. Giving
every customer their own on-chain account costs rent for every single
one, and the money sits split across a million places. Pooling
everyone into one account with a memo note is cheaper, but one
forgotten memo and nobody knows whose money arrived.

MuxVault is the third way. There is **one** vault contract. Every
customer gets their own deposit address (a CAP-84 `W...` address)
made locally from the vault plus their customer number, so a new
address costs **0 rent**. The customer pays their own address, the
money pools in the one vault, and the payment itself carries the
customer number (`to_muxed_id`), so the books always know whose
money it is and reconcile to the last stroop. A million addresses is
design capacity, not claimed users: the testnet proof seeds
2 customers, plus a Judge Sandbox anyone can deposit into.

Money in the pool is guarded three ways. Payouts must pass hard
on-chain limits (per-payment cap, approved recipients, daily limit,
reserve floor). Idle money sweeps into real Blend TestnetV2 yield
(measured in stroops, never promised as an APY). And a post-quantum
guardian key (CAP-87 ML-DSA-65) can freeze the vault in an emergency
but can never move funds or unfreeze. The same deposit address also
works as a pay-per-call till for AI agents (`x402`: HTTP 402, pay,
HTTP 200 unlock).

Anyone can check that the vault's books balance: recorded deposits and
payouts must match the live vault balance to the stroop (Proof A), and
assets must cover what customers are owed (Proof B,
`SOLVENT_WITH_YIELD`). Separately, a customer can **privately prove a
balance of at least X** with a BN254 Groth16 zero-knowledge proof
verified on Soroban, without revealing which customer or how much. A
one-time nullifier stops the same proof being replayed.

What the ZK proof does **not** do: it does not prove the vault is
solvent. It proves one record sits in a Merkle root that the operator
posted, so it is as honest as that root. One root holds up to 1,024
customers (tree depth 10), the setup is single-party and for development
only, and anyone holding a valid proof can spend its nullifier.

*Unaudited Testnet build. Production mainnet deployment requires a
third-party Soroban/ML-DSA audit, multi-party Groth16 ceremony,
automated TTL keeper, indexer backfill past RPC retention, and CAP-84
wallet compatibility verification (see Production / Mainnet Gap).
No users, revenue, or APY is claimed anywhere in this repo.*

**Status: deployed and seeded on Stellar testnet** (2026-12-16), $0,
testnet only. Hosted web UI live at https://muxvault.pages.dev
(Cloudflare Pages, browser-direct static build: landing, operator control
room, W... address decoder, seven-step Judge Sandbox; settings in
`docs/CLOUDFLARE-PAGES.md`).

**Judges, one command:** `./scripts/verify-all.sh` runs all 199 tests,
the web browser-direct build, and a read-only E2E against live testnet,
exit 0 on pass (the E2E takes about 3-7 minutes); `--quick` skips cargo
and chain reads. Prerequisites: Node.js 24 + npm, and Rust stable >= 1.91 (full mode).
Every contract ID and tx hash on one page: [PROOF.md](PROOF.md).
Public RPC keeps about 7 days of events, so the 2026-12-16 seed events
have aged out. The E2E therefore replays a recorded checkpoint, checks
every entry in it against Horizon, scans all ledgers RPC still holds for
new vault activity, and compares the result with the live vault balance.
Throttling (429 / -32001) and dropped connections retry 2s→4s→8s with
300ms E2E pacing; override a throttled endpoint with
`STELLAR_RPC_URL=https://... ./scripts/verify-all.sh`.

## V2 Blend deployment (verified live, 2026-12-16)

Real Blend TestnetV2 supply, XLM reserve, Supply(0)/Withdraw(1) only.
Testnet only, $0 spend.

| Contract | ID |
|---|---|
| Verified Proof omnibus-vault | [`CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD`](https://stellar.expert/explorer/testnet/contract/CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD) |
| blend-adapter | [`CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD`](https://stellar.expert/explorer/testnet/contract/CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD) |
| pq-guardian-verifier | [`CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR`](https://stellar.expert/explorer/testnet/contract/CB55BROXUQXLQZKNR75GADXXWUVQKMT6BUWZOG76FGZZYCWJYNG6XCZR) |
| Judge Sandbox vault (separate, identical WASM) | [`CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`](https://stellar.expert/explorer/testnet/contract/CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q) |
| Blend TestnetV2 pool | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| ML-DSA echo verifier (sandbox Step 4, stateless, caller-supplied key) | [`CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56`](https://stellar.expert/explorer/testnet/contract/CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56) |
| BN254 Groth16 solvency-verifier (sandbox Step 7, DEV SINGLE-PARTY SETUP) | [`CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY`](https://stellar.expert/explorer/testnet/contract/CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY) |

Seed: deposits 120+80 XLM to W addresses, payout 10, sweep 50 XLM to
Blend, 35s wait (yield_balance 499,999,999 -> 500,001,379 stroops,
+1,380 measured interest, no APY claimed), recall 20, guardian freeze,
frozen payout host-simulation rejected `Error(Contract, #7)`, unfreeze.
Final recorded snapshot liquid 1,600,000,000, yield 300,001,810,
max_withdrawable 300,001,810, total 1,900,001,810 stroops (live total
grows with b_rate). Two-proof: Proof A cashflow delta **0 stroops**,
Proof B **SOLVENT_WITH_YIELD**, accrued 1,810 stroops at seed record.
Records: `deployments/testnet-v2.json`, `deployments/checkpoint-v2.json`,
sandbox `deployments/sandbox.json`. Verify:
`cd scripts && npx tsx e2e-readonly-v2.ts` and
`MUXVAULT_FORCE_EXPIRED=1 npx tsx e2e-readonly-v2.ts`.
All 11 proof-vault TTL entries liveUntil ledger 9,386,843; sandbox
entries 9,386,880 (code entries 9,386,843).

## Unit economics

| Cost | MuxVault | Why |
|---|---|---|
| New customer deposit address | **0 rent, 0 reserve** | Derived locally (vault + u64 id); no account, contract, or ledger entry is created |
| On-chain footprint | 1 vault + 1 adapter + 1 verifier | TTL rent paid for those entries once, however many customers are added |
| Deposit | 1 SAC transfer fee, paid by sender (measured 6,497 stroops on the live x402 deposit below) | Attribution travels in the event (`to_muxed_id`) |
| Payout / sweep / recall | 1 contract-call fee each | Policy checks run inside the same call; no per-customer contract to invoke |
| Idle pool | +1,810 stroops accrued total at seed (+1,380 measured in 35s) | Real Blend TestnetV2 b_rate accrual on the 50 XLM seed sweep; testnet measurement, not a rate promise |
| What the operator still runs | indexer + operator key | ledger-api attributes events off-chain; reconciliation proves it against the chain |

## Against the alternatives

| | Per-customer contracts/accounts | One classic account (memos / M...) | MuxVault (CAP-84) |
|---|---|---|---|
| Address per customer | Yes, each with reserve + TTL rent | No, shared address + memo | Yes, 0 rent, derived locally |
| Attribution failure mode | Low, but funds fragment | Missing/wrong memo = unattributed funds, manual repair | Id inside the address; event carries `to_muxed_id` |
| Liquidity | Fragmented; yield sweep = N calls | Pooled | Pooled; one Blend sweep for the whole pool |
| Payout policy | Per contract | Off-chain only; key holder can drain | On-chain cap, allowlist, daily limit, reserve floor, PQ guardian freeze |
| Customer-verifiable balance | Read their contract | Trust the operator database | Merkle inclusion proof vs the reconciled root |

## Integrate in 10 lines

```ts
import { deriveCustomerAddress, buildSacDepositTx } from "cap84-kit";
const VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q"; // Judge Sandbox (testnet)
const w = deriveCustomerAddress(VAULT, 42n); // customer 42's own W... address, 0 rent
// show w at checkout; the customer pays it like any Stellar address
const tx = buildSacDepositTx({ sourceAccountId, sourceSequence, destination: w, amountStroops: 5_000_000n });
// simulate, sign, submit with @stellar/stellar-sdk on testnet
// your indexer credits customer 42 from the SAC event's to_muxed_id field
// operator payouts stay policy-gated on-chain: cap, allowlist, daily limit, reserve floor
// idle pool sweeps to Blend; the ML-DSA-65 guardian can freeze, never move funds
// reconcile any time: Proof A delta 0 stroops, Proof B SOLVENT_WITH_YIELD
```

## CLI quickstart (`cap84`)

```bash
cd packages/cap84-kit && npm ci && npm run build
node dist/cli.js encode CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q 42
node dist/cli.js decode <W... address printed above>
node dist/cli.js inspect <W...|C...|G...>
node dist/cli.js verify-proof ../../deployments/sample-proof-customer1.json
node dist/cli.js verify-receipt ../../deployments/sample-receipt.json
node dist/cli.js inspect-tx a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da   # live x402 demo deposit, testnet Horizon
```

Exit codes: 0 ok, 1 verification/input failure, 2 usage error. Sample
proof/receipt are labelled recorded seed data, not live.

## x402 metered unlocks: live testnet demo

For agent platforms, `services/x402-gateway` turns a fresh CAP-84 `W...`
address into an HTTP 402 pay-per-call unlock. Run live against the Judge
Sandbox vault (Friendbot burner, $0, testnet only):

```bash
cd services/x402-gateway && npm ci && npm run demo:live
```

Recorded live run 2026-12-16 (`deployments/x402-live-demo.json`): 402
challenge for customer 366474167 at 100,000 stroops, unlock before deposit
402 with live RPC event scan finding 0, real SAC deposit of 200,000
stroops to the W address
[tx a6d6bde8](https://stellar.expert/explorer/testnet/tx/a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da)
(ledger 6277306, SUCCESS), then unlock #1 200 (credited from the SAC
event's `to_muxed_id`, `indexerSource: live-rpc-events`), idempotent
replay 200 without double charge, unlock #2 200, unlock #3 402 shortfall.
Live parts: challenge address, deposit, event attribution. Demo-scope
parts: resource content, in-memory challenge/spend tracking, bounded RPC
event scan (ledger-api is the durable indexer). The separate
`npm run demo` uses a mocked indexer and is labelled mocked in every
response; it is not a live payment.


## V1 simulated deployment (historical fallback)

## Testnet deployment (verified live)

| Contract | ID |
|---|---|
| omnibus-vault | [`CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF`](https://stellar.expert/explorer/testnet/contract/CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF) |
| yield-vault-adapter | [`CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY`](https://stellar.expert/explorer/testnet/contract/CDN4RWD73RRXRG3L54SW743XQO3JF6TCVHDZ7ASWXYPFBJFC2JQLWGBY) |
| pq-guardian-verifier | [`CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7`](https://stellar.expert/explorer/testnet/contract/CCBWQ6GU3YCJW5E5EIGI4UZVEKLHJHKOJCZ4EX7HJ6CEOFTXUO7SJTN7) |
| native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

Customer deposit addresses: customer 1
`WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAFCA6`,
customer 2
`WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAITT6`.

Seed proof (all testnet, ADDRESS_V2 custom-account credentials accepted
by the host): admin allowlist
[`78189e6a`](https://stellar.expert/explorer/testnet/tx/78189e6a92a177d2377c1826b050aca77910fb926f6ec59510195a356d337218),
CAP-84 deposits 120 XLM
[`092ddd15`](https://stellar.expert/explorer/testnet/tx/092ddd1577c3110a92e0b02334ec9dc6fcd148d9573e9ef9ed4b91527a9b3a2f)
and 80 XLM
[`7765fa32`](https://stellar.expert/explorer/testnet/tx/7765fa32f21cd92cc1ea390e0f02506ea1972939e61cfdc00a75b3c17ab67088),
operator payout 10 XLM
[`d2987568`](https://stellar.expert/explorer/testnet/tx/d298756839f6c61184a1c58f79e88c2f625c7525d205be03e3eb69cbe2ce04e2),
sweep 50 XLM
[`c98504b9`](https://stellar.expert/explorer/testnet/tx/c98504b9fa441c090e00b249acc3f663dfdb64cb677bdadcf0f80913c8f1ece2),
treasury-funded **simulated** yield 5 XLM
[`a78fed91`](https://stellar.expert/explorer/testnet/tx/a78fed9160891071a20b747bd77fc28809b772fc0d98ebaa9cbc53ab712b1493),
recall 20 XLM
[`443e5502`](https://stellar.expert/explorer/testnet/tx/443e5502c013452fcfac4c80485c0753fe2db65030bf50ad30b83ba12a6b46fc),
guardian ML-DSA-65 freeze
[`c4f36392`](https://stellar.expert/explorer/testnet/tx/c4f36392b8ea3c3a45668316b3f4786f8aa5a0d0c2cbc821cddc21c1b8324381)
(payout while frozen rejected by host simulation, `VaultFrozen`),
admin unfreeze
[`95792a2a`](https://stellar.expert/explorer/testnet/tx/95792a2a6de9b5b45f32fa106dd391cee4c5266ef9d9f8f40dc88296808ed174).
Live `snapshot()`: liquid 160 XLM, yield balance 35 XLM, total 195 XLM.
Ledger-api indexer over live RPC events reconciles to **delta 0 stroops**
(customer 1: 110 XLM, customer 2: 80 XLM, undistributed simulated
yield: 5 XLM). Full record: `deployments/testnet.json`. Reproduce with
`cd scripts && npm install && npm run deploy && npm run seed`
(testnet only; keys generated into gitignored
`deployments/testnet-keys.json`).

## Verified metrics (current, 2026-12-25)

| Suite / check | Result |
|---|---|
| Contracts (`cargo test --workspace`, v3 tree incl. proptest, echo + solvency verifiers) | 68/68 |
| cap84-kit (isomorphic @noble/hashes, CLI, fast-check, two-proof) | 42/42 |
| ledger-api | 36/36 |
| apps/web Judge Sandbox (tests + typecheck + browser-direct build) | 24/24, build clean |
| services/x402-gateway (mocked demo labelled; live-rpc-events indexer) | 11/11 |
| scripts (deploy-guard tests) | 4/4 |
| **Total unit/integration tests** | **199** |
| Proptest timing (2026-12-16, this VM) | default 64 cases/test: warm `cargo test` 56/56 in 14.0s (pre-v3 verifier count; current contract suite is 68/68 above); `PROPTEST_CASES=512` omnibus prop tests 2/2 in 15.6s; first opt-level=2 dependency compile 14m51s |
| Read-only E2E (`cd scripts && npx tsx e2e-readonly-v2.ts`) | 36/36 on 2026-12-25: recorded checkpoint verified on Horizon + live RPC scan of 120,948 ledgers, exit 0 |
| Recorded tx hashes verified on Horizon | v2 15/15 successful (incl. TTL) |
| Reconciliation delta | Proof A cashflow 0 stroops vs the live liquid balance; Proof B SOLVENT_WITH_YIELD (1.8662040 XLM accrued on 30 XLM, read 2026-12-25 near ledger 6434593; no APY claimed) |

Stellar Registry (testnet, `unverified` subregistry, published 2026-12-16): [`unverified/muxvault-omnibus@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-omnibus), [`unverified/muxvault-blend-adapter@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-blend-adapter), [`unverified/muxvault-pq-guardian@2.0.0`](https://testnet.rgstry.xyz/wasms/unverified/muxvault-pq-guardian). WASM hashes match `deployments/testnet-v2.json`; verified by `stellar registry fetch-hash`/`current-version` (all `2.0.0`) and Horizon-successful publish txs recorded in `docs/REGISTRY-DRY-RUN.md`. `unverified/` carries no trust (anyone can publish lookalikes): verify hash and author `GCLF4PIARQU2TAJSRTQHQSEEOICYDH3QP6W7KIPNCSRLMOAVQ2QYWCR2` before use. Judges still only need standard stellar-cli v30 for the direct testnet deployment.

Reconciliation equation (split lines; the "simulated yield" term below
is the v1 historical seed state only, not v2: v2 yield is real Blend
TestnetV2 accrual, see Scope & limitations):
`customers + undistributed simulated yield (v1) + unattributed = vault liquid + yield value`
(v1 seed state: customers 110 + 80 = 190, + 5 undistributed simulated
yield + 0 unattributed = 195 XLM; right side 160 liquid + 35 yield).

Policy error codes: `VaultFrozen` #7, `RecipientNotAllowlisted` #9,
`ExceedsMaxTx` #10, `ReserveFloorBreach` #12. The last three are
simulation-only proofs (`deployments/policy-proofs.json`, nothing
submitted); `VaultFrozen` was a host-simulation rejection during seeding.

## Contracts

| Contract | Purpose |
|---|---|
| `contracts/omnibus-vault` | Pooled treasury. Hand-rolled `__check_auth` with three roles (Admin / Operator Ed25519, Guardian ML-DSA-65 freeze-only). Policy enforced in entrypoints. |
| `contracts/yield-vault-adapter` | Deterministic simulated-yield adapter, CI only (v1 deployment); labelled simulated, event topic `sim_yield`. |
| `contracts/pq-guardian-verifier` | Standalone CAP-87 ML-DSA-65 verifier (fixed context `muxvault-guardian-v1`), independently testable. |
| `contracts/blend-adapter` | v2, deployed on testnet (proof + sandbox adapters above): real Blend TestnetV2 supply/withdraw behind the deposit/withdraw/redeemable_value interface. |
| `contracts/ml-dsa-echo-verifier` | Stateless CAP-87 ML-DSA-65 echo verifier (sandbox Step 4, caller-supplied key), deployed on testnet above. |
| `contracts/solvency-verifier` + `circuits/` | BN254 Groth16 balance-inclusion verifier (sandbox Step 7, dev single-party setup), deployed on testnet above; circuit source in `circuits/solvency_inclusion.circom`. |

## Scope & limitations (honest)

- Implements a purpose-built `CustomAccountInterface` (`__check_auth`)
  natively on soroban-sdk 30 rather than OpenZeppelin `stellar-accounts`
  0.8.0 (currently pinned to soroban-sdk 28), keeping role scoping,
  recipient allowlisting, and CAP-87 ML-DSA-65 guardian verification in one
  zero-dependency crate.
- **V2 yield is real Blend TestnetV2 accrual** (measured +1,380 stroops
  in 35s on the seed sweep, no APY claimed). The older simulated adapter
  remains CI/v1 only: `accrue_yield` is treasury-funded simulated yield,
  never market return, on-chain event topic `sim_yield`.
- **Adapter deposits are pull-based with zero surplus-credit.**
  `sweep_to_yield` grants one exact-argument one-shot
  `authorize_as_current_contract` entry for the adapter's nested SAC
  `transfer(vault, adapter, amount)` pull, keeping `__check_auth` 100%
  self-only; loose tokens sent to an adapter are unclaimable, and a
  malicious adapter/pool over-pull is rejected (enforcing-auth tests).
  `contracts/blend-adapter` implements the same interface against the
  Blend v2 pool interface (Supply=0, Withdraw=1,
  redeemable = floor(b_tokens * b_rate / 1e12)), mock-pool tested in CI
  and deployed live on testnet for the proof and sandbox vaults.
- Guardian can only freeze (`set_frozen(true)`). It cannot unfreeze, move
  funds, or rotate keys. Admin unfreezes.
- Recall from yield stays available while frozen (de-risking; funds remain
  in the vault). Payout and sweep are blocked while frozen. Both Operator
  and Admin may authorize recall, so Admin can pull funds back if the
  operator key leaked or expired, without unfreezing first.
- `yield_adapter` is set once in the omnibus-vault constructor and is
  immutable (no setter), closing the admin-compromise adapter-swap drain.
- Single operator key with an expiry ledger; no multi-operator map in
  this testnet build. Signature variants carry no caller-supplied public key;
  verification always uses stored role keys.
- **RPC event retention:** stock Stellar RPC `getEvents` retains 120,960
  ledgers (~7 days), so the Dec 16 seed events aged out around Dec 23.
  The E2E scripts read `getHealth().oldestLedger` and then replay a
  checkpoint captured inside the window (`deployments/checkpoint-v2.json`,
  5 entries; v1 `deployments/checkpoint.json`, 6 entries; both labelled
  recorded data), verify every entry against Horizon (deposits via
  `contract_credited` effects with `contract_muxed_id` + amount;
  payout/sweep/recall via successful `invoke_host_function` parameters),
  scan every ledger RPC still holds, and compare with the live
  `snapshot()`. Ledgers between the checkpoint and the RPC window are not
  event-scanned; a net movement there would show as a non-zero Proof A
  delta. The scan fails if it does not reach the latest ledger, and the
  indexer refuses a start ledger below the retention floor
  (`RetentionWindowError`) instead of silently ingesting partial history.
- **Dedup:** SAC credits key as `sac-credit:{op_toid}:{ordinal}` (RPC
  event.id TOID prefix; Horizon paging prefix is TOID+1, verified live,
  so the Horizon rail subtracts 1; ordinal counts vault credits within
  the operation). Two identical deposits to the same customer in one
  operation both count, and cross-rail duplicates still count once
  (regression-tested).
- **ledger-api:** no authentication, no signing keys, no
  payout/sweep/freeze endpoints; the only mutating route is
  `POST /customers`. It binds `127.0.0.1` by default (`HOST` overrides)
  and `READ_ONLY=true` disables `POST /customers` with 403.

## Production / Mainnet Gap

Before any mainnet use:

- This is an unaudited testnet build; do not custody real funds with it.
- Formal audit of the Soroban contracts and the CAP-87 ML-DSA-65
  guardian verification path.
- Multi-party Groth16 ceremony to replace the dev single-party setup
  before any mainnet use of the solvency verifier.
- Automated TTL keeper for contract instance/code and persistent
  storage entries, so state archival cannot silently break the vault.
- Indexer backfill beyond Stellar RPC event retention windows
  (archive/Horizon-based), so attribution history survives RPC expiry.
- CAP-84 wallet compatibility checks across real wallets and
  exchanges before claiming deposit-address support.

## Deployment order

`yield_adapter` is immutable in the omnibus-vault constructor, so deploy
in this exact order (test fixtures and `scripts/deploy-testnet.ts`
follow the same order):

1. `blend-adapter` (v2; v1 used `yield-vault-adapter`) — its `C...` ID
   must exist first.
2. `pq-guardian-verifier` (constructor: guardian ML-DSA-65 public key,
   admin address).
3. `omnibus-vault` (constructor takes the adapter `C...` ID from step 1,
   plus role keys, token, and policy).

## Build & test

Requires Rust (stable, >= 1.91) with `wasm32v1-none` target and
stellar-cli 30.0.1+.

```bash
cargo test --workspace
stellar contract build   # builds all workspace contracts
```

TypeScript packages (Node 24; build cap84-kit first, the others consume
its `dist/` through `file:` dependencies):

```bash
cd packages/cap84-kit && npm ci && npm run build && npm test && cd ../..
cd services/ledger-api && npm ci && npm test && cd ../..
cd apps/web && npm ci && npm test && npm run build && cd ../..
cd services/x402-gateway && npm ci && npm test && cd ../..
cd scripts && npm ci && npm run typecheck && npm test && cd ..
```

See `BUILD-REPORT.md` for detailed test counts, wasm sizes/hashes, and
deviations from the blueprint.

## License

MIT, see [LICENSE](LICENSE).
