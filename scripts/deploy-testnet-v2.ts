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
  addr, blendUsdcBalance, bytes, deployGuardDecision, ensureBlendUsdcTrustline, friendbotFund,
  guardianPublicKey, latestLedger, loadOrCreateKeys, loadState, PASSPHRASE, policyScVal,
  publicAccounts, readContract, resolveInstance, saveState, SEED_AMOUNTS, server, sha256Hex,
  simulateAssembleSubmit, u32, WASM_DIR, withRetry,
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

const REUSED_WASM: Record<string, { sha: string; bytesLen: number }> = {
  "blend_adapter.wasm": { sha: "53ff24b604bdded118d98a782953d66b7472268fe882cc75c045f9a7e70ac105", bytesLen: 13325 },
  "pq_guardian_verifier.wasm": { sha: "bf82ca0dac77867a39460891e925c5035ade81df2b3df39f619a0576d6607bcb", bytesLen: 2726 },
  "omnibus_vault.wasm": { sha: "7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9", bytesLen: 18261 },
};
async function wasmFor(deployer: Keypair, file: string, reuse: boolean) {
  if (!reuse) return uploadWasm(deployer, file);
  const r = REUSED_WASM[file]!;
  console.log(`reusing on-chain WASM ${file} ${r.bytesLen}B ${r.sha} (same code as XLM proof, no upload)`);
  return { hash: Buffer.from(r.sha, "hex"), txHash: undefined as string | undefined, bytesLen: r.bytesLen, sha: r.sha };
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
  const inst = resolveInstance(process.argv.slice(2));
  const sandbox = inst.mode === "sandbox";
  const blendUsdc = inst.mode === "blend-usdc";
  const statePath = inst.statePath;
  const keysPath = inst.keysPath;
  const state = loadState(statePath);
  const guard = deployGuardDecision(state, process.argv.slice(2));
  if (!guard.allowed) { console.log(guard.reason); return; }
  const { keys, created } = loadOrCreateKeys(keysPath);
  const deployer = Keypair.fromSecret(keys.deployer);
  const accounts = publicAccounts(keys);
  const tokenId = inst.tokenId;
  console.log(`Keys ${created ? "generated" : "loaded"} (secrets gitignored 600, not printed). Token ${inst.assetLabel} ${tokenId}, Blend pool ${BLEND_POOL}`);
  for (const [name, pk] of Object.entries(accounts)) {
    await friendbotFund(pk); console.log(`funded ${name}: ${pk}`);
  }
  if (blendUsdc) {
    // BlendUSDC is a classic-asset SAC: G accounts need trustlines, and
    // the Blend faucet is a Freighter UI flow (testnet.blend.capital),
    // no scriptable faucet API verified. Gate BEFORE deploying so a
    // missing faucet step never leaves orphan contracts. Resume-safe:
    // keys persist gitignored, rerunning this command re-checks.
    for (const name of ["customer1Funder", "customer2Funder", "payoutRecipient"] as const) {
      const kp = Keypair.fromSecret(keys[name]);
      console.log(`trustline ${name}: ${await ensureBlendUsdcTrustline(kp)}`);
    }
    const need: [string, string, bigint][] = [
      ["customer1Funder", accounts.customer1Funder!, SEED_AMOUNTS.customer1],
      ["customer2Funder", accounts.customer2Funder!, SEED_AMOUNTS.customer2],
    ];
    let short = false;
    for (const [name, pk, amount] of need) {
      const bal = await blendUsdcBalance(deployer, pk);
      console.log(`BlendUSDC balance ${name} ${pk}: ${bal} units, need ${amount}`);
      if (bal < amount) short = true;
    }
    if (short) {
      console.log([
        "FAUCET GATE: funders need BlendUSDC (Blend test token, testnet) before deploy.",
        "1. In Freighter set network to Testnet, open https://testnet.blend.capital, connect, use Faucet to receive BlendUSDC to your own account (add its trustline if asked). Repeat until you hold at least 200 BlendUSDC.",
        `2. Send exactly 120 BlendUSDC to customer1Funder ${accounts.customer1Funder}`,
        `3. Send exactly 80 BlendUSDC to customer2Funder ${accounts.customer2Funder}`,
        "   Asset: USDC issued by GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56 (BlendUSDC test token). Trustlines already created by this script.",
        "4. Rerun this exact command. It re-checks balances and resumes. Never import funder secrets into Freighter; public addresses only.",
      ].join("\n"));
      process.exit(2);
    }
  }
  const guardianPk = guardianPublicKey(keys);
  const operatorExpiry = (await latestLedger()) + 1_000_000;
  const contracts: NonNullable<typeof state.contracts> = {};

  {
    const up = await wasmFor(deployer, "blend_adapter.wasm", blendUsdc);
    const dep = await deployContract(deployer, up.hash, [addr(BLEND_POOL), addr(tokenId)]);
    contracts.blendAdapter = { contractId: dep.contractId, wasmHash: up.sha, wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash };
    console.log(`blend-adapter: ${dep.contractId} deploy tx ${dep.txHash} wasm ${up.bytesLen}B ${up.sha}`);
  }
  {
    const up = await wasmFor(deployer, "pq_guardian_verifier.wasm", blendUsdc);
    const dep = await deployContract(deployer, up.hash, [addr(accounts.deployer!), bytes(guardianPk)]);
    contracts.pqGuardianVerifier = { contractId: dep.contractId, wasmHash: up.sha, wasmBytes: up.bytesLen, uploadTxHash: up.txHash, deployTxHash: dep.txHash };
    console.log(`pq-guardian-verifier: ${dep.contractId} deploy tx ${dep.txHash}`);
  }
  {
    const up = await wasmFor(deployer, "omnibus_vault.wasm", blendUsdc);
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
    version: 2, role: inst.role, yieldMode: "blend-mark-to-market", blendPoolContractId: BLEND_POOL,
    deployedAt: new Date().toISOString(), accounts,
    guardianMlDsaPublicKeyHex: Buffer.from(guardianPk).toString("hex"),
    tokenContractId: tokenId, assetLabel: inst.assetLabel, contracts,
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
