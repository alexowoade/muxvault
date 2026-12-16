#!/usr/bin/env node
/**
 * cap84 CLI. Node-only module: the rest of cap84-kit (index.ts) is
 * browser-isomorphic; filesystem/process/network access lives here.
 *
 *   cap84 encode <vaultC...> <customerId> [--json]  -> W... deposit address
 *   cap84 decode <W...>                             -> JSON {vault, customer, address}
 *   cap84 inspect <W...|C...|G...>                   -> JSON describing the address
 *   cap84 verify-proof <proof.json|->               -> offline Merkle proof check
 *   cap84 verify-receipt <receipt.json|->           -> offline receipt audit
 *   cap84 inspect-tx <txHash> [--network testnet|mainnet] [--horizon-url <url>]
 *                                                   -> read-only Horizon tx summary
 *
 * Exit codes: 0 ok, 1 verification/input failure, 2 usage error.
 * verify-proof accepts the kit camelCase proof, the ledger-api snake_case
 * proof (GET /customers/:id/proof), or a wrapper {proof: {...}} as in
 * deployments/sample-proof-customer1.json. verify-receipt accepts a bare
 * receipt or a wrapper {receipt: {...}} and recomputes all arithmetic
 * from the customer list; embedded totals/delta/root/hash are never
 * trusted (see auditReconciliationReceipt). inspect-tx is read-only on
 * both networks; testnet is the default and mainnet is never written to.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { StrKey } from "@stellar/stellar-sdk";
import {
  deriveCustomerAddress,
  isValidContractId,
  isValidCustomerAddress,
  parseCustomerAddress,
} from "./address.js";
import { verifyInclusionProof, type InclusionProofInput } from "./merkle.js";
import { auditReconciliationReceipt } from "./reconcile.js";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  /** Injectable for tests; defaults to global fetch. inspect-tx only. */
  fetch?: typeof fetch;
  /** Injectable for tests; defaults to fs read (path "-" reads stdin). */
  readFile?: (path: string) => Promise<string> | string;
}

const USAGE = [
  "usage:",
  "  cap84 encode <vaultC...> <customerId> [--json]",
  "  cap84 decode <W...>",
  "  cap84 inspect <W...|C...|G...>",
  "  cap84 verify-proof <proof.json|->",
  "  cap84 verify-receipt <receipt.json|->",
  "  cap84 inspect-tx <txHash> [--network testnet|mainnet] [--horizon-url <url>]",
].join("\n");

const HORIZON_URLS = {
  testnet: "https://horizon-testnet.stellar.org",
  mainnet: "https://horizon.stellar.org",
} as const;

async function readInput(io: CliIo, path: string): Promise<string> {
  if (io.readFile) return io.readFile(path);
  return readFileSync(path === "-" ? 0 : path, "utf8");
}

function unwrap(value: unknown, key: string): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const inner = (value as Record<string, unknown>)[key];
    if (inner && typeof inner === "object") return inner;
  }
  return value;
}

async function verifyProof(io: CliIo, path: string): Promise<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readInput(io, path));
  } catch (err) {
    io.stderr(`cannot read proof JSON: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const proof = unwrap(parsed, "proof") as InclusionProofInput;
  const valid = verifyInclusionProof(proof);
  io.stdout(
    JSON.stringify({
      valid,
      vault: proof?.vault ?? null,
      customer: proof?.customer ?? proof?.customerId ?? null,
      balance: proof?.balance ?? null,
      merkleRoot: proof?.merkleRoot ?? proof?.merkle_root ?? null,
    }),
  );
  return valid ? 0 : 1;
}

async function verifyReceipt(io: CliIo, path: string): Promise<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readInput(io, path));
  } catch (err) {
    io.stderr(`cannot read receipt JSON: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const audit = auditReconciliationReceipt(parsed);
  io.stdout(
    JSON.stringify({
      valid: audit.valid,
      reconciled: audit.reconciled,
      mismatches: audit.mismatches,
      vaultContractId: audit.rebuilt?.vaultContractId ?? null,
      customersTotal: audit.rebuilt?.customersTotal ?? null,
      undistributed: audit.rebuilt?.undistributed ?? null,
      onChainTotal: audit.rebuilt?.onChainTotal ?? null,
      delta: audit.rebuilt?.delta ?? null,
      merkleRoot: audit.rebuilt?.merkleRoot ?? null,
      receiptHash: audit.rebuilt?.receiptHash ?? null,
    }),
  );
  return audit.valid && audit.reconciled ? 0 : 1;
}

const OP_FIELDS = [
  "type",
  "source_account",
  "from",
  "to",
  "amount",
  "asset_type",
  "asset_code",
  "asset_issuer",
  "contract_id",
  "function",
  "address",
  "starting_balance",
  "account",
  "funder",
  "transaction_successful",
] as const;

async function inspectTx(io: CliIo, args: string[]): Promise<number> {
  let network: keyof typeof HORIZON_URLS = "testnet";
  let horizonUrl: string | null = null;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--network") {
      const value = args[++i];
      if (value !== "testnet" && value !== "mainnet") {
        io.stderr(`--network must be testnet or mainnet, got ${value ?? "(missing)"}`);
        return 2;
      }
      network = value;
    } else if (arg === "--horizon-url") {
      const value = args[++i];
      if (!value) {
        io.stderr("--horizon-url needs a URL");
        return 2;
      }
      horizonUrl = value.replace(/\/$/, "");
    } else if (arg.startsWith("--")) {
      io.stderr(`unknown flag: ${arg}\n${USAGE}`);
      return 2;
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) {
    io.stderr(USAGE);
    return 2;
  }
  const hash = positional[0]!.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    io.stderr(`tx hash must be 64 hex chars, got ${positional[0]}`);
    return 1;
  }
  const base = horizonUrl ?? HORIZON_URLS[network];
  const fetchFn = io.fetch ?? fetch;
  let tx: Record<string, unknown>;
  try {
    const res = await fetchFn(`${base}/transactions/${hash}`);
    if (res.status === 404) {
      io.stderr(`transaction not found on ${network} Horizon: ${hash}`);
      return 1;
    }
    if (!res.ok) {
      io.stderr(`Horizon HTTP ${res.status} for transaction ${hash}`);
      return 1;
    }
    tx = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    io.stderr(`Horizon fetch failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  let operations: Record<string, unknown>[] = [];
  try {
    const res = await fetchFn(`${base}/transactions/${hash}/operations?limit=200`);
    if (res.ok) {
      const body = (await res.json()) as {
        _embedded?: { records?: Record<string, unknown>[] };
      };
      operations = (body._embedded?.records ?? []).map((op) => {
        const picked: Record<string, unknown> = {};
        for (const field of OP_FIELDS) {
          if (op[field] !== undefined) picked[field] = op[field];
        }
        return picked;
      });
    }
  } catch {
    // Operations are enrichment; the transaction record above is the
    // answer. A failed operations fetch is reported as an empty list
    // with operation_count still taken from the transaction record.
    operations = [];
  }
  io.stdout(
    JSON.stringify({
      network,
      hash: tx.hash ?? hash,
      successful: tx.successful ?? null,
      ledger: tx.ledger ?? null,
      created_at: tx.created_at ?? null,
      source_account: tx.source_account ?? null,
      operation_count: tx.operation_count ?? null,
      fee_charged: tx.fee_charged ?? null,
      memo_type: tx.memo_type ?? null,
      operations,
    }),
  );
  return 0;
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "encode": {
        const json = args.includes("--json");
        const positional = args.filter((a) => a !== "--json");
        if (positional.length !== 2 || positional.some((a) => a.startsWith("--"))) {
          io.stderr(USAGE);
          return 2;
        }
        const [vault, idText] = positional as [string, string];
        if (!/^\d+$/.test(idText)) {
          io.stderr(`customerId must be a u64 decimal string, got ${idText}`);
          return 1;
        }
        const address = deriveCustomerAddress(vault, BigInt(idText));
        io.stdout(json ? JSON.stringify({ vault, customer: idText, address }) : address);
        return 0;
      }
      case "decode": {
        if (args.length !== 1) {
          io.stderr(USAGE);
          return 2;
        }
        const address = args[0]!;
        const { baseContractId, customerId } = parseCustomerAddress(address);
        io.stdout(
          JSON.stringify({ vault: baseContractId, customer: customerId.toString(), address }),
        );
        return 0;
      }
      case "inspect": {
        if (args.length !== 1) {
          io.stderr(USAGE);
          return 2;
        }
        const address = args[0]!;
        if (isValidCustomerAddress(address)) {
          const { baseContractId, customerId } = parseCustomerAddress(address);
          io.stdout(
            JSON.stringify({
              type: "muxed-contract",
              address,
              vault: baseContractId,
              customer: customerId.toString(),
            }),
          );
          return 0;
        }
        if (isValidContractId(address)) {
          io.stdout(JSON.stringify({ type: "contract", address }));
          return 0;
        }
        if (StrKey.isValidEd25519PublicKey(address)) {
          io.stdout(JSON.stringify({ type: "account", address }));
          return 0;
        }
        io.stderr(`unrecognized or invalid Stellar address: ${address}`);
        return 1;
      }
      case "verify-proof": {
        if (args.length !== 1) {
          io.stderr(USAGE);
          return 2;
        }
        return verifyProof(io, args[0]!);
      }
      case "verify-receipt": {
        if (args.length !== 1) {
          io.stderr(USAGE);
          return 2;
        }
        return verifyReceipt(io, args[0]!);
      }
      case "inspect-tx":
        return inspectTx(io, args);
      case "--help":
      case "-h":
      case "help":
        io.stdout(USAGE);
        return 0;
      default:
        io.stderr(USAGE);
        return 2;
    }
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const invokedAsScript =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedAsScript) {
  runCli(process.argv.slice(2), {
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
