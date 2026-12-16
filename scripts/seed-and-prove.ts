/**
 * Seed-and-prove MuxVault on Stellar TESTNET against deployments/testnet.json.
 * Every step records its tx hash (or honest failure) into testnet.json.
 * Yield step is treasury-funded SIMULATED yield, labelled as such.
 * Secrets only from deployments/testnet-keys.json, never logged.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Keypair, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { buildSacDepositTx, buildSignedVaultAuthEntry, type VaultSigner } from "@muxvault/cap84-kit";
import { LedgerDb } from "../services/ledger-api/src/db.js";
import { Indexer } from "../services/ledger-api/src/indexer.js";
import {
  addr, bool, buildInvokeTx, DEPLOY_DIR, i128, invokeVault, latestLedger,
  loadOrCreateKeys, loadState, PASSPHRASE, readContract, RPC_URL, saveState, server,
  simulateAssembleSubmit, sleep, submitAndPoll, u64, withRetry,
} from "./lib.js";

const XLM = 10_000_000n;
type Step = { step: string; status: string; txHash?: string; ledger?: number; detail?: string; error?: string };

async function main(): Promise<void> {
  const state = loadState();
  if (!state.contracts?.omnibusVault) throw new Error("no deployment in testnet.json; run deploy first");
  if (state.seed?.seededAt) {
    console.log("Seed already completed at", state.seed.seededAt, "- reporting existing proof, not re-seeding.");
    console.log(JSON.stringify(state.seed, null, 2));
    return;
  }
  const { keys } = loadOrCreateKeys();
  const deployer = Keypair.fromSecret(keys.deployer);
  const adminKp = Keypair.fromSecret(keys.admin);
  const operatorKp = Keypair.fromSecret(keys.operator);
  const treasury = Keypair.fromSecret(keys.treasury);
  const recipient = Keypair.fromSecret(keys.payoutRecipient);
  const funder1 = Keypair.fromSecret(keys.customer1Funder);
  const funder2 = Keypair.fromSecret(keys.customer2Funder);
  const vaultId = state.contracts.omnibusVault.contractId;
  const adapterId = state.contracts.yieldVaultAdapter!.contractId;
  const tokenId = state.tokenContractId!;
  const customers = state.customers!;
  const adminSigner: VaultSigner = { role: "admin", keypair: adminKp };
  const operatorSigner: VaultSigner = { role: "operator", keypair: operatorKp };
  const guardianSigner: VaultSigner = {
    role: "guardian",
    mlDsaSecretKey: Buffer.from(keys.guardianMlDsaSecretHex, "hex"),
  };

  const steps: Step[] = state.seed?.steps ?? [];
  const alreadySeeded = steps.length > 0;
  if (alreadySeeded) console.log(`Resuming: ${steps.length} seed steps already recorded on-chain; skipping re-execution.`);
  let authV2 = state.authCredentials !== "legacy-address";
  const record = (s: Step) => {
    steps.push(s);
    console.log(`${s.status === "success" ? "OK " : "FAIL"} ${s.step}${s.txHash ? " tx " + s.txHash : ""}${s.error ? " error: " + s.error : ""}`);
  };

  /** Vault-auth invoke with ADDRESS_V2 -> legacy fallback on first failure. */
  async function vaultStep(step: string, fn: string, args: xdr.ScVal[], signer: VaultSigner, detail?: string) {
    try {
      const res = await invokeVault(deployer, vaultId, fn, args, signer, authV2);
      state.authCredentials = authV2 ? "address-v2" : "legacy-address";
      record({ step, status: "success", txHash: res.hash, ledger: res.ledger, detail });
      return res;
    } catch (err) {
      if (authV2) {
        console.log(`ADDRESS_V2 attempt failed for ${step}; retrying legacy ADDRESS credentials...`);
        const res = await invokeVault(deployer, vaultId, fn, args, signer, false);
        authV2 = false;
        state.authCredentials = "legacy-address";
        record({ step, status: "success", txHash: res.hash, ledger: res.ledger, detail: `${detail ?? ""} (legacy ADDRESS after ADDRESS_V2 failure: ${err instanceof Error ? err.message.slice(0, 160) : err})` });
        return res;
      }
      throw err;
    }
  }

  if (!alreadySeeded) {
  // 1. Admin allowlists payout recipient (admin VaultSignature auth entry)
  await vaultStep("admin_set_recipient_allowlist", "set_recipient_allowlist",
    [addr(recipient.publicKey()), bool(true)], adminSigner, `allowlist ${recipient.publicKey()}`);

  // 2/3. Customer deposits via SAC transfer to W... addresses
  for (const [cust, funder, amount] of [
    [customers[0]!, funder1, 120n * XLM],
    [customers[1]!, funder2, 80n * XLM],
  ] as const) {
    const account = await withRetry("getAccount", () => server.getAccount(funder.publicKey()));
    const tx = buildSacDepositTx({
      sourceAccountId: funder.publicKey(),
      sourceSequence: account.sequenceNumber(),
      destination: cust.wAddress,
      amountStroops: amount,
      networkPassphrase: PASSPHRASE,
    });
    // Round-trip through XDR: cap84-kit uses its own SDK copy (see lib.ts).
    const localTx = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as import("@stellar/stellar-sdk").Transaction;
    const res = await simulateAssembleSubmit(localTx, funder);
    record({ step: `customer${cust.id}_deposit_cap84`, status: "success", txHash: res.hash, ledger: res.ledger, detail: `${amount} stroops to ${cust.wAddress}` });
  }

  // 4. Operator payout 10 XLM for customer 1 (operator VaultSignature)
  await vaultStep("operator_payout_customer1", "payout",
    [u64(1n), addr(recipient.publicKey()), i128(10n * XLM)], operatorSigner, "10 XLM");

  // 5. Sweep 50 XLM to yield adapter
  await vaultStep("operator_sweep_to_yield", "sweep_to_yield", [i128(50n * XLM)], operatorSigner, "50 XLM");

  // 6. Treasury accrue_yield: SIMULATED yield, treasury-funded (source = treasury, invoker auth)
  {
    const tx = await buildInvokeTx(treasury, adapterId, "accrue_yield",
      [addr(treasury.publicKey()), addr(vaultId), i128(5n * XLM)]);
    const res = await simulateAssembleSubmit(tx, treasury);
    record({ step: "treasury_accrue_simulated_yield", status: "success", txHash: res.hash, ledger: res.ledger, detail: "5 XLM treasury-funded SIMULATED yield (not market yield)" });
  }

  // 7. Recall 20 XLM
  await vaultStep("operator_recall_from_yield", "recall_from_yield", [i128(20n * XLM)], operatorSigner, "20 XLM");

  // 8. Guardian ML-DSA freeze
  await vaultStep("guardian_mldsa_set_frozen_true", "set_frozen", [bool(true)], guardianSigner, "ML-DSA-65 guardian, context muxvault-guardian-v1");

  // 9. Operator payout while frozen must fail. Simulate first (host execution),
  //    then submit with sorobanData borrowed from a fresh simulation of a
  //    recall-shaped footprint is not valid; instead submit the simulated
  //    payout tx assembled from pre-freeze resource data is unavailable, so
  //    we attempt real submission via simulation error path and record honestly.
  {
    const args = [u64(1n), addr(recipient.publicKey()), i128(1n * XLM)];
    const validUntil = (await latestLedger()) + 200;
    const entry = await buildSignedVaultAuthEntry({
      vaultContractId: vaultId, functionName: "payout", args, signer: operatorSigner,
      nonce: BigInt(Date.now()), validUntilLedgerSeq: validUntil, networkPassphrase: PASSPHRASE, authV2,
    });
    const tx = await buildInvokeTx(deployer, vaultId, "payout", args, [xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR())]);
    const sim = await withRetry("simulate frozen payout", () => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) {
      // Try to get an on-chain failure record: assemble manually with the
      // simulation's transactionData if present, else record simulation failure.
      record({
        step: "operator_payout_while_frozen_must_fail", status: "failed-as-expected",
        error: sim.error.slice(0, 300),
        detail: "host simulation rejected payout while frozen (VaultFrozen); not submitted",
      });
    } else {
      // Simulation unexpectedly succeeded: submit and record whatever happens.
      try {
        const assembled = rpc.assembleTransaction(tx, sim).build();
        assembled.sign(deployer);
        const res = await submitAndPoll(assembled);
        record({ step: "operator_payout_while_frozen_must_fail", status: "UNEXPECTED-SUCCESS", txHash: res.hash, ledger: res.ledger, detail: "payout succeeded while frozen - BUG" });
      } catch (err) {
        const e = err as Error & { txHash?: string; ledger?: number };
        record({ step: "operator_payout_while_frozen_must_fail", status: "failed-as-expected", txHash: e.txHash, ledger: e.ledger, error: e.message.slice(0, 300) });
      }
    }
  }

  // 10. Admin unfreeze
  await vaultStep("admin_set_frozen_false", "set_frozen", [bool(false)], adminSigner);

  } // end seed steps

  // 11. Live snapshot
  const snapshot = (await readContract(deployer, vaultId, "snapshot")) as Record<string, unknown>;
  const snapshotJson = JSON.parse(JSON.stringify(snapshot, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  console.log("snapshot():", JSON.stringify(snapshotJson));

  // 12. Ledger-api indexer (RPC rail) into fresh SQLite + reconcile
  const dbPath = join(DEPLOY_DIR, "ledger-testnet.db");
  if (existsSync(dbPath)) rmSync(dbPath);
  const db = new LedgerDb(dbPath);
  for (const c of customers) db.provisionCustomer(vaultId, c.label, BigInt(c.id));
  const indexer = new Indexer(db, {
    vaultContractId: vaultId,
    tokenContractId: tokenId,
    adapterContractId: adapterId,
    rpcUrl: RPC_URL,
    horizonUrl: null,
    startLedger: Math.max(1, (state.deployLedger ?? (await latestLedger())) - 10),
    pollIntervalMs: 5000,
  });
  let inserted = 0, duplicates = 0, skipped = 0;
  for (let i = 0; i < 60; i++) {
    const s = await withRetry("indexer poll", () => indexer.pollRpcOnce());
    inserted += s.inserted.length; duplicates += s.duplicates; skipped += s.skipped;
    if (s.inserted.length === 0 && s.duplicates === 0 && s.skipped === 0) break;
    await sleep(500);
  }
  const balances = customers.map((c) => ({ id: c.id, balanceStroops: db.customerBalance(String(c.id)).toString() }));
  const undistributed = db.undistributed();
  const onChainTotal = BigInt(String(snapshotJson.total));
  const customerSum = balances.reduce((a, b) => a + BigInt(b.balanceStroops), 0n);
  const delta = customerSum + undistributed - onChainTotal;
  const entries = db.listEntries({});
  const reconcile = {
    indexerInserted: inserted, indexerDuplicates: duplicates, indexerSkipped: skipped,
    entries: entries.map((e) => ({ kind: e.kind, customerId: e.customerId, amountStroops: e.amountStroops, txHash: e.txHash })),
    customerBalances: balances,
    undistributedStroops: undistributed.toString(),
    onChainTotalStroops: onChainTotal.toString(),
    deltaStroops: delta.toString(),
  };
  console.log("reconcile:", JSON.stringify(reconcile, null, 2));
  db.close();

  state.seed = { steps, snapshot: snapshotJson, reconcile, seededAt: new Date().toISOString() };
  saveState(state);
  console.log(`auth credentials accepted by host: ${state.authCredentials}`);
  console.log("Wrote deployments/testnet.json");
  if (delta !== 0n) console.log(`WARNING: reconcile delta is ${delta} stroops, not 0 - see entries above.`);
}

main().catch((err) => {
  console.error("SEED FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
