# SVA Patterns Cookbook (copy-ready property + cover + covergroup)

The **implementation-layer** pattern manual for `writing-coverage-code`. Each
section below is a complete, IEEE 1800-2017-legal prototype for one recurring
digital-block behavior: a named `property`, an `assert` of it, a **paired
`cover`** of the same (or a witness) property, and a **covergroup companion**
that measures the functional coverage of that behavior. Copy a section, rename
the signals to your DUT, keep the structure.

> **Superset note.** This file *supersedes* and is a strict superset of
> [`planning-coverage-model/reference/coverage-sva-patterns.md`]. That file is
> the planning-stage sketch (one pattern each, l2cov naming); this one adds the
> paired `cover`, the covergroup companion, and reset/data-integrity prototypes,
> and is the file `vplan.py gen-cov` points its `/*TODO*/` fill-hints at. For the
> underlying SVA operator semantics (`|->` vs `|=>`, `$past`, repetition,
> `disable iff`, vacuity), read [`sva-essentials.md`] first — this cookbook
> assumes those.

## How to use (copy → rename → keep structure)

Every pattern uses a small, obvious signal legend (`clk`, `rst_n`, `valid`,
`ready`, `grant`, `req`, `count`, `DEPTH`, `state_q`, …). To adopt a pattern:

1. Rename the signals to the real DUT nets (the fill step reads the RTL).
2. Keep the property/assert/cover **triplet name stems aligned**:
   `p_<x>` → `a_<x>` / `c_<x>`. The `cover` proves the antecedent is reachable,
   so the `assert` is not vacuously true (see [`sva-essentials.md` §vacuity]).
3. Do **not** rename the covergroup/coverpoint identifiers that came from the
   vPlan `Link_to_Coverage` — those bind the HVP `source=`.
4. Every pattern assumes a scoreboard/checker runs alongside. **Coverage with no
   self-check is false green** — sample coverage only on the checked event.

**Source (whole file):** IEEE 1800-2017 §16 (Assertions), §19 (Functional
coverage), §20.9 (bit-vector system functions `$onehot`/`$onehot0`/`$countones`);
this suite's [`coverage-sva-patterns.md`] and [`sva-essentials.md`].

---

## Handshake

Canonical `valid`/`ready` (or `req`/`ack`) contract: `valid` may not be
withdrawn before it is accepted, and the payload must hold stable across the
stall. Applies to AXI-lite, ready/valid streams, credit interfaces.

```systemverilog
// valid, once asserted, holds until the cycle it is accepted (no withdrawal)
property p_valid_held_until_ready;
  @(posedge clk) disable iff (!rst_n)
  (valid && !ready) |=> valid;
endproperty
a_valid_held_until_ready: assert property (p_valid_held_until_ready);
c_valid_held_until_ready: cover  property (p_valid_held_until_ready);

// payload is stable while stalled (valid && !ready)
property p_payload_stable;
  @(posedge clk) disable iff (!rst_n)
  (valid && !ready) |=> $stable(data);
endproperty
a_payload_stable: assert property (p_payload_stable);

// witness: an actual completed transfer exists (guards against vacuity)
c_xfer_done: cover property (@(posedge clk) disable iff (!rst_n) valid && ready);
```

**Covergroup companion** — the four handshake corners, incl. backpressure:

```systemverilog
covergroup handshake_cg @(posedge clk);
  option.per_instance = 1;
  cp_vr: coverpoint {valid, ready} iff (rst_n) {
    bins idle       = {2'b00};  // no traffic
    bins stall      = {2'b10};  // valid held, sink backpressuring  <- key corner
    bins ready_idle = {2'b01};  // sink ready before source
    bins xfer       = {2'b11};  // handshake completes
  }
endgroup
```

**Source:** IEEE 1800-2017 §16.13 (`$stable`), §16.12.1 (`|=>`); [`coverage-sva-patterns.md` §SVA: handshake].

---

## FIFO

For every storage structure the escape point is the boundary flip. Assert no
overflow / no underflow and bound the occupancy; cover the full/empty edges and
the simultaneous push+pop at a boundary.

```systemverilog
// never accept a push while full (overflow protection)
property p_no_overflow;
  @(posedge clk) disable iff (!rst_n)
  full |-> !push;
endproperty
a_no_overflow: assert property (p_no_overflow);
c_no_overflow: cover  property (@(posedge clk) disable iff (!rst_n) full && !push);

// never pop while empty (underflow protection)
property p_no_underflow;
  @(posedge clk) disable iff (!rst_n)
  empty |-> !pop;
endproperty
a_no_underflow: assert property (p_no_underflow);

// occupancy is bounded by DEPTH at all times
property p_occ_bound;
  @(posedge clk) disable iff (!rst_n)
  (count <= DEPTH);
endproperty
a_occ_bound: assert property (p_occ_bound);

// witnesses: both boundaries are actually reached, and a boundary push+pop flip
c_reach_full:   cover property (@(posedge clk) disable iff (!rst_n) full);
c_reach_empty:  cover property (@(posedge clk) disable iff (!rst_n) empty);
c_pushpop_edge: cover property (@(posedge clk) disable iff (!rst_n)
                                (push && pop) && (full || empty));
```

**Covergroup companion** — occupancy histogram + flag legality:

```systemverilog
covergroup fifo_occ_cg @(posedge clk);
  option.per_instance = 1;
  cp_occ: coverpoint count iff (rst_n) {
    bins empty = {0};
    bins low   = {[1 : DEPTH/2 - 1]};
    bins high  = {[DEPTH/2 : DEPTH - 1]};
    bins full  = {DEPTH};
  }
  cp_flags: coverpoint {full, empty} iff (rst_n) {
    bins mid          = {2'b00};
    bins is_full      = {2'b10};
    bins is_empty     = {2'b01};
    ignore_bins both  = {2'b11};   // impossible for DEPTH>0 -> not scored; asserted below
  }
endgroup

// The judge for the excluded product — every clock, not only when the group samples.
a_not_full_and_empty: assert property (@(posedge clk) disable iff (!rst_n)
    !(full && empty))
  else $error("FIFO reports full and empty simultaneously");
```

**Source:** IEEE 1800-2017 §16.12 (implication), §19.5 (range bins); coverage/checker separation per Mehta §26.19; [`coverage-sva-patterns.md` §full/empty occupancy].

---

## Onehot / mutex

Mutual-exclusion invariant on a decoded/grant/match vector. `$onehot0` allows the
all-zero idle case; use `$onehot` when at least one bit must always be set.

```systemverilog
// grant is at most one-hot: two simultaneous grants can never occur
property p_grant_onehot0;
  @(posedge clk) disable iff (!rst_n)
  $onehot0(grant);
endproperty
a_grant_onehot0: assert property (p_grant_onehot0);

// witness: the mutex is actually exercised (exactly one grant occurs)
c_grant_active: cover property (@(posedge clk) disable iff (!rst_n) $onehot(grant));
```

**Covergroup companion** — population count of the vector. Its job is to show the
mutex was *exercised* (idle and active both seen), not to catch the violation:
`a_grant_onehot0` above already does that on every clock, including the cycles this
coverpoint's `iff (rst_n)` guard would have skipped.

```systemverilog
covergroup onehot_cg @(posedge clk);
  option.per_instance = 1;
  cp_pop: coverpoint $countones(grant) iff (rst_n) {
    bins none         = {0};      // idle allowed
    bins one          = {1};      // legal active
    ignore_bins multi = {[2:$]};  // mutex broken -> not scored; a_grant_onehot0 judges it
  }
endgroup
```

**Source:** IEEE 1800-2017 §20.9 (`$onehot`, `$onehot0`, `$countones`), §19.5 (bins); coverage/checker separation per Mehta §26.19; [`coverage-sva-patterns.md` §illegal combination].

---

## Arbiter liveness

No-starvation is a **liveness** property: every pending request is *eventually*
granted. Use `s_eventually` (strong eventually) so an infinite stall fails; a
plain `|-> ##[0:$]` is vacuous. Assign these to a formal engine (bounded liveness
in simulation only witnesses, it cannot prove). See [`sva-essentials.md` §liveness].

```systemverilog
// per-requester: a held request is eventually granted (no starvation)
generate for (genvar i = 0; i < N; i++) begin : g_live
  property p_no_starvation;
    @(posedge clk) disable iff (!rst_n)
    req[i] |-> s_eventually (grant[i]);
  endproperty
  a_no_starvation: assert property (p_no_starvation);

  // witness: a request did get granted after some delay (liveness reachable)
  c_req_granted: cover property (@(posedge clk) disable iff (!rst_n)
                                 req[i] ##[1:$] grant[i]);
end endgenerate
```

**Covergroup companion** — grant-latency histogram; `wait_cnt` is a TB counter of
cycles a requester waited, sampled the cycle it is finally granted:

```systemverilog
covergroup arb_latency_cg @(posedge clk iff (rst_n && granted_now));
  option.per_instance = 1;
  cp_wait: coverpoint wait_cnt {
    bins immediate = {0};
    bins short     = {[1:3]};
    bins medium    = {[4:15]};
    bins near_starve = {[16:$]};   // stimulus that stresses fairness
  }
endgroup
```

**Source:** IEEE 1800-2017 §16.12 (`s_eventually`), §16.9 (unbounded delay in cover); [`coverage-sva-patterns.md` §liveness].

---

## Data integrity ($past)

Verify a value transported through a register/pipeline is unchanged: what comes
out equals what went in `LATENCY` cycles ago. `$past(expr, n)` returns the
sampled value `n` clocks back. Match the delay to the pipe depth.

```systemverilog
// pipeline output equals the input presented LATENCY cycles earlier
localparam int LATENCY = 3;   // set to the DUT's stage count
property p_pipe_data_integrity;
  @(posedge clk) disable iff (!rst_n)
  valid_out |-> (data_out == $past(data_in, LATENCY));
endproperty
a_pipe_data_integrity: assert property (p_pipe_data_integrity);

// registered-capture form: when load fired last cycle, q holds that d
property p_reg_capture;
  @(posedge clk) disable iff (!rst_n)
  $past(load) |-> (q == $past(d));
endproperty
a_reg_capture: assert property (p_reg_capture);

// witness: the datapath actually moved a fresh value (not stuck / not vacuous)
c_data_moves: cover property (@(posedge clk) disable iff (!rst_n)
                              valid_out && (data_out != $past(data_out)));
```

**Covergroup companion** — value equivalence classes at the checked event (do
*not* put `$past` inside a coverpoint; use a TB-registered `data_prev` for
toggle coverage):

```systemverilog
covergroup data_val_cg @(posedge clk iff (rst_n && valid_out));
  option.per_instance = 1;
  cp_val: coverpoint data_out {
    bins zero    = {0};
    bins allones = {'1};
    bins others  = default;      // mid-range values
  }
  cp_toggle: coverpoint (data_out != data_prev) {  // data_prev: TB register
    bins held    = {1'b0};
    bins updated = {1'b1};
  }
endgroup
```

**Source:** IEEE 1800-2017 §16.9.3 (`$past`), §16.13; [`coverage-sva-patterns.md` §timing contract].

---

## Reset

After reset all state must reach its defined reset value; and the block must be
exercised entering reset from any state. **Do not** `disable iff (!rst_n)` here —
that would suppress the very cycles you are checking.

```systemverilog
// the cycle after reset is (was) asserted, all state holds its reset value
property p_reset_value;
  @(posedge clk)
  !rst_n |=> (state_q == IDLE) && (count_q == '0) && (valid_o == 1'b0);
endproperty
a_reset_value: assert property (p_reset_value);

// witness: a full reset pulse (assert then release) actually occurred
c_reset_pulse: cover property (@(posedge clk) !rst_n ##1 rst_n);
```

**Covergroup companion** — which state the block was in when reset struck
(async reset can hit at any point; a full model reaches every state under reset):

```systemverilog
covergroup reset_cg @(posedge clk iff (!rst_n));
  option.per_instance = 1;
  cp_state_at_reset: coverpoint state_q;   // auto-bins over the state enum
endgroup
```

**Source:** IEEE 1800-2017 §16.9.4 (`$fell`/next-cycle reasoning), §19.5 (enum auto-bins); this suite's [`coverage-sva-patterns.md`].

---

## Illegal combination

Encode "these signals must never coexist" as a safety `never`-style property. The
assertion is the judge — do **not** mirror it with an `illegal_bins` covergroup;
that is a second checker with a coverpoint's sampling condition, which silently
loses the check on any cycle the covergroup is not sampled (see
[bins-and-closure.md](bins-and-closure.md) §illegal vs ignore). Always add witness
covers so "safe" is not vacuous.

```systemverilog
// mutually exclusive control lines must never assert together (e.g. 1-port RAM)
property p_never_wr_and_rd;
  @(posedge clk) disable iff (!rst_n)
  !(wr_en && rd_en);
endproperty
a_never_wr_and_rd: assert property (p_never_wr_and_rd);

// FSM never lands in a reserved/illegal encoding
property p_no_illegal_state;
  @(posedge clk) disable iff (!rst_n)
  state_q inside {IDLE, RUN, DONE};
endproperty
a_no_illegal_state: assert property (p_no_illegal_state);

// witnesses: each legal control mode is actually exercised (guards vacuity)
c_wr_seen: cover property (@(posedge clk) disable iff (!rst_n) wr_en);
c_rd_seen: cover property (@(posedge clk) disable iff (!rst_n) rd_en);
```

**Covergroup companion** — its job is *measurement*, not a second catch: show that
each legal control mode was actually exercised, so the assertion above is not
passing on an idle bus. The forbidden product is excluded from the score with
`ignore_bins`; `a_never_wr_and_rd` already judges it, every clock.

```systemverilog
covergroup ctrl_mode_cg @(posedge clk);
  option.per_instance = 1;
  cp_ctrl: coverpoint {wr_en, rd_en} iff (rst_n) {
    bins idle        = {2'b00};
    bins write       = {2'b10};
    bins read        = {2'b01};
    ignore_bins both = {2'b11};   // not scored; a_never_wr_and_rd is the judge
  }
endgroup
```

**Source:** IEEE 1800-2017 §16.12 (`inside`, boolean safety), §19.5 (bins); coverage/checker separation per Mehta §26.19; [`coverage-sva-patterns.md` §illegal combination].

---

## Cross-references

- Planning sketch / one-liner forms: [`planning-coverage-model/reference/coverage-sva-patterns.md`] (this file is its superset).
- Operator semantics behind every pattern here: [`sva-essentials.md`]
  (`|->`/`|=>`, `$past`/`$rose`/`$stable`, repetition, `disable iff`, vacuity).
- Bin design & closure for the covergroup companions: [`bins-and-closure.md`].
- Sampling the covergroups on the checked event (no false green): [`sampling-and-selfcheck.md`].
- Formal handling of the liveness / `cover` reachability patterns: [`formal-coverage.md`].
- `bind`ing the SVA module and wiring the coverage class: [`wiring-and-tools.md`].
