import type { Customer, LedgerEntry, Reconcile, Snapshot } from "./types.js";

// All calls go through the Vite proxy (/api -> VITE_LEDGER_API_URL),
// because ledger-api intentionally has no CORS (local demo only).
const BASE = "/api";

async function getJson<T>(path: string, timeoutMs = 2500): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface Health {
  ok: boolean;
  vaultContractId: string | null;
}

export const api = {
  health: () => getJson<Health>("/health"),
  customers: async () => (await getJson<{ customers: Customer[] }>("/customers")).customers,
  entries: async () => (await getJson<{ entries: LedgerEntry[] }>("/entries?limit=100")).entries,
  snapshot: () => getJson<Snapshot>("/snapshot"),
  reconcile: () => getJson<Reconcile & { receiptHash: string; merkleRoot: string }>("/reconcile"),
  provision: async (label: string): Promise<Customer> => {
    const res = await fetch(`${BASE}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label }),
    });
    if (!res.ok) throw new Error(`POST /customers -> HTTP ${res.status}`);
    return (await res.json()) as Customer;
  },
  subscribeEntries: (onEntry: (e: LedgerEntry) => void): (() => void) => {
    const src = new EventSource(`${BASE}/events/stream`);
    src.addEventListener("entry", (ev) => {
      try {
        onEntry(JSON.parse((ev as MessageEvent).data) as LedgerEntry);
      } catch {
        /* ignore malformed SSE frame */
      }
    });
    return () => src.close();
  },
};
