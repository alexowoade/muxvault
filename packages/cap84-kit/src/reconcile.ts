import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { assertU64 } from "./address.js";
import { customerMerkleRoot, type CustomerBalance } from "./merkle.js";

export type { CustomerBalance } from "./merkle.js";
export { customerMerkleRoot } from "./merkle.js";

export interface ReconciliationInput {
  vaultContractId: string;
  customers: CustomerBalance[];
  /** Legacy merged total. Prefer the split fields below; if both split
   *  fields are given they must sum to this when it is also given. */
  undistributed?: bigint;
  /** Treasury-funded simulated yield not yet distributed to customers. */
  undistributedYield?: bigint;
  /** Stray deposits to the vault with no customer attribution. */
  unattributed?: bigint;
  /** On-chain vault total (liquid + yield) in stroops, from snapshot(). */
  onChainTotal: bigint;
  /** Ledger sequence the totals were read at, if known. */
  ledger?: number;
}

export interface ReconciliationReceipt {
  vaultContractId: string;
  ledger: number | null;
  customerCount: number;
  customersTotal: string;
  /** undistributedYield + unattributed (kept for compatibility). */
  undistributed: string;
  /** Simulated yield line, stroops as string. */
  undistributedYield: string;
  /** Unattributed deposits line, stroops as string. */
  unattributed: string;
  onChainTotal: string;
  /** (customersTotal + undistributed) - onChainTotal, stroops. 0 = reconciled. */
  delta: string;
  reconciled: boolean;
  /** Domain-separated (0x00 leaf / 0x01 node), vault-bound Merkle root over sorted customer leaves, hex. See merkle.ts. */
  merkleRoot: string;
  /** SHA-256 of the canonical receipt JSON (without this field), hex. */
  receiptHash: string;
  canonicalJson: string;
}

function sha256Hex(data: string | Uint8Array): string {
  return bytesToHex(sha256(typeof data === "string" ? utf8ToBytes(data) : data));
}

export function buildReconciliationReceipt(input: ReconciliationInput): ReconciliationReceipt {
  const seen = new Set<string>();
  let customersTotal = 0n;
  for (const c of input.customers) {
    assertU64(c.customerId);
    const key = c.customerId.toString();
    if (seen.has(key)) throw new Error(`duplicate customerId in reconciliation: ${key}`);
    seen.add(key);
    customersTotal += c.balance;
  }
  const undistributedYield = input.undistributedYield ?? 0n;
  const unattributed = input.unattributed ?? (input.undistributedYield === undefined ? (input.undistributed ?? 0n) : 0n);
  const undistributed = undistributedYield + unattributed;
  if (input.undistributed !== undefined && (input.undistributedYield !== undefined || input.unattributed !== undefined) && input.undistributed !== undistributed) {
    throw new Error("undistributed must equal undistributedYield + unattributed");
  }
  const delta = customersTotal + undistributedYield + unattributed - input.onChainTotal;
  const merkleRoot = customerMerkleRoot(input.customers, input.vaultContractId);
  const sorted = [...input.customers].sort((a, b) =>
    a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0,
  );
  // Canonical JSON: fixed key order, bigints as decimal strings, customers sorted.
  const canonical = {
    vaultContractId: input.vaultContractId,
    ledger: input.ledger ?? null,
    customers: sorted.map((c) => ({ customerId: c.customerId.toString(), balance: c.balance.toString() })),
    customersTotal: customersTotal.toString(),
    undistributed: undistributed.toString(),
    undistributedYield: undistributedYield.toString(),
    unattributed: unattributed.toString(),
    onChainTotal: input.onChainTotal.toString(),
    delta: delta.toString(),
    merkleRoot,
  };
  const canonicalJson = JSON.stringify(canonical);
  return {
    vaultContractId: input.vaultContractId,
    ledger: input.ledger ?? null,
    customerCount: input.customers.length,
    customersTotal: customersTotal.toString(),
    undistributed: undistributed.toString(),
    undistributedYield: undistributedYield.toString(),
    unattributed: unattributed.toString(),
    onChainTotal: input.onChainTotal.toString(),
    delta: delta.toString(),
    reconciled: delta === 0n,
    merkleRoot,
    receiptHash: sha256Hex(canonicalJson),
    canonicalJson,
  };
}

/** Recompute the receipt from inputs and compare hash, root and delta. */
export function verifyReconciliationReceipt(
  receipt: ReconciliationReceipt,
  input: ReconciliationInput,
): boolean {
  const rebuilt = buildReconciliationReceipt(input);
  return (
    rebuilt.receiptHash === receipt.receiptHash &&
    rebuilt.merkleRoot === receipt.merkleRoot &&
    rebuilt.delta === receipt.delta &&
    rebuilt.canonicalJson === receipt.canonicalJson
  );
}

export interface ReceiptAudit {
  /** True only if every embedded field matches the recomputation. */
  valid: boolean;
  /** Recomputed delta === 0 (false when the receipt cannot be rebuilt). */
  reconciled: boolean;
  /** Names of fields that disagree with the recomputation, or why the
   *  receipt could not be rebuilt at all. */
  mismatches: string[];
  /** Receipt rebuilt from the customer list + split lines, if possible. */
  rebuilt: ReconciliationReceipt | null;
}

function auditBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed.toString() === value ? parsed : null;
}

/**
 * Audit an untrusted receipt JSON (bare receipt, or a wrapper object with
 * a `receipt` field, as in deployments/sample-receipt.json). Embedded
 * totals, delta, root and receiptHash are NEVER trusted: the receipt is
 * rebuilt from the customer list and split lines inside canonicalJson
 * (or a top-level `customers` array) and every embedded field, including
 * the totals inside canonicalJson itself, must match the rebuild. A
 * forged receipt with self-consistent-looking totals or a hash computed
 * over forged canonical JSON therefore fails.
 */
export function auditReconciliationReceipt(input: unknown): ReceiptAudit {
  const fail = (mismatches: string[]): ReceiptAudit => ({
    valid: false,
    reconciled: false,
    mismatches,
    rebuilt: null,
  });
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return fail(["receipt must be a JSON object"]);
  }
  const wrapper = input as Record<string, unknown>;
  const receipt = (
    wrapper.receipt && typeof wrapper.receipt === "object" ? wrapper.receipt : wrapper
  ) as Record<string, unknown>;

  // Source of truth for the rebuild: canonicalJson when present (it is
  // the hashed payload), else a top-level customers array + split lines.
  let source: Record<string, unknown> = receipt;
  let canonical: Record<string, unknown> | null = null;
  if (typeof receipt.canonicalJson === "string") {
    try {
      const parsed: unknown = JSON.parse(receipt.canonicalJson);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return fail(["canonicalJson must encode a JSON object"]);
      }
      canonical = parsed as Record<string, unknown>;
      source = canonical;
    } catch {
      return fail(["canonicalJson is not valid JSON"]);
    }
  }
  if (!Array.isArray(source.customers)) {
    return fail(["receipt carries no customer list (canonicalJson.customers or customers)"]);
  }
  const customers: CustomerBalance[] = [];
  for (const entry of source.customers as unknown[]) {
    if (!entry || typeof entry !== "object") return fail(["customers entries must be objects"]);
    const c = entry as Record<string, unknown>;
    const customerId = auditBigInt(c.customerId ?? c.customer ?? c.id);
    const balance = auditBigInt(c.balance ?? c.balanceStroops);
    if (customerId === null || balance === null) {
      return fail(["customers entries need canonical decimal customerId and balance"]);
    }
    customers.push({ customerId, balance });
  }
  const vaultContractId = source.vaultContractId ?? receipt.vaultContractId ?? receipt.vault;
  const undistributedYield = auditBigInt(source.undistributedYield ?? "0");
  const unattributed = auditBigInt(source.unattributed ?? "0");
  const onChainTotal = auditBigInt(source.onChainTotal);
  const ledgerRaw = source.ledger ?? null;
  if (typeof vaultContractId !== "string") return fail(["vaultContractId missing"]);
  if (undistributedYield === null || unattributed === null || onChainTotal === null) {
    return fail(["undistributedYield/unattributed/onChainTotal must be canonical decimal strings"]);
  }
  if (ledgerRaw !== null && (typeof ledgerRaw !== "number" || !Number.isInteger(ledgerRaw))) {
    return fail(["ledger must be an integer or null"]);
  }
  let rebuilt: ReconciliationReceipt;
  try {
    rebuilt = buildReconciliationReceipt({
      vaultContractId,
      customers,
      undistributedYield,
      unattributed,
      onChainTotal,
      ledger: ledgerRaw ?? undefined,
    });
  } catch (err) {
    return fail([err instanceof Error ? err.message : String(err)]);
  }

  const mismatches: string[] = [];
  const compare = (label: string, embedded: unknown, expected: unknown): void => {
    if (embedded !== expected) mismatches.push(label);
  };
  // Embedded top-level fields vs recomputation.
  compare("vaultContractId", receipt.vaultContractId, rebuilt.vaultContractId);
  compare("ledger", receipt.ledger ?? null, rebuilt.ledger);
  compare("customerCount", receipt.customerCount, rebuilt.customerCount);
  compare("customersTotal", receipt.customersTotal, rebuilt.customersTotal);
  compare("undistributed", receipt.undistributed, rebuilt.undistributed);
  compare("undistributedYield", receipt.undistributedYield, rebuilt.undistributedYield);
  compare("unattributed", receipt.unattributed, rebuilt.unattributed);
  compare("onChainTotal", receipt.onChainTotal, rebuilt.onChainTotal);
  compare("delta", receipt.delta, rebuilt.delta);
  compare("reconciled", receipt.reconciled, rebuilt.reconciled);
  compare("merkleRoot", receipt.merkleRoot, rebuilt.merkleRoot);
  compare("receiptHash", receipt.receiptHash, rebuilt.receiptHash);
  compare("canonicalJson", receipt.canonicalJson, rebuilt.canonicalJson);
  // Totals embedded inside canonicalJson itself vs recomputation: a
  // forged canonical payload with a correctly computed hash over the
  // forgery still fails here (and on canonicalJson above).
  if (canonical) {
    compare("canonical.customersTotal", canonical.customersTotal, rebuilt.customersTotal);
    compare("canonical.undistributed", canonical.undistributed, rebuilt.undistributed);
    compare("canonical.delta", canonical.delta, rebuilt.delta);
    compare("canonical.merkleRoot", canonical.merkleRoot, rebuilt.merkleRoot);
  }
  return {
    valid: mismatches.length === 0,
    reconciled: rebuilt.reconciled,
    mismatches,
    rebuilt,
  };
}

// ---------------------------------------------------------------------------
// Two-proof reconciliation (Blend / real-yield mode)
//
// Simulated yield is a tracked ledger line, so the receipt above can check
// one exact equation. Real Blend yield accrues inside the pool (b_rate
// growth) and has NO ledger entry, so one equation cannot both prove the
// ledger is complete and value the position. Two separate proofs:
//
// Proof A — cashflow completeness, EXACT, no tolerance:
//   cashflowDelta = liquid + netSweptPrincipal - customerPrincipal == 0
//   netSweptPrincipal = swept - recalled
//     Gross `sweep` entry sum minus gross `recall` entry sum. `recalled`
//     is the FULL cash amount of recall entries, not a principal-only
//     component: entries carry one amount and cannot split principal from
//     realized interest. Subtracting the full recall is what makes the
//     identity exact when interest is realized — recall > swept gives a
//     negative netSweptPrincipal (net realized yield already back in
//     liquid) and delta still 0. Capping recalled at swept, or flooring
//     netSweptPrincipal at 0, would break delta by exactly the realized
//     interest. It is a net-cash-swept cost basis, not a claim about how
//     much principal remains in the pool.
//   customerPrincipal = deposits - payouts + unattributed
//     Gross entry sums. Payouts reduce principal cash owed back;
//     unattributed stray deposits are cash in liquid owed to nobody
//     identified yet, so they belong on the principal side or every stray
//     deposit would read as drift. Simulated yield (`yield` entries,
//     treasury-funded, cash sits in the sim adapter, not liquid) is
//     EXCLUDED from both sides: it is neither customer principal nor
//     liquid nor swept. If sim-yield cash is later recalled, the recall
//     entry moves it into liquid and netSweptPrincipal in the same
//     amount, so delta stays 0 and it surfaces as surplus in Proof B.
//   Blend yield has no entry at all: unrealized yield is only in
//   blendMtm (Proof B), realized yield only via the recall amount
//   (Proof A). Adding accrued/realized yield as an extra asset or
//   liability line on top of blendMtm/liquid would double-count it.
//   cashflowDelta != 0 => LEDGER_DRIFT, taking precedence over Proof B:
//   a missing/extra entry makes the solvency numbers untrustworthy.
//
// Proof B — mark-to-market solvency:
//   surplus = liquid + blendMtm - liabilities
//   liabilities defaults to customerPrincipal (= customersTotal +
//   unattributed under the current entry types, where customer balances
//   are deposits - payouts); pass it explicitly only if a future entry
//   type credits distributed yield to customer balances, which raises
//   what is owed without raising cashflow principal.
//   surplus > 0            => SOLVENT_WITH_YIELD
//   -k <= surplus <= 0     => SOLVENT_WITHIN_DUST
//   surplus < -k           => SOLVENCY_DEFICIT
//   k = cycles * maxRoundingPerCycleStroops, per-cycle allowance hard
//   capped at 2 stroops (same bound as ledger-api blend MTM), so the
//   dust window cannot be widened to hide a shortfall. k is a stroop
//   bound, not the raw cycle count.
//
// Serviceable coverage (liquidity, distinct from MTM solvency):
//   serviceableCoverageBps =
//     floor((liquid + maxWithdrawable) * 10000 / liabilities)
//   maxWithdrawable is what can actually be withdrawn now (pool
//   liquidity), NOT blendMtm; substituting blendMtm would overstate
//   serviceable coverage when the pool is illiquid. Exact BigInt;
//   numerator is non-negative and liabilities positive when computed,
//   so truncation is floor. Null when maxWithdrawable is not supplied
//   or liabilities <= 0 (no liabilities: coverage is undefined, not
//   10000 and not infinite).
// ---------------------------------------------------------------------------

export const MAX_DUST_PER_CYCLE_STROOPS = 2n;

export type TwoProofClassification =
  | "SOLVENT_WITH_YIELD"
  | "SOLVENT_WITHIN_DUST"
  | "SOLVENCY_DEFICIT"
  | "LEDGER_DRIFT";

export interface TwoProofInput {
  /** Vault liquid balance (not supplied to Blend), stroops, >= 0. */
  liquid: bigint;
  /** Blend position mark-to-market value, stroops, >= 0.
   *  floor(bTokens * bRate / 10^12); already includes accrued yield. */
  blendMtm: bigint;
  /** Amount actually withdrawable from the pool now, stroops, >= 0.
   *  Omit if unknown: coverage is then null, never blendMtm. */
  maxWithdrawable?: bigint;
  /** Gross `deposit` entry sum, stroops, >= 0. */
  deposits: bigint;
  /** Gross `payout` entry sum, stroops, >= 0. */
  payouts: bigint;
  /** Gross `sweep` entry sum, stroops, >= 0. */
  swept: bigint;
  /** Gross `recall` entry sum (full cash, incl. realized interest), >= 0. */
  recalled: bigint;
  /** Gross `unattributed` entry sum, stroops, >= 0. Default 0. */
  unattributed?: bigint;
  /** Gross `yield` (simulated yield) entry sum, stroops, >= 0.
   *  Reported for transparency; excluded from both proofs (see above). */
  simulatedYield?: bigint;
  /** What is owed, stroops. Defaults to customerPrincipal. */
  liabilities?: bigint;
  /** Completed sweep/recall cycles that could have rounded. Default 0. */
  cycles?: number;
  /** Dust allowance per cycle, stroops. Default 2, hard cap 2. */
  maxRoundingPerCycleStroops?: bigint;
}

export interface TwoProofResult {
  classification: TwoProofClassification;
  /** Proof A exact AND classification is a solvent class. */
  verified: boolean;
  proofA: {
    /** liquid + netSweptPrincipal - customerPrincipal; 0 = verified. */
    cashflowDelta: bigint;
    verified: boolean;
    liquid: bigint;
    /** swept - recalled; negative when realized interest exceeds swept. */
    netSweptPrincipal: bigint;
    /** deposits - payouts + unattributed. */
    customerPrincipal: bigint;
    deposits: bigint;
    payouts: bigint;
    swept: bigint;
    recalled: bigint;
    unattributed: bigint;
    /** Excluded from the identity; see header. */
    simulatedYield: bigint;
  };
  proofB: {
    /** liquid + blendMtm - liabilities. */
    surplus: bigint;
    liquid: bigint;
    blendMtm: bigint;
    liabilities: bigint;
    /** k: dust bound in stroops = cycles * per-cycle allowance. */
    dustBoundStroops: bigint;
    cycles: number;
    maxRoundingPerCycleStroops: bigint;
  };
  /** liquid + maxWithdrawable, or null if maxWithdrawable not supplied. */
  serviceableAssets: bigint | null;
  /** floor(serviceableAssets * 10000 / liabilities), or null when
   *  maxWithdrawable is unknown or liabilities <= 0. */
  serviceableCoverageBps: bigint | null;
}

export function reconcileTwoProof(input: TwoProofInput): TwoProofResult {
  const unattributed = input.unattributed ?? 0n;
  const simulatedYield = input.simulatedYield ?? 0n;
  const cycles = input.cycles ?? 0;
  const perCycle = input.maxRoundingPerCycleStroops ?? MAX_DUST_PER_CYCLE_STROOPS;
  if (!Number.isInteger(cycles) || cycles < 0) {
    throw new RangeError(`cycles must be a non-negative integer, got ${cycles}`);
  }
  if (perCycle < 0n || perCycle > MAX_DUST_PER_CYCLE_STROOPS) {
    throw new RangeError(
      `maxRoundingPerCycleStroops must be 0..${MAX_DUST_PER_CYCLE_STROOPS}, got ${perCycle}`,
    );
  }
  for (const [name, value] of [
    ["liquid", input.liquid],
    ["blendMtm", input.blendMtm],
    ["deposits", input.deposits],
    ["payouts", input.payouts],
    ["swept", input.swept],
    ["recalled", input.recalled],
    ["unattributed", unattributed],
    ["simulatedYield", simulatedYield],
    ...(input.maxWithdrawable !== undefined
      ? [["maxWithdrawable", input.maxWithdrawable] as const]
      : []),
  ] as const) {
    if (value < 0n) throw new RangeError(`${name} must be >= 0, got ${value}`);
  }

  // Proof A: exact cashflow identity.
  const netSweptPrincipal = input.swept - input.recalled;
  const customerPrincipal = input.deposits - input.payouts + unattributed;
  const cashflowDelta = input.liquid + netSweptPrincipal - customerPrincipal;
  const proofAVerified = cashflowDelta === 0n;

  // Proof B: MTM solvency.
  const liabilities = input.liabilities ?? customerPrincipal;
  const surplus = input.liquid + input.blendMtm - liabilities;
  const dustBoundStroops = BigInt(cycles) * perCycle;

  const classification: TwoProofClassification = !proofAVerified
    ? "LEDGER_DRIFT"
    : surplus > 0n
      ? "SOLVENT_WITH_YIELD"
      : surplus >= -dustBoundStroops
        ? "SOLVENT_WITHIN_DUST"
        : "SOLVENCY_DEFICIT";

  const serviceableAssets =
    input.maxWithdrawable === undefined ? null : input.liquid + input.maxWithdrawable;
  const serviceableCoverageBps =
    serviceableAssets === null || liabilities <= 0n
      ? null
      : (serviceableAssets * 10_000n) / liabilities;

  return {
    classification,
    verified:
      classification === "SOLVENT_WITH_YIELD" || classification === "SOLVENT_WITHIN_DUST",
    proofA: {
      cashflowDelta,
      verified: proofAVerified,
      liquid: input.liquid,
      netSweptPrincipal,
      customerPrincipal,
      deposits: input.deposits,
      payouts: input.payouts,
      swept: input.swept,
      recalled: input.recalled,
      unattributed,
      simulatedYield,
    },
    proofB: {
      surplus,
      liquid: input.liquid,
      blendMtm: input.blendMtm,
      liabilities,
      dustBoundStroops,
      cycles,
      maxRoundingPerCycleStroops: perCycle,
    },
    serviceableAssets,
    serviceableCoverageBps,
  };
}

/** Recompute from inputs and compare classification, delta, surplus, coverage. */
export function verifyTwoProof(result: TwoProofResult, input: TwoProofInput): boolean {
  const rebuilt = reconcileTwoProof(input);
  return (
    rebuilt.classification === result.classification &&
    rebuilt.verified === result.verified &&
    rebuilt.proofA.cashflowDelta === result.proofA.cashflowDelta &&
    rebuilt.proofA.netSweptPrincipal === result.proofA.netSweptPrincipal &&
    rebuilt.proofA.customerPrincipal === result.proofA.customerPrincipal &&
    rebuilt.proofB.surplus === result.proofB.surplus &&
    rebuilt.proofB.liabilities === result.proofB.liabilities &&
    rebuilt.proofB.dustBoundStroops === result.proofB.dustBoundStroops &&
    rebuilt.serviceableAssets === result.serviceableAssets &&
    rebuilt.serviceableCoverageBps === result.serviceableCoverageBps
  );
}
