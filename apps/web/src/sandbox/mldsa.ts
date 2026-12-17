import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
export const MLDSA_CONTEXT = new TextEncoder().encode("muxvault-sandbox-v1");
export function flipOneByte(bytes: Uint8Array, index = 16): Uint8Array {
  const out = new Uint8Array(bytes); out[index] = (out[index] ?? 0) ^ 0x01; return out;
}
export interface MlDsaDemo { publicKey: Uint8Array; signature: Uint8Array; message: Uint8Array; localVerify: boolean; tamperVerify: boolean; }
export function runMlDsaDemo(ledger: number): MlDsaDemo {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  const message = new TextEncoder().encode(`muxvault:sandbox:freeze-check:${ledger}`);
  const signature = ml_dsa65.sign(message, secretKey, { context: MLDSA_CONTEXT });
  return { publicKey, signature, message,
    localVerify: ml_dsa65.verify(signature, message, publicKey, { context: MLDSA_CONTEXT }),
    tamperVerify: ml_dsa65.verify(flipOneByte(signature), message, publicKey, { context: MLDSA_CONTEXT }) };
}
import { Account, Networks, Operation, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { ML_DSA_ECHO_VERIFIER_ID, SIM_SOURCE_ACCOUNT, type SandboxConfig } from "./config.js";
export async function simulateEchoVerify(config: SandboxConfig, demo: MlDsaDemo, tamper: boolean): Promise<string> {
  const server = new rpc.Server(config.rpcUrl);
  const source = new Account(SIM_SOURCE_ACCOUNT, "0");
  const sig = tamper ? flipOneByte(demo.signature) : demo.signature;
  const tx = new TransactionBuilder(source, { fee: "1000000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: ML_DSA_ECHO_VERIFIER_ID, function: "verify",
      args: [nativeToScVal(demo.publicKey), nativeToScVal(demo.message), nativeToScVal(sig), nativeToScVal(MLDSA_CONTEXT)] }))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return `Soroban host simulateTransaction: REJECTED ${sim.error.slice(0, 200)}`;
  const cpu = (JSON.parse(JSON.stringify(sim.transactionData?.build() ?? {})) as {resources?:{instructions?:number}}).resources?.instructions;
  return `Soroban host simulateTransaction: OK latestLedger ${sim.latestLedger} cpuInstructions ${cpu ?? "n/a"}`;
}
