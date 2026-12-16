import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { deriveCustomerAddress } from "../src/address.js";
import { buildSacDepositTx } from "../src/deposit.js";
import { decodeRpcSacTransferEvent, decodeSacTransferEvent } from "../src/events.js";

const VAULT = "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM";
const CUSTOMER = deriveCustomerAddress(VAULT, 42n);

test("SAC deposit tx keeps W... destination in transfer args", () => {
  const source = Keypair.random();
  const tx = buildSacDepositTx({
    sourceAccountId: source.publicKey(),
    sourceSequence: "100",
    destination: CUSTOMER,
    amountStroops: 5_000_000n,
  });
  assert.equal(tx.operations.length, 1);
  const op = tx.operations[0] as unknown as { type: string; func: xdr.HostFunction };
  assert.equal(op.type, "invokeHostFunction");
  assert.equal(op.func.type, "hostFunctionTypeInvokeContract");
  if (op.func.type !== "hostFunctionTypeInvokeContract") throw new Error("unreachable");
  const invoke = op.func.invokeContract;
  assert.equal(invoke.functionName.toString(), "transfer");
  const args = invoke.args;
  const destArg = args[1]!;
  if (destArg.type !== "scvAddress") throw new Error("destination arg is not an address");
  const dest = Address.fromScAddress(destArg.address);
  assert.equal(dest.toString(), CUSTOMER);
  assert.equal(dest.type, "muxedContract");
});

test("deposit builder rejects non-W destination and non-positive amount", () => {
  const source = Keypair.random();
  assert.throws(
    () => buildSacDepositTx({ sourceAccountId: source.publicKey(), sourceSequence: "1", destination: VAULT, amountStroops: 1n }),
    TypeError,
  );
  assert.throws(
    () => buildSacDepositTx({ sourceAccountId: source.publicKey(), sourceSequence: "1", destination: CUSTOMER, amountStroops: 0n }),
    RangeError,
  );
});

function addrScVal(a: string): xdr.ScVal {
  return nativeToScVal(Address.fromString(a), { type: "address" });
}

test("decode muxed SAC transfer event -> attributed deposit", () => {
  const from = Keypair.random().publicKey();
  const topics = [xdr.ScVal.scvSymbol("transfer"), addrScVal(from), addrScVal(VAULT)];
  const data = nativeToScVal(
    { amount: 7_500_000n, to_muxed_id: 42n },
    { type: { amount: ["symbol", "i128"], to_muxed_id: ["symbol", "u64"] } },
  );
  const ev = decodeSacTransferEvent(topics, data, VAULT);
  assert.equal(ev.kind, "deposit");
  assert.equal(ev.from, from);
  assert.equal(ev.to, VAULT);
  assert.equal(ev.toMuxedId, 42n);
  assert.equal(ev.amount, 7_500_000n);
});

test("decode plain i128 transfer to vault -> unattributed, id null", () => {
  const from = Keypair.random().publicKey();
  const topics = [xdr.ScVal.scvSymbol("transfer"), addrScVal(from), addrScVal(VAULT)];
  const ev = decodeSacTransferEvent(topics, nativeToScVal(100n, { type: "i128" }), VAULT);
  assert.equal(ev.kind, "deposit_unattributed");
  assert.equal(ev.toMuxedId, null);
});

test("decode payout from vault and RPC-shaped base64 event", () => {
  const to = Keypair.random().publicKey();
  const topics = [xdr.ScVal.scvSymbol("transfer"), addrScVal(VAULT), addrScVal(to)];
  const data = nativeToScVal(250n, { type: "i128" });
  assert.equal(decodeSacTransferEvent(topics, data, VAULT).kind, "payout");
  const rpc = decodeRpcSacTransferEvent(
    {
      topic: topics.map((t) => t.toXdr("base64")),
      value: data.toXdr("base64"),
      contractId: VAULT,
      ledger: 12345,
    },
    VAULT,
  );
  assert.equal(rpc.kind, "payout");
  assert.equal(rpc.ledger, 12345);
  assert.equal(rpc.amount, 250n);
});

test("decode bytes/string to_muxed_id (muxed account) -> unattributed, no throw", () => {
  // Observed live on testnet native SAC: to_muxed_id can be bytes/string
  // for muxed-account transfers; only scvU64 is a CAP-84 customer id.
  const from = Keypair.random().publicKey();
  const topics = [xdr.ScVal.scvSymbol("transfer"), addrScVal(from), addrScVal(VAULT)];
  const data = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(100n, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("to_muxed_id"), val: xdr.ScVal.scvBytes(Buffer.alloc(32, 7)) }),
  ]);
  const ev = decodeSacTransferEvent(topics, data, VAULT);
  assert.equal(ev.kind, "deposit_unattributed");
  assert.equal(ev.toMuxedId, null);
  assert.equal(ev.amount, 100n);
});
