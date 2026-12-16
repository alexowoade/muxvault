import { isValidContractId } from "./address.js";

/**
 * Per-asset configuration, Stellar TESTNET only (mainnet dropped
 * 2026-12-16). Every asset here has 7 decimals; amounts are stroops
 * (1 unit = 10_000_000 stroops) as bigint everywhere.
 *
 * Labelling rule: the Blend testnet pool's dollar reserve is BlendUSDC,
 * Blend's own test token — never call it plain "USDC". Circle USDC on
 * testnet is a different SAC and is NOT a reserve in the Blend
 * TestnetV2 pool (verified live 2026-12-16, see V2-PLAN.md §1.1/§3).
 */

/** Blend TestnetV2 lending pool (blend-utils testnet.contracts.json). */
export const BLEND_TESTNET_V2_POOL_ID =
  "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";

export type AssetId = "XLM" | "BlendUSDC" | "CircleUSDC-testnet";

export interface AssetConfig {
  id: AssetId;
  /** Display symbol. BlendUSDC is never shortened to USDC. */
  symbol: string;
  /** Human label, network-qualified where ambiguity is possible. */
  label: string;
  network: "testnet";
  /** SAC contract id on testnet. */
  contractId: string;
  decimals: 7;
  /** Blend TestnetV2 reserve index, or null if not a pool reserve.
   *  Read live from get_reserve_list() 2026-12-16; re-verify before use,
   *  never trust this over get_reserve().config.index on chain. */
  blendReserveIndex: number | null;
  /** Blend pool this asset can be supplied to, or null. */
  blendPoolId: string | null;
}

export const TESTNET_ASSETS: Readonly<Record<AssetId, AssetConfig>> = Object.freeze({
  XLM: Object.freeze({
    id: "XLM",
    symbol: "XLM",
    label: "XLM (native, testnet SAC)",
    network: "testnet",
    contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    decimals: 7,
    blendReserveIndex: 0,
    blendPoolId: BLEND_TESTNET_V2_POOL_ID,
  }),
  BlendUSDC: Object.freeze({
    id: "BlendUSDC",
    symbol: "BlendUSDC",
    label: "BlendUSDC (Blend test token, testnet)",
    network: "testnet",
    contractId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
    decimals: 7,
    blendReserveIndex: 3,
    blendPoolId: BLEND_TESTNET_V2_POOL_ID,
  }),
  "CircleUSDC-testnet": Object.freeze({
    id: "CircleUSDC-testnet",
    symbol: "USDC",
    label: "Circle USDC (testnet)",
    network: "testnet",
    contractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    decimals: 7,
    // Not a reserve in the Blend TestnetV2 pool; supplying it there fails.
    blendReserveIndex: null,
    blendPoolId: null,
  }),
});

export function getAsset(id: AssetId): AssetConfig {
  const asset = TESTNET_ASSETS[id];
  if (!asset) throw new RangeError(`unknown asset id: ${String(id)}`);
  return asset;
}

export function assetByContractId(contractId: string): AssetConfig | null {
  if (!isValidContractId(contractId)) return null;
  for (const asset of Object.values(TESTNET_ASSETS)) {
    if (asset.contractId === contractId) return asset;
  }
  return null;
}

export const STROOPS_PER_UNIT = 10_000_000n;

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError(`decimals must be an integer 0..18, got ${decimals}`);
  }
}

/**
 * Format stroops as a decimal string. Exact by default (all 7 fractional
 * digits, e.g. 15_000_000n -> "1.5000000"); trimTrailingZeros gives the
 * shortest exact form ("1.5", "2"). Never rounds, never uses floats.
 */
export function formatAmount(
  stroops: bigint,
  decimals = 7,
  opts: { trimTrailingZeros?: boolean } = {},
): string {
  if (typeof stroops !== "bigint") throw new TypeError(`stroops must be bigint, got ${typeof stroops}`);
  assertDecimals(decimals);
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  let out = decimals === 0 ? whole.toString() : `${whole.toString()}.${frac}`;
  if (opts.trimTrailingZeros && out.includes(".")) {
    out = out.replace(/0+$/, "").replace(/\.$/, "");
  }
  return negative && abs !== 0n ? `-${out}` : out;
}

/**
 * Parse a decimal string to stroops, exactly. Rejects exponent notation,
 * thousands separators, surrounding whitespace, more fractional digits
 * than `decimals` (no silent rounding of money), and empty/garbage input.
 * Accepts "2", "1.5", "0.0000001", ".5", and a leading "-".
 */
export function parseAmount(text: string, decimals = 7): bigint {
  assertDecimals(decimals);
  if (typeof text !== "string") throw new TypeError(`amount must be a string, got ${typeof text}`);
  const match = /^(-?)(?:(\d+)(?:\.(\d+))?|\.(\d+))$/.exec(text);
  if (!match) throw new RangeError(`unparseable amount: ${JSON.stringify(text)}`);
  const fracDigits = match[3] ?? match[4] ?? "";
  if (fracDigits.length > decimals) {
    throw new RangeError(
      `amount has ${fracDigits.length} fractional digits, max ${decimals}: ${JSON.stringify(text)}`,
    );
  }
  const scale = 10n ** BigInt(decimals);
  const whole = BigInt(match[2] ?? "0") * scale;
  const frac = BigInt(fracDigits.padEnd(decimals, "0") || "0");
  const value = whole + frac;
  return match[1] === "-" ? -value : value;
}

/** formatAmount bound to an asset's decimals; optional symbol suffix. */
export function formatAssetAmount(
  asset: AssetConfig,
  stroops: bigint,
  opts: { trimTrailingZeros?: boolean; withSymbol?: boolean } = {},
): string {
  const text = formatAmount(stroops, asset.decimals, opts);
  return opts.withSymbol ? `${text} ${asset.symbol}` : text;
}

/** parseAmount bound to an asset's decimals (7 for every testnet asset). */
export function parseAssetAmount(asset: AssetConfig, text: string): bigint {
  return parseAmount(text, asset.decimals);
}
