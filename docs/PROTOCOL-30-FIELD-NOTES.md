# Protocol 30 Field Notes

Proven against live Stellar testnet during MuxVault v1 (2026-12-16) and v2
Stage 0 research. Each note states what was observed, not what docs promise.
Testnet only. No mainnet claim is made anywhere in this project.

## 1. ADDRESS_V2 custom-account credentials are accepted live

A hand-rolled `__check_auth` custom account (no OpenZeppelin; stellar-accounts
0.8.0 pins soroban-sdk ^28, incompatible with SDK 30) was authorized from
TypeScript with default ADDRESS_V2 credentials and accepted by the host on
testnet for payout, sweep, recall, and an ML-DSA-65 guardian freeze. No legacy
ADDRESS fallback was needed. Signature variants carry no caller-supplied
public key; role keys load from instance storage only, so self-signing with a
fresh key is structurally impossible.

## 2. CAP-84 helpers are top-level SDK exports, id is a decimal string

In @stellar/stellar-sdk 17.4.0, `encodeMuxedContractAddress(contractId, id)`
and `extractBaseAddress(W)` are top-level exports, not StrKey methods. The id
argument is a decimal string, not bigint or number. There is no
decode-to-{base,id} helper: read the u64 from payload bytes 32..40 big-endian
after `StrKey.decodeMuxedContract(W)`. `addSacTransferOperation` accepts a
`W...` destination and preserves it as muxedContract in the envelope.

## 3. SAC transfer events: to_muxed_id is not always u64

Protocol 30 SAC transfer events carry a map `{amount, to_muxed_id}` instead of
a plain i128, but foreign traffic also produces bytes/string muxed ids
(muxed-account ids). Only an scvU64 `to_muxed_id` is a CAP-84 customer credit;
anything else must be classified unattributed, never guessed and never thrown
on. An indexer that throws on foreign native-SAC events dies within minutes:
v1 skipped tens of thousands of foreign events per replay.

## 4. Horizon effect paging prefix is operation TOID + 1

For the same SAC credit, the RPC event id prefix was the operation TOID while
the Horizon effect paging token prefix was TOID + 1 (observed:
`0026949562572816384-...` vs `0026949562572816385-...`). Suffixes differ per
rail and must never be used for dedup. Canonical dedup key:
`sac-credit:{op_toid}:{ordinal}`, Horizon rail subtracts 1. Two identical
deposits to the same customer in one operation both count; the same deposit
seen on both rails counts once.

## 5. RPC getEvents retention is 120,960 ledgers, about 7 days

`getHealth` reported retentionWindow exactly 120,960. Seed events age out of
RPC before January judging. Horizon has no `result_meta_xdr`; RPC
`getTransaction` resultMetaXdr sits behind the same window. What survives:
Horizon effects (`contract_credited` with `contract_muxed` W address and
`contract_muxed_id`) and operation parameters for invoke_host_function.
Design: recorded checkpoint captured inside the window, cross-verified
against Horizon, then RPC tail strictly after checkpointLedger. Never start
replay below `getHealth().oldestLedger`; fail with a typed retention error.

## 6. Persistent entries expire independently of instance

Extending instance and WASM code entries does not extend persistent entries.
v1 allowlist and adapter balance persistent entries had about 120k ledgers
(7 days) left while instance/WASM were already extended to about 180 days;
SAC Balance entries had about 518k. All ten entries (6 instance/WASM,
allowlist, adapter balance, 2 SAC balances) were extended and re-queried.
Role keys, policy, and frozen flag live in instance storage and share the
instance TTL. Audit storage durability per key, not per contract.

## 7. ExtendFootprintTTL simulation leaves diskReadBytes at 0

Simulating an extend-footprint operation returned `diskReadBytes=0`, and the
network rejected the submitted transaction as malformed. Setting disk read
bytes to cover serialized entry sizes fixed it. Also, extending to exactly
`max_entry_ttl` was rejected; extend to max minus 1.

## 8. symbol_short! caps at 9 characters

`set_frozen` is 10 characters and cannot use `symbol_short!`; guardian
context checks need `Symbol::new(&env, "set_frozen")`. Same for
`update_policy`, `sweep_to_yield`, `recall_from_yield`,
`set_recipient_allowlist`. `payout` fits.

## 9. Blend testnet USDC is BlendUSDC, not Circle USDC

Blend TestnetV2 pool `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`
reserves are XLM SAC, wETH, wBTC, and BlendUSDC
`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`. Circle testnet
USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` has no
reserve there (`Error(Storage, MissingValue)`). Token config is per-network
and BlendUSDC is never labelled plain USDC. b_rate scale is 1e12:
underlying = floor(b_tokens * b_rate / 10^12). Testnet XLM b_rate is wildly
inflated by test activity; never quote testnet rates as yield.

## 10. Duplicate SDK copies break instanceof

cap84-kit as a symlinked file: dependency carried its own
@stellar/stellar-sdk copy; objects built by one copy failed instanceof checks
in the other. Round-trip auth entries and deposit transactions through XDR
at package boundaries, and verify a single SDK instance with `npm ls`.
