import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { buildReconciliationReceipt } from "@muxvault/cap84-kit";
import type { LedgerDb } from "./db.js";
import type { EntryKind, LedgerEntry, SnapshotView } from "./types.js";

export interface ServerDeps {
  db: LedgerDb;
  vaultContractId: string | null;
  snapshotFixture: SnapshotView | null;
  /** When true, POST /customers is refused with 403. */
  readOnly?: boolean;
}

const ENTRY_KINDS: EntryKind[] = ["deposit", "payout", "sweep", "recall", "yield", "unattributed"];

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function entryJson(e: LedgerEntry): Record<string, unknown> {
  return { ...e };
}

/**
 * HTTP API on node:http (no framework: the surface is small and local-demo
 * only). NO AUTHENTICATION and no signing keys or payout/sweep/freeze
 * endpoints exist here; the only mutating route is POST /customers.
 * main.ts binds 127.0.0.1 by default (HOST overrides) and READ_ONLY=true
 * disables POST /customers. All bigint amounts are decimal strings.
 */
export function createLedgerServer(deps: ServerDeps): { server: Server; emitEntry: (e: LedgerEntry) => void } {
  const sseClients = new Set<ServerResponse>();

  const emitEntry = (entry: LedgerEntry): void => {
    const line = `event: entry\ndata: ${JSON.stringify(entryJson(entry))}\n\n`;
    for (const res of sseClients) res.write(line);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = req.method ?? "GET";

      if (method === "GET" && path === "/health") {
        return sendJson(res, 200, {
          ok: true,
          entries: deps.db.entryCount(),
          customers: deps.db.listCustomers().length,
          cursors: deps.db.allCursors(),
          vaultContractId: deps.vaultContractId,
        });
      }

      if (method === "GET" && path === "/customers") {
        return sendJson(res, 200, {
          customers: deps.db.listCustomers().map((c) => ({
            ...c,
            balanceStroops: deps.db.customerBalance(c.id).toString(),
          })),
        });
      }

      if (method === "POST" && path === "/customers") {
        if (deps.readOnly) {
          return sendJson(res, 403, { error: "read-only mode: POST /customers disabled" });
        }
        if (!deps.vaultContractId) {
          return sendJson(res, 503, { error: "VAULT_CONTRACT_ID not configured" });
        }
        const body = await readJsonBody(req);
        const label = typeof body.label === "string" && body.label ? body.label : "customer";
        const requestedId =
          body.customerId !== undefined ? BigInt(String(body.customerId)) : undefined;
        try {
          const customer = deps.db.provisionCustomer(deps.vaultContractId, label, requestedId);
          return sendJson(res, 201, { ...customer, balanceStroops: "0" });
        } catch (err) {
          return sendJson(res, 409, { error: err instanceof Error ? err.message : String(err) });
        }
      }

      const customerMatch = /^\/customers\/(\d+)$/.exec(path);
      if (method === "GET" && customerMatch) {
        const customer = deps.db.getCustomer(customerMatch[1]!);
        if (!customer) return sendJson(res, 404, { error: "customer not found" });
        return sendJson(res, 200, {
          ...customer,
          balanceStroops: deps.db.customerBalance(customer.id).toString(),
        });
      }

      if (method === "GET" && path === "/entries") {
        const kindParam = url.searchParams.get("kind") ?? undefined;
        if (kindParam && !ENTRY_KINDS.includes(kindParam as EntryKind)) {
          return sendJson(res, 400, { error: `kind must be one of ${ENTRY_KINDS.join(",")}` });
        }
        const limitParam = url.searchParams.get("limit");
        const entries = deps.db.listEntries({
          customerId: url.searchParams.get("customer") ?? undefined,
          kind: kindParam as EntryKind | undefined,
          limit: limitParam ? Number(limitParam) : undefined,
        });
        return sendJson(res, 200, { entries: entries.map(entryJson) });
      }

      if (method === "GET" && path === "/reconcile") {
        if (!deps.vaultContractId) {
          return sendJson(res, 503, { error: "VAULT_CONTRACT_ID not configured" });
        }
        const onChainParam = url.searchParams.get("onChainTotal");
        const onChainTotal = onChainParam
          ? BigInt(onChainParam)
          : deps.snapshotFixture
            ? BigInt(deps.snapshotFixture.total)
            : null;
        if (onChainTotal === null) {
          return sendJson(res, 400, {
            error: "supply ?onChainTotal=<stroops> or configure SNAPSHOT_JSON fixture",
          });
        }
        const ledgerParam = url.searchParams.get("ledger");
        const receipt = buildReconciliationReceipt({
          vaultContractId: deps.vaultContractId,
          customers: deps.db.allBalances(),
          undistributedYield: deps.db.undistributedYield(),
          unattributed: deps.db.unattributed(),
          onChainTotal,
          ledger: ledgerParam ? Number(ledgerParam) : undefined,
        });
        return sendJson(res, 200, {
          ...receipt,
          onChainTotalSource: onChainParam ? "query" : "fixture",
        });
      }

      if (method === "GET" && path === "/snapshot") {
        if (deps.snapshotFixture) return sendJson(res, 200, deps.snapshotFixture);
        const empty: SnapshotView = {
          source: "not_configured",
          liquid: "0",
          yieldBalance: "0",
          total: "0",
          frozen: false,
          policy: { maxTxAmount: "0", dailyLimit: "0", reserveFloorBps: 0 },
          dailySpent: "0",
          day: "0",
        };
        return sendJson(res, 200, empty);
      }

      if (method === "GET" && path === "/events/stream") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(": connected\n\n");
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return { server, emitEntry };
}
