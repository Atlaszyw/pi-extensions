# Sampling and self-check

*When* a covergroup samples decides whether its numbers mean anything. Correct
names and bins are wasted if the sample fires on the wrong event, on every clock,
or on a transaction the design got wrong. This file covers three decisions: the
sampling **event**, tying the sample to the **checker**, and wiring the sample in
a **UVM** environment. For bin/option syntax see `covergroup-mechanics.md`; for
the failure modes this file prevents see `anti-patterns.md` (false green).

**Source:** the "sample on a meaningful event, and only when the design is
correct" methodology is from Doulos functional-coverage guidance and this suite's
[planning-coverage-model] §4 ("Coverpoints must have self-checking") and §5
("Avoid two beginner mistakes → over-sample"). SV syntax anchors to
IEEE 1800-2017 §19 (functional coverage) and §9.4.2 (event control). The UVM
placement rules and the sample-the-DUT-not-the-stimulus rule are from Mehta
§26.19, which attributes the `coverage_enable` convention to the UVM User Guide.

## What to sample on

Sample on the event where the covered fact *becomes true*: a transaction
completing, a handshake being accepted, an FSM edge being taken. Do **not** sample
on the raw system clock.

> **Over-sampling (Doulos; [planning-coverage-model] §5):** using `@(posedge clk)`
> as the sampling event floods every bin with information-free hits every cycle,
> so 100% coverage says nothing about *distinct* stimulus. Gate the sample on the
> cycle the event actually occurs.

**Sample the DUT, not the stimulus.** Take values from inside the DUT or at its
outputs. A coverpoint placed on the stimulus applied to the DUT inputs measures the
*generator*: it closes the moment the randomizer produced the value, whether or not
the design ever did anything with it. Where a register is written both by the
stimulus and by the design, sample it on the design's update, not the stimulus
write. [Source: Mehta §26.19]

Input-space coverage is still worth collecting — but it answers *"did I generate
it?"*, never *"does the feature work?"*, and must not be counted as evidence of the
latter. Keep the two in separate covergroups (see §Separate the two coverage models)
so the report cannot conflate them.

Two IEEE 1800-2017 mechanisms give you an explicit event.

**1. `with function sample(...)` + an explicit call (IEEE 1800-2017 §19.3).**
You choose the exact moment and pass the sampled values as arguments — the most
controllable option, and the one the generator emits.

```systemverilog
// Sampled explicitly on the cycle a request is accepted — not on every clock.
covergroup req_cg with function sample(bit [3:0] id, bit [2:0] len);
  option.per_instance = 1;
  cp_id  : coverpoint id;
  cp_len : coverpoint len { bins short = {[0:1]}; bins long = {[2:7]}; }
endgroup

req_cg cg = new();

always @(posedge clk) begin
  if (rst_n && req_valid && req_ready)   // transaction accepted THIS cycle
    cg.sample(req_id, req_len);          // one hit per real transaction
end
```

**2. A covergroup coverage event `@(posedge clk iff cond)` (IEEE 1800-2017 §19.3,
§9.4.2).** The covergroup samples all of its coverpoints automatically when the
event fires; the `iff` qualifier restricts it to the meaningful cycle.

```systemverilog
// `done` qualifies the clock: the group samples only when a state move completes.
covergroup fsm_cg @(posedge clk iff done);
  option.per_instance = 1;
  cp_state : coverpoint state {                 // `state` is an enum type
    bins reached[] = {S_IDLE, S_REQ, S_WAIT, S_RESP};
  }
  cp_edge : coverpoint state {                  // transition (edge) coverage
    bins req_to_wait  = (S_REQ  => S_WAIT);
    bins wait_to_resp = (S_WAIT => S_RESP);
  }
endgroup

fsm_cg cg = new();
```

Prefer form (1) when the sampled value or the sampling condition needs data the
checker computes (e.g. "sample only on a scoreboard pass" — next section); the
clocking-event form (2) cannot see a result that is only known after compare.

**Not every coverpoint needs every sample.** A per-coverpoint `iff (expr)` guard
(§19.5) drops the cycles on which *that* point is not meaningful, even though the
group was sampled. Keep the guard expression simple: a complex `iff` is hard to
debug, and a wrong one removes hits **silently** rather than failing — the resulting
gap looks like missing stimulus, not like a broken coverage model. [Source: Mehta
§26.19]

## Sample with the check

A coverpoint records that stimulus *reached* a point, not that the design
*handled it correctly*. If you sample regardless of the result, a bin fills even
on a cycle the DUT produced a wrong answer — coverage goes green while a bug is
live. This is **false green** (see `anti-patterns.md`).

> **Rule ([planning-coverage-model] §4):** every coverpoint must have self-checking
> from a checker/scoreboard/reference model; sample the cover **only when the
> self-check passes**, so "covered" implies "covered *and* correct." Align the
> sampling condition with the checker's precondition.

Concretely: drive `sample()` from inside the scoreboard, on the pass branch only.

```systemverilog
// The reference model predicts; the DUT result is compared; coverage is sampled
// ONLY on a match. A mismatch is an error and must never raise coverage.
function void scoreboard::check(resp_t dut_resp);
  resp_t exp = ref_model.predict(pending_req);
  if (dut_resp === exp) begin                       // 4-state compare
    cov.resp_cg.sample(dut_resp.id, dut_resp.data); // covered == correct
  end
  else begin
    `uvm_error("SB", $sformatf("mismatch id=%0d exp=%h got=%h",
                               dut_resp.id, exp.data, dut_resp.data))
    // deliberately no sample() here: a failing transaction is not a hit
  end
endfunction
```

The same discipline applies to an FSM/protocol checker: sample the transition
covergroup only after the checker has confirmed the move was legal, not merely
that it was observed.

## UVM wiring

In UVM the natural sampling hook is `uvm_subscriber #(T)::write()` — the analysis
callback invoked for every transaction broadcast on the connected analysis port.
Implement the (pure virtual) `write()` and sample there.

```systemverilog
class mshr_cov extends uvm_subscriber #(mshr_txn);  // UVM BCL (IEEE 1800.2)
  `uvm_component_utils(mshr_cov)

  mshr_txn tr;

  covergroup mshr_fsm_cg with function sample(mshr_txn t);
    option.per_instance = 1;
    cp_state : coverpoint t.state;
    cp_op    : coverpoint t.op { bins rd = {READ}; bins wr = {WRITE}; }
  endgroup

  function new(string name, uvm_component parent);
    super.new(name, parent);
    mshr_fsm_cg = new();          // embedded covergroup: construct in new()
  endfunction

  // Invoked for every transaction on the connected analysis port.
  function void write(mshr_txn t);
    tr = t;
    mshr_fsm_cg.sample(t);
  endfunction
endclass
```

To keep the self-check discipline (previous section) in a UVM environment, the
subscriber must only see *correct* transactions. Do one of:

- connect the subscriber's `analysis_export` to an analysis port the **scoreboard
  writes to only after a passing compare** (the scoreboard filters), or
- fold coverage into the scoreboard and call `cov.<cg>.sample(...)` on its pass
  branch (as in the `scoreboard::check` block above), leaving the subscriber for
  input-stimulus coverage where "reached" is the whole question.

Connecting a coverage subscriber directly to the monitor samples *every* observed
transaction, pass or fail — acceptable for stimulus/input coverage, but false
green for outcome coverage. Choose the tap point to match what the coverpoint claims.

## Placement rules (UVM)

*Where* the covergroup is instantiated decides whether it can be reused and whether
it observes a stable object. These are placement decisions, **not SV legality** — the
compiler accepts every wrong choice below, so no compile gate will catch them.

> **Source:** Mehta §26.19 ("Further Methodology Guidelines"), which collects these
> from UVM practice; the `coverage_enable` naming is attributed there to the **UVM
> User Guide**. The constructor rule is IEEE 1800-2017 §19.4.

- **Not in the monitor.** The monitor gathers and assembles transactions and publishes
  them on its analysis port; the covergroup belongs in a subscriber or scoreboard
  downstream. Merging data gathering and data analysis into one component is what makes
  a monitor un-reusable — the next project wants its transactions but not your coverage
  model.
- **In a component, not a transaction or sequence.** Coverage must be collected from
  quasi-static objects that endure for the whole simulation. A covergroup embedded in a
  transaction or sequence object is constructed and destroyed with it, fragmenting the
  numbers across thousands of short-lived instances.
- **Construct it in the constructor.** Embedded covergroups must be instantiated from
  `new()`. This is a real exception to the UVM habit of keeping the constructor empty and
  creating sub-objects in `build_phase` — the language rule wins.
- **Several transaction streams → `` `uvm_analysis_imp_decl ``.** `uvm_subscriber` has
  exactly one analysis export. When the coverage model spans multiple DUT interfaces and
  needs transactions from more than one agent, declare distinct `write` methods with
  `` `uvm_analysis_imp_decl `` rather than chaining subscribers.
- **Gate collection with `coverage_enable`.** Coverage collection costs simulation time
  and memory, and not every use of a verification component needs it. Put a
  `coverage_enable` bit in the collector's configuration object and branch on it before
  sampling. Keep the name verbatim — it is the UVM User Guide's recommendation, so it is
  recognizable across components.

```systemverilog
class mshr_cov extends uvm_subscriber #(mshr_txn);
  mshr_cov_config cfg;                     // carries coverage_enable

  function void write(mshr_txn t);
    if (!cfg.coverage_enable) return;      // whole model off, one branch
    mshr_fsm_cg.sample(t);
  endfunction
endclass
```

For a *windowed* opt-out rather than a global one, the built-in `start()`/`stop()`
methods gate one covergroup instance — use them to keep a warm-up or drain phase out of
the score (`covergroup-mechanics.md`, §get_coverage & querying coverage).

## Separate the two coverage models

Group coverpoints so **specification coverage and implementation coverage sit in
different covergroups.** A spec feature ("every burst length is accepted") and an
implementation artifact ("both halves of the internal skid buffer are used") close on
different evidence and travel differently: the spec model is reusable against the next
implementation of the same interface, the implementation model is not. [Source: Mehta
§26.19]

This falls straight out of the upstream vPlan: rows whose `Req_Location` points at a
spec section are specification coverage; rows tagged `[RTL-only]` by the pass-2 RTL
reverse-scan are implementation coverage by construction. Keeping them in separate
groups means a later reuse of the model can drop the implementation half wholesale
instead of unpicking individual coverpoints.

**Protocol-sequence coverage is the third bucket**, and it must be planned into a
different *file*, not just a different group. A `cover property` expresses a temporal
sequence no covergroup can, but it is a concurrent-assertion statement and cannot live
inside a class-based environment — so interface protocol coverage belongs in the SVA
module bound to the interface, not in the UVM coverage collector. Decide this at
planning time; it is not a fix the compile loop can apply, because the repair is
architectural. [Source: Mehta §26.19; IEEE 1800-2017 §16]

---

**See also:** `covergroup-mechanics.md` (bins, options, the `sample()` method,
class- vs module-embedded covergroups) · `anti-patterns.md` (false green,
system-clock sampling) · `sva-patterns-cookbook.md` (assertion companions whose
`disable iff`/precondition should match the sampling condition).
