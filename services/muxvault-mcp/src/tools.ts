import { deriveCustomerAddress } from "@muxvault/cap84-kit";
import { Account, Networks, Operation, rpc, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";

export const PROOF_VAULT = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
export const SANDBOX_VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
export const BLEND_USDC_VAULT = "CBC34A4XVNLKG3WR4VY7CCT4L7T5ABDU4OXDGDAIC7ZAWMPPSN32GWQZ";
const SIM_SOURCE = "GA3YJO47ZB5FIFDNCUOPW6UISGDUB6U2OUUTOORY6JGS2UEX64ENFFGX";
const RECORDED_BALANCES: Record<string, string> = { "1": "1100000000", "2": "800000000" };

export const TOOLS = [
  { name: "derive_customer_address", description: "Derive a CAP-84 W deposit address locally (0 rent). Read-only.", inputSchema: { type: "object", properties: { customerId: { type: "string" }, vault: { type: "string" } }, required: ["customerId"] } },
  { name: "vault_snapshot", description: "Live testnet vault snapshot via simulateTransaction. Nothing submitted, no keys.", inputSchema: { type: "object", properties: { vault: { type: "string" } } } },
  { name: "customer_balance", description: "Recorded seed customer balance with proof links. Labelled recorded, not live.", inputSchema: { type: "object", properties: { customerId: { type: "string" } }, required: ["customerId"] } },
  { name: "reconciliation", description: "Recorded delta-0 reconciliation summary with proof links.", inputSchema: { type: "object", properties: {} } },
  { name: "proof_links", description: "Live site, sandbox, GitHub, video and explorer proof links.", inputSchema: { type: "object", properties: {} } },
] as const;

export function proofLinks() {
  return { network: "testnet", unaudited: true, live: "https://muxvault.pages.dev", sandbox: "https://muxvault.pages.dev/#sandbox", github: "https://github.com/alexowoade/muxvault", video: "https://youtu.be/x4dQdxTIp4g", proofVaultExplorer: `https://stellar.expert/explorer/testnet/contract/${PROOF_VAULT}`, blendUsdcVaultExplorer: `https://stellar.expert/explorer/testnet/contract/${BLEND_USDC_VAULT}`, blendUsdcLabel: "BlendUSDC is Blend test token, never plain USDC; Circle mainnet USDC not proven" };
}
export async function callTool(name: string, args: Record<string, unknown> = {}, deps: { snapshot?: (vault: string) => Promise<unknown> } = {}): Promise<unknown> {
  switch (name) {
    case "derive_customer_address": {
      const vault = typeof args.vault === "string" ? args.vault : SANDBOX_VAULT;
      return { vault, customerId: String(args.customerId), depositAddress: deriveCustomerAddress(vault, BigInt(String(args.customerId))), rentStroops: "0", network: "testnet" };
    }
    case "vault_snapshot": {
      const vault = typeof args.vault === "string" ? args.vault : PROOF_VAULT;
      return deps.snapshot ? deps.snapshot(vault) : liveSnapshot(vault);
    }
    case "customer_balance": {
      const id = String(args.customerId); const balance = RECORDED_BALANCES[id];
      if (!balance) throw new Error(`customer ${id} not in recorded seed; use Judge Sandbox for live deposit attribution`);
      return { customerId: id, balanceStroops: balance, source: "recorded-seed-2026-12-16", depositAddress: deriveCustomerAddress(PROOF_VAULT, BigInt(id)), proof: proofLinks() };
    }
    case "reconciliation":
      return { source: "recorded-seed-2026-12-16", cashflowDeltaStroops: "0", classification: "SOLVENT_WITH_YIELD", customersTotalStroops: "1900000000", onChainTotalStroops: "1900001810", accruedAtSeedStroops: "1810", proof: proofLinks() };
    case "proof_links": return proofLinks();
    default: throw new Error(`unknown tool: ${name}`);
  }
}
async function liveSnapshot(vault: string) {
  const server = new rpc.Server(process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org");
  const tx = new TransactionBuilder(new Account(SIM_SOURCE, "0"), { fee: "100000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: vault, function: "snapshot", args: [] })).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`snapshot simulation failed: ${sim.error}`);
  const value = scValToNative(sim.result!.retval) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) out[k] = typeof v === "object" && v !== null ? JSON.stringify(v, (_x, y) => typeof y === "bigint" ? y.toString() : y) : String(v);
  return { vault, source: "live-rpc-simulateTransaction", latestLedger: sim.latestLedger, snapshot: out, network: "testnet", unaudited: true };
}
