/**
 * Sandbox Step 7: Proof C, BN254 Groth16 private balance-threshold proof on
 * the Soroban host. Proves one record in the anchored root has balance >=
 * threshold; it does not prove vault solvency (see circuits/README.md).
 *
 * Embeds the live Proof Vault proof (fixtures/live-proof-soroban.json):
 * Poseidon root over the real Proof Vault seed customer balances
 * (110 + 80 XLM) with private >=128-bit random salts kept in gitignored
 * build/, anchored on-chain via anchor_root. Judges verify live via
 * simulateTransaction with zero snarkjs runtime in the browser.
 * Public inputs: [merkleRoot, nullifierHash, minBalanceThreshold]
 * (threshold 0x1dcd6500 = 500,000,000 stroops; both seed customers
 * clear it, so the threshold alone does not identify the prover).
 * Private witness (customerId, balance, salt, Merkle path) is never
 * committed. Balances are public seed records; the salt stops leaf
 * brute-forcing.
 *
 * DEV SINGLE-PARTY SETUP · NOT FOR REAL FUNDS: the Groth16 trusted
 * setup was single-party for this hackathon build; a production
 * deployment needs a real multi-party ceremony (see
 * docs/ZK-SPRINT2-KILLGATE.md).
 */
import { Account, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { SIM_SOURCE_ACCOUNT, SOLVENCY_VERIFIER_ID, ZK_CONSUME_TX, type SandboxConfig } from "./config.js";

export const ZK_LABEL = "DEV SINGLE-PARTY SETUP · NOT FOR REAL FUNDS";
export const ZK_VK_FINGERPRINT_HEX =
  "39b3fe375fe8f9f2276f117827d13ce470795af3dcb9120853f40894a3193ac2";
/** Uncompressed BN254 points, soroban-bn254-ethereum-uncompressed-big-endian-v1. */
export const ZK_PROOF_HEX = {
  a: "1ca2aa2b43e9e48bbb46ce4591b1bc225424a9a63aa2c90de4d7a05a4589c5c42412fb5378e3b2651ad77ef7fc158c095fb411d31f47fefb02c6b834a0f3aea0",
  b: "1d1ec0ffed27c5355a9ff55ae2ecc283178ee95b032fed82c8aa28f20b9132451ab10ba947827dc9c9335ed6fb4fc3331deada270ab8f18a2e879d4142c9b92321dddcd0b2e0a9ec60ea099e7fba54b486f6fe1b0f5df196fa988492ac7d47a80f98007f6be3d13cee03df51e2728879b40a7aef1d1a96cdf0a56db80d41b8e4",
  c: "29feb80004c9de35193920108784c4c7559a7869622f054003dcd7d6b1d6d4b129bfd5fd96cf05de8dabed26f4f74e5fbb119282bc33506a05e5712c6a8dcaf9",
} as const;
export const ZK_PUBLIC_INPUTS_HEX = [
  "1c2fc7fa78c4b761194780293c17ef2ddb8427ef929acb117ce26054d899f854", // merkleRoot (live Proof Vault root, anchored on-chain)
  "2c1ae0f6f2b25699d6b1b1c1d5a0a7b971862c6615937b392a4e1fdeb5dfbf1a", // nullifierHash (spent on-chain, replay rejects #4)
  "000000000000000000000000000000000000000000000000000000001dcd6500", // minBalanceThreshold = 500,000,000 stroops
] as const;

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Public inputs for verify_proof; tamper flips 1 bit in the threshold
 *  (minBalanceThreshold +1 stroop), which must return Ok(false). */
export function zkPublicInputs(tamperThreshold: boolean): Uint8Array[] {
  const inputs = ZK_PUBLIC_INPUTS_HEX.map(hexToBytes);
  if (tamperThreshold) inputs[2]![31] = (inputs[2]![31] ?? 0) ^ 0x01;
  return inputs;
}

/** Public inputs for verify_and_consume replay/root checks. "replay"
 *  reuses the exact fixture inputs whose nullifier was already spent
 *  on-chain (ZK_CONSUME_TX): host must reject Error(Contract, #4)
 *  NullifierAlreadySpent. "rootMismatch" flips 1 bit in merkleRoot:
 *  host must reject Error(Contract, #3) RootMismatch. Both are
 *  simulateTransaction only, so judges can click indefinitely with
 *  zero state collision. */
export function zkConsumeInputs(mode: "replay" | "rootMismatch"): Uint8Array[] {
  const inputs = ZK_PUBLIC_INPUTS_HEX.map(hexToBytes);
  if (mode === "rootMismatch") inputs[0]![31] = (inputs[0]![31] ?? 0) ^ 0x01;
  return inputs;
}

function proofScVal(): xdr.ScVal {
  const entry = (key: string, hex: string) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: nativeToScVal(hexToBytes(hex)) });
  return xdr.ScVal.scvMap([entry("a", ZK_PROOF_HEX.a), entry("b", ZK_PROOF_HEX.b), entry("c", ZK_PROOF_HEX.c)]);
}

export interface ZkSimResult {
  ok: boolean | null;
  cpuInstructions: number | null;
  latestLedger: number | null;
  vkFingerprint: string | null;
  detail: string;
}

async function simulate(config: SandboxConfig, fn: string, args: xdr.ScVal[]) {
  const server = new rpc.Server(config.rpcUrl);
  const source = new Account(SIM_SOURCE_ACCOUNT, "0");
  const tx = new TransactionBuilder(source, { fee: "1000000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: SOLVENCY_VERIFIER_ID, function: fn, args }))
    .setTimeout(60)
    .build();
  return server.simulateTransaction(tx);
}

/** Live simulateTransaction verify_proof (+ vk_fingerprint) on testnet.
 *  Valid live proof returns Ok(true); tampered threshold returns Ok(false). */
export async function simulateZkVerify(config: SandboxConfig, tamperThreshold: boolean): Promise<ZkSimResult> {
  const sim = await simulate(config, "verify_proof", [
    proofScVal(),
    xdr.ScVal.scvVec(zkPublicInputs(tamperThreshold).map((b) => nativeToScVal(b))),
  ]);
  if (rpc.Api.isSimulationError(sim)) {
    return { ok: null, cpuInstructions: null, latestLedger: sim.latestLedger ?? null, vkFingerprint: null,
      detail: `Soroban host simulateTransaction: ERROR ${sim.error.slice(0, 200)}` };
  }
  const retval = sim.result?.retval;
  const ok = retval ? (scValToNative(retval) as boolean) : null;
  const cpu = (JSON.parse(JSON.stringify(sim.transactionData?.build() ?? {})) as {resources?:{instructions?:number}}).resources?.instructions ?? null;
  let vkFingerprint: string | null = null;
  try {
    const vkSim = await simulate(config, "vk_fingerprint", []);
    if (!rpc.Api.isSimulationError(vkSim) && vkSim.result?.retval) {
      const bytes = scValToNative(vkSim.result.retval) as Uint8Array;
      vkFingerprint = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch { /* fingerprint is display-only; embedded constant shown instead */ }
  return {
    ok, cpuInstructions: cpu, latestLedger: sim.latestLedger, vkFingerprint,
    detail: `Soroban host simulateTransaction verify_proof: Ok(${String(ok)}) · cpuInstructions ${cpu ?? "n/a"} · latestLedger ${sim.latestLedger} · vk_fingerprint ${vkFingerprint ?? ZK_VK_FINGERPRINT_HEX}`,
  };
}

/** Live simulateTransaction verify_and_consume: replay of the spent
 *  spent live nullifier must reject #4, flipped root must reject #3. */
export async function simulateZkConsume(config: SandboxConfig, mode: "replay" | "rootMismatch"): Promise<ZkSimResult> {
  const sim = await simulate(config, "verify_and_consume", [
    proofScVal(),
    xdr.ScVal.scvVec(zkConsumeInputs(mode).map((b) => nativeToScVal(b))),
  ]);
  const expected = mode === "replay"
    ? "Error(Contract, #4) NullifierAlreadySpent (live nullifier spent in consume tx " + ZK_CONSUME_TX + ")"
    : "Error(Contract, #3) RootMismatch (root != anchored root)";
  if (rpc.Api.isSimulationError(sim)) {
    return { ok: false, cpuInstructions: null, latestLedger: sim.latestLedger ?? null, vkFingerprint: null,
      detail: `Soroban host simulateTransaction verify_and_consume (${mode}): REJECTED ${sim.error.slice(0, 200)} · expected ${expected} · latestLedger ${sim.latestLedger}` };
  }
  const retval = sim.result?.retval;
  const ok = retval ? (scValToNative(retval) as boolean) : null;
  return { ok, cpuInstructions: null, latestLedger: sim.latestLedger, vkFingerprint: null,
    detail: `Soroban host simulateTransaction verify_and_consume (${mode}): Ok(${String(ok)}) · UNEXPECTED, expected ${expected} · latestLedger ${sim.latestLedger}` };
}
