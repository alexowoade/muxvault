/**
 * Judge Sandbox configuration. TESTNET ONLY: there is deliberately no
 * network switcher and no mainnet passphrase/URL anywhere in the
 * sandbox. Defaults are the verified testnet deployment
 * (deployments/sandbox.json Judge Sandbox vault, 2026-12-16); VITE_* env can repoint the
 * vault/token after a redeploy, still testnet only.
 */
export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const EXPLORER_TX_BASE = "https://stellar.expert/explorer/testnet/tx";

export const DEFAULT_VAULT_CONTRACT_ID =
  "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
export const DEFAULT_ADAPTER_CONTRACT_ID =
  "CCRFYRPL4V6VQO2LZNN322AROXJ7QIH5EN7I2G3LSFKBI5WZAVBDP5XR";
/** Native XLM SAC on testnet: the current vault token. */
export const XLM_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
/** Blend TestnetV2 pool + BlendUSDC reserve (verified live 2026-12-16).
 *  BlendUSDC is Blend's testnet test token, never plain USDC. */
export const BLEND_TESTNET_POOL_ID =
  "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";
export const BLEND_USDC_TESTNET_ID =
  "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU";
/** Seed payout recipients (each vault allowlists its own) and deployer
 *  (simulation source account only; public addresses, no keys in this UI). */
export const SANDBOX_ALLOWLISTED_RECIPIENT = "GA7GDX74GD6K53I542JIBJIHCAIOQM3TMZXCOOBAPHLLP2SOTCA727X6";
export const PROOF_ALLOWLISTED_RECIPIENT = "GAT355G4TOQLNCUG76JDMSKLTKU5LUEI7RSA2SCRXXVBIFNNZFJ3Z5FP";
export const SIM_SOURCE_ACCOUNT = "GA3YJO47ZB5FIFDNCUOPW6UISGDUB6U2OUUTOORY6JGS2UEX64ENFFGX";

export interface SandboxConfig {
  vaultContractId: string;
  adapterContractId: string;
  tokenContractId: string;
  tokenLabel: string;
  rpcUrl: string;
  friendbotUrl: string;
}

export function sandboxConfig(env: Record<string, string | undefined> = {}): SandboxConfig {
  const tokenContractId = env.VITE_TOKEN_CONTRACT_ID || XLM_SAC_TESTNET;
  return {
    vaultContractId: env.VITE_VAULT_CONTRACT_ID || DEFAULT_VAULT_CONTRACT_ID,
    adapterContractId: env.VITE_ADAPTER_CONTRACT_ID || DEFAULT_ADAPTER_CONTRACT_ID,
    tokenContractId,
    tokenLabel:
      env.VITE_TOKEN_LABEL ||
      (tokenContractId === BLEND_USDC_TESTNET_ID
        ? "BlendUSDC (Blend test token, testnet)"
        : tokenContractId === XLM_SAC_TESTNET
          ? "native XLM (testnet SAC)"
          : "configured testnet token"),
    rpcUrl: env.VITE_RPC_URL || RPC_URL,
    friendbotUrl: env.VITE_FRIENDBOT_URL || FRIENDBOT_URL,
  };
}

/** Verified Proof Vault: immutable seed, e2e target. Judge deposits must
 *  never land here; selector defaults to sandbox for deposits. */
export const PROOF_VAULT_CONTRACT_ID = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
export const PROOF_ADAPTER_CONTRACT_ID = "CAJJ4GFHGRMFUZPSBKFETTTB74U6MIPFHBVWCGR3VDRPZA2CFFJO3ACD";
export const VAULT_WASM_HASH = "7203dce6b0cb5e2f016619874a7dfa531d8f497f36b542fb69fe160b55ac7ab9";
export type VaultChoice = "sandbox" | "proof";
export const VAULTS: Record<VaultChoice, { label: string; vaultContractId: string; adapterContractId: string; allowlistedRecipient: string; depositsAllowed: boolean }> = {
  sandbox: { label: "Judge Sandbox Vault (deposits here)", vaultContractId: DEFAULT_VAULT_CONTRACT_ID, adapterContractId: DEFAULT_ADAPTER_CONTRACT_ID, allowlistedRecipient: SANDBOX_ALLOWLISTED_RECIPIENT, depositsAllowed: true },
  proof: { label: "Verified Proof Vault (immutable, no deposits)", vaultContractId: PROOF_VAULT_CONTRACT_ID, adapterContractId: PROOF_ADAPTER_CONTRACT_ID, allowlistedRecipient: PROOF_ALLOWLISTED_RECIPIENT, depositsAllowed: false },
};
/** Recorded VaultFrozen host-simulation trace from proof seed, labelled
 *  recorded, not live: payout while frozen rejected Error(Contract, #7),
 *  freeze tx 11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b,
 *  unfreeze tx 146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41. */
export const RECORDED_VAULT_FROZEN_TRACE = "recorded (not live): guardian freeze 11f452ee… -> payout simulation Error(Contract, #7) VaultFrozen -> admin unfreeze 146ee69b…";
/** Stateless ML-DSA echo verifier (testnet, deployed 2026-12-17, caller-supplied key, never authorization). */
export const ML_DSA_ECHO_VERIFIER_ID = "CADOHBV5ORZKETOSQUXT6NPU3HWKROSR6D6BCNGEQIAMZ47KIVZCMT56";
/** BN254 Groth16 solvency verifier, anchored-root + nullifier replay guard (testnet, deployed 2026-12-17, DEV SINGLE-PARTY SETUP, never real funds). Live Proof Vault nullifier already consumed on-chain; Step 7 replay simulate must reject Error(Contract, #4). */
export const SOLVENCY_VERIFIER_ID = "CCTRRORSX6VIV6JM4D7OB5AYVKSZ2BVNPGQ6X5VV37HA4MU7RIARDWRY";
/** Real on-chain anchor_root tx that anchored the live Proof Vault root. */
export const ZK_ANCHOR_TX = "fe6531221bb13a11dc1f6b47e1cadc7d55dec400b74492c49253d33a5b18ce0a";
/** Real on-chain verify_and_consume tx that spent the live nullifier. */
export const ZK_CONSUME_TX = "519214202cccb0763dfe1d73fb6085d0dbeea42bdddd8e5b3876eb5de18333a7";
