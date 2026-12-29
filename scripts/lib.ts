/**
 * Shared testnet helpers for deploy-testnet.ts and seed-and-prove.ts.
 * TESTNET ONLY. Secrets live only in deployments/testnet-keys.json
 * (gitignored, chmod 600) and are never logged.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  rpc,
  nativeToScVal,
  scValToNative,
  TransactionBuilder,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { buildSignedVaultAuthEntry, type VaultSigner } from "@muxvault/cap84-kit";

export const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const EXPLORER = "https://stellar.expert/explorer/testnet";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DEPLOY_DIR = join(ROOT, "deployments");
export const KEYS_PATH = join(DEPLOY_DIR, "testnet-keys.json");
export const STATE_PATH = join(DEPLOY_DIR, "testnet.json");
export const KEYS_V2_PATH = join(DEPLOY_DIR, "testnet-v2-keys.json");
export const STATE_V2_PATH = join(DEPLOY_DIR, "testnet-v2.json");
export const CHECKPOINT_V2_PATH = join(DEPLOY_DIR, "checkpoint-v2.json");
export const KEYS_SANDBOX_PATH = join(DEPLOY_DIR, "sandbox-keys.json");
export const STATE_SANDBOX_PATH = join(DEPLOY_DIR, "sandbox.json");
export const KEYS_USDC_PATH = join(DEPLOY_DIR, "usdc-testnet-keys.json");
export const STATE_USDC_PATH = join(DEPLOY_DIR, "usdc-testnet.json");
/** BlendUSDC: Blend's testnet test token (classic USDC asset SAC).
 *  Never label plain USDC; Circle mainnet USDC is not proven here. */
export const BLEND_USDC_TOKEN_ID = "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU";
export const BLEND_USDC_ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
export const BLEND_USDC_LABEL = "BlendUSDC (Blend test token, testnet)";
export const BLEND_POOL_ID = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";

export type InstanceMode = "proof" | "sandbox" | "blend-usdc";
export interface InstanceSelection {
  mode: InstanceMode;
  statePath: string;
  keysPath: string;
  tokenId: string;
  assetLabel: string;
  role: string;
}
/** Pure flag -> instance selection. --blend-usdc and --sandbox are
 *  mutually exclusive; default preserves the XLM proof instance. */
export function resolveInstance(argv: string[]): InstanceSelection {
  const blend = argv.includes("--blend-usdc");
  const sandbox = argv.includes("--sandbox");
  if (blend && sandbox) throw new Error("--blend-usdc and --sandbox are mutually exclusive");
  if (blend) return { mode: "blend-usdc", statePath: STATE_USDC_PATH, keysPath: KEYS_USDC_PATH, tokenId: BLEND_USDC_TOKEN_ID, assetLabel: BLEND_USDC_LABEL, role: "blendusdc-proof" };
  if (sandbox) return { mode: "sandbox", statePath: STATE_SANDBOX_PATH, keysPath: KEYS_SANDBOX_PATH, tokenId: nativeSacId(), assetLabel: "XLM SAC (testnet)", role: "judge-sandbox" };
  return { mode: "proof", statePath: STATE_V2_PATH, keysPath: KEYS_V2_PATH, tokenId: nativeSacId(), assetLabel: "XLM SAC (testnet)", role: "verified-proof" };
}
/** Seed amounts in 7-decimal units, same shape for XLM and BlendUSDC. */
export const SEED_AMOUNTS = {
  customer1: 120n * 10_000_000n,
  customer2: 80n * 10_000_000n,
  payout: 10n * 10_000_000n,
  sweep: 50n * 10_000_000n,
  recall: 20n * 10_000_000n,
} as const;
export const WASM_DIR = join(ROOT, "target/wasm32v1-none/release");

export const server = new rpc.Server(RPC_URL);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function withRetry<T>(label: string, fn: () => Promise<T>, tries = 10): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      console.log(`  retry ${label} (${i + 1}/${tries}): ${err instanceof Error ? err.message : err}`);
      await sleep(Math.min(3000 * (i + 1), 20000));
    }
  }
  throw last;
}

// ---------------------------------------------------------------- keys

export interface TestnetKeys {
  deployer: string;
  admin: string;
  operator: string;
  treasury: string;
  payoutRecipient: string;
  customer1Funder: string;
  customer2Funder: string;
  /** ML-DSA-65 secret key, hex. Testnet demo guardian only. */
  guardianMlDsaSecretHex: string;
}

export function loadOrCreateKeys(path: string = KEYS_PATH): { keys: TestnetKeys; created: boolean } {
  mkdirSync(DEPLOY_DIR, { recursive: true });
  if (existsSync(path)) {
    chmodSync(path, 0o600);
    return { keys: JSON.parse(readFileSync(path, "utf8")) as TestnetKeys, created: false };
  }
  const guardian = ml_dsa65.keygen();
  const keys: TestnetKeys = {
    deployer: Keypair.random().secret(),
    admin: Keypair.random().secret(),
    operator: Keypair.random().secret(),
    treasury: Keypair.random().secret(),
    payoutRecipient: Keypair.random().secret(),
    customer1Funder: Keypair.random().secret(),
    customer2Funder: Keypair.random().secret(),
    guardianMlDsaSecretHex: Buffer.from(guardian.secretKey).toString("hex"),
  };
  writeFileSync(path, JSON.stringify(keys, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
  return { keys, created: true };
}

export function guardianPublicKey(keys: TestnetKeys): Uint8Array {
  return ml_dsa65.getPublicKey(Buffer.from(keys.guardianMlDsaSecretHex, "hex"));
}

export function publicAccounts(keys: TestnetKeys): Record<string, string> {
  return {
    deployer: Keypair.fromSecret(keys.deployer).publicKey(),
    admin: Keypair.fromSecret(keys.admin).publicKey(),
    operator: Keypair.fromSecret(keys.operator).publicKey(),
    treasury: Keypair.fromSecret(keys.treasury).publicKey(),
    payoutRecipient: Keypair.fromSecret(keys.payoutRecipient).publicKey(),
    customer1Funder: Keypair.fromSecret(keys.customer1Funder).publicKey(),
    customer2Funder: Keypair.fromSecret(keys.customer2Funder).publicKey(),
  };
}

export async function friendbotFund(publicKey: string): Promise<void> {
  // Already-funded accounts return 400 from Friendbot; treat as funded.
  try {
    await server.getAccount(publicKey);
    return;
  } catch {
    /* not funded yet */
  }
  await withRetry(`friendbot ${publicKey.slice(0, 8)}`, async () => {
    const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
    if (!res.ok) {
      const body = await res.text();
      if (!body.includes("createAccountAlreadyExist")) {
        throw new Error(`Friendbot HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
    }
    await server.getAccount(publicKey);
  });
}

// ---------------------------------------------------------------- state

export interface DeploymentState {
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  deployedAt?: string;
  deployLedger?: number;
  accounts?: Record<string, string>;
  guardianMlDsaPublicKeyHex?: string;
  tokenContractId?: string;
  contracts?: Record<string, { contractId: string; wasmHash: string; wasmBytes: number; uploadTxHash?: string; deployTxHash: string }>;
  policy?: { maxTxAmountStroops: string; dailyLimitStroops: string; reserveFloorBps: number };
  operatorExpiryLedger?: number;
  customers?: { id: number; label: string; wAddress: string }[];
  authCredentials?: string;
  seed?: {
    steps: { step: string; status: string; txHash?: string; ledger?: number; detail?: string; error?: string }[];
    snapshot?: Record<string, unknown>;
    reconcile?: Record<string, unknown>;
    seededAt?: string;
  };
  [key: string]: unknown;
}

export function loadState(path: string = STATE_PATH): DeploymentState {
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as DeploymentState;
  return { network: "testnet", networkPassphrase: PASSPHRASE, rpcUrl: RPC_URL, horizonUrl: HORIZON_URL };
}

/** Atomic write: temp file in same dir + rename, so a crash mid-write
 *  can never leave a truncated deployments/testnet.json proof record. */
export function saveState(state: DeploymentState, path: string = STATE_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, path);
}

/** Fail-closed redeploy guard. If testnet.json already records contract
 *  IDs, deploy must refuse unless --force-redeploy is passed explicitly.
 *  There is no manual-delete path. */
export function deployGuardDecision(
  state: DeploymentState,
  argv: string[],
): { allowed: boolean; reason: string } {
  const recorded = Boolean(
    state.contracts?.omnibusVault?.contractId ||
    state.contracts?.yieldVaultAdapter?.contractId ||
    state.contracts?.pqGuardianVerifier?.contractId ||
    state.contracts?.blendAdapter?.contractId,
  );
  if (!recorded) return { allowed: true, reason: "no recorded deployment" };
  if (argv.includes("--force-redeploy")) {
    return { allowed: true, reason: "--force-redeploy given over recorded deployment" };
  }
  return {
    allowed: false,
    reason:
      "deployments/testnet.json already records contract IDs; refusing to redeploy. " +
      "Pass --force-redeploy explicitly to replace the recorded deployment.",
  };
}

// ---------------------------------------------------------------- tx flow

export interface SubmitResult {
  hash: string;
  ledger: number;
  returnValue?: xdr.ScVal;
  status: string;
}

export async function latestLedger(): Promise<number> {
  const l = await withRetry("getLatestLedger", () => server.getLatestLedger());
  return l.sequence;
}

/** Simulate -> assemble (preserves pre-signed auth entries) -> sign -> submit -> poll. */
export async function simulateAssembleSubmit(
  tx: Transaction,
  signer: Keypair,
): Promise<SubmitResult> {
  const sim = await withRetry("simulate", () => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`simulation error: ${sim.error}`);
  }
  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(signer);
  return submitAndPoll(assembled);
}

export async function submitAndPoll(tx: Transaction): Promise<SubmitResult> {
  const sent = await withRetry("sendTransaction", () => server.sendTransaction(tx));
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction ERROR: ${JSON.stringify(sent.errorResult?.toXDR("base64") ?? sent)}`);
  }
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue, status: got.status };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const err = new Error(`transaction FAILED on-chain: ${sent.hash}`) as Error & { txHash?: string; ledger?: number };
      err.txHash = sent.hash;
      err.ledger = got.ledger;
      throw err;
    }
  }
  throw new Error(`transaction ${sent.hash} not confirmed after polling`);
}

export async function buildInvokeTx(
  source: Keypair,
  contractId: string,
  functionName: string,
  args: xdr.ScVal[],
  auth: xdr.SorobanAuthorizationEntry[] = [],
): Promise<Transaction> {
  const account = await withRetry("getAccount", () => server.getAccount(source.publicKey()));
  return new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: functionName, args, auth }))
    .setTimeout(300)
    .build();
}

/** Invoke a vault entrypoint authorized by a VaultSignature auth entry.
 *  Tries ADDRESS_V2 first unless state already proved legacy; on failure of
 *  the first-ever vault-auth call, caller may retry with authV2=false. */
export async function invokeVault(
  source: Keypair,
  vaultId: string,
  functionName: string,
  args: xdr.ScVal[],
  signer: VaultSigner,
  authV2: boolean,
): Promise<SubmitResult> {
  const validUntil = (await latestLedger()) + 200;
  const nonce = BigInt("0x" + randomBytes(7).toString("hex"));
  const entry = await buildSignedVaultAuthEntry({
    vaultContractId: vaultId,
    functionName,
    args,
    signer,
    nonce,
    validUntilLedgerSeq: validUntil,
    networkPassphrase: PASSPHRASE,
    authV2,
  });
  // cap84-kit resolves its own @stellar/stellar-sdk copy (symlinked file:
  // dependency); XDR class identity differs, so round-trip the entry
  // through XDR with this package's SDK copy before embedding in a tx.
  const localEntry = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
  const tx = await buildInvokeTx(source, vaultId, functionName, args, [localEntry]);
  return simulateAssembleSubmit(tx, source);
}

/** Read-only contract call via simulation. */
export async function readContract(
  source: Keypair,
  contractId: string,
  functionName: string,
  args: xdr.ScVal[] = [],
): Promise<unknown> {
  const tx = await buildInvokeTx(source, contractId, functionName, args);
  const sim = await withRetry("simulate read", () => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`read ${functionName} simulation error: ${sim.error}`);
  if (!sim.result?.retval) throw new Error(`read ${functionName}: no return value`);
  return scValToNative(sim.result.retval);
}

// ---------------------------------------------------------------- BlendUSDC

export function blendUsdcAsset(): Asset {
  return new Asset("USDC", BLEND_USDC_ISSUER);
}

/** Classic trustline so a G account can hold/receive BlendUSDC.
 *  Idempotent: Horizon check first, changeTrust only if missing. */
export async function ensureBlendUsdcTrustline(keypair: Keypair): Promise<"exists" | "created"> {
  const res = await fetch(`${HORIZON_URL}/accounts/${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`Horizon account lookup HTTP ${res.status} for ${keypair.publicKey()}`);
  const acct = (await res.json()) as { balances?: { asset_code?: string; asset_issuer?: string }[] };
  if (acct.balances?.some((b) => b.asset_code === "USDC" && b.asset_issuer === BLEND_USDC_ISSUER)) return "exists";
  const account = await withRetry("getAccount trustline", () => server.getAccount(keypair.publicKey()));
  const tx = new TransactionBuilder(account, { fee: "100000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: blendUsdcAsset() }))
    .setTimeout(300)
    .build();
  tx.sign(keypair);
  await submitAndPoll(tx);
  return "created";
}

export async function blendUsdcBalance(source: Keypair, holder: string): Promise<bigint> {
  return BigInt(String(await readContract(source, BLEND_USDC_TOKEN_ID, "balance", [addr(holder)])));
}

// ---------------------------------------------------------------- scval helpers

export const addr = (a: string) => Address.fromString(a).toScVal();
export const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });
export const u32 = (v: number) => xdr.ScVal.scvU32(v);
export const bool = (v: boolean) => xdr.ScVal.scvBool(v);
export const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

export function policyScVal(maxTx: bigint, daily: bigint, reserveFloorBps: number): xdr.ScVal {
  // #[contracttype] struct = ScMap with symbol keys, sorted by key.
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("daily_limit"), val: i128(daily) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("max_tx_amount"), val: i128(maxTx) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("reserve_floor_bps"), val: u32(reserveFloorBps) }),
  ]);
}

export function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function nativeSacId(): string {
  return Asset.native().contractId(PASSPHRASE);
}
