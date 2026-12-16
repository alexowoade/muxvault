import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveCustomerAddress,
  parseCustomerAddress,
  isValidCustomerAddress,
  isValidContractId,
  U64_MAX,
} from "../src/address.js";

const VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";

test("derive + parse round-trip, incl. >u32 and u64 max ids", () => {
  for (const id of [0n, 1n, 42000000001n, U64_MAX]) {
    const w = deriveCustomerAddress(VAULT, id);
    assert.equal(w.length, 69);
    assert.ok(isValidCustomerAddress(w));
    const parsed = parseCustomerAddress(w);
    assert.equal(parsed.baseContractId, VAULT);
    assert.equal(parsed.customerId, id);
  }
});

test("phase0 known vector", () => {
  assert.equal(
    deriveCustomerAddress(VAULT, 42000000001n),
    "WAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSAAAAAAE4OZJEAHUAY",
  );
});

test("rejects out-of-range ids and bad vault ids", () => {
  assert.throws(() => deriveCustomerAddress(VAULT, -1n), RangeError);
  assert.throws(() => deriveCustomerAddress(VAULT, U64_MAX + 1n), RangeError);
  assert.throws(() => deriveCustomerAddress("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", 1n), TypeError);
  assert.throws(() => parseCustomerAddress(VAULT), TypeError);
  assert.equal(isValidContractId(VAULT), true);
  assert.equal(isValidCustomerAddress(VAULT), false);
});
