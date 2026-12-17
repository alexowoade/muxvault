import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { LedgerDb } from "../src/db.js";
import { Indexer, RetentionWindowError, fetchWithRateLimitRetry, RPC_RATE_LIMIT_RETRY_DELAYS_MS } from "../src/indexer.js";
import {
  planReplay,
  replayCheckpoint,
  verifyCheckpointAgainstHorizon,
  type Checkpoint,
} from "../src/checkpoint.js";
import { ADAPTER, PAYEE, TOKEN, VAULT } from "./fixtures.js";

/** Synthetic recorded checkpoint mirroring the live seed shape:
 *  deposits 120+80, payout 10, sweep 50, simulated yield 5, recall 20
 *  (XLM), closing customers 110+80 + 5 undistributed = 195. */
function fixtureCheckpoint(): Checkpoint {
  const xlm = (n: number) => String(BigInt(n) * 10_000_000n);
  return {
    kind: "muxvault-recorded-checkpoint",
    version: 1,
    label: "test fixture recorded checkpoint",
    capturedAt: "2026-12-16T00:00:00.000Z",
    captureLedger: 6275233,
    rpcOldestLedgerAtCapture: 6154274,
    rpcRetentionWindowLedgers: 120960,
    deployLedger: 6274669,
    checkpointLedger: 6274689,
    vaultContractId: VAULT,
    adapterContractId: ADAPTER,
    tokenContractId: TOKEN,
    entries: [
      { kind: "deposit", customerId: "1", amountStroops: xlm(120), ledgerSeq: 6274684, txHash: "dep1", eventId: "1000-0", dedupKey: "sac-credit:1000:0", rawEvent: {} },
      { kind: "deposit", customerId: "2", amountStroops: xlm(80), ledgerSeq: 6274685, txHash: "dep2", eventId: "1001-0", dedupKey: "sac-credit:1001:0", rawEvent: {} },
      { kind: "payout", customerId: "1", amountStroops: xlm(10), ledgerSeq: 6274686, txHash: "pay1", eventId: "1002-1", dedupKey: null, rawEvent: {} },
      { kind: "sweep", customerId: null, amountStroops: xlm(50), ledgerSeq: 6274687, txHash: "sweep1", eventId: "1003-2", dedupKey: null, rawEvent: {} },
      { kind: "yield", customerId: null, amountStroops: xlm(5), ledgerSeq: 6274688, txHash: "yield1", eventId: "1004-1", dedupKey: null, rawEvent: {} },
      { kind: "recall", customerId: null, amountStroops: xlm(20), ledgerSeq: 6274689, txHash: "recall1", eventId: "1005-2", dedupKey: null, rawEvent: {} },
    ],
  };
}

function param(value: unknown, type: string): { type: string; value: string } {
  return {
    type,
    value: nativeToScVal(value as never, { type: type.toLowerCase() as never }).toXdr("base64"),
  };
}
function addrParam(a: string): { type: string; value: string } {
  return {
    type: "Address",
    value: nativeToScVal(Address.fromString(a), { type: "address" }).toXdr("base64"),
  };
}
function symParam(s: string): { type: string; value: string } {
  return { type: "Sym", value: nativeToScVal(s, { type: "symbol" }).toXdr("base64") };
}

/** Mock Horizon: effects for deposits, operations for invocations. */
function mockHorizonFetch(): typeof fetch {
  const xlm = (n: number) => BigInt(n) * 10_000_000n;
  const ops: Record<string, unknown[]> = {
    pay1: [addrParam(VAULT), symParam("payout"), param(1n, "U64"), addrParam(PAYEE), param(xlm(10), "I128")],
    sweep1: [addrParam(VAULT), symParam("sweep_to_yield"), param(xlm(50), "I128")],
    yield1: [addrParam(ADAPTER), symParam("accrue_yield"), addrParam(PAYEE), addrParam(VAULT), param(xlm(5), "I128")],
    recall1: [addrParam(VAULT), symParam("recall_from_yield"), param(xlm(20), "I128")],
  };
  const effects: Record<string, unknown[]> = {
    dep1: [{ type: "contract_credited", contract: VAULT, contract_muxed_id: "1", amount: "120.0000000" }],
    dep2: [{ type: "contract_credited", contract: VAULT, contract_muxed_id: "2", amount: "80.0000000" }],
  };
  return (async (url: string) => {
    const match = /\/transactions\/([^/]+)\/(effects|operations)/.exec(url);
    const hash = match?.[1] ?? "";
    const records =
      match?.[2] === "effects"
        ? (effects[hash] ?? [])
        : ops[hash]
          ? [{ type: "invoke_host_function", transaction_successful: true, parameters: ops[hash] }]
          : [];
    return {
      ok: true,
      status: 200,
      json: async () => ({ _embedded: { records } }),
    } as Response;
  }) as typeof fetch;
}

test("planReplay: inside window live, expired checkpoint with strict tail", () => {
  const live = planReplay({ deployLedger: 6274669, checkpointLedger: 6274689, oldestLedger: 6154274, latestLedger: 6275233 });
  assert.equal(live.mode, "live-rpc");
  assert.equal(live.rpcStartLedger, 6274659);

  // Mocked floor past deploy: seed aged out (post ~Dec 23 / January judging).
  const expired = planReplay({ deployLedger: 6274669, checkpointLedger: 6274689, oldestLedger: 6400000, latestLedger: 6520960 });
  assert.equal(expired.mode, "checkpoint-horizon");
  assert.equal(expired.rpcStartLedger, 6400010); // max(checkpoint+1, oldest+10)
  assert.ok(expired.rpcStartLedger! > 6274689, "tail strictly after checkpoint");

  const tailPastLatest = planReplay({ deployLedger: 6274669, checkpointLedger: 6274689, oldestLedger: 6400000, latestLedger: 6400005 });
  assert.equal(tailPastLatest.rpcStartLedger, null);

  const forced = planReplay({ deployLedger: 6274669, checkpointLedger: 6274689, oldestLedger: 6154274, latestLedger: 6275233, forceExpired: true });
  assert.equal(forced.mode, "checkpoint-horizon");
  assert.equal(forced.rpcStartLedger, 6274690);
});

test("mocked-floor expired path: Horizon verify + checkpoint replay reconciles delta 0", async () => {
  const checkpoint = fixtureCheckpoint();
  const plan = planReplay({
    deployLedger: checkpoint.deployLedger,
    checkpointLedger: checkpoint.checkpointLedger,
    oldestLedger: 6400000, // mocked floor: seed no longer in getEvents
    latestLedger: 6520960,
  });
  assert.equal(plan.mode, "checkpoint-horizon");

  const results = await verifyCheckpointAgainstHorizon(checkpoint, {
    horizonUrl: "https://horizon.example",
    fetchFn: mockHorizonFetch(),
  });
  assert.equal(results.length, 6);
  assert.ok(results.every((r) => r.ok), results.map((r) => r.detail).join("; "));

  const db = new LedgerDb(":memory:");
  db.provisionCustomer(VAULT, "Customer 1", 1n);
  db.provisionCustomer(VAULT, "Customer 2", 2n);
  const replay = replayCheckpoint(db, checkpoint);
  assert.deepEqual(replay, { inserted: 6, duplicates: 0 });
  assert.equal(db.customerBalance("1"), 1_100_000_000n);
  assert.equal(db.customerBalance("2"), 800_000_000n);
  assert.equal(db.undistributedYield(), 50_000_000n);
  const delta =
    db.customerBalance("1") + db.customerBalance("2") + db.undistributed() - 1_950_000_000n;
  assert.equal(delta, 0n);
  // Replay is idempotent.
  assert.deepEqual(replayCheckpoint(db, checkpoint), { inserted: 0, duplicates: 6 });
  db.close();
});

test("checkpoint verification fails on Horizon mismatch", async () => {
  const checkpoint = fixtureCheckpoint();
  checkpoint.entries[0]!.amountStroops = "999";
  const results = await verifyCheckpointAgainstHorizon(checkpoint, {
    horizonUrl: "https://horizon.example",
    fetchFn: mockHorizonFetch(),
  });
  assert.equal(results[0]!.ok, false);
  assert.ok(results.slice(1).every((r) => r.ok));
});

test("indexer pollRpcOnce refuses start below retention floor", async () => {
  const db = new LedgerDb(":memory:");
  const fetchFn = (async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({
        result: { oldestLedger: 6400000, latestLedger: 6520960, ledgerRetentionWindow: 120960 },
      }),
    }) as Response) as typeof fetch;
  const indexer = new Indexer(
    db,
    { vaultContractId: VAULT, tokenContractId: TOKEN, rpcUrl: "https://rpc.example", startLedger: 6274659 },
    fetchFn,
  );
  await assert.rejects(() => indexer.pollRpcOnce(), RetentionWindowError);
  db.close();

  // RPC throttling: HTTP 429 then JSON-RPC -32001 processing limit are
  // retried 2s->4s->8s (max 3); other errors pass through unretried.
  assert.deepEqual([...RPC_RATE_LIMIT_RETRY_DELAYS_MS], [2000, 4000, 8000]);
  const delays: number[] = [];
  const sleepFn = async (ms: number) => { delays.push(ms); };
  let calls = 0;
  const flaky = (async () => {
    calls++;
    if (calls === 1) return new Response("slow down", { status: 429 });
    if (calls === 2)
      return Response.json({ error: { code: -32001, message: "processing limit" } });
    return Response.json({ result: { ok: true } });
  }) as typeof fetch;
  const ok = await fetchWithRateLimitRetry(flaky, "https://rpc.example", undefined, sleepFn);
  assert.equal(ok.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [2000, 4000]);
  let calls500 = 0;
  const broken = (async () => { calls500++; return new Response("boom", { status: 500 }); }) as typeof fetch;
  assert.equal((await fetchWithRateLimitRetry(broken, "https://rpc.example", undefined, sleepFn)).status, 500);
  assert.equal(calls500, 1);
});
