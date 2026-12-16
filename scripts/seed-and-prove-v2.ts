/**
 * Seed-and-prove MuxVault v2 on TESTNET: real Blend TestnetV2 supply.
 * Records tx hashes, snapshots (pre/post wait, post-recall), pool b_rate,
 * two-proof reconciliation into deployments/testnet-v2.json.
 * Interest reported as measured; zero is reported as zero.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Keypair, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { buildSacDepositTx, buildSignedVaultAuthEntry, type VaultSigner } from "@muxvault/cap84-kit";
import { LedgerDb } from "../services/ledger-api/src/db.js";
import { Indexer } from "../services/ledger-api/src/indexer.js";
import { reconcileBlendMarkToMarket, reconcileBlendTwoProof, blendTwoProofJson } from "../services/ledger-api/src/blend-reconcile.js";
import {
  addr, bool, buildInvokeTx, DEPLOY_DIR, i128, invokeVault, KEYS_V2_PATH, latestLedger,
  loadOrCreateKeys, loadState, PASSPHRASE, readContract, RPC_URL, saveState, server,
  simulateAssembleSubmit, sleep, STATE_V2_PATH, u64, withRetry,
} from "./lib.js";

const XLM = 10_000_000n;
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

async function main(): Promise<void> {
  const state = loadState(STATE_V2_PATH);
  if (!state.contracts?.omnibusVault || !state.contracts?.blendAdapter) throw new Error("no v2 deployment; run deploy-testnet-v2 first");
  if (state.seed?.seededAt) { console.log("Already seeded", state.seed.seededAt); return; }
  const { keys } = loadOrCreateKeys(KEYS_V2_PATH);
  const deployer = Keypair.fromSecret(keys.deployer);
  const recipient = Keypair.fromSecret(keys.payoutRecipient);
  const vaultId = state.contracts.omnibusVault.contractId;
  const adapterId = state.contracts.blendAdapter.contractId;
  const poolId = String(state.blendPoolContractId);
  const tokenId = state.tokenContractId!;
  const customers = state.customers!;
  const adminSigner: VaultSigner = { role: "admin", keypair: Keypair.fromSecret(keys.admin) };
  const operatorSigner: VaultSigner = { role: "operator", keypair: Keypair.fromSecret(keys.operator) };
  const guardianSigner: VaultSigner = { role: "guardian", mlDsaSecretKey: Buffer.from(keys.guardianMlDsaSecretHex, "hex") };
  const steps: any[] = state.seed?.steps ?? [];
  const record = (s: any) => { steps.push(s); state.seed = { ...(state.seed ?? {}), steps }; saveState(state, STATE_V2_PATH); console.log(`${s.status} ${s.step}${s.txHash ? " tx " + s.txHash : ""}${s.error ? " " + s.error : ""}`); };
  const done = (name: string) => steps.some((s) => s.step === name && s.status === "success");

  async function vaultStep(step: string, fn: string, args: xdr.ScVal[], signer: VaultSigner, detail?: string) {
    if (done(step)) { console.log("skip done", step); return; }
    const res = await invokeVault(deployer, vaultId, fn, args, signer, true);
    state.authCredentials = "address-v2";
    record({ step, status: "success", txHash: res.hash, ledger: res.ledger, detail });
  }
  const snapshot = async () => json(await readContract(deployer, vaultId, "snapshot"));
  const poolReserve = async () => json(await readContract(deployer, poolId, "get_reserve", [addr(tokenId)]));
  const bTokens = async () => String(await readContract(deployer, adapterId, "b_token_balance", [addr(vaultId)]));

  await vaultStep("admin_set_recipient_allowlist", "set_recipient_allowlist", [addr(recipient.publicKey()), bool(true)], adminSigner, `allowlist ${recipient.publicKey()}`);

  for (const [cust, funderSecret, amount] of [
    [customers[0]!, keys.customer1Funder, 120n * XLM],
    [customers[1]!, keys.customer2Funder, 80n * XLM],
  ] as const) {
    const step = `customer${cust.id}_deposit_cap84`;
    if (done(step)) continue;
    const funder = Keypair.fromSecret(funderSecret);
    const account = await withRetry("getAccount", () => server.getAccount(funder.publicKey()));
    const tx = buildSacDepositTx({ sourceAccountId: funder.publicKey(), sourceSequence: account.sequenceNumber(), destination: cust.wAddress, amountStroops: amount, networkPassphrase: PASSPHRASE });
    const localTx = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as import("@stellar/stellar-sdk").Transaction;
    const res = await simulateAssembleSubmit(localTx, funder);
    record({ step, status: "success", txHash: res.hash, ledger: res.ledger, detail: `${amount} stroops to ${cust.wAddress}` });
  }

  await vaultStep("operator_payout_customer1", "payout", [u64(1n), addr(recipient.publicKey()), i128(10n * XLM)], operatorSigner, "10 XLM");
  const reserveBeforeSweep = await poolReserve();
  await vaultStep("operator_sweep_to_blend", "sweep_to_yield", [i128(50n * XLM)], operatorSigner, "50 XLM supplied to Blend TestnetV2 XLM reserve (Supply=0)");
  const snapAfterSweep = await snapshot();
  const bAfterSweep = await bTokens();
  console.log("after sweep snapshot", JSON.stringify(snapAfterSweep), "bTokens", bAfterSweep, "b_rate", reserveBeforeSweep?.data?.b_rate);
  console.log("waiting ~35s for ledgers / b_rate accrual...");
  await sleep(35_000);
  const snapAfterWait = await snapshot();
  const reserveAfterWait = await poolReserve();
  console.log("after wait snapshot", JSON.stringify(snapAfterWait), "b_rate", reserveAfterWait?.data?.b_rate);

  await vaultStep("operator_recall_from_blend", "recall_from_yield", [i128(20n * XLM)], operatorSigner, "20 XLM recalled from Blend (Withdraw=1)");
  const snapAfterRecall = await snapshot();
  console.log("after recall snapshot", JSON.stringify(snapAfterRecall));

  await vaultStep("guardian_mldsa_set_frozen_true", "set_frozen", [bool(true)], guardianSigner, "ML-DSA-65 guardian");
  if (!steps.some((s) => s.step === "operator_payout_while_frozen_must_fail")) {
    const args = [u64(1n), addr(recipient.publicKey()), i128(1n * XLM)];
    const entry = await buildSignedVaultAuthEntry({ vaultContractId: vaultId, functionName: "payout", args, signer: operatorSigner, nonce: BigInt(Date.now()), validUntilLedgerSeq: (await latestLedger()) + 200, networkPassphrase: PASSPHRASE, authV2: true });
    const tx = await buildInvokeTx(deployer, vaultId, "payout", args, [xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR())]);
    const sim = await withRetry("simulate frozen payout", () => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) {
      record({ step: "operator_payout_while_frozen_must_fail", status: "failed-as-expected", error: sim.error.slice(0, 300), detail: "host simulation rejected (VaultFrozen); not submitted" });
    } else {
      record({ step: "operator_payout_while_frozen_must_fail", status: "UNEXPECTED-SUCCESS", detail: "simulation succeeded while frozen - BUG, not submitted" });
    }
  }
  await vaultStep("admin_set_frozen_false", "set_frozen", [bool(false)], adminSigner);

  const finalSnap = await snapshot();
  const finalReserve = await poolReserve();
  const finalBTokens = await bTokens();
  console.log("final snapshot", JSON.stringify(finalSnap), "bTokens", finalBTokens, "b_rate", finalReserve?.data?.b_rate);

  // Indexer + two-proof reconciliation
  const dbPath = join(DEPLOY_DIR, "ledger-testnet-v2.db");
  if (existsSync(dbPath)) rmSync(dbPath);
  const db = new LedgerDb(dbPath);
  for (const c of customers) db.provisionCustomer(vaultId, c.label, BigInt(c.id));
  const indexer = new Indexer(db, { vaultContractId: vaultId, tokenContractId: tokenId, adapterContractId: adapterId, rpcUrl: RPC_URL, horizonUrl: null, startLedger: Math.max(1, (state.deployLedger ?? (await latestLedger())) - 10), pollIntervalMs: 5000 });
  let inserted = 0, duplicates = 0, skipped = 0;
  for (let i = 0; i < 80; i++) {
    const s = await withRetry("indexer poll", () => indexer.pollRpcOnce());
    inserted += s.inserted.length; duplicates += s.duplicates; skipped += s.skipped;
    if (s.inserted.length === 0 && s.duplicates === 0 && s.skipped === 0) break;
    await sleep(400);
  }
  const balances = customers.map((c) => ({ id: c.id, balanceStroops: db.customerBalance(String(c.id)).toString() }));
  const cashflow = db.cashflowTotals();
  const customersTotal = balances.reduce((a, b) => a + BigInt(b.balanceStroops), 0n);
  const mtm = reconcileBlendMarkToMarket({
    customersTotal, unattributed: db.unattributed(), liquid: BigInt(finalSnap.liquid),
    bTokens: BigInt(finalBTokens), bRate: BigInt(finalReserve.data.b_rate),
    netSuppliedPrincipal: cashflow.swept - cashflow.recalled, cycles: cashflow.sweepCount,
  });
  const two = reconcileBlendTwoProof({ mtm, liquid: BigInt(finalSnap.liquid), maxWithdrawable: BigInt(finalSnap.max_withdrawable), cashflow, netSuppliedPrincipalInput: cashflow.swept - cashflow.recalled, cycles: cashflow.sweepCount });
  const reconcile = {
    indexerInserted: inserted, indexerDuplicates: duplicates, indexerSkipped: skipped,
    entries: db.listEntries({}).map((e) => ({ kind: e.kind, customerId: e.customerId, amountStroops: e.amountStroops, txHash: e.txHash, ledgerSeq: e.ledgerSeq })),
    customerBalances: balances, customersTotalStroops: customersTotal.toString(),
    unattributedStroops: db.unattributed().toString(),
    cashflow: json(cashflow),
    blendMtm: json(mtm), twoProof: blendTwoProofJson(two),
    classification: two.twoProof.classification,
    cashflowDeltaStroops: two.twoProof.proofA.cashflowDelta.toString(),
    accruedYieldStroops: mtm.accruedYield.toString(),
    note: "accruedYield = blendValue - net swept principal, measured live; may be 0 or negative dust, reported as measured, no APY claimed",
  };
  console.log("reconcile", JSON.stringify(reconcile, null, 2));
  db.close();

  state.seed = {
    steps, snapshot: finalSnap, reconcile, seededAt: new Date().toISOString(),
    blend: {
      poolContractId: poolId, adapterContractId: adapterId, asset: "XLM SAC (testnet)",
      reserveBeforeSweep, snapAfterSweep, bTokensAfterSweep: bAfterSweep,
      snapAfterWait, reserveAfterWait, waitSeconds: 35, snapAfterRecall,
      finalReserve, finalBTokens,
      interestObservedStroops: (BigInt(snapAfterWait.yield_balance) - BigInt(snapAfterSweep.yield_balance)).toString(),
    },
  } as any;
  saveState(state, STATE_V2_PATH);
  console.log("Wrote deployments/testnet-v2.json classification", reconcile.classification, "cashflowDelta", reconcile.cashflowDeltaStroops);
}

main().catch((err) => { console.error("SEED V2 FAILED:", err instanceof Error ? err.message : err); process.exit(1); });
