/**
 * Friendbot burner deposit flow (browser, Stellar TESTNET only).
 *
 * Generates an ephemeral testnet keypair in memory (secret never
 * displayed, never stored, never sent anywhere except signing locally),
 * funds it via Friendbot, builds a SAC transfer of the vault token to
 * the customer's CAP-84 W... address, simulates, signs, submits, then
 * polls getTransaction until SUCCESS/FAILED and polls getEvents for the
 * SAC transfer event carrying to_muxed_id.
 *
 * Honesty rules enforced by the state machine:
 * - "confirmed" is reachable ONLY after getTransaction reports SUCCESS.
 * - A submitted hash is shown as pending, with explorer link, never as
 *   success.
 * - If the attribution event is not observed within the poll window,
 *   the result says so ("attribution pending"), it does not claim the
 *   sub-ledger credited the customer.
 * - Every failure names its stage. Friendbot funds native XLM only; if
 *   the vault token is BlendUSDC the burner has none and simulation
 *   fails honestly (Blend faucet funding is not automated here).
 */
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type Transaction,
} from "@stellar/stellar-sdk";
import { EXPLORER_TX_BASE, XLM_SAC_TESTNET, type SandboxConfig } from "./config.js";

export type BurnerStage =
  | "idle"
  | "generating"
  | "funding-friendbot"
  | "building"
  | "simulating"
  | "submitting"
  | "polling-tx"
  | "polling-event"
  | "confirmed"
  | "failed";

export interface BurnerState {
  stage: BurnerStage;
  detail: string;
  burnerPublicKey: string | null;
  wAddress: string;
  customerId: string;
  amountStroops: string;
  txHash: string | null;
  explorerUrl: string | null;
  ledger: number | null;
  /** true only when the SAC event with matching to_muxed_id was seen. */
  eventObserved: boolean;
  /** Confirmed on-chain but attribution event not yet observed. */
  attributionPending: boolean;
  error: string | null;
  rawEvent?: string | null;
}

export interface BurnerDeps {
  generate(): { publicKey: string; sign: (tx: Transaction) => void };
  friendbotFund(publicKey: string): Promise<void>;
  getSequence(publicKey: string): Promise<string>;
  simulate(tx: Transaction): Promise<{ error: string | null; assembled: Transaction | null }>;
  send(tx: Transaction): Promise<{ hash: string; status: string; error: string | null }>;
  pollTx(hash: string): Promise<{ status: string; ledger: number | null }>;
  pollEvent(args: {
    customerId: bigint;
    txHash: string;
    fromLedger: number;
  }): Promise<{ found: boolean; ledger: number | null; rawEvent?: string | null }>;
  sleep(ms: number): Promise<void>;
}

export const MAX_BURNER_DEPOSIT_STROOPS = 1000n * 10_000_000n;

export interface BurnerOptions {
  txPollAttempts?: number;
  eventPollAttempts?: number;
  pollIntervalMs?: number;
}

export async function runBurnerDeposit(
  config: SandboxConfig,
  deps: BurnerDeps,
  input: { wAddress: string; customerId: bigint; amountStroops: bigint },
  onUpdate: (state: BurnerState) => void = () => {},
  options: BurnerOptions = {},
): Promise<BurnerState> {
  const txPollAttempts = options.txPollAttempts ?? 30;
  const eventPollAttempts = options.eventPollAttempts ?? 30;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  let state: BurnerState = {
    stage: "idle",
    detail: "not started",
    burnerPublicKey: null,
    wAddress: input.wAddress,
    customerId: input.customerId.toString(),
    amountStroops: input.amountStroops.toString(),
    txHash: null,
    explorerUrl: null,
    ledger: null,
    eventObserved: false,
    attributionPending: false,
    error: null,
  };
  const emit = (patch: Partial<BurnerState>): BurnerState => {
    state = { ...state, ...patch };
    onUpdate(state);
    return state;
  };
  const fail = (stage: BurnerStage, err: unknown): BurnerState =>
    emit({
      stage: "failed",
      detail: `failed at ${stage}`,
      error: err instanceof Error ? err.message : String(err),
    });

  if (input.amountStroops <= 0n) return fail("building", new Error("deposit amount must be > 0"));
  if (input.amountStroops > MAX_BURNER_DEPOSIT_STROOPS) {
    return fail("building", new Error("burner deposit capped at 1000 token units (testnet demo)"));
  }
  if (!input.wAddress.startsWith("W")) return fail("building", new Error("destination must be a W... address"));

  emit({ stage: "generating", detail: "generating ephemeral testnet burner keypair (in memory only)" });
  const burner = deps.generate();
  emit({ burnerPublicKey: burner.publicKey });

  try {
    emit({ stage: "funding-friendbot", detail: "requesting Friendbot funding (testnet XLM)" });
    await deps.friendbotFund(burner.publicKey);
  } catch (err) {
    return fail("funding-friendbot", err);
  }

  let tx: Transaction;
  try {
    emit({ stage: "building", detail: `building SAC transfer to ${input.wAddress.slice(0, 12)}…` });
    const sequence = await deps.getSequence(burner.publicKey);
    const source = new Account(burner.publicKey, sequence);
    const builder = new TransactionBuilder(source, {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    });
    if (config.tokenContractId === XLM_SAC_TESTNET) {
      builder.addSacTransferOperation(input.wAddress, Asset.native(), input.amountStroops);
    } else {
      builder.addOperation(
        Operation.invokeContractFunction({
          contract: config.tokenContractId,
          function: "transfer",
          args: [
            new Address(burner.publicKey).toScVal(),
            new Address(input.wAddress).toScVal(),
            nativeToScVal(input.amountStroops, { type: "i128" }),
          ],
        }),
      );
    }
    tx = builder.setTimeout(300).build();
  } catch (err) {
    return fail("building", err);
  }

  let assembled: Transaction;
  try {
    emit({ stage: "simulating", detail: "simulateTransaction (resource fees + auth recording)" });
    const sim = await deps.simulate(tx);
    if (sim.error || !sim.assembled) {
      return fail("simulating", new Error(sim.error ?? "simulation returned no assembled transaction"));
    }
    assembled = sim.assembled;
  } catch (err) {
    return fail("simulating", err);
  }

  let hash: string;
  try {
    emit({ stage: "submitting", detail: "signing locally and submitting to testnet RPC" });
    burner.sign(assembled);
    const sent = await deps.send(assembled);
    hash = sent.hash;
    emit({
      txHash: hash || null,
      explorerUrl: hash ? `${EXPLORER_TX_BASE}/${hash}` : null,
      detail: `submitted (status ${sent.status}); NOT confirmed yet`,
    });
    if (sent.error || sent.status === "ERROR") {
      return fail("submitting", new Error(sent.error ?? `sendTransaction status ${sent.status}`));
    }
    if (!hash) return fail("submitting", new Error("sendTransaction returned no hash"));
  } catch (err) {
    return fail("submitting", err);
  }

  let ledger: number | null = null;
  try {
    emit({ stage: "polling-tx", detail: "polling getTransaction until SUCCESS or FAILED" });
    let status = "NOT_FOUND";
    for (let attempt = 0; attempt < txPollAttempts; attempt++) {
      const polled = await deps.pollTx(hash);
      status = polled.status;
      if (status === "SUCCESS") {
        ledger = polled.ledger;
        break;
      }
      if (status === "FAILED") {
        return fail("polling-tx", new Error(`transaction FAILED on-chain (hash ${hash})`));
      }
      if (attempt < txPollAttempts - 1) await deps.sleep(pollIntervalMs);
    }
    if (status !== "SUCCESS") {
      return fail(
        "polling-tx",
        new Error(`transaction not confirmed after ${txPollAttempts} polls (last status ${status}); check explorer, do not assume success`),
      );
    }
  } catch (err) {
    return fail("polling-tx", err);
  }

  emit({
    stage: "polling-event",
    ledger,
    detail: `confirmed on-chain at ledger ${ledger ?? "?"}; polling SAC events for to_muxed_id=${input.customerId.toString()}`,
  });
  let eventObserved = false;
  let eventLedger: number | null = null;
  let rawEvent: string | null = null;
  for (let attempt = 0; attempt < eventPollAttempts; attempt++) {
    emit({
      stage: "polling-event",
      detail: `confirmed on-chain at ledger ${ledger ?? "?"}; checking attribution (attempt ${attempt + 1}/${eventPollAttempts}) for to_muxed_id=${input.customerId.toString()}`,
    });
    try {
      // Re-query the tx each round: RPC event indexing can lag the
      // transaction result, and a fresh ledger anchors the event scan.
      const txNow = await deps.pollTx(hash);
      if (txNow.status === "SUCCESS" && txNow.ledger) ledger = txNow.ledger;
      const found = await deps.pollEvent({
        customerId: input.customerId,
        txHash: hash,
        fromLedger: Math.max(1, (ledger ?? 1) - 2),
      });
      if (found.found) {
        eventObserved = true;
        eventLedger = found.ledger;
        rawEvent = found.rawEvent ?? null;
        break;
      }
    } catch {
      // One failed poll does not end the window; keep retrying.
    }
    if (attempt < eventPollAttempts - 1) {
      await deps.sleep(Math.min(pollIntervalMs * 1.5 ** attempt, 5000));
    }
  }

  return emit({
    stage: "confirmed",
    ledger: eventLedger ?? ledger,
    eventObserved,
    attributionPending: !eventObserved,
    rawEvent,
    detail: eventObserved
      ? `confirmed: SAC transfer event with to_muxed_id=${input.customerId.toString()} observed at ledger ${eventLedger ?? ledger ?? "?"}`
      : "confirmed on-chain, but attribution event not observed yet; sub-ledger credit is pending indexer observation, not claimed here",
  });
}


/** Re-check attribution for an already-confirmed deposit (retry button). */
export async function recheckAttribution(
  deps: BurnerDeps,
  args: { customerId: bigint; txHash: string; fromLedger: number },
  attempts = 15,
): Promise<{ found: boolean; ledger: number | null; rawEvent?: string | null }> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const txNow = await deps.pollTx(args.txHash);
      const fromLedger = txNow.ledger ? Math.max(1, txNow.ledger - 2) : args.fromLedger;
      const found = await deps.pollEvent({ ...args, fromLedger });
      if (found.found) return found;
    } catch { /* keep retrying */ }
    if (attempt < attempts - 1) await deps.sleep(Math.min(2000 * 1.5 ** attempt, 5000));
  }
  return { found: false, ledger: null };
}

/** Real testnet deps. Secret key lives only in this closure. */
export function createBurnerDeps(config: SandboxConfig): BurnerDeps {
  const server = new rpc.Server(config.rpcUrl);
  return {
    generate() {
      const keypair = Keypair.random();
      return {
        publicKey: keypair.publicKey(),
        sign: (tx: Transaction) => tx.sign(keypair),
      };
    },
    async friendbotFund(publicKey: string) {
      const res = await fetch(`${config.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`);
      if (!res.ok) {
        const body = await res.text();
        if (!body.includes("createAccountAlreadyExist")) {
          throw new Error(`Friendbot HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
      }
    },
    async getSequence(publicKey: string) {
      const account = await server.getAccount(publicKey);
      return account.sequenceNumber();
    },
    async simulate(tx: Transaction) {
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return { error: sim.error, assembled: null };
      return { error: null, assembled: rpc.assembleTransaction(tx, sim).build() };
    },
    async send(tx: Transaction) {
      const sent = await server.sendTransaction(tx);
      return {
        hash: sent.hash,
        status: sent.status,
        error:
          sent.status === "ERROR"
            ? `sendTransaction ERROR${sent.errorResult ? `: ${sent.errorResult.toXDR("base64")}` : ""}`
            : null,
      };
    },
    async pollTx(hash: string) {
      const result = await server.getTransaction(hash);
      return {
        status: result.status,
        ledger: result.status === "SUCCESS" ? result.ledger : null,
      };
    },
    async pollEvent({ customerId, txHash, fromLedger }) {
      // Paginate: the native XLM SAC emits many events per ledger, so
      // the deposit event is often beyond the first page. Scanning
      // only page 1 was the attribution-pending bug.
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        // Only SAC transfers whose recipient is the vault, so the deposit
        // is normally on page 1 instead of behind network-wide traffic.
        const filters = [{
          type: "contract" as const,
          contractIds: [config.tokenContractId],
          topics: [[
            nativeToScVal("transfer", { type: "symbol" }).toXdr("base64"),
            "*",
            new Address(config.vaultContractId).toScVal().toXdr("base64"),
            "*",
          ]],
        }];
        const events = cursor
          ? await server.getEvents({ cursor, filters, limit: 1000 })
          : await server.getEvents({ startLedger: fromLedger, filters, limit: 1000 });
        for (const event of events.events) {
        if (event.txHash !== txHash) continue;
        try {
          const value = scValToNative(event.value) as Record<string, unknown> | bigint;
          if (typeof value === "object" && value !== null && "to_muxed_id" in value) {
            const muxed = value.to_muxed_id;
            // Only scvU64 (bigint) is a CAP-84 customer id.
            if (typeof muxed === "bigint" && muxed === customerId) {
              return { found: true, ledger: event.ledger, rawEvent: JSON.stringify({ledger:event.ledger,contractId:event.contractId?.toString(),topic:event.topic.map(t=>{try{return String(scValToNative(t))}catch{return t.toXDR("base64")}}),value:{amount:String((value as any).amount),to_muxed_id:String(muxed)}},null,2) };
            }
          }
        } catch {
          /* unparseable event value: keep scanning */
        }
        }
        if (!events.cursor || events.events.length === 0) break;
        const last = events.events[events.events.length - 1];
        if (last && last.ledger > fromLedger + 5) break;
        cursor = events.cursor;
      }
      return { found: false, ledger: null };
    },
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
