# MuxVault v9 voiceover script (~105 seconds, plain English)

For Alex to read aloud in his own voice, one line at a time, about
2 seconds pause after each line. Record after v3 is merged and live
(steps 5-7 must be on muxvault.pages.dev). Screen order follows the
sandbox phases: steps 1-2, then 3, 5, 6, then 4, 7. Spoken lines are
numbered; [bracketed cues] are directions, do not read them.
Pronunciation: MuxVault = "mux-vault", stroop rhymes with loop,
Soroban = "SOR-o-ban", x402 = "x four-oh-two".

[0:00 Hero, headline and live numbers on screen]
1. One million customers. One contract. Zero rent per deposit address.
2. I am Alex, and this is MuxVault, live on Stellar testnet.

[0:10 Phase I, step 1: type customer 42, W address appears]
3. Every customer gets their own deposit address, made locally from the vault plus their customer number.
4. No new account, no rent, and the address itself carries who the money belongs to.

[0:24 Step 2: Friendbot burner deposit, attribution line, raw event open]
5. Watch a real deposit. The payment lands in the one vault, and the chain event shows customer forty-two.
6. No memo to forget. The books know whose money it is.

[0:38 Phase II, step 3: red-team table, four rejections]
7. Payouts must pass hard limits on chain. Too big, wrong recipient, breaking the reserve: the host says no, four times.

[0:50 Step 5: ML-DSA sign, OK then REJECTED]
8. A post-quantum guardian key can freeze this vault, but can never move funds.
9. Valid signature: OK. Change one byte: rejected, live on Soroban.

[1:03 Step 6: x402 challenge, payment, HTTP 200 unlock]
10. The same address is a pay-per-call till for AI agents. Payment required, agent pays, receipt unlocks.

[1:15 Phase III, step 4: Merkle proof valid, tamper invalid]
11. Anyone can check the vault. This proof is valid. Add one stroop, and it fails.

[1:25 Step 7: ZK verify Ok(true), tamper Ok(false), replay #4]
12. And privately: a zero-knowledge proof says the money is there, without showing the balance.
13. Tamper it, it fails. Replay it, the chain refuses. One proof, one use.

[1:40 Hero / final URL overlay]
14. One hundred seventy-nine tests, reconciliation delta zero, idle money earning real Blend yield.
15. Unaudited testnet build, honest limits in the README. Try it yourself: muxvault dot pages dot dev.
16. One million customers. One contract. Zero rent.

---
Timing check: 16 lines, 218 spoken words. At Alex's slow pace
with pauses, spliced with short breathing gaps and gentle 1.22x
speed-up only if needed (pitch preserved, as v8), this lands
near 1:45; trim pauses, not lines, if it runs long. Keep real live motion synced line by line, no
held screenshots, no busy cuts. Check the last seconds so "zero
rent" is not cut. v8 stays fallback until v9 is approved.
