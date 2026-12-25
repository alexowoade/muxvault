/**
 * x402-gateway configuration. TESTNET ONLY: there is deliberately no
 * network switcher and no mainnet passphrase anywhere in this service.
 * Defaults point at the verified testnet deployment
 * (deployments/sandbox.json Judge Sandbox vault, 2026-12-16; proof vault in deployments/testnet-v2.json).
 */
export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_VAULT_CONTRACT_ID =
  "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
/** Native XLM SAC on testnet: the current vault token. */
export const DEFAULT_TOKEN_CONTRACT_ID =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const DEFAULT_TOKEN_LABEL = "native XLM (testnet SAC)";
/** Blend TestnetV2 pool + BlendUSDC reserve (verified live 2026-12-16).
 *  Informational only here: deposits to the W address are in the vault
 *  token above until the Blend adapter vault is deployed. BlendUSDC is
 *  Blend's test token, never plain USDC. */
export const BLEND_TESTNET_POOL_ID =
  "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";
export const BLEND_USDC_TESTNET_ID =
  "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU";

export type IndexerMode = "mock" | "ledger-api" | "rpc-events";

export interface GatewayConfig {
  host: string;
  port: number;
  vaultContractId: string;
  tokenContractId: string;
  tokenLabel: string;
  /** Price per metered unlock, in token stroops (7-decimal smallest unit). */
  priceStroops: bigint;
  /** First CAP-84 customer id handed out to x402 challenges. Kept far
   *  from human customer ids (1, 2, ...) so sub-ledger credits for
   *  gateway sessions never collide with provisioned customers. */
  customerIdBase: bigint;
  challengeTtlMs: number;
  indexerMode: IndexerMode;
  ledgerApiUrl: string;
  rpcUrl: string;
  /** Required for rpc-events mode: first ledger to scan SAC events from. */
  startLedger: number | null;
}

function envBigInt(env: NodeJS.ProcessEnv, name: string, fallback: bigint): bigint {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer, got ${raw}`);
  return BigInt(raw);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const indexerMode = (env.X402_INDEXER_MODE ?? "mock") as IndexerMode;
  if (indexerMode !== "mock" && indexerMode !== "ledger-api" && indexerMode !== "rpc-events") {
    throw new Error(`X402_INDEXER_MODE must be "mock", "ledger-api" or "rpc-events", got ${indexerMode}`);
  }
  const startLedger = env.X402_START_LEDGER ? Number(env.X402_START_LEDGER) : null;
  if (indexerMode === "rpc-events" && (!startLedger || !Number.isInteger(startLedger) || startLedger <= 0)) {
    throw new Error("X402_INDEXER_MODE=rpc-events requires X402_START_LEDGER (first ledger to scan, inside RPC retention)");
  }
  const priceStroops = envBigInt(env, "X402_PRICE_STROOPS", 100_000n); // 0.01 XLM
  if (priceStroops <= 0n) throw new Error("X402_PRICE_STROOPS must be > 0");
  return {
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 8790),
    vaultContractId: env.VAULT_CONTRACT_ID ?? DEFAULT_VAULT_CONTRACT_ID,
    tokenContractId: env.TOKEN_CONTRACT_ID ?? DEFAULT_TOKEN_CONTRACT_ID,
    tokenLabel: env.TOKEN_LABEL ?? DEFAULT_TOKEN_LABEL,
    priceStroops,
    customerIdBase: envBigInt(env, "X402_CUSTOMER_ID_BASE", 9_000_000n),
    challengeTtlMs: Number(env.X402_CHALLENGE_TTL_MS ?? 15 * 60 * 1000),
    indexerMode,
    ledgerApiUrl: env.LEDGER_API_URL ?? "http://127.0.0.1:8787",
    rpcUrl: env.RPC_URL ?? "https://soroban-testnet.stellar.org",
    startLedger,
  };
}
