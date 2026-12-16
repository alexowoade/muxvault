/**
 * HTTP surface for the x402 gateway. node:http only, no framework,
 * binds 127.0.0.1 by default (HOST overrides), no auth (local demo),
 * no keys held, nothing submitted on-chain by this service.
 *
 *   GET  /health
 *   GET  /resource/:id            -> 402 + payment requirement (fresh W)
 *   POST /resource/:id/unlock     -> 200 content+receipt | 402 shortfall
 *   GET  /challenge/:id           -> challenge status (no credit check)
 *
 * The 402 also carries a base64 PAYMENT-REQUIRED header (x402 v2 style)
 * mirroring the JSON body.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { GatewayConfig } from "./config.js";
import { X402Gateway } from "./gateway.js";
import type { SubLedgerIndexer } from "./indexer.js";

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body, null, 2));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== "object" || parsed === null) throw new Error("JSON body must be an object");
  return parsed as Record<string, unknown>;
}

export function createGatewayServer(
  config: GatewayConfig,
  indexer: SubLedgerIndexer,
  gateway: X402Gateway = new X402Gateway(config, indexer),
): { server: Server; gateway: X402Gateway } {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = req.method ?? "GET";

      if (method === "GET" && path === "/health") {
        return sendJson(res, 200, {
          ok: true,
          service: "muxvault-x402-gateway",
          network: "stellar:testnet",
          testnetOnly: true,
          vaultContractId: config.vaultContractId,
          tokenContractId: config.tokenContractId,
          tokenLabel: config.tokenLabel,
          priceStroops: config.priceStroops.toString(),
          indexerSource: indexer.source,
          indexerNote:
            indexer.source === "mocked"
              ? "MOCKED indexer: no on-chain deposit is checked"
              : `live indexer (${indexer.source})`,
        });
      }

      const resourceMatch = /^\/resource\/([A-Za-z0-9_-]+)$/.exec(path);
      if (method === "GET" && resourceMatch) {
        const { body } = gateway.issueChallenge(resourceMatch[1]!);
        const header = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
        return sendJson(res, 402, body, { "payment-required": header });
      }

      const unlockMatch = /^\/resource\/([A-Za-z0-9_-]+)\/unlock$/.exec(path);
      if (method === "POST" && unlockMatch) {
        const body = await readJsonBody(req);
        const challengeId =
          typeof body.challengeId === "string"
            ? body.challengeId
            : (req.headers["x-challenge-id"] as string | undefined);
        if (!challengeId) {
          return sendJson(res, 400, { error: "challengeId required (JSON body or X-Challenge-Id header)" });
        }
        const idempotencyKey = (req.headers["idempotency-key"] as string | undefined) ?? null;
        const outcome = await gateway.unlock(unlockMatch[1]!, challengeId, idempotencyKey);
        if (outcome.status === 200) {
          return sendJson(res, 200, { content: outcome.content, receipt: outcome.receipt });
        }
        if (outcome.status === 402) {
          const challenge = gateway.getChallenge(challengeId);
          return sendJson(
            res,
            402,
            {
              ...outcome,
              ...(challenge ? { paymentRequired: gateway.paymentRequiredBody(challenge) } : {}),
            },
            challenge
              ? {
                  "payment-required": Buffer.from(
                    JSON.stringify(gateway.paymentRequiredBody(challenge)),
                    "utf8",
                  ).toString("base64"),
                }
              : {},
          );
        }
        return sendJson(res, outcome.status, { error: outcome.reason });
      }

      const challengeMatch = /^\/challenge\/([A-Za-z0-9-]+)$/.exec(path);
      if (method === "GET" && challengeMatch) {
        const challenge = gateway.getChallenge(challengeMatch[1]!);
        if (!challenge) return sendJson(res, 404, { error: "unknown-challenge" });
        return sendJson(res, 200, {
          challengeId: challenge.challengeId,
          resourceId: challenge.resourceId,
          customerId: challenge.customerId.toString(),
          payTo: challenge.payTo,
          priceStroops: challenge.priceStroops.toString(),
          expiresAt: new Date(challenge.expiresAtMs).toISOString(),
          expired: Date.now() > challenge.expiresAtMs,
          indexerSource: indexer.source,
        });
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
  return { server, gateway };
}
