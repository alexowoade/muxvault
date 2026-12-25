/**
 * E2E READ-ONLY verification of the live MuxVault testnet deployment
 * recorded in deployments/testnet.json (public data only).
 *
 * Hard limits, by construction:
 * - No transaction is ever submitted: the vault snapshot() read is an
 *   UNSIGNED transaction sent to RPC simulateTransaction only.
 * - No keys are read, created, or needed (deployments/testnet-keys.json
 *   is never touched); the simulation source is the recorded public
 *   deployer account.
 * - Horizon access is GET only (transactions, effects, operations).
 * - Retention: stock RPC getEvents retains 120,960 ledgers (~7 days).
 *   Inside the window this replays live RPC events. Once the seed
 *   ledgers age out (~2026-12-23), it replays the recorded checkpoint
 *   (deployments/checkpoint.json, captured inside the window),
 *   cross-verifies every entry against Horizon effects/operations,
 *   tails RPC strictly after the checkpoint ledger, and reconciles
 *   against the live snapshot. Set MUXVAULT_FORCE_EXPIRED=1 to prove
 *   the expired path while still inside the window.
 * - The ledger-api indexer writes only to a fresh temp SQLite file
 *   (deleted on exit); RPC getEvents is a read.
 * - Yield is treasury-funded SIMULATED yield, labelled as such.
 *
 * Checks: (a) CAP-84 W addresses re-derived with cap84-kit match the
 * recorded values; (b) live snapshot() read (values may legitimately
 * differ from the recorded seed after post-seed deposits, e.g. a judge
 * depositing to a customer W address); (c) retention-aware replay into
 * a fresh DB, then the dynamic invariant (ledger-api
 * dynamic-invariant.ts): recorded seed equation verbatim + live sum
 * invariant (all live customer balances incl. entry-discovered ids +
 * undistributed simulated yield + unattributed - live on-chain total
 * = 0), with per-entry Horizon cross-verification on the expired path;
 * (d) every recorded tx hash exists on Horizon with successful=true.
 * Exits non-zero if any check fails.
 *
 * Run (cap84-kit must be built first: cd ../packages/cap84-kit && npm run build):
 *   cd scripts && npx tsx e2e-readonly.ts
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Account,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { deriveCustomerAddress, parseCustomerAddress } from "@muxvault/cap84-kit";
import { LedgerDb } from "../services/ledger-api/src/db.js";
import { evaluateDynamicInvariant } from "../services/ledger-api/src/dynamic-invariant.js";
import { Indexer, fetchWithRateLimitRetry } from "../services/ledger-api/src/indexer.js";
import {
  planReplay,
  replayCheckpoint,
  verifyCheckpointAgainstHorizon,
  type Checkpoint,
} from "../services/ledger-api/src/checkpoint.js";

interface DeploymentState {
  rpcUrl: string;
  horizonUrl: string;
  deployLedger: number;
  accounts: { deployer: string };
  tokenContractId: string;
  contracts: Record<
    string,
    { contractId: string; uploadTxHash?: string; deployTxHash?: string }
  >;
  customers: { id: number; label: string; wAddress: string }[];
  seed: {
    steps: { step: string; txHash?: string }[];
    snapshot: {
      liquid: string;
      yield_balance: string;
      total: string;
      frozen: boolean;
    };
    reconcile: {
      customerBalances: { id: number; balanceStroops: string }[];
      undistributedStroops: string;
      deltaStroops: string;
    };
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const state = JSON.parse(
  readFileSync(join(ROOT, "deployments", "testnet.json"), "utf8"),
) as DeploymentState;
const vaultId = state.contracts.omnibusVault!.contractId;
const adapterId = state.contracts.yieldVaultAdapter!.contractId;

let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${detail}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Read-only calls only: retry dropped connections (lib.ts is not imported
 *  because it loads the key helpers). */
async function withRetry<T>(label: string, fn: () => Promise<T>, tries: number): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= tries) throw err;
      console.log(`retry ${label} (${attempt}/${tries - 1}): ${err instanceof Error ? err.message : err}`);
      await sleep(2000 * attempt);
    }
  }
}

async function main(): Promise<void> {
  console.log(`MuxVault E2E read-only verification (vault ${vaultId})`);

  // (a) Re-derive CAP-84 customer W addresses and match recorded values.
  for (const customer of state.customers) {
    const derived = deriveCustomerAddress(vaultId, BigInt(customer.id));
    const parsedId = parseCustomerAddress(derived).customerId;
    check(
      `W address customer ${customer.id}`,
      derived === customer.wAddress && parsedId === BigInt(customer.id),
      derived,
    );
  }

  // (b) Live snapshot() via RPC simulation only. No verbatim equality
  // with the recorded seed: post-seed deposits move live totals. The transaction is
  // unsigned and is never submitted; simulateTransaction is a read.
  const server = new rpc.Server((process.env.STELLAR_RPC_URL || state.rpcUrl));
  // Simulation needs no real sequence number, so no account lookup (one
  // less RPC call that can fail).
  const source = new Account(state.accounts.deployer, "0");
  const tx = new TransactionBuilder(source, {
    fee: "1000000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: vaultId,
        function: "snapshot",
        args: [],
      }),
    )
    .setTimeout(300)
    .build();
  const sim = await withRetry("simulate snapshot", () => server.simulateTransaction(tx), 4);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`snapshot simulation error: ${sim.error}`);
  }
  if (!sim.result?.retval) throw new Error("snapshot simulation: no return value");
  const snap = scValToNative(sim.result.retval) as Record<string, unknown>;
  const live = {
    liquid: String(snap.liquid),
    yield_balance: String(snap.yield_balance),
    total: String(snap.total),
    frozen: Boolean(snap.frozen),
  };
  console.log(
    `live snapshot: liquid=${live.liquid} yield_balance=${live.yield_balance} ` +
      `total=${live.total} frozen=${live.frozen} (stroops; yield is simulated)`,
  );
  console.log(
    `recorded seed snapshot: liquid=${state.seed.snapshot.liquid} ` +
      `yield_balance=${state.seed.snapshot.yield_balance} total=${state.seed.snapshot.total} ` +
      `frozen=${state.seed.snapshot.frozen} (live may differ after post-seed deposits; ` +
      `the dynamic invariant below is the check, not verbatim equality)`,
  );

  // (c) Retention-aware replay into a fresh temp SQLite + reconcile.
  const dir = mkdtempSync(join(tmpdir(), "muxvault-e2e-"));
  const db = new LedgerDb(join(dir, "ledger.db"));
  try {
    for (const customer of state.customers) {
      db.provisionCustomer(vaultId, customer.label, BigInt(customer.id));
    }
    const checkpoint = JSON.parse(
      readFileSync(join(ROOT, "deployments", "checkpoint.json"), "utf8"),
    ) as Checkpoint;
    const healthIndexer = new Indexer(db, {
      vaultContractId: vaultId,
      tokenContractId: state.tokenContractId,
      adapterContractId: adapterId,
      rpcUrl: (process.env.STELLAR_RPC_URL || state.rpcUrl),
      horizonUrl: null,
    });
    const health = await healthIndexer.rpcHealth();
    const forceExpired = process.env.MUXVAULT_FORCE_EXPIRED === "1";
    const plan = planReplay({
      deployLedger: state.deployLedger,
      checkpointLedger: checkpoint.checkpointLedger,
      oldestLedger: health.oldestLedger,
      latestLedger: health.latestLedger,
      forceExpired,
    });
    check(
      "retention plan",
      checkpoint.vaultContractId === vaultId && checkpoint.entries.length === 6,
      `mode=${plan.mode} rpcStart=${plan.rpcStartLedger ?? "skip"} ` +
        `oldest=${health.oldestLedger} latest=${health.latestLedger} ` +
        `retention=${health.ledgerRetentionWindow ?? "?"} checkpointLedger=${checkpoint.checkpointLedger} (${plan.reason})`,
    );

    if (plan.mode === "checkpoint-horizon") {
      // Expired path: Horizon cross-verify recorded checkpoint, replay
      // it, then tail RPC strictly after the checkpoint ledger.
      const results = await verifyCheckpointAgainstHorizon(checkpoint, {
        horizonUrl: state.horizonUrl,
      });
      for (const result of results) {
        check(
          `checkpoint horizon verify ${result.entry.kind}`,
          result.ok,
          `${result.entry.txHash.slice(0, 12)}… ${result.detail}`,
        );
      }
      const replay = replayCheckpoint(db, checkpoint);
      console.log(
        `checkpoint replay (recorded data, Horizon-verified): inserted=${replay.inserted} duplicates=${replay.duplicates}`,
      );
    }

    if (plan.rpcStartLedger !== null) {
      const indexer = new Indexer(db, {
        vaultContractId: vaultId,
        tokenContractId: state.tokenContractId,
        adapterContractId: adapterId,
        rpcUrl: (process.env.STELLAR_RPC_URL || state.rpcUrl),
        horizonUrl: null,
        startLedger: plan.rpcStartLedger,
        pollIntervalMs: 5000,
      });
      // Throws unless every ledger up to the current latest was scanned.
      const sync = await indexer.syncRpcToLatest({ paceMs: 300 });
      check(
        "RPC scan reached latest ledger",
        sync.scannedThrough >= sync.targetLedger,
        `${plan.mode === "live-rpc" ? "replay" : "tail"} ${plan.rpcStartLedger}..${sync.scannedThrough} ` +
          `(${sync.polls} requests) new entries=${sync.inserted}`,
      );
    } else {
      console.log("indexer RPC tail skipped: tail start past latest ledger");
    }

    const invariant = evaluateDynamicInvariant({
      historicalSeed: {
        customerBalances: state.seed.reconcile.customerBalances.map((c) => ({
          id: String(c.id),
          balanceStroops: BigInt(c.balanceStroops),
        })),
        undistributedStroops: BigInt(state.seed.reconcile.undistributedStroops),
        deltaStroops: BigInt(state.seed.reconcile.deltaStroops),
        snapshot: {
          liquid: BigInt(state.seed.snapshot.liquid),
          yieldBalance: BigInt(state.seed.snapshot.yield_balance),
          total: BigInt(state.seed.snapshot.total),
        },
      },
      live: {
        // Union of provisioned + entry-discovered ids: a judge deposit
        // to a never-provisioned W id is counted, not missed.
        customers: db.allBalances(),
        undistributedYield: db.undistributedYield(),
        unattributed: db.unattributed(),
        onChainTotal: BigInt(live.total),
        liquid: BigInt(live.liquid),
        yieldBalance: BigInt(live.yield_balance),
      },
    });
    for (const c of invariant.checks) check(c.label, c.ok, c.detail);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // (d) Every recorded tx hash exists on testnet (Horizon GET only).
  const hashes: { label: string; hash: string }[] = [];
  for (const [name, contract] of Object.entries(state.contracts)) {
    if (contract.uploadTxHash) {
      hashes.push({ label: `${name} upload`, hash: contract.uploadTxHash });
    }
    if (contract.deployTxHash) {
      hashes.push({ label: `${name} deploy`, hash: contract.deployTxHash });
    }
  }
  for (const step of state.seed.steps) {
    if (step.txHash) hashes.push({ label: step.step, hash: step.txHash });
  }
  for (const { label, hash } of hashes) {
    const res = await fetchWithRateLimitRetry(fetch, `${state.horizonUrl}/transactions/${hash}`);
    const body = (await res.json().catch(() => ({}))) as {
      successful?: boolean;
      ledger?: number;
    };
    check(
      `tx ${label}`,
      res.ok && body.successful === true,
      `${hash.slice(0, 12)}… http=${res.status} successful=${body.successful} ledger=${body.ledger}`,
    );
  }

  console.log(
    failures === 0
      ? "E2E READ-ONLY: ALL CHECKS PASSED"
      : `E2E READ-ONLY: ${failures} CHECK(S) FAILED`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("E2E READ-ONLY ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
