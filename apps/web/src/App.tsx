import { Suspense, lazy, useEffect, useState } from "react";
import { parseCustomerAddress, deriveCustomerAddress } from "@muxvault/cap84-kit/dist/address.js";
import { buildReconciliationReceipt } from "@muxvault/cap84-kit/dist/reconcile.js";
import { api } from "./api.js";
import { FIXTURE_VAULT_ID, fixtureCustomers, fixtureEntries, fixtureReconcile, fixtureSnapshot } from "./fixture.js";
import { MANIFEST_VAULT_ID, manifestCustomers, manifestEntries, manifestReconcile, manifestSnapshot } from "./manifest.js";
import { copyText, explorerContractUrl, explorerTxUrl, formatStroops, stroopsToXlm, truncateAddress, xlmToStroops } from "./format.js";
import { PROOF_ADAPTER_CONTRACT_ID, PROOF_VAULT_CONTRACT_ID, sandboxConfig } from "./sandbox/config.js";
import { resolveDataMode, resolveMode, snapshotSourceLabel, type ModeDecision } from "./mode.js";
import type { Customer, LedgerEntry, Mode, Reconcile, Snapshot } from "./types.js";
import Landing from "./Landing.js";
// Lazy: keeps the Stellar SDK chunk out of the initial control-room bundle.
const JudgeSandbox = lazy(() => import("./sandbox/JudgeSandbox.js"));

const DEMO_FLAG = import.meta.env.VITE_DEMO === "1";
const DATA_MODE = resolveDataMode(import.meta.env.VITE_DATA_MODE as string | undefined, import.meta.env.PROD);
const CONFIG_VAULT = (import.meta.env.VITE_VAULT_CONTRACT_ID as string | undefined) || null;

interface ViewState {
  decision: ModeDecision;
  vaultId: string | null;
  snapshot: Snapshot;
  customers: Customer[];
  entries: LedgerEntry[];
  reconcile: Reconcile | null;
  reconcileError: string | null;
}

function demoState(reason: string): ViewState {
  return {
    decision: { mode: "demo", badge: "DEMO FIXTURE", reason },
    vaultId: FIXTURE_VAULT_ID,
    snapshot: fixtureSnapshot,
    customers: fixtureCustomers(),
    entries: fixtureEntries,
    reconcile: fixtureReconcile,
    reconcileError: null,
  };
}

export default function App() {
  const [view, setView] = useState<ViewState | null>(null);
  const [label, setLabel] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [checkoutW, setCheckoutW] = useState("");
  const [checkoutAmt, setCheckoutAmt] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [liveMsg, setLiveMsg] = useState<string | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (DATA_MODE === "browser-direct") {
        setView({
          decision: resolveMode({ demoFlag: false, apiReachable: false, dataMode: DATA_MODE }),
          vaultId: MANIFEST_VAULT_ID, snapshot: manifestSnapshot,
          customers: manifestCustomers(), entries: manifestEntries,
          reconcile: manifestReconcile, reconcileError: null,
        });
        return;
      }
      if (DEMO_FLAG) {
        setView(demoState(resolveMode({ demoFlag: true, apiReachable: false }).reason));
        return;
      }
      try {
        const health = await api.health();
        const [customers, entries, snapshot] = await Promise.all([
          api.customers(),
          api.entries(),
          api.snapshot(),
        ]);
        let reconcile: Reconcile | null = null;
        let reconcileError: string | null = null;
        try {
          reconcile = await api.reconcile();
        } catch (err) {
          reconcileError = err instanceof Error ? err.message : String(err);
        }
        if (cancelled) return;
        setView({
          decision: resolveMode({ demoFlag: false, apiReachable: true }),
          vaultId: health.vaultContractId ?? CONFIG_VAULT,
          snapshot,
          customers,
          entries,
          reconcile,
          reconcileError,
        });
      } catch {
        if (!cancelled) {
          setView(demoState(resolveMode({ demoFlag: false, apiReachable: false }).reason));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const mode: Mode = view?.decision.mode ?? "demo";

  useEffect(() => {
    if (mode !== "api") return;
    return api.subscribeEntries((entry) =>
      setView((v) => (v ? { ...v, entries: [entry, ...v.entries] } : v)),
    );
  }, [mode]);

  useEffect(() => {
    if (!view) return;
    const scrollToHash = () => {
      const id = window.location.hash.replace("#", "");
      if (id) document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const t1 = setTimeout(scrollToHash, 50);
    const t2 = setTimeout(scrollToHash, 600);
    window.addEventListener("hashchange", scrollToHash);
    return () => { clearTimeout(t1); clearTimeout(t2); window.removeEventListener("hashchange", scrollToHash); };
  }, [view]);

  async function reverifyLive() {
    setLiveBusy(true); setLiveMsg("checking live Testnet RPC…");
    try {
      const { readLiveVaultSnapshot } = await import("./sandbox/redteam.js");
      const cfg = { ...sandboxConfig(), vaultContractId: PROOF_VAULT_CONTRACT_ID, adapterContractId: PROOF_ADAPTER_CONTRACT_ID };
      const live = await readLiveVaultSnapshot(cfg);
      setView((v) => v ? { ...v, snapshot: { ...v.snapshot, liquid: live.liquid.toString(), yieldBalance: live.yieldBalance.toString(), total: live.total.toString(), frozen: live.frozen, source: "live" } } : v);
      setLiveMsg(`live RPC · ledger #${live.latestLedger} · Proof Vault total ${formatStroops(live.total.toString())} stroops (reconcile/customers below remain recorded seed)`);
    } catch (err) {
      setLiveMsg(`live RPC unavailable (${err instanceof Error ? err.message : String(err)}); showing recorded-manifest fallback, labelled recorded`);
    } finally { setLiveBusy(false); }
  }
  useEffect(() => { if (view && DATA_MODE === "browser-direct" && !liveMsg) void reverifyLive(); }, [view]);

  if (!view) return <div className="room" aria-busy="true"><div className="boot">$ muxvault --connecting…</div><div className="skeleton hero-skel" /><div className="stat-grid">{[1,2,3,4].map(i=><div key={i} className="skeleton stat-skel" />)}</div></div>;

  const { snapshot, customers, entries, reconcile } = view;
  const viewVaultId = view.vaultId;
  const total = BigInt(snapshot.total);
  const liquid = BigInt(snapshot.liquid);
  const yieldBal = BigInt(snapshot.yieldBalance);
  const liquidPct = total > 0n ? Number((liquid * 10000n) / total) / 100 : 0;
  const reservePct = snapshot.policy.reserveFloorBps / 100;

  async function provision() {
    const name = label.trim() || "customer";
    setNotice(null);
    if (mode === "api") {
      try {
        const c = await api.provision(name);
        setView((v) => (v ? { ...v, customers: [...v.customers, c] } : v));
        setLabel("");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      }
    } else if (mode === "browser") {
      const nextId = BigInt(Math.max(0, ...customers.map((c) => Number(c.id))) + 1);
      setNotice(`preview only: customer ${nextId} (${name}) would derive ${deriveCustomerAddress(MANIFEST_VAULT_ID, nextId)} locally — nothing written to the immutable Proof Vault, not persisted, no transaction`);
    } else {
      const nextId = BigInt(Math.max(0, ...customers.map((c) => Number(c.id))) + 1);
      const c: Customer = {
        id: nextId.toString(),
        label: name,
        address: deriveCustomerAddress(FIXTURE_VAULT_ID, nextId),
        createdAt: "fixture",
        balanceStroops: "0",
      };
      setView((v) => (v ? { ...v, customers: [...v.customers, c] } : v));
      setLabel("");
      setNotice("fixture customer added locally (DEMO FIXTURE mode, not persisted, not on-chain)");
    }
  }

  function verifyReconcile() {
    if (!reconcile || !viewVaultId) return;
    try {
      // cap84-kit is browser-isomorphic (@noble/hashes SHA-256), so the
      // receipt is rebuilt here from the displayed customers and split
      // lines and compared field by field; nothing reported is trusted.
      const rebuilt = buildReconciliationReceipt({
        vaultContractId: viewVaultId,
        customers: customers.map((c) => ({
          customerId: BigInt(c.id),
          balance: BigInt(c.balanceStroops),
        })),
        undistributedYield: BigInt(reconcile.undistributedYield ?? "0"),
        unattributed: BigInt(reconcile.unattributed ?? reconcile.undistributed),
        onChainTotal: BigInt(reconcile.onChainTotal),
        ledger: reconcile.ledger ?? undefined,
      });
      const mismatches: string[] = [];
      if (rebuilt.customersTotal !== reconcile.customersTotal) mismatches.push("customersTotal");
      if (rebuilt.delta !== reconcile.delta) mismatches.push("delta");
      if (reconcile.merkleRoot && rebuilt.merkleRoot !== reconcile.merkleRoot) {
        mismatches.push("merkleRoot");
      }
      if (reconcile.receiptHash && rebuilt.receiptHash !== reconcile.receiptHash) {
        mismatches.push("receiptHash");
      }
      setVerifyMsg(
        mismatches.length === 0
          ? `cap84-kit receipt rebuilt in browser: delta ${rebuilt.delta} stroops, ` +
              `merkle root ${truncateAddress(rebuilt.merkleRoot, 16, 8)}, ` +
              `receipt hash ${truncateAddress(rebuilt.receiptHash, 16, 8)}` +
              (reconcile.receiptHash
                ? " — matches ledger-api report"
                : " (fixture report carries no hash/root to compare)")
          : `MISMATCH vs reported receipt: ${mismatches.join(", ")} ` +
              `(rebuilt delta ${rebuilt.delta}, customersTotal ${rebuilt.customersTotal})`,
      );
    } catch (err) {
      setVerifyMsg(`receipt rebuild failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let checkoutInfo: string | null = null;
  if (checkoutW.trim()) {
    try {
      const parsed = parseCustomerAddress(checkoutW.trim());
      const stroops = xlmToStroops(checkoutAmt);
      checkoutInfo =
        `customer id ${parsed.customerId} · base vault ${truncateAddress(parsed.baseContractId)}` +
        (stroops !== null
          ? ` · deposit ${formatStroops(stroops.toString())} stroops (${stroopsToXlm(stroops)} XLM) via SAC transfer to this W... address; attribution arrives via to_muxed_id=${parsed.customerId}`
          : " · enter a valid XLM amount (max 7 decimals)");
    } catch {
      checkoutInfo = "not a valid W... muxed contract address";
    }
  }

  return (
    <div className="room">
      <header>
        <div>
          <h1>MuxVault <span className="dim">one vault, a deposit address per customer</span></h1>
          <div className="mono dim small">Stellar testnet · {snapshot.source === "live" ? "live RPC snapshot" : snapshotSourceLabel(snapshot.source) + " (fallback, recorded seed)"}</div>
          {DATA_MODE === "browser-direct" && <div className="row"><button disabled={liveBusy} onClick={() => void reverifyLive()}>{liveBusy ? "Verifying live…" : "Re-verify live from Testnet RPC"}</button>{liveMsg && <span className="dim small" aria-live="polite">{liveMsg}</span>}</div>}
        </div>
        <nav className="row wrap small" aria-label="Repository links">
          <a href="https://github.com/alexowoade/muxvault" target="_blank" rel="noreferrer">GitHub ↗</a>
          <a href="https://github.com/alexowoade/muxvault/blob/main/PROOF.md" target="_blank" rel="noreferrer">PROOF.md ↗</a>
          <a href="https://github.com/alexowoade/muxvault/blob/main/AGENTS.md" target="_blank" rel="noreferrer">AGENTS.md ↗</a>
        </nav>
        <div className="badges">
          <span className={`badge ${mode}`}>{view.decision.badge}</span>
          <span className={`badge ${snapshot.frozen ? "frozen" : "open"}`}>
            {`${mode === "browser" ? "PROOF VAULT" : "VAULT"}: ${snapshot.frozen ? "FROZEN" : "NOT FROZEN"} · ML-DSA-65 GUARDIAN`}
          </span>
          
        </div>
      </header>

      {viewVaultId && <div className="dim small">Vault: <a href={explorerContractUrl(viewVaultId)} target="_blank" rel="noreferrer" className="mono">{viewVaultId}</a></div>}
      <Landing total={snapshot.total} yieldBalance={snapshot.yieldBalance} source={snapshot.source} delta={reconcile?.delta ?? null} />

      <div className="notice" role="note">
        {mode === "browser"
          ? <>VIEWING: VERIFIED PROOF VAULT · <span className="mono">{PROOF_VAULT_CONTRACT_ID}</span> (immutable seed; judge deposits land in the separate Sandbox Vault below)</>
          : mode === "api"
            ? <>VIEWING: LEDGER-API VAULT{viewVaultId ? <> · <span className="mono">{viewVaultId}</span></> : null}</>
            : <>VIEWING: DEMO FIXTURE VAULT (not live, not testnet)</>}
      </div>

      <section className="panel" id="operator">
        <h2>Operator control room: pooled liquidity</h2>
        <div className="bar" role="img" aria-label={`liquid ${liquidPct}%`}>
          <div className="bar-liquid" style={{ width: `${liquidPct}%` }} />
          <div className="bar-yield" style={{ width: `${100 - liquidPct}%` }} />
          <div className="bar-reserve" style={{ left: `${reservePct}%` }} title={`reserve floor ${reservePct}%`} />
        </div>
        <div className="grid3 mono">
          <div>liquid<br /><strong>{stroopsToXlm(liquid)} XLM</strong><br /><span className="dim">{formatStroops(snapshot.liquid)} stroops</span></div>
          <div>{snapshot.source === "fixture" ? "deployed (treasury-funded simulated yield, fixture only)" : snapshot.source === "live" ? "deployed in Blend TestnetV2 (live b_rate accrual)" : "deployed in Blend TestnetV2 (real b_rate accrual, recorded seed)"}<br /><strong>{stroopsToXlm(yieldBal)} XLM</strong><br /><span className="dim">{formatStroops(snapshot.yieldBalance)} stroops</span></div>
          <div>total · reserve floor {reservePct}%<br /><strong>{stroopsToXlm(total)} XLM</strong><br /><span className="dim">{formatStroops(snapshot.total)} stroops</span></div>
        </div>
        <div className="dim small">
          policy: maxTx {stroopsToXlm(BigInt(snapshot.policy.maxTxAmount))} XLM ({formatStroops(snapshot.policy.maxTxAmount)} stroops) ·
          dailyLimit {stroopsToXlm(BigInt(snapshot.policy.dailyLimit))} XLM ({formatStroops(snapshot.policy.dailyLimit)}) ·
          dailySpent {stroopsToXlm(BigInt(snapshot.dailySpent))} XLM ({formatStroops(snapshot.dailySpent)})
        </div>
      </section>

      <div className="cols">
        <section className="panel">
          <h2>Customers (CAP-84 W... deposit addresses)</h2>
          <table>
            <thead><tr><th>id</th><th>label</th><th>W... address</th><th>balance</th></tr></thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.id}</td>
                  <td>{c.label}</td>
                  <td className="mono">
                    {truncateAddress(c.address)}{" "}
                    <button onClick={() => void copyText(c.address).then((ok) => setCopiedId(ok ? c.id : null))}>{copiedId === c.id ? "Copied! ✓" : "copy"}</button>
                  </td>
                  <td className="mono">{stroopsToXlm(BigInt(c.balanceStroops))} XLM<br />
                    <span className="dim">{formatStroops(c.balanceStroops)} stroops</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="new customer label" />
            <button onClick={() => void provision()}>
              {mode === "api" ? "provision customer" : mode === "browser" ? "derive local W... (preview only)" : "provision customer (fixture)"}
            </button>
          </div>
          {notice && <div className="notice">{notice}</div>}
        </section>

        <section className="panel">
          <h2>Reconciliation</h2>
          {reconcile ? (
            <>
              <div className={`delta ${reconcile.delta === "0" ? "ok" : "bad"}`}>
                delta {formatStroops(reconcile.delta)} stroops {reconcile.delta === "0" ? "✓ reconciled" : "✗ MISMATCH"}
              </div>
              <dl className="mono small">
                <dt>customers total</dt><dd>{formatStroops(reconcile.customersTotal)}</dd>
                <dt>{snapshot.source === "fixture" ? "undistributed simulated yield (fixture only)" : snapshot.source === "live" ? "undistributed Blend TestnetV2 yield (accrued)" : "undistributed Blend yield (accrued, recorded)"}</dt><dd>{formatStroops(reconcile.undistributedYield ?? "0")}</dd>
                <dt>unattributed deposits</dt><dd>{formatStroops(reconcile.unattributed ?? reconcile.undistributed)}</dd>
                <dt>on-chain total ({reconcile.onChainTotalSource})</dt><dd>{formatStroops(reconcile.onChainTotal)}</dd>
                <dt>receipt hash</dt><dd>{reconcile.receiptHash ? truncateAddress(reconcile.receiptHash, 16, 8) : "none (fixture)"}</dd>
                <dt>merkle root</dt><dd>{reconcile.merkleRoot ? truncateAddress(reconcile.merkleRoot, 16, 8) : "none (fixture)"}</dd>
              </dl>
              <button onClick={verifyReconcile}>rebuild + verify receipt locally</button>
              {verifyMsg && <div className="notice">{verifyMsg}</div>}
            </>
          ) : (
            <div className="notice">reconcile unavailable: {view.reconcileError ?? "not configured"}</div>
          )}

          <h2>Policy red-team</h2>
          <div className="dim small">No local mock here: policy rejections run against the real Soroban host.</div>
          <div className="row wrap">
            <a className="cta primary" href="#sandbox">Run live Soroban simulateTransaction red-team ↓</a>
          </div>
        </section>
      </div>

      <div className="cols">
        <section className="panel">
          <h2>{mode === "browser" ? "Verified proof transactions (testnet)" : mode === "api" ? "Entries (SSE live from ledger-api)" : "Entries (fixture)"}</h2>
          <table>
            <thead><tr><th>kind</th><th>customer</th><th>amount</th><th>tx</th></tr></thead>
            <tbody>
              {entries.map((e) => {
                const url = explorerTxUrl(e.txHash);
                return (
                  <tr key={e.id}>
                    <td className="mono">{e.kind === "yield" ? "yield (simulated)" : e.kind}</td>
                    <td className="mono">{e.customerId ?? "—"}</td>
                    <td className="mono">{e.kind === "guardian_freeze" || e.kind === "admin_unfreeze" ? "—" : `${stroopsToXlm(BigInt(e.amountStroops))} XLM`}</td>
                    <td className="mono">
                      {url && e.txHash ? (
                        <a href={url} target="_blank" rel="noreferrer">{truncateAddress(e.txHash)}</a>
                      ) : (
                        <span className="dim">no tx hash</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {mode === "browser" && (
            <div className="dim small">
              Between guardian_freeze and admin_unfreeze, a payout simulation was rejected with
              Error(Contract, #7) VaultFrozen — host simulation only, not submitted, so it has no tx hash.
            </div>
          )}
        </section>

        <section className="panel">
          <h2>W... address decoder (dry run)</h2>
          <div className="dim small">Paste a customer W... address to see who a deposit would credit. No payment is made here.{" "}
            <a href="#sandbox">Send a real Testnet deposit in Sandbox Step 2 ↓</a></div>
          <input value={checkoutW} onChange={(e) => setCheckoutW(e.target.value)} placeholder="W... muxed contract address" className="wide mono" />
          <input value={checkoutAmt} onChange={(e) => setCheckoutAmt(e.target.value)} placeholder="amount in XLM, e.g. 0.5" className="wide mono" />
          {checkoutInfo && <div className="notice mono small">{checkoutInfo}</div>}
        </section>
      </div>

      <div id="sandbox" />
      <Suspense fallback={<section className="panel dim">loading Judge Sandbox…</section>}>
        <JudgeSandbox
          viewVaultId={view.vaultId}
          customers={customers}
          reconcileMerkleRoot={reconcile?.merkleRoot ?? null}
          dataBadge={view.decision.badge}
        />
      </Suspense>

      <footer className="dim small">
        Yield proof uses real Blend TestnetV2 b_rate accrual (+1,810 stroops accrued total at seed, no APY claimed).
        The optional simulated adapter is local-test only (DEMO-FIXTURE) and never mixed with live Testnet data.
        Judge Sandbox is testnet-only; its burner secret exists only in browser memory during a deposit and is
        never displayed or stored.{" "}
        <a href="https://github.com/alexowoade/muxvault" target="_blank" rel="noreferrer">GitHub ↗</a>{" · "}
        <a href="https://github.com/alexowoade/muxvault/blob/main/PROOF.md" target="_blank" rel="noreferrer">PROOF.md ↗</a>{" · "}
        <a href="https://github.com/alexowoade/muxvault/blob/main/AGENTS.md" target="_blank" rel="noreferrer">AGENTS.md ↗</a>
      </footer>
    </div>
  );
}
