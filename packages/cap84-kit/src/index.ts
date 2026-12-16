/**
 * Browser-isomorphic entry point: no node:* imports and no Buffer in any
 * module reachable from here (SHA-256 via @noble/hashes). Node-only APIs
 * live solely in cli.ts, which is not exported from this index.
 */
export * from "./address.js";
export * from "./assets.js";
export * from "./deposit.js";
export * from "./events.js";
export * from "./auth.js";
// customerMerkleRoot + CustomerBalance come via reconcile.js re-export.
export {
  buildInclusionProof,
  customerLeafHash,
  emptyMerkleRoot,
  sortCustomerLeaves,
  verifyInclusionProof,
  type InclusionProof,
  type InclusionProofInput,
  type MerkleSibling,
} from "./merkle.js";
export * from "./reconcile.js";
