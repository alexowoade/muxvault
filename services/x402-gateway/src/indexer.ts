/**
 * Sub-ledger credit lookup for the x402 gateway.
 *
 * Two implementations, always labelled in every gateway response:
 * - MockIndexer ("mocked"): in-memory credits seeded by tests/demo.
 *   NO on-chain deposit exists behind these numbers. Never present a
 *   mocked unlock as a live payment.
 * - LedgerApiIndexer ("live-ledger-api"): reads GET /customers/:id from
 *   services/ledger-api, whose balances come from its RPC event indexer
 *   over the testnet vault. This is the live path; it requires the
 *   challenge customer id to exist as a provisioned ledger-api customer
 *   (POST /customers with customerId) before deposits are attributed.
 * - RpcEventIndexer ("live-rpc-events"): scans SAC transfer events
 *   directly from testnet RPC getEvents from a start ledger and sums
 *   deposits whose to_muxed_id matches. Live, but a bounded scan (RPC
 *   retention ~7 days); ledger-api is the durable production indexer.
 */
export type IndexerSource = "mocked" | "live-ledger-api" | "live-rpc-events";

export interface CreditLookup {
  /** Total stroops credited to this customer id in the sub-ledger. */
  creditedStroops: bigint;
  source: IndexerSource;
  /** Human-readable provenance, echoed to clients verbatim. */
  detail: string;
}

export interface SubLedgerIndexer {
  readonly source: IndexerSource;
  /** null = customer unknown to the indexer (no credit recorded). */
  getCredit(customerId: bigint): Promise<CreditLookup | null>;
}

export class MockIndexer implements SubLedgerIndexer {
  readonly source = "mocked" as const;
  private readonly credits = new Map<string, bigint>();

  constructor(seed: Record<string, bigint> = {}) {
    for (const [id, amount] of Object.entries(seed)) this.credits.set(id, amount);
  }

  /** Test/demo only: pretend a deposit was indexed. Labelled mocked. */
  credit(customerId: bigint, amountStroops: bigint): void {
    const key = customerId.toString();
    this.credits.set(key, (this.credits.get(key) ?? 0n) + amountStroops);
  }

  async getCredit(customerId: bigint): Promise<CreditLookup | null> {
    const credited = this.credits.get(customerId.toString());
    if (credited === undefined) return null;
    return {
      creditedStroops: credited,
      source: this.source,
      detail: "MOCKED indexer: in-memory credit, no on-chain deposit was checked",
    };
  }
}

export class LedgerApiIndexer implements SubLedgerIndexer {
  readonly source = "live-ledger-api" as const;
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async getCredit(customerId: bigint): Promise<CreditLookup | null> {
    const res = await this.fetchFn(`${this.baseUrl}/customers/${customerId.toString()}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`ledger-api GET /customers/${customerId} -> HTTP ${res.status}`);
    const body = (await res.json()) as { balanceStroops?: string };
    if (typeof body.balanceStroops !== "string" || !/^-?\d+$/.test(body.balanceStroops)) {
      throw new Error("ledger-api customer response missing integer balanceStroops");
    }
    return {
      creditedStroops: BigInt(body.balanceStroops),
      source: this.source,
      detail: "live ledger-api sub-ledger balance (RPC-indexed testnet deposits)",
    };
  }
}

import { decodeRpcSacTransferEvent, type RpcEventLike } from "@muxvault/cap84-kit";
import { rpc } from "@stellar/stellar-sdk";

export interface RpcEventIndexerOptions {
  rpcUrl: string;
  tokenContractId: string;
  vaultContractId: string;
  /** Scan SAC events from this ledger (inclusive). Must be inside RPC retention. */
  startLedger: number;
  /** Injectable for tests; default reads testnet RPC getEvents with cursor paging. */
  fetchEvents?: () => Promise<RpcEventLike[]>;
}

/** Live credit lookup straight from SAC events. Sums only deposits to the
 * vault whose to_muxed_id is exactly this customer id; unattributed and
 * foreign events never count. Returns 0 (not null) when the scan succeeds
 * and nothing has landed yet, so the gateway answers insufficient-credit. */
export class RpcEventIndexer implements SubLedgerIndexer {
  readonly source = "live-rpc-events" as const;
  constructor(private readonly opts: RpcEventIndexerOptions) {}

  private async fetchAll(): Promise<RpcEventLike[]> {
    if (this.opts.fetchEvents) return this.opts.fetchEvents();
    const server = new rpc.Server(this.opts.rpcUrl);
    const out: RpcEventLike[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await server.getEvents({
        ...(cursor ? { cursor } : { startLedger: this.opts.startLedger }),
        filters: [{ type: "contract", contractIds: [this.opts.tokenContractId] }],
        limit: 100,
      });
      out.push(...(res.events as unknown as RpcEventLike[]));
      if (res.events.length < 100 || !res.cursor) break;
      cursor = res.cursor;
    }
    return out;
  }

  async getCredit(customerId: bigint): Promise<CreditLookup | null> {
    let credited = 0n;
    let matched = 0;
    for (const event of await this.fetchAll()) {
      let decoded;
      try {
        decoded = decodeRpcSacTransferEvent(event, this.opts.vaultContractId);
      } catch {
        continue; // foreign SAC event shape: never guessed, never counted
      }
      if (decoded.kind === "deposit" && decoded.toMuxedId === customerId) {
        credited += decoded.amount;
        matched++;
      }
    }
    return {
      creditedStroops: credited,
      source: this.source,
      detail:
        `live RPC SAC-event scan from ledger ${this.opts.startLedger}: ` +
        `${matched} deposit(s) with to_muxed_id=${customerId} to sandbox vault`,
    };
  }
}
