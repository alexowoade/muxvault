/**
 * x402 metered-unlock core.
 *
 * Flow: GET /resource/:id with no challenge -> HTTP 402 carrying a
 * payment requirement whose payTo is a fresh CAP-84 W... address
 * (vault contract + a gateway-allocated u64 customer id). The payer
 * deposits the vault token to that W address (SAC transfer); the
 * sub-ledger indexer attributes the credit to the customer id via
 * to_muxed_id. POST /resource/:id/unlock with the challenge id checks
 * credited - alreadySpent >= price; each successful unlock consumes
 * exactly one price unit (metered), so one deposit can buy several
 * unlocks until the credit is exhausted.
 *
 * Honesty: every response carries indexerSource ("mocked" or
 * "live-ledger-api"). A mocked credit is never a live payment.
 * Challenges and spend tracking are in-memory only (demo scope; a
 * restart forgets them, it does not lose on-chain deposits).
 */
import { randomUUID } from "node:crypto";
import { deriveCustomerAddress } from "@muxvault/cap84-kit";
import type { GatewayConfig } from "./config.js";
import { BLEND_TESTNET_POOL_ID, BLEND_USDC_TESTNET_ID, TESTNET_PASSPHRASE } from "./config.js";
import type { SubLedgerIndexer } from "./indexer.js";

export interface Challenge {
  challengeId: string;
  resourceId: string;
  customerId: bigint;
  payTo: string; // CAP-84 W... address
  priceStroops: bigint;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface UnlockReceipt {
  challengeId: string;
  resourceId: string;
  customerId: string;
  payTo: string;
  priceStroops: string;
  creditedStroops: string;
  spentTotalStroops: string;
  remainingStroops: string;
  unlockCount: number;
  indexerSource: string;
  indexerDetail: string;
  idempotencyKey: string | null;
  replayed: boolean;
}

export type UnlockOutcome =
  | { status: 200; receipt: UnlockReceipt; content: string }
  | {
      status: 402;
      reason: "insufficient-credit" | "unknown-customer";
      creditedStroops: string;
      spentTotalStroops: string;
      requiredStroops: string;
      shortfallStroops: string;
      indexerSource: string;
      indexerDetail: string;
    }
  | { status: 404 | 410; reason: "unknown-challenge" | "expired-challenge" };

const RESOURCE_CONTENT: Record<string, string> = {
  "market-brief":
    "MuxVault x402 demo resource: one metered unit of content, unlocked by a CAP-84 sub-ledger credit.",
};

export class X402Gateway {
  private readonly challenges = new Map<string, Challenge>();
  private readonly spentByCustomer = new Map<string, bigint>();
  private readonly unlocksByCustomer = new Map<string, number>();
  private readonly idempotentReceipts = new Map<string, UnlockReceipt>();
  private nextCustomerId: bigint;

  constructor(
    private readonly config: GatewayConfig,
    private readonly indexer: SubLedgerIndexer,
    private readonly now: () => number = Date.now,
  ) {
    this.nextCustomerId = config.customerIdBase;
  }

  get indexerSource(): string {
    return this.indexer.source;
  }

  /** Allocate a fresh customer id + W address and build the 402 body. */
  issueChallenge(resourceId: string): { challenge: Challenge; body: Record<string, unknown> } {
    const customerId = this.nextCustomerId++;
    // cap84-kit deriveCustomerAddress wraps the SDK 17.4.0 top-level
    // encodeMuxedContractAddress(C, idDecimalString) and range-checks u64.
    const payTo = deriveCustomerAddress(this.config.vaultContractId, customerId);
    const createdAtMs = this.now();
    const challenge: Challenge = {
      challengeId: randomUUID(),
      resourceId,
      customerId,
      payTo,
      priceStroops: this.config.priceStroops,
      createdAtMs,
      expiresAtMs: createdAtMs + this.config.challengeTtlMs,
    };
    this.challenges.set(challenge.challengeId, challenge);
    return { challenge, body: this.paymentRequiredBody(challenge) };
  }

  paymentRequiredBody(challenge: Challenge): Record<string, unknown> {
    return {
      x402Version: 2,
      error: "payment required",
      network: "stellar:testnet",
      networkPassphrase: TESTNET_PASSPHRASE,
      testnetOnly: true,
      accepts: [
        {
          scheme: "exact",
          network: "stellar:testnet",
          asset: this.config.tokenContractId,
          assetLabel: this.config.tokenLabel,
          amount: challenge.priceStroops.toString(),
          payTo: challenge.payTo,
          maxTimeoutSeconds: Math.floor(this.config.challengeTtlMs / 1000),
          extra: {
            vaultContractId: this.config.vaultContractId,
            customerId: challenge.customerId.toString(),
            attribution: "CAP-84 muxed contract address; indexer credits to_muxed_id",
            blendTestnetPool: BLEND_TESTNET_POOL_ID,
            blendUsdcTestnet: BLEND_USDC_TESTNET_ID,
            blendNote:
              "BlendUSDC is Blend's testnet test token (not plain USDC); pay the vault token above",
          },
        },
      ],
      challenge: {
        challengeId: challenge.challengeId,
        resourceId: challenge.resourceId,
        customerId: challenge.customerId.toString(),
        payTo: challenge.payTo,
        priceStroops: challenge.priceStroops.toString(),
        expiresAt: new Date(challenge.expiresAtMs).toISOString(),
        unlock: `POST /resource/${challenge.resourceId}/unlock {"challengeId":"${challenge.challengeId}"}`,
      },
      indexerSource: this.indexer.source,
      indexerNote:
        this.indexer.source === "mocked"
          ? "MOCKED indexer: credits are in-memory demo values, no on-chain deposit is checked"
          : `live indexer (${this.indexer.source}): credit is the RPC-indexed sub-ledger balance`,
    };
  }

  getChallenge(challengeId: string): Challenge | null {
    return this.challenges.get(challengeId) ?? null;
  }

  async unlock(
    resourceId: string,
    challengeId: string,
    idempotencyKey: string | null = null,
  ): Promise<UnlockOutcome> {
    if (idempotencyKey) {
      const prior = this.idempotentReceipts.get(`${challengeId}:${idempotencyKey}`);
      if (prior) {
        return { status: 200, receipt: { ...prior, replayed: true }, content: this.content(resourceId) };
      }
    }
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.resourceId !== resourceId) {
      return { status: 404, reason: "unknown-challenge" };
    }
    if (this.now() > challenge.expiresAtMs) {
      return { status: 410, reason: "expired-challenge" };
    }
    const key = challenge.customerId.toString();
    const spent = this.spentByCustomer.get(key) ?? 0n;
    const lookup = await this.indexer.getCredit(challenge.customerId);
    const credited = lookup?.creditedStroops ?? 0n;
    const available = credited - spent;
    if (available < challenge.priceStroops) {
      return {
        status: 402,
        reason: lookup === null ? "unknown-customer" : "insufficient-credit",
        creditedStroops: credited.toString(),
        spentTotalStroops: spent.toString(),
        requiredStroops: challenge.priceStroops.toString(),
        shortfallStroops: (challenge.priceStroops - available).toString(),
        indexerSource: this.indexer.source,
        indexerDetail:
          lookup?.detail ??
          (this.indexer.source === "mocked"
            ? "MOCKED indexer: no credit seeded for this customer id"
            : "live indexer: customer id not provisioned / no indexed deposit yet"),
      };
    }
    const spentTotal = spent + challenge.priceStroops;
    this.spentByCustomer.set(key, spentTotal);
    const unlockCount = (this.unlocksByCustomer.get(key) ?? 0) + 1;
    this.unlocksByCustomer.set(key, unlockCount);
    const receipt: UnlockReceipt = {
      challengeId: challenge.challengeId,
      resourceId,
      customerId: key,
      payTo: challenge.payTo,
      priceStroops: challenge.priceStroops.toString(),
      creditedStroops: credited.toString(),
      spentTotalStroops: spentTotal.toString(),
      remainingStroops: (credited - spentTotal).toString(),
      unlockCount,
      indexerSource: this.indexer.source,
      indexerDetail: lookup!.detail,
      idempotencyKey,
      replayed: false,
    };
    if (idempotencyKey) {
      this.idempotentReceipts.set(`${challengeId}:${idempotencyKey}`, receipt);
    }
    return { status: 200, receipt, content: this.content(resourceId) };
  }

  private content(resourceId: string): string {
    return RESOURCE_CONTENT[resourceId] ?? `metered resource ${resourceId} (demo content)`;
  }
}
