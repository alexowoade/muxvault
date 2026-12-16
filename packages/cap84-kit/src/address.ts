import { encodeMuxedContractAddress, extractBaseAddress, StrKey } from "@stellar/stellar-sdk";

export const U64_MAX = (1n << 64n) - 1n;

export function assertU64(id: bigint, name = "customerId"): void {
  if (typeof id !== "bigint" || id < 0n || id > U64_MAX) {
    throw new RangeError(`${name} must be a u64 bigint, got ${String(id)}`);
  }
}

export function isValidContractId(address: string): boolean {
  return typeof address === "string" && StrKey.isValidContract(address);
}

export function isValidCustomerAddress(address: string): boolean {
  return typeof address === "string" && StrKey.isValidMuxedContract(address);
}

/** Derive the CAP-84 W... deposit address for a customer of the vault. */
export function deriveCustomerAddress(vaultContractId: string, customerId: bigint): string {
  if (!isValidContractId(vaultContractId)) {
    throw new TypeError(`vaultContractId must be a C... contract address, got ${vaultContractId}`);
  }
  assertU64(customerId);
  // SDK 17.4.0 top-level export; id is a decimal string, not bigint/number.
  return encodeMuxedContractAddress(vaultContractId, customerId.toString());
}

export interface ParsedCustomerAddress {
  baseContractId: string;
  customerId: bigint;
}

/** Parse a W... address back to its base C... contract and u64 customer id. */
export function parseCustomerAddress(address: string): ParsedCustomerAddress {
  if (!isValidCustomerAddress(address)) {
    throw new TypeError(`not a valid W... muxed contract address: ${address}`);
  }
  const baseContractId = extractBaseAddress(address);
  const payload = StrKey.decodeMuxedContract(address); // raw 40 bytes
  if (payload.length !== 40) {
    throw new Error(`muxed contract payload must be 40 bytes, got ${payload.length}`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset + 32, 8);
  const customerId = view.getBigUint64(0, false); // big-endian u64
  return { baseContractId, customerId };
}
