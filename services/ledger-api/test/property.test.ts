import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { LedgerDb } from "../src/db.js";
import { Indexer, parseOpToId, sacCreditDedupKey } from "../src/indexer.js";
import type { EntryKind } from "../src/types.js";
import { ADAPTER, TOKEN, VAULT, horizonCreditedEffect, sacDepositEvent } from "./fixtures.js";

/** fast-check property tests, fixed seed for reproducibility. */
const SEED = 20261216;

function stroopsToDecimal(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

test("property: sac-credit dedup key + TOID parsing roundtrip", () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: 1n, max: (1n << 63n) - 1n }),
      fc.nat({ max: 999 }),
      fc.nat({ max: 999 }),
      (toid, ordinal, suffix) => {
        assert.equal(sacCreditDedupKey(toid.toString(), ordinal), `sac-credit:${toid}:${ordinal}`);
        // RPC event.id prefix is the op TOID (zero-padded); Horizon
        // paging prefix is TOID + 1, which creditDedupKey subtracts.
        const rpcId = `${toid.toString().padStart(19, "0")}-${suffix.toString().padStart(10, "0")}`;
        const horizonId = `${(toid + 1n).toString().padStart(19, "0")}-${suffix
          .toString()
          .padStart(10, "0")}`;
        assert.equal(parseOpToId(rpcId), toid.toString());
        assert.equal(BigInt(parseOpToId(horizonId)!) - 1n, toid);
        assert.equal(parseOpToId("not-a-toid"), null);
        assert.equal(parseOpToId(null), null);
      },
    ),
    { seed: SEED, numRuns: 100 },
  );
});

test("property: cross-rail dedup TOID+1 - identical credits in one op count once per ordinal", () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: 1n, max: (1n << 62n) - 1n }),
      fc.integer({ min: 1, max: 6 }),
      fc.bigInt({ min: 1n, max: 10n ** 12n }),
      fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }),
      fc.boolean(),
      (toid, count, amount, customerId, horizonFirst) => {
        const db = new LedgerDb(":memory:");
        try {
          const indexer = new Indexer(db, {
            vaultContractId: VAULT,
            tokenContractId: TOKEN,
            adapterContractId: ADAPTER,
          });
          const rpcEvents = Array.from({ length: count }, (_, i) =>
            sacDepositEvent({
              txHash: "txbatch",
              customerId,
              amount,
              id: `${toid.toString().padStart(19, "0")}-${i.toString().padStart(10, "0")}`,
            }),
          );
          const horizonEffects = Array.from({ length: count }, (_, i) =>
            horizonCreditedEffect({
              txHash: "txbatch",
              customerId,
              amountDecimal: stroopsToDecimal(amount),
              // Horizon paging prefix = op TOID + 1; suffix is effect order.
              pagingToken: `${(toid + 1n).toString().padStart(19, "0")}-${(2 * i + 2)
                .toString()
                .padStart(10, "0")}`,
            }),
          );
          const first = horizonFirst
            ? indexer.ingestHorizonEffects(horizonEffects)
            : indexer.ingestRpcEvents(rpcEvents);
          assert.equal(first.inserted.length, count);
          assert.equal(first.duplicates, 0);
          // Same credits on the other rail: every one is a duplicate,
          // including identical (amount, customer) repeats, because the
          // ordinal in sac-credit:{toid}:{ordinal} distinguishes them.
          const second = horizonFirst
            ? indexer.ingestRpcEvents(rpcEvents)
            : indexer.ingestHorizonEffects(horizonEffects);
          assert.equal(second.inserted.length, 0);
          assert.equal(second.duplicates, count);
          assert.equal(db.entryCount(), count);
          assert.equal(db.customerBalance(customerId.toString()), amount * BigInt(count));
          assert.deepEqual(
            db.listEntries().map((e) => e.dedupKey),
            Array.from({ length: count }, (_, i) => sacCreditDedupKey(toid.toString(), i)),
          );
        } finally {
          db.close();
        }
      },
    ),
    { seed: SEED, numRuns: 50 },
  );
});

test("property: cashflowTotals single-snapshot aggregation matches entry sums", () => {
  const kinds: EntryKind[] = ["deposit", "payout", "sweep", "recall", "yield", "unattributed"];
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          kind: fc.constantFrom(...kinds),
          amount: fc.bigInt({ min: 1n, max: 10n ** 18n }),
        }),
        { maxLength: 40 },
      ),
      (entries) => {
        const db = new LedgerDb(":memory:");
        try {
          entries.forEach((entry, i) => {
            db.insertEntry({
              idempotencyKey: `prop:${i}`,
              rail: "rpc",
              kind: entry.kind,
              customerId: entry.kind === "deposit" || entry.kind === "payout" ? 1n : null,
              amountStroops: entry.amount,
              rawEvent: {},
            });
          });
          const sum = (kind: EntryKind) =>
            entries.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount, 0n);
          const count = (kind: EntryKind) => entries.filter((e) => e.kind === kind).length;
          assert.deepEqual(db.cashflowTotals(), {
            deposits: sum("deposit"),
            payouts: sum("payout"),
            swept: sum("sweep"),
            recalled: sum("recall"),
            simulatedYield: sum("yield"),
            unattributed: sum("unattributed"),
            sweepCount: count("sweep"),
            recallCount: count("recall"),
          });
        } finally {
          db.close();
        }
      },
    ),
    { seed: SEED, numRuns: 50 },
  );
});
