/** Stroops (1 XLM = 10_000_000 stroops) formatting. Bigint only, no floats. */
export function stroopsToXlm(stroops: bigint): string {
  const neg = stroops < 0n;
  const abs = neg ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}${frac ? "." + frac : ""}`;
}

export function formatStroops(stroops: string): string {
  return BigInt(stroops).toLocaleString("en-US");
}

export function truncateAddress(address: string, head = 8, tail = 6): string {
  if (address.length <= head + tail + 1) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function explorerTxUrl(txHash: string | null): string | null {
  if (!txHash) return null;
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

/** Parse a user-entered XLM amount to stroops; null when invalid. */
export function xlmToStroops(input: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(input.trim());
  if (!m) return null;
  const whole = BigInt(m[1]!);
  const frac = BigInt((m[2] ?? "").padEnd(7, "0") || "0");
  return whole * 10_000_000n + frac;
}

/** Copy full text (never truncated display) with fallback. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback */ }
  try {
    const ta=document.createElement("textarea"); ta.value=text; ta.style.position="fixed"; ta.style.opacity="0";
    document.body.appendChild(ta); ta.select(); const ok=document.execCommand("copy"); ta.remove(); return ok;
  } catch { return false; }
}
export function explorerContractUrl(id:string):string{return `https://stellar.expert/explorer/testnet/contract/${id}`;}

/** Principal still in Blend after the seed (50 XLM swept - 20 recalled) and the
 *  accrual recorded at seed time. The Proof Vault takes no further deposits. */
const SEED_BLEND_PRINCIPAL = 300_000_000n;
const YIELD_NOTE_SEED = "+1,810 stroops accrued at seed, 2026-12-16 · no APY claimed";

/** Accrued since the seed, from the live snapshot only; otherwise the seed reading. */
export function yieldNote(source: string, yieldBalance: string): string {
  const accrued = BigInt(yieldBalance) - SEED_BLEND_PRINCIPAL;
  if (source !== "live" || accrued <= 0n) return YIELD_NOTE_SEED;
  return `+${stroopsToXlm(accrued)} XLM accrued on 30 XLM since 2026-12-16 · live testnet reading, no APY claimed`;
}
