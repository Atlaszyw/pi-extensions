# Debug & Assertion Patterns

Recognition of simulation-only assertions, compile-time parameter guards, and debug infrastructure in RTL.

## 1. translate_off Simulation Assertions

**Recognition**: `// synopsys translate_off` / `// synopsys translate_on` enclosing `assert(...)`.
**RTL**:
```systemverilog
// synopsys translate_off
always_ff @(negedge clk_i) begin
  if (~reset_i & w_v_i) begin
    assert (counter != MAX) else $error("overflow");
  end
end
// synopsys translate_on
```

**Key fact**: Synopsys tools (VCS, VC Formal) IGNORE translate_off blocks. These assertions are invisible to formal verification.
**If you want formal verification of these properties**: Write separate SVA outside translate_off.

**Verification implications**:
- Method=sim only (formal can't see them)
- Coverage: detect if these assertions ever fire in simulation
- Note: `negedge clk_i` in translate_off → assertion checks on opposite edge (after all posedge logic settles)

**Design intent and trade-offs**: These constructs exist because an assertion is pure verification overhead: in silicon it would be a $error call that can never fire, but if left in synthesis it forces the tool to elaborate the property logic (or choke on the non-synthesizable `assert`/`$error`), and any tool that *does* synthesize it adds area and timing risk for zero function. The intent of `translate_off` is therefore a *synthesis firewall*: the property is elaborated only by simulation, so it can reference simulation-only signals, $error, `negedge` sampling — whatever catches bugs — without any synthesis consequence. The trade-off is exactly the firewall's invisibility: the same pragma hides the property from formal tools (VCS Formal, VC Formal ignore translate_off), so a property written this way is verified by simulation only — and the `negedge clk_i` idiom (sample after the posedge logic has settled, avoiding assertion-of-glitch races) is itself a simulation-timing trick with no hardware counterpart. Modern practice favors *macro-based* firewalls (`ifndef SYNTHESIS` / `ASSERTS_OFF` guards) over tool-specific pragmas: same intent, portable across simulators and readable by formal flows.

**Reference implementation**: common_cells uses the macro-guarded form instead of `translate_off`: `include/common_cells/assertions.svh` defines `ASSERT`/`ASSERT_NEVER`/`ASSERT_KNOWN`/`ASSERT_STABLE`/`ASSERT_INIT`/`ASSERT_FINAL`/`COVER`, all expanded only under `INC_ASSERT`, which is gated by `ifndef ASSERTS_OFF` + `ifndef SYNTHESIS` + `ifndef XILINX_SIMULATOR` — the property is *textually absent* from synthesis elaboration, and failures route through `ASSERT_RPT` to `assert_rpt_pkg::assert_rpt` (under UVM) or plain `$error`: https://github.com/pulp-platform/common_cells/blob/master/include/common_cells/assertions.svh

## 2. Compile-Time Parameter Guards

**Recognition**: `$error("message")` or `$fatal` for illegal parameter combinations.
**RTL**:
```systemverilog
if (tag_sets_per_row_lp != 2)
  $error("Unsupported configuration: tag_sets_per_row must equal 2");
if (sets_p <= 1)
  $error("Direct-mapped caches not supported");
```

**These define the legal parameter space.** Any verification plan must test boundary configurations.
**Static check**: Method=static. No functional coverage needed (can't be "covered" — it's elaboration-time).

**Design intent and trade-offs**: A parameterized module's legal configuration space is a *contract with the integrator*: the code is written and verified for a subset of parameter values, and an illegal instantiation must fail loudly at elaboration instead of silently producing broken hardware (widths that go negative, depths that overflow, direct-mapped behavior the logic never implemented). The intent of the guard is to move that failure from "silicon doesn't work" to "elaboration stops with a message naming the offending parameter" — the cheapest possible point of failure. The trade-off is *how much of the space to guard*: guarding every combination is free at elaboration (the check is constant-folded) but the guard list itself is documentation that can rot — a guard for `tag_sets_per_row != 2` implies "we promise only 2 is supported", and widening the logic later without updating the guard is a silent contract violation. So the guard's real value is as a *pinned, executable specification of the supported parameter space*: boundary configurations (the guarded values themselves) are the highest-value verification targets, because they are the values the guard claims are illegal — a test that instantiates exactly the guarded values and *fails to see the $error* is a regression of the guard, not of the module.

**Reference implementation**: common_cells guards are parameter-space assertions and $fatal/$error: `cc_popcount` (`if (InputWidth < 1) $error("InputWidth must be larger or equal to 1.")`), `cc_ring_buffer` (`ASSERT_INIT(CheckDepthPow2, cc_pkg::is_power_of_2(Depth))` — the power-of-two requirement is asserted, not assumed), `cc_fifo` (`ASSERT_INIT(depth_0, Depth > 0, ...)`), `cc_rstgen_bypass` (`if (NumRegs < 1) $fatal(1, "At least one register is required.")`), `cc_stream_arbiter` (`$fatal(1, "Invalid value for parameter 'ArbMode'!")`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_ring_buffer.sv

## 3. Mutual Exclusion Assertion

**Recognition**: Check that at most 1 of N valid signals is asserted.
**RTL**:
```systemverilog
assert($countones({lru_v_a, lru_v_b, lru_v_c}) <= 1)
  else $error("Multiple LRU");
```

**Purpose**: Protocol invariant enforcement. Catches bugs where multiple sub-units drive the same output bus.

**Design intent and trade-offs**: A mutual-exclusion property asserts an *architectural invariant* that no single directed test can establish: across all interleavings of sub-unit behavior, at most one driver may own the shared bus — and the cost of violation is a bus collision that is almost never observable in simulation (the last scheduled driver wins silently, exactly as with multiple drivers in RTL). The intent is to convert a "should never happen" into an assertion that fires the first time the scheduling *accidentally* produces the collision. The trade-off is $countones cost and assertion-noise: $countones is a popcount tree (fine in simulation, and the property is sim-only anyway under the §1 firewall), and the `<= 1` form (at most one) is deliberately weaker than `== 1` (exactly one) because the zero case (nothing driving) is legal at the boundary — choosing the wrong bound is the pattern's own classic bug, and the `$onehot0`/`$countones <= 1` family maps to the `onehot0` SystemVerilog built-in.

**Reference implementation**: common_cells `cc_onehot_to_bin` — `ASSERT_FINAL(more_than_2_bits, $onehot0(onehot_i), "More than two bit set in the one-hot signal")` (the at-most-one-set property on the input one-hot); `cc_addr_decode_dync` — `ASSERT_FINAL(more_than_1_bit_set, $onehot0(matched_rules) || config_ongoing_i, ...)` (at most one matching address rule — the decode exclusivity invariant): https://github.com/pulp-platform/common_cells/blob/master/src/cc_onehot_to_bin.sv

## 4. Unused Signal Tie-Off

**Recognition**: `wire unused = &{signal1, signal2, ...};` or `wire unused = signal;`
**Purpose**: Prevent synthesis warnings for intentionally unused ports (e.g., debug IDs).

**Design intent and trade-offs**: An intentionally unused output is a *contracted* signal: the module promises the value is meaningless, and the tie-off exists to keep that promise from generating a warning storm that buries real warnings. The design intent is warning hygiene — an unused output (debug ID, monitoring port, informational count) that is left unconnected makes every synthesis/lint run report a spurious warning, and teams that drown in noise miss the real ones. The trade-off is the opposite failure: the tie-off is a *statement* that the signal will never be used, and the pattern's bug is exactly the one in the recognition line — `wire unused = &{...}` swallows a *bus* into a single bit through reduction-OR, so a future consumer who actually needs the value reads a collapsed version. The safest forms are either leaving the port open with a comment (the Verilog idiom `/* unused */` at the instantiation site) or tying off the *full* width. Verification: none needed — the tie-off is the verification of the "unused" contract itself, and the check is lint (does the module drive it correctly / does anything read a reduced copy).

**Reference implementation**: common_cells' idiom is the open-port comment at the instantiation site, not a reduction wire: `cc_edge_propagator` (`.ack_tx_o (/* unused */)`), `cc_stream_to_mem` (`.usage_o ( /* unused */ )`), `cc_rr_arb_tree` (`.empty_o ( /*unused*/ )`) — the port exists in the interface (it is contractually part of the module) but the instantiator marks it intentionally unconnected: https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

## 5. $error vs $warning vs $fatal

| Severity | Simulation Behavior | Synthesis |
|----------|-------------------|-----------|
| `$error` | Message + continue | Ignored (compile-time only at elaboration) |
| `$warning` | Message + continue | Ignored |
| `$fatal` | Message + terminate | Ignored (except elaboration-time) |

**Design intent and trade-offs**: The three severities are a *failure-classification protocol* for the verification toolchain, and the choice encodes how confident the design is that the condition is a bug. `$error` = "this is a real violation, but keep simulating so I can see the follow-on effects" (the workhorse for assertions — one failure should not hide the next). `$fatal` = "this condition makes further simulation meaningless" — reserved for elaboration-time configuration errors and mid-sim state corruption where continuing would produce garbage results and wasted debug time. `$warning` = "this is suspicious but might be legal" — the dangerous one, because warnings scroll past and become noise; a warning that fires in a passing regression is either a bug being ignored or an imprecise message, and both rot. The trade-off is signal-to-noise of the regression as a whole: too many warnings → real failures drown; too many fatals → one flake kills a long sim. The rule of thumb: fire `$fatal` at elaboration for parameter errors (they cannot be recovered by simulation), use `$error` for runtime invariants, and treat `$warning` as a defect in the assertion itself unless it names a condition the designers consciously chose not to fail on.

**Reference implementation**: common_cells' usage: `ASSERT_RPT` defaults to `$error` ("[ASSERT FAILED] ...") for runtime assertions (switched to `assert_rpt_pkg::assert_rpt` under UVM); `$fatal` for elaboration-time configuration: `cc_pkg` (`$fatal(1, "Division by zero!")` in `ceil_div`), `cc_stream_arbiter` (invalid `ArbMode`), `cc_stream_fifo_optimal_wrap` (impossible depth); `$warning` for legal-but-risky configurations: `cc_cdc_fifo_gray_clearable` (depth too small to hide synchronizer latency), `cc_mem_to_banks_detailed` (`NumBanks == 1`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_pkg.sv
