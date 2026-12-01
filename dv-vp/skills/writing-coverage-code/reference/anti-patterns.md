# Coverage anti-patterns

The failure modes that make coverage code *lie* — a green number that no longer
tracks whether the design is correct. Each entry gives the ❌ trap, the ✅ fix as
IEEE 1800-2017-legal SystemVerilog (anchored to **§19** functional coverage and
**§16** assertions), and why it is dangerous. Read before filling any `/*TODO*/`.

## False green

A coverpoint counts *"got there,"* not *"got it right."* Sampling regardless of
whether the transaction actually passed reports the feature as covered even when
the scoreboard would have failed.

```systemverilog
// ❌ auto-samples every cycle, correct or not — records broken transactions as "covered"
covergroup cg_result @(posedge clk);
  cp_status: coverpoint dut_status;
endgroup
```

```systemverilog
// ✅ no auto event — the checker samples only after the reference model matches
covergroup cg_result with function sample(status_e s);
  cp_status: coverpoint s;
endgroup
...
function void sb_compare(txn_t exp, txn_t act);
  if (exp.data !== act.data) begin
    `uvm_error("SB", "mismatch")
    return;                       // do NOT sample coverage on a failing txn
  end
  cg_result.sample(act.status);   // covered == exercised AND correct
endfunction
```

**Why dangerous:** coverage that counts failing runs signs off a broken feature
as verified. **Source:** planning-coverage-model §4 (self-checking); Doulos.
See `sampling-and-selfcheck.md` for wiring the sample to the checker.

## Covering the stimulus

A coverpoint on the values *driven into* the DUT closes as soon as the randomizer
produced them — it scores the generator, not the design.

```systemverilog
// ❌ samples the stimulus the sequence drove; green means "I generated every burst length"
covergroup cg_burst with function sample(bit [3:0] len);
  cp_len: coverpoint len { bins l[] = {[1:15]}; }
endgroup
...
task drive(bus_txn t);
  cg_burst.sample(t.len);        // sampled at the driver, before the DUT saw anything
  drive_bus(t);
endtask
```

```systemverilog
// ✅ sample what the DUT did with it — the completed burst observed at the outputs
covergroup cg_burst with function sample(bit [3:0] len, bit ok);
  cp_len: coverpoint len { bins l[] = {[1:15]}; }
endgroup
...
function void sb_complete(bus_txn obs);   // observed at the DUT output, after compare
  if (obs.matched) cg_burst.sample(obs.beats_seen, 1'b1);
endfunction
```

**Why dangerous:** stimulus coverage reaches 100% on a DUT that dropped every
transaction. Input-space coverage is worth collecting, but it answers "did I
generate it?" and must live in its own covergroup so it is never read as feature
evidence. **Source:** Mehta §26.19 ("Sample values within the DUT or at the outputs
of the DUT. Do not sample the stimulus applied to the inputs"). See
`sampling-and-selfcheck.md`.

## Coverage inside the monitor

Putting the covergroup in the monitor fuses data gathering with data analysis, so
the monitor cannot be reused without dragging this project's coverage model along.

```systemverilog
// ❌ the monitor both assembles transactions AND scores them
class bus_monitor extends uvm_monitor;
  covergroup bus_cg with function sample(bus_txn t); ... endgroup
  task run_phase(uvm_phase phase);
    forever begin
      collect(tr);
      bus_cg.sample(tr);     // analysis welded into the collector
      ap.write(tr);
    end
  endtask
endclass
```

```systemverilog
// ✅ monitor publishes; a subscriber downstream owns the coverage model
class bus_monitor extends uvm_monitor;         // gathers and publishes only
  task run_phase(uvm_phase phase);
    forever begin collect(tr); ap.write(tr); end
  endtask
endclass

class bus_cov extends uvm_subscriber #(bus_txn);
  covergroup bus_cg with function sample(bus_txn t); ... endgroup
  function void write(bus_txn t);
    if (cfg.coverage_enable) bus_cg.sample(t);
  endfunction
endclass
// env: mon.ap.connect(cov.analysis_export);
```

**Why dangerous:** the compiler accepts both, so nothing catches it until the reuse
attempt fails. It also puts the covergroup upstream of the scoreboard, where every
transaction is sampled pass or fail — the false-green tap point. **Source:** Mehta
§26.19 (separation of monitor/subscriber is "important for reuse"). See
`sampling-and-selfcheck.md` §Placement rules.

## illegal_bins as the error mechanism

Using `illegal_bins` to *report* a forbidden value makes the coverage model
double as a checker — and it only fires on cycles the covergroup happens to sample.

```systemverilog
// ❌ the check exists only when the covergroup samples; every iff/tap-point gap is a hole
covergroup cg_state with function sample(state_e s) ;
  cp_state: coverpoint s iff (!stall) {      // <-- the guard silently disables the "check"
    bins legal[] = {IDLE, RUN, DONE};
    illegal_bins bad = {RESERVED};
  }
endgroup
```

```systemverilog
// ✅ coverage measures; an assertion judges — evaluated every clock, with a waveform
covergroup cg_state with function sample(state_e s);
  cp_state: coverpoint s iff (!stall) {
    bins legal[]      = {IDLE, RUN, DONE};
    ignore_bins bad   = {RESERVED};        // not scored; not checked here either
  }
endgroup

a_state_legal: assert property (@(posedge clk) disable iff (!rst_n)
    state_q != RESERVED)
  else $error("FSM entered reserved encoding");
```

**Why dangerous:** it looks like a check and is priced like one in review, but its
sampling condition is a coverpoint's, not a checker's — so it can be disabled by an
`iff` guard, a filtered analysis port, or a `stop()` window without anyone noticing.
**Source:** Mehta §26.19 ("Do not use `illegal_bins` … Illegal values should be
trapped either using assertions or using the UVM report handler"). See
`bins-and-closure.md` for when the stopgap is still acceptable.

## Untethered goals

A coverpoint invented for a convenient signal that maps to no vPlan feature:
it reaches 100% and means nothing, while diluting the real closure metric.

```systemverilog
// ❌ no Feature_ID, no Link_to_Coverage — a number with no traceable meaning
covergroup cg_misc;
  cp_lsb: coverpoint counter[0];   // toggles every cycle -> trivially 100%
endgroup
```

```systemverilog
// ✅ [MSHR.ALLOC.WAY_SELECT.01]  Link_to_Coverage: mshrcov.mshr_alloc_cg.cp_way_select
covergroup mshr_alloc_cg with function sample(logic [1:0] way);
  cp_way_select: coverpoint way {   // one bin per allocatable way — traces to a feature
    bins way[] = {[0:3]};
  }
endgroup
```

**Why dangerous:** 100% on a coverpoint that traces to nothing is false
confidence; the name must derive verbatim from `Link_to_Coverage` so it
round-trips to the HVP `source=`. **Source:** planning-coverage-model §5
(untethered goal); Doulos.

## System-clock sampling

Sampling on the free-running clock floods the database with information-free
samples — most cycles nothing happened.

```systemverilog
// ❌ every posedge produces a sample even when the FSM did not move
covergroup cg_state @(posedge clk);
  cp_state: coverpoint fsm_state;
endgroup
```

```systemverilog
// ✅ sample only on the meaningful event (request actually accepted)
covergroup cg_state with function sample(state_e s);
  cp_state: coverpoint s;
endgroup
...
always @(posedge clk)
  if (req_valid && req_ready)     // meaningful event, not every cycle
    cg_state.sample(fsm_state);
```

**Why dangerous:** over-sampling inflates hit counts, hides which real events
occurred, and makes `at_least` thresholds meaningless. **Source:**
planning-coverage-model §5 (over-sample); Doulos. See
`sampling-and-selfcheck.md` for choosing the event.

## Over-cross

Crossing wide, un-reduced coverpoints produces a combinatorial blowup of
mostly-meaningless bins that never close.

```systemverilog
// ❌ 256 x 256 x 16 = 1,048,576 cross bins, almost all irrelevant
covergroup cg_cross;
  cp_addr: coverpoint addr;   // 8-bit
  cp_data: coverpoint data;   // 8-bit
  cp_len:  coverpoint len;    // 4-bit
  x_all: cross cp_addr, cp_data, cp_len;
endgroup
```

```systemverilog
// ✅ reduce each point to equivalence classes, then cross only the interacting ones
covergroup cg_cross;
  cp_region: coverpoint addr { bins lo = {[0:127]};  bins hi = {[128:255]}; }
  cp_len_cls: coverpoint len { bins single = {0};    bins burst = {[1:15]}; }
  x_region_burst: cross cp_region, cp_len_cls {
    ignore_bins lo_single = binsof(cp_region.lo) && binsof(cp_len_cls.single);
  }
endgroup
```

**Why dangerous:** million-bin crosses never close, drown the report, and
inflate the denominator so the real gaps vanish. **Source:** IEEE 1800-2017
§19.6.1 (`binsof`/`intersect`); CORE-V (one cross only where needed). See
`cross-coverage.md`.

## Vacuous assertions

An implication whose antecedent never fires passes *vacuously* — green, but it
proved nothing.

```systemverilog
// ❌ if 'grant' is never asserted in this test, the property passes without checking
property p_grant_onehot;
  @(posedge clk) grant |-> $onehot(grant);
endproperty
a_grant_onehot: assert property (p_grant_onehot);
```

```systemverilog
// ✅ pair every implication with a cover that its antecedent is actually reachable
a_grant_onehot: assert property (@(posedge clk) grant |-> $onehot(grant));
c_grant_fires:  cover  property (@(posedge clk) grant);   // must hit for the assert to mean anything
```

**Why dangerous:** a suite of vacuously-passing assertions is indistinguishable
from a suite that never ran — zero failures, zero real coverage. **Source:**
IEEE 1800-2017 §16 (assertions); Doulos. See `sva-essentials.md` (vacuity).

## Over-constraining assume

In formal, an `assume` that deletes legal input space makes the proof pass by
hiding the very corner the design must survive.

```systemverilog
// ❌ assumes the FIFO is never full, so overflow can never be exercised
am_never_full:  assume property (@(posedge clk) !fifo_full);
as_no_overflow: assert property (@(posedge clk) push |-> !overflow);
```

```systemverilog
// ✅ assume only the real protocol rule; leave 'full' reachable and cover it
am_no_push_when_full: assume property (@(posedge clk) fifo_full |-> !push);
as_no_overflow:       assert property (@(posedge clk) push |-> !overflow);
c_reaches_full:       cover  property (@(posedge clk) fifo_full);   // full must stay reachable
```

**Why dangerous:** over-constraint yields a "proven" property that is silent
about the stressed state — a false green in formal. **Source:** IEEE 1800-2017
§16.14 (`assume`); Doulos. See `formal-coverage.md` (over-constraint danger).

## auto_bin_max floods

A wide coverpoint with no explicit bins lets the tool auto-create up to
`auto_bin_max` (default **64**) bins: exact values get lumped together and
illegal values cannot be excluded.

```systemverilog
// ❌ 16-bit point, no bins: 65536 values bucketed into 64 auto-bins — which address hit? unknowable
covergroup cg_addr;
  cp_addr: coverpoint addr16;
endgroup
```

```systemverilog
// ✅ bins from the value space — corners, one representative per class, reserved excluded
covergroup cg_addr;
  cp_addr: coverpoint addr16 {
    bins zero = {16'h0000};
    bins low  = {[16'h0001:16'h00FF]};
    bins high = {[16'hFF00:16'hFFFE]};
    bins max  = {16'hFFFF};
    ignore_bins reserved = {[16'h8000:16'h8FFF]};   // not scored; the assert below judges it
  }
endgroup

a_addr_not_reserved: assert property (@(posedge clk) disable iff (!rst_n)
    addr_valid |-> !(addr16 inside {[16'h8000:16'h8FFF]}))
  else $error("access to reserved address window");
```

**Why dangerous:** auto-bins report 100% while telling you nothing about which
values mattered, and they silently swallow the reserved values you meant to
exclude — they land in an auto-bucket and score as covered.
**Source:** IEEE 1800-2017 §19 (`auto_bin_max`, default 64); Doulos
(coverage asymmetry). See `bins-and-closure.md`.
