/**
 * Simulation-only policy rejection proofs against the live testnet vault.
 * Host simulation (simulateTransaction) ONLY: nothing is signed for
 * submission, nothing is submitted, no state changes. Unsigned simulation
 * runs in auth-recording mode, so require_auth is recorded, not enforced;
 * the contract policy checks after it still execute and reject.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, rpc, type xdr } from "@stellar/stellar-sdk";
import { addr, buildInvokeTx, DEPLOY_DIR, i128, loadState, server, u64, withRetry } from "./lib.js";

const XLM = 10_000_000n;

interface Case {
  name: string;
  fn: string;
  args: xdr.ScVal[];
  expectedError: string;
  expectedCode: number;
  detail: string;
}

async function main(): Promise<void> {
  const state = loadState();
  const vault = state.contracts?.omnibusVault?.contractId;
  const adapter = state.contracts?.yieldVaultAdapter?.contractId;
  const deployerPub = state.accounts?.deployer;
  const allowlisted = state.accounts?.payoutRecipient;
  if (!vault || !adapter || !deployerPub || !allowlisted) {
    throw new Error("deployments/testnet.json missing vault/adapter/accounts");
  }
  const source = Keypair.fromPublicKey(deployerPub); // public only, never signs

  const cases: Case[] = [
    {
      name: "exceeds_max_tx",
      fn: "payout",
      args: [u64(1n), addr(allowlisted), i128(51n * XLM)],
      expectedError: "ExceedsMaxTx",
      expectedCode: 10,
      detail: "payout 51 XLM to allowlisted recipient, policy max_tx 50 XLM",
    },
    {
      name: "recipient_not_allowlisted",
      fn: "payout",
      args: [u64(1n), addr(adapter), i128(1n * XLM)],
      expectedError: "RecipientNotAllowlisted",
      expectedCode: 9,
      detail: "payout 1 XLM to yield adapter address, not on recipient allowlist",
    },
    {
      name: "reserve_floor_breach",
      fn: "sweep_to_yield",
      args: [i128(160n * XLM)],
      expectedError: "ReserveFloorBreach",
      expectedCode: 12,
      detail: "sweep full liquid 160 XLM, reserve floor 2000 bps of 195 XLM total",
    },
  ];

  const proofs = [];
  for (const c of cases) {
    const tx = await buildInvokeTx(source, vault, c.fn, c.args);
    const sim = await withRetry("simulate policy proof", () => server.simulateTransaction(tx));
    const error = rpc.Api.isSimulationError(sim) ? sim.error : null;
    const matched = error !== null && error.includes(`Error(Contract, #${c.expectedCode})`);
    proofs.push({
      case: c.name,
      function: c.fn,
      detail: c.detail,
      expectedError: c.expectedError,
      expectedCode: c.expectedCode,
      simulationError: error,
      matched,
      submitted: false,
    });
    console.log(`${c.name}: matched=${matched} error=${error}`);
    if (!matched) throw new Error(`policy proof ${c.name} did not match expected rejection`);
  }

  const record = {
    network: "testnet",
    vaultContractId: vault,
    method:
      "simulateTransaction only (unsigned, auth-recording mode); no transaction signed or submitted, no state change",
    capturedAt: new Date().toISOString(),
    proofs,
  };
  const out = join(DEPLOY_DIR, "policy-proofs.json");
  writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  console.log(`Wrote ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
