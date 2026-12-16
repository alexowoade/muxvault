/**
 * Extend Soroban TTLs for all MuxVault testnet contracts to the network
 * maximum entry TTL (configSettingStateArchival.max_entry_ttl).
 * Covers instance + WASM code entries for omnibus-vault,
 * yield-vault-adapter and pq-guardian-verifier in one transaction.
 * TESTNET ONLY. Pays rent/fees from the existing deployer account in
 * deployments/testnet-keys.json (gitignored, never logged). Changes no
 * vault balances or state; verifies snapshot() after submission and
 * records the extension in deployments/testnet.json.
 */
import {
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  EXPLORER,
  PASSPHRASE,
  loadOrCreateKeys,
  loadState,
  readContract,
  saveState,
  server,
  submitAndPoll,
  withRetry,
} from "./lib.js";

interface EntryRef {
  contract: string;
  contractId: string;
  kind: "instance" | "code";
  key: xdr.LedgerKey;
}

function entryRefs(state: ReturnType<typeof loadState>): EntryRef[] {
  const out: EntryRef[] = [];
  for (const [name, c] of Object.entries(state.contracts ?? {})) {
    out.push({
      contract: name,
      contractId: c.contractId,
      kind: "instance",
      key: xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(c.contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        }),
      ),
    });
    out.push({
      contract: name,
      contractId: c.contractId,
      kind: "code",
      key: xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: Buffer.from(c.wasmHash, "hex") }),
      ),
    });
  }
  return out;
}

async function queryEntries(refs: EntryRef[]) {
  const res = await withRetry("getLedgerEntries", () =>
    server.getLedgerEntries(...refs.map((r) => r.key)),
  );
  if (res.entries.length !== refs.length) {
    throw new Error(`expected ${refs.length} entries, got ${res.entries.length}`);
  }
  return {
    latestLedger: res.latestLedger,
    entries: refs.map((r, i) => ({
      contract: r.contract,
      contractId: r.contractId,
      kind: r.kind,
      liveUntilLedgerSeq: res.entries[i].liveUntilLedgerSeq ?? null,
      remainingLedgers:
        res.entries[i].liveUntilLedgerSeq != null
          ? res.entries[i].liveUntilLedgerSeq - res.latestLedger
          : null,
    })),
  };
}

async function maxEntryTtl(): Promise<number> {
  const key = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingStateArchival,
    }),
  );
  const res = await withRetry("getLedgerEntries config", () => server.getLedgerEntries(key));
  const val = res.entries[0]?.val as unknown as {
    configSetting?: { stateArchivalSettings?: { maxEntryTtl?: number } };
  };
  const max = val?.configSetting?.stateArchivalSettings?.maxEntryTtl;
  if (!max) throw new Error("could not read max_entry_ttl from state archival config");
  return max;
}

async function main() {
  const state = loadState();
  const { keys } = loadOrCreateKeys();
  const source = Keypair.fromSecret(keys.deployer);
  const refs = entryRefs(state);
  if (refs.length !== 6) throw new Error(`expected 6 entries, got ${refs.length}`);

  const before = await queryEntries(refs);
  const maxTtl = await maxEntryTtl();
  const argIdx = process.argv.indexOf("--extend-to");
  // extendTo exactly at max_entry_ttl is rejected malformed; max-1 works.
  const extendTo = argIdx >= 0 ? Number(process.argv[argIdx + 1]) : maxTtl - 1;
  console.log(`latest ledger ${before.latestLedger}, max_entry_ttl ${maxTtl}, extendTo ${extendTo}`);
  for (const e of before.entries) {
    console.log(`  before ${e.contract} ${e.kind}: liveUntil ${e.liveUntilLedgerSeq} remaining ${e.remainingLedgers}`);
  }

  const account = await withRetry("getAccount", () => server.getAccount(source.publicKey()));
  const sorobanData = new SorobanDataBuilder().setReadOnly(refs.map((r) => r.key)).build();
  const tx = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: PASSPHRASE,
    sorobanData,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setTimeout(300)
    .build();

  const sim = await withRetry("simulate extend", () => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation error: ${sim.error}`);
  if (!sim.transactionData) throw new Error("simulation returned no transactionData");
  // Simulation leaves diskReadBytes=0 for extend-footprint ops, which the
  // network rejects as malformed; it must cover the serialized size of
  // every read-only footprint entry. Set it explicitly (entry XDR sizes
  // plus margin) and pad the refundable resource fee for the read cost.
  const entryBytes = await withRetry("getLedgerEntries sizes", () =>
    server.getLedgerEntries(...refs.map((r) => r.key)),
  );
  const diskReadBytes =
    entryBytes.entries.reduce((sum, e) => sum + e.val.toXdr().length, 0) + 4096;
  const resourceFee = BigInt(sim.minResourceFee) + 10_000_000n;
  const sorobanDataFixed = new SorobanDataBuilder(sim.transactionData.build())
    .setResources(0, diskReadBytes, 0)
    .setResourceFee(resourceFee.toString())
    .build();
  const account2 = await withRetry("getAccount", () => server.getAccount(source.publicKey()));
  const assembled = new TransactionBuilder(account2, {
    fee: "1000000", // inclusion fee; builder adds soroban resourceFee
    networkPassphrase: PASSPHRASE,
    sorobanData: sorobanDataFixed,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setTimeout(300)
    .build();
  const feeStroops = assembled.fee;
  console.log(
    `simulated minResourceFee ${sim.minResourceFee}, diskReadBytes ${diskReadBytes}, fee ${feeStroops} stroops`,
  );
  assembled.sign(source);
  const result = await submitAndPoll(assembled);
  console.log(`submitted ${result.hash} ledger ${result.ledger} ${EXPLORER}/tx/${result.hash}`);

  const after = await queryEntries(refs);
  for (const e of after.entries) {
    console.log(`  after ${e.contract} ${e.kind}: liveUntil ${e.liveUntilLedgerSeq} remaining ${e.remainingLedgers}`);
  }

  const vaultId = state.contracts?.omnibusVault?.contractId;
  if (!vaultId) throw new Error("omnibusVault contractId missing");
  const snapshot = (await readContract(source, vaultId, "snapshot")) as Record<string, unknown>;
  const snap = {
    liquid: String(snapshot.liquid),
    yield_balance: String(snapshot.yield_balance),
    total: String(snapshot.total),
    frozen: Boolean(snapshot.frozen),
  };
  console.log(`snapshot after: ${JSON.stringify(snap)}`);
  if (snap.liquid !== "1600000000" || snap.yield_balance !== "350000000" || snap.total !== "1950000000" || snap.frozen) {
    throw new Error(`snapshot changed unexpectedly: ${JSON.stringify(snap)}`);
  }

  state.ttlExtension = {
    extendedAt: new Date().toISOString(),
    extendToLedgers: extendTo,
    maxEntryTtlSource: "configSettingStateArchival.max_entry_ttl via RPC getLedgerEntries",
    txHash: result.hash,
    txLedger: result.ledger,
    explorerUrl: `${EXPLORER}/tx/${result.hash}`,
    feeStroops,
    simulatedMinResourceFeeStroops: sim.minResourceFee,
    sourceAccount: source.publicKey(),
    before,
    after,
    snapshotAfter: snap,
    note: "Instance + WASM code TTLs extended to network max; no vault balance/state change (snapshot verified 160/35/195 XLM, frozen false).",
  };
  saveState(state);
  console.log("recorded ttlExtension in deployments/testnet.json");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
