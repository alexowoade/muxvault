import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { StrKey } from "@stellar/stellar-sdk";
import { assertU64, isValidContractId } from "./address.js";

/**
 * Domain-separated Merkle tree over customer sub-ledger balances.
 *
 * Leaf preimage (57 bytes, all fixed-width, no ambiguity):
 *   0x00 || vaultContractRaw32 || customerId u64 BE || balance i128 BE
 * Internal node preimage (65 bytes):
 *   0x01 || leftHash32 || rightHash32
 * Empty-tree root preimage:
 *   0x02 || "muxvault-empty-tree-v1"
 *
 * The 0x00/0x01 domain bytes (RFC 6962 style) stop a leaf preimage from
 * ever being reinterpreted as an internal node and vice versa. Leaves are
 * sorted by customerId ascending before hashing, so input order never
 * changes the root. An unpaired node at a level is promoted unchanged to
 * the next level (never duplicated), so a proof is just the ordered list
 * of siblings with their side; folding them in order reproduces the root
 * with no index/count bookkeeping.
 *
 * The vault contract id is bound into every leaf, so a proof made for one
 * vault cannot verify against another vault's root even if the customer
 * set and balances are identical. `vaultContractId: null` encodes 32 zero
 * bytes and exists only for the legacy unbound root call; proofs always
 * carry a real vault id.
 *
 * Verification is fully offline: SHA-256 over the fields in the proof,
 * no network, no SDK state beyond StrKey decoding of the vault id.
 */

export interface CustomerBalance {
  customerId: bigint;
  /** Stroops credited to this customer in the sub-ledger (i128 range). */
  balance: bigint;
}

export interface MerkleSibling {
  /** Sibling subtree hash, lowercase hex (64 chars). */
  hash: string;
  /** Which side the sibling sits on relative to the running node. */
  position: "left" | "right";
}

export interface InclusionProof {
  /** Vault C... contract id bound into the leaf. */
  vault: string;
  /** CAP-84 u64 customer id, decimal string. */
  customer: string;
  /** Balance in stroops, decimal string. */
  balance: string;
  /** Tree root, lowercase hex. */
  merkleRoot: string;
  /** 0-based position in the sorted leaf order. */
  leafIndex: number;
  /** Number of leaves in the tree the proof was made from. */
  leafCount: number;
  /** Ordered siblings, leaf level first. Empty for a single-leaf tree. */
  siblings: MerkleSibling[];
}

/** Accepts the kit's camelCase proof or the ledger-api snake_case JSON
 *  ({ledger_seq, vault, on_chain_total, merkle_root, customer, balance,
 *  siblings}) verbatim, so an API response can be verified as-is. */
export interface InclusionProofInput {
  vault: string;
  customer?: string | bigint;
  customerId?: string | bigint;
  balance: string | bigint;
  merkleRoot?: string;
  merkle_root?: string;
  siblings: MerkleSibling[];
}

const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;
const HEX64 = /^[0-9a-f]{64}$/;

function vaultRaw(vaultContractId: string | null): Uint8Array {
  if (vaultContractId === null) return new Uint8Array(32);
  if (!isValidContractId(vaultContractId)) {
    throw new TypeError(`vaultContractId must be a C... contract address, got ${vaultContractId}`);
  }
  const raw = StrKey.decodeContract(vaultContractId);
  if (raw.length !== 32) throw new Error(`contract payload must be 32 bytes, got ${raw.length}`);
  return Uint8Array.from(raw);
}

function i128BE(value: bigint): Uint8Array {
  if (typeof value !== "bigint" || value < I128_MIN || value > I128_MAX) {
    throw new RangeError(`balance must be an i128 bigint, got ${String(value)}`);
  }
  const buf = new Uint8Array(16);
  let v = value < 0n ? value + (1n << 128n) : value;
  for (let i = 15; i >= 0; i--) {
    buf[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return buf;
}

/** Domain-separated leaf hash for one customer balance. Hex. */
export function customerLeafHash(
  vaultContractId: string | null,
  customer: CustomerBalance,
): string {
  assertU64(customer.customerId);
  const idBuf = new Uint8Array(8);
  new DataView(idBuf.buffer).setBigUint64(0, customer.customerId, false);
  const preimage = concatBytes(
    new Uint8Array([0x00]),
    vaultRaw(vaultContractId),
    idBuf,
    i128BE(customer.balance),
  );
  return bytesToHex(sha256(preimage));
}

function nodeHash(leftHex: string, rightHex: string): string {
  return bytesToHex(
    sha256(concatBytes(new Uint8Array([0x01]), hexToBytes(leftHex), hexToBytes(rightHex))),
  );
}

/** Root of the empty tree (no customers). Stable, domain-separated. */
export function emptyMerkleRoot(): string {
  return bytesToHex(sha256(concatBytes(new Uint8Array([0x02]), utf8ToBytes("muxvault-empty-tree-v1"))));
}

/** Validate + sort leaves by customerId; duplicates are rejected. */
export function sortCustomerLeaves(customers: CustomerBalance[]): CustomerBalance[] {
  const seen = new Set<string>();
  for (const c of customers) {
    assertU64(c.customerId);
    i128BE(c.balance); // range check
    const key = c.customerId.toString();
    if (seen.has(key)) throw new Error(`duplicate customerId in merkle tree: ${key}`);
    seen.add(key);
  }
  return [...customers].sort((a, b) =>
    a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0,
  );
}

/**
 * Merkle root over leaves sorted by customerId, vault-bound when a vault
 * id is given. Empty set -> emptyMerkleRoot(); single leaf -> leaf hash.
 */
export function customerMerkleRoot(
  customers: CustomerBalance[],
  vaultContractId: string | null = null,
): string {
  const sorted = sortCustomerLeaves(customers);
  if (sorted.length === 0) return emptyMerkleRoot();
  let level = sorted.map((c) => customerLeafHash(vaultContractId, c));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      next.push(right === undefined ? left : nodeHash(left, right));
    }
    level = next;
  }
  return level[0]!;
}

/**
 * Inclusion proof for one customer against the sorted, vault-bound tree.
 * Throws if the customer is not in the set.
 */
export function buildInclusionProof(
  vaultContractId: string,
  customers: CustomerBalance[],
  customerId: bigint,
): InclusionProof {
  assertU64(customerId);
  vaultRaw(vaultContractId); // validate early
  const sorted = sortCustomerLeaves(customers);
  const leafIndex = sorted.findIndex((c) => c.customerId === customerId);
  if (leafIndex === -1) {
    throw new Error(`customer ${customerId.toString()} not in merkle tree`);
  }
  let level = sorted.map((c) => customerLeafHash(vaultContractId, c));
  const siblings: MerkleSibling[] = [];
  let index = leafIndex;
  while (level.length > 1) {
    const siblingIndex = index % 2 === 0 ? index + 1 : index - 1;
    if (siblingIndex < level.length) {
      siblings.push({
        hash: level[siblingIndex]!,
        position: index % 2 === 0 ? "right" : "left",
      });
    }
    // Unpaired last node: promoted, contributes no sibling at this level.
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      next.push(right === undefined ? left : nodeHash(left, right));
    }
    level = next;
    index = Math.floor(index / 2);
  }
  const leaf = sorted[leafIndex]!;
  return {
    vault: vaultContractId,
    customer: leaf.customerId.toString(),
    balance: leaf.balance.toString(),
    merkleRoot: level[0]!,
    leafIndex,
    leafCount: sorted.length,
    siblings,
  };
}

/**
 * Offline verification: recompute the leaf from (vault, customer,
 * balance), fold the siblings in order, compare to the claimed root.
 * Returns false (never throws) for any malformed or tampered proof:
 * wrong balance, wrong customer, wrong vault, flipped/forged/reordered
 * sibling, wrong root, bad hex, out-of-range ids.
 */
export function verifyInclusionProof(proof: InclusionProofInput): boolean {
  try {
    if (!proof || typeof proof.vault !== "string") return false;
    const customerRaw = proof.customer ?? proof.customerId;
    const root = proof.merkleRoot ?? proof.merkle_root;
    if (customerRaw === undefined || typeof root !== "string" || !HEX64.test(root)) return false;
    if (!Array.isArray(proof.siblings)) return false;
    const customerId = BigInt(customerRaw);
    const balance = BigInt(proof.balance);
    // Reject non-canonical decimal strings ("007", "+7", " 7") so a proof
    // cannot carry two spellings of the same leaf.
    if (typeof customerRaw === "string" && customerRaw !== customerId.toString()) return false;
    if (typeof proof.balance === "string" && proof.balance !== balance.toString()) return false;
    let node = customerLeafHash(proof.vault, { customerId, balance });
    for (const sibling of proof.siblings) {
      if (!sibling || typeof sibling.hash !== "string" || !HEX64.test(sibling.hash)) return false;
      if (sibling.position === "left") node = nodeHash(sibling.hash, node);
      else if (sibling.position === "right") node = nodeHash(node, sibling.hash);
      else return false;
    }
    return node === root;
  } catch {
    return false;
  }
}
