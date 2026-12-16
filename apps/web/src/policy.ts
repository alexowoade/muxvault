/**
 * Local policy simulator mirroring omnibus-vault entrypoint checks
 * (contracts/omnibus-vault/src/lib.rs), in the same order, returning the
 * exact VaultError variant names the contract would return.
 * SIMULATED POLICY CHECK only: nothing is submitted on-chain.
 */
export interface PolicyState {
  frozen: boolean;
  liquid: bigint;
  yieldBalance: bigint;
  maxTxAmount: bigint;
  dailyLimit: bigint;
  dailySpent: bigint;
  reserveFloorBps: number;
  allowlisted: boolean;
}

export type PolicyResult =
  | { ok: true; detail: string }
  | { ok: false; error: string; detail: string };

export function simulatePayout(state: PolicyState, amount: bigint): PolicyResult {
  if (state.frozen) return { ok: false, error: "VaultFrozen", detail: "payout blocked while frozen" };
  if (amount <= 0n) return { ok: false, error: "AmountNotPositive", detail: "amount must be > 0" };
  if (!state.allowlisted)
    return { ok: false, error: "RecipientNotAllowlisted", detail: "recipient not on allowlist" };
  if (amount > state.maxTxAmount)
    return { ok: false, error: "ExceedsMaxTx", detail: `amount > maxTxAmount (${state.maxTxAmount})` };
  if (state.dailySpent + amount > state.dailyLimit)
    return { ok: false, error: "ExceedsDailyLimit", detail: "daily outflow limit exceeded" };
  if (state.liquid < amount)
    return { ok: false, error: "InsufficientLiquid", detail: "liquid balance below amount" };
  return { ok: true, detail: "payout would pass policy checks" };
}

export function simulateSweep(state: PolicyState, amount: bigint): PolicyResult {
  if (state.frozen) return { ok: false, error: "VaultFrozen", detail: "sweep blocked while frozen" };
  if (amount <= 0n) return { ok: false, error: "AmountNotPositive", detail: "amount must be > 0" };
  if (amount > state.liquid)
    return { ok: false, error: "InsufficientLiquid", detail: "amount above liquid balance" };
  const total = state.liquid + state.yieldBalance;
  const lhs = (state.liquid - amount) * 10_000n;
  const rhs = total * BigInt(state.reserveFloorBps);
  if (lhs < rhs)
    return {
      ok: false,
      error: "ReserveFloorBreach",
      detail: `(liquid - amount) * 10000 < total * reserveFloorBps (${state.reserveFloorBps})`,
    };
  return { ok: true, detail: "sweep would pass reserve-floor check" };
}

/** Guardian is freeze-only: set_frozen(true) is its sole permitted call. */
export function simulateGuardianFreeze(state: PolicyState): PolicyResult {
  if (state.frozen) return { ok: true, detail: "already frozen; guardian set_frozen(true) is idempotent" };
  return { ok: true, detail: "guardian ML-DSA-65 set_frozen(true) would freeze the vault" };
}
