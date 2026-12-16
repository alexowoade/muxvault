/** Minimal Judge Sandbox seed: allowlist, 10 XLM CAP-84 deposit, 5 XLM Blend sweep. */
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildSacDepositTx, type VaultSigner } from "@muxvault/cap84-kit";
import { addr, bool, i128, invokeVault, KEYS_SANDBOX_PATH, loadOrCreateKeys, loadState, PASSPHRASE, readContract, saveState, server, simulateAssembleSubmit, STATE_SANDBOX_PATH, withRetry } from "./lib.js";
const XLM = 10_000_000n;
async function main() {
  const state = loadState(STATE_SANDBOX_PATH);
  if (state.seed?.seededAt) { console.log("sandbox already seeded"); return; }
  const { keys } = loadOrCreateKeys(KEYS_SANDBOX_PATH);
  const deployer = Keypair.fromSecret(keys.deployer);
  const recipient = Keypair.fromSecret(keys.payoutRecipient);
  const vaultId = state.contracts!.omnibusVault!.contractId;
  const steps: any[] = [];
  const admin: VaultSigner = { role: "admin", keypair: Keypair.fromSecret(keys.admin) };
  const operator: VaultSigner = { role: "operator", keypair: Keypair.fromSecret(keys.operator) };
  let r = await invokeVault(deployer, vaultId, "set_recipient_allowlist", [addr(recipient.publicKey()), bool(true)], admin, true);
  steps.push({ step: "admin_set_recipient_allowlist", status: "success", txHash: r.hash, ledger: r.ledger });
  const funder = Keypair.fromSecret(keys.customer1Funder);
  const account = await withRetry("getAccount", () => server.getAccount(funder.publicKey()));
  const tx = buildSacDepositTx({ sourceAccountId: funder.publicKey(), sourceSequence: account.sequenceNumber(), destination: state.customers![0]!.wAddress, amountStroops: 10n * XLM, networkPassphrase: PASSPHRASE });
  const local = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as import("@stellar/stellar-sdk").Transaction;
  r = await simulateAssembleSubmit(local, funder);
  steps.push({ step: "customer1_deposit_cap84", status: "success", txHash: r.hash, ledger: r.ledger, detail: "10 XLM" });
  r = await invokeVault(deployer, vaultId, "sweep_to_yield", [i128(5n * XLM)], operator, true);
  steps.push({ step: "operator_sweep_to_blend", status: "success", txHash: r.hash, ledger: r.ledger, detail: "5 XLM to Blend" });
  const snap: any = await readContract(deployer, vaultId, "snapshot");
  const snapshot = JSON.parse(JSON.stringify(snap, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  state.seed = { steps, snapshot, seededAt: new Date().toISOString() } as any;
  saveState(state, STATE_SANDBOX_PATH);
  console.log("sandbox seeded", JSON.stringify(snapshot), steps.map((s) => s.txHash));
}
main().catch((e) => { console.error(e); process.exit(1); });
