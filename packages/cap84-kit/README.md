# @muxvault/cap84-kit

TypeScript SDK for MuxVault: CAP-84 (`W...`) customer deposit addresses,
SAC deposit building, transfer-event attribution, `VaultSignature`
authorization entries for the omnibus vault's hand-rolled `__check_auth`,
and reconciliation receipts.

Pinned: `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.6.1.
Strict TypeScript. Tests: `node:test` via `tsx` (`npm test`),
typecheck: `npm run typecheck`, build: `npm run build`.

## Customer addresses (CAP-84)

```ts
import { deriveCustomerAddress, parseCustomerAddress } from "@muxvault/cap84-kit";

const w = deriveCustomerAddress(vaultContractId, 42n); // W... (69 chars)
const { baseContractId, customerId } = parseCustomerAddress(w); // C..., 42n
```

Customer ids are `bigint` u64 (range-validated). Internally the SDK's
top-level `encodeMuxedContractAddress(C, idDecimalString)` is used; the id
is recovered from payload bytes 32..40 (big-endian u64).

## SAC deposit

```ts
import { buildSacDepositTx } from "@muxvault/cap84-kit";

const tx = buildSacDepositTx({
  sourceAccountId, sourceSequence,
  destination: w,               // customer W... address
  amountStroops: 5_000_000n,    // 0.5 XLM
});
```

Offline construction only. The caller simulates (resource fees/footprint),
signs and submits. The `W...` destination stays a `muxedContract` address in
the SAC `transfer` args, so the on-chain event carries `to_muxed_id`.

## Event attribution

```ts
import { decodeRpcSacTransferEvent } from "@muxvault/cap84-kit";

const ev = decodeRpcSacTransferEvent(rpcEvent, vaultContractId);
// ev.kind: "deposit" | "deposit_unattributed" | "payout" | "other"
// ev.toMuxedId: bigint | null  (null is reported honestly, never guessed)
// ev.amount: bigint stroops
```

Handles both SAC event data shapes: plain `i128` amount, and the Protocol 30
map `{ amount, to_muxed_id }` emitted for muxed destinations.

## Vault authorization entries (the spike)

The vault is a custom account: `__check_auth` expects the Rust enum

```rust
pub enum VaultSignature {
    AdminEd25519(BytesN<64>),
    OperatorEd25519(BytesN<64>),
    GuardianMlDsa65(Bytes), // 3309-byte ML-DSA-65 signature
}
```

encoded as `ScVec [Symbol(variant), Bytes(signature)]`, with no
caller-supplied public key. This kit builds and signs entries carrying that
exact ScVal:

```ts
import { buildSignedVaultAuthEntry } from "@muxvault/cap84-kit";
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";

const entry = await buildSignedVaultAuthEntry({
  vaultContractId,
  functionName: "payout",
  args: [
    nativeToScVal(42n, { type: "u64" }),
    nativeToScVal(recipient, { type: "address" }),
    nativeToScVal(1_000_000n, { type: "i128" }),
  ],
  signer: { role: "operator", keypair: operatorKeypair },
  nonce: 123456789n,
  validUntilLedgerSeq,
});
```

Guardian (freeze-only) signing uses ML-DSA-65 with the fixed context
`muxvault-guardian-v1`:

```ts
const entry = await buildSignedVaultAuthEntry({
  vaultContractId,
  functionName: "set_frozen",
  args: [nativeToScVal(true, { type: "bool" })],
  signer: { role: "guardian", mlDsaSecretKey },
  nonce, validUntilLedgerSeq,
});
```

How it works: credentials are `ADDRESS_V2` by default (address-bound
`envelopeTypeSorobanAuthorizationWithAddress` preimage, CAP-71); pass
`authV2: false` for legacy `ADDRESS` credentials and the plain
`envelopeTypeSorobanAuthorization` preimage. The signed payload is
`sha256(preimage XDR)`, built with the SDK's exported
`buildAuthorizationEntryPreimage`. Signing goes through the SDK's
`authorizeEntry` custom-account callback returning `{ signatureScVal,
address }`, which writes the `VaultSignature` ScVal verbatim into the
credentials. Nothing is submitted by this kit.

Lower-level pieces are exported too: `vaultSignatureScVal`,
`parseVaultSignatureScVal`, `buildVaultInvocation`,
`buildUnsignedVaultAuthEntry`, `computeSignaturePayload`,
`signPayloadForRole`, `signVaultAuthEntry`, `vaultSignatureFromEntry`.

## Reconciliation receipt

```ts
import { buildReconciliationReceipt, verifyReconciliationReceipt } from "@muxvault/cap84-kit";

const receipt = buildReconciliationReceipt({
  vaultContractId,
  customers: [{ customerId: 42n, balance: 7_500_000n }],
  undistributed: 1_000_000n,
  onChainTotal: 8_500_000n, // liquid + yield from snapshot()
  ledger,
});
// receipt.delta === "0", receipt.reconciled === true
// receipt.merkleRoot, receipt.receiptHash (SHA-256 of canonical JSON)
```

Canonical JSON has fixed key order, customers sorted by id, bigints as
decimal strings, so the hash is reproducible by any verifier.
