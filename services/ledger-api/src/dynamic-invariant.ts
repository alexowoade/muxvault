/**
 * Dynamic-invariant E2E logic.
 *
 * The original E2E asserted live state equals the recorded seed state
 * verbatim (snapshot total, per-customer balances, undistributed). That
 * breaks the moment a judge deposits to a customer W address: live
 * totals legitimately move. The dynamic invariant splits the check:
 *
 * 1. Historical seed, verbatim: the RECORDED seed data must still
 *    satisfy its own equation exactly as recorded
 *    (seed customers + seed undistributed - seed snapshot total
 *    == seed delta, and seed liquid + seed yield == seed total).
 *    This proves the recorded history was not rewritten.
 * 2. Live sum invariant: whatever the live state is now,
 *    sum(all live customer balances) + undistributedYield
 *    + unattributed - live on-chain total == expected delta (0).
 *    A judge deposit raises both a customer balance and the on-chain
 *    total by the same amount, so it cannot break this; a missing or
 *    double-counted entry does.
 *
 * Seed customers must still be present in the live set (their balances
 * may have moved); new customer ids are reported, not failed.
 * Pure function: e2e-readonly.ts feeds it recorded + live reads and
 * prints the checks; unit tests feed it synthetic judge deposits.
 */

export interface HistoricalSeed {
  customerBalances: { id: string; balanceStroops: bigint }[];
  undistributedStroops: bigint;
  deltaStroops: bigint;
  snapshot: { liquid: bigint; yieldBalance: bigint; total: bigint };
}

export interface LiveState {
  /** All live customer balances, incl. ids discovered from entries. */
  customers: { customerId: bigint; balance: bigint }[];
  undistributedYield: bigint;
  unattributed: bigint;
  onChainTotal: bigint;
  /** Live liquid/yield split, if read; checked liquid+yield == total. */
  liquid?: bigint;
  yieldBalance?: bigint;
}

export interface InvariantCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface DynamicInvariantResult {
  ok: boolean;
  checks: InvariantCheck[];
  historical: {
    customersTotal: bigint;
    /** seed customers + undistributed - seed total; must == recorded delta. */
    computedDelta: bigint;
    recordedDelta: bigint;
    verbatim: boolean;
  };
  live: {
    customersTotal: bigint;
    customerCount: number;
    /** live sum + yield + unattributed - on-chain total. */
    delta: bigint;
    expectedDelta: bigint;
  };
  /** Live customer ids not in the recorded seed (e.g. judge deposits). */
  newCustomerIds: string[];
  /** Seed customers whose live balance differs from the recorded seed. */
  changedSeedCustomers: { id: string; seedBalance: bigint; liveBalance: bigint }[];
  /** Net live-minus-seed across seed customers + new customers' balances.
   *  Informational only: deposits minus payouts since the seed. */
  netChangeVsSeed: bigint;
}

export function evaluateDynamicInvariant(input: {
  historicalSeed: HistoricalSeed;
  live: LiveState;
  /** Expected live delta, stroops. Default 0. */
  expectedLiveDelta?: bigint;
}): DynamicInvariantResult {
  const { historicalSeed: seed, live } = input;
  const expectedLiveDelta = input.expectedLiveDelta ?? 0n;
  const checks: InvariantCheck[] = [];

  // ---- 1. Historical seed verbatim ----
  const seedCustomersTotal = seed.customerBalances.reduce((s, c) => s + c.balanceStroops, 0n);
  const computedDelta = seedCustomersTotal + seed.undistributedStroops - seed.snapshot.total;
  const seedSplitOk = seed.snapshot.liquid + seed.snapshot.yieldBalance === seed.snapshot.total;
  const verbatim = computedDelta === seed.deltaStroops && seedSplitOk;
  checks.push({
    label: "historical seed verbatim",
    ok: verbatim,
    detail:
      `seed customers ${seedCustomersTotal} + undistributed ${seed.undistributedStroops} ` +
      `- seed total ${seed.snapshot.total} = ${computedDelta} (recorded delta ${seed.deltaStroops}); ` +
      `seed liquid+yield ${seed.snapshot.liquid + seed.snapshot.yieldBalance} vs total ${seed.snapshot.total}`,
  });

  // ---- 2. Live sum invariant ----
  const liveById = new Map<string, bigint>();
  for (const c of live.customers) {
    const key = c.customerId.toString();
    if (liveById.has(key)) throw new Error(`duplicate live customerId: ${key}`);
    liveById.set(key, c.balance);
  }
  const liveCustomersTotal = live.customers.reduce((s, c) => s + c.balance, 0n);
  const liveDelta =
    liveCustomersTotal + live.undistributedYield + live.unattributed - live.onChainTotal;
  checks.push({
    label: "live sum invariant",
    ok: liveDelta === expectedLiveDelta,
    detail:
      `customers ${liveCustomersTotal} (${live.customers.length} ids) + undistributedYield ` +
      `${live.undistributedYield} + unattributed ${live.unattributed} - on-chain total ` +
      `${live.onChainTotal} = ${liveDelta} stroops (expected ${expectedLiveDelta})`,
  });
  if (live.liquid !== undefined && live.yieldBalance !== undefined) {
    checks.push({
      label: "live snapshot split",
      ok: live.liquid + live.yieldBalance === live.onChainTotal,
      detail: `liquid ${live.liquid} + yield ${live.yieldBalance} vs total ${live.onChainTotal}`,
    });
  }

  // ---- Seed presence + movement report (never a failure by itself) ----
  const seedIds = new Set(seed.customerBalances.map((c) => c.id));
  const missingSeed = seed.customerBalances.filter((c) => !liveById.has(c.id));
  checks.push({
    label: "seed customers present live",
    ok: missingSeed.length === 0,
    detail:
      missingSeed.length === 0
        ? `all ${seed.customerBalances.length} seed customers in live set`
        : `missing live: ${missingSeed.map((c) => c.id).join(",")}`,
  });
  const newCustomerIds = [...liveById.keys()].filter((id) => !seedIds.has(id));
  const changedSeedCustomers = seed.customerBalances
    .filter((c) => liveById.has(c.id) && liveById.get(c.id) !== c.balanceStroops)
    .map((c) => ({ id: c.id, seedBalance: c.balanceStroops, liveBalance: liveById.get(c.id)! }));
  const netChangeVsSeed = liveCustomersTotal - seedCustomersTotal;
  checks.push({
    label: "post-seed movement accounted",
    ok: true,
    detail:
      `new customer ids [${newCustomerIds.join(",") || "none"}], ` +
      `changed seed customers [${changedSeedCustomers.map((c) => c.id).join(",") || "none"}], ` +
      `net customer change vs seed ${netChangeVsSeed} stroops (judge deposits move both sides)`,
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
    historical: {
      customersTotal: seedCustomersTotal,
      computedDelta,
      recordedDelta: seed.deltaStroops,
      verbatim,
    },
    live: {
      customersTotal: liveCustomersTotal,
      customerCount: live.customers.length,
      delta: liveDelta,
      expectedDelta: expectedLiveDelta,
    },
    newCustomerIds,
    changedSeedCustomers,
    netChangeVsSeed,
  };
}
