# Clock Domain Crossing (CDC) Patterns

Recognition and classification of multi-clock and asynchronous boundary patterns.

## 1. Single Clock Domain (No CDC)

**Recognition**: One `clk_i`, all `always_ff @(posedge clk_i)`. No CDC needed.
**Prevalence**: 90%+ of unit-level modules.
**Design intent and trade-offs**: Keeping a module single-clock is the cheapest possible synchronization: every flip-flop pair has an unbounded settle window (one full cycle) before sampling, so no synchronizers, no gray encoding, no crossing latency. Designers deliberately partition designs into single-clock islands connected by FIFO or handshake boundaries, because each CDC point adds latency, area (synchronizers, gray counters), and a source of intermittent bugs. The trade-off is that the whole island must share one clock and reset — which constrains clock speed and forces slow logic to be retimed rather than split into a fast and a slow domain.
**Reference implementation**: Nearly every common_cells module is single-clock by construction (one `clk_i`/`rst_ni` pair), e.g. `cc_fifo` — a same-clock FIFO that only works because producer and consumer share a domain: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 2. Synchronizer Chain (2-FF)

**Recognition**: Two consecutive flip-flops buffering an async input.
**RTL**: `sync1 <= async_in; sync2 <= sync1;`
**MTBF**: Mean Time Between Failure depends on clock frequency and process technology. 2-FF is industry minimum; 3-FF for high-reliability.
**Design intent and trade-offs**: Metastability resolution is a probability game — 2-FF gives one full clock period of settling after the first stage goes metastable. 3-FF only helps when the receiving clock is fast relative to MTBF needs or the fan-out from sync2 is heavy; the extra stage costs one cycle of latency on every crossing. Designers choose 2-FF unless the crossed signal fans out widely, in which case a 3-FF (or a copy per consumer) beats loading sync2. A synchronizer only protects a *single-bit level*; multi-bit buses must be encoded (gray) or handshaken, never run through parallel 2-FF chains, because bits can sample at different cycles.
**Reference implementation**: common_cells `cc_sync_wedge` (configurable `Stages`, defaults to 2; adds optional edge detection `r_edge_o`/`f_edge_o` and a 1-cycle delayed copy `serial_o`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_sync_wedge.sv

## 3. Async FIFO

**Recognition**: Separate `wr_clk`/`rd_clk` domains. Gray-coded pointers crossing domains.
**Key elements**: Dual-port RAM, gray-code counters per side, synchronizers on gray pointers.
**Design intent and trade-offs**: The async FIFO is the only safe way to cross arbitrary-width data plus flow control between domains with high throughput (1 beat per cycle sustained). The trick is that pointers cross as *gray* codes: only one bit changes per increment, so a 2-FF synchronizer sampling during a pointer transition sees either the old or the new value — never a bit-corrupted mixture — and the full/empty decision is conservative (a stale pointer only costs a wasted cycle, never data loss). Trade-offs: the FIFO depth must be a power of two (else gray wrap doesn't align), full/empty have several cycles of uncertainty so the usable depth is depth minus synchronizer latency, and there is no random access — it is strictly FIFO order. Alternatives: a 2-phase handshake FIFO when the crossing rate is low enough that per-word handshake latency is affordable — the 2-phase form crosses its pointers as handshaken req/ack toggles instead of gray codes, and each transfer is one toggle of a req wire, not a level round-trip per phase.
**Reference implementation**: common_cells `cc_cdc_fifo_gray` (`Width`/`data_t`, `LogDepth` — depth is 2^LogDepth, `SyncStages`), with `cc_binary_to_gray`/`cc_gray_to_binary` converters; the slow 2-phase alternative is `cc_cdc_fifo_2phase` (`data_t`, `LogDepth`, `SyncStages`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_fifo_gray.sv

## 4. Handshake Synchronizer

**Recognition**: Request-ack pulse crossing. `req` synchronized to dest domain, `ack` returned, then `req` deasserted.
**Latency**: ~2 cycles per crossing direction. Full round-trip: ~4-5 cycles.
**Design intent and trade-offs**: A request/acknowledge pair makes the source hold `req` stable until `ack` returns, so the destination can sample at leisure — this works for arbitrary data widths and arbitrary (even non-integer) frequency ratios, with no power-of-two depth constraint. The cost is throughput: each transfer costs a full round-trip (roughly 2 synchronizer latencies each way), so handshakes are for *control* events crossing occasionally, not streaming data. The 4-phase form (return req low, then ack low) requires a full 4 transitions but avoids the 2-phase form's requirement that both sides track edge state; 2-phase (toggle) halves the transitions at the cost of statefulness at both ends.
**Reference implementation**: common_cells `cc_cdc_2phase` (`data_t`, `SyncStages`), `cc_cdc_4phase` (`data_t`, `Decoupled`, `SendResetMsg`/`ResetMsg` for resettable crossings, `SyncStages`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_2phase.sv

## 5. Pulse / Edge Crossing

**Recognition**: A single-cycle event (flag set, interrupt, trigger) sent across domains without a level held for a full ack round-trip.
**Design intent and trade-offs**: Levels cost a round-trip per event; a pulse crosses by propagating an *edge* — the receiver's edge detector turns it back into a one-cycle pulse, and no ack is needed because edges don't need to be held. Trade-offs: the channel is lossy-by-construction (a second pulse arriving before the first has propagated merges with it), so pulses must be spaced by the sync latency; and an edge only carries "an event happened", not a value. Choose level/handshake when the event has data or must be individually acknowledged; choose edge propagation for rate-independent "wake up / latch this flag" signaling.
**Reference implementation**: common_cells `cc_edge_propagator` (edge in `clk_tx_i` domain → edge out in `clk_rx_i` domain; a thin wrapper that instantiates only `cc_edge_propagator_ack`, which in turn uses `cc_sync_wedge` — the `_tx`/`_rx` modules are sibling valid/ack-style variants, not part of `cc_edge_propagator`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_edge_propagator.sv

## 6. Reset Synchronization

**Recognition**: Asynchronous reset asserted asynchronously but deasserted synchronously through a synchronizer chain (reset "release" synchronized).
**Design intent and trade-offs**: Reset must assert even when the clock is stopped (hence asynchronous), but must *release* synchronously so every flop exits reset on the same clock edge — an unsynchronized release lets some flops sample reset=0 and others reset=1 in the same cycle, causing illegal states. Trade-offs: a synchronizer chain on the release path adds reset-tree delay; the clock must be running for release to work (a stopped clock can never complete a synchronous release); and every new clock domain needs its own reset synchronizer, which is why multi-clock designs have a reset-per-domain structure.
**Reference implementation**: common_cells `cc_rstgen` is a thin wrapper that instantiates `cc_rstgen_bypass`, which holds the actual async-assert/sync-release logic (`NumRegs` shift registers on the release path) and the test-mode reset bypass (`tc_clk_mux2` muxes `rst_test_mode_ni` in when `test_mode_i` is set): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rstgen_bypass.sv

## 7. CDC Detection Checklist

**Recognition**: The scan procedure itself, not a pattern — run it whenever a module has more than one clock.

Scan RTL for:
- [ ] Two different clocks in sensitivity lists → multiple domains
- [ ] `posedge clk_i or negedge reset_i` → async reset (CDC-like timing)
- [ ] `negedge clk_i` in any always_ff → treat as separate domain
- [ ] Synchronizer chains (`_sync[0]`, `_sync[1]`) → CDC crossing point
- [ ] Gray-coded signals (`*_gray*`) → CDC pointer crossing
- [ ] Async FIFO instances → CDC data crossing

**Design intent and trade-offs**: CDC bugs are the most intermittent class of hardware bugs: a missing synchronizer may run for hours then corrupt once per week, and simulation with an ideal clock rarely reproduces it. The checklist is cheap insurance: structural checks (two clocks in sensitivity lists, `_sync` register chains, gray signals, async-FIFO instances) catch what lint catches, while X-propagation and formal tools catch reconvergence and value-level issues. Cost of the scan is minutes; cost of a missed crossing is an unresolvable field bug.
**Reference implementation**: The checklist's positive hits are exactly the common_cells CDC family — `cc_sync_wedge`, `cc_cdc_2phase`, `cc_cdc_4phase`, `cc_cdc_fifo_gray`, `cc_edge_propagator` — instances of these in RTL mark the crossing points: https://github.com/pulp-platform/common_cells/blob/master/src/cc_sync_wedge.sv

## 8. Common CDC Bugs

| Bug | Symptom | Detection |
|-----|---------|-----------|
| Missing synchronizer | Metastability, intermittent failures | Lint: signal crosses domain without 2-FF |
| Single-FF synchronizer | Higher MTBF but still risky | Lint: synchronizer depth < 2 |
| Unsynchronized multi-bit bus | Correlated bits arrive at different cycles | Lint: bus crosses without gray-code or handshake |
| Reconvergence | Two synchronized copies of same signal diverge | Simulation: X-propagation, formal |

**Design intent and trade-offs**: This table is the failure taxonomy the correct patterns above are designed to avoid. Each bug is a specific trade-off taken wrongly: a single FF saves one cycle of latency per crossing but doesn't halve MTBF anywhere near enough; running a multi-bit bus through parallel 2-FFs looks like synchronization but destroys bit correlation (bits that change close together sample in different cycles); synchronizing one signal twice and recombining the copies lets the two paths disagree (reconvergence). Understanding the *cost* each correct pattern pays is what makes these bugs recognizable in RTL.
**Reference implementation**: none — this is an anti-pattern; the correct counterpart is `cc_sync_wedge` (`Stages ≥ 2`) for single-bit crossings and `cc_cdc_fifo_gray` for multi-bit bus crossings: https://github.com/pulp-platform/common_cells/blob/master/src/cc_sync_wedge.sv
