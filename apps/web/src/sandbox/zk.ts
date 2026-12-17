/**
 * Sandbox Step 7: Proof C, BN254 Groth16 ZK solvency on the Soroban host.
 *
 * Embeds the deterministic test fixture (proof + public inputs) from
 * contracts/solvency-verifier so judges verify live via
 * simulateTransaction with zero snarkjs runtime in the browser.
 * Public inputs: [merkleRoot, nullifierHash, minBalanceThreshold]
 * (threshold 0x3b9aca00 = 1,000,000,000 stroops). Private witness
 * (customerId, balance, salt, Merkle path) never leaves the fixture.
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
  a: "2d792cc871dc6bb4068b09deb3882b9328941b609b88117d95234ffbf5ac1e741b411ed21f9475071f33dbb6f7024630b3a0ac63ac693bc1481895523f6e42c5",
  b: "002b37bd4550eb8be62d1530a2cc783e2939ecb05e8a397137e443b4480ac3b402e05e87f55436a47d1674c21c90e6ea73d9e638be820b4293019d27d2cbf02a0d1275092bf6e958d6c12d6f01d93b67441dca43a13a7ac7558b56cb77e92659100cf4e219a4270fda0c3605a45b1160c895dea0f7ce907b8b83083a69ac064a",
  c: "29b7dbe41c0fcf175b476c797c81599be5a3f9225c46fe5c9db0e8c47c2807e906aada3a9be11683964a45cbeffa46da8e32a7c914b05011e21bf115b9326bea",
} as const;
export const ZK_PUBLIC_INPUTS_HEX = [
  "2ed5317d8d001114297c1cfa754b4e8fd2bd1a6cd6e72c4e04715e54365e89de", // merkleRoot
  "1f36eb29822b9d642e4c009939f811eff8375825d2cbeba7ac26254005645c1e", // nullifierHash
  "000000000000000000000000000000000000000000000000000000003b9aca00", // minBalanceThreshold = 1e9 stroops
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
 *  Valid fixture returns Ok(true); tampered threshold returns Ok(false). */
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
 *  fixture nullifier must reject #4, flipped root must reject #3. */
export async function simulateZkConsume(config: SandboxConfig, mode: "replay" | "rootMismatch"): Promise<ZkSimResult> {
  const sim = await simulate(config, "verify_and_consume", [
    proofScVal(),
    xdr.ScVal.scvVec(zkConsumeInputs(mode).map((b) => nativeToScVal(b))),
  ]);
  const expected = mode === "replay"
    ? "Error(Contract, #4) NullifierAlreadySpent (fixture nullifier spent in consume tx " + ZK_CONSUME_TX + ")"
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
