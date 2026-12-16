import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCustomerAddress } from "@muxvault/cap84-kit";
import { loadConfig, DEFAULT_VAULT_CONTRACT_ID } from "../src/config.js";
import { X402Gateway } from "../src/gateway.js";
import { LedgerApiIndexer, MockIndexer, RpcEventIndexer } from "../src/indexer.js";
import { createGatewayServer } from "../src/server.js";
import type { AddressInfo } from "node:net";

function testConfig(overrides: Record<string, unknown> = {}) {
  return {
    ...loadConfig({} as NodeJS.ProcessEnv),
    priceStroops: 100_000n,
    customerIdBase: 9_000_000n,
    challengeTtlMs: 60_000,
    ...overrides,
  };
}

async function withServer(
  indexer: MockIndexer,
  fn: (base: string) => Promise<void>,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const { server } = createGatewayServer(testConfig(overrides), indexer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

test("402 challenge carries a CAP-84 W address that parses back to vault + customer id", async () => {
  await withServer(new MockIndexer(), async (base) => {
    const res = await fetch(`${base}/resource/market-brief`);
    assert.equal(res.status, 402);
    assert.ok(res.headers.get("payment-required"), "PAYMENT-REQUIRED header present");
    const body = (await res.json()) as any;
    assert.equal(body.network, "stellar:testnet");
    assert.equal(body.testnetOnly, true);
    assert.equal(body.indexerSource, "mocked");
    assert.match(body.indexerNote, /MOCKED/);
    const accept = body.accepts[0];
    assert.equal(accept.amount, "100000");
    assert.match(accept.payTo, /^W/);
    const parsed = parseCustomerAddress(accept.payTo);
    assert.equal(parsed.baseContractId, DEFAULT_VAULT_CONTRACT_ID);
    assert.equal(parsed.customerId, 9_000_000n);
    assert.equal(body.challenge.customerId, "9000000");
    assert.equal(accept.extra.blendUsdcTestnet, "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU");
  });
});

test("each challenge allocates a fresh customer id / W address", () => {
  const gateway = new X402Gateway(testConfig(), new MockIndexer());
  const a = gateway.issueChallenge("market-brief").challenge;
  const b = gateway.issueChallenge("market-brief").challenge;
  assert.equal(b.customerId, a.customerId + 1n);
  assert.notEqual(a.payTo, b.payTo);
});

test("unlock without credit stays 402 with shortfall, labelled mocked", async () => {
  await withServer(new MockIndexer(), async (base) => {
    const required = (await (await fetch(`${base}/resource/market-brief`)).json()) as any;
    const res = await fetch(`${base}/resource/market-brief/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: required.challenge.challengeId }),
    });
    assert.equal(res.status, 402);
    const body = (await res.json()) as any;
    assert.equal(body.reason, "unknown-customer");
    assert.equal(body.shortfallStroops, "100000");
    assert.equal(body.indexerSource, "mocked");
    assert.ok(body.paymentRequired.challenge.payTo.startsWith("W"));
  });
});

test("metered unlock consumes credit per unlock until exhausted", async () => {
  const indexer = new MockIndexer();
  await withServer(indexer, async (base) => {
    const required = (await (await fetch(`${base}/resource/market-brief`)).json()) as any;
    indexer.credit(BigInt(required.challenge.customerId), 250_000n);
    const unlock = () =>
      fetch(`${base}/resource/market-brief/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: required.challenge.challengeId }),
      });
    const first = await unlock();
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as any;
    assert.equal(firstBody.receipt.remainingStroops, "150000");
    assert.equal(firstBody.receipt.unlockCount, 1);
    assert.equal(firstBody.receipt.indexerSource, "mocked");
    assert.match(firstBody.receipt.indexerDetail, /MOCKED/);
    assert.equal((await unlock()).status, 200);
    const third = await unlock();
    assert.equal(third.status, 402);
    const thirdBody = (await third.json()) as any;
    assert.equal(thirdBody.reason, "insufficient-credit");
    assert.equal(thirdBody.shortfallStroops, "50000");
  });
});

test("idempotency key replays receipt without double-charging", async () => {
  const indexer = new MockIndexer();
  await withServer(indexer, async (base) => {
    const required = (await (await fetch(`${base}/resource/market-brief`)).json()) as any;
    indexer.credit(BigInt(required.challenge.customerId), 100_000n);
    const unlock = () =>
      fetch(`${base}/resource/market-brief/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "retry-1" },
        body: JSON.stringify({ challengeId: required.challenge.challengeId }),
      });
    assert.equal((await unlock()).status, 200);
    const replay = await unlock();
    assert.equal(replay.status, 200);
    const body = (await replay.json()) as any;
    assert.equal(body.receipt.replayed, true);
    assert.equal(body.receipt.unlockCount, 1);
  });
});

test("unknown and expired challenges are rejected distinctly", async () => {
  const indexer = new MockIndexer();
  let now = 1_000_000;
  const gateway = new X402Gateway(testConfig({ challengeTtlMs: 1000 }), indexer, () => now);
  const { challenge } = gateway.issueChallenge("market-brief");
  indexer.credit(challenge.customerId, 1_000_000n);
  assert.deepEqual(await gateway.unlock("market-brief", "nope"), {
    status: 404,
    reason: "unknown-challenge",
  });
  assert.deepEqual(await gateway.unlock("other-resource", challenge.challengeId), {
    status: 404,
    reason: "unknown-challenge",
  });
  now += 2000;
  assert.deepEqual(await gateway.unlock("market-brief", challenge.challengeId), {
    status: 410,
    reason: "expired-challenge",
  });
});

test("health labels mocked vs live indexer honestly", async () => {
  await withServer(new MockIndexer(), async (base) => {
    const body = (await (await fetch(`${base}/health`)).json()) as any;
    assert.equal(body.indexerSource, "mocked");
    assert.match(body.indexerNote, /MOCKED/);
    assert.equal(body.testnetOnly, true);
  });
});

test("LedgerApiIndexer reads live balance and maps 404 to unknown", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string) => {
    calls.push(url);
    if (url.endsWith("/customers/42")) {
      return { status: 200, ok: true, json: async () => ({ balanceStroops: "123456" }) };
    }
    return { status: 404, ok: false, json: async () => ({ error: "customer not found" }) };
  }) as unknown as typeof fetch;
  const indexer = new LedgerApiIndexer("http://127.0.0.1:8787", fakeFetch);
  const hit = await indexer.getCredit(42n);
  assert.equal(hit?.creditedStroops, 123456n);
  assert.equal(hit?.source, "live-ledger-api");
  assert.equal(await indexer.getCredit(43n), null);
  assert.deepEqual(calls, [
    "http://127.0.0.1:8787/customers/42",
    "http://127.0.0.1:8787/customers/43",
  ]);
});

test("config rejects non-mock/ledger-api indexer modes and zero price", () => {
  assert.throws(() => loadConfig({ X402_INDEXER_MODE: "mainnet" } as NodeJS.ProcessEnv), /X402_INDEXER_MODE/);
  assert.throws(() => loadConfig({ X402_PRICE_STROOPS: "0" } as NodeJS.ProcessEnv), /> 0/);
});


// --- RpcEventIndexer (live-rpc-events): synthetic SAC events, no network ---
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { DEFAULT_TOKEN_CONTRACT_ID } from "../src/config.js";

function sacEvent(from: string, to: string, amount: bigint, muxedId: bigint | null) {
  const topics = [
    nativeToScVal("transfer", { type: "symbol" }),
    new Address(from).toScVal(),
    new Address(to).toScVal(),
  ];
  const value = muxedId === null
    ? nativeToScVal(amount, { type: "i128" })
    : xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: nativeToScVal("amount", { type: "symbol" }), val: nativeToScVal(amount, { type: "i128" }) }),
        new xdr.ScMapEntry({ key: nativeToScVal("to_muxed_id", { type: "symbol" }), val: nativeToScVal(muxedId, { type: "u64" }) }),
      ]);
  return { topic: topics, value, contractId: DEFAULT_TOKEN_CONTRACT_ID, ledger: 1, txHash: "synthetic" };
}

test("RpcEventIndexer sums only deposits with matching to_muxed_id to the vault", async () => {
  const payer = "GAAKPZ6HAJ6IUP5DGHNZGRKVVEZTJWM6JCS33RIRAJDHXGQ7HYHMZB2P";
  const events = [
    sacEvent(payer, DEFAULT_VAULT_CONTRACT_ID, 200_000n, 9_000_001n), // match
    sacEvent(payer, DEFAULT_VAULT_CONTRACT_ID, 50_000n, 9_000_002n), // other customer
    sacEvent(payer, DEFAULT_VAULT_CONTRACT_ID, 70_000n, null), // unattributed
    sacEvent(DEFAULT_VAULT_CONTRACT_ID, payer, 10_000n, 9_000_001n), // payout, not deposit
    { topic: [nativeToScVal("mint", { type: "symbol" })], value: nativeToScVal(1n, { type: "i128" }) }, // foreign shape
  ];
  const indexer = new RpcEventIndexer({
    rpcUrl: "https://soroban-testnet.stellar.org",
    tokenContractId: DEFAULT_TOKEN_CONTRACT_ID,
    vaultContractId: DEFAULT_VAULT_CONTRACT_ID,
    startLedger: 1,
    fetchEvents: async () => events as any,
  });
  const credit = await indexer.getCredit(9_000_001n);
  assert.equal(indexer.source, "live-rpc-events");
  assert.equal(credit?.creditedStroops, 200_000n);
  assert.match(credit!.detail, /live RPC SAC-event scan/);
  const none = await indexer.getCredit(9_999_999n);
  assert.equal(none?.creditedStroops, 0n); // scanned, nothing landed: 0, not null
});

test("rpc-events mode requires a start ledger", () => {
  assert.throws(
    () => loadConfig({ X402_INDEXER_MODE: "rpc-events" } as NodeJS.ProcessEnv),
    /X402_START_LEDGER/,
  );
  const cfg = loadConfig({ X402_INDEXER_MODE: "rpc-events", X402_START_LEDGER: "6276400" } as NodeJS.ProcessEnv);
  assert.equal(cfg.indexerMode, "rpc-events");
  assert.equal(cfg.startLedger, 6276400);
});
