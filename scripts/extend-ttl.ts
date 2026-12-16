/**
 * Extend Soroban TTLs for all MuxVault testnet contracts to the network
 * maximum entry TTL (configSettingStateArchival.max_entry_ttl).
 * Covers instance + WASM code entries for omnibus-vault,
 * yield-vault-adapter and pq-guardian-verifier, PLUS the persistent
 * entries that expire independently of the instance: vault
 * Allowlist(payoutRecipient), adapter Balance(vault), and native SAC
 * Balance(vault) / Balance(adapter). DailyOutflow(day) is disposable
 * by design and intentionally skipped. Only entries below the target
 * TTL are put in the footprint. One transaction.
 *
 * v2 Blend entries (only when deployments/testnet.json records a
 * blendAdapter contract; pool id from state.blendPoolContractId or
 * state.contracts.blendPool, defaulting to the Blend TestnetV2 pool):
 * - blend-adapter BTokenBalance(vault): the adapter's persistent
 *   per-account b_token attribution (DataKey::BTokenBalance in
 *   contracts/blend-adapter/src/lib.rs; there is no "BTokens" key).
 * - Blend pool Positions(blendAdapter): the pool's persistent
 *   per-user position entry (blend-contracts-v2 pool storage
 *   DataKey::Positions(Address)).
 * Both use the standard Soroban enum-variant key encoding
 * scvVec([scvSymbol(variant), scvAddress]) with persistent durability,
 * same as the entries above, so both are feasible to extend from here.
 * They are OPTIONAL: neither entry exists until the first sweep
 * (adapter deposit writes BTokenBalance; pool submit writes
 * Positions), so a missing optional entry is reported and skipped
 * instead of failing the run or entering the footprint. The pool's
 * instance/code entries are Blend's to maintain and are not extended.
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
  KEYS_SANDBOX_PATH,
  KEYS_V2_PATH,
  loadOrCreateKeys,
  loadState,
  STATE_SANDBOX_PATH,
  STATE_V2_PATH,
  readContract,
  saveState,
  server,
  submitAndPoll,
  withRetry,
} from "./lib.js";

/** Blend TestnetV2 pool (see AGENTS.md); overridable via state. */
const DEFAULT_BLEND_POOL = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";

interface EntryRef {
  contract: string;
  contractId: string;
  kind: "instance" | "code" | "persistent" | "sac-balance";
  label: string;
  key: xdr.LedgerKey;
  /** Entry may not exist yet (created on first Blend sweep); a missing
   *  optional entry is skipped, a missing required entry still throws. */
  optional?: boolean;
}

function entryRefs(state: ReturnType<typeof loadState>): EntryRef[] {
  const out: EntryRef[] = [];
  for (const [name, c] of Object.entries(state.contracts ?? {})) {
    out.push({
      contract: name,
      contractId: c.contractId,
      kind: "instance",
      label: `${name} instance`,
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
      label: `${name} code`,
      key: xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: Buffer.from(c.wasmHash, "hex") }),
      ),
    });
  }
  const vault = state.contracts?.omnibusVault?.contractId;
  const adapter = state.contracts?.blendAdapter?.contractId ?? state.contracts?.yieldVaultAdapter?.contractId;
  const recipient = state.accounts?.payoutRecipient;
  const sac = state.tokenContractId;
  if (!vault || !adapter || !recipient || !sac) {
    throw new Error("vault/adapter/recipient/tokenContractId missing from state");
  }
  const persistentKey = (contract: string, sym: string, addr: string) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(contract).toScAddress(),
        key: xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol(sym),
          Address.fromString(addr).toScVal(),
        ]),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
  out.push(
    { contract: "omnibusVault", contractId: vault, kind: "persistent",
      label: "omnibusVault Allowlist(payoutRecipient)",
      key: persistentKey(vault, "Allowlist", recipient) },
    ...(state.contracts?.blendAdapter ? [] : [{ contract: "yieldVaultAdapter", contractId: adapter, kind: "persistent" as const,
      label: "yieldVaultAdapter Balance(vault)",
      key: persistentKey(adapter, "Balance", vault) }]),
    { contract: "nativeSac", contractId: sac, kind: "sac-balance",
      label: "native SAC Balance(vault)",
      key: persistentKey(sac, "Balance", vault) },
    { contract: "nativeSac", contractId: sac, kind: "sac-balance",
      label: "native SAC Balance(adapter)",
      key: persistentKey(sac, "Balance", adapter) },
  );
  // v2 Blend entries, only once a blend adapter is recorded in state.
  // Its instance + code entries are already covered by the contracts
  // loop above; these are the two persistent entries that expire
  // independently. Both are optional until the first sweep creates
  // them (see header). The pool id is read from state when recorded
  // there, else the known Blend TestnetV2 pool.
  const blendAdapter = state.contracts?.blendAdapter?.contractId;
  if (blendAdapter) {
    const blendPool =
      (typeof state.blendPoolContractId === "string" && state.blendPoolContractId) ||
      state.contracts?.blendPool?.contractId ||
      DEFAULT_BLEND_POOL;
    out.push(
      { contract: "blendAdapter", contractId: blendAdapter, kind: "persistent",
        label: "blendAdapter BTokenBalance(vault)",
        key: persistentKey(blendAdapter, "BTokenBalance", vault),
        optional: true },
      { contract: "blendPool", contractId: blendPool, kind: "persistent",
        label: "blendPool Positions(blendAdapter)",
        key: persistentKey(blendPool, "Positions", blendAdapter),
        optional: true },
    );
  }
  return out;
}

async function queryEntries(refs: EntryRef[]) {
  const res = await withRetry("getLedgerEntries", () =>
    server.getLedgerEntries(...refs.map((r) => r.key)),
  );
  // getLedgerEntries returns only entries that exist, so match by key
  // XDR rather than by position: optional entries (Blend
  // BTokenBalance/Positions before the first sweep) may be absent.
  const byKey = new Map(res.entries.map((e) => [e.key.toXDR("base64"), e]));
  const missingRequired = refs.filter((r) => !r.optional && !byKey.has(r.key.toXDR("base64")));
  if (missingRequired.length > 0) {
    throw new Error(
      `missing required entries: ${missingRequired.map((r) => r.label).join(", ")}`,
    );
  }
  return {
    latestLedger: res.latestLedger,
    entries: refs.map((r) => {
      const entry = byKey.get(r.key.toXDR("base64"));
      return {
        contract: r.contract,
        contractId: r.contractId,
        kind: r.kind,
        label: r.label,
        present: entry != null,
        liveUntilLedgerSeq: entry?.liveUntilLedgerSeq ?? null,
        remainingLedgers:
          entry?.liveUntilLedgerSeq != null
            ? entry.liveUntilLedgerSeq - res.latestLedger
            : null,
      };
    }),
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
  const sandbox = process.argv.includes("--sandbox");
  const v2 = sandbox || process.argv.includes("--v2");
  const statePath = sandbox ? STATE_SANDBOX_PATH : v2 ? STATE_V2_PATH : undefined;
  const state = loadState(statePath);
  const { keys } = loadOrCreateKeys(sandbox ? KEYS_SANDBOX_PATH : v2 ? KEYS_V2_PATH : undefined);
  const source = Keypair.fromSecret(keys.deployer);
  const refs = entryRefs(state);
  // 10 entries for the v1 deployment (3 contracts x instance/code + 4
  // persistent/SAC); +4 once a blendAdapter is recorded (its
  // instance/code + BTokenBalance(vault) + pool Positions(blendAdapter)).
  console.log(`tracking ${refs.length} entries`);

  const before = await queryEntries(refs);
  const maxTtl = await maxEntryTtl();
  const argIdx = process.argv.indexOf("--extend-to");
  // extendTo exactly at max_entry_ttl is rejected malformed; max-1 works.
  const extendTo = argIdx >= 0 ? Number(process.argv[argIdx + 1]) : maxTtl - 1;
  console.log(`latest ledger ${before.latestLedger}, max_entry_ttl ${maxTtl}, extendTo ${extendTo}`);
  for (const e of before.entries) {
    console.log(
      e.present
        ? `  before ${e.label}: liveUntil ${e.liveUntilLedgerSeq} remaining ${e.remainingLedgers}`
        : `  before ${e.label}: not present yet (optional, created on first Blend sweep), skipping`,
    );
  }

  const toExtend = refs.filter(
    (_, i) => before.entries[i].present && (before.entries[i].remainingLedgers ?? 0) < extendTo - 1000,
  );
  console.log(`extending ${toExtend.length} of ${refs.length} entries (rest already near max)`);
  if (toExtend.length === 0) { console.log("nothing to extend"); return; }
  const account = await withRetry("getAccount", () => server.getAccount(source.publicKey()));
  const sorobanData = new SorobanDataBuilder().setReadOnly(toExtend.map((r) => r.key)).build();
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
    server.getLedgerEntries(...toExtend.map((r) => r.key)),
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
    console.log(
      e.present
        ? `  after ${e.label}: liveUntil ${e.liveUntilLedgerSeq} remaining ${e.remainingLedgers}`
        : `  after ${e.label}: not present yet (optional), skipped`,
    );
  }

  const vaultId = state.contracts?.omnibusVault?.contractId;
  if (!vaultId) throw new Error("omnibusVault contractId missing");
  const snapshot = (await readContract(source, vaultId, "snapshot")) as Record<string, unknown>;
  const snap = {
    liquid: String(snapshot.liquid),
    yield_balance: String(snapshot.yield_balance),
    max_withdrawable: String(snapshot.max_withdrawable ?? ""),
    total: String(snapshot.total),
    frozen: Boolean(snapshot.frozen),
  };
  console.log(`snapshot after: ${JSON.stringify(snap)}`);
  // The exact 160/35/195 XLM expectation is the v1 simulated-adapter
  // seed state. With a Blend adapter recorded the balances are
  // BlendUSDC mark-to-market and move with b_rate, so only record the
  // snapshot there instead of asserting v1 numbers.
  if (!state.contracts?.blendAdapter?.contractId) {
    if (snap.liquid !== "1600000000" || snap.yield_balance !== "350000000" || snap.total !== "1950000000" || snap.frozen) {
      throw new Error(`snapshot changed unexpectedly: ${JSON.stringify(snap)}`);
    }
  }

  state.persistentTtlExtension = {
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
    extendedLabels: toExtend.map((r) => r.label),
    note: "Persistent + SAC balance TTLs extended to network max (instance/WASM already at max from ttlExtension); DailyOutflow skipped as disposable; Blend BTokenBalance(vault)/Positions(blendAdapter) included when a blendAdapter is recorded and the entries exist; no vault balance/state change (snapshot recorded after; exact 160/35/195 XLM asserted only for the v1 simulated-adapter deployment).",
  };
  saveState(state, statePath);
  console.log(`recorded persistentTtlExtension in deployments/${v2 ? "testnet-v2.json" : "testnet.json"}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
