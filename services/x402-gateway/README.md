# @muxvault/x402-gateway

HTTP 402 metered-unlock gateway for MuxVault. **Stellar testnet only**
(no network switcher, no mainnet passphrase in this service), $0, no
keys held, nothing submitted on-chain by the gateway itself.

## Flow

1. `GET /resource/:id` returns **402** with an x402-style payment
   requirement (JSON body + base64 `PAYMENT-REQUIRED` header). `payTo`
   is a fresh **CAP-84 `W...` address** derived with cap84-kit
   (`deriveCustomerAddress`, wrapping the SDK 17.4.0 top-level
   `encodeMuxedContractAddress`) from the vault contract id and a
   gateway-allocated u64 customer id (base `9000000`, kept away from
   human customer ids).
2. The payer deposits the vault token to that W address via a SAC
   transfer. The sub-ledger indexer attributes the credit to the
   customer id from the SAC event's `to_muxed_id`.
3. `POST /resource/:id/unlock {"challengeId": "..."}` checks
   `credited - alreadySpent >= price`. Each successful unlock consumes
   exactly one price unit (metered), so one deposit buys several
   unlocks until the credit is exhausted; shortfalls return 402 with
   credited/spent/required/shortfall. `Idempotency-Key` replays a
   receipt instead of double-charging.

Default vault/token are the Judge Sandbox testnet deployment
(`deployments/sandbox.json`; proof vault in `deployments/testnet-v2.json`):
vault `CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q`, token native
XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`,
price `100000` stroops (0.01 XLM) per unlock. The 402 body also names
the Blend TestnetV2 pool
`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` and BlendUSDC
`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU` for context;
BlendUSDC is Blend's testnet test token, never plain USDC, and is not
the pay asset: the deployed Blend-adapter vaults hold native XLM SAC
(set `VAULT_CONTRACT_ID` / `TOKEN_CONTRACT_ID` / `TOKEN_LABEL` to repoint).

## Indexer honesty (mocked vs live)

Every response carries `indexerSource`:

- **`mocked`** (default): in-memory credits seeded by tests/demo.
  **No on-chain deposit is checked.** A mocked unlock is not a live
  payment and is labelled as such in the body, receipt and `/health`.
- **`live-rpc-events`** (`X402_INDEXER_MODE=rpc-events`,
  `X402_START_LEDGER=<ledger inside RPC retention>`): scans SAC transfer
  events directly from testnet RPC and sums deposits whose `to_muxed_id`
  matches. Live, bounded scan; used by the recorded live demo below.
- **`live-ledger-api`** (`X402_INDEXER_MODE=ledger-api`,
  `LEDGER_API_URL=http://127.0.0.1:8787`): reads
  `GET /customers/:id` from `services/ledger-api`, whose balance comes
  from its RPC event indexer over the testnet vault. The challenge
  customer id must exist as a provisioned ledger-api customer
  (`POST /customers` with `customerId`) before deposits attribute;
  unknown ids return 402 `unknown-customer`, never a silent pass.

Challenges and spend tracking are in-memory only (demo scope): a
restart forgets challenges/spend, it does not lose on-chain deposits.

## Run

```bash
npm install
npm run demo     # MOCKED indexer transcript, ephemeral port, $0, labelled mocked
npm run demo:live # LIVE testnet: Friendbot deposit to sandbox W address, real unlocks
npm start        # 127.0.0.1:8790, mocked indexer unless env says live
npm test
npm run typecheck
npm run build
```

Env: `HOST`, `PORT`, `VAULT_CONTRACT_ID`, `TOKEN_CONTRACT_ID`,
`TOKEN_LABEL`, `X402_PRICE_STROOPS`, `X402_CUSTOMER_ID_BASE`,
`X402_CHALLENGE_TTL_MS`, `X402_INDEXER_MODE` (`mock` | `ledger-api`),
`LEDGER_API_URL`.

## Recorded live run (2026-12-16)

`npm run demo:live` against the Judge Sandbox vault: customer 366474167,
price 100,000 stroops, pre-deposit unlock 402 (live scan credited 0),
Friendbot burner SAC deposit 200,000 stroops to the challenge W address,
tx [`a6d6bde8`](https://stellar.expert/explorer/testnet/tx/a6d6bde8e53bb0e0aa54551a090fe07daad41ced070aa7f166e0c316aad0f0da)
ledger 6277306 SUCCESS, unlock #1 200 (`indexerSource: live-rpc-events`),
idempotent replay 200, unlock #2 200, unlock #3 402 shortfall. Full
record incl. transcript: `deployments/x402-live-demo.json` (burner public
key only; secret never printed or stored). Demo-scope: resource content,
in-memory challenge/spend tracking, bounded event scan.
