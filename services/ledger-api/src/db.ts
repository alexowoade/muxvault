import { DatabaseSync } from "node:sqlite";
import { deriveCustomerAddress, assertU64 } from "@muxvault/cap84-kit";
import type { CashflowTotals, Customer, EntryKind, InsertResult, LedgerEntry, NewEntry } from "./types.js";

/**
 * SQLite sub-ledger via node:sqlite (built into Node 24, no native build).
 * Balances are DERIVED from ledger_entries, never stored, so idempotent
 * re-ingestion cannot drift a maintained balance.
 *
 * Sign convention: amount_stroops is always positive TEXT (bigint).
 *   customer balance = sum(deposit) - sum(payout) for that customer
 *   undistributed    = sum(unattributed) + sum(yield)  (split lines kept separate)
 * sweep/recall are internal liquid<->yield moves: they change neither
 * customer balances nor the vault total, so they affect neither sum.
 */
export class LedgerDb {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        address TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        dedup_key TEXT UNIQUE,
        rail TEXT NOT NULL,
        kind TEXT NOT NULL,
        customer_id TEXT,
        amount_stroops TEXT NOT NULL,
        ledger_seq INTEGER,
        tx_hash TEXT,
        raw_event_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_entries_customer ON ledger_entries(customer_id);
      CREATE INDEX IF NOT EXISTS idx_entries_kind ON ledger_entries(kind);
      CREATE TABLE IF NOT EXISTS indexer_cursor (
        rail TEXT PRIMARY KEY,
        cursor TEXT,
        last_ledger INTEGER,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---- customers ----

  provisionCustomer(vaultContractId: string, label: string, requestedId?: bigint): Customer {
    let id: bigint;
    if (requestedId !== undefined) {
      assertU64(requestedId);
      id = requestedId;
    } else {
      const row = this.db
        .prepare("SELECT COALESCE(MAX(CAST(id AS INTEGER)), 0) AS max_id FROM customers")
        .get() as { max_id: number };
      // Auto-assigned ids are small sequential integers; explicit ids may
      // be any u64. CAST is only used for the auto-assign path.
      id = BigInt(row.max_id) + 1n;
    }
    const address = deriveCustomerAddress(vaultContractId, id);
    const createdAt = new Date().toISOString();
    this.db
      .prepare("INSERT INTO customers (id, label, address, created_at) VALUES (?, ?, ?, ?)")
      .run(id.toString(), label, address, createdAt);
    return { id: id.toString(), label, address, createdAt };
  }

  getCustomer(id: string): Customer | null {
    const row = this.db.prepare("SELECT * FROM customers WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToCustomer(row) : null;
  }

  listCustomers(): Customer[] {
    const rows = this.db
      .prepare("SELECT * FROM customers ORDER BY CAST(id AS INTEGER), id")
      .all() as Record<string, unknown>[];
    return rows.map(rowToCustomer);
  }

  customerBalance(id: string): bigint {
    const rows = this.db
      .prepare(
        "SELECT kind, amount_stroops FROM ledger_entries WHERE customer_id = ? AND kind IN ('deposit','payout')",
      )
      .all(id) as { kind: string; amount_stroops: string }[];
    let balance = 0n;
    for (const r of rows) {
      balance += r.kind === "deposit" ? BigInt(r.amount_stroops) : -BigInt(r.amount_stroops);
    }
    return balance;
  }

  /**
   * Balances for provisioned customers UNION customer ids discovered in
   * ledger entries. A deposit to a W address whose id was never
   * provisioned (e.g. a judge deposit) is indexed with its customer_id;
   * it must appear here or reconciliation/proofs would miss real money.
   * Sorted by customerId ascending (bigint order, safe past 2^53).
   */
  allBalances(): { customerId: bigint; balance: bigint }[] {
    const ids = new Set<string>(this.listCustomers().map((c) => c.id));
    const rows = this.db
      .prepare(
        "SELECT DISTINCT customer_id FROM ledger_entries WHERE customer_id IS NOT NULL",
      )
      .all() as { customer_id: string }[];
    for (const r of rows) ids.add(r.customer_id);
    return [...ids]
      .map((id) => ({ customerId: BigInt(id), balance: this.customerBalance(id) }))
      .sort((a, b) => (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0));
  }

  /** True if the id is provisioned or has any ledger entry. */
  knownCustomer(id: string): boolean {
    if (this.getCustomer(id)) return true;
    const row = this.db
      .prepare("SELECT 1 AS one FROM ledger_entries WHERE customer_id = ? LIMIT 1")
      .get(id) as { one: number } | undefined;
    return row !== undefined;
  }

  /** Highest ledger_seq among entries, or null if none carry one. */
  maxLedgerSeq(): number | null {
    const row = this.db
      .prepare("SELECT MAX(ledger_seq) AS max_seq FROM ledger_entries")
      .get() as { max_seq: number | null };
    return row.max_seq;
  }

  private sumKind(kind: string): bigint {
    const rows = this.db
      .prepare("SELECT amount_stroops FROM ledger_entries WHERE kind = ?")
      .all(kind) as { amount_stroops: string }[];
    return rows.reduce((sum, r) => sum + BigInt(r.amount_stroops), 0n);
  }

  /** Stray deposits to the vault with no customer attribution. */
  unattributed(): bigint {
    return this.sumKind("unattributed");
  }

  /** Treasury-funded simulated yield not yet distributed. */
  undistributedYield(): bigint {
    return this.sumKind("yield");
  }

  /** unattributed + undistributed simulated yield. */
  undistributed(): bigint {
    return this.unattributed() + this.undistributedYield();
  }

  /** Gross per-kind sums for two-proof cashflow reconciliation (Proof A).
   *  Derived from entries like every other balance; sweep/recall are
   *  internal moves for customer balances but are the cashflow legs that
   *  tie liquid to customer principal.
   *
   *  Single SELECT statement = single read snapshot: net swept
   *  (swept - recalled) and sweep/recall counts can never straddle a
   *  concurrent insert the way per-kind queries could. Amounts are
   *  summed in JS as bigint (TEXT stroops may exceed SQLite int64). */
  cashflowTotals(): CashflowTotals {
    const rows = this.db
      .prepare(
        "SELECT kind, amount_stroops FROM ledger_entries " +
          "WHERE kind IN ('deposit','payout','sweep','recall','yield','unattributed')",
      )
      .all() as { kind: string; amount_stroops: string }[];
    const totals: CashflowTotals = {
      deposits: 0n,
      payouts: 0n,
      swept: 0n,
      recalled: 0n,
      simulatedYield: 0n,
      unattributed: 0n,
      sweepCount: 0,
      recallCount: 0,
    };
    for (const row of rows) {
      const amount = BigInt(row.amount_stroops);
      switch (row.kind) {
        case "deposit":
          totals.deposits += amount;
          break;
        case "payout":
          totals.payouts += amount;
          break;
        case "sweep":
          totals.swept += amount;
          totals.sweepCount += 1;
          break;
        case "recall":
          totals.recalled += amount;
          totals.recallCount += 1;
          break;
        case "yield":
          totals.simulatedYield += amount;
          break;
        case "unattributed":
          totals.unattributed += amount;
          break;
      }
    }
    return totals;
  }

  // ---- entries ----

  /**
   * Idempotent insert. An entry is a duplicate if either its
   * idempotency_key (same rail replay) or its dedup_key (same deposit
   * seen on the other rail) already exists. Duplicates change nothing.
   */
  insertEntry(entry: NewEntry): InsertResult {
    if (entry.amountStroops <= 0n) {
      throw new RangeError(`amountStroops must be > 0, got ${entry.amountStroops}`);
    }
    const existing = this.findDuplicate(entry);
    if (existing) return { inserted: false, entry: existing };
    const info = this.db
      .prepare(
        `INSERT INTO ledger_entries
           (idempotency_key, dedup_key, rail, kind, customer_id, amount_stroops,
            ledger_seq, tx_hash, raw_event_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.idempotencyKey,
        entry.dedupKey ?? null,
        entry.rail,
        entry.kind,
        entry.customerId?.toString() ?? null,
        entry.amountStroops.toString(),
        entry.ledgerSeq ?? null,
        entry.txHash ?? null,
        JSON.stringify(entry.rawEvent ?? null),
        new Date().toISOString(),
      );
    const row = this.db
      .prepare("SELECT * FROM ledger_entries WHERE id = ?")
      .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
    return { inserted: true, entry: rowToEntry(row) };
  }

  private findDuplicate(entry: NewEntry): LedgerEntry | null {
    const byKey = this.db
      .prepare("SELECT * FROM ledger_entries WHERE idempotency_key = ?")
      .get(entry.idempotencyKey) as Record<string, unknown> | undefined;
    if (byKey) return rowToEntry(byKey);
    if (entry.dedupKey) {
      const byDedup = this.db
        .prepare("SELECT * FROM ledger_entries WHERE dedup_key = ?")
        .get(entry.dedupKey) as Record<string, unknown> | undefined;
      if (byDedup) return rowToEntry(byDedup);
    }
    return null;
  }

  listEntries(filter: { customerId?: string; kind?: EntryKind; limit?: number } = {}): LedgerEntry[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.customerId !== undefined) {
      clauses.push("customer_id = ?");
      params.push(filter.customerId);
    }
    if (filter.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    const limit = Math.min(filter.limit ?? 200, 1000);
    const sql =
      "SELECT * FROM ledger_entries" +
      (clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "") +
      " ORDER BY id ASC LIMIT ?";
    const rows = this.db.prepare(sql).all(...params, limit) as Record<string, unknown>[];
    return rows.map(rowToEntry);
  }

  entryCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM ledger_entries").get() as { n: number };
    return row.n;
  }

  // ---- indexer cursors ----

  getCursor(rail: string): { cursor: string | null; lastLedger: number | null } {
    const row = this.db.prepare("SELECT * FROM indexer_cursor WHERE rail = ?").get(rail) as
      | Record<string, unknown>
      | undefined;
    if (!row) return { cursor: null, lastLedger: null };
    return {
      cursor: (row.cursor as string | null) ?? null,
      lastLedger: (row.last_ledger as number | null) ?? null,
    };
  }

  setCursor(rail: string, cursor: string | null, lastLedger: number | null): void {
    this.db
      .prepare(
        `INSERT INTO indexer_cursor (rail, cursor, last_ledger, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(rail) DO UPDATE SET cursor = excluded.cursor,
           last_ledger = excluded.last_ledger, updated_at = excluded.updated_at`,
      )
      .run(rail, cursor, lastLedger, new Date().toISOString());
  }

  allCursors(): Record<string, { cursor: string | null; lastLedger: number | null }> {
    const rows = this.db.prepare("SELECT * FROM indexer_cursor").all() as Record<string, unknown>[];
    const out: Record<string, { cursor: string | null; lastLedger: number | null }> = {};
    for (const r of rows) {
      out[r.rail as string] = {
        cursor: (r.cursor as string | null) ?? null,
        lastLedger: (r.last_ledger as number | null) ?? null,
      };
    }
    return out;
  }
}

function rowToCustomer(row: Record<string, unknown>): Customer {
  return {
    id: row.id as string,
    label: row.label as string,
    address: row.address as string,
    createdAt: row.created_at as string,
  };
}

function rowToEntry(row: Record<string, unknown>): LedgerEntry {
  return {
    id: row.id as number,
    idempotencyKey: row.idempotency_key as string,
    dedupKey: (row.dedup_key as string | null) ?? null,
    rail: row.rail as LedgerEntry["rail"],
    kind: row.kind as EntryKind,
    customerId: (row.customer_id as string | null) ?? null,
    amountStroops: row.amount_stroops as string,
    ledgerSeq: (row.ledger_seq as number | null) ?? null,
    txHash: (row.tx_hash as string | null) ?? null,
    rawEvent: JSON.parse(row.raw_event_json as string),
    createdAt: row.created_at as string,
  };
}
