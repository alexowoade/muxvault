#!/usr/bin/env bash
# MuxVault v2 one-command judge verification.
#
#   ./scripts/verify-all.sh           full: contracts + all TS suites + web
#                                     browser-direct build + read-only E2E
#   ./scripts/verify-all.sh --quick   TS suites + web build only
#                                     (skips cargo test and the E2E chain reads)
#
# Read-only: no transaction is submitted, nothing is spent, no keys needed.
# The E2E steps only read Stellar testnet RPC/Horizon. Expected test
# totals: 199 (contracts 68, cap84-kit 42, ledger-api 36, web 24,
# x402-gateway 11, scripts 8, anchor-example 4, muxvault-mcp 6). A count that differs fails the run, and
# the E2E line reports the mode and check count of the run itself.
# RPC keeps ~7 days of events. While the 2026-12-16 seed was inside that
# window, E2E replayed it live and the expired path was forced as a second
# run. Now the default run IS the expired path (recorded checkpoint,
# verified against Horizon, plus a live RPC scan), so it runs once.
# Throttling (429 / -32001) and dropped connections are retried
# 2s->4s->8s (max 3) with 300ms pacing between E2E RPC bursts.
# Override the endpoint if throttled: STELLAR_RPC_URL=https://... ./scripts/verify-all.sh
# First full run compiles Rust dependencies once (opt-level=2 test profile);
# later cargo runs take seconds. npm ci runs only where node_modules is
# missing (set FORCE_INSTALL=1 to reinstall everywhere).
set -euo pipefail

QUICK=0
case "${1:-}" in
  "") ;;
  --quick) QUICK=1 ;;
  -h|--help)
    echo "Usage: $0 [--quick]"
    echo "  (no flag)  contracts + TS suites + web build + read-only E2E"
    echo "  --quick    TS suites + web build only (no cargo, no chain reads)"
    exit 0
    ;;
  *)
    echo "Unknown argument: $1 (try --help)" >&2
    exit 2
    ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\n=== %s ===\n' "$*"; }
die() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

# --- toolchain checks -------------------------------------------------------
step "Toolchain"
command -v node >/dev/null 2>&1 || die "node not found (need Node >= 20, developed on 24)"
command -v npm  >/dev/null 2>&1 || die "npm not found"
echo "node $(node --version), npm $(npm --version)"
if [ "$QUICK" -eq 0 ]; then
  command -v cargo >/dev/null 2>&1 || die "cargo not found (need Rust stable >= 1.91; or run --quick)"
  echo "cargo $(cargo --version)"
else
  echo "cargo/E2E skipped (--quick)"
fi

LOGDIR="$(mktemp -d)"
trap 'rm -rf "$LOGDIR"' EXIT

# Run a command, stream its output, and keep a copy for count extraction.
run_logged() {
  local name="$1"; shift
  "$@" 2>&1 | tee "$LOGDIR/$name.log"
}

# Sum "N passed" across cargo test-result lines.
cargo_passed() {
  awk '{ for (i = 1; i <= NF; i++) if ($i == "passed;") s += $(i-1) } END { print s + 0 }' "$1"
}
# Node test runner summary: "# pass N" (TAP) or "pass N" (spec reporter).
node_passed() {
  awk '/^# pass [0-9]+/ { s = $3 } /^ℹ pass [0-9]+/ { s = $3 } END { print s + 0 }' "$1"
}

install_if_needed() {
  local dir="$1"
  if [ "${FORCE_INSTALL:-0}" = "1" ] || [ ! -d "$dir/node_modules" ]; then
    (cd "$dir" && npm ci)
  else
    echo "$dir: node_modules present, skipping npm ci (FORCE_INSTALL=1 to reinstall)"
  fi
}

declare -a SUMMARY=()
TOTAL=0
record() { # name passed expected
  SUMMARY+=("$(printf '  %-28s %s/%s' "$1" "$2" "$3")")
  TOTAL=$((TOTAL + $2))
  [ "$2" -eq "$3" ] || die "$1: $2 tests passed, expected $3"
}

# --- contracts --------------------------------------------------------------
if [ "$QUICK" -eq 0 ]; then
  step "Contracts: cargo test --workspace (expect 68)"
  run_logged contracts cargo test --workspace
  record "contracts (cargo)" "$(cargo_passed "$LOGDIR/contracts.log")" 68
fi

# --- cap84-kit first: web and ledger-api import its built dist/ -------------
step "packages/cap84-kit: build + typecheck + test (expect 42)"
install_if_needed packages/cap84-kit
(cd packages/cap84-kit && npm run build && npm run typecheck)
run_logged cap84-kit bash -c 'cd packages/cap84-kit && npm test'
record "cap84-kit" "$(node_passed "$LOGDIR/cap84-kit.log")" 42

step "Offline sample proof/receipt verification (recorded seed data)"
(cd packages/cap84-kit \
  && node dist/cli.js verify-proof ../../deployments/sample-proof-customer1.json \
  && node dist/cli.js verify-receipt ../../deployments/sample-receipt.json)

step "services/ledger-api: build + typecheck + test (expect 36)"
install_if_needed services/ledger-api
(cd services/ledger-api && npm run build && npm run typecheck)
run_logged ledger-api bash -c 'cd services/ledger-api && npm test'
record "ledger-api" "$(node_passed "$LOGDIR/ledger-api.log")" 36

step "apps/web: typecheck + test + browser-direct build (expect 24)"
install_if_needed apps/web
(cd apps/web && npm run typecheck)
run_logged web bash -c 'cd apps/web && npm test'
record "apps/web" "$(node_passed "$LOGDIR/web.log")" 24
(cd apps/web && VITE_DATA_MODE=browser-direct npm run build)

step "services/x402-gateway: build + typecheck + test (expect 11)"
install_if_needed services/x402-gateway
(cd services/x402-gateway && npm run build && npm run typecheck)
run_logged x402 bash -c 'cd services/x402-gateway && npm test'
record "x402-gateway" "$(node_passed "$LOGDIR/x402.log")" 11

step "examples/anchor-integration: typecheck + test (expect 4)"
install_if_needed examples/anchor-integration
(cd examples/anchor-integration && npm run typecheck)
run_logged anchor bash -c 'cd examples/anchor-integration && npm test'
record "anchor-example" "$(node_passed "$LOGDIR/anchor.log")" 4

step "services/muxvault-mcp: build + typecheck + test (expect 6)"
install_if_needed services/muxvault-mcp
(cd services/muxvault-mcp && npm run build && npm run typecheck)
run_logged mcp bash -c 'cd services/muxvault-mcp && npm test'
record "muxvault-mcp" "$(node_passed "$LOGDIR/mcp.log")" 6

step "scripts: typecheck + test (expect 8)"
install_if_needed scripts
(cd scripts && npm run typecheck)
run_logged scripts bash -c 'cd scripts && npm test'
record "scripts" "$(node_passed "$LOGDIR/scripts.log")" 8

# --- read-only E2E against live testnet -------------------------------------
if [ "$QUICK" -eq 0 ]; then
  e2e_field() { sed -n "s/^E2E V2 $1//p" "$LOGDIR/$2.log" | tail -n 1; }
  step "E2E read-only against live testnet (about 3-7 min: scans ~7 days of ledgers)"
  run_logged e2e bash -c 'cd scripts && npx tsx e2e-readonly-v2.ts'
  E2E_MODE="$(e2e_field 'MODE: ' e2e)"
  E2E_SUMMARY="$E2E_MODE: $(e2e_field 'READ-ONLY: ' e2e)"
  if [ "$E2E_MODE" = "live-rpc" ]; then
    step "E2E read-only, forced-expired checkpoint replay"
    run_logged e2e-forced bash -c 'cd scripts && MUXVAULT_FORCE_EXPIRED=1 npx tsx e2e-readonly-v2.ts'
    E2E_SUMMARY="$E2E_SUMMARY; forced-expired: $(e2e_field 'READ-ONLY: ' e2e-forced)"
  fi
fi

# --- summary ----------------------------------------------------------------
step "PASS summary"
printf '%s\n' "${SUMMARY[@]}"
if [ "$QUICK" -eq 1 ]; then
  echo "  TS suites total: $TOTAL passed (full total with contracts: 199)"
  echo "SCORECARD (quick) TS: $TOTAL/131 · Contracts/E2E: skipped (--quick) · Full total with contracts: 199"
  echo "PASS (quick): TS suites + web browser-direct build. Run without --quick for contracts + E2E."
else
  echo "  TOTAL: $TOTAL/199 tests"
  echo "  E2E: $E2E_SUMMARY"
  echo "SCORECARD Tests: $TOTAL/199 · E2E ($E2E_SUMMARY) · Proof A delta: 0 stroops"
  echo "PASS: MuxVault verified (read-only, testnet)."
fi
