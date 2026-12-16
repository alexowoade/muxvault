/**
 * Capture a recorded checkpoint of the seed ledger entries from Soroban
 * RPC getEvents while they are still inside the RPC retention window
 * (120,960 ledgers). Writes deployments/checkpoint.json (public data
 * only; no keys read, no transaction submitted).
 *
 * After the seed ledgers age out of getEvents, e2e-readonly.ts replays
 * this checkpoint, cross-verifies each entry against Horizon
 * effects/operations, tails RPC strictly after checkpointLedger, and
 * reconciles against the live snapshot(). The checkpoint is recorded
 * data and is labelled as such; it is not a live read.
 *
 * Run: cd scripts && npx tsx capture-checkpoint-v2.ts
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LedgerDb } from "../services/ledger-api/src/db.js";
import { Indexer } from "../services/ledger-api/src/indexer.js";
import type { Checkpoint } from "../services/ledger-api/src/checkpoint.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const state = JSON.parse(readFileSync(join(ROOT, "deployments", "testnet-v2.json"), "utf8")) as {
  rpcUrl: string;
  deployLedger: number;
  tokenContractId: string;
  contracts: Record<string, { contractId: string }>;
  customers: { id: number; label: string }[];
};
const vaultId = state.contracts.omnibusVault!.contractId;
const adapterId = state.contracts.blendAdapter!.contractId;

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "muxvault-checkpoint-"));
  const db = new LedgerDb(join(dir, "ledger.db"));
  try {
    for (const customer of state.customers) {
      db.provisionCustomer(vaultId, customer.label, BigInt(customer.id));
    }
    const indexer = new Indexer(db, {
      vaultContractId: vaultId,
      tokenContractId: state.tokenContractId,
      adapterContractId: adapterId,
      rpcUrl: state.rpcUrl,
      horizonUrl: null,
      startLedger: Math.max(1, state.deployLedger - 10),
    });
    const health = await indexer.rpcHealth();
    if (state.deployLedger - 10 < health.oldestLedger) {
      throw new Error(
        `seed already aged out of RPC retention (oldest ${health.oldestLedger}); ` +
          `checkpoint capture is no longer possible from getEvents`,
      );
    }
    let inserted = 0;
    for (let page = 0; page < 200; page++) {
      const summary = await indexer.pollRpcOnce();
      inserted += summary.inserted.length;
      if (summary.inserted.length === 0 && summary.duplicates === 0 && summary.skipped === 0) break;
    }
    const entries = db.listEntries({ limit: 1000 });
    if (entries.length === 0) throw new Error("no entries captured");
    const checkpoint: Checkpoint = {
      kind: "muxvault-recorded-checkpoint",
      version: 1,
      label:
        "Recorded checkpoint of seed entries captured from RPC getEvents inside the " +
        "retention window. Recorded data, not a live read. Yield entry is " +
        "treasury-funded SIMULATED yield.",
      capturedAt: new Date().toISOString(),
      captureLedger: health.latestLedger,
      rpcOldestLedgerAtCapture: health.oldestLedger,
      rpcRetentionWindowLedgers: health.ledgerRetentionWindow ?? 120960,
      deployLedger: state.deployLedger,
      checkpointLedger: Math.max(...entries.map((e) => e.ledgerSeq ?? 0)),
      vaultContractId: vaultId,
      adapterContractId: adapterId,
      tokenContractId: state.tokenContractId,
      entries: entries.map((e) => {
        const raw = e.rawEvent as { id?: string };
        if (!raw.id) throw new Error(`entry ${e.kind} ${e.txHash} has no RPC event id`);
        return {
          kind: e.kind,
          customerId: e.customerId,
          amountStroops: e.amountStroops,
          ledgerSeq: e.ledgerSeq ?? 0,
          txHash: e.txHash ?? "",
          eventId: raw.id,
          dedupKey: e.dedupKey,
          rawEvent: e.rawEvent,
        };
      }),
    };
    const out = join(ROOT, "deployments", "checkpoint-v2.json");
    writeFileSync(out, JSON.stringify(checkpoint, null, 2) + "\n");
    console.log(
      `checkpoint written: ${entries.length} entries (inserted=${inserted}), ` +
        `checkpointLedger=${checkpoint.checkpointLedger}, captureLedger=${health.latestLedger}, ` +
        `oldest=${health.oldestLedger}, retention=${checkpoint.rpcRetentionWindowLedgers}`,
    );
    for (const e of checkpoint.entries) {
      console.log(`  ${e.kind} customer=${e.customerId ?? "-"} amount=${e.amountStroops} ledger=${e.ledgerSeq} event=${e.eventId} dedup=${e.dedupKey ?? "-"}`);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error("CAPTURE CHECKPOINT ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
