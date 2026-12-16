import {
  Address,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  hash,
  Keypair,
  Networks,
  xdr,
} from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { isValidContractId } from "./address.js";

export const GUARDIAN_CONTEXT = "muxvault-guardian-v1";
export const ML_DSA_65_SIG_LEN = 3309;
export const ML_DSA_65_PK_LEN = 1952;

export type VaultRole = "admin" | "operator" | "guardian";

/** Exact Rust enum (contracts/omnibus-vault/src/lib.rs):
 *  pub enum VaultSignature {
 *    AdminEd25519(BytesN<64>),
 *    OperatorEd25519(BytesN<64>),
 *    GuardianMlDsa65(Bytes),
 *  }
 *  Soroban #[contracttype] tuple-variant layout: ScVec [Symbol(variant), value].
 *  No caller-supplied public key in any variant. */
export const VAULT_SIGNATURE_VARIANTS: Record<VaultRole, { name: string; sigLen: number }> = {
  admin: { name: "AdminEd25519", sigLen: 64 },
  operator: { name: "OperatorEd25519", sigLen: 64 },
  guardian: { name: "GuardianMlDsa65", sigLen: ML_DSA_65_SIG_LEN },
};

export function vaultSignatureScVal(role: VaultRole, signature: Uint8Array): xdr.ScVal {
  const variant = VAULT_SIGNATURE_VARIANTS[role];
  if (signature.length !== variant.sigLen) {
    throw new RangeError(`${variant.name} signature must be ${variant.sigLen} bytes, got ${signature.length}`);
  }
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant.name), xdr.ScVal.scvBytes(Uint8Array.from(signature))]);
}

export interface ParsedVaultSignature {
  role: VaultRole;
  variant: string;
  signature: Uint8Array;
}

export function parseVaultSignatureScVal(value: xdr.ScVal): ParsedVaultSignature {
  if (value.type !== "scvVec" || !value.vec || value.vec.length !== 2) {
    throw new TypeError("VaultSignature ScVal must be a 2-element vec [variant, signature]");
  }
  const [tag, sig] = value.vec as [xdr.ScVal, xdr.ScVal];
  if (tag.type !== "scvSymbol") throw new TypeError("VaultSignature variant tag must be a symbol");
  const variant = tag.sym.toString();
  const role = (Object.keys(VAULT_SIGNATURE_VARIANTS) as VaultRole[]).find(
    (r) => VAULT_SIGNATURE_VARIANTS[r].name === variant,
  );
  if (!role) throw new TypeError(`unknown VaultSignature variant: ${variant}`);
  if (sig.type !== "scvBytes") throw new TypeError("VaultSignature payload must be bytes");
  const signature = Uint8Array.from(sig.bytes.value);
  if (signature.length !== VAULT_SIGNATURE_VARIANTS[role].sigLen) {
    throw new RangeError(
      `${variant} signature must be ${VAULT_SIGNATURE_VARIANTS[role].sigLen} bytes, got ${signature.length}`,
    );
  }
  return { role, variant, signature };
}

export function buildVaultInvocation(
  vaultContractId: string,
  functionName: string,
  args: xdr.ScVal[] = [],
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  if (!isValidContractId(vaultContractId)) {
    throw new TypeError(`vaultContractId must be a C... address, got ${vaultContractId}`);
  }
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(vaultContractId).toScAddress(),
        functionName,
        args,
      }),
    ),
    subInvocations,
  });
}

export interface UnsignedVaultAuthEntryParams {
  vaultContractId: string;
  invocation: xdr.SorobanAuthorizedInvocation;
  nonce: bigint;
  /** true (default): ADDRESS_V2 credentials, address-bound WithAddress preimage (CAP-71).
   *  false: legacy ADDRESS credentials, plain sorobanAuthorization preimage. */
  authV2?: boolean;
}

export function buildUnsignedVaultAuthEntry(
  params: UnsignedVaultAuthEntryParams,
): xdr.SorobanAuthorizationEntry {
  if (!isValidContractId(params.vaultContractId)) {
    throw new TypeError(`vaultContractId must be a C... address, got ${params.vaultContractId}`);
  }
  const credentials = new xdr.SorobanAddressCredentials({
    address: Address.fromString(params.vaultContractId).toScAddress(),
    nonce: params.nonce,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      params.authV2 === false
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
    rootInvocation: params.invocation,
  });
}

export interface SignaturePayload {
  preimage: xdr.HashIdPreimage;
  /** 32-byte hash the role key signs; this is what __check_auth receives. */
  payload: Uint8Array;
}

/** Host-exact payload: sha256(HashIdPreimage XDR). ADDRESS_V2 binds the vault
 *  address (envelopeTypeSorobanAuthorizationWithAddress); legacy ADDRESS does
 *  not (envelopeTypeSorobanAuthorization). SDK buildAuthorizationEntryPreimage
 *  implements both; we use it rather than hand-rolling the preimage. */
export function computeSignaturePayload(
  entry: xdr.SorobanAuthorizationEntry,
  validUntilLedgerSeq: number,
  networkPassphrase: string = Networks.TESTNET,
): SignaturePayload {
  const preimage = buildAuthorizationEntryPreimage(entry, validUntilLedgerSeq, networkPassphrase);
  return { preimage, payload: Uint8Array.from(hash(preimage.toXdr())) };
}

export type VaultSigner =
  | { role: "admin" | "operator"; keypair: Keypair }
  | { role: "guardian"; mlDsaSecretKey: Uint8Array };

/** Sign the 32-byte payload for a role and wrap it in the VaultSignature ScVal. */
export function signPayloadForRole(signer: VaultSigner, payload: Uint8Array): xdr.ScVal {
  if (payload.length !== 32) throw new RangeError(`payload must be 32 bytes, got ${payload.length}`);
  if (signer.role === "guardian") {
    const signature = ml_dsa65.sign(payload, signer.mlDsaSecretKey, {
      context: new TextEncoder().encode(GUARDIAN_CONTEXT),
    });
    return vaultSignatureScVal("guardian", signature);
  }
  return vaultSignatureScVal(signer.role, signer.keypair.sign(Uint8Array.from(payload)));
}

export interface SignVaultAuthEntryParams {
  entry: xdr.SorobanAuthorizationEntry;
  vaultContractId: string;
  signer: VaultSigner;
  validUntilLedgerSeq: number;
  networkPassphrase?: string;
}

/**
 * Sign a vault authorization entry. Uses SDK authorizeEntry with a callback
 * returning { signatureScVal, address } — the SDK's custom-account path,
 * which writes our exact VaultSignature ScVal into the credentials and sets
 * signature_expiration_ledger. Nothing is submitted.
 */
export async function signVaultAuthEntry(
  params: SignVaultAuthEntryParams,
): Promise<xdr.SorobanAuthorizationEntry> {
  return authorizeEntry(
    params.entry,
    async (_preimage, payload) => ({
      signatureScVal: signPayloadForRole(params.signer, payload),
      address: params.vaultContractId,
    }),
    params.validUntilLedgerSeq,
    params.networkPassphrase ?? Networks.TESTNET,
    params.vaultContractId,
  );
}

export interface BuildSignedVaultAuthEntryParams {
  vaultContractId: string;
  functionName: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  signer: VaultSigner;
  nonce: bigint;
  validUntilLedgerSeq: number;
  networkPassphrase?: string;
  authV2?: boolean;
}

export async function buildSignedVaultAuthEntry(
  params: BuildSignedVaultAuthEntryParams,
): Promise<xdr.SorobanAuthorizationEntry> {
  const invocation = buildVaultInvocation(
    params.vaultContractId,
    params.functionName,
    params.args ?? [],
    params.subInvocations ?? [],
  );
  const entry = buildUnsignedVaultAuthEntry({
    vaultContractId: params.vaultContractId,
    invocation,
    nonce: params.nonce,
    authV2: params.authV2,
  });
  return signVaultAuthEntry({
    entry,
    vaultContractId: params.vaultContractId,
    signer: params.signer,
    validUntilLedgerSeq: params.validUntilLedgerSeq,
    networkPassphrase: params.networkPassphrase,
  });
}

/** Extract the VaultSignature ScVal from a signed entry's credentials. */
export function vaultSignatureFromEntry(entry: xdr.SorobanAuthorizationEntry): ParsedVaultSignature {
  const cred = entry.credentials;
  const addrCred =
    cred.type === "sorobanCredentialsAddress"
      ? cred.address
      : cred.type === "sorobanCredentialsAddressV2"
        ? cred.addressV2
        : null;
  if (!addrCred) throw new TypeError(`unsupported credential type: ${cred.type}`);
  return parseVaultSignatureScVal(addrCred.signature);
}
