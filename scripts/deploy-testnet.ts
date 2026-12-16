/**
 * Deploy MuxVault to Stellar TESTNET (never mainnet).
 * Order (locked): yield-vault-adapter -> pq-guardian-verifier -> omnibus-vault.
 * Idempotent-ish: if deployments/testnet.json already has contracts whose
 * snapshot/token reads succeed live, report and exit without redeploying.
 * Secrets: deployments/testnet-keys.json only (gitignored, 600), never logged.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Address, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { deriveCustomerAddress } from "@muxvault/cap84-kit";
import {
  addr, bytes, friendbotFund, guardianPublicKey, latestLedger, loadOrCreateKeys,
  loadState, nativeSacId, PASSPHRASE, policyScVal, publicAccounts, readContract,
  deployGuardDecision, saveState, server, sha256Hex, simulateAssembleSubmit, u32, WASM_DIR, withRetry,
} from "./lib.js";

const XLM = 10_000_000n;
const POLICY = { maxTx: 50n * XLM, daily: 100n * XLM, reserveFloorBps: 2000 };

async function uploadWasm(deployer: Keypair, file: string): Promise<{ hash: Buffer; txHash: string; bytesLen: number }> {
  const wasm = readFileSync(join(WASM_DIR, file));
  const account = await withRetry("getAccount", () => server.getAccount(deployer.publicKey()));
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(300)
    .build();
  const res = await simulateAssembleSubmit(tx, deployer);
  if (!res.returnValue) throw new Error(`upload ${file}: no return value`);
  const { scValToNative } = await import("@stellar/stellar-sdk");
  return { hash: Buffer.from(scValToNative(res.returnValue) as Uint8Array), txHash: res.hash, bytesLen: wasm.length };
}

async function deployContract(
  deployer: Keypair,
  wasmHash: Buffer,
  constructorArgs: xdr.ScVal[],
): Promise<{ contractId: string; txHash: string; ledger: number }> {
  const account = await withRetry("getAccount", () => server.getAccount(deployer.publicKey()));
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(
      Operation.createCustomContract({
        address: Address.fromString(deployer.publicKey()),
        wasmHash,
        salt: randomBytes(32),
        constructorArgs,
      }),
    )
    .setTimeout(300)
    .build();
  const res = await simulateAssembleSubmit(tx, deployer);
  if (!res.returnValue) throw new Error("deploy: no return value");
  const contractId = Address.fromScVal(res.returnValue).toString();
  return { contractId, txHash: res.hash, ledger: res.ledger };
}

async function main(): Promise<void> {
  const state = loadState();
  const { keys, created } = loadOrCreateKeys();
  const deployer = Keypair.fromSecret(keys.deployer);
  const accounts = publicAccounts(keys);
  const tokenId = nativeSacId();

  const guard = deployGuardDecision(state, process.argv.slice(2));
  if (!guard.allowed) {
    // Fail closed: never redeploy over a recorded deployment, live or not,
    // and never on a read failure. Explicit --force-redeploy is the only path.
    console.log(guard.reason);
    if (state.contracts?.omnibusVault?.contractId) {
      try {
        const snap = await readContract(deployer, state.contracts.omnibusVault.contractId, "snapshot");
        console.log(JSON.stringify({ contracts: state.contracts, snapshot: snap }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
      } catch {
        console.log("Snapshot read also failed; still refusing (RPC flakes must not orphan the proof record).");
      }
    }
    return;
  }
  if (state.contracts?.omnibusVault?.contractId) {
    console.log(`Proceeding over recorded deployment: ${guard.reason}`);
  }

  console.log(`Keys ${created ? "generated" : "loaded"} (secrets in deployments/testnet-keys.json, not printed).`);
  for (const [name, pk] of Object.entries(accounts)) {
    await friendbotFund(pk);
    console.log(`funded ${name}: ${pk}`);
  }

  const guardianPk = guardianPublicKey(keys);
  const operatorExpiry = (await latestLedger()) + 1_000_000;
  const contracts: NonNullable<typeof state.contracts> = {};

  // 1. yield-vault-adapter(token)
  {
    const up = await uploadWasm(deployer, "yield_vault_adapter.wasm");
    const dep = await deployContract(deployer, up.hash, [addr(tokenId)]);
    contracts.yieldVaultAdapter = {
      contractId: dep.contractId, wasmHash: sha256Hex(readFileSync(join(WASM_DIR, "yield_vault_adapter.wasm"))),
      wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash,
    };
    console.log(`yield-vault-adapter: ${dep.contractId} deploy tx ${dep.txHash}`);
  }
  // 2. pq-guardian-verifier(admin, guardian_pk)
  {
    const up = await uploadWasm(deployer, "pq_guardian_verifier.wasm");
    const dep = await deployContract(deployer, up.hash, [addr(accounts.deployer!), bytes(guardianPk)]);
    contracts.pqGuardianVerifier = {
      contractId: dep.contractId, wasmHash: sha256Hex(readFileSync(join(WASM_DIR, "pq_guardian_verifier.wasm"))),
      wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash,
    };
    console.log(`pq-guardian-verifier: ${dep.contractId} deploy tx ${dep.txHash}`);
  }
  // 3. omnibus-vault(admin_key, operator_key, expiry, guardian_pk, token, yield_adapter, policy)
  {
    const up = await uploadWasm(deployer, "omnibus_vault.wasm");
    const dep = await deployContract(deployer, up.hash, [
      bytes(Keypair.fromSecret(keys.admin).rawPublicKey()),
      bytes(Keypair.fromSecret(keys.operator).rawPublicKey()),
      u32(operatorExpiry),
      bytes(guardianPk),
      addr(tokenId),
      addr(contracts.yieldVaultAdapter!.contractId),
      policyScVal(POLICY.maxTx, POLICY.daily, POLICY.reserveFloorBps),
    ]);
    contracts.omnibusVault = {
      contractId: dep.contractId, wasmHash: sha256Hex(readFileSync(join(WASM_DIR, "omnibus_vault.wasm"))),
      wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash,
    };
    state.deployLedger = dep.ledger;
    console.log(`omnibus-vault: ${dep.contractId} deploy tx ${dep.txHash}`);
  }

  const vaultId = contracts.omnibusVault!.contractId;
  state.deployedAt = new Date().toISOString();
  state.accounts = accounts;
  state.guardianMlDsaPublicKeyHex = Buffer.from(guardianPk).toString("hex");
  state.tokenContractId = tokenId;
  state.contracts = contracts;
  state.policy = {
    maxTxAmountStroops: POLICY.maxTx.toString(),
    dailyLimitStroops: POLICY.daily.toString(),
    reserveFloorBps: POLICY.reserveFloorBps,
  };
  state.operatorExpiryLedger = operatorExpiry;
  state.customers = [
    { id: 1, label: "Customer 1", wAddress: deriveCustomerAddress(vaultId, 1n) },
    { id: 2, label: "Customer 2", wAddress: deriveCustomerAddress(vaultId, 2n) },
  ];
  saveState(state);

  const snap = await readContract(deployer, vaultId, "snapshot");
  console.log("snapshot() after deploy:", JSON.stringify(snap, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  console.log("Wrote deployments/testnet.json");
}

main().catch((err) => {
  console.error("DEPLOY FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
