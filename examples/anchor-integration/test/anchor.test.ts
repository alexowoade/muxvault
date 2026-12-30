import test from "node:test"; import assert from "node:assert/strict";
import { attributeDeposit, checkPayout, customerDepositAddress, reconcileExample, PROOF_VAULT } from "../src/anchor.js";
import { deriveCustomerAddress } from "@muxvault/cap84-kit";
test("derives customer 42 W address locally, 0 rent", () => { assert.equal(customerDepositAddress(42n), "WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAAAAAAAFI72K"); });
test("attributes recorded deposit to customer 1", () => { const a = attributeDeposit(deriveCustomerAddress(PROOF_VAULT, 1n)); assert.equal(a.customerId, "1"); assert.equal(a.recordedDeposit?.amountStroops, "1200000000"); });
test("payout policy allows inside, rejects exceeds max and unlisted", () => { const base = { liquidStroops: 1_600_000_000n, totalStroops: 1_900_001_810n }; assert.equal(checkPayout({ amountStroops: 100_000_000n, recipientAllowlisted: true, ...base }).allowed, true); assert.match(checkPayout({ amountStroops: 510_000_000n, recipientAllowlisted: true, ...base }).reason, /ExceedsMaxTx/); assert.match(checkPayout({ amountStroops: 1n, recipientAllowlisted: false, ...base }).reason, /NotAllowlisted/); });
test("reconciliation receipt delta 0 verifies", () => { const r = reconcileExample(); assert.equal(r.receipt.delta, "0"); assert.equal(r.verified, true); });
