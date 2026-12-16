/**
 * Judge-first landing. Story first, proof second, list last.
 * Numbers come from App snapshot (recorded testnet seed in
 * browser-direct mode, labelled as such); capacity is design
 * capacity, not traction. No users, revenue, or APY claimed.
 */
import { useMemo, useState } from "react";
import { deriveCustomerAddress } from "@muxvault/cap84-kit/dist/address.js";
import { formatStroops, stroopsToXlm, truncateAddress } from "./format.js";

const PROOF_VAULT = "CDYNEVVVJ3C6FNWEIXBGKCYWETWTVW6PJX553XVDUQHJ73DUFOLZ7VVD";
const SANDBOX_VAULT = "CCGSSFLQ4BXASADXDZVIP6FXSBMTZFHILL4AKAM3SFDRAMJ2FQ2BA27Q";
const explorer = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;

const SNIPPET = `import { deriveCustomerAddress, buildSacDepositTx } from "@muxvault/cap84-kit";
const VAULT = "${SANDBOX_VAULT}"; // Judge Sandbox (testnet)
const w = deriveCustomerAddress(VAULT, 42n); // customer 42's own W... address, 0 rent
// show w at checkout; the customer pays it like any Stellar address
const tx = buildSacDepositTx({ sourceAccountId, sourceSequence, destination: w, amountStroops: 5_000_000n });
// simulate, sign, submit with @stellar/stellar-sdk on testnet
// your indexer credits customer 42 from the SAC event's to_muxed_id field
// operator payouts stay policy-gated on-chain: cap, allowlist, daily limit, reserve floor
// idle pool sweeps to Blend; the ML-DSA-65 guardian can freeze, never move funds
// reconcile any time: Proof A delta 0 stroops, Proof B SOLVENT_WITH_YIELD`;

function FlowDiagram() {
  return (
    <svg className="flow" viewBox="0 0 520 360" role="img"
      aria-label="Customers pay their own W addresses, funds pool in one vault, idle pool sweeps to Blend yield">
      <defs>
        <linearGradient id="flowGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7ee2a0" /><stop offset="1" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      {["Customer 1", "Customer 2", "Customer 1,000,000"].map((label, i) => (
        <g key={label}>
          <rect x="8" y={28 + i * 108} width="128" height="56" rx="10" className="flow-box" />
          <text x="72" y={52 + i * 108} textAnchor="middle" className="flow-text">{label}</text>
          <text x="72" y={72 + i * 108} textAnchor="middle" className="flow-dim">W... address · 0 rent</text>
          <path d={`M136 ${56 + i * 108} C 200 ${56 + i * 108}, 210 180, 268 180`} className="flow-line" />
          <circle r="4" className="flow-dot" style={{ offsetPath: `path("M136 ${56 + i * 108} C 200 ${56 + i * 108}, 210 180, 268 180")`, animationDelay: `${i * 0.7}s` }} />
        </g>
      ))}
      <rect x="268" y="128" width="132" height="104" rx="14" className="flow-vault" />
      <text x="334" y="168" textAnchor="middle" className="flow-title">1 VAULT</text>
      <text x="334" y="192" textAnchor="middle" className="flow-dim">pooled · policy-gated</text>
      <text x="334" y="212" textAnchor="middle" className="flow-dim">delta 0 stroops</text>
      <path d="M400 180 L452 180" className="flow-line" />
      <circle r="4" className="flow-dot" style={{ offsetPath: 'path("M400 180 L452 180")', animationDelay: "0.4s" }} />
      <rect x="452" y="140" width="62" height="80" rx="12" className="flow-box" />
      <text x="483" y="176" textAnchor="middle" className="flow-text">Blend</text>
      <text x="483" y="196" textAnchor="middle" className="flow-dim">yield</text>
    </svg>
  );
}

function WGenerator() {
  const [id, setId] = useState("42");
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
          onClick={() => { if (result.address) void navigator.clipboard?.writeText(result.address).then(() => setCopied(true)); }}>
          {copied ? "copied ✓" : "copy W address"}
        </button>
      </div>
      <div className="mono small gen-out" aria-live="polite">
        {result.address ? truncateAddress(result.address, 18, 12) : <span className="gen-err">{result.error}</span>}
      </div>
      <div className="dim small">Derived locally in your browser against the Judge Sandbox vault. No account, no rent, no transaction.</div>
    </div>
  );
}

export interface LandingProps { total: string; yieldBalance: string; source: string; delta: string | null; }

export default function Landing({ total, yieldBalance, source, delta }: LandingProps) {
  const sourceNote = source === "recorded-manifest" ? "recorded testnet seed, 2026-12-16" : source === "live" ? "live testnet snapshot" : "demo fixture, not live";
  return (
    <>
      <section className="hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow">STELLAR TESTNET · CAP-84 · PROTOCOL 30</div>
          <h2 className="hero-title">1,000,000 customers.<br />1 contract.<br /><span className="grad">0 rent</span> per deposit address.</h2>
          <p className="hero-lede">
            Every customer gets their own <span className="mono">W...</span> deposit address.
            Funds pool in one vault, attribution travels inside the address, and the ledger
            reconciles to the stroop. No memos, no million reserves.
          </p>
          <div className="row wrap hero-ctas">
            <a className="cta primary" href="#sandbox">Try the Judge Sandbox →</a>
            <a className="cta ghost" href="#proof">See the proof</a>
          </div>
          <WGenerator />
        </div>
        <div className="hero-visual"><FlowDiagram /></div>
      </section>

      <section className="stat-grid" aria-label="Proof numbers">
        <div className="stat-card"><div className="stat-num">{stroopsToXlm(BigInt(total))} XLM</div><div className="stat-label">vault total</div><div className="dim small">{sourceNote}</div></div>
        <div className="stat-card"><div className="stat-num">{stroopsToXlm(BigInt(yieldBalance))} XLM</div><div className="stat-label">in Blend yield</div><div className="dim small">+1,380 stroops measured in 35s, no APY claimed</div></div>
        <div className="stat-card accent"><div className="stat-num">delta {delta === null ? "—" : formatStroops(delta)}</div><div className="stat-label">stroops, reconciled</div><div className="dim small">SOLVENT_WITH_YIELD, Merkle-verifiable</div></div>
        <div className="stat-card"><div className="stat-num">164</div><div className="stat-label">tests passing</div><div className="dim small">contracts 56 · kit 42 · api 33 · web 18 · x402 11 · scripts 4</div></div>
      </section>

      <section className="panel" id="proof">
        <h2>Proof, not promises</h2>
        <p className="small">
          Two customers deposited 120 + 80 XLM to their own W addresses into one vault; 10 paid out
          under policy, 50 swept to real Blend, 20 recalled, ML-DSA-65 guardian froze the vault,
          a frozen payout was rejected, then unfrozen. Cashflow delta 0, surplus yield accrued on top.
          Design capacity is a million-plus u64 ids derived locally; that is capacity, not claimed users.
        </p>
        <div className="small">
          Verified Proof Vault (immutable seed, do not deposit):{" "}
          <a href={explorer(PROOF_VAULT)} target="_blank" rel="noreferrer" className="mono">{PROOF_VAULT}</a><br />
          Judge Sandbox Vault (identical WASM, deposits land here):{" "}
          <a href={explorer(SANDBOX_VAULT)} target="_blank" rel="noreferrer" className="mono">{SANDBOX_VAULT}</a>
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
            <tr><td>Idle pool</td><td className="mono">+1,380 stroops / 35s measured</td><td>Real Blend TestnetV2 accrual. Testnet measurement, not a rate promise.</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel" id="compare">
        <h2>Against the alternatives</h2>
        <table>
          <thead><tr><th></th><th>Per-customer contracts</th><th>One account + memos</th><th>MuxVault</th></tr></thead>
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
        <h2>Integrate in 10 lines</h2>
        <pre className="proof-json mono small">{SNIPPET}</pre>
        <div className="dim small">
          Agent platforms: the x402 gateway turns the same W address into a metered pay-per-call
          unlock (402, deposit, unlock), live-run against the sandbox; mocked demo stays labelled mocked.
          Testnet only, no mainnet, no APY claimed.
        </div>
      </section>
    </>
  );
}
