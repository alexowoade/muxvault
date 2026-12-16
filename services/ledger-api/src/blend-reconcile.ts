/**
 * Blend mark-to-market (MTM) reconciliation mode.
 *
 * The simulated-yield mode (cap84-kit buildReconciliationReceipt) checks
 * an exact equation because simulated yield is a tracked ledger line.
 * Real Blend yield is not a ledger line: it accrues inside the pool as
 * b_rate growth, so the position must be valued live:
 *
 *   blendValue   = floor(bTokens * bRate / 10^12)   (b_rate scale, V2-PLAN §2)
 *   accruedYield = blendValue - netSuppliedPrincipal (unrealized, in pool)
 *   assets       = liquid + blendValue
 *   liabilities  = customersTotal + unattributed
 *   surplus      = assets - liabilities  (undistributed accrued yield,
 *                    realized + unrealized, assuming none distributed yet;
 *                    distributions raise customersTotal and lower surplus)
 *
 * Invariants checked (solvency, not exact delta):
 *   accruedYield >= -roundingBound
 *   surplus      >= -roundingBound   (assets cover liabilities)
 * where roundingBound = cycles * maxRoundingPerCycleStroops. Supply
 * mints bTokens floor and withdraw of an underlying amount burns ceil,
 * so each sweep/recall cycle can lose a stroop or two to rounding; the
 * per-cycle allowance is capped at 2 stroops by construction (the param
 * is validated 0..2, default 2) so the bound can never be widened to
 * hide a real shortfall. A negative accrued/surplus beyond the bound is
 * a hard failure, reported as such, never absorbed.
 *
 * All amounts are stroops (bigint). bRate is the raw i128 from
 * get_reserve().data.b_rate, scaled by 10^12. This module is pure: the
 * caller reads bTokens/bRate/liquid live and passes them in; nothing
 * here presents saved data as a live reading.
 */

import { reconcileTwoProof, type TwoProofResult } from "@muxvault/cap84-kit";
import type { CashflowTotals } from "./types.js";


export const B_RATE_SCALE = 1_000_000_000_000n; // 10^12
export const MAX_ROUNDING_PER_CYCLE_STROOPS = 2n;

export interface BlendMtmInput {
  /** Sum of customer sub-ledger balances, stroops. */
  customersTotal: bigint;
  /** Stray deposits with no customer attribution, stroops. */
  unattributed?: bigint;
  /** Vault liquid balance (not supplied to Blend), stroops. */
  liquid: bigint;
  /** Adapter bToken balance in the Blend pool (positions.supply[index]). */
  bTokens: bigint;
  /** Live b_rate from get_reserve().data.b_rate, scaled by 10^12. */
  bRate: bigint;
  /** Net-cash-swept cost basis: gross swept minus gross recalled (full
   *  recall cash, incl. realized interest), stroops. MAY BE NEGATIVE
   *  when recall > swept (interest realized back into liquid);
   *  accruedYield = blendValue - netSuppliedPrincipal then correctly
   *  includes that realized yield. Flooring it at 0 would understate
   *  accrued yield and break Proof A's exact delta. */
  netSuppliedPrincipal: bigint;
  /** Completed sweep/recall cycles that could have rounded. */
  cycles?: number;
  /** Rounding allowance per cycle, stroops. Default 2, hard cap 2. */
  maxRoundingPerCycleStroops?: bigint;
}

export interface BlendMtmResult {
  mode: "blend-mark-to-market";
  blendValue: bigint;
  accruedYield: bigint;
  assets: bigint;
  liabilities: bigint;
  /** assets - liabilities: undistributed accrued yield (may be -bound..). */
  surplus: bigint;
  roundingBound: bigint;
  cycles: number;
  /** accruedYield >= 0 exactly. */
  accruedNonNegative: boolean;
  /** accruedYield >= -roundingBound. */
  accruedWithinRounding: boolean;
  /** assets >= liabilities exactly. */
  solvent: boolean;
  /** assets + roundingBound >= liabilities. */
  solventWithinRounding: boolean;
  /** Both within-rounding invariants hold. */
  reconciled: boolean;
}

/** floor(bTokens * bRate / 10^12); both operands must be >= 0. */
export function blendPositionValue(bTokens: bigint, bRate: bigint): bigint {
  if (bTokens < 0n) throw new RangeError(`bTokens must be >= 0, got ${bTokens}`);
  if (bRate <= 0n) throw new RangeError(`bRate must be > 0, got ${bRate}`);
  return (bTokens * bRate) / B_RATE_SCALE;
}

export function reconcileBlendMarkToMarket(input: BlendMtmInput): BlendMtmResult {
  const unattributed = input.unattributed ?? 0n;
  const cycles = input.cycles ?? 0;
  const perCycle = input.maxRoundingPerCycleStroops ?? MAX_ROUNDING_PER_CYCLE_STROOPS;
  if (!Number.isInteger(cycles) || cycles < 0) {
    throw new RangeError(`cycles must be a non-negative integer, got ${cycles}`);
  }
  if (perCycle < 0n || perCycle > MAX_ROUNDING_PER_CYCLE_STROOPS) {
    throw new RangeError(
      `maxRoundingPerCycleStroops must be 0..${MAX_ROUNDING_PER_CYCLE_STROOPS}, got ${perCycle}`,
    );
  }
  // netSuppliedPrincipal is deliberately not in this list: it can be
  // negative after interest is realized (see BlendMtmInput).
  for (const [name, value] of [
    ["customersTotal", input.customersTotal],
    ["unattributed", unattributed],
    ["liquid", input.liquid],
  ] as const) {
    if (value < 0n) throw new RangeError(`${name} must be >= 0, got ${value}`);
  }
  const blendValue = blendPositionValue(input.bTokens, input.bRate);
  const accruedYield = blendValue - input.netSuppliedPrincipal;
  const assets = input.liquid + blendValue;
  const liabilities = input.customersTotal + unattributed;
  const surplus = assets - liabilities;
  const roundingBound = BigInt(cycles) * perCycle;
  const accruedWithinRounding = accruedYield >= -roundingBound;
  const solventWithinRounding = surplus >= -roundingBound;
  return {
    mode: "blend-mark-to-market",
    blendValue,
    accruedYield,
    assets,
    liabilities,
    surplus,
    roundingBound,
    cycles,
    accruedNonNegative: accruedYield >= 0n,
    accruedWithinRounding,
    solvent: surplus >= 0n,
    solventWithinRounding,
    reconciled: accruedWithinRounding && solventWithinRounding,
  };
}

/** JSON-safe view (bigints as decimal strings) for the HTTP API. */
export function blendMtmJson(r: BlendMtmResult): Record<string, unknown> {
  return {
    mode: r.mode,
    blendValue: r.blendValue.toString(),
    accruedYield: r.accruedYield.toString(),
    assets: r.assets.toString(),
    liabilities: r.liabilities.toString(),
    surplus: r.surplus.toString(),
    roundingBound: r.roundingBound.toString(),
    cycles: r.cycles,
    accruedNonNegative: r.accruedNonNegative,
    accruedWithinRounding: r.accruedWithinRounding,
    solvent: r.solvent,
    solventWithinRounding: r.solventWithinRounding,
    reconciled: r.reconciled,
  };
}

// ---------------------------------------------------------------------------
// Two-proof reconciliation wired to the MTM result above.
//
// The pure proof math lives in cap84-kit (reconcileTwoProof) so it can be
// verified offline; this layer only binds it to the same liquid /
// blendValue / liabilities the MTM result already published, so the two
// views can never disagree about surplus. Old MTM fields are unchanged;
// everything two-proof is additive in the API response.
//
// Proof A derives netSweptPrincipal from ledger entries (swept -
// recalled), NOT from the caller-supplied netSuppliedPrincipal the old
// accruedYield field uses. A mismatch between the two is surfaced
// (net_supplied_principal_matches_ledger), never silently trusted:
// either entries are missing (Proof A delta will normally also fail)
// or the caller's cost basis is wrong (accruedYield is then wrong even
// though surplus, which does not use it, is right).
// ---------------------------------------------------------------------------

export type { TwoProofResult };

export interface BlendTwoProof {
  twoProof: TwoProofResult;
  cashflow: CashflowTotals;
  maxWithdrawable: bigint | null;
  /** Caller-supplied netSuppliedPrincipal (old accruedYield input). */
  netSuppliedPrincipalInput: bigint;
  netSuppliedPrincipalMatchesLedger: boolean;
}

export function reconcileBlendTwoProof(args: {
  mtm: BlendMtmResult;
  liquid: bigint;
  maxWithdrawable?: bigint;
  cashflow: CashflowTotals;
  netSuppliedPrincipalInput: bigint;
  cycles?: number;
  maxRoundingPerCycleStroops?: bigint;
}): BlendTwoProof {
  const twoProof = reconcileTwoProof({
    liquid: args.liquid,
    blendMtm: args.mtm.blendValue,
    maxWithdrawable: args.maxWithdrawable,
    deposits: args.cashflow.deposits,
    payouts: args.cashflow.payouts,
    swept: args.cashflow.swept,
    recalled: args.cashflow.recalled,
    unattributed: args.cashflow.unattributed,
    simulatedYield: args.cashflow.simulatedYield,
    liabilities: args.mtm.liabilities,
    cycles: args.cycles,
    maxRoundingPerCycleStroops: args.maxRoundingPerCycleStroops,
  });
  return {
    twoProof,
    cashflow: args.cashflow,
    maxWithdrawable: args.maxWithdrawable ?? null,
    netSuppliedPrincipalInput: args.netSuppliedPrincipalInput,
    netSuppliedPrincipalMatchesLedger:
      args.netSuppliedPrincipalInput === twoProof.proofA.netSweptPrincipal,
  };
}

/** Additive snake_case JSON for /reconcile?mode=blend. Bigints as decimal
 *  strings; coverage/max_withdrawable null when not supplied or when
 *  liabilities <= 0. `k_sweeps` is the dust bound in stroops
 *  (cycles * per-cycle allowance, per-cycle capped at 2), alias of
 *  dust_bound_stroops. */
export function blendTwoProofJson(r: BlendTwoProof): Record<string, unknown> {
  const t = r.twoProof;
  const proofA = {
    cashflow_delta: t.proofA.cashflowDelta.toString(),
    verified: t.proofA.verified,
    liquid: t.proofA.liquid.toString(),
    net_swept_principal: t.proofA.netSweptPrincipal.toString(),
    customer_principal: t.proofA.customerPrincipal.toString(),
    deposits: t.proofA.deposits.toString(),
    payouts: t.proofA.payouts.toString(),
    swept: t.proofA.swept.toString(),
    recalled: t.proofA.recalled.toString(),
    unattributed: t.proofA.unattributed.toString(),
    simulated_yield: t.proofA.simulatedYield.toString(),
    sweep_count: r.cashflow.sweepCount,
    recall_count: r.cashflow.recallCount,
  };
  const proofB = {
    surplus: t.proofB.surplus.toString(),
    liquid: t.proofB.liquid.toString(),
    blend_mtm: t.proofB.blendMtm.toString(),
    liabilities: t.proofB.liabilities.toString(),
    dust_bound_stroops: t.proofB.dustBoundStroops.toString(),
    k_sweeps: t.proofB.dustBoundStroops.toString(),
    cycles: t.proofB.cycles,
    max_rounding_per_cycle_stroops: t.proofB.maxRoundingPerCycleStroops.toString(),
  };
  return {
    classification: t.classification,
    two_proof_verified: t.verified,
    proof_a: proofA,
    proof_b: proofB,
    // Flat aliases of the headline numbers (same values as proof_a/proof_b).
    cashflow_delta: proofA.cashflow_delta,
    net_swept_principal: proofA.net_swept_principal,
    customer_principal: proofA.customer_principal,
    blend_mtm: proofB.blend_mtm,
    dust_bound_stroops: proofB.dust_bound_stroops,
    k_sweeps: proofB.k_sweeps,
    max_withdrawable: r.maxWithdrawable?.toString() ?? null,
    serviceable_assets: t.serviceableAssets?.toString() ?? null,
    serviceable_coverage_bps: t.serviceableCoverageBps?.toString() ?? null,
    net_supplied_principal_ledger: proofA.net_swept_principal,
    net_supplied_principal_matches_ledger: r.netSuppliedPrincipalMatchesLedger,
  };
}
