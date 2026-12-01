# Structural Design Patterns

Module-level structural patterns — template instantiation, generate constructs, conditional blocks, and output aggregation.

## 1. Template Segment Replication

**Recognition**: N identical module instances with different parameter overrides.
**Purpose**: Each instance handles a different data type (I$/D$/A$ cache segments) with different widths/associativity.
**RTL**:
```systemverilog
bp_cce_dir_segment #(.assoc_p(icache_assoc_p)) icache_segment (...);
bp_cce_dir_segment #(.assoc_p(dcache_assoc_p)) dcache_segment (...);
bp_cce_dir_segment #(.assoc_p(acache_assoc_p)) acache_segment (...);
```
**Design intent and trade-offs**: One parameterized module, instantiated once per configuration, is the core of parametric reuse: every instance shares one RTL body, so a fix or improvement lands in all variants at once and verification effort concentrates on the template rather than N copies. The trade-offs are the classic parameterization ones: every parameter multiplies the configuration space (each instance is a separate design to verify and a separate synthesis corner), and the common RTL must express all variants, so the template is only as simple as its most complex instance — over-parameterizing a shared template drags the simple variants through the complex one's logic. Replicating by hand instead buys per-variant simplicity at the cost of N bodies that drift apart.
**Reference implementation**: common_cells `cc_cdc_fifo_gray` instantiates its `_src`/`_dst` submodules (`cc_cdc_fifo_gray_src_data`, `_src_ptr`, `_dst_ptr`, `_dst_data`) from one wrapper, each configured by the same `data_t`/`LogDepth`/`SyncStages`: https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_fifo_gray.sv

## 2. Generate-For Array Instantiation

**Recognition**: `for (genvar i = 0; i < N; i++) begin : label` wrapping instance(s) or logic.
**Uses**: Wiring arrays, parallel computation lanes, interleave loops, one-hot conversion per tag set.
**Design intent and trade-offs**: Generate-for makes the instance count a compile-time expression of a parameter, so one source describes any lane count, any set count, any width — the design stays parametric while the elaborated netlist is fully flat and synthesizable. The costs: loop bodies must be instantiation-shaped (no data-dependent behavior; `genvar` is elaboration-time), every loop variable becomes part of a hierarchical name (`gen[i].enc`), which complicates waveform navigation and cross-references, and unrolling depth is fixed at elaboration so a "too big" parameter bloats the netlist with no runtime escape. Against template replication: generate-for is the systematic way to do replication when the count is parametric, at the price of one extra level of hierarchy and less readable per-instance config.
**Reference implementation**: common_cells `cc_rr_arb_tree` (`NumIn`) — the arbitration tree is built with recursive generate-for stages, one cell level per tree depth: https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv
```systemverilog
for (genvar i = 0; i < tag_sets_per_row_p; i++) begin : gen
  bsg_encode_one_hot #(.width_p(assoc_p)) enc (...);
end
```

## 3. Generate-If Conditional Block

**Recognition**: `if (PARAM > 0) begin : block_name` for optional sub-modules.
**Else-block**: Hardwires outputs to safe defaults:
```systemverilog
if (num_lce_p > 1) begin : dcache
  bp_cce_dir_segment #(...) seg (...);
end else begin
  always_comb begin
    dcache_busy = '0;
    dcache_sharers_v = 1'b1;  // CRITICAL: don't block AND-tree
    dcache_sharers_hits = '0;
  end
end
```
**Key rule**: `sharers_v_o` must be `1'b1` in else-block (AND-tree barrier). `busy_o` must be `1'b0` (OR-tree). `sharers_hits/ways/states` must be `'0`/`e_COH_I` (safe defaults).
**Design intent and trade-offs**: Generate-if lets one source serve multiple configurations by *omitting* hardware when a parameter makes it unnecessary — the disabled block costs nothing in area or timing because synthesis never sees it. The catch is that the module's interface must still exist, and every output of an absent block needs a safe driver (the else-block): that default is where the design's aggregation contract lives (busy=0 so OR-trees don't stall, sharers_valid=1 so AND-trees don't hang — see Pattern 4), and a wrong default is a config-only bug that escapes any test that runs the non-degenerate configuration. Against always instantiating: generate-if is strictly cheaper in area for optional blocks, but it multiplies the configuration space the same way every parameter does.
**Reference implementation**: common_cells `cc_fifo` (`Depth`, `FallThrough`, `data_t`) — `if (Depth == 0) begin : gen_pass_through` elaborates a zero-register wire (empty_o = ~push_i, full_o = ~pop_i) instead of the full FIFO storage: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 4. Output Aggregation Patterns

### OR-Tree
**RTL**: `assign busy_o = busy_a | busy_b | busy_c;`
**Semantics**: Busy if ANY segment is busy.

### AND-Tree (Completion Barrier)
**RTL**: `assign valid_o = valid_a & valid_b & valid_c;`
**Semantics**: Valid only when ALL segments are done.
**Rule**: Missing segments drive `1'b1`.

### Priority Mux Cascade
**RTL**: `out = a_v ? a : b_v ? b : c_v ? c : '0;`
**Semantics**: At most one valid source expected. First valid wins.

### Interleave Mux
**RTL**: `for (int i=0; i<N; i++) begin out[2*i]=a[i]; out[2*i+1]=b[i]; end`
**Semantics**: Deterministic LCE ordering: even index = I$, odd index = D$.

**Design intent and trade-offs**: Aggregation maps N sub-module outputs onto one interface, and the choice of tree encodes the semantic: OR says "any", AND says "all" (the completion barrier — gated by the slowest), priority-mux says "exactly one, first wins", interleave says "fixed lane ordering". The trees are nearly free in logic, so the design effort is the *defaulting contract*: an absent/disabled segment must drive the identity element of its tree (0 for OR/busy, 1 for AND/valid, 0 for mux fallthrough), or the aggregation misbehaves only in the disabled configuration. The deeper trade-off is fan-in: wide OR/AND/mux trees grow delay logarithmically and are usually fine, but a priority cascade is a serial chain — N sources add N levels of mux delay, so wide cascades are replaced by encoded priority encoders/trees. Interleave is the one aggregation that is not about validity at all: it fixes addressing, so its correctness is an indexing contract, not a gating one.
**Reference implementation**: common_cells `cc_stream_join` (`NumInp`) is the AND-tree barrier over streams; `cc_stream_arbiter` (`ArbMode = ARB_PRIO`) is the priority cascade; `cc_rr_arb_tree` (`NumIn`) is the tree-structured (Log N) OR+select aggregation: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_join.sv

## 5. Zero-Driver for Absent Segments

**Recognition**: `always_comb` block in else-branch of generate-if.
**Must drive**: All outputs to safe values. Busy=0 (don't stall). Sharers_v=1 (don't block AND). Hits/Ways/States=0 (no false hits). LRU_v=0 (no false LRU).
**Design intent and trade-offs**: This is the *implementation* of the defaulting contract from Patterns 3 and 4: an absent segment is replaced by a constant driver, not by nothing — because an undriven (floating) or wrongly-driven output would poison the aggregation tree above it. The values are not arbitrary "zeros": each is chosen to be the identity or null element of the consumer (busy=0 keeps OR-trees and stall logic inert; sharers_valid=1 keeps AND-trees unblocked; hits/ways/states=0 produce no false positives; LRU=0 steals nothing). The pattern is pure safety logic — it costs nothing in area (constants collapse in synthesis) — but it is exactly where a config-only bug hides, because every test that runs the full configuration passes while the degenerate configuration hangs on a `0` where a `1` belonged. Verification must deliberately exercise the degenerate parameter set.
**Reference implementation**: common_cells `cc_fifo`'s `gen_pass_through` for `Depth == 0` is the zero-storage degenerate case, driving `empty_o = ~push_i`/`full_o = ~pop_i` so the absent storage still presents a valid FIFO interface: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 6. Parameter Degeneracy

**Recognition**: A parameter set to an extreme value that collapses the logic (depth 0, width 1, one entry, zero credits) — the module must still elaborate and behave.
**Design intent and trade-offs**: Parameterized modules must remain correct at the edges of their parameter space, because configurations at the degenerate end (a 0-entry FIFO, a 1-input arbiter, a 1-deep shift register) are what early bring-up and test harnesses instantiate, and they are also legal product configs. The design intent is to make degeneracy *explicit*: special-case it in the RTL (a dedicated generate branch) rather than letting the general logic produce wrong-but-synthesizable results — a 0-deep FIFO cannot be a FIFO, a 1-input arbiter needs no arbiter, a 0-credit counter must read "empty" forever. Trade-off: every degenerate branch is extra RTL that must be verified (and it is the branch most likely to be wrong, since it is rarely exercised), versus the alternative of asserting illegal parameters (a `$fatal` on invalid configs), which moves the problem from RTL to the integration layer.
**Reference implementation**: common_cells `cc_fifo` (`Depth = 0` → `gen_pass_through`), `cc_credit_counter` (`NumCredits = 0` → `InitNumCredits = '0`, permanent-empty semantics), `cc_rr_arb_tree` (`NumIn = 1` → pass-through selection): https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv
