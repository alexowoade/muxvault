#!/usr/bin/env bash
# Negative tests for the solvency inclusion fixture. Run from scratch root
# after scripts/build-zk.sh. Each case must FAIL; script exits non-zero if
# any case unexpectedly passes.
set -uo pipefail
SNARKJS="./node_modules/.bin/snarkjs"
fail=0

echo "== N1: tampered public threshold must not verify =="
node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("fixtures/public.json"));const i=p.indexOf("1000000000");if(i<0)process.exit(2);p[i]="999999999999";fs.writeFileSync("/tmp/pub-tamper.json",JSON.stringify(p))'
if "$SNARKJS" groth16 verify fixtures/verification_key.json /tmp/pub-tamper.json fixtures/proof.json; then
  echo "UNEXPECTED PASS N1"; fail=1
else
  echo "ok: rejected"
fi

echo "== N2: balance below threshold must not produce a witness =="
node -e 'const fs=require("fs");const i=JSON.parse(fs.readFileSync("fixtures/input.json"));i.minBalanceThreshold="6000000000";fs.writeFileSync("/tmp/input-below.json",JSON.stringify(i))'
if node build/solvency_inclusion_js/generate_witness.js \
     build/solvency_inclusion_js/solvency_inclusion.wasm \
     /tmp/input-below.json /tmp/witness-below.wtns 2>/dev/null; then
  echo "UNEXPECTED PASS N2"; fail=1
else
  echo "ok: witness generation rejected"
fi

echo "== N3: wrong Merkle path index must not produce a witness =="
node -e 'const fs=require("fs");const i=JSON.parse(fs.readFileSync("fixtures/input.json"));i.merklePathIndices[0]=1-i.merklePathIndices[0];fs.writeFileSync("/tmp/input-path.json",JSON.stringify(i))'
if node build/solvency_inclusion_js/generate_witness.js \
     build/solvency_inclusion_js/solvency_inclusion.wasm \
     /tmp/input-path.json /tmp/witness-path.wtns 2>/dev/null; then
  echo "UNEXPECTED PASS N3"; fail=1
else
  echo "ok: witness generation rejected"
fi

echo "== N4: wrong salt (nullifier/leaf mismatch) must not produce a witness =="
node -e 'const fs=require("fs");const i=JSON.parse(fs.readFileSync("fixtures/input.json"));i.salt=(BigInt(i.salt)+1n).toString();fs.writeFileSync("/tmp/input-salt.json",JSON.stringify(i))'
if node build/solvency_inclusion_js/generate_witness.js \
     build/solvency_inclusion_js/solvency_inclusion.wasm \
     /tmp/input-salt.json /tmp/witness-salt.wtns 2>/dev/null; then
  echo "UNEXPECTED PASS N4"; fail=1
else
  echo "ok: witness generation rejected"
fi

exit "$fail"
