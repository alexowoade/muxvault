# Anchor integration example

Testnet only, unaudited, no keys and no signing. An anchor/fintech operator flow around MuxVault:

1. Derive each customer's CAP-84 `W...` deposit address locally (0 rent).
2. Attribute a deposit from the address/event `to_muxed_id`, never a memo.
3. Check a payout against policy (allowlist, max tx, daily limit, reserve floor) before the operator signs in their own wallet/HSM.
4. Build and verify a delta-0 reconciliation receipt.

```bash
cd examples/anchor-integration && npm ci && npm test && npm start
```

Recorded seed values are labelled recorded (2026-12-16), not live. Judge Sandbox deposits: https://muxvault.pages.dev/#sandbox
