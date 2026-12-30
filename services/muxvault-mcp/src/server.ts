#!/usr/bin/env node
/** Read-only MCP server (stdio JSON-RPC). No signing, no operator keys,
 * nothing submitted. Tools: derive, snapshot, balance, reconciliation, links. */
import { createInterface } from "node:readline";
import { callTool, TOOLS } from "./tools.js";
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try { req = JSON.parse(line); } catch { return; }
  const reply = (result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id ?? null, result }) + "\n");
  const fail = (message: string) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id ?? null, error: { code: -32000, message } }) + "\n");
  try {
    if (req.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "muxvault-mcp", version: "0.1.0" } });
    else if (req.method === "tools/list") reply({ tools: TOOLS });
    else if (req.method === "tools/call") {
      const p = req.params ?? {}; const result = await callTool(String(p.name), (p.arguments as Record<string, unknown>) ?? {});
      reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
    } else if (req.method === "ping") reply({});
    else if (req.id !== undefined) fail(`method not found: ${req.method}`);
  } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
});
