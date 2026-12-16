import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { RpcEventLike } from "@muxvault/cap84-kit";

export const VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";
export const TOKEN = "CABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGCK3";
export const ADAPTER = "CACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQLC2U";
export const PAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();
export const PAYEE = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();

function addr(a: string): string {
  return nativeToScVal(Address.fromString(a), { type: "address" }).toXdr("base64");
}
function sym(s: string): string {
  return xdr.ScVal.scvSymbol(s).toXdr("base64");
}

/** SAC transfer event, Protocol 30 map shape {amount, to_muxed_id}. */
export function sacDepositEvent(opts: {
  txHash: string;
  customerId: bigint;
  amount: bigint;
  ledger?: number;
  id?: string;
}): RpcEventLike & { id?: string } {
  return {
    id: opts.id ?? `${opts.txHash}-0`,
    contractId: TOKEN,
    ledger: opts.ledger ?? 1000,
    txHash: opts.txHash,
    topic: [sym("transfer"), addr(PAYER), addr(VAULT)],
    value: nativeToScVal(
      { amount: opts.amount, to_muxed_id: opts.customerId },
      { type: { amount: ["symbol", "i128"], to_muxed_id: ["symbol", "u64"] } },
    ).toXdr("base64"),
  };
}

/** SAC transfer event, plain i128 shape (no muxed id). */
export function sacPlainTransferEvent(opts: {
  txHash: string;
  from: string;
  to: string;
  amount: bigint;
  ledger?: number;
  id?: string;
}): RpcEventLike & { id?: string } {
  return {
    id: opts.id ?? `${opts.txHash}-0`,
    contractId: TOKEN,
    ledger: opts.ledger ?? 1000,
    txHash: opts.txHash,
    topic: [sym("transfer"), addr(opts.from), addr(opts.to)],
    value: nativeToScVal(opts.amount, { type: "i128" }).toXdr("base64"),
  };
}

/** Vault Payout contractevent: topics [payout, customer_id], data map. */
export function vaultPayoutEvent(opts: {
  txHash: string;
  customerId: bigint;
  amount: bigint;
  ledger?: number;
  id?: string;
}): RpcEventLike & { id?: string } {
  return {
    id: opts.id ?? `${opts.txHash}-1`,
    contractId: VAULT,
    ledger: opts.ledger ?? 1001,
    txHash: opts.txHash,
    topic: [sym("payout"), nativeToScVal(opts.customerId, { type: "u64" }).toXdr("base64")],
    value: nativeToScVal(
      { amount: opts.amount, to: Address.fromString(PAYEE) },
      { type: { amount: ["symbol", "i128"], to: ["symbol", "address"] } },
    ).toXdr("base64"),
  };
}

export function vaultAmountEvent(
  name: "sweep" | "recall",
  opts: { txHash: string; amount: bigint; ledger?: number; id?: string },
): RpcEventLike & { id?: string } {
  return {
    id: opts.id ?? `${opts.txHash}-1`,
    contractId: VAULT,
    ledger: opts.ledger ?? 1002,
    txHash: opts.txHash,
    topic: [sym(name)],
    value: nativeToScVal(
      { amount: opts.amount },
      { type: { amount: ["symbol", "i128"] } },
    ).toXdr("base64"),
  };
}

/** Adapter SimYield contractevent: topics [sim_yield, account], data map. */
export function simYieldEvent(opts: {
  txHash: string;
  amount: bigint;
  ledger?: number;
}): RpcEventLike & { id?: string } {
  return {
    id: `${opts.txHash}-1`,
    contractId: ADAPTER,
    ledger: opts.ledger ?? 1003,
    txHash: opts.txHash,
    topic: [sym("sim_yield"), addr(VAULT)],
    value: nativeToScVal(
      { amount: opts.amount, from: Address.fromString(PAYER) },
      { type: { amount: ["symbol", "i128"], from: ["symbol", "address"] } },
    ).toXdr("base64"),
  };
}

export function horizonCreditedEffect(opts: {
  txHash: string;
  customerId: bigint | null;
  amountDecimal: string;
  pagingToken: string;
}): Record<string, unknown> {
  return {
    type: "contract_credited",
    contract: VAULT,
    contract_muxed_id: opts.customerId?.toString() ?? null,
    amount: opts.amountDecimal,
    transaction_hash: opts.txHash,
    paging_token: opts.pagingToken,
  };
}
