import { deriveCustomerAddress, parseCustomerAddress } from "@muxvault/cap84-kit/dist/address.js";

export const U64_MAX = (1n << 64n) - 1n;

export type Uint64Parse =
  | { ok: true; value: bigint }
  | { ok: false; error: string };

/** Strict decimal uint64 parse: no sign, no hex, no decimals, no
 *  exponent, no whitespace inside. Leading zeros are accepted and
 *  normalised. Range 0 .. 2^64-1 inclusive. */
export function parseUint64(input: string): Uint64Parse {
  const text = input.trim();
  if (text === "") return { ok: false, error: "enter a customer id (decimal uint64)" };
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: "customer id must be decimal digits only (no sign, hex, or decimals)" };
  }
  const value = BigInt(text);
  if (value > U64_MAX) {
    return { ok: false, error: `customer id exceeds uint64 max ${U64_MAX.toString()}` };
  }
  return { ok: true, value };
}

export interface DerivedAddress {
  customerId: bigint;
  wAddress: string;
  baseContractId: string;
}

/** Derive the CAP-84 W... address for any uint64 customer id and verify
 *  it parses back to the same vault + id before showing it. */
export function deriveWAddress(vaultContractId: string, customerId: bigint): DerivedAddress {
  const wAddress = deriveCustomerAddress(vaultContractId, customerId);
  const parsed = parseCustomerAddress(wAddress);
  if (parsed.baseContractId !== vaultContractId || parsed.customerId !== customerId) {
    throw new Error("derived W address did not round-trip; refusing to display it");
  }
  return { customerId, wAddress, baseContractId: parsed.baseContractId };
}
