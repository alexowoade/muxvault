/**
 * Demo script (MOCKED indexer, no on-chain transaction, $0):
 *   npm run demo
 * Starts the gateway on an ephemeral localhost port, requests a
 * resource (402 + CAP-84 W address), tries to unlock with no credit
 * (402 shortfall), seeds a MOCKED sub-ledger credit standing in for an
 * indexed deposit, then unlocks twice metered until credit runs out.
 * In live mode the credit would come from a real SAC transfer to the W
 * address indexed by ledger-api (X402_INDEXER_MODE=ledger-api).
 */
import { loadConfig } from "./config.js";
import { MockIndexer } from "./indexer.js";
import { createGatewayServer } from "./server.js";

async function main(): Promise<void> {
  const config = { ...loadConfig(), port: 0 };
  const indexer = new MockIndexer();
  const { server } = createGatewayServer(config, indexer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no server address");
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    console.log(`[demo] gateway ${base} indexer=mocked (MOCKED, no on-chain deposit)`);
    const first = await fetch(`${base}/resource/market-brief`);
    const required = (await first.json()) as {
      challenge: { challengeId: string; customerId: string; payTo: string; priceStroops: string };
      indexerSource: string;
    };
    console.log(`[demo] GET /resource/market-brief -> HTTP ${first.status}`);
    console.log(`[demo]   payTo (CAP-84 W) ${required.challenge.payTo}`);
    console.log(
      `[demo]   customerId ${required.challenge.customerId} price ${required.challenge.priceStroops} stroops indexerSource=${required.indexerSource}`,
    );

    const unlock = async (label: string) => {
      const res = await fetch(`${base}/resource/market-brief/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: required.challenge.challengeId }),
      });
      const body = (await res.json()) as Record<string, unknown>;
      console.log(`[demo] unlock ${label} -> HTTP ${res.status} ${JSON.stringify(body).slice(0, 320)}`);
      return res.status;
    };

    await unlock("before any credit (expect 402)");
    const price = BigInt(required.challenge.priceStroops);
    indexer.credit(BigInt(required.challenge.customerId), price * 2n);
    console.log(`[demo] seeded MOCKED credit ${price * 2n} stroops (stands in for an indexed deposit)`);
    await unlock("#1 (expect 200, metered)");
    await unlock("#2 (expect 200, credit now exhausted)");
    await unlock("#3 (expect 402 shortfall)");
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
