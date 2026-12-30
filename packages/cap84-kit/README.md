# @muxvault/cap84-kit

TypeScript SDK for MuxVault: CAP-84 (`W...`) customer deposit addresses,
SAC deposit building, transfer-event attribution, `VaultSignature`
authorization entries for the omnibus vault's hand-rolled `__check_auth`,
and reconciliation receipts.

Pinned: `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.6.1,
`@noble/hashes` 2.2.0 (SHA-256). The package index is
browser-isomorphic: no `node:*` imports and no `Buffer` in any module
reachable from `index.ts`; Node-only APIs live solely in `src/cli.ts`.
Hash outputs are unchanged from the previous `node:crypto`
implementation (same preimages/encodings; existing vectors pass).
Strict TypeScript. Tests: `node:test` via `tsx` (`npm test`),
typecheck: `npm run typecheck`, build: `npm run build`.

## Install

Prepared for npm as `@muxvault/cap84-kit` 0.1.0 (not yet published;
publish needs the `@muxvault` npm org/scope and Alex's npm login + 2FA).
Until then build from this repo as a file dependency, exactly how
`apps/web` and `services/ledger-api` consume it:

```json
{ "dependencies": { "@muxvault/cap84-kit": "file:../../packages/cap84-kit" } }
```

```bash
cd packages/cap84-kit && npm ci && npm run build   # emits dist/ (ESM + .d.ts)
npm test                                            # 42 tests, node:test via tsx
npm pack --dry-run                                  # tarball contents check
```

Browser-isomorphic: the package index (`src/index.ts`) has no `node:*`
imports and no `Buffer`; SHA-256 is `@noble/hashes`, ML-DSA-65 is
`@noble/post-quantum`. No Node polyfills needed in Vite/Cloudflare
Pages. Node-only code is solely the `cap84` CLI in `src/cli.ts`, which
the index does not export.

## API

| Export | What it does |
|---|---|
| `deriveCustomerAddress(vaultId, customerId: bigint)` | CAP-84 `W...` deposit address for a u64 customer id, derived locally, 0 rent |
| `parseCustomerAddress(w)` / `isValidCustomerAddress(w)` | Recover `{ baseContractId, customerId }`; validate a `W...` |
| `buildSacDepositTx({ sourceAccountId, sourceSequence, destination, amountStroops })` | Unsigned SAC `transfer` tx to a `W...`; caller simulates, signs, submits |
| `decodeRpcSacTransferEvent(event, vaultId?)` | Attribute an RPC SAC event: deposit / unattributed / payout, `toMuxedId` never guessed |
| `buildInclusionProof` / `verifyInclusionProof` / `customerMerkleRoot` | Merkle inclusion proof a customer balance is in the reconciled root; tamper fails |
| `buildReconciliationReceipt` / `verifyReconciliationReceipt` / `auditReconciliationReceipt` | Delta-0 reconciliation receipt; audit recomputes, never trusts embedded totals |
| `reconcileTwoProof` / `verifyTwoProof` | Proof A exact cashflow delta + Proof B Blend MTM solvency classification |
| `buildSignedVaultAuthEntry(...)` | `VaultSignature` auth entry for admin/operator Ed25519 or guardian ML-DSA-65 (freeze-only) |
| `formatAmount` / `parseAmount` | Exact 7-decimal stroop formatting/parsing, no floats, rejects garbage |
| `TESTNET_ASSETS` / `getAsset` / `assetByContractId` | Testnet asset config; BlendUSDC never labelled plain USDC |

## Copy-paste: testnet deposit address + proof check

```ts
import {
  deriveCustomerAddress,
  buildSacDepositTx,
  verifyInclusionProof,
} from "@muxvault/cap84-kit";

// Judge Sandbox vault on Stellar testnet (deposits allowed; the
// Verified Proof Vault CDYNEVVV... is immutable, never deposit there).
const VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";

const w = deriveCustomerAddress(VAULT, 42n);
// w === "WCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BAAAAAAAAAAAAFI72K"

const tx = buildSacDepositTx({
  sourceAccountId,        // your funded testnet G... (Friendbot)
  sourceSequence,         // string from RPC getAccount
  destination: w,         // muxedContract stays in SAC transfer args
  amountStroops: 5_000_000n, // 0.5 XLM; event carries to_muxed_id=42
});
// simulate -> sign -> submit with @stellar/stellar-sdk rpc.Server
// against https://soroban-testnet.stellar.org, then attribute the
// transfer event with decodeRpcSacTransferEvent (above).

const ok = verifyInclusionProof(proofFromLedgerApi); // boolean; +1 stroop tamper => false
```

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

## Two-proof reconciliation (Blend / real yield)

`reconcileTwoProof` / `verifyTwoProof` (in `reconcile.ts`) split what the
simulated-yield receipt checks as one equation into two proofs, because
real Blend yield has no ledger entry:

- Proof A, exact cashflow: `liquid + netSweptPrincipal - customerPrincipal
  == 0`, where `netSweptPrincipal = swept - recalled` (full recall cash,
  so recall > swept after interest is realized gives a negative net swept
  and delta still 0) and `customerPrincipal = deposits - payouts +
  unattributed`. Simulated yield is excluded from both sides. Non-zero
  delta classifies `LEDGER_DRIFT` and takes precedence.
- Proof B, MTM solvency: `surplus = liquid + blendMtm - liabilities`,
  classified `SOLVENT_WITH_YIELD` (> 0), `SOLVENT_WITHIN_DUST`
  (-k..0, k = cycles * per-cycle allowance capped at 2 stroops), or
  `SOLVENCY_DEFICIT` (< -k).
- `serviceableCoverageBps = floor((liquid + maxWithdrawable) * 10000 /
  liabilities)`, exact BigInt; null when `maxWithdrawable` is unknown
  (never substituted with `blendMtm`) or liabilities <= 0.

## CLI (`cap84`)

```bash
npm run build
node dist/cli.js encode <vaultC...> <customerId> [--json]
node dist/cli.js decode <W...>
node dist/cli.js inspect <W...|C...|G...>
node dist/cli.js verify-proof <proof.json|->     # kit, ledger-api snake_case, or {proof:{...}} wrapper
node dist/cli.js verify-receipt <receipt.json|-> # bare receipt or {receipt:{...}} wrapper
node dist/cli.js inspect-tx <txHash> [--network testnet|mainnet] [--horizon-url <url>]
```

Exit codes: 0 ok, 1 verification/input failure, 2 usage error.
`verify-receipt` recomputes all arithmetic from the customer list inside
the receipt (`auditReconciliationReceipt`); embedded totals, delta,
root and hash are never trusted, so a forged receipt with a
self-consistent hash over forged canonical JSON still fails.
`inspect-tx` is a read-only Horizon lookup; testnet is the default and
`--network mainnet` only changes which Horizon is read, never writes.
Recorded seed samples (labelled recorded data, not live):
`deployments/sample-proof-customer1.json` and
`deployments/sample-receipt.json` in the repo root.

## Proof C (ZK solvency, sandbox Step 7)

BN254 Groth16 proof that a customer holds at least a threshold inside a
reconciled MuxVault Merkle root, without revealing the exact balance.
Verified live on Soroban testnet via simulateTransaction against
solvency-verifier `CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY`
(anchored-root + nullifier replay guard; stateless `verify_proof`
valid `Ok(true)`, threshold +1 stroop tamper `Ok(false)`, replay of
the on-chain-spent live Proof Vault nullifier rejects `Error(Contract, #4)`,
flipped root rejects `#3`; consume tx `519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7`).
DEV SINGLE-PARTY SETUP, NOT FOR REAL FUNDS. The kit itself does not
generate ZK proofs; fixture + verifier live in `circuits/`,
`contracts/solvency-verifier/`, `apps/web/src/sandbox/zk.ts`.
