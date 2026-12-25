/**
 * Live policy red-team via simulateTransaction RPC (Stellar testnet).
 *
 * Unlike the local SIMULATED POLICY CHECK mirror in ../policy.ts, these
 * cases are simulated by the real Soroban host against the deployed
 * vault: unsigned, auth-recording mode, nothing signed, nothing
 * submitted, no state change (same method as
 * scripts/policy-rejection-proofs.ts). Amounts are derived from the
 * live policy()/snapshot() reads so the cases stay valid if policy
 * changes; preconditions (allowlist membership, liquid > 0, not frozen)
 * are checked live and reported as "inconclusive" instead of faking a
 * pass.
 *
 * Four live-provable VaultError rejections: ExceedsMaxTx #10,
 * RecipientNotAllowlisted #9, ReserveFloorBreach #12,
 * AmountNotPositive #8. VaultFrozen #7 is NOT live-triggerable from a
 * browser without actually freezing the vault (guardian/admin only),
 * which this UI refuses to do; its recorded proof is in
 * deployments/policy-proofs.json / AGENTS.md. That is stated in the UI.
 */
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { SIM_SOURCE_ACCOUNT, type SandboxConfig } from "./config.js";

export const VAULT_ERROR_NAMES: Record<number, string> = {
  1: "UnauthorizedFunction",
  2: "UnauthorizedContract",
  3: "UnauthorizedContext",
  4: "EmptyAuthContext",
  5: "SignerExpired",
  6: "InvalidSignatureLength",
  7: "VaultFrozen",
  8: "AmountNotPositive",
  9: "RecipientNotAllowlisted",
  10: "ExceedsMaxTx",
  11: "ExceedsDailyLimit",
  12: "ReserveFloorBreach",
  13: "InsufficientLiquid",
  14: "InvalidPolicy",
  15: "Overflow",
};

export interface LiveVaultState {
  frozen: boolean;
  liquid: bigint;
  yieldBalance: bigint;
  total: bigint;
  maxTxAmount: bigint;
  dailyLimit: bigint;
  reserveFloorBps: number;
  recipientAllowlisted: boolean;
  adapterAllowlisted: boolean;
  latestLedger: number;
}

export interface RedTeamCase {
  id: string;
  title: string;
  fn: "payout" | "sweep_to_yield";
  args: xdr.ScVal[];
  expectedCode: number;
  detail: string;
  /** Non-null when a live precondition makes the case unprovable now. */
  inconclusiveReason: string | null;
}

export interface RedTeamResult {
  id: string;
  title: string;
  expectedCode: number;
  expectedError: string;
  detail: string;
  status: "matched" | "mismatched" | "inconclusive" | "rpc-error";
  simulationError: string | null;
  observedCode: number | null;
  observedError: string | null;
  latestLedger: number | null;
  submitted: false;
}

const u64 = (v: bigint): xdr.ScVal => nativeToScVal(v, { type: "u64" });
const i128 = (v: bigint): xdr.ScVal => nativeToScVal(v, { type: "i128" });
const addr = (a: string): xdr.ScVal => new Address(a).toScVal();

/** Pure case construction from live state (unit-tested with fixtures). */
export function buildRedTeamCases(state: LiveVaultState, adapterContractId: string, allowlistedRecipient: string): RedTeamCase[] {
  const frozenNote = state.frozen
    ? "vault is currently frozen, so VaultFrozen #7 fires before this check"
    : null;
  return [
    {
      id: "exceeds-max-tx",
      title: "over-cap payout",
      fn: "payout",
      args: [u64(1n), addr(allowlistedRecipient), i128(state.maxTxAmount + 1n)],
      expectedCode: 10,
      detail: `payout maxTxAmount+1 (${state.maxTxAmount + 1n} stroops) to allowlisted recipient`,
      inconclusiveReason:
        frozenNote ??
        (state.recipientAllowlisted
          ? null
          : "seed recipient is no longer allowlisted, so #9 would fire first"),
    },
    {
      id: "recipient-not-allowlisted",
      title: "unlisted recipient",
      fn: "payout",
      args: [u64(1n), addr(adapterContractId), i128(1_000_000n)],
      expectedCode: 9,
      detail: "payout 0.1 token units to the yield adapter address (not allowlisted)",
      inconclusiveReason:
        frozenNote ??
        (state.adapterAllowlisted ? "adapter address is allowlisted now, so #9 will not fire" : null),
    },
    {
      id: "reserve-floor-breach",
      title: "reserve-floor breach",
      fn: "sweep_to_yield",
      args: [i128(state.liquid)],
      expectedCode: 12,
      detail: `sweep full liquid balance (${state.liquid} stroops), reserve floor ${state.reserveFloorBps} bps of total ${state.total}`,
      inconclusiveReason:
        frozenNote ??
        (state.liquid <= 0n
          ? "liquid balance is 0, sweep would hit AmountNotPositive first"
          : state.reserveFloorBps <= 0
            ? "reserve floor is 0 bps, sweeping all liquid is allowed"
            : null),
    },
    {
      id: "amount-not-positive",
      title: "zero payout",
      fn: "payout",
      args: [u64(1n), addr(allowlistedRecipient), i128(0n)],
      expectedCode: 8,
      detail: "payout of 0 stroops",
      inconclusiveReason: frozenNote,
    },
  ];
}

/** Extract Error(Contract, #N) from a simulation error string. */
export function parseContractErrorCode(error: string | null): number | null {
  if (!error) return null;
  const match = /Error\(Contract, #(\d+)\)/.exec(error);
  return match ? Number(match[1]) : null;
}

export function evaluateCase(
  testCase: RedTeamCase,
  simulationError: string | null,
  latestLedger: number | null,
): RedTeamResult {
  const observedCode = parseContractErrorCode(simulationError);
  const base = {
    id: testCase.id,
    title: testCase.title,
    expectedCode: testCase.expectedCode,
    expectedError: VAULT_ERROR_NAMES[testCase.expectedCode] ?? `#${testCase.expectedCode}`,
    detail: testCase.detail,
    simulationError,
    observedCode,
    observedError: observedCode !== null ? (VAULT_ERROR_NAMES[observedCode] ?? `#${observedCode}`) : null,
    latestLedger,
    submitted: false as const,
  };
  if (testCase.inconclusiveReason) {
    return { ...base, status: "inconclusive", detail: `${testCase.detail} — inconclusive: ${testCase.inconclusiveReason}` };
  }
  return { ...base, status: observedCode === testCase.expectedCode ? "matched" : "mismatched" };
}

function buildInvokeTx(source: Account, contractId: string, fn: string, args: xdr.ScVal[]): Transaction {
  return new TransactionBuilder(source, { fee: "100000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fn, args }))
    .setTimeout(60)
    .build();
}

async function simulateRead(
  server: rpc.Server,
  source: Account,
  contractId: string,
  fn: string,
  args: xdr.ScVal[] = [],
): Promise<{ value: unknown; latestLedger: number }> {
  const sim = await server.simulateTransaction(buildInvokeTx(source, contractId, fn, args));
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${fn} simulation failed: ${sim.error}`);
  }
  const retval = sim.result?.retval;
  if (!retval) throw new Error(`${fn} simulation returned no value`);
  return { value: scValToNative(retval), latestLedger: sim.latestLedger };
}

function asBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  throw new Error(`snapshot field ${field} was not an integer: ${String(value)}`);
}

/** Live snapshot read only (simulateTransaction, nothing submitted). */
export async function readLiveVaultSnapshot(config: SandboxConfig): Promise<Pick<LiveVaultState,"frozen"|"liquid"|"yieldBalance"|"total"|"latestLedger">> {
  const server = new rpc.Server(config.rpcUrl);
  // Simulation ignores the sequence number, so no account lookup is needed.
  const source = new Account(SIM_SOURCE_ACCOUNT, "0");
  const read = await simulateRead(server, source, config.vaultContractId, "snapshot");
  const snap = read.value as Record<string, unknown>;
  return { frozen: Boolean(snap.frozen), liquid: asBigInt(snap.liquid,"liquid"), yieldBalance: asBigInt(snap.yield_balance,"yield_balance"), total: asBigInt(snap.total,"total"), latestLedger: read.latestLedger };
}

/** Read live vault state, then simulate the four rejection cases.
 *  Throws only on RPC/read failure; per-case outcomes are results. */
export async function runLiveRedTeam(config: SandboxConfig, allowlistedRecipient: string): Promise<{
  state: LiveVaultState;
  results: RedTeamResult[];
}> {
  const server = new rpc.Server(config.rpcUrl);
  // Simulation ignores the sequence number, so no account lookup is needed.
  const source = new Account(SIM_SOURCE_ACCOUNT, "0");

  const snapshotRead = await simulateRead(server, source, config.vaultContractId, "snapshot");
  const snap = snapshotRead.value as Record<string, unknown>;
  const policy = snap.policy as Record<string, unknown>;
  const recipientRead = await simulateRead(server, source, config.vaultContractId, "is_allowlisted", [
    addr(allowlistedRecipient),
  ]);
  const adapterRead = await simulateRead(server, source, config.vaultContractId, "is_allowlisted", [
    addr(config.adapterContractId),
  ]);
  const state: LiveVaultState = {
    frozen: Boolean(snap.frozen),
    liquid: asBigInt(snap.liquid, "liquid"),
    yieldBalance: asBigInt(snap.yield_balance, "yield_balance"),
    total: asBigInt(snap.total, "total"),
    maxTxAmount: asBigInt(policy.max_tx_amount, "policy.max_tx_amount"),
    dailyLimit: asBigInt(policy.daily_limit, "policy.daily_limit"),
    reserveFloorBps: Number(policy.reserve_floor_bps),
    recipientAllowlisted: Boolean(recipientRead.value),
    adapterAllowlisted: Boolean(adapterRead.value),
    latestLedger: snapshotRead.latestLedger,
  };

  const results: RedTeamResult[] = [];
  for (const testCase of buildRedTeamCases(state, config.adapterContractId, allowlistedRecipient)) {
    if (testCase.inconclusiveReason) {
      results.push(evaluateCase(testCase, null, state.latestLedger));
      continue;
    }
    try {
      const tx = buildInvokeTx(source, config.vaultContractId, testCase.fn, testCase.args);
      const sim = await server.simulateTransaction(tx);
      const error = rpc.Api.isSimulationError(sim) ? sim.error : null;
      results.push(evaluateCase(testCase, error, sim.latestLedger));
    } catch (err) {
      results.push({
        ...evaluateCase(testCase, null, null),
        status: "rpc-error",
        simulationError: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { state, results };
}
