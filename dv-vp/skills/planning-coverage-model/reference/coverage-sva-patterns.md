# Coverage & SVA Pattern Library (copy-ready)

Concrete covergroup and SVA skeletons to instantiate per feature. This is the copy-paste layer under [planning-coverage-model] — turn a feature into coverage by picking the matching pattern and renaming, instead of inventing from scratch.

All examples use the naming convention `l2cov.<mod>_<group>_cg.cp_<dimension>` and real `l2_evict_manager` signals. Every coverage pattern assumes a checker/scoreboard runs alongside — **coverage without a self-check is false green**.

## Contents
- Covergroup: FSM state + transition
- Covergroup: enum/error status (ECC ce/ue)
- Covergroup: full/empty occupancy (FIFO/buffer)
- Covergroup: config-parameter space
- Covergroup: vector aggregation (reduction / multiplicity)
- Cross coverage (only where needed)
- SVA: handshake (valid/ready, req/ack)
- SVA: timing contract (from an RTL comment)
- SVA: liveness (no deadlock/starvation)
- SVA: illegal combination (safety)
- Wiring a covergroup into the env

## Covergroup: FSM state + transition

For every FSM (found in pass 2). Covers each state and each legal transition. A
**forbidden** transition is planned as a *separate assertion row*, not as an
`illegal_bins` inside the covergroup — coverage measures, checkers judge, and an
`illegal_bins` only fires on the cycles the covergroup happens to sample.

```systemverilog
covergroup evict_fsm_cg @(posedge clk_i);
  cp_state : coverpoint state_q {
    bins st[] = {IDLE, SEND_SNOOP, WAIT_SNOOP, SEND_WRITEBACK, SEND_EVICT};
  }
  cp_trans : coverpoint state_q {
    // list the LEGAL transitions; anything else is a hole to close or a bug to assert
    bins idle_to_snoop   = (IDLE     => SEND_SNOOP);
    bins snoop_to_wait   = (SEND_SNOOP => WAIT_SNOOP);
    bins wait_to_wb      = (WAIT_SNOOP => SEND_WRITEBACK);
    bins wait_to_evict   = (WAIT_SNOOP => SEND_EVICT);
    bins wb_to_idle      = (SEND_WRITEBACK => IDLE);
    bins evict_to_idle   = (SEND_EVICT => IDLE);
    ignore_bins skip_snoop = (IDLE => WAIT_SNOOP);  // forbidden -> not scored; asserted below
  }
endgroup

// Planned as its own vPlan row with Coverage_Method=Assertion Coverage.
a_evict_no_skip_snoop: assert property (@(posedge clk_i) disable iff (!rst_ni)
    (state_q == IDLE) |=> (state_q != WAIT_SNOOP))
  else $error("FSM skipped SEND_SNOOP");
```

Maps to vPlan rows `EVICT.FSM.<state>.NN`, Coverage_Method=Functional Coverage, Link_to_Coverage=`l2cov.evict_fsm_cg.cp_state` / `cp_trans`; the forbidden edge gets its own row with Coverage_Method=Assertion Coverage. Rationale: `writing-coverage-code/reference/bins-and-closure.md` §illegal vs ignore (Mehta §26.19).

## Covergroup: enum/error status (ECC ce/ue)

For error/status signals. Cover each status value and the both-at-once boundary.

```systemverilog
covergroup evict_ecc_cg @(posedge clk_i);
  cp_ce : coverpoint data_resp_i.ce { bins no = {0}; bins yes = {1}; }
  cp_ue : coverpoint data_resp_i.ue { bins no = {0}; bins yes = {1}; }
  x_ce_ue : cross cp_ce, cp_ue;   // catches the ce & ue simultaneous corner
endgroup
```

## Covergroup: full/empty occupancy (FIFO/buffer)

For every storage structure — the classic escape point is the boundary flip.

```systemverilog
covergroup vbuf_occupancy_cg @(posedge clk_i);
  cp_full  : coverpoint buf_full  { bins f = {1}; }
  cp_empty : coverpoint buf_empty { bins e = {1}; }
  // simultaneous push+pop at a boundary
  cp_pushpop_at_edge : coverpoint {push_i, pop_i} iff (buf_full || buf_empty) {
    bins both = {2'b11};
  }
endgroup
```

## Covergroup: config-parameter space

Every parameter (pass 2) defines a space; cover its boundary values.

```systemverilog
covergroup evict_cfg_cg;   // sampled once at config time, not per-clock
  cp_nomstports : coverpoint NoMstPorts { bins lo = {1}; bins hi = {NUM_MUSTER}; }
endgroup
```

## Covergroup: vector aggregation (reduction / multiplicity)

Any signal computed by aggregating a vector — `|vec`, `&vec`, popcount, one-hot encode, priority select, "does *any* peer hold state X" — needs the **number of set source bits** covered, not just which bit is set. A single-bit-set sweep passes identically for an OR, a priority encoder, and an AND; the formulations only diverge at two bits.

```systemverilog
// "does any OTHER agent hold Shared" -- an OR-reduction over a parameterised vector
covergroup peer_shared_cg @(posedge clk iff sample_en);
  // multiplicity is the dimension that gets dropped
  cp_holder_count : coverpoint $countones(peer_holds_s) {
    bins none = {0};
    bins one  = {1};
    bins two  = {2};                    // OR / priority-encode / AND separate here
    bins many = {[3:NumPeers-1]};
    bins all  = {NumPeers};
  }
  cp_flag : coverpoint any_peer_holds_s;
  // "flag asserted at every multiplicity" is what makes the reduction measurable
  cross_count_flag : cross cp_holder_count, cp_flag;
endgroup
```

The paired check must be derived from the flag's **meaning**, not transcribed from the RTL expression — `flag == (|vec)` is a tautology that survives any miswrite you copied:

```systemverilog
a_flag_means_any : assert property (@(posedge clk) any_peer_holds_s == ($countones(peer_holds_s) > 0));
```

Write the `many`/`all` bins against the width **parameter**, never today's value, or the bins silently stop covering the top of the range on the next config sweep.

## Cross coverage (only where needed)

Cross is added **deliberately**, not by default (pass 7: no Cartesian product). Add a cross only when the combination is a real scenario:

```systemverilog
// snoop response type × snooped cache state — a real coherence corner
x_snoop_resp_state : cross cp_snoop_resp, cp_cache_state {
  ignore_bins na = binsof(cp_cache_state) intersect {INVALID}; // prune impossible combos
}
```

## SVA: handshake (valid/ready, req/ack)

The canonical valid/ready contract (three properties). Adapt signal names per interface.

```systemverilog
// 1. valid must stay high until ready (valid cannot be withdrawn mid-handshake)
a_valid_stable: assert property (@(posedge clk_i) disable iff (!rst_ni)
  (backend_evict_valid_i && !backend_evict_ready_o) |=> backend_evict_valid_i);
// 2. payload stable while valid && !ready
a_data_stable: assert property (@(posedge clk_i) disable iff (!rst_ni)
  (backend_evict_valid_i && !backend_evict_ready_o) |=> $stable(backend_evict_i));
// 3. req gets an ack within a bounded window (protocol contract)
a_req_ack_bound: assert property (@(posedge clk_i) disable iff (!rst_ni)
  snoop_req_o[0] |-> ##[1:5] snoop_resp_i[0].ack);
```

## SVA: timing contract (from an RTL comment)

Pass 4 turns an RTL comment into a checkable contract. Example: "notify pulse 2-3 cycles earlier than AC snoop."

```systemverilog
a_early_notify: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(evict_snoop_notify_valid_o) |-> ##[2:3] $rose(ac_snoop_valid));
```

## SVA: liveness (no deadlock/starvation)

Liveness needs `s_eventually` / `strong` (see [archetype-control-arbiter.md] — a plain `|-> ##[0:$]` is vacuous). Assign these to formal.

```systemverilog
// FSM must always be able to return to IDLE (no stuck state)
a_fsm_progress: assert property (@(posedge clk_i) disable iff (!rst_ni)
  (state_q != IDLE) |-> s_eventually(state_q == IDLE));
// every snoop req eventually gets a response (no starvation)
a_snoop_progress: assert property (@(posedge clk_i) disable iff (!rst_ni)
  snoop_req_o[0] |-> s_eventually(snoop_resp_i[0].ack));
```

## SVA: illegal combination (safety)

Pass 4 illegal combos become "never" safety assertions.

```systemverilog
// two mutually-exclusive one-hot outputs must never both assert
a_onehot: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $onehot0({is_backup_evict_o, is_write_clean_o}) || (state_q == IDLE));
```

## Wiring a covergroup into the env

Coverage is collected in a subscriber/monitor, sampled on a **meaningful event** (not the system clock — see [planning-coverage-model] over-sample warning). Instantiate the covergroup in the component's `new`, and `.sample()` it (or use the `@(...)` clocking event as above) at transaction completion / state transition. Cross-interface covergroups go in a collector that sees all the interfaces. TB placement details are in [designing-tb-architecture].

## Engineering case: keeping the coverage model cheap + closing faster

**"A Low-cost yet effective coverage model for fast functional coverage closure" (Paul, Ramakrishnan, Suresh, Rupanagudi et al., NVIDIA, DVCon) — fully verified from source text; deployed division-wide, motivated by a real escape (all cluster requests dropped on decerrs, missed by IP scoreboards and directed/random tests).** Two reusable ideas that complement the covergroup skeletons above:

- **Low Weight Coverage (LWC)** — for cheap aggregate coverage, replace a covergroup with a plain **integer stat counter** in TB/RTL, incremented on the coverage event (like `.sample()`). Register it in `stats_list.csv` (`counter_name, min_threshold, max_threshold`); dump per-test to `stats.log`; a post-regression parser averages each stat across the regression and PASS/FAILs it against the range. Zero coverage-build cost, instant reports. It measures **aggregate stimulus quality** ("a reasonable number of valid transactions across the regression"), *not* per-scenario covered/not. Use LWC for the cheap bulk; **reserve real covergroups for ignore/illegal/cross bins** — that is how you fight cross-explosion.
- **Test ranking for faster closure** — score tests by Breadth (unique stat hits) and Volume (total hits), weighting rarity (the rarest ~30% of buckets) and farm-cycle cost, to prune redundant tests and rank the valuable ones. Add week-to-week anomaly detection so a coverage score drop is caught automatically, and give directed tests self-checks so they don't silently rot.

Reported: 40–50% build-time and ~20% runtime savings vs a coverage-enabled build.

## Further reading

- Coverage Cookbook (Verification Academy / Siemens) — covergroup/bins/cross idioms
- SVA references: valid/ready and req/ack contract patterns; `$rose`/`$stable`/`$onehot`/`s_eventually` semantics per IEEE 1800.
