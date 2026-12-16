import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLEND_TESTNET_V2_POOL_ID,
  TESTNET_ASSETS,
  assetByContractId,
  formatAmount,
  formatAssetAmount,
  getAsset,
  parseAmount,
  parseAssetAmount,
} from "../src/assets.js";
import { runCli } from "../src/cli.js";

const VAULT = "CAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2VTVF";
const W1 = "WAGCXXLR2WHRD5L3T2UEBQYSKBSOJG6LWCOOESM7ZPD4IPWJE3Y2UAAAAAAAAAAAAFCA6";

test("asset config: testnet ids, BlendUSDC never plain USDC, Circle not a reserve", () => {
  assert.equal(BLEND_TESTNET_V2_POOL_ID, "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF");
  assert.equal(getAsset("XLM").contractId, "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC");
  assert.equal(getAsset("BlendUSDC").contractId, "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU");
  assert.equal(getAsset("CircleUSDC-testnet").contractId, "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
  for (const asset of Object.values(TESTNET_ASSETS)) {
    assert.equal(asset.decimals, 7);
    assert.equal(asset.network, "testnet");
    assert.equal(assetByContractId(asset.contractId)?.id, asset.id);
  }
  assert.equal(getAsset("BlendUSDC").symbol, "BlendUSDC");
  assert.equal(getAsset("BlendUSDC").blendReserveIndex, 3);
  assert.equal(getAsset("XLM").blendReserveIndex, 0);
  assert.equal(getAsset("CircleUSDC-testnet").blendReserveIndex, null);
  assert.equal(getAsset("CircleUSDC-testnet").blendPoolId, null);
  assert.equal(assetByContractId(VAULT), null);
  assert.equal(assetByContractId("garbage"), null);
});

test("format/parse: exact 7-decimal, no rounding, rejects garbage", () => {
  assert.equal(formatAmount(0n), "0.0000000");
  assert.equal(formatAmount(1n), "0.0000001");
  assert.equal(formatAmount(15_000_000n), "1.5000000");
  assert.equal(formatAmount(15_000_000n, 7, { trimTrailingZeros: true }), "1.5");
  assert.equal(formatAmount(20_000_000n, 7, { trimTrailingZeros: true }), "2");
  assert.equal(formatAmount(-15_000_000n), "-1.5000000");
  assert.equal(formatAmount(1_234_567_890_123n), "123456.7890123");
  assert.equal(formatAssetAmount(getAsset("BlendUSDC"), 15_000_000n, { trimTrailingZeros: true, withSymbol: true }), "1.5 BlendUSDC");

  assert.equal(parseAmount("0"), 0n);
  assert.equal(parseAmount("1.5"), 15_000_000n);
  assert.equal(parseAmount("0.0000001"), 1n);
  assert.equal(parseAmount(".5"), 5_000_000n);
  assert.equal(parseAmount("-2.25"), -22_500_000n);
  assert.equal(parseAssetAmount(getAsset("XLM"), "195"), 1_950_000_000n);
  for (const bad of ["", " ", "1 ", "1e3", "1,000", "1.00000001", "abc", "1.2.3", "+1", "--1", "NaN", "0x10"]) {
    assert.throws(() => parseAmount(bad), /unparseable|fractional/, JSON.stringify(bad));
  }
  // Roundtrip on exact values incl. i128-scale.
  for (const v of [0n, 1n, -1n, 9_999_999n, 10_000_000n, (1n << 100n) + 12345n, -((1n << 100n) + 1n)]) {
    assert.equal(parseAmount(formatAmount(v)), v);
    assert.equal(parseAmount(formatAmount(v, 7, { trimTrailingZeros: true })), v);
  }
});

async function cli(argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, { stdout: (l) => out.push(l), stderr: (l) => err.push(l) });
  return { code, out, err };
}

test("cli encode/decode/inspect roundtrip + error codes", async () => {
  const enc = await cli(["encode", VAULT, "1"]);
  assert.equal(enc.code, 0);
  assert.equal(enc.out[0], W1); // recorded customer-1 W address
  const encJson = await cli(["encode", VAULT, "42", "--json"]);
  assert.equal(JSON.parse(encJson.out[0]!).customer, "42");

  const dec = await cli(["decode", W1]);
  assert.equal(dec.code, 0);
  assert.deepEqual(JSON.parse(dec.out[0]!), { vault: VAULT, customer: "1", address: W1 });

  assert.equal(JSON.parse((await cli(["inspect", W1])).out[0]!).type, "muxed-contract");
  assert.equal(JSON.parse((await cli(["inspect", VAULT])).out[0]!).type, "contract");
  assert.equal((await cli(["inspect", "garbage"])).code, 1);
  assert.equal((await cli(["decode", VAULT])).code, 1);
  assert.equal((await cli(["encode", VAULT, "-1"])).code, 1);
  assert.equal((await cli(["encode", VAULT, (1n << 64n).toString()])).code, 1);
  assert.equal((await cli(["encode", VAULT])).code, 2);
  assert.equal((await cli(["bogus"])).code, 2);
  assert.equal((await cli(["--help"])).code, 0);
});

test("cli runs as a real process via tsx (bin entrypoint shape)", () => {
  const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = execFileSync("npx", ["tsx", "src/cli.ts", "encode", VAULT, "1"], {
    cwd: pkgRoot,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(out.trim(), W1);
});
