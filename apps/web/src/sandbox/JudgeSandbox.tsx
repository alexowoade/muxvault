import { useMemo, useState } from "react";
import { parseCustomerAddress } from "cap84-kit/dist/address.js";
import { copyText, explorerTxUrl, formatStroops, stroopsToXlm, truncateAddress, xlmToStroops } from "../format.js";
import type { Customer } from "../types.js";
import { createBurnerDeps, recheckAttribution, runBurnerDeposit, type BurnerState } from "./burner.js";
import {
  BLEND_TESTNET_POOL_ID,
  VAULTS,
  sandboxConfig,
  type VaultChoice,
} from "./config.js";
import {
  buildInclusionProof,
  verifyInclusionProof,
  type InclusionProof,
  type InclusionProofInput,
} from "cap84-kit/dist/merkle.js";
import { runLiveRedTeam, type RedTeamResult } from "./redteam.js";
import { deriveWAddress, parseUint64 } from "./uint64.js";
import { runMlDsaDemo, simulateEchoVerify } from "./mldsa.js";
import { buildX402Challenge, unlockReceipt } from "./x402.js";
import { simulateZkConsume, simulateZkVerify, ZK_LABEL } from "./zk.js";
import { ML_DSA_ECHO_VERIFIER_ID, SOLVENCY_VERIFIER_ID, ZK_CONSUME_TX } from "./config.js";
import { explorerContractUrl } from "../format.js";

interface Props {
  /** Vault id from the control room view (fixture id in DEMO FIXTURE mode). */
  viewVaultId: string | null;
  customers: Customer[];
  reconcileMerkleRoot: string | null;
  dataBadge: string;
}

export default function JudgeSandbox({ viewVaultId, customers, reconcileMerkleRoot, dataBadge }: Props) {
  const config = useMemo(
    () =>
      sandboxConfig({
        VITE_VAULT_CONTRACT_ID: import.meta.env.VITE_VAULT_CONTRACT_ID as string | undefined,
        VITE_TOKEN_CONTRACT_ID: import.meta.env.VITE_TOKEN_CONTRACT_ID as string | undefined,
        VITE_TOKEN_LABEL: import.meta.env.VITE_TOKEN_LABEL as string | undefined,
      }),
    [],
  );
  const [vaultChoice, setVaultChoice] = useState<VaultChoice>("sandbox");
  const vaultId = vaultChoice === "proof" ? VAULTS.proof.vaultContractId : config.vaultContractId;
  const depositsAllowed = VAULTS[vaultChoice].depositsAllowed;

  const [customerIdInput, setCustomerIdInput] = useState("42");
  const [depositW, setDepositW] = useState("");
  const [depositAmount, setDepositAmount] = useState("1");
  const [burner, setBurner] = useState<BurnerState | null>(null);
  const [burnerRunning, setBurnerRunning] = useState(false);
  const [redTeam, setRedTeam] = useState<RedTeamResult[] | null>(null);
  const [redTeamMeta, setRedTeamMeta] = useState<string | null>(null);
  const [redTeamRunning, setRedTeamRunning] = useState(false);
  const [proofCustomer, setProofCustomer] = useState<string>("");
  const [proof, setProof] = useState<InclusionProof | null>(null);
  const [proofMsg, setProofMsg] = useState<string | null>(null);
  const [pastedProof, setPastedProof] = useState("");
  const [copiedW, setCopiedW] = useState(false);
  const [mldsaMsg, setMldsaMsg] = useState<string | null>(null);
  const [x402Msg, setX402Msg] = useState<string | null>(null);
  const [x402Running, setX402Running] = useState(false);
  const [x402TxHash, setX402TxHash] = useState<string | null>(null);
  const [mldsaRunning, setMldsaRunning] = useState(false);
  const [zkMsg, setZkMsg] = useState<string | null>(null);
  const [zkRunning, setZkRunning] = useState(false);

  const parsedId = parseUint64(customerIdInput);
  let derived: string | null = null;
  let deriveError: string | null = null;
  if (parsedId.ok) {
    try {
      derived = deriveWAddress(vaultId, parsedId.value).wAddress;
    } catch (err) {
      deriveError = err instanceof Error ? err.message : String(err);
    }
  } else {
    deriveError = parsedId.error;
  }

  async function runBurner() {
    const targetW = (depositW.trim() || derived || "").trim();
    let customerId: bigint;
    try {
      const parsed = parseCustomerAddress(targetW);
      if (parsed.baseContractId !== vaultId) {
        setBurner({
          stage: "failed",
          detail: "refused: W address base is not the sandbox vault",
          burnerPublicKey: null,
          wAddress: targetW,
          customerId: parsed.customerId.toString(),
          amountStroops: "0",
          txHash: null,
          explorerUrl: null,
          ledger: null,
          eventObserved: false,
          attributionPending: false,
          error: `base ${parsed.baseContractId} != vault ${vaultId}`,
        });
        return;
      }
      customerId = parsed.customerId;
    } catch {
      setBurner({
        stage: "failed",
        detail: "refused: not a valid W... muxed contract address",
        burnerPublicKey: null,
        wAddress: targetW,
        customerId: "?",
        amountStroops: "0",
        txHash: null,
        explorerUrl: null,
        ledger: null,
        eventObserved: false,
        attributionPending: false,
        error: "derive a W address above or paste a valid one",
      });
      return;
    }
    const amount = xlmToStroops(depositAmount);
    if (amount === null || amount <= 0n) {
      setBurner({
        stage: "failed",
        detail: "refused: invalid amount",
        burnerPublicKey: null,
        wAddress: targetW,
        customerId: customerId.toString(),
        amountStroops: "0",
        txHash: null,
        explorerUrl: null,
        ledger: null,
        eventObserved: false,
        attributionPending: false,
        error: "enter an amount > 0 with at most 7 decimals",
      });
      return;
    }
    setBurnerRunning(true);
    try {
      await runBurnerDeposit(
        config,
        createBurnerDeps(config),
        { wAddress: targetW, customerId, amountStroops: amount },
        setBurner,
      );
    } finally {
      setBurnerRunning(false);
    }
  }

  async function runRedTeam() {
    setRedTeamRunning(true);
    setRedTeamMeta(null);
    try {
      const { state, results } = await runLiveRedTeam({ ...config, vaultContractId: vaultId, adapterContractId: VAULTS[vaultChoice].adapterContractId }, VAULTS[vaultChoice].allowlistedRecipient);
      setRedTeam(results);
      setRedTeamMeta(
        `live snapshot at ledger ${state.latestLedger}: liquid ${formatStroops(state.liquid.toString())} stroops, ` +
          `maxTx ${formatStroops(state.maxTxAmount.toString())}, reserve floor ${state.reserveFloorBps} bps, frozen=${state.frozen}. ` +
          `simulateTransaction only, nothing submitted.`,
      );
    } catch (err) {
      setRedTeam(null);
      setRedTeamMeta(`live red-team failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRedTeamRunning(false);
    }
  }

  async function buildAndVerifyProof() {
    const selected = proofCustomer || customers[0]?.id || "";
    const customer = customers.find((c) => c.id === selected);
    if (!customer) {
      setProofMsg("no customer selected (customer list is empty)");
      return;
    }
    try {
      const leaves = customers.map((c) => ({
        customerId: BigInt(c.id),
        balance: BigInt(c.balanceStroops),
      }));
      // Proof vault binding: use the view vault so fixture proofs bind to
      // the fixture vault and API proofs to the deployed vault.
      const proofVault = viewVaultId ?? vaultId;
      const built = buildInclusionProof(proofVault, leaves, BigInt(customer.id));
      setProof(built);
      const verified = verifyInclusionProof(built);
      const rootNote =
        reconcileMerkleRoot && reconcileMerkleRoot === built.merkleRoot
          ? " Root matches the reconciliation panel root."
          : reconcileMerkleRoot
            ? " Root differs from reconciliation panel root (different customer set/balances or fixture data)."
            : "";
      setProofMsg(
        `proof for customer ${customer.id} over ${customers.length} displayed customer(s) ` +
          `(${dataBadge} data): cap84-kit verify ${verified ? "VALID" : "INVALID"}.${rootNote}`,
      );
    } catch (err) {
      setProofMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function verifyPasted() {
    try {
      const parsed = JSON.parse(pastedProof) as InclusionProofInput;
      const valid = verifyInclusionProof(parsed);
      setProofMsg(
        `pasted proof: ${valid ? "VALID" : "INVALID"} — cap84-kit verifyInclusionProof ` +
          `(leaf + siblings fold ${valid ? "to" : "do not fold to"} the claimed root)`,
      );
    } catch (err) {
      setProofMsg(`pasted proof is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function tamperDemo() {
    if (!proof) {
      setProofMsg("build a proof first, then tamper with it");
      return;
    }
    const tampered = { ...proof, balance: (BigInt(proof.balance) + 1n).toString() };
    const valid = verifyInclusionProof(tampered);
    setProofMsg(
      `tamper check (balance +1 stroop): ${valid ? "VALID (unexpected!)" : "INVALID as expected"}`,
    );
  }

  return (
    <section className="panel sandbox" id="sandbox-panel">
      <h2>
        Judge Sandbox <span className="badge testnet">TESTNET ONLY</span>
      </h2>
      <div className="notice safety"><strong>Testnet only. Unaudited. Not for real funds.</strong> ZK proof below uses a dev single-party setup.</div>
      <div className="dim small">
        No mainnet switcher exists in this UI. Sandbox vault{" "}
        <span className="mono">{truncateAddress(vaultId, 10, 8)}</span> · deposit token{" "}
        {config.tokenLabel} <span className="mono">{truncateAddress(config.tokenContractId, 10, 8)}</span>.
        Blend TestnetV2 pool <span className="mono">{truncateAddress(BLEND_TESTNET_POOL_ID, 10, 8)}</span>{" "}
        (idle XLM sweeps there; deposits and Friendbot funding here are native XLM only). Panels above may show{" "}
        {dataBadge} data; sandbox actions below hit testnet RPC / Friendbot for real and say so per step.
      </div>

      <div className="row wrap">
        <label className="field-label">Vault{" "}
          <select value={vaultChoice} onChange={(e) => setVaultChoice(e.target.value as VaultChoice)}>
            <option value="sandbox">{VAULTS.sandbox.label}</option>
            <option value="proof">{VAULTS.proof.label}</option>
          </select>
        </label>
        <span className="dim small mono" title={vaultId}>{truncateAddress(vaultId, 10, 8)}</span>
      </div>
      {!depositsAllowed && <div className="notice">Proof vault is immutable: derive/proof/red-team only, deposits disabled so judge funds never pollute cold-clone e2e.</div>}
      <div className="phase-header">Phase I · Onboard &amp; Fund <span className="dim">— CAP-84 W addresses + real Blend yield (steps 1–2)</span></div>
      <h3>1 · Derive a CAP-84 W address (any uint64)</h3>
      <div className="row">
        <label className="field-label">Customer id
        <input
          value={customerIdInput}
          onChange={(e) => setCustomerIdInput(e.target.value)}
          placeholder="customer id, 0 .. 18446744073709551615"
          inputMode="numeric"
          className="mono short-field"
        /></label>
        <button
          onClick={() =>
            setCustomerIdInput(
              BigInt(Math.floor(Math.random() * 1_000_000_000)).toString(),
            )
          }
        >
          Random id
        </button>
      </div>
      {derived ? (
        <div className="notice mono small">
          customer {parsedId.ok ? parsedId.value.toString() : "?"} → {derived}{" "}
          <button onClick={() => void copyText(derived).then(setCopiedW)}>{copiedW ? "Copied! ✓" : "Copy"}</button>{" "}
          <button onClick={() => setDepositW(derived)}>Use for deposit</button>
          <div className="dim">round-trip verified locally (base vault + id parse back exactly)</div>
        </div>
      ) : (
        <div className="notice err">{deriveError}</div>
      )}

      <h3>2 · Friendbot burner deposit (real testnet tx)</h3>
      <div className="dim small">
        Generates an ephemeral burner keypair in your browser (secret never shown or stored), funds it with
        Friendbot testnet XLM, and SAC-transfers the vault token to the W address. Success is claimed only
        after getTransaction reports SUCCESS; attribution is claimed only if the SAC event with matching
        to_muxed_id is observed. Burner funds are testnet-only and worthless; do not reuse the burner.
      </div>
      <label className="field-label">Destination W... address
      <input
        value={depositW}
        onChange={(e) => setDepositW(e.target.value)}
        placeholder="W... destination (blank = derived address above)"
        className="wide mono"
      /></label>
      <div className="row">
        <label className="field-label">Amount (XLM)
        <input
          value={depositAmount}
          onChange={(e) => setDepositAmount(e.target.value)}
          placeholder="1"
          className="mono short-field"
          inputMode="decimal"
        /></label>
        <button onClick={() => void runBurner()} disabled={burnerRunning || !depositsAllowed}>
          {burnerRunning ? "Running…" : "Fund burner + deposit"}
        </button>
      </div>
      {burner && (
        <div className={`notice mono small ${burner.stage === "failed" ? "err" : ""}`}>
          stage: {burner.stage} — {burner.detail}
          {burner.burnerPublicKey && <div>burner {burner.burnerPublicKey}</div>}
          <div>
            to {truncateAddress(burner.wAddress, 12, 8)} · customer {burner.customerId} ·{" "}
            {stroopsToXlm(BigInt(burner.amountStroops || "0"))} token units (
            {formatStroops(burner.amountStroops || "0")} stroops)
          </div>
          {burner.txHash && (
            <div>
              tx {truncateAddress(burner.txHash, 16, 8)}{" "}
              {burner.explorerUrl && (
                <a href={burner.explorerUrl} target="_blank" rel="noreferrer">
                  stellar.expert testnet
                </a>
              )}{" "}
              {burner.stage !== "confirmed" && <span className="dim">(pending until SUCCESS)</span>}
            </div>
          )}
          {burner.ledger !== null && <div>ledger {burner.ledger}</div>}
          {burner.attributionPending && (
            <div>
              attribution pending: event not observed yet{" "}
              <button
                disabled={burnerRunning}
                onClick={() => {
                  if (!burner.txHash) return;
                  setBurnerRunning(true);
                  setBurner({ ...burner, stage: "polling-event", detail: "checking attribution again…" });
                  void recheckAttribution(createBurnerDeps(config), {
                    customerId: BigInt(burner.customerId),
                    txHash: burner.txHash,
                    fromLedger: Math.max(1, (burner.ledger ?? 1) - 2),
                  }).then((found) => {
                    setBurner((prev) =>
                      prev
                        ? {
                            ...prev,
                            stage: "confirmed",
                            eventObserved: found.found,
                            attributionPending: !found.found,
                            ledger: found.ledger ?? prev.ledger,
                            detail: found.found
                              ? `confirmed: SAC transfer event with to_muxed_id=${prev.customerId} observed at ledger ${found.ledger ?? prev.ledger ?? "?"}`
                              : prev.detail,
                          }
                        : prev,
                    );
                  }).finally(() => setBurnerRunning(false));
                }}
              >
                Re-check attribution
              </button>
            </div>
          )}
          {burner.error && <div>error: {burner.error}</div>}
          {burner.rawEvent && (<details><summary>Inspect raw Soroban SAC event</summary><pre className="mono small proof-json">{burner.rawEvent}</pre></details>)}
        </div>
      )}

      <div className="phase-header">Phase II · Govern &amp; Monetize <span className="dim">— policy gate, ML-DSA-65 guardian, x402 settlement (steps 3, 4, 5)</span></div>
      <h3>3 · Live policy red-team (simulateTransaction)</h3>
      <div className="dim small">
        Four rejections simulated by the real host against the deployed vault (unsigned, auth-recording, nothing submitted). <details className="tech-details"><summary>Technical details: error codes</summary>ExceedsMaxTx #10, RecipientNotAllowlisted #9, ReserveFloorBreach #12, AmountNotPositive #8.</details> VaultFrozen #7 is not live-triggerable without actually freezing the vault,
        which this UI refuses to do. Recorded (not live): guardian freeze{" "}
        <a href={explorerTxUrl("11f452ee50a109b850d636e655eb06c8a7d2b08675d49c0282ffe929f9c38f4b") ?? "#"} target="_blank" rel="noreferrer" className="mono">11f452ee…</a>{" "}
        → payout simulation Error(Contract, #7) VaultFrozen → admin unfreeze{" "}
        <a href={explorerTxUrl("146ee69b3007e5b50c7f626c3b5de1c59736ea8bdcc3f012820dba58cbaf3d41") ?? "#"} target="_blank" rel="noreferrer" className="mono">146ee69b…</a>.
      </div>
      <div className="row">
        <button className="red-team-button" onClick={() => void runRedTeam()} disabled={redTeamRunning}>
          {redTeamRunning ? "Simulating…" : "Run live red-team"}
        </button>
      </div>
      {redTeamMeta && <div className="notice mono small">{redTeamMeta}</div>}
      {redTeam && (
        <table>
          <thead>
            <tr><th>case</th><th>expected</th><th>observed</th><th>result</th></tr>
          </thead>
          <tbody>
            {redTeam.map((r) => (
              <tr key={r.id}>
                <td>{r.title}<div className="dim small">{r.detail}</div></td>
                <td className="mono">{r.expectedError} #{r.expectedCode}</td>
                <td className="mono">
                  {r.observedError ? `${r.observedError} #${r.observedCode}` : "—"}
                  {r.latestLedger !== null && <div className="dim small">ledger {r.latestLedger}</div>}
                </td>
                <td className="mono">{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>4 · CAP-87 ML-DSA-65 browser sign + tamper (live Soroban simulateTransaction)</h3>
      <div className="dim small">Generates a fresh ML-DSA-65 key in your browser, signs a freeze-check challenge, and verifies it live on Soroban via simulateTransaction (a throwaway key, not the vault guardian) against the stateless companion echo verifier <a href={explorerContractUrl(ML_DSA_ECHO_VERIFIER_ID)} target="_blank" rel="noreferrer" title={ML_DSA_ECHO_VERIFIER_ID}>{truncateAddress(ML_DSA_ECHO_VERIFIER_ID, 10, 8)}</a> (caller-supplied key, never authorization): valid signature returns OK, 1-byte tamper returns REJECTED. The production guardian verifier stays locked to its stored guardian key and is never rotated here.</div>
      <div className="row"><button disabled={mldsaRunning} onClick={() => { setMldsaRunning(true); try { const d = runMlDsaDemo(burner?.ledger ?? 0); setMldsaMsg(`publicKey ${d.publicKey.length} bytes · signature ${d.signature.length} bytes · local verify ${d.localVerify} · tamper 1 byte verify ${d.tamperVerify} (expected false) · simulating on Soroban host...`); void simulateEchoVerify(config, d, false).then(async (ok) => { const bad = await simulateEchoVerify(config, d, true); setMldsaMsg(`publicKey ${d.publicKey.length} bytes · signature ${d.signature.length} bytes · local verify ${d.localVerify} · tamper local ${d.tamperVerify} · ${ok} · tampered: ${bad}`); }).catch((e) => setMldsaMsg(`local ok, host simulate failed: ${String(e)}`)).finally(() => setMldsaRunning(false)); } catch (e) { setMldsaMsg(String(e)); setMldsaRunning(false); } }}>{mldsaRunning ? "Running ML-DSA..." : "Generate key + sign + tamper test"}</button></div>
      {mldsaMsg && <div className="notice mono small">{mldsaMsg}</div>}

      <h3>5 · x402 AI-agent pay-per-call unlock (live testnet)</h3>
      <div className="dim small">REAL TESTNET PAYMENT · x402 MESSAGES BUILT IN THIS PAGE, NOT SENT OVER HTTP. The page builds a 402-style challenge, pays 0.1 XLM to a fresh W invoice address via Friendbot burner, waits for the to_muxed_id event, then builds the 200-style unlock receipt from that verified settlement. The real HTTP 402/200 server is services/x402-gateway in the repo.</div>
      <div className="row"><button disabled={x402Running || !depositsAllowed} onClick={() => { void (async () => {
        setX402Running(true);
        try {
          const invoiceId = BigInt(Math.floor(Math.random() * 1_000_000_000) + 1000);
          const w = deriveWAddress(config.vaultContractId, invoiceId).wAddress;
          const ch = buildX402Challenge(config.tokenContractId, w, invoiceId.toString());
          setX402Msg(`402 challenge ${JSON.stringify(ch)} — paying via burner...`);
          const final = await runBurnerDeposit(config, createBurnerDeps(config), { wAddress: w, customerId: invoiceId, amountStroops: 1_000_000n }, (s) => setX402Msg(`402 challenge → ${s.stage}: ${s.detail}`));
          if (final.stage === "confirmed" && final.eventObserved && final.txHash) {
            setX402TxHash(final.txHash); setX402Msg(`200 unlock receipt ${JSON.stringify(unlockReceipt(ch, final.txHash, final.ledger), null, 2)}`);
          } else setX402Msg(`x402 settlement not claimed: ${final.detail} tx ${final.txHash ?? "none"}`);
        } catch (e) { setX402Msg(`x402 failed: ${e instanceof Error ? e.message : String(e)}`); }
        finally { setX402Running(false); }
      })(); }}>{x402Running ? "Running x402..." : "Run live x402 agent call"}</button></div>
      {x402Msg && <pre className="notice mono small proof-json">{x402Msg}</pre>}
      {x402TxHash && <div className="dim small">settlement tx: <a href={explorerTxUrl(x402TxHash) ?? undefined} target="_blank" rel="noreferrer">{x402TxHash}</a></div>}
      <div className="phase-header">Phase III · Audit &amp; Prove <span className="dim">— Merkle inclusion + BN254 Groth16 private balance proof (steps 6, 7)</span></div>
      <h3>6 · Merkle proof verifier drawer (local)</h3>
      <div className="dim small">
        Verifies cap84-kit inclusion proofs fully in your browser (the kit itself is browser-isomorphic:
        SHA-256 via @noble/hashes, no node:crypto/Buffer). Build a proof from the displayed customers
        ({dataBadge} balances) or paste a proof JSON from ledger-api GET /customers/:id/proof
        (snake_case accepted).
      </div>
      <div className="row wrap">
        <label className="field-label">Proof customer
        <select
          value={proofCustomer || customers[0]?.id || ""}
          onChange={(e) => setProofCustomer(e.target.value)}
        >
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              customer {c.id} ({c.label}) — {stroopsToXlm(BigInt(c.balanceStroops))} XLM ({formatStroops(c.balanceStroops)} stroops)
            </option>
          ))}
        </select></label>
        <button onClick={() => void buildAndVerifyProof()}>Build + verify proof</button>
        <button onClick={() => void tamperDemo()}>Tamper check (+1 stroop)</button>
      </div>
      {proof && (
        <pre className="mono small proof-json">{JSON.stringify(proof, null, 2)}</pre>
      )}
      <label className="field-label">Paste proof JSON
      <textarea
        value={pastedProof}
        onChange={(e) => setPastedProof(e.target.value)}
        placeholder='paste proof JSON {"vault":"C...","customer":"1","balance":"...","merkle_root":"...","siblings":[...]}'
        className="wide mono"
        rows={4}
      /></label>
      <div className="row">
        <button onClick={() => void verifyPasted()}>Verify pasted proof</button>
      </div>
      {proofMsg && <div className="notice mono small">{proofMsg}</div>}

      <h3>7 · Proof C · BN254 Groth16 private balance threshold on Soroban host</h3>
      <div className="dim small">{ZK_LABEL}. Proves "I hold at least 500,000,000 stroops inside the live Proof Vault root" without revealing which customer or the exact balance. It does not prove vault solvency: the operator posts the root, and Proof A / Proof B cover the vault totals. Tree depth 10, so one root holds up to 1,024 customers. Root is built from the real Proof Vault seed balances (110 + 80 XLM) with private random salts, anchored on-chain; embedded proof verified live via simulateTransaction against <a href={explorerContractUrl(SOLVENCY_VERIFIER_ID)} target="_blank" rel="noreferrer" title={SOLVENCY_VERIFIER_ID}>{truncateAddress(SOLVENCY_VERIFIER_ID, 10, 8)}</a>; tampering the threshold by +1 stroop must return Ok(false). Anchored-root + nullifier replay guard: the live nullifier was already spent on-chain in consume tx <a href={explorerTxUrl(ZK_CONSUME_TX) ?? undefined} target="_blank" rel="noreferrer" title={ZK_CONSUME_TX}>{truncateAddress(ZK_CONSUME_TX, 10, 8)}</a>, so replaying verify_and_consume must reject Error(Contract, #4) NullifierAlreadySpent and a flipped root must reject Error(Contract, #3) RootMismatch (simulate only, click as often as you like).</div>
      <div className="row wrap">
        <button disabled={zkRunning} onClick={() => { setZkRunning(true); setZkMsg("simulating verify_proof on Soroban host..."); void simulateZkVerify(config, false).then((r) => setZkMsg(r.detail)).catch((e) => setZkMsg(`ZK simulate failed: ${String(e)}`)).finally(() => setZkRunning(false)); }}>{zkRunning ? "Running ZK..." : "Verify BN254 Groth16 proof on Soroban"}</button>
        <button disabled={zkRunning} onClick={() => { setZkRunning(true); setZkMsg("simulating tampered threshold (+1 stroop)..."); void simulateZkVerify(config, true).then((r) => setZkMsg(`tamper threshold (+1 stroop): ${r.detail}`)).catch((e) => setZkMsg(`ZK simulate failed: ${String(e)}`)).finally(() => setZkRunning(false)); }}>Tamper threshold (+1 stroop)</button>
        <button disabled={zkRunning} onClick={() => { setZkRunning(true); setZkMsg("simulating verify_and_consume replay (spent nullifier)..."); void simulateZkConsume(config, "replay").then((r) => setZkMsg(r.detail)).catch((e) => setZkMsg(`ZK consume simulate failed: ${String(e)}`)).finally(() => setZkRunning(false)); }}>Replay spent nullifier (expect #4)</button>
        <button disabled={zkRunning} onClick={() => { setZkRunning(true); setZkMsg("simulating verify_and_consume flipped root..."); void simulateZkConsume(config, "rootMismatch").then((r) => setZkMsg(r.detail)).catch((e) => setZkMsg(`ZK consume simulate failed: ${String(e)}`)).finally(() => setZkRunning(false)); }}>Flipped root (expect #3)</button>
      </div>
      {zkMsg && <div className="notice mono small">{zkMsg}</div>}
    </section>
  );
}
