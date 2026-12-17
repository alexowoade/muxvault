#!/usr/bin/env bash
# Generate the Soroban Groth16 verifier contract from the fixture VK/proof,
# then bump it from the generator's soroban-sdk 27.0.1 to MuxVault's pinned
# =30.0.0 (proven to compile + pass tests + build wasm, 2026-12-17).
#
# Prerequisites: cargo install soroban-verifier-gen --version 0.5.1
# (generator only offers --soroban-sdk-version v26|v27; there is no v30
# option, hence the sed bump below).
#
# Note: soroban-verifier-gen refuses output parents that are group/other
# writable (the shared workspace is), so generate under a private /tmp dir
# and copy the crate into contracts/.
set -euo pipefail
# WARNING: generator emits ONLY the stateless template. Never overwrite
# contracts/solvency-verifier/src/lib.rs with it: anchored-root +
# nullifier replay guard, constructor and stateful tests are hand-added.
# Guard: in the integrated repo this script would replace
# contracts/solvency-verifier/ (incl. negative pairing tests and the
# workspace-ified Cargo.toml) with raw generator output. Refuse unless
# explicitly forced after reviewing the diff you are about to lose.
if [ -f Cargo.toml ] && grep -q 'contracts/solvency-verifier' Cargo.toml && [ "${FORCE_REGEN:-}" != "1" ]; then
  echo "refusing: integrated repo detected; regeneration overwrites contracts/solvency-verifier/." >&2
  echo "Re-run with FORCE_REGEN=1 only if you intend to re-apply SDK30 + workspace + test patches." >&2
  exit 1
fi
export PATH="$HOME/.cargo/bin:$PATH"

rm -rf /tmp/muxvault-zk-gen
mkdir -p /tmp/muxvault-zk-gen && chmod 700 /tmp/muxvault-zk-gen
soroban-verifier-gen \
  --vk fixtures/verification_key.json \
  --proof fixtures/proof.json \
  --public fixtures/public.json \
  --out /tmp/muxvault-zk-gen/solvency-verifier \
  --crate-name solvency-verifier \
  --contract-name SolvencyVerifier

rm -rf contracts/solvency-verifier
cp -r /tmp/muxvault-zk-gen/solvency-verifier contracts/
chmod -R u+rwX,go+rX contracts/solvency-verifier

# SDK 27.0.1 -> =30.0.0 (MuxVault workspace pin)
sed -i 's/soroban-sdk = "27.0.1"/soroban-sdk = "=30.0.0"/; s/version = "27.0.1"/version = "=30.0.0"/' \
  contracts/solvency-verifier/Cargo.toml

cd contracts/solvency-verifier
cargo test
# stellar contract build   # needs stellar-cli 30.0.1+ and wasm32v1-none
