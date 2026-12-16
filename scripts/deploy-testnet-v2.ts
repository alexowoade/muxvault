/**
 * Deploy MuxVault v2 to Stellar TESTNET (never mainnet, $0 spend).
 * Order: blend-adapter(pool, XLM SAC) -> pq-guardian-verifier -> omnibus-vault.
 * Blend TestnetV2 pool, Supply(0)/Withdraw(1) only in adapter code.
 * State: deployments/testnet-v2.json (public). Secrets:
 * deployments/testnet-v2-keys.json (gitignored, 600, never logged).
 * v1 deployment/record untouched.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Address, Keypair, Operation, TransactionBuilder, scValToNative, xdr } from "@stellar/stellar-sdk";
import { deriveCustomerAddress } from "@muxvault/cap84-kit";
import {
  addr, bytes, deployGuardDecision, friendbotFund, guardianPublicKey, KEYS_SANDBOX_PATH, KEYS_V2_PATH,
  latestLedger, loadOrCreateKeys, loadState, nativeSacId, PASSPHRASE, policyScVal,
  publicAccounts, readContract, saveState, server, sha256Hex, simulateAssembleSubmit,
  STATE_SANDBOX_PATH, STATE_V2_PATH, u32, WASM_DIR, withRetry,
} from "./lib.js";

export const BLEND_POOL = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";
const XLM = 10_000_000n;
const POLICY = { maxTx: 50n * XLM, daily: 100n * XLM, reserveFloorBps: 2000 };

async function uploadWasm(deployer: Keypair, file: string) {
  const wasm = readFileSync(join(WASM_DIR, file));
  const account = await withRetry("getAccount", () => server.getAccount(deployer.publicKey()));
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.uploadContractWasm({ wasm })).setTimeout(300).build();
  const res = await simulateAssembleSubmit(tx, deployer);
  if (!res.returnValue) throw new Error(`upload ${file}: no return value`);
  return { hash: Buffer.from(scValToNative(res.returnValue) as Uint8Array), txHash: res.hash, bytesLen: wasm.length, sha: sha256Hex(wasm) };
}

async function deployContract(deployer: Keypair, wasmHash: Buffer, args: xdr.ScVal[]) {
  const account = await withRetry("getAccount", () => server.getAccount(deployer.publicKey()));
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.createCustomContract({
      address: Address.fromString(deployer.publicKey()), wasmHash,
      salt: randomBytes(32), constructorArgs: args,
    })).setTimeout(300).build();
  const res = await simulateAssembleSubmit(tx, deployer);
  if (!res.returnValue) throw new Error("deploy: no return value");
  return { contractId: Address.fromScVal(res.returnValue).toString(), txHash: res.hash, ledger: res.ledger };
}

async function main(): Promise<void> {
  const sandbox = process.argv.includes("--sandbox");
  const statePath = sandbox ? STATE_SANDBOX_PATH : STATE_V2_PATH;
  const keysPath = sandbox ? KEYS_SANDBOX_PATH : KEYS_V2_PATH;
  const state = loadState(statePath);
  const guard = deployGuardDecision(state, process.argv.slice(2));
  if (!guard.allowed) { console.log(guard.reason); return; }
  const { keys, created } = loadOrCreateKeys(keysPath);
  const deployer = Keypair.fromSecret(keys.deployer);
  const accounts = publicAccounts(keys);
  const tokenId = nativeSacId();
  console.log(`Keys ${created ? "generated" : "loaded"} (secrets gitignored 600, not printed). Token XLM SAC ${tokenId}, Blend pool ${BLEND_POOL}`);
  for (const [name, pk] of Object.entries(accounts)) {
    await friendbotFund(pk); console.log(`funded ${name}: ${pk}`);
  }
  const guardianPk = guardianPublicKey(keys);
  const operatorExpiry = (await latestLedger()) + 1_000_000;
  const contracts: NonNullable<typeof state.contracts> = {};

  {
    const up = await uploadWasm(deployer, "blend_adapter.wasm");
    const dep = await deployContract(deployer, up.hash, [addr(BLEND_POOL), addr(tokenId)]);
    contracts.blendAdapter = { contractId: dep.contractId, wasmHash: up.sha, wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash };
    console.log(`blend-adapter: ${dep.contractId} deploy tx ${dep.txHash} wasm ${up.bytesLen}B ${up.sha}`);
  }
  {
    const up = await uploadWasm(deployer, "pq_guardian_verifier.wasm");
    const dep = await deployContract(deployer, up.hash, [addr(accounts.deployer!), bytes(guardianPk)]);
    contracts.pqGuardianVerifier = { contractId: dep.contractId, wasmHash: up.sha, wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash };
    console.log(`pq-guardian-verifier: ${dep.contractId} deploy tx ${dep.txHash}`);
  }
  {
    const up = await uploadWasm(deployer, "omnibus_vault.wasm");
    const dep = await deployContract(deployer, up.hash, [
      bytes(Keypair.fromSecret(keys.admin).rawPublicKey()),
      bytes(Keypair.fromSecret(keys.operator).rawPublicKey()),
      u32(operatorExpiry), bytes(guardianPk), addr(tokenId),
      addr(contracts.blendAdapter!.contractId),
      policyScVal(POLICY.maxTx, POLICY.daily, POLICY.reserveFloorBps),
    ]);
    contracts.omnibusVault = { contractId: dep.contractId, wasmHash: up.sha, wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash };
    state.deployLedger = dep.ledger;
    console.log(`omnibus-vault: ${dep.contractId} deploy tx ${dep.txHash} wasm ${up.bytesLen}B ${up.sha}`);
  }

  const vaultId = contracts.omnibusVault!.contractId;
  Object.assign(state, {
    version: 2, role: sandbox ? "judge-sandbox" : "verified-proof", yieldMode: "blend-mark-to-market", blendPoolContractId: BLEND_POOL,
    deployedAt: new Date().toISOString(), accounts,
    guardianMlDsaPublicKeyHex: Buffer.from(guardianPk).toString("hex"),
    tokenContractId: tokenId, contracts,
    policy: { maxTxAmountStroops: POLICY.maxTx.toString(), dailyLimitStroops: POLICY.daily.toString(), reserveFloorBps: POLICY.reserveFloorBps },
    operatorExpiryLedger: operatorExpiry,
    customers: [
      { id: 1, label: "Customer 1", wAddress: deriveCustomerAddress(vaultId, 1n) },
      { id: 2, label: "Customer 2", wAddress: deriveCustomerAddress(vaultId, 2n) },
    ],
  });
  saveState(state, statePath);
  const snap = await readContract(deployer, vaultId, "snapshot");
  console.log("snapshot() after deploy:", JSON.stringify(snap, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  console.log(`Wrote ${statePath}`);
}

main().catch((err) => { console.error("DEPLOY V2 FAILED:", err instanceof Error ? err.message : err); process.exit(1); });
