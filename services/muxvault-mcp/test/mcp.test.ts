import test from "node:test"; import assert from "node:assert/strict";
import { callTool, TOOLS } from "../src/tools.js";
test("tools list is read-only set", () => { assert.deepEqual(TOOLS.map(t => t.name), ["derive_customer_address","vault_snapshot","customer_balance","reconciliation","proof_links"]); });
test("derive customer 42", async () => { const r = await callTool("derive_customer_address", { customerId: "42" }) as { depositAddress: string }; assert.match(r.depositAddress, /^WCGSS/); });
test("snapshot uses injected read, no signing", async () => { const r = await callTool("vault_snapshot", {}, { snapshot: async (v) => ({ vault: v, source: "mock" }) }) as { source: string }; assert.equal(r.source, "mock"); });
test("customer balance recorded labelled", async () => { const r = await callTool("customer_balance", { customerId: "1" }) as { balanceStroops: string; source: string }; assert.equal(r.balanceStroops, "1100000000"); assert.match(r.source, /recorded/); });
test("reconciliation delta 0", async () => { const r = await callTool("reconciliation") as { cashflowDeltaStroops: string }; assert.equal(r.cashflowDeltaStroops, "0"); });
test("proof links new video only, BlendUSDC honest", async () => { const r = await callTool("proof_links") as { video: string; blendUsdcLabel: string }; assert.equal(r.video, "https://youtu.be/x4dQdxTIp4g"); assert.match(r.blendUsdcLabel, /never plain USDC/); });
