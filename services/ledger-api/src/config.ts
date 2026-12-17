import type { SnapshotView } from "./types.js";

export interface LedgerConfig {
  port: number;
  /** Bind host; default loopback only. Override with HOST. */
  host: string;
  /** READ_ONLY=true disables the only mutating route (POST /customers). */
  readOnly: boolean;
  dbPath: string;
  rpcUrl: string | null;
  horizonUrl: string | null;
  vaultContractId: string | null;
  tokenContractId: string | null;
  adapterContractId: string | null;
  startLedger: number | null;
  pollIntervalMs: number;
  /** Fixture snapshot until the vault is deployed and read on-chain. */
  snapshotFixture: SnapshotView | null;
}

function intOrNull(v: string | undefined): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`invalid integer env value: ${v}`);
  return n;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): LedgerConfig {
  let snapshotFixture: SnapshotView | null = null;
  if (env.SNAPSHOT_JSON) {
    const parsed = JSON.parse(env.SNAPSHOT_JSON) as Omit<SnapshotView, "source">;
    snapshotFixture = { ...parsed, source: "fixture" };
  }
  return {
    port: intOrNull(env.PORT) ?? 8787,
    host: env.HOST || "127.0.0.1",
    readOnly: env.READ_ONLY === "true" || env.READ_ONLY === "1",
    dbPath: env.DB_PATH ?? "ledger.db",
    rpcUrl: env.STELLAR_RPC_URL || env.RPC_URL || null,
    horizonUrl: env.HORIZON_URL || null,
    vaultContractId: env.VAULT_CONTRACT_ID || null,
    tokenContractId: env.TOKEN_CONTRACT_ID || null,
    adapterContractId: env.ADAPTER_CONTRACT_ID || null,
    startLedger: intOrNull(env.START_LEDGER),
    pollIntervalMs: intOrNull(env.POLL_INTERVAL_MS) ?? 5000,
    snapshotFixture,
  };
}
