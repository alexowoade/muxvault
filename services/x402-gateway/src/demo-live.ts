/**
 * LIVE x402 demo against the Judge Sandbox vault on Stellar TESTNET ($0):
 *   npm run demo:live
 * What is live: the 402 challenge's CAP-84 W address, a real Friendbot-funded
 * SAC transfer of 2x price to that W address, and credit lookup by scanning
 * real SAC events (to_muxed_id) from testnet RPC (indexerSource
 * "live-rpc-events"). What is demo-scope: the resource content, in-memory
 * challenge/spend tracking, and a bounded event scan from a start ledger
 * (ledger-api is the durable indexer). Nothing is mocked: if the deposit
 * does not land, the unlock stays 402 and this script fails loudly.
 * The burner secret exists only in this process's memory, is never printed,
 * and the public record is written to deployments/x402-live-demo.json.
 */
import { randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { buildSacDepositTx } from "@muxvault/cap84-kit";
import { loadConfig, TESTNET_PASSPHRASE } from "./config.js";
import { RpcEventIndexer } from "./indexer.js";
import { createGatewayServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const rpcUrl = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
  const friendbotUrl = process.env.FRIENDBOT_URL ?? "https://friendbot.stellar.org";
  const server = new rpc.Server(rpcUrl);
  const latest = await server.getLatestLedger();
  const startLedger = latest.sequence - 2;
  // Fresh customer id per run so prior deposits can never pre-credit us.
  const customerIdBase = 9_000_000n + BigInt(randomInt(1, 1_000_000_000));
  const config = { ...loadConfig(), port: 0, customerIdBase, indexerMode: "rpc-events" as const, rpcUrl, startLedger };
  const indexer = new RpcEventIndexer({
    rpcUrl, tokenContractId: config.tokenContractId,
    vaultContractId: config.vaultContractId, startLedger,
  });
  const { server: http } = createGatewayServer(config, indexer);
  await new Promise<void>((res) => http.listen(0, "127.0.0.1", res));
  const addr = http.address();
  if (!addr || typeof addr === "string") throw new Error("no server address");
  const base = `http://127.0.0.1:${addr.port}`;
  const transcript: string[] = [];
  const log = (line: string) => { transcript.push(line); console.log(`[x402-live] ${line}`); };
  try {
    log(`gateway ${base} indexer=live-rpc-events vault=${config.vaultContractId} (Judge Sandbox, testnet) startLedger=${startLedger}`);
    const first = await fetch(`${base}/resource/market-brief`);
    const required = (await first.json()) as any;
    const { challengeId, customerId, payTo, priceStroops } = required.challenge;
    log(`GET /resource/market-brief -> HTTP ${first.status} payTo=${payTo} customerId=${customerId} price=${priceStroops} stroops indexerSource=${required.indexerSource}`);
    if (first.status !== 402 || required.indexerSource !== "live-rpc-events") throw new Error("expected live 402 challenge");

    const unlock = async (label: string, key?: string) => {
      const res = await fetch(`${base}/resource/market-brief/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify({ challengeId }),
      });
      const body = (await res.json()) as any;
      log(`unlock ${label} -> HTTP ${res.status} ${JSON.stringify(body.receipt ?? body).slice(0, 300)}`);
      return { status: res.status, body };
    };

    const before = await unlock("before deposit (expect 402, live scan finds 0)");
    if (before.status !== 402) throw new Error("unlock before deposit must be 402");

    const burner = Keypair.random(); // secret never printed or stored
    log(`burner ${burner.publicKey()} (public only) requesting Friendbot funding`);
    const fb = await fetch(`${friendbotUrl}/?addr=${encodeURIComponent(burner.publicKey())}`);
    if (!fb.ok) throw new Error(`Friendbot HTTP ${fb.status}`);
    const account = await server.getAccount(burner.publicKey());
    const amount = BigInt(priceStroops) * 2n;
    const tx = buildSacDepositTx({
      sourceAccountId: burner.publicKey(), sourceSequence: account.sequenceNumber(),
      destination: payTo, amountStroops: amount, networkPassphrase: TESTNET_PASSPHRASE,
    });
    const local = TransactionBuilder.fromXDR(tx.toXDR(), TESTNET_PASSPHRASE) as import("@stellar/stellar-sdk").Transaction;
    const sim = await server.simulateTransaction(local);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
    const assembled = rpc.assembleTransaction(local, sim).build();
    assembled.sign(burner);
    const sent = await server.sendTransaction(assembled);
    if (sent.status === "ERROR" || !sent.hash) throw new Error(`sendTransaction ${sent.status}`);
    log(`deposit ${amount} stroops to W address submitted tx=${sent.hash} (pending, not yet success)`);
    let ledger: number | null = null;
    for (let i = 0; i < 30; i++) {
      const got = await server.getTransaction(sent.hash);
      if (got.status === "SUCCESS") { ledger = got.ledger; break; }
      if (got.status === "FAILED") throw new Error(`deposit tx FAILED ${sent.hash}`);
      await sleep(2000);
    }
    if (ledger === null) throw new Error("deposit not confirmed after polling; do not assume success");
    log(`deposit confirmed SUCCESS ledger=${ledger} https://stellar.expert/explorer/testnet/tx/${sent.hash}`);

    let firstUnlock = await unlock("#1 (expect 200 once RPC event scan sees to_muxed_id)", "live-demo-1");
    for (let i = 0; i < 15 && firstUnlock.status !== 200; i++) {
      await sleep(2000);
      firstUnlock = await unlock(`#1 retry ${i + 1}`, "live-demo-1");
    }
    if (firstUnlock.status !== 200) throw new Error("live unlock never credited; deposit tx is real but attribution not observed");
    const replay = await unlock("#1 idempotent replay (expect 200 replayed, no double charge)", "live-demo-1");
    const second = await unlock("#2 (expect 200, credit now exhausted)");
    const third = await unlock("#3 (expect 402 shortfall)");
    if (replay.body.receipt?.replayed !== true || second.status !== 200 || third.status !== 402) {
      throw new Error(`unexpected metered sequence replay=${replay.status} second=${second.status} third=${third.status}`);
    }

    const record = {
      network: "stellar:testnet", live: true, mocked: false,
      indexerSource: "live-rpc-events",
      demoScope: "resource content + in-memory challenge/spend tracking + bounded RPC event scan; ledger-api is the durable indexer",
      vaultContractId: config.vaultContractId, tokenContractId: config.tokenContractId,
      customerId, payToWAddress: payTo, priceStroops,
      depositStroops: amount.toString(), depositTxHash: sent.hash, depositLedger: ledger,
      explorerTxUrl: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
      burnerPublicKey: burner.publicKey(), startLedger,
      unlocks: { beforeDeposit: before.status, first: firstUnlock.status, replayReplayed: true, second: second.status, third: third.status },
      recordedAt: new Date().toISOString(), transcript,
    };
    const out = resolve(dirname(fileURLToPath(import.meta.url)), "../../../deployments/x402-live-demo.json");
    writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
    log(`record written deployments/x402-live-demo.json tx=${sent.hash}`);
  } finally {
    http.close();
  }
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
