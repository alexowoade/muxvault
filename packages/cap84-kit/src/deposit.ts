import { Account, Asset, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { isValidCustomerAddress } from "./address.js";

export interface SacDepositParams {
  /** Source G... account paying the deposit. */
  sourceAccountId: string;
  /** Current sequence number of the source account (string, as Horizon returns). */
  sourceSequence: string;
  /** Customer W... muxed contract deposit address. */
  destination: string;
  /** Asset to deposit; defaults to native XLM. */
  asset?: Asset;
  /** Amount in stroops (smallest unit). Must be > 0. */
  amountStroops: bigint;
  networkPassphrase?: string;
  /** Transaction fee in stroops; Soroban resource fees are added at simulation. */
  fee?: string;
  /** Seconds the transaction stays valid. Default 300. */
  timeoutSeconds?: number;
}

/**
 * Build an unsigned SAC transfer transaction to a customer W... address.
 * Offline construction only: caller simulates, assembles resource fees,
 * signs and submits. Phase 0 proved addSacTransferOperation keeps the
 * destination as a muxedContract address in the transfer args.
 */
export function buildSacDepositTx(params: SacDepositParams): Transaction {
  if (!isValidCustomerAddress(params.destination)) {
    throw new TypeError(`destination must be a W... customer address, got ${params.destination}`);
  }
  if (params.amountStroops <= 0n) {
    throw new RangeError(`amountStroops must be > 0, got ${params.amountStroops}`);
  }
  const source = new Account(params.sourceAccountId, params.sourceSequence);
  return new TransactionBuilder(source, {
    fee: params.fee ?? "100000",
    networkPassphrase: params.networkPassphrase ?? Networks.TESTNET,
  })
    .addSacTransferOperation(params.destination, params.asset ?? Asset.native(), params.amountStroops)
    .setTimeout(params.timeoutSeconds ?? 300)
    .build();
}
