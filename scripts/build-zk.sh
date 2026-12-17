#!/usr/bin/env bash
# MuxVault Sprint 2 ZK kill gate — reproducible DEV build.
# Compile circuit, run a single-party local trusted setup (DEV ONLY, never
# trust these keys with real funds), generate the fixture proof, verify it.
#
# Prerequisites: node/npm, circom 2.2.3 binary on PATH (or set CIRCOM=/path),
# `npm install` done in the repo/scratch root (snarkjs, circomlib,
# circomlibjs). Run from the root that contains circuits/, scripts/,
# fixtures/, build/. WARNING: package.json must NOT contain
# "type": "module" — circom's generate_witness.js is CommonJS.
set -euo pipefail

CIRCOM="${CIRCOM:-circom}"
SNARKJS="./node_modules/.bin/snarkjs"
# 6,586 total constraints -> powers-of-tau 13 (8,192) is the smallest fit.
POT="${POT:-13}"
ENTROPY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"

mkdir -p build fixtures

echo "== compile =="
time "$CIRCOM" circuits/solvency_inclusion.circom \
  --r1cs --wasm --sym -l node_modules -o build
"$SNARKJS" r1cs info build/solvency_inclusion.r1cs

echo "== fixture (deterministic, test-only salts) =="
node scripts/gen-fixture.mjs

echo "== powers of tau (dev, single-party) =="
time "$SNARKJS" powersoftau new bn128 "$POT" build/pot_0000.ptau
time "$SNARKJS" powersoftau contribute build/pot_0000.ptau build/pot_0001.ptau \
  --name="muxvault-dev-only" -e="$ENTROPY"
time "$SNARKJS" powersoftau prepare phase2 build/pot_0001.ptau build/pot_final.ptau

echo "== groth16 setup (dev, single-party) =="
time "$SNARKJS" groth16 setup build/solvency_inclusion.r1cs \
  build/pot_final.ptau build/solvency_0000.zkey
time "$SNARKJS" zkey contribute build/solvency_0000.zkey \
  build/solvency_final.zkey --name="muxvault-dev-only" -e="$ENTROPY"
"$SNARKJS" zkey export verificationkey build/solvency_final.zkey \
  fixtures/verification_key.json

echo "== witness + proof + verify =="
time node build/solvency_inclusion_js/generate_witness.js \
  build/solvency_inclusion_js/solvency_inclusion.wasm \
  fixtures/input.json build/witness.wtns
time "$SNARKJS" groth16 prove build/solvency_final.zkey build/witness.wtns \
  fixtures/proof.json fixtures/public.json
time "$SNARKJS" groth16 verify fixtures/verification_key.json \
  fixtures/public.json fixtures/proof.json

ls -lh build/*.r1cs build/*.zkey build/*.ptau fixtures/*.json
