import { configFromEnv } from "./config.js";
import { LedgerDb } from "./db.js";
import { Indexer } from "./indexer.js";
import { createLedgerServer } from "./server.js";

const config = configFromEnv();
const db = new LedgerDb(config.dbPath);
const { server, emitEntry } = createLedgerServer({
  db,
  vaultContractId: config.vaultContractId,
  snapshotFixture: config.snapshotFixture,
  readOnly: config.readOnly,
});

if (config.vaultContractId && config.tokenContractId && (config.rpcUrl || config.horizonUrl)) {
  const indexer = new Indexer(db, {
    vaultContractId: config.vaultContractId,
    tokenContractId: config.tokenContractId,
    adapterContractId: config.adapterContractId,
    rpcUrl: config.rpcUrl,
    horizonUrl: config.horizonUrl,
    startLedger: config.startLedger,
    pollIntervalMs: config.pollIntervalMs,
  });
  indexer.onEntry = emitEntry;
  indexer.start();
  console.log("indexer polling started (read-only)");
} else {
  console.log("indexer not started: set VAULT_CONTRACT_ID, TOKEN_CONTRACT_ID and RPC_URL and/or HORIZON_URL");
}

server.listen(config.port, config.host, () => {
  console.log(
    `ledger-api listening on ${config.host}:${config.port} ` +
      `(no auth, local demo only${config.readOnly ? ", READ_ONLY" : ""})`,
  );
});
