import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";

export type SacTransferKind = "deposit" | "deposit_unattributed" | "payout" | "other";

export interface SacTransferEvent {
  kind: SacTransferKind;
  from: string;
  /** Base C.../G... address from the event topic (never W...). */
  to: string;
  /** CAP-84 customer id, present only when the transfer targeted a W... address. */
  toMuxedId: bigint | null;
  amount: bigint;
  contractId?: string;
  ledger?: number;
  txHash?: string;
}

/** Loose RPC getEvents event shape; topic/value may be ScVal or base64 XDR. */
export interface RpcEventLike {
  topic?: unknown[];
  topics?: unknown[];
  value?: unknown;
  data?: unknown;
  contractId?: string;
  ledger?: number;
  txHash?: string;
}

function toScVal(v: unknown): xdr.ScVal {
  if (typeof v === "string") return xdr.ScVal.fromXdr(v, "base64");
  if (v && typeof v === "object" && "type" in v) return v as xdr.ScVal;
  throw new TypeError(`cannot interpret value as ScVal: ${String(v)}`);
}

function addressOf(v: xdr.ScVal): string {
  if (v.type !== "scvAddress") throw new TypeError(`expected address ScVal, got ${v.type}`);
  return Address.fromScAddress(v.address).toString();
}

function amountAndMuxedId(data: xdr.ScVal): { amount: bigint; toMuxedId: bigint | null } {
  if (data.type === "scvI128") {
    return { amount: BigInt(scValToNative(data)), toMuxedId: null };
  }
  if (data.type === "scvMap") {
    let amount: bigint | null = null;
    let toMuxedId: bigint | null = null;
    for (const entry of data.map ?? []) {
      const key = entry.key;
      const keyName = key.type === "scvSymbol" ? key.sym.toString() : key.type === "scvString" ? key.str.toString() : "";
      if (keyName === "amount") amount = BigInt(scValToNative(entry.val));
      if (keyName === "to_muxed_id") {
        // CAP-84 customer ids are u64. Live testnet SAC events also carry
        // bytes/string muxed-account ids; those are not CAP-84 customers,
        // so report null (unattributed) instead of throwing.
        toMuxedId = entry.val.type === "scvU64" ? BigInt(scValToNative(entry.val)) : null;
      }
    }
    if (amount === null) throw new Error("SAC transfer event data map has no amount");
    return { amount, toMuxedId };
  }
  throw new TypeError(`unexpected SAC transfer event data type: ${data.type}`);
}

/**
 * Decode a SAC `transfer` event. Topics: [Symbol("transfer"), from, to];
 * data: i128 amount, or (Protocol 30, muxed destination) a map
 * { amount, to_muxed_id }. Missing to_muxed_id is reported honestly as
 * null / deposit_unattributed, never guessed.
 */
export function decodeSacTransferEvent(
  topics: xdr.ScVal[],
  data: xdr.ScVal,
  vaultContractId?: string,
): SacTransferEvent {
  if (topics.length < 3) throw new Error(`SAC transfer event needs 3 topics, got ${topics.length}`);
  const t0 = topics[0]!;
  const name = t0.type === "scvSymbol" ? t0.sym.toString() : "";
  if (name !== "transfer") throw new Error(`not a SAC transfer event: topic0=${name}`);
  const from = addressOf(topics[1]!);
  const to = addressOf(topics[2]!);
  const { amount, toMuxedId } = amountAndMuxedId(data);
  let kind: SacTransferKind = "other";
  if (vaultContractId) {
    if (to === vaultContractId) kind = toMuxedId !== null ? "deposit" : "deposit_unattributed";
    else if (from === vaultContractId) kind = "payout";
  } else if (toMuxedId !== null) {
    kind = "deposit";
  }
  return { kind, from, to, toMuxedId, amount };
}

/** Decode an RPC getEvents-shaped event object. */
export function decodeRpcSacTransferEvent(event: RpcEventLike, vaultContractId?: string): SacTransferEvent {
  const rawTopics = event.topic ?? event.topics;
  if (!rawTopics) throw new Error("RPC event has no topic/topics array");
  const rawData = event.value ?? event.data;
  if (rawData === undefined) throw new Error("RPC event has no value/data");
  const decoded = decodeSacTransferEvent(rawTopics.map(toScVal), toScVal(rawData), vaultContractId);
  return { ...decoded, contractId: event.contractId, ledger: event.ledger, txHash: event.txHash };
}
