import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, type CliIo } from "../src/cli.js";
import { buildInclusionProof } from "../src/merkle.js";
import { auditReconciliationReceipt, buildReconciliationReceipt } from "../src/reconcile.js";

const VAULT = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
const CUSTOMERS = [
  { customerId: 1n, balance: 1_100_000_000n },
  { customerId: 2n, balance: 800_000_000n },
];

function harness(files: Record<string, string>, fetchFn?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
    readFile: (path) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT ${path}`);
      return content;
    },
    ...(fetchFn ? { fetch: fetchFn } : {}),
  };
  return { io, out, err };
}

test("cli verify-proof: kit, snake_case and wrapper shapes; tamper exit 1; usage exit 2", async () => {
  const proof = buildInclusionProof(VAULT, CUSTOMERS, 1n);
  const snake = {
    ledger_seq: 6276436,
    vault: proof.vault,
    on_chain_total: "1900001810",
    merkle_root: proof.merkleRoot,
    customer: proof.customer,
    balance: proof.balance,
    siblings: proof.siblings,
    leaf_index: proof.leafIndex,
    leaf_count: proof.leafCount,
  };
  const files = {
    "kit.json": JSON.stringify(proof),
    "snake.json": JSON.stringify(snake),
    "wrapped.json": JSON.stringify({ label: "recorded seed data", proof: snake }),
    "tampered.json": JSON.stringify({ ...snake, balance: "1100000001" }),
    "garbage.json": "not json",
  };
  for (const name of ["kit.json", "snake.json", "wrapped.json"]) {
    const h = harness(files);
    assert.equal(await runCli(["verify-proof", name], h.io), 0, name);
    assert.equal(JSON.parse(h.out[0]!).valid, true);
  }
  const tampered = harness(files);
  assert.equal(await runCli(["verify-proof", "tampered.json"], tampered.io), 1);
  assert.equal(JSON.parse(tampered.out[0]!).valid, false);
  assert.equal(await runCli(["verify-proof", "garbage.json"], harness(files).io), 1);
  assert.equal(await runCli(["verify-proof", "missing.json"], harness(files).io), 1);
  assert.equal(await runCli(["verify-proof"], harness(files).io), 2);
  assert.equal(await runCli(["verify-proof", "a", "b"], harness(files).io), 2);
});

test("cli verify-receipt: honest receipt exit 0, forged totals/hash exit 1", async () => {
  const receipt = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: CUSTOMERS,
    undistributedYield: 1810n,
    unattributed: 0n,
    onChainTotal: 1_900_001_810n,
  });
  // Forgery 1: embedded totals/delta edited, hash left stale.
  const forgedTotals = { ...receipt, customersTotal: "1", delta: "0", reconciled: true };
  // Forgery 2: canonical JSON edited AND receiptHash recomputed over the
  // forgery, so the hash is self-consistent; arithmetic must still fail.
  const canonical = JSON.parse(receipt.canonicalJson) as Record<string, unknown>;
  canonical.customersTotal = "1900000001";
  canonical.delta = "1";
  const forgedCanonicalJson = JSON.stringify(canonical);
  const forgedHash = {
    ...receipt,
    customersTotal: "1900000001",
    delta: "1",
    canonicalJson: forgedCanonicalJson,
    receiptHash: createHash("sha256").update(forgedCanonicalJson).digest("hex"),
  };
  // Forgery 3: customer balance inflated inside canonical + hash redone;
  // root/delta recomputation must catch it.
  const canonical3 = JSON.parse(receipt.canonicalJson) as {
    customers: { customerId: string; balance: string }[];
  };
  canonical3.customers[0]!.balance = "1200000000";
  const forged3Json = JSON.stringify(canonical3);
  const forgedBalance = {
    ...receipt,
    canonicalJson: forged3Json,
    receiptHash: createHash("sha256").update(forged3Json).digest("hex"),
  };
  // Authentic but unreconciled: valid arithmetic, delta != 0 -> exit 1.
  const unreconciled = buildReconciliationReceipt({
    vaultContractId: VAULT,
    customers: CUSTOMERS,
    onChainTotal: 1_899_999_999n,
  });
  const files = {
    "ok.json": JSON.stringify(receipt),
    "wrapped.json": JSON.stringify({ label: "recorded seed data", receipt }),
    "forged-totals.json": JSON.stringify(forgedTotals),
    "forged-hash.json": JSON.stringify(forgedHash),
    "forged-balance.json": JSON.stringify(forgedBalance),
    "unreconciled.json": JSON.stringify(unreconciled),
  };
  for (const name of ["ok.json", "wrapped.json"]) {
    const h = harness(files);
    assert.equal(await runCli(["verify-receipt", name], h.io), 0, name);
    const body = JSON.parse(h.out[0]!);
    assert.equal(body.valid, true);
    assert.equal(body.reconciled, true);
    assert.deepEqual(body.mismatches, []);
  }
  for (const name of ["forged-totals.json", "forged-hash.json", "forged-balance.json"]) {
    const h = harness(files);
    assert.equal(await runCli(["verify-receipt", name], h.io), 1, name);
    const body = JSON.parse(h.out[0]!);
    assert.equal(body.valid, false, name);
    assert.ok(body.mismatches.length > 0, name);
  }
  const un = harness(files);
  assert.equal(await runCli(["verify-receipt", "unreconciled.json"], un.io), 1);
  const unBody = JSON.parse(un.out[0]!);
  assert.equal(unBody.valid, true);
  assert.equal(unBody.reconciled, false);
  assert.equal(await runCli(["verify-receipt"], harness(files).io), 2);
  // Audit function directly: garbage shapes never throw.
  assert.equal(auditReconciliationReceipt(null).valid, false);
  assert.equal(auditReconciliationReceipt({ canonicalJson: "{" }).valid, false);
  assert.equal(auditReconciliationReceipt(receipt).valid, true);
});

test("recorded sample proof/receipt files verify via CLI readFile path", async () => {
  const deployments = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "deployments");
  const files = {
    "sample-proof-customer1.json": readFileSync(join(deployments, "sample-proof-customer1.json"), "utf8"),
    "sample-receipt.json": readFileSync(join(deployments, "sample-receipt.json"), "utf8"),
  };
  assert.match(files["sample-proof-customer1.json"], /recorded seed data/);
  assert.match(files["sample-receipt.json"], /recorded seed data/);
  assert.equal(await runCli(["verify-proof", "sample-proof-customer1.json"], harness(files).io), 0);
  assert.equal(await runCli(["verify-receipt", "sample-receipt.json"], harness(files).io), 0);
});

test("cli inspect-tx: injected Horizon fetch, testnet default, mainnet read-only flag", async () => {
  const hash = "815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543";
  const urls: string[] = [];
  const fetchFn = (async (url: string) => {
    urls.push(String(url));
    if (String(url).endsWith("/operations?limit=200")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          _embedded: {
            records: [{ type: "invoke_host_function", function: "HostFunctionTypeInvokeContract", junk: 1 }],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        hash,
        successful: true,
        ledger: 6276423,
        created_at: "2026-12-16T07:23:00Z",
        source_account: "GBU3X5I4AO4FVO55LDJ2GOSJCIQRVSRRMLKBDXWFHRE2WBZS25F2TK7B",
        operation_count: 1,
        fee_charged: "12345",
        memo_type: "none",
      }),
    };
  }) as unknown as typeof fetch;

  const h = harness({}, fetchFn);
  assert.equal(await runCli(["inspect-tx", hash], h.io), 0);
  const body = JSON.parse(h.out[0]!);
  assert.equal(body.network, "testnet");
  assert.equal(body.successful, true);
  assert.equal(body.ledger, 6276423);
  assert.equal(body.operations[0].type, "invoke_host_function");
  assert.equal(body.operations[0].junk, undefined);
  assert.ok(urls[0]!.startsWith("https://horizon-testnet.stellar.org/transactions/"));

  urls.length = 0;
  const main = harness({}, fetchFn);
  assert.equal(await runCli(["inspect-tx", hash, "--network", "mainnet"], main.io), 0);
  assert.equal(JSON.parse(main.out[0]!).network, "mainnet");
  assert.ok(urls[0]!.startsWith("https://horizon.stellar.org/transactions/"));

  assert.equal(await runCli(["inspect-tx", hash, "--network", "futurenet"], harness({}, fetchFn).io), 2);
  assert.equal(await runCli(["inspect-tx", "xyz"], harness({}, fetchFn).io), 1);
  assert.equal(await runCli(["inspect-tx"], harness({}, fetchFn).io), 2);
  assert.equal(await runCli(["inspect-tx", hash, "--bogus"], harness({}, fetchFn).io), 2);

  const notFound = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
  assert.equal(await runCli(["inspect-tx", hash], harness({}, notFound).io), 1);
});
