/**
 * Hosted-first landing / market-fit layer. Story first, proof second,
 * list last. Every number here is from the recorded testnet seed
 * (deployments/testnet-v2.json, 2026-12-16); capacity claims are design
 * capacity (u64 customer ids, local address derivation), not traction:
 * no users, revenue, or APY is claimed anywhere on this page.
 */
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

export default function Landing() {
  return (
    <>
      <section className="hero" id="top">
        <div className="dim small">STELLAR TESTNET · CAP-84 · PROTOCOL 30 · NO MAINNET, NO APY CLAIMED</div>
        <h2 className="hero-title">1,000,000 customers. 1 contract. 0 rent per deposit address.</h2>
        <p className="hero-lede">
          You run an exchange, a payments app, or an agent platform. Every customer needs a
          deposit address, but a Stellar account or contract per customer means a million
          reserves, a million TTL rents, and a million keys to guard. Pooling into one account
          with memos means one forgotten memo and the money is unattributed.
        </p>
        <p className="hero-lede">
          MuxVault is the third path Protocol 30 opened: one omnibus vault contract, and each
          customer gets their own CAP-84 <span className="mono">W...</span> address, derived
          locally from the vault plus a customer id. The customer pays their own address, the
          funds pool in one contract, and the SAC event carries the customer id, so the ledger
          always knows whose money is whose, reconciled to the stroop.
        </p>
        <div className="row wrap">
          <a className="cta" href="#sandbox">Try the Judge Sandbox (testnet, Friendbot)</a>
          <a className="cta ghost" href="#proof">See the proof</a>
          <a className="cta ghost" href="#integrate">Integrate in 10 lines</a>
        </div>
        <div className="dim small">
          Capacity note: customer ids are u64 and address derivation is local math, so a million
          addresses cost no on-chain entries. That is design capacity, not claimed users: the
          testnet proof below seeds 2 customers, plus a sandbox anyone can deposit into.
        </div>
      </section>

      <section className="panel" id="proof">
        <h2>Proof, not promises (recorded testnet seed, 2026-12-16)</h2>
        <div className="grid3 mono">
          <div>Blend interest, measured<br /><strong>+1,380 stroops / 35s</strong><br /><span className="dim">50 XLM swept to Blend TestnetV2; yield_balance 499,999,999 to 500,001,379. Measured stroops only, no APY.</span></div>
          <div>Reconciliation<br /><strong>delta 0 · SOLVENT_WITH_YIELD</strong><br /><span className="dim">Proof A cashflow delta 0 stroops; Proof B surplus 1,810 stroops accrued at seed record.</span></div>
          <div>Tests<br /><strong>164 passing</strong><br /><span className="dim">Contracts 56, cap84-kit 42, ledger-api 33, web 18, x402 gateway 11, scripts 4.</span></div>
        </div>
        <div className="small">
          Verified Proof Vault (immutable seed, do not deposit):{" "}
          <a href={explorer(PROOF_VAULT)} target="_blank" rel="noreferrer" className="mono">{PROOF_VAULT}</a>
          <br />
          Judge Sandbox Vault (identical WASM, deposits land here):{" "}
          <a href={explorer(SANDBOX_VAULT)} target="_blank" rel="noreferrer" className="mono">{SANDBOX_VAULT}</a>
        </div>
      </section>

      <div className="cols">
        <section className="panel">
          <h2>For the operator</h2>
          <p className="small">
            One pool to manage, hard limits on who can move it. The vault is its own custom
            account with three roles: Admin governs policy, Operator pays out only inside
            on-chain limits (per-transaction cap, recipient allowlist, rolling daily limit,
            reserve floor), and a Guardian with an ML-DSA-65 post-quantum key can do exactly
            one thing: freeze. It cannot unfreeze, move funds, or rotate keys. Idle funds sweep
            to Blend and recall even while frozen, so de-risking never waits on an unfreeze.
          </p>
        </section>
        <section className="panel">
          <h2>For your customer</h2>
          <p className="small">
            A deposit address that is theirs alone, with nothing to remember: no memo to copy,
            no reference code to mistype. They pay their <span className="mono">W...</span>{" "}
            address from any wallet, the attribution travels inside the address itself, and a
            Merkle inclusion proof lets them verify their balance is inside the reconciled
            total without trusting your database.
          </p>
        </section>
      </div>

      <section className="panel" id="economics">
        <h2>Unit economics</h2>
        <table>
          <thead><tr><th>Cost</th><th>MuxVault</th><th>Why</th></tr></thead>
          <tbody>
            <tr><td>New customer deposit address</td><td className="mono"><strong>0 rent, 0 reserve</strong></td><td>Derived locally (vault + u64 id); no account, contract, or ledger entry is created.</td></tr>
            <tr><td>On-chain footprint</td><td className="mono">1 vault + 1 adapter + 1 verifier</td><td>TTL rent is paid for those entries once, however many customers you add.</td></tr>
            <tr><td>Deposit</td><td className="mono">1 SAC transfer fee</td><td>Paid by the sender (measured 6,497 stroops on the live x402 deposit); attribution is in the event.</td></tr>
            <tr><td>Payout / sweep / recall</td><td className="mono">1 contract-call fee each</td><td>Policy checks run inside the same call; no per-customer contract to invoke.</td></tr>
            <tr><td>Idle pool</td><td className="mono">+1,380 stroops measured / 35s</td><td>Real Blend TestnetV2 b_rate accrual on the 50 XLM seed sweep. Testnet measurement, not a rate promise.</td></tr>
            <tr><td>What you still run</td><td className="mono">indexer + operator key</td><td>ledger-api attributes events off-chain; reconciliation proves it against the chain.</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel" id="compare">
        <h2>Against the alternatives</h2>
        <table>
          <thead><tr><th></th><th>Per-customer contracts/accounts</th><th>One account + memos</th><th>MuxVault (CAP-84)</th></tr></thead>
          <tbody>
            <tr><td>Address per customer</td><td>Yes, each with reserve + TTL rent</td><td>No, shared address + memo</td><td>Yes, 0 rent, derived locally</td></tr>
            <tr><td>Attribution failure mode</td><td>Low, but funds fragment across contracts</td><td>Missing/wrong memo = unattributed funds, manual repair</td><td>Id is inside the address; event carries to_muxed_id</td></tr>
            <tr><td>Liquidity</td><td>Fragmented; sweeping yield means N calls</td><td>Pooled</td><td>Pooled; one sweep to Blend for the whole pool</td></tr>
            <tr><td>Payout policy</td><td>Re-implemented or configured per contract</td><td>Off-chain only, key holder can drain</td><td>On-chain cap, allowlist, daily limit, reserve floor, PQ guardian freeze</td></tr>
            <tr><td>Customer-verifiable balance</td><td>Read their contract</td><td>Trust the operator's database</td><td>Merkle inclusion proof against the reconciled root</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel" id="integrate">
        <h2>Integrate in 10 lines</h2>
        <pre className="proof-json mono small">{SNIPPET}</pre>
        <div className="dim small">
          Agent platforms: the x402 gateway turns the same W... address into a metered
          pay-per-call unlock (HTTP 402, deposit, unlock). A live testnet run against the
          sandbox vault is recorded in deployments/x402-live-demo.json; the mocked-indexer
          demo stays labelled mocked.
        </div>
      </section>
    </>
  );
}
