/** Browser demo: these objects mirror x402 402/200 messages but are built
 *  locally and never sent over HTTP. The settlement they carry is a real
 *  testnet payment. The HTTP server is services/x402-gateway. */
export interface X402Challenge { status: 402; scheme: "exact"; network: "stellar:testnet"; asset: string; amount: string; payTo: string; invoiceId: string; resource: string; }
export function buildX402Challenge(asset: string, payTo: string, invoiceId: string): X402Challenge {
  return { status: 402, scheme: "exact", network: "stellar:testnet", asset, amount: "1000000", payTo, invoiceId, resource: "/x402/solvency-attestation" };
}
export function unlockReceipt(ch: X402Challenge, txHash: string, ledger: number | null) {
  return { status: 200, resource: ch.resource, invoiceId: ch.invoiceId, amountStroops: ch.amount,
    settlement: { txHash, ledger, to_muxed_id: ch.invoiceId, attributionObserved: true },
    label: "REAL TESTNET SAC SETTLEMENT · receipt built in browser, not an HTTP response" };
}
