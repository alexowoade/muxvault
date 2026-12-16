# MuxVault v2 — Stage 0 Research Plan

Date: 2026-12-16 (research only; no contract edits, no deploy, no tx submitted,
no spend, no keys generated or handled). v1 at `~/workspace/muxvault` is
read-only reference. All on-chain reads below are `simulateTransaction` /
`getLedgerEntries` / `getLatestLedger` only, run 2026-12-16 ~06:22–06:27 UTC.
Anything not verified is flagged **UNVERIFIED**. No address in this file is
invented; each is copied from a cited source or a live simulation result.

> House-rule conflict to resolve before Stage 1: `muxvault-v2/AGENTS.md`
> (copied from v1) says "Yield is SIMULATED… Never claim… any external
> lending integration" and "No mainnet, no spend". v2's whole point is a real
> Blend integration and a possible mainnet deploy. Those rules must be
> rewritten for v2 by Alex's explicit word before any code changes; until
> then they still bind, and this plan does not override them.

## 1. Blend pools — verified IDs and reserves

### 1.1 Testnet (Blend v2, "TestnetV2")

Official source: Blend's own `blend-utils/testnet.contracts.json`
(https://github.com/blend-capital/blend-utils/blob/main/testnet.contracts.json),
fetched live 2026-12-16:

- TestnetV2 pool: `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`
- Pool Factory V2: `CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6`
- Backstop V2: `CBDVWXT433PRVTUNM56C3JREF3HIZHRBA64NB2C3B2UNCKIS65ZYCLZA`
- Pool WASM hash (`lendingPoolV2`):
  `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e`

Live simulation at testnet ledger 6,275,704 (2026-12-16):

- `get_reserve_list()` →
  `[CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC (XLM SAC),
    CAZAQB3D7KSLSNOSQKYD2V4JP5V2Y3B4RDJZRLBFCCIXDCTE3WHSY3UE (wETH),
    CAP5AMC2OHNVREO66DFIN6DHJMPOBAJ2KCDDIMFBR7WWJH5RZBFM3UEI (wBTC),
    CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU (BlendUSDC)]`
- `get_config()` → `{bstop_rate: 1000000, max_positions: 8,
  min_collateral: 0, oracle: CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI,
  status: 0}` (status 0 = Admin Active).
- BlendUSDC reserve (index 3): `b_rate = 1078779430647` (see §2 for scale),
  `b_supply = 1613690728131`, `d_rate = 1099263393408`, decimals 7, enabled.
- XLM reserve (index 0): `b_rate = 3325773616315` — testnet XLM b_rate is
  wildly inflated by test activity; do not use testnet rates in any pitch.

**Critical design fact:** the testnet pool's USDC reserve is **BlendUSDC**
(`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`, Blend's own test
token from the testnet.blend.capital faucet), **not** Circle USDC.
`get_reserve(CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)`
(Circle testnet USDC SAC) returns `Error(Storage, MissingValue)` — there is
no Circle-USDC reserve in this pool. DeFindex states the same:
https://docs.defindex.io/integration-guide/creating-a-defindex-vault
("On Testnet, DeFindex strategies use a test USDC issued by the Blend Capital
testnet deployment — BlendUSDC… On Mainnet, strategies use real USDC
(Circle)").

Consequence for v2: the vault's token must be **per-network configuration** —
BlendUSDC on testnet, Circle USDC on mainnet — or use the XLM reserve on
both networks (XLM SAC differs per network too, see §1.2). A single
hardcoded "USDC" address across networks will silently break. Recommended:
USDC path with explicit per-network token config, labelled BlendUSDC
(testnet) vs Circle USDC (mainnet) everywhere in UI/docs. Never call
BlendUSDC "USDC" without the qualifier.

**Testnet Blend v2.1 pool ID: UNVERIFIED.** DeFindex runs Blend v2.1
strategies on testnet (e.g. USDC strategy
`CDY2C6TLNPDNETNU5Z6764MJ7WXOX7EB77YGH6HT73XCWA6ANFZJDXIF`,
https://hackathons.defindex.io/, verified on chain 2026-10-25 per that page),
so a v2.1 testnet pool exists, but its pool contract ID is not in
`blend-utils/testnet.contracts.json` (which lists only V2 contracts) and was
not found in an official Blend source during this research. Do not guess it.
Stage 1 must either (a) build against the verified TestnetV2 pool above, or
(b) first obtain the v2.1 testnet pool ID from Blend's official docs/UI and
verify it with `get_reserve_list()` before wiring anything. Option (a) is
recommended: same pool WASM/interface, zero discovery risk.

### 1.2 Mainnet (Blend v2.1, "Fixed v2.1") — the pool to target

Blend v2.1 mainnet infrastructure (official Blend docs, Oct 2026, via
https://lumenloop.com/knowledge?cursor=W251bGwsIjIwMjYtMTItMTFUMTc6MDk6MDguNDAyMzU1KzAwOjAwIiwiMDFhMjY2MTQtN2NiOC03NTYwLWE1NzEtNjUzYzA4OWFiMmVlIiwiZTVmZTQ5YmNiODA3Nzg0YiIsImJlZm9yZSJd):

- Backstop v2.1: `CCS4AZ5ORM6VLLPJTJUFRNXWBMHOO3L5WHHRPL2ZMILE35ZDMQFHOQMJ`
- Pool Factory v2.1: `CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL`
- Comet v1.1 BLND:USDC: `CASYAKK3SHDN6S2E6IUOBVRXT3KKPVQCVQO4GNBDTVE6XZQQMW4UMIHE`
- BLND token (unchanged): `CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY`

The Fixed v2.1 pool ID itself was not printed in any official page found, so
it was derived on-chain and then verified by simulation (mainnet ledger
66,022,199–66,022,202, 2026-12-16):

- `backstop_v2.1.reward_zone()` →
  `["CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO"]` (sole member;
  consistent with reporting that Fixed v2.1 is "the only member of the v2.1
  reward zone", https://whalehub.io/blog/blend-pools-stellar).
- That pool's instance executable WASM hash is
  `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` — identical
  to Blend's published `lendingPoolV2` hash in blend-utils, confirming v2.1
  runs the same pool code with a new backstop (also stated in
  https://whalehub.io/blog/blend-pools-stellar).
- `get_config()` → `{bstop_rate: 2000000, max_positions: 6,
  min_collateral: 50000000, oracle: CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS,
  status: 0}` (Admin Active).
- `get_reserve_list()` →
  `[CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA (XLM SAC, mainnet),
    CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75 (Circle USDC SAC),
    CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV (EURC, per
    DeFindex/WhaleHub asset lists; EURC identity not independently simulated)]`
- USDC reserve (index 1): `b_rate = 1014801590109`,
  `b_supply = 131991822048656` (≈13.2M bUSDC), `d_supply = 116013815801628`,
  c_factor 0.95, max_util 0.90, enabled, decimals 7.
- XLM reserve (index 0): `b_rate = 1000110272852`,
  `b_supply = 7005646980472841` (≈700M bXLM), c_factor 0.75, enabled.

Note the XLM SAC is **not** the same on both networks: testnet
`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`, mainnet
`CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` (read directly
from each pool's `get_reserve_list()`). Some third-party docs wrongly claim
one address for both networks; trust the on-chain lists.

**Do not target the old Fixed V2 pool**
`CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD`: live simulation
shows `status: 3` (On Ice — no new borrowing; supply/withdraw still possible
but it is the deprecated pool) and most liquidity has migrated to v2.1
(compare b_supply above vs Fixed V2 USDC `b_supply = 178384157834263` at
`b_rate = 1163396930036`, XLM `b_supply = 6171120555430`). WhaleHub's
6 Dec 2026 snapshot still showed most money in Fixed V2
(https://whalehub.io/blog/blend-pools-stellar); live 16 Dec data shows the
migration has since happened. Re-verify status and b_supply on deploy day;
pool status can change (e.g. if backstop queued withdrawals exceed the
threshold, a pool goes On Ice).

Pool choice summary: testnet = TestnetV2 `CCEB…HGF` with BlendUSDC reserve;
mainnet = Fixed v2.1 `CBAK…WAO` with Circle USDC reserve. Same `submit`
interface and same pool WASM hash on both, so one adapter serves both with
per-network config (pool ID + token ID).

## 2. Pool interface (submit / Request / Reserve / Positions)

Verified from live simulation return shapes plus Blend-source-derived
references (https://docs.leontief.tech/integrations/blend and
https://www.orionhq.run/blog/blend-doesnt-owe-you-an-event, both quoting
`blend-contracts-v2` `pool/src/pool/actions.rs`; cross-checked against the
on-chain structs below). Stage 1 should still pin the exact types from the
official repo https://github.com/blend-capital/blend-contracts-v2 before
coding — **the Rust source itself was not re-read line-by-line in Stage 0**.

```
submit(from: Address, spender: Address, to: Address, requests: Vec<Request>) -> Positions
submit_with_allowance(...)   // variant using token allowance; not needed if adapter is spender

struct Request { request_type: u32, address: Address /* reserve asset */, amount: i128 /* underlying, 7-dec */ }

enum RequestType (u32):
  Supply = 0, Withdraw = 1, SupplyCollateral = 2, WithdrawCollateral = 3,
  Borrow = 4, Repay = 5, FillUserLiquidationAuction = 6,
  FillBadDebtAuction = 7, FillInterestAuction = 8, DeleteLiquidationAuction = 9
```

MuxVault adapter must use **Supply (0) / Withdraw (1) only** — never
SupplyCollateral: the vault never borrows, so collateral status only adds
liquidation/seizure risk with no benefit. (Same reasoning as other live
integrations, e.g.
https://github.com/stellar-zklab/soroban-yield-vault/commit/5b00bcba5f2bb356cd0148862ea77d67b10935ac.)
For Supply, `from` = `spender` = adapter contract, `to` = adapter; the pool
pulls tokens via SAC `transfer(from, pool, amount)`, so the adapter must
pre-authorize exactly that transfer with `authorize_as_current_contract`
(the v1 AGENTS.md already documents this pattern for the surplus-credit v2
path). For Withdraw, tokens go to `to` (adapter, then on to vault).

```
get_reserve(asset: Address) -> Reserve
struct Reserve { asset: Address, config: ReserveConfig, data: ReserveData, scalar: i128 }
struct ReserveConfig { c_factor, decimals, enabled, index, l_factor, max_util,
                       r_base, r_one, r_two, r_three, reactivity, supply_cap, util }
struct ReserveData   { b_rate, b_supply, backstop_credit, d_rate, d_supply, ir_mod, last_time }

get_positions(address: Address) -> Positions
struct Positions { collateral: Map<u32 /* reserve index */, i128 /* bTokens */>,
                   liabilities: Map<u32, i128 /* dTokens */>,
                   supply: Map<u32, i128 /* bTokens */> }
```

Live-verified field names/shapes: the `get_reserve` and `get_positions`
simulation outputs in §1 match these structs exactly (empty positions return
three empty maps). Reserve `index` is the map key in Positions (USDC index 1
on mainnet Fixed v2.1, index 3 on testnet TestnetV2; XLM index 0 on both) —
read it from `get_reserve().config.index`, never hardcode.

**b_rate scale:** `b_rate` is scaled by 10^12 (SCALAR_12):
`underlying = b_tokens * b_rate / 1_000_000_000_000`, floor rounding.
(`reserve.scalar = 10000000` is the asset's 7-decimal scalar, a different
thing.) Mainnet USDC b_rate 1014801590109 ≈ 1.0148 underlying per bToken.
Adapter accounting must value its position as
`positions.supply[index] * b_rate / 10^12` read live, and reconcile against
vault liabilities with the same delta-0 discipline as v1. Rounding: supply
mints bTokens floor, withdraw of an underlying amount burns ceil — dust of
a few stroops is expected; the reconciliation equation needs an explicit
rounding/dust term, decided in Stage 1, not hidden.

Also note `min_collateral = 50000000` (5 USDC at 7 dec) on mainnet Fixed
v2.1 — that gates collateral/borrow positions, not plain Supply, but Stage 1
must confirm a 2 USDC plain Supply is accepted (simulate before seeding;
if a minimum applies, seed amount rises — see §5).

## 3. Circle USDC SAC addresses — verified

- Testnet: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Mainnet: `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`

Both confirmed in official Stellar docs:
https://developers.stellar.org/docs/tokens/cross-chain-transfers and
https://developers.stellar.org/docs/build/agentic-payments/x402/seller-and-agent-guide
(7 decimals; classic issuers `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
testnet / `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` mainnet).
Mainnet ID additionally verified live: it is reserve index 1 in Fixed v2.1
(§1.2). Testnet ID verified live by its *absence* from the Blend testnet
pool (§1.1) — Circle testnet USDC is real and faucet-funded, but Blend
testnet does not accept it. `G...` accounts need a USDC trustline; contract
(`C...`) addresses do not.

## 4. Stellar Registry CLI

Available and usable on both networks, beta quality:

- Install: `cargo binstall stellar-registry-cli` (prebuilt; `cargo install`
  is slow because it embeds the Stellar CLI). It installs as a Stellar CLI
  plugin: `stellar registry …`. Source:
  https://stellarscaffold.org/docs/registry and
  https://developers.stellar.org/meetings/2026/11/12.
- Commands: `publish` (upload WASM + register in one step),
  `publish-hash` (register an already-uploaded WASM hash:
  `stellar registry publish-hash --wasm-hash <HASH> --wasm-name <NAME>
  --version <VERSION> [--author <ADDR>] [--dry-run]`),
  `deploy`, `register-contract`. `publish-hash`/`register-contract` are
  expected to be folded into the main commands eventually (backlog), so pin
  the CLI version used and record it.
- Namespaces: root registry requires governance approval; anyone can publish
  under **`unverified/`** (e.g. `unverified/muxvault-vault`). The prefix is
  mandatory without approval — omitting it targets the root registry and
  fails. Versions are semver and monotonic (after 0.1.0 you cannot publish
  0.0.1). `unverified/` entries carry no trust: anyone can publish a
  lookalike name there, so docs must always pair the registry name with the
  contract ID and WASM hash.
- Testnet vs mainnet: the registry exists on both (the guide links testnet
  and mainnet WASM/contract listings); network is selected via the usual
  Stellar CLI network config. **UNVERIFIED:** the exact registry contract
  IDs per network and the current CLI version number were not read in
  Stage 0 — capture both at Stage 5/6 time from
  https://stellarscaffold.org/docs/registry before running anything.
- Cost: **UNVERIFIED** (no published fee schedule found). Each
  publish/publish-hash/register is one Soroban invoke writing a small entry;
  budget <1 XLM per call on mainnet plus entry rent, and use `--dry-run`
  first to read the simulated fee before submitting. Note `publish` also
  uploads the WASM — if the WASM is already on chain from deployment, use
  `publish-hash` to avoid paying the (large, §5) upload write fee twice.
- Local state: `stellar` CLI is **not installed** in this workspace
  environment (checked 2026-12-16); v1 used stellar-cli 30.0.1 elsewhere.
  Registry work needs the CLI + plugin installed on Alex's machine or here,
  decided in Stage 5.

Registry publishing is a nice-to-have proof/discovery step, not on the
critical path: schedule it after mainnet deploy (or testnet-only if mainnet
is cut), never let it block submission.

## 5. Mainnet cost estimate

XLM price used: **$0.116–0.117** (Finnhub XLM/USDT 0.116 at
2026-12-16 06:19 UTC, https://finnhub.io/?q=%22XLM%22; The Block $0.1168–0.1170,
https://www.theblock.co/price/stellar). USD figures use $0.117 and will move.

Assumptions (explicit): 4 contracts deployed — omnibus-vault (~17.0 kB WASM,
v1 actual 17,008 B), pq-guardian-verifier (~2.7 kB, v1 actual 2,726 B),
yield adapter replaced by a Blend adapter (**assumed ~8 kB; UNVERIFIED until
built** — v1 simulated adapter was 5,067 B), plus the vault/adapter/verifier
instances and their persistent entries. TTL target 180 days =
3,110,399 ledgers (network `max_entry_ttl` 3,110,400; extend to max−1, as v1
learned). Seed = 2 USDC supplied to Blend. One deployer account pays fees;
admin/operator/treasury are separate accounts as in v1.

Measured inputs (mainnet simulation, ledger 66,022,207, 2026-12-16):

| Item | Measured / basis | XLM |
|---|---|---|
| Upload omnibus-vault WASM 17,008 B | simulated minResourceFee 227,595,331 stroops | 22.76 |
| Upload verifier WASM 2,726 B | simulated 51,126,132 stroops | 5.11 |
| Upload adapter WASM 5,067 B (v1 size) | simulated 78,571,624 stroops | 7.86 |
| Upload Blend adapter, assumed ~8 kB | scaled from above (~1.34 XLM/kB write fee) | ~10.7 |
| Create/deploy 4 contract instances | **UNVERIFIED** (create simulation needs real constructor; allowance) | ~5 each = 20 |
| TTL extend to 180 d, all entries (~37 kB total) | simulated mainnet instance extend: 0.114 XLM for 512 B adding 2.36M ledgers ⇒ ~0.00095 stroop/B/ledger; 37 kB × 3.11M ledgers | ~11 |
| Registry publish-hash ×4 (optional) | UNVERIFIED, §4 | <4 |
| Seed/payout/sweep/recall/freeze txs (~15 txs) | inclusion fee mode 200 stroops (mainnet getFeeStats, ledger 66,022,203) + resource fees | <2 |
| Account reserves: deployer + admin + operator + treasury (base reserve 0.5 XLM each, from ledger header baseReserve 5,000,000 stroops; +0.5 per trustline) | locked, recoverable on account merge | ~3–4 |

Two warnings on these numbers:

1. **Mainnet upload write fees dominate** (~1.34 XLM per kB at current state
   size, total live Soroban state 1.69 GB). Testnet upload simulation showed
   ~0.005 XLM only because the v1 WASM was already uploaded there (read-only
   footprint) — testnet fees are not a guide to mainnet fees. Conversely,
   v1's testnet TTL extension actually charged 186.79 testnet XLM
   (deployments/testnet.json `ttlExtension`), far above the mainnet
   simulation rate — that included a large padded resource fee. Treat both
   as bounds, re-simulate every step on mainnet immediately before
   submitting, and never submit with an unexamined fee.
2. Rent/write pricing varies with network state; figures are a 2026-12-16
   reading, not a quote.

**Total estimate: ~75–90 XLM in fees/rent (≈ $9–11), plus 2 USDC seed
principal (recoverable by withdrawing), plus ~4 XLM locked reserves.**
Recommended funding: **120 XLM (≈ $14) + 3 USDC** to the deployer (3rd USDC
covers a possible minimum-supply surprise or a second seed round-trip;
unspent amounts stay in Alex's accounts). This is a hard cap to re-confirm
with Alex before any mainnet step; if simulated fees on the day exceed the
funded amount, stop and re-ask — do not top up silently.

Safe funding method: Muse generates the mainnet deployer keypair locally in
a gitignored file (mode 600, same discipline as v1 `testnet-keys.json`),
shows Alex **only the public `G...` address**, and Alex sends 120 XLM +
3 USDC to it from his own wallet/exchange (USDC trustline must be added to
the deployer account first — a 0.5 XLM reserve step Muse can submit once
the account exists, or Alex adds it from his wallet UI if it supports
trustlines for external accounts; decide at Stage 6). **Alex never pastes a
secret key, seed phrase, or exchange credential in chat, and Muse never
asks for one.** Admin/operator keys are generated the same way; only public
addresses are shared. After the demo, remaining XLM/USDC can be swept back
to an address Alex provides.

## 6. Testnet reset risk

Conflicting sources:

- Older schedule: testnet reset **2026-12-16 17:00 UTC** (resets run 2–4×/yr
  at 17:00 UTC). Still shown by legacy docs
  (https://legacydocs.stellar.org/docs/networks, listing Dec 16, 2026),
  DeFindex hackathon page ("next reset is scheduled for December 16, 2026",
  verified on chain 2026-10-25, https://hackathons.defindex.io/), Fireblocks
  (https://support.fireblocks.io/hc/en-us/articles/9041262205852-Stellar-and-Hedera-testnet-resets),
  and a Circle sandbox maintenance notice for Dec 17, 2026.
- Current official docs, updated **2026-11-24**: "There are no more resets
  scheduled for 2026. Scheduled reset dates have not yet been announced for
  2027." (https://developers.stellar.org/docs/networks). This is newer than
  every source above and is the authoritative page.

Live state at research time: testnet ledger **6,275,734** at
2026-12-16 ~06:26 UTC (parent task recorded 6,275,695 at 06:22 UTC),
protocol 30, advancing normally; the v1 contracts and the Blend TestnetV2
pool all read fine. A reset would restart the ledger near genesis and wipe
accounts/contracts/history.

Assessment: the Dec 16 date was almost certainly the previously scheduled
reset that SDF later cancelled/postponed (hence the Nov 24 docs update
removing it). Residual risk is low but not zero — third parties (Circle)
planned around a Dec 17 window, and SDF could still announce late, though
their own docs promise ≥2 weeks' notice.

Recommendation:

1. **No v2 testnet deployment before 2026-12-18** — which costs nothing,
   since IronSeal (Dec 18) and PartGate (Dec 21) own Alex's time until then
   anyway (§7). Build/unit-test work is reset-immune.
2. On **2026-12-22 morning**, before any testnet deploy: check
   `getLatestLedger` (ledger should be ≈6.37M+ if no reset; near-genesis =
   reset happened) and re-run `get_reserve_list()` on the Blend pool. If a
   reset did occur, Blend testnet contracts may be redeployed at new IDs —
   re-fetch `blend-utils/testnet.contracts.json` and re-verify; do not reuse
   §1.1 IDs blindly.
3. v1 exposure: v1 testnet contracts (TTL extended to ledger 9,385,506)
   would be wiped by any reset regardless of TTL. v1 fallback is the
   submitted BUIDL, GitHub repo, recorded checkpoint
   (`deployments/checkpoint.json`), and tx hashes in docs — all survive a
   reset as records, but live-demo links would die. If a reset happens
   before judging ends, redeploying v1 testnet from the frozen code is a
   recovery option to put to Alex, weighing the freeze rule. Mainnet v2, if
   deployed, is reset-immune and becomes the live proof.

## 7. Stage plan, 22–28 Dec 2026

Constraints honoured: IronSeal mainnet deadline **Dec 18**, PartGate submit
**Dec 21** — no v2 work competes with either; v2 starts Dec 22. DoraHacks
submission target **Dec 28**. v1 stays frozen and untouched throughout; v2
is a separate copy (`~/workspace/muxvault-v2`) and a separate submission
update only as the hackathon rules allow — **UNVERIFIED:** whether v2 may
replace/update the v1 BUIDL or must be a new entry; check rules at Stage 1
before promising either. Each stage ends with tests green + a short report;
Alex releases stages one by one. Any mainnet step needs its own explicit go.

- **Stage 1 — Dec 22: Blend adapter contract + AGENTS.md rewrite.**
  Morning: reset check + pool re-verification (§6). Rewrite v2 house rules
  (real Blend yield labelling, mainnet allowed only on explicit go).
  Replace simulated yield adapter with Blend adapter: Supply/Withdraw only,
  `authorize_as_current_contract` exact-transfer pre-auth, position valued
  from live `get_positions` + `b_rate`, per-network config (pool ID, token
  ID, reserve index read on-chain). Mock-pool unit tests incl. b_rate drift
  with no new deposit, withdraw-shortfall, frozen-vault recall path.
  Gate: `cargo test --workspace` green; no simulated-yield wording left.
- **Stage 2 — Dec 23: testnet deploy + seed (BlendUSDC).**
  Deploy adapter → verifier → vault (v1 order preserved) on testnet against
  TestnetV2/BlendUSDC; faucet BlendUSDC; seed deposits via CAP-84 W
  addresses, sweep to Blend, payout, recall, guardian freeze/unfreeze;
  extend TTLs to max−1. Gate: reconcile delta 0 (with explicit dust term),
  tx hashes recorded, snapshot live-read.
- **Stage 3 — Dec 24: indexer/API/UI honesty pass.**
  Ledger-api + web read the Blend position live (bTokens × b_rate), label
  BlendUSDC (testnet) correctly, show pool ID/status/b_rate with ledger
  number, DEMO FIXTURE vs LEDGER-API badge discipline kept. Gate: 80-test
  suite adapted and green, cold-clone verify.
- **Stage 4 — Dec 25–26: buffer / video.**
  Buffer for slippage (Christmas; assume reduced availability). Video:
  real testnet sweep into Blend and b_rate-valued recall, story first,
  voice/form Alex's call. Gate: Alex approves cut; no claim of mainnet or
  of a specific APY (rates are variable; quote only a dated live reading).
- **Stage 5 — Dec 26–27: registry (testnet) + mainnet rehearsal.**
  Install stellar CLI + registry plugin; `publish-hash` under
  `unverified/` on testnet with `--dry-run` first. Mainnet rehearsal =
  simulation only: re-simulate uploads/deploys/seed against Fixed v2.1,
  confirm 2 USDC Supply accepted, final fee total vs §5 cap, present to
  Alex for the funding decision. Gate: written go/no-go from Alex.
- **Stage 6 — Dec 27: mainnet deploy (only on Alex's explicit go + funding).**
  Generate deployer/admin/operator keys locally (gitignored, 600); Alex
  funds deployer public address with 120 XLM + 3 USDC (§5 method; never a
  secret in chat). Deploy 4 contracts, seed 2 USDC, sweep to Fixed v2.1,
  small payout + recall round-trip, extend all TTLs to 180 d, registry
  `publish-hash` on mainnet. Gate: reconcile delta 0 on mainnet, all IDs/
  hashes recorded, remaining funds swept back or left by Alex's choice.
  If no-go: submit testnet-only v2; mainnet section of the write-up becomes
  "simulated, costed, ready" with §5 numbers — honest, not claimed live.
- **Stage 7 — Dec 28: submit + freeze.**
  Final cold verify, README/BUIDL with per-network IDs, dated b_rate/APY
  reading labelled as variable, AI-use disclosure, video link. Submit,
  then freeze: no commits/redeploys until judging ends.

Fallbacks: if Blend testnet pool is gone/reset (Stage 2 gate fails), fall
back to v1 submission as-is and spend remaining days on video/docs only.
If mainnet fees spike above cap, Stage 6 is cut, not topped up. If time
compresses, cut registry (Stage 5) first, then video length — never the
reconcile-delta-0 gate.

## 8. Open items / unverified list

1. Testnet Blend v2.1 pool contract ID — UNVERIFIED (§1.1); plan avoids it.
2. Blend adapter WASM size (~8 kB assumed) and create-contract fees —
   UNVERIFIED until built/simulated (§5).
3. Registry contract IDs, CLI version, publish fees — UNVERIFIED (§4);
   dry-run first.
4. Whether 2 USDC plain Supply clears any minimum on Fixed v2.1 —
   simulate in Stage 5 rehearsal (§2).
5. EURC reserve identity on Fixed v2.1 — not simulated; irrelevant to v2.
6. DoraHacks rules on updating vs replacing the v1 BUIDL with v2 —
   check Stage 1 (§7).
7. Exact Rust types from `blend-contracts-v2` source — pin at Stage 1 (§2).
8. Testnet reset: assessed low-risk, re-check Dec 22 (§6).
