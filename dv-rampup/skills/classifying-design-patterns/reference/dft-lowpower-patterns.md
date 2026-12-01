# DFT, Low-Power, and Physical-Aware Patterns

Structures inserted for testability, power management, and safety. Signal names below are grep-confirmed against OpenTitan, Ibex, and riscv-dbg RTL.

**Read this file when** any port or signal matches `scan|test_mode|dft|test_en|iso_en|ret_n|nsleep|pwr|clk_byp|jtag|tck|tms|tdi|tdo|bist|ema|shadow|lockstep|aon|clkmgr|rstmgr`, when a control port is threaded down through many hierarchy levels but never read by any `always` block, or when Phase 1 reports a clock gate or a reset synchronizer.

## The one thing to know about this whole domain

**These structures are transparent in functional simulation.** A clock gate with inverted enable polarity, an isolation clamp stuck at the wrong constant, a retention strategy that silently doesn't cover a register, a scan-mode reset mux that bypasses an ordering guarantee — none of these change functional RTL simulation results. They surface only in power-aware simulation, gate-level simulation, ATPG, or silicon.

So the verification implication for nearly everything here is the same: **functional DV cannot sign this off**, and the right finding to record is *"this needs power-aware / gate-level / DFT-mode verification"*, not a functional test case. When you classify a pattern from this file, say which engine can actually verify it.

A corollary for reverse engineering: a port that is declared, connected down through several hierarchy levels, and **never read by any `always_ff` or `always_comb` in the leaf module** is almost certainly a UPF or DFT pin-map target (retention, isolation, or scan). Do not dismiss it as dead code.

**This taxonomy is not exhaustive** — much of this domain lives in UPF/CPF files and vendor cell libraries that RTL never shows. Record anything unplaceable, with the hierarchy path the mystery port takes.

---

## 1. Clock Gating

**Recognition**:
- **Coarse-grained**: a central `*clkmgr*`/`clk_ctrl` module instantiating one integrated clock gate (ICG) per clock branch, each with a 2FF-synchronized enable and a scan bypass. OpenTitan's shape: `prim_clock_gating u_<name>_cg (.clk_i, .en_i, .test_en_i(...scanmode...), .clk_o)`.
- **Fine-grained**: individual ICG instances feeding one register bank (`u_<signal>_cg`), or the enabled-flop primitive `prim_flop_en` (`if (en) q <= d`).
- **RTL-inferred**: **no ICG instance anywhere** — just a load-enable flop written as `if (en) q <= d; else q <= q;` (or `q <= en ? d : q;`). Synthesis is configured to recognize this shape and substitute a gate.
- **Glitch-free clock mux**: two clock inputs, one `sel_i`, named `*clk_mux*`. The RTL is usually a plain `assign clk_o = (sel & clk1) | (~sel & clk0);` — a *functional stand-in*. The real hardened version uses cross-coupled negedge-then-posedge flops per branch so the switch completes only while both clocks are low.

**Design intent**: Coarse gating cuts dynamic power across a whole idle subtree with few cells; fine gating saves more under irregular activity but costs cells and routing. Inferred gating keeps the RTL technology-independent and lets synthesis decide where gating pays. The glitch-free mux exists to switch clock sources (test bypass, PLL vs reference during DVFS) without a runt pulse violating minimum pulse width downstream.

**Verification**: The enable must be synchronized and glitch-free before it reaches the ICG — an unsynchronized async enable produces a runt clock. The escape that matters most: **gating or ungating while a transaction is in flight on that clock**. For inferred gating, RTL simulation is identical whether or not the tool actually inferred a gate, so a wrong-polarity enable picked up by synthesis is invisible until gate-level or power-aware simulation — this is the single most common transparent-in-sim trap in the domain. Toggle coverage on `en_i` itself, not just on the data, is required. The glitch-free property of a clock mux is physical and cannot be exercised by RTL simulation at all.

**Reference implementation**: common_cells `cc_clk_mux_glitch_free` (`NumInputs`, `NumSyncStages`, `ClockDuringReset` — the glitch-free clock mux of this entry) and `cc_shift_register_gated` (`Depth`, `data_t` — registers gated by `valid_i`, the RTL-inferred ICG form): https://github.com/pulp-platform/common_cells/blob/master/src/cc_clk_mux_glitch_free.sv

## 2. Power Domains: Isolation, Retention, Level Shifting

**Recognition**:
- **Isolation**: physically inserted from UPF `set_isolation`, but RTL shows the control port threaded from an always-on manager — `iso_en`, `pd_iso_en`, `<domain>_iso_n`. Behavioral stand-in: `assign z_o = iso_en ? clamp_value : a_i;`
- **Retention**: essentially never explicit. The trace is a broadly fanned-out, **otherwise-unused** control port named `ret_n`, `ret_en`, `save_n`, `nsleep`, `sd` that no leaf logic reads.
- **Level shifter**: invisible in synthesizable RTL; inserted by the tool on nets crossing a voltage boundary. Hints are naming (`*_ls_*`, `*_lvl_shift*`) or an always-on wrapper (`ao_*`, `*_aon_*`) whose only job is passing a signal between domains.
- **UPF traces in plain RTL**: `_aon_`/`AON` naming for the always-on domain (OpenTitan uses `clk_aon_i`, `rstmgr_aon` literally); clusters of top-level control ports used only for gating/clamping and nowhere in the datapath; `` `ifdef ``-guarded memory instantiation marking where a hardened technology memory is swapped in.

**Design intent**: Isolation stops an unpowered domain from driving indeterminate values into a powered one — without it the receiver sees X, contention, or leakage. Retention preserves a chosen subset of state (config registers, PC) across a power cycle so the domain resumes without a full re-init, buying leakage savings at the cost of always-on routing and a larger, leakier cell per retained bit. Level shifters translate logic levels between different VDD so the receiver sees a valid level.

**Verification**: Isolation errors show as X-propagation into the always-on domain **only once the testbench actually models the switched domain as powered down** — a plain functional sim never does. A clamp set to the wrong constant passes whenever the wrong value happens to match the reset-safe value in the scenario tested. Retention cannot be verified at RTL at all; it needs a UPF-aware flow proving retained values survive power-down/up and that non-retained registers come back as X or a known init, not stale data. The dangerous assumption is "this register is retained because it should be" when the UPF strategy doesn't actually cover it. Missing voltage declarations on a crossing net are a static UPF-lint finding, not a functional one.

**Reference implementation**: no isolation/retention module in common_cells (UPF/vendor-cell constructs); the only packaged isolation-control port is `cc_cdc_reset_ctrlr`'s `initiator_isolate_out`/`receiver_isolate_out` (isolation enable during reset sequencing): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

## 3. Low-Power Handshakes (AMBA Q-Channel / P-Channel, DVFS step-down)

**Recognition**: Q-Channel is the literal 4-signal set `QREQn`, `QACCEPTn`, `QDENY`, `QACTIVE`. P-Channel adds `PSTATE[n:0]`, `PREQ`, `PACCEPT`, `PDENY`, `PACTIVE`. Generic form: req/accept/deny/active clusters at a block boundary feeding a power controller. Clock bypass and frequency stepping appear as paired req/ack crossing to an external analog or lifecycle boundary — OpenTitan's `clkmgr_byp.sv` has `lc_clk_byp_req_i`/`lc_clk_byp_ack_o`, `io_clk_byp_req_o`/`io_clk_byp_ack_i`, `hi_speed_sel_i`, and a per-divider `step_down_acks_i`.

**Design intent**: A standard handshake lets a central controller ask "may I gate you now?" and lets the block deny or signal work in flight (`QACTIVE`), so automatic gating and DVFS need no bespoke sequencing per block. Stepping frequency one acknowledged divider ratio at a time avoids violating setup/hold at the instant of the switch, which an instantaneous ratio change would.

**Verification**: Walk the full Q-channel state machine, especially the race where a block asserts `QACTIVE` just as the controller commits to quiescence — a late `QACTIVE` loses an in-flight transaction's clock. Verify req/ack cannot deadlock (req with no ack stalls the whole clock tree) and that step-downs are strictly one-at-a-time; allowing two requests before the first ack yields an out-of-spec intermediate frequency that a frequency-agnostic testbench will never notice. Illegal `PSTATE` encodings are an X-propagation risk in the decode.

**Reference implementation**: none in common_cells — Q/P-channel is ARM AMBA IP; the closest packaged req/ack handshake pair (request/accept handshake, ack-before-release) is `cc_cdc_2phase`/`cc_cdc_4phase` (`data_t`, `SyncStages`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_2phase.sv

## 4. Scan and Test Mode

**Recognition**:
- **Scan-mode threading**: one global signal fanned from chip top through many levels into (a) every ICG's `test_en_i`, (b) scan-vs-functional reset and clock mux selects, (c) memory BIST bypass muxes. Grep `scan_en`, `test_mode`, `scan_mode`, `dft_mode`, `test_en`, `scanmode`. OpenTitan hardens it as a 4-bit multi-bit encoding (`mubi4_t scanmode_i`) decoded via `mubi4_test_true_strict(...)` rather than `== 1'b1` — recognize the encoded form as a test-mode signal, not a bus.
- **Scan chain itself**: not in front-end RTL. Stitching (`D' = SE ? SI : D` per flop, `Q`→next `SI`) is inserted post-synthesis. The RTL-visible precondition is that all sequential elements use a tool-recognized flop style; latches and exotic reset structures resist scan insertion and get flagged by scan-readiness lint.
- **MBIST**: a wrapper around each SRAM exposing a test config bus alongside the functional port — OpenTitan abstracts this as `ram_1p_cfg_req_t`/`cfg_i`, a placeholder for real vendor pins. Real memory compilers expose margin pins such as `EMA[2:0]` (Extra Margin Adjust) plus BIST enable/algorithm select. A JTAG-driven engine reaches the outside purely through TAP `TDI`/`TDO`.
- **LBIST**: not in designer RTL; reuses the scan chains driven by an on-chip PRPG/MISR under TAP control. Hint: an `lbist_*`/`*_bist_ctrl` block near the TAP plus at-speed test clock muxing.

**Design intent**: The global test-mode override forces clock gates transparent so every scan flop actually receives a shift clock, and switches resets and clocks to test-controlled sources — without it, gated clocks and crossing resets make the design unscannable. MBIST exists because external ATE pin count cannot drive every memory's full address space; margin pins let one silicon be screened at several timing margins. LBIST catches at-speed delay faults that slow external scan cannot, without shipping enormous at-speed pattern volume.

**Verification**: All of this is dark code in functional regression — test-mode is tied inactive. The classic escape is **functional and scan-mode behavior diverging silently**: a scan reset mux that bypasses a reset synchronizer removes an ordering guarantee that functional logic assumed, and only scan-mode simulation can catch it. An ICG whose `test_en_i` polarity is wrong gates the clock *off* during shift, so entire chains fail to capture — usually noticed as unexplained ATPG coverage loss, never by DV. An MBIST mux stuck toward the test side corrupts functional data; stuck toward the functional side silently loses manufacturing coverage. Also verify test mode cannot be entered inadvertently in the field, which is a security concern beyond DFT.

**Reference implementation**: common_cells `cc_rstgen_bypass` (`NumRegs`, `test_mode_i` — the scan-mode reset mux of this entry: `tc_clk_mux2` muxes `rst_test_mode_ni` in when `test_mode_i` is set): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rstgen_bypass.sv

## 5. JTAG TAP, Debug, Trace, Performance Counters

**Recognition**:
- **TAP**: ports `tck_i`, `tms_i`, `trst_ni`, `td_i`, `td_o`, `tdo_oe_o` plus an explicit 16-state enum — `TestLogicReset, RunTestIdle, SelectDrScan, CaptureDr, ShiftDr, Exit1Dr, PauseDr, Exit2Dr, UpdateDr, SelectIrScan, CaptureIr, ShiftIr, Exit1Ir, PauseIr, Exit2Ir, UpdateIr` — plus an IR opcode enum containing at least `BYPASS` and `IDCODE`.
- **Debug**: a DTM/DM pair (`dmi_*`, `dm_*`, `rv_dm`) with `dmi_req`/`dmi_resp` between them and `debug_req_i`, `halted_o`, `resume_ack_o` at the core.
- **Trace**: a wide, otherwise-orphaned output bus named `trace_*` fed by retirement or branch info, gated by `trace_en`.
- **Performance counters**: parameters like `MHPMCounterNum`/`MHPMCounterWidth`, CSR names `mhpmcounterN`/`mhpmeventN`, and a `mcountinhibit` freeze control.

**Design intent**: One universal 4-wire port gives any external tester access to all on-chip test and debug infrastructure without a bespoke protocol per chip. Trace buys non-intrusive execution visibility without stop-the-world scan dumps. Performance counters give software micro-architectural visibility without external instrumentation, at the cost of flops per counted event.

**Verification**: Cover all 16 TAP states and confirm illegal TMS sequences are benign rather than corrupting. `BYPASS` must truly reduce to a 1-bit shift register — a stuck select there silently corrupts every other client on the chain. A frequent real escape is `TestLogicReset` resetting only the TAP's own registers and leaving attached debug or lifecycle state stale. Debug request racing an exception or a multi-cycle flush in the same cycle is the core-side escape. Performance counters must not double-count or drop across flushes and must freeze under `mcountinhibit` — these bugs never affect architectural correctness, so most testbenches never check them.

**Reference implementation**: none in common_cells — TAP/debug/trace RTL lives in riscv-dbg and OpenTitan (`prim_tap`, `rv_dm`), not the library; the 16-state TAP FSM has no packaged equivalent: https://github.com/riscv/riscv-dbg

## 6. Redundancy and Safety: BISR, Lockstep, TMR

**Recognition**:
- **BISR (memory repair)**: a repairable memory wrapper carrying redundancy control (row/column address enable, repair address registers) loaded from fuse/OTP at boot, muxing a spare row or column for a faulty one.
- **Lockstep**: a wrapper instantiating two copies of a core, the shadow delayed by a parameter (`LockstepOffset`), with `*_shadow_o`/`*_shadow_i` port pairs, an `outputs_mismatch`/`cmp_fail` comparator feeding an alert output, and a counter-based delayed reset release for the shadow. Ibex's `ibex_lockstep.sv` is the canonical example.
- **TMR**: three parallel instances feeding a majority voter named `*_voter`/`*_maj`, vote logic in the form `y = (a&b) | (b&c) | (a&c)`, often with a per-replica mismatch output.

**Design intent**: BISR recovers yield on arrays too large for zero-defect economics. Lockstep *detects* faults by comparing two copies every cycle, with a deliberate offset so a common-cause glitch does not hit both identically — required for functional-safety classes, at roughly 2× core area. TMR *masks* faults by 2-of-3 voting, used where detect-and-halt is unacceptable (space, avionics), at roughly 3× area.

**Verification**: For BISR, the fuse→repair-register→remap-mux path is rarely exercised functionally; the risk is a remap that fails open and silently reintroduces the very fault it exists to hide — needs fault-injection style forcing of specific repair configurations. For lockstep, verify the comparator cannot be permanently masked and that the reset-offset counter actually delays shadow release; a bug there means the shadow never diverges even under injection, giving false safety confidence. Verify the alert path actually escalates — a mismatch with no consequence is equivalent to no lockstep. For TMR, the voter is usually *not* triplicated, so its correctness is load-bearing; also check the three replicas do not share an unnoticed common clock or reset, which defeats the independence the scheme assumes. That check is structural, not logic-level.

**Reference implementation**: no lockstep/TMR module in common_cells; the majority-vote shape of this entry's voter (`(a&b)|(b&c)|(a&c)`) is `cc_majority_vote_filter` (`WindowLen`, `Threshold` — vote over the last `WindowLen` samples); canonical lockstep: Ibex `ibex_lockstep.sv` (cited in the entry): https://github.com/pulp-platform/common_cells/blob/master/src/cc_majority_vote_filter.sv

## 7. Reset Synchronization and Reset Trees

**Recognition**:
- **Reset synchronizer**: two flops in series on a reset net with an async assert path (`negedge rst_ni` sensitivity) and synchronous deassert, plus — in DFT-aware designs — a `scan_rst_ni`/`scanmode_i` mux mirroring the clock mux of §1. OpenTitan's `prim_rst_sync.sv` is exactly this shape with a `SkipScan` parameter.
- **Reset tree with consistency checker**: a `*rstmgr*`/`*rst_ctrl*` module generating per-leaf resets, with `sw_rst_req_ni` (software reset request), a held request register, an FSM-based checker verifying the assert/deassert sequence stayed within an expected cycle window relative to the parent reset, and `fsm_err_o`/`err_o` escalation. Note the checker's own reset is deliberately generated by a *second*, separately-synchronized path so it is not reset by the reset it is checking.

**Design intent**: Assert asynchronously for speed and glitch tolerance, release synchronously through two flops so deassertion has no metastability window — the most standard reset-domain-crossing idiom in modern RTL. Centralizing generation lets software request a domain-scoped reset while a background checker treats reset-tree faults (stuck, glitched, out-of-window) as a safety and security concern rather than only a DV one.

**Verification**: Reset release must be synchronous to the destination clock even when the raw reset deasserts near an edge (recovery/removal). Verify the scan mux substitutes `scan_rst_ni` without leaving the functional sync path partly active — and note that a `SkipScan` set on a reset that DFT actually needs to control is a *parameter* bug, invisible to code review, surfacing as an ATPG reset-recovery failure. In a reset manager, verify the software request is latched and held across the domain's own reset until acknowledged (a race here silently drops a requested reset), and that the checker's reset is genuinely independent — reusing the checked domain's reset for the checker makes it blind during exactly the event it exists to observe. That specific separation is worth looking for when auditing any reset tree.

**Reference implementation**: common_cells `cc_rstgen` (wrapper) / `cc_rstgen_bypass` (`NumRegs` — async-assert/sync-release through `NumRegs` shift registers on the release path, plus the `test_mode_i` scan bypass): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rstgen_bypass.sv
