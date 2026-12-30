# DoraHacks submission: Stellar Hacks: Full Orbit

Paste-ready text. Deadline extended to 2027-01-01 17:00 UTC (18:00 WAT).

## Fields

- **Name:** MuxVault
- **Tagline:** Customer forgot the memo. MuxVault still knows whose money arrived.
- **Logo:** `docs/brand/logo.png` (512 × 512)
- **Cover image:** `apps/web/public/og.png` (1200 × 630)
- **Live demo:** https://muxvault.pages.dev
- **Repository:** https://github.com/alexowoade/muxvault
- **Proof page:** https://github.com/alexowoade/muxvault/blob/main/PROOF.md
- **Demo video (2:40):** https://youtu.be/x4dQdxTIp4g
- **Network:** Stellar testnet (Protocol 30)
- **Licence:** MIT

## Description

**Verify in 60 seconds.** Live vault and reconciliation delta 0:
https://muxvault.pages.dev · Judge Sandbox:
https://muxvault.pages.dev/#sandbox · Watch the flow (2:40): https://youtu.be/x4dQdxTIp4g · CI already ran Node and Rust:
https://github.com/alexowoade/muxvault/actions/workflows/ci.yml
(CI covers the offline suites; live testnet E2E is in the full local
check.) Node only, no Rust: `./scripts/verify-all.sh --quick`.
BlendUSDC instance: vault CBC34A4XVNLKG3WR4VY7CCT4L7T5ABDU4OXDGDAIC7ZAWMPPSN32GWQZ, deposits 120 + 80 BlendUSDC, payout 10, policy rejections, sweep 50, recall 20, delta 0, accrued 187 stroops. BlendUSDC is Blend test token, never plain USDC. Circle mainnet USDC not yet proven.

One buyer, six jobs: a fintech or anchor receiving many customer deposits gets deposits without memos, policy-guarded payouts, measured Blend yield, guardian freeze, private balance proof and delta-0 reconciliation in one vault.

Distribution: anchor integration example, read-only MCP server (no signing/keys), and npm package cap84-kit 0.1.0, published on npm. Install: npm install cap84-kit published on npm: https://www.npmjs.com/package/cap84-kit.

Full proof: `./scripts/verify-all.sh` (199 tests plus live E2E).

**The problem.** Customer sends money to a pooled account but forgets the memo. The fintech receives funds, cannot tell whose money arrived, support searches manually, customer waits, and funds can be stuck or lost. Separate account per customer avoids the memo, but locks 1.5 XLM each: 15,000 XLM at 10,000 customers. MuxVault gives each customer their own W address, customer id inside the address, 0 XLM locked. SEP-29 exists because this memo failure is known on Stellar.
Proposed pricing, not claimed revenue: self-host free under MIT; hosted
operator service $49/month up to 10,000 active customer addresses,
$0.001 per proof or reconciliation API call over x402, optional 10%
share of measured yield only. No customers or revenue claimed today.

**The problem.** An exchange, anchor or fintech that takes deposits for many
customers has two poor options on Stellar. An account or contract per
customer costs reserve or rent for each one and scatters the money. One
shared account with a memo is cheap, but a forgotten memo means nobody
knows whose money arrived.

**What MuxVault does.** There is one vault contract. Each customer gets their
own CAP-84 `W...` deposit address, derived locally from the vault address
and a customer number, so creating it costs nothing on-chain. The money
pools in the vault, and the transfer event itself carries the customer
number (`to_muxed_id`), so every deposit is attributed without a memo.

**How the pool is protected.** Payouts must pass on-chain limits: a
per-payment cap, an approved-recipient list, a daily limit and a reserve
floor. Idle funds can be supplied to Blend TestnetV2. A post-quantum
guardian key (CAP-87 ML-DSA-65) can freeze the vault, but can never move
funds or unfreeze it.

**How you can check it.** Recorded deposits and payouts must match the live
vault balance to the stroop. Customers can verify their balance with a
Merkle proof, or privately prove a balance of at least X with a BN254
Groth16 proof verified on Soroban.

**For developers.** `cap84-kit` is a TypeScript SDK and CLI for deriving
`W...` addresses, building deposits and reconciling them. An x402 gateway
turns a `W...` address into a pay-per-call endpoint.

## Try it in two minutes

1. Open https://muxvault.pages.dev and choose **Try the Judge Sandbox**.
2. Step 1: enter customer `42` and get a `W...` address.
3. Step 2: press **fund burner + deposit**. This sends a real testnet payment
   and shows the event with `to_muxed_id: 42`.
4. Step 3: run the red-team. The deployed contract rejects four bad requests.
5. Step 7: verify the ZK proof, then tamper with it and replay it.

## Transactions to open first

| What it shows | Transaction |
|---|---|
| CAP-84 deposit of 120 XLM credited to customer 1 | https://stellar.expert/explorer/testnet/tx/815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543 |
| 50 XLM supplied to Blend TestnetV2 | https://stellar.expert/explorer/testnet/tx/0d7f4978a9c913bf4e305fbbb102c32f0904ff09fc80f8d4a37386c6e085ab1a |
| Post-quantum guardian freezes the vault | https://stellar.expert/explorer/testnet/tx/11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b |
| ZK proof verified and its nullifier spent | https://stellar.expert/explorer/testnet/tx/519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7 |

Contracts: Proof Vault `CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD`,
Judge Sandbox `CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`.

## Honest limits

- Testnet only and unaudited. No users, revenue or APY is claimed. One
  million customers is design capacity; the proof vault has two.
- The ZK proof shows one balance is above a threshold in a Merkle root the
  operator posted. It does not prove the vault is solvent. One root holds up
  to 1,024 customers, and the trusted setup is single-party.
- In the browser sandbox the x402 payment is real, but the 402/200 messages
  are built in the page. `services/x402-gateway` is the HTTP server.
- Seed events are older than public RPC retention, so the verification script
  replays a recorded checkpoint and checks it against Horizon.

## AI use

AI coding assistants were used to write code, tests and documentation.
_Confirm this wording matches how you worked before submitting._

## Before you press submit

- [ ] Changes pushed to `main` and CI green
- [ ] Site redeployed; step 7 title reads "private balance threshold"
- [ ] Video recorded from `docs/v9-voiceover-script.md` and linked above
- [ ] Official DoraHacks rules read (judging, video, AI use, eligibility)
- [ ] `./scripts/verify-all.sh` run once more
