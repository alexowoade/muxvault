# MuxVault MCP (read-only)

Local stdio MCP server. No signing, no operator keys, nothing submitted. Testnet only, unaudited.

Tools: `derive_customer_address`, `vault_snapshot` (live simulateTransaction read), `customer_balance` (recorded seed, labelled), `reconciliation` (recorded delta 0), `proof_links`.

```bash
cd services/muxvault-mcp && npm ci && npm test && npm run build
node dist/server.js   # stdio JSON-RPC; configure as MCP server command
```
