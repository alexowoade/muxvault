/**
 * Entry point. Default indexer is MOCKED (labelled in every response);
 * set X402_INDEXER_MODE=ledger-api + LEDGER_API_URL for the live
 * sub-ledger path. Testnet only, no keys, nothing submitted on-chain.
 */
import { loadConfig } from "./config.js";
import { LedgerApiIndexer, MockIndexer, RpcEventIndexer } from "./indexer.js";
import { createGatewayServer } from "./server.js";

const config = loadConfig();
const indexer =
  config.indexerMode === "ledger-api"
    ? new LedgerApiIndexer(config.ledgerApiUrl)
    : config.indexerMode === "rpc-events"
      ? new RpcEventIndexer({
          rpcUrl: config.rpcUrl,
          tokenContractId: config.tokenContractId,
          vaultContractId: config.vaultContractId,
          startLedger: config.startLedger!,
        })
      : new MockIndexer();
const { server } = createGatewayServer(config, indexer);
server.listen(config.port, config.host, () => {
  console.log(
    `x402-gateway listening on http://${config.host}:${config.port} ` +
      `(stellar:testnet, indexer=${indexer.source}` +
      (indexer.source === "mocked" ? " MOCKED - no on-chain deposit is checked" : "") +
      `, price=${config.priceStroops} stroops, vault=${config.vaultContractId})`,
  );
});
