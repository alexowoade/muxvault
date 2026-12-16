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
