import type { Mode } from "./types.js";

export interface ModeInputs {
  demoFlag: boolean;
  apiReachable: boolean;
  dataMode?: string;
}

export interface ModeDecision {
  mode: Mode;
  badge: string;
  reason: string;
}

/**
 * Production builds default to browser-direct (recorded Proof Vault
 * manifest + live RPC snapshot). A plain `npm run build` without
 * VITE_DATA_MODE previously shipped DATA_MODE=undefined, so the hosted
 * page probed a non-existent ledger-api and fell back to DEMO FIXTURE.
 * Explicit VITE_DATA_MODE always wins (e.g. "ledger-api" for a local
 * API-backed build); dev without the var keeps the ledger-api probe.
 */
export function resolveDataMode(envValue: string | undefined, isProd: boolean): string | undefined {
  if (envValue) return envValue;
  return isProd ? "browser-direct" : undefined;
}

/** Data-honesty gate: fixture data is only ever shown under the
 *  DEMO FIXTURE badge. API mode requires a reachable ledger-api. */
export function resolveMode({ demoFlag, apiReachable, dataMode }: ModeInputs): ModeDecision {
  if (dataMode === "browser-direct") {
    return { mode: "browser", badge: "BROWSER-DIRECT", reason: "bundled proof manifest (recorded seed) + live RPC/Horizon direct from browser; sandbox deposits on separate vault" };
  }
  if (demoFlag) {
    return { mode: "demo", badge: "DEMO FIXTURE", reason: "VITE_DEMO=1: bundled fixture data, not live" };
  }
  if (apiReachable) {
    return { mode: "api", badge: "LEDGER-API", reason: "connected to local ledger-api" };
  }
  return {
    mode: "demo",
    badge: "DEMO FIXTURE",
    reason: "ledger-api unreachable: bundled fixture data, not live",
  };
}

export function snapshotSourceLabel(source: string): string {
  return `snapshot source: ${source}`;
}
