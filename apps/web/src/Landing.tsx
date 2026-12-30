/**
 * Judge-first landing. Story first, proof second, list last.
 * Numbers come from App snapshot (recorded testnet seed in
 * browser-direct mode, labelled as such); capacity is design
 * capacity, not traction. No users, revenue, or APY claimed.
 */
import { useMemo, useState } from "react";
import { deriveCustomerAddress } from "cap84-kit/dist/address.js";
import { copyText, explorerTxUrl, formatStroops, stroopsToXlm, truncateAddress, yieldNote } from "./format.js";

const PROOF_VAULT = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
const SANDBOX_VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
const explorer = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;

function snippetFor(id: string, w: string) { return `import { deriveCustomerAddress, buildSacDepositTx } from "cap84-kit";
const VAULT = "${SANDBOX_VAULT}"; // Judge Sandbox (testnet)
const w = deriveCustomerAddress(VAULT, ${id}n); // -> ${w}
// show w at checkout; customer pays via SAC transfer (CAP-84)
const tx = buildSacDepositTx({ sourceAccountId, sourceSequence, destination: w, amountStroops: 5_000_000n });
// simulate, sign, submit with @stellar/stellar-sdk on testnet
// your indexer credits customer ${id} from the SAC event's to_muxed_id field
// operator payouts stay policy-gated on-chain: cap, allowlist, daily limit, reserve floor
// idle pool sweeps to Blend; the ML-DSA-65 guardian can freeze, never move funds
// reconcile any time: Proof A delta 0 stroops, Proof B SOLVENT_WITH_YIELD`; }

function FlowDiagram() {
  return (
    <svg className="flow" viewBox="0 0 540 300" role="img"
      aria-label="Customers pay their own W addresses, funds pool in one vault guarded by an ML-DSA-65 freeze-only guardian, idle pool sweeps to Blend yield">
      <defs>
        <linearGradient id="flowGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7ee2a0" /><stop offset="1" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      {["Customer 1", "Customer 2", "Customer 1,000,000"].map((label, i) => (
        <g key={label}>
          <rect x="4" y={18 + i * 104} width="158" height="56" rx="10" className="flow-box" />
          <text x="83" y={42 + i * 104} textAnchor="middle" className="flow-text">{label}</text>
          <text x="83" y={62 + i * 104} textAnchor="middle" className="flow-dim">W… address · 0 rent</text>
          <path d={`M162 ${46 + i * 104} C 215 ${46 + i * 104}, 225 150, 285 150`} className="flow-line" />
          <circle r="4" className="flow-dot" style={{ offsetPath: `path("M162 ${46 + i * 104} C 215 ${46 + i * 104}, 225 150, 285 150")`, animationDelay: `${i * 0.7}s` }} />
        </g>
      ))}
      <rect x="285" y="100" width="140" height="100" rx="14" className="flow-vault" />
      <text x="355" y="138" textAnchor="middle" className="flow-title">1 VAULT</text>
      <text x="355" y="162" textAnchor="middle" className="flow-vault-dim">pooled · policy-gated</text>
      <text x="355" y="182" textAnchor="middle" className="flow-vault-dim">delta 0 stroops</text>
      <path d="M425 150 L460 150" className="flow-line" />
      <circle r="4" className="flow-dot" style={{ offsetPath: 'path("M425 150 L460 150")', animationDelay: "0.4s" }} />
      <g aria-label="ML-DSA-65 guardian, freeze only">
        <path d="M355 200 L355 224" className="flow-line" />
        <path d="M355 220 l38 10 v20 c0 18 -16 30 -38 38 c-22 -8 -38 -20 -38 -38 v-20 z" className="flow-box" />
        <text x="355" y="246" textAnchor="middle" className="flow-text" fontSize="11">ML-DSA-65</text>
        <text x="355" y="260" textAnchor="middle" className="flow-dim" fontSize="9">guardian</text>
        <text x="355" y="272" textAnchor="middle" className="flow-dim" fontSize="9">freeze only</text>
      </g>
      <rect x="460" y="112" width="72" height="76" rx="12" className="flow-box" />
      <text x="496" y="146" textAnchor="middle" className="flow-text">Blend</text>
      <text x="496" y="168" textAnchor="middle" className="flow-yield">yield</text>
    </svg>
  );
}

function WGenerator({ id, setId }: { id: string; setId: (v: string) => void }) {
  const [copied, setCopied] = useState(false);
  const result = useMemo(() => {
    if (!/^\d+$/.test(id.trim())) return { error: "Enter a whole customer id, 0 or more." };
    try {
      const n = BigInt(id.trim());
      if (n > 18446744073709551615n) return { error: "Customer id must fit in u64." };
      return { address: deriveCustomerAddress(SANDBOX_VAULT, n) };
    } catch { return { error: "Could not derive that address." }; }
  }, [id]);
  return (
    <div className="generator">
      <label htmlFor="cust-id">Try it: customer id</label>
      <div className="row">
        <input id="cust-id" inputMode="numeric" value={id}
          onChange={(e) => { setId(e.target.value); setCopied(false); }} aria-label="Customer id" />
        <button disabled={!result.address}
          onClick={() => { if (result.address) void copyText(result.address).then(setCopied); }}>
          {copied ? "Copied! ✓" : "Copy W address"}
        </button>
      </div>
      <div className="mono small gen-out" aria-live="polite">
        {result.address ? truncateAddress(result.address, 18, 12) : <span className="gen-err">{result.error}</span>}
      </div>
      <div className="dim small">Derived locally · sandbox vault · no transaction.</div>
    </div>
  );
}

export interface LandingProps { total: string; yieldBalance: string; source: string; delta: string | null; }

function xlm2(stroops: string) { const v = BigInt(stroops); const whole = v / 10000000n; const cents = (v % 10000000n) / 100000n; return `${whole.toLocaleString("en-US")}.${cents.toString().padStart(2, "0")}`; }
export default function Landing({ total, yieldBalance, source, delta }: LandingProps) {
  const [custId, setCustId] = useState("42");
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const validId = /^\d+$/.test(custId.trim()) ? custId.trim() : "42";
  let snippetW = "W..."; try { snippetW = deriveCustomerAddress(SANDBOX_VAULT, BigInt(validId)); } catch {}
  const snippet = snippetFor(validId, snippetW);
  const sourceNote = source === "recorded-manifest" ? "recorded testnet seed, 2026-12-16" : source === "live" ? "live testnet snapshot" : "demo fixture, not live";
  return (
    <>
      <section className="hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow">STELLAR TESTNET · CAP-84 + CAP-87 · PROTOCOL 30</div>
          <h2 className="hero-title">Built for 1,000,000 customers.<br />1 contract.<br /><span className="grad">0 rent</span> per deposit address.</h2>
          <p className="hero-lede">
            Customer forgot the memo. MuxVault still knows whose money arrived.
            Built for a fintech or anchor receiving deposits from many customers:
            every customer gets their own <span className="mono">W...</span> deposit
            address, funds pool in one vault, and idle float sweeps to real Blend yield.
            Vault totals reconcile publicly (delta 0 at seed, 2026-12-16), and a customer can privately prove a
            balance of at least X (BN254 Groth16 ZK, operator-anchored root, up to 1,024 customers per root). No memos, no million reserves.
          </p>
          <div className="row wrap hero-ctas">
            <a className="cta primary" href="#sandbox">Try the sandbox</a>
            <a className="cta ghost" href="https://youtu.be/x4dQdxTIp4g" target="_blank" rel="noreferrer">Watch the demo (2:40)</a>
          </div>
          <div className="trust-row small" aria-label="Trust links">
            <span className="safety-chip">Unaudited · Testnet only · Not for real funds</span>
            <a href="https://github.com/alexowoade/muxvault/actions/workflows/ci.yml" target="_blank" rel="noreferrer">CI ran Node + Rust</a>
            <a href="https://youtu.be/x4dQdxTIp4g" target="_blank" rel="noreferrer">Demo video (2:40)</a>
            <a href="#proof">See the proof</a>
          </div>
          <WGenerator id={custId} setId={setCustId} />
        </div>
        <div className="hero-visual"><FlowDiagram /></div>
      </section>

      <section className="stat-grid" aria-label="Proof numbers">
        <div className="stat-card"><span className={`data-chip ${source === "live" ? "live" : "recorded"}`}>{source === "live" ? "LIVE" : "RECORDED · 2026-12-16"}</span><div className="stat-num">{xlm2(total)} XLM</div><div className="stat-label">vault total</div><div className="dim small">{stroopsToXlm(BigInt(total))} XLM · {formatStroops(total)} stroops · {sourceNote}</div></div>
        <div className="stat-card"><span className={`data-chip ${source === "live" ? "live" : "recorded"}`}>{source === "live" ? "LIVE" : "RECORDED · 2026-12-16"}</span><div className="stat-num">{xlm2(yieldBalance)} XLM</div><div className="stat-label">deployed in Blend</div><div className="dim small">{stroopsToXlm(BigInt(yieldBalance))} XLM deployed, including 30 XLM principal · {yieldNote(source, yieldBalance)}</div></div>
        <div className="stat-card accent"><span className="data-chip recorded">RECORDED · 2026-12-16</span><div className="stat-num">delta {delta === null ? "—" : formatStroops(delta)}</div><div className="stat-label">stroops, reconciled at seed</div><div className="dim small">Delta 0 at seed, 2026-12-16. Proof A: recorded cashflow vs vault balance. Live total above includes later Blend accrual, so it is higher.</div></div>
        <div className="stat-card"><span className="data-chip live">CI</span><div className="stat-num">199</div><div className="stat-label">tests passing</div><div className="dim small">contracts 68 · kit 42 · api 36 · web 24 · x402 11 · scripts 8 · anchor 4 · mcp 6</div></div>
      </section>

      <section className="panel" id="blend-usdc">
        <h2>BlendUSDC instance proven</h2>
        <span className="data-chip recorded">RECORDED · TESTNET</span>
        <p className="small">Same vault code, second testnet instance in BlendUSDC, Blend's test token.</p>
        <ol className="timeline small">
          <li><strong>Deposits</strong> 120 + 80 BlendUSDC to customer W addresses</li>
          <li><strong>Payout</strong> 10 BlendUSDC under policy</li>
          <li><strong>Policy</strong> three rejections: max transaction, unlisted recipient, reserve floor</li>
          <li><strong>Blend</strong> sweep 50, recall 20, accrued 187 stroops measured</li>
          <li><strong>Guardian</strong> freeze proof, frozen payout rejected, then unfrozen</li>
          <li><strong>Reconciliation</strong> delta 0 stroops</li>
        </ol>
        <p className="small">Vault <a href={explorer("CBC34A4XVNLKG3WR4VY7CCT4L7T5ABDU4OXDGDAIC7ZAWMPPSN32GWQZ")} target="_blank" rel="noreferrer" className="mono" title="CBC34A4XVNLKG3WR4VY7CCT4L7T5ABDU4OXDGDAIC7ZAWMPPSN32GWQZ">CBC34A4X…2GWQZ</a>. BlendUSDC is never plain USDC. Circle mainnet USDC remains the production configuration path, not yet proven.</p>
      </section>

    </>
  );
}


export function BuyerDistribution() {
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const snippet = snippetFor("42", deriveCustomerAddress(SANDBOX_VAULT, 42n));
  return (
    <>
      <section className="panel" id="market">
        <h2>The problem</h2>
        <p className="small">
          Customer sends money to a pooled account but forgets the memo. The fintech receives
          funds, cannot tell whose money arrived, support searches manually, customer waits,
          and funds can be stuck or lost. Separate account per customer avoids the memo, but
          locks 1.5 XLM each: 15,000 XLM at 10,000 customers. MuxVault gives each customer
          their own W address, customer id inside the address, 0 XLM locked. SEP-29 exists because this memo failure is known on Stellar.
        </p>
        <div className="compare-cards" aria-label="Locked reserve comparison">
          <div className="compare-card"><div className="stat-num">1.5 XLM</div><div className="stat-label">locked per classic customer account</div><p className="small">Account plus one USDC trustline. 15,000 XLM locked at 10,000 customers.</p></div>
          <div className="compare-card accent"><div className="stat-num">0 XLM</div><div className="stat-label">locked per MuxVault W address</div><p className="small">Derived locally from vault plus customer id. No ledger entry per customer.</p></div>
        </div>
      </section>

      <section className="panel" id="pricing">
        <h2>Proposed pricing</h2>
        <p className="small">
          Proposed pricing, not claimed revenue: self-host free under MIT; hosted operator
          service $49/month up to 10,000 active customer addresses, $0.001 per proof or
          reconciliation API call over x402, optional 10% share of measured yield only.
          No customers or revenue claimed today.
        </p>
      </section>

      <section className="panel" id="proof">
        <h2>Proof, not promises</h2>
        <span className="data-chip recorded">RECORDED · 2026-12-16</span>
        <p className="small">
          Two customers deposited 120 + 80 XLM to their own W addresses into one vault; 10 paid out
          under policy, 50 swept to real Blend, 20 recalled, ML-DSA-65 guardian froze the vault,
          a frozen payout was rejected, then unfrozen. Cashflow delta 0 at seed, 2026-12-16, surplus yield accrued on top.
          Design capacity is a million-plus u64 ids derived locally; that is capacity, not claimed users.
        </p>
        <div className="small">
          Verified Proof Vault (immutable seed, do not deposit):{" "}
          <a href={explorer(PROOF_VAULT)} target="_blank" rel="noreferrer" className="mono" title={PROOF_VAULT}>{truncateAddress(PROOF_VAULT, 10, 8)}</a><br />
          Judge Sandbox Vault (identical WASM, deposits land here):{" "}
          <a href={explorer(SANDBOX_VAULT)} target="_blank" rel="noreferrer" className="mono" title={SANDBOX_VAULT}>{truncateAddress(SANDBOX_VAULT, 10, 8)}</a>
        </div>
        <div className="small row wrap" aria-label="Proof transaction explorer links">
          {([["deposit 120","815257efa0193c88887d2a154ddbb61e133014ded607cab2f48c4a17f6a2c543"],["deposit 80","362ad9eb82442c17679c890a10eca1f78d7c9980fb874ad9af90ef7c8decf62c"],["payout 10","eeb69afe3aaad88fbcb0bf4f58e865a9995dd77c1c9f7bc223a5bd7ad40a9210"],["Blend sweep 50","0d7f4978a9c913bf4e305fbbb102c32f0904ff09fc80f8d4a37386c6e085ab1a"],["recall 20","e2d8cbf63b14569963c19dca0b2ed74a11fcfb3b87cc2ded2222be0d264d3012"],["ML-DSA freeze","11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b"],["unfreeze","146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41"]] as const).map(([label,hash]) => (
            <a key={hash} href={explorerTxUrl(hash) ?? "#"} target="_blank" rel="noreferrer">{label} ↗</a>
          ))}
        </div>
      </section>

      <div className="cols">
        <section className="panel">
          <h2>For the operator</h2>
          <p className="small">
            One pool, hard on-chain limits: per-transaction cap, recipient allowlist, daily limit,
            reserve floor. A post-quantum ML-DSA-65 guardian can freeze, never move funds or unfreeze.
            Idle funds sweep to Blend and recall even while frozen.
          </p>
        </section>
        <section className="panel">
          <h2>For your customer</h2>
          <p className="small">
            Their own address, nothing to remember: no memo, no reference code. A Merkle inclusion
            proof lets them verify their balance sits inside the reconciled total, without trusting
            your database.
          </p>
        </section>
      </div>

      <section className="panel" id="economics">
        <h2>Unit economics</h2>
        <table>
          <thead><tr><th>Cost</th><th>MuxVault</th><th>Why</th></tr></thead>
          <tbody>
            <tr><td>New customer deposit address</td><td className="mono"><strong>0 rent, 0 reserve</strong></td><td>Derived locally (vault + u64 id); no ledger entry created.</td></tr>
            <tr><td>On-chain footprint</td><td className="mono">1 vault + 1 adapter + 1 verifier</td><td>TTL rent paid once, however many customers.</td></tr>
            <tr><td>Deposit</td><td className="mono">1 SAC transfer fee</td><td>Sender-paid (measured 6,497 stroops); attribution in the event.</td></tr>
            <tr><td>Idle pool</td><td className="mono">+1,810 stroops accrued total at seed · +1,380 stroops / 35s measured</td><td>Real Blend TestnetV2 accrual. Testnet measurement, not a rate promise.</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel" id="compare">
        <h2>Against the alternatives</h2>
        <table className="compare-table">
          <thead><tr><th></th><th>Per-customer contracts</th><th>One classic account (memos / M...)</th><th>MuxVault</th></tr></thead>
          <tbody>
            <tr><td>Address per customer</td><td>Yes, reserve + rent each</td><td>No, shared + memo</td><td>Yes, 0 rent</td></tr>
            <tr><td>Attribution failure</td><td>Funds fragment</td><td>Wrong memo = unattributed</td><td>Id inside the address</td></tr>
            <tr><td>Liquidity</td><td>Fragmented, N sweeps</td><td>Pooled</td><td>Pooled, one Blend sweep</td></tr>
            <tr><td>Payout policy</td><td>Per contract</td><td>Off-chain only</td><td>On-chain + PQ freeze</td></tr>
            <tr><td>Verifiable balance</td><td>Read their contract</td><td>Trust the database</td><td>Merkle proof</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel" id="integrate">
        <h2>Integrate: derive and deposit</h2>
        <pre className="proof-json mono small">{snippet}</pre><button onClick={() => void copyText(snippet).then(setCopiedSnippet)}>{copiedSnippet ? "Copied! \u2713" : "Copy snippet"}</button>
        <div className="dim small">
          Agent platforms: the x402 gateway turns the same W address into a metered pay-per-call
          unlock (402, deposit, unlock), live-run against the sandbox; mocked demo stays labelled mocked.
          Testnet only, no mainnet, no APY claimed.
        </div>
      </section>

      <section className="panel" id="buyer-uses">
        <h2>One buyer. Six jobs.</h2>
        <p className="small">Built for one buyer: a fintech or anchor receiving deposits from many customers.</p>
        <ol className="timeline small">
          <li><strong>Deposits</strong> each customer pays their own W address, no memo to forget</li>
          <li><strong>Payouts</strong> only inside on-chain policy limits</li>
          <li><strong>Yield</strong> idle funds supplied to Blend, accrual measured, no APY claimed</li>
          <li><strong>Freeze</strong> post-quantum guardian can freeze, never move funds</li>
          <li><strong>Private proof</strong> customer proves a balance threshold without revealing it</li>
          <li><strong>Reconciliation</strong> books match the vault to delta 0</li>
        </ol>
      </section>

      <section className="panel" id="distribution">
        <h2>Distribution: anchor example, MCP, npm package</h2>
        <p className="small">Anchor integration example derives W addresses, attributes deposits, checks payout policy and verifies delta-0 reconciliation. Read-only MCP server exposes derive, live snapshot, recorded balance, reconciliation and proof links with no signing and no operator keys. npm package: cap84-kit 0.1.0, published on npm. Install: <code>npm install cap84-kit</code> · https://www.npmjs.com/package/cap84-kit. Testnet only, unaudited.</p>
      </section>

    </>
  );
}
