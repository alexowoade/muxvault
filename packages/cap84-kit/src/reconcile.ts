import { createHash } from "node:crypto";
import { assertU64 } from "./address.js";

export interface CustomerBalance {
  customerId: bigint;
  /** Stroops credited to this customer in the sub-ledger. */
  balance: bigint;
}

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
  /** Merkle root over sorted customer leaves, hex. */
  merkleRoot: string;
  /** SHA-256 of the canonical receipt JSON (without this field), hex. */
  receiptHash: string;
  canonicalJson: string;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function leafHash(customer: CustomerBalance): Buffer {
  return createHash("sha256")
    .update(`muxvault-customer:${customer.customerId.toString()}:${customer.balance.toString()}`)
    .digest();
}

/** Merkle root over leaves sorted by customerId. Odd level duplicates last node.
 *  Empty set root is sha256 of the empty string. */
export function customerMerkleRoot(customers: CustomerBalance[]): string {
  if (customers.length === 0) return sha256Hex("");
  let level = [...customers]
    .sort((a, b) => (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0))
    .map(leafHash);
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1] ?? left;
      next.push(createHash("sha256").update(Buffer.concat([left, right])).digest());
    }
    level = next;
  }
  return level[0]!.toString("hex");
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
  const merkleRoot = customerMerkleRoot(input.customers);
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
