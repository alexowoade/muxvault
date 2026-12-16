import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, nativeToScVal, Networks, xdr } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  buildSignedVaultAuthEntry,
  buildUnsignedVaultAuthEntry,
  buildVaultInvocation,
  computeSignaturePayload,
  GUARDIAN_CONTEXT,
  parseVaultSignatureScVal,
  vaultSignatureFromEntry,
  vaultSignatureScVal,
} from "../src/auth.js";

const VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";
const VALID_UNTIL = 2_000_000;

function payoutArgs(): xdr.ScVal[] {
  return [
    nativeToScVal(42n, { type: "u64" }),
    nativeToScVal(Keypair.random().publicKey(), { type: "address" }),
    nativeToScVal(1_000_000n, { type: "i128" }),
  ];
}

test("VaultSignature ScVal layout matches Rust tuple-variant enum", () => {
  const scv = vaultSignatureScVal("operator", new Uint8Array(64).fill(9));
  assert.equal(scv.type, "scvVec");
  const [tag, sig] = scv.vec!;
  assert.equal(tag!.type, "scvSymbol");
  assert.equal(tag!.type === "scvSymbol" ? tag!.sym.toString() : "", "OperatorEd25519");
  assert.equal(sig!.type, "scvBytes");
  const parsed = parseVaultSignatureScVal(xdr.ScVal.fromXdr(scv.toXdr("base64"), "base64"));
  assert.equal(parsed.role, "operator");
  assert.equal(parsed.signature.length, 64);
  assert.throws(() => vaultSignatureScVal("admin", new Uint8Array(63)), RangeError);
  assert.throws(() => vaultSignatureScVal("guardian", new Uint8Array(64)), RangeError);
});

test("SPIKE operator: signed ADDRESS_V2 entry round-trips XDR, sig verifies over payload", async () => {
  const operator = Keypair.random();
  const entry = await buildSignedVaultAuthEntry({
    vaultContractId: VAULT,
    functionName: "payout",
    args: payoutArgs(),
    signer: { role: "operator", keypair: operator },
    nonce: 123456789n,
    validUntilLedgerSeq: VALID_UNTIL,
  });
  assert.equal(entry.credentials.type, "sorobanCredentialsAddressV2");
  const decoded = xdr.SorobanAuthorizationEntry.fromXdr(entry.toXdr("base64"), "base64");
  const parsed = vaultSignatureFromEntry(decoded);
  assert.equal(parsed.variant, "OperatorEd25519");
  // Payload recomputed from the unsigned form must verify against stored-key check the contract does.
  const unsigned = buildUnsignedVaultAuthEntry({
    vaultContractId: VAULT,
    invocation: entry.rootInvocation,
    nonce: 123456789n,
  });
  const { preimage, payload } = computeSignaturePayload(unsigned, VALID_UNTIL, Networks.TESTNET);
  assert.equal(preimage.type, "envelopeTypeSorobanAuthorizationWithAddress");
  assert.equal(payload.length, 32);
  assert.ok(operator.verify(Buffer.from(payload), Buffer.from(parsed.signature)));
  // Wrong payload must not verify.
  const bad = Uint8Array.from(payload);
  bad[0] ^= 1;
  assert.equal(operator.verify(Buffer.from(bad), Buffer.from(parsed.signature)), false);
});

test("SPIKE admin: legacy ADDRESS credentials use plain preimage", async () => {
  const admin = Keypair.random();
  const entry = await buildSignedVaultAuthEntry({
    vaultContractId: VAULT,
    functionName: "set_frozen",
    args: [nativeToScVal(false, { type: "bool" })],
    signer: { role: "admin", keypair: admin },
    nonce: 7n,
    validUntilLedgerSeq: VALID_UNTIL,
    authV2: false,
  });
  assert.equal(entry.credentials.type, "sorobanCredentialsAddress");
  const parsed = vaultSignatureFromEntry(
    xdr.SorobanAuthorizationEntry.fromXdr(entry.toXdr("base64"), "base64"),
  );
  assert.equal(parsed.variant, "AdminEd25519");
  const unsigned = buildUnsignedVaultAuthEntry({
    vaultContractId: VAULT,
    invocation: entry.rootInvocation,
    nonce: 7n,
    authV2: false,
  });
  const { preimage, payload } = computeSignaturePayload(unsigned, VALID_UNTIL, Networks.TESTNET);
  assert.equal(preimage.type, "envelopeTypeSorobanAuthorization");
  assert.ok(admin.verify(Buffer.from(payload), Buffer.from(parsed.signature)));
});

test("SPIKE guardian: ML-DSA-65 set_frozen(true), context enforced", async () => {
  const guardian = ml_dsa65.keygen(new Uint8Array(32).fill(7)); // test fixture seed only
  assert.equal(guardian.publicKey.length, 1952);
  const entry = await buildSignedVaultAuthEntry({
    vaultContractId: VAULT,
    functionName: "set_frozen",
    args: [nativeToScVal(true, { type: "bool" })],
    signer: { role: "guardian", mlDsaSecretKey: guardian.secretKey },
    nonce: 99n,
    validUntilLedgerSeq: VALID_UNTIL,
  });
  const parsed = vaultSignatureFromEntry(
    xdr.SorobanAuthorizationEntry.fromXdr(entry.toXdr("base64"), "base64"),
  );
  assert.equal(parsed.variant, "GuardianMlDsa65");
  assert.equal(parsed.signature.length, 3309);
  const unsigned = buildUnsignedVaultAuthEntry({
    vaultContractId: VAULT,
    invocation: entry.rootInvocation,
    nonce: 99n,
  });
  const { payload } = computeSignaturePayload(unsigned, VALID_UNTIL, Networks.TESTNET);
  const ctx = new TextEncoder().encode(GUARDIAN_CONTEXT);
  assert.ok(ml_dsa65.verify(parsed.signature, payload, guardian.publicKey, { context: ctx }));
  // Domain separation: same signature must fail under empty context.
  assert.equal(
    ml_dsa65.verify(parsed.signature, payload, guardian.publicKey, { context: new Uint8Array(0) }),
    false,
  );
});

test("invocation builder rejects non-contract vault id", () => {
  assert.throws(() => buildVaultInvocation("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "payout"), TypeError);
});
