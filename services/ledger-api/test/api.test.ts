import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { LedgerDb } from "../src/db.js";
import { Indexer } from "../src/indexer.js";
import { createLedgerServer } from "../src/server.js";
import { ADAPTER, TOKEN, VAULT, sacDepositEvent, vaultPayoutEvent } from "./fixtures.js";

let base = "";
let db: LedgerDb;
let indexer: Indexer;
let closeServer: () => Promise<void>;

before(async () => {
  db = new LedgerDb(":memory:");
  indexer = new Indexer(db, {
    vaultContractId: VAULT, tokenContractId: TOKEN, adapterContractId: ADAPTER,
  });
  const { server, emitEntry } = createLedgerServer({
    db,
    vaultContractId: VAULT,
    snapshotFixture: {
      source: "fixture",
      liquid: "9500000", yieldBalance: "0", total: "9500000", frozen: false,
      policy: { maxTxAmount: "1000000", dailyLimit: "5000000", reserveFloorBps: 2000 },
      dailySpent: "500000", day: "20000",
    },
  });
  indexer.onEntry = emitEntry;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeServer = () => new Promise((resolve) => server.close(() => resolve()));
});

after(async () => {
  await closeServer();
  db.close();
});

test("integration: provision, ingest fixtures, balances, reconcile, snapshot, SSE", async () => {
  // provision via API with explicit id 42
  const created = await fetch(`${base}/customers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "Ada", customerId: "42" }),
  });
  assert.equal(created.status, 201);
  const customer = (await created.json()) as { id: string; address: string; balanceStroops: string };
  assert.equal(customer.id, "42");
  assert.ok(customer.address.startsWith("W"));
  assert.equal(customer.balanceStroops, "0");

  // duplicate provision conflicts
  const dup = await fetch(`${base}/customers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "Ada again", customerId: "42" }),
  });
  assert.equal(dup.status, 409);

  // SSE stream receives the deposit entry
  const sseRes = await fetch(`${base}/events/stream`);
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  let sseText = "";
  const readUntil = (async () => {
    while (!sseText.includes('"kind":"deposit"')) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += decoder.decode(value);
    }
  })();

  indexer.ingestRpcEvents([
    sacDepositEvent({ txHash: "txapi1", customerId: 42n, amount: 10_000_000n }),
    vaultPayoutEvent({ txHash: "txapi2", customerId: 42n, amount: 500_000n }),
  ]);
  await Promise.race([
    readUntil,
    new Promise((_, reject) => setTimeout(() => reject(new Error("SSE timeout")), 3000)),
  ]);
  assert.ok(sseText.includes("event: entry"));
  await reader.cancel();

  const got = (await (await fetch(`${base}/customers/42`)).json()) as { balanceStroops: string };
  assert.equal(got.balanceStroops, "9500000");

  const entries = (await (await fetch(`${base}/entries?customer=42`)).json()) as {
    entries: { kind: string; amountStroops: string }[];
  };
  assert.deepEqual(entries.entries.map((e) => e.kind), ["deposit", "payout"]);

  const payouts = (await (await fetch(`${base}/entries?kind=payout`)).json()) as {
    entries: unknown[];
  };
  assert.equal(payouts.entries.length, 1);

  // reconcile against fixture total 9,500,000 -> delta 0
  const receipt = (await (await fetch(`${base}/reconcile`)).json()) as {
    delta: string; reconciled: boolean; receiptHash: string; onChainTotalSource: string;
  };
  assert.equal(receipt.delta, "0");
  assert.equal(receipt.reconciled, true);
  assert.equal(receipt.onChainTotalSource, "fixture");
  assert.match(receipt.receiptHash, /^[0-9a-f]{64}$/);

  const off = (await (await fetch(`${base}/reconcile?onChainTotal=9500001`)).json()) as {
    delta: string; reconciled: boolean;
  };
  assert.equal(off.delta, "-1");
  assert.equal(off.reconciled, false);

  const snapshot = (await (await fetch(`${base}/snapshot`)).json()) as {
    source: string; total: string; policy: { reserveFloorBps: number };
  };
  assert.equal(snapshot.source, "fixture");
  assert.equal(snapshot.total, "9500000");
  assert.equal(snapshot.policy.reserveFloorBps, 2000);

  const health = (await (await fetch(`${base}/health`)).json()) as { ok: boolean; entries: number };
  assert.equal(health.ok, true);
  assert.equal(health.entries, 2);

  const missing = await fetch(`${base}/customers/999`);
  assert.equal(missing.status, 404);
});

test("read-only mode disables POST /customers; config defaults loopback", async () => {
  const { configFromEnv } = await import("../src/config.js");
  assert.equal(configFromEnv({}).host, "127.0.0.1");
  assert.equal(configFromEnv({}).readOnly, false);
  assert.equal(configFromEnv({ HOST: "0.0.0.0", READ_ONLY: "true" }).host, "0.0.0.0");
  assert.equal(configFromEnv({ READ_ONLY: "true" }).readOnly, true);
  assert.equal(configFromEnv({ STELLAR_RPC_URL: "https://rpc.example" }).rpcUrl, "https://rpc.example");
  assert.equal(configFromEnv({ STELLAR_RPC_URL: "https://rpc.example", RPC_URL: "https://old.example" }).rpcUrl, "https://rpc.example");

  const roDb = new LedgerDb(":memory:");
  const { server } = createLedgerServer({
    db: roDb, vaultContractId: VAULT, snapshotFixture: null, readOnly: true,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const roBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = await fetch(`${roBase}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Ada", customerId: "42" }),
    });
    assert.equal(post.status, 403);
    const health = await fetch(`${roBase}/health`);
    assert.equal(health.status, 200);
    assert.equal(roDb.listCustomers().length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    roDb.close();
  }
});
