import { buildReconciliationReceipt, deriveCustomerAddress, parseCustomerAddress, verifyReconciliationReceipt } from "@muxvault/cap84-kit";

/** Anchor integration example. Testnet only, unaudited, no keys, no signing.
 * Shows the read/derive/policy-check/reconcile path an anchor or fintech
 * operator runs around MuxVault. Deposits/payouts themselves are signed by
 * the operator's own wallet/HSM in production; this example never holds keys. */
export const PROOF_VAULT = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
export const SANDBOX_VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
export const POLICY = { maxTxStroops: 500_000_000n, dailyLimitStroops: 1_000_000_000n, reserveFloorBps: 2000 } as const;
/** Recorded seed attribution (2026-12-16), labelled recorded, not live. */
export const RECORDED_DEPOSITS = [
  { customerId: 1n, amountStroops: 1_200_000_000n, txHash: "815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543" },
  { customerId: 2n, amountStroops: 800_000_000n, txHash: "362ad9eb82442c17679c890a10eca1f78d7c9980fb874ad9af90ef7c8decf62c" },
] as const;

export function customerDepositAddress(customerId: bigint, vault = SANDBOX_VAULT): string {
  return deriveCustomerAddress(vault, customerId);
}
export function attributeDeposit(wAddress: string) {
  const { baseContractId, customerId } = parseCustomerAddress(wAddress);
  const recorded = RECORDED_DEPOSITS.find((d) => d.customerId === customerId) ?? null;
  return { baseContractId, customerId: customerId.toString(), recordedDeposit: recorded ? { amountStroops: recorded.amountStroops.toString(), txHash: recorded.txHash, source: "recorded-seed-2026-12-16" } : null };
}
export type PayoutCheck = { allowed: boolean; reason: string };
export function checkPayout(input: { amountStroops: bigint; recipientAllowlisted: boolean; liquidStroops: bigint; totalStroops: bigint; dailySpentStroops?: bigint }): PayoutCheck {
  if (input.amountStroops <= 0n) return { allowed: false, reason: "AmountNotPositive #8" };
  if (!input.recipientAllowlisted) return { allowed: false, reason: "RecipientNotAllowlisted #9" };
  if (input.amountStroops > POLICY.maxTxStroops) return { allowed: false, reason: "ExceedsMaxTx #10" };
  if ((input.dailySpentStroops ?? 0n) + input.amountStroops > POLICY.dailyLimitStroops) return { allowed: false, reason: "DailyLimitExceeded" };
  const reserveFloor = (input.totalStroops * BigInt(POLICY.reserveFloorBps)) / 10_000n;
  if (input.liquidStroops - input.amountStroops < reserveFloor) return { allowed: false, reason: "ReserveFloorBreach #12" };
  return { allowed: true, reason: "inside policy; operator signs payout in own wallet/HSM" };
}
export function reconcileExample() {
  const input = {
    vaultContractId: PROOF_VAULT,
    customers: [{ customerId: 1n, balance: 1_100_000_000n }, { customerId: 2n, balance: 800_000_000n }],
    undistributed: 1_810n, onChainTotal: 1_900_001_810n, ledger: 6276436,
  };
  const receipt = buildReconciliationReceipt(input);
  return { receipt, verified: verifyReconciliationReceipt(receipt, input), source: "recorded-seed-2026-12-16" };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const w = customerDepositAddress(42n);
  console.log(JSON.stringify({ network: "testnet", unaudited: true, customer42DepositAddress: w, attribution: attributeDeposit(deriveCustomerAddress(PROOF_VAULT, 1n)), payoutInsidePolicy: checkPayout({ amountStroops: 100_000_000n, recipientAllowlisted: true, liquidStroops: 1_600_000_000n, totalStroops: 1_900_001_810n }), payoutRejected: checkPayout({ amountStroops: 510_000_000n, recipientAllowlisted: true, liquidStroops: 1_600_000_000n, totalStroops: 1_900_001_810n }), reconciliation: reconcileExample() }, null, 2));
}
