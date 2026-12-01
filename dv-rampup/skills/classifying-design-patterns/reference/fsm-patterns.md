# FSM Design Patterns

Complete classification of finite state machine patterns found in RTL, with recognition criteria and verification implications.

## 1. Moore FSM

**Definition** (from Moore 1956): 6-tuple (S, s₀, Σ, Λ, δ, G) where output function G: S→Λ depends on state only.

**RTL signature**: Output assignments appear inside `case(state_r)` branches, NOT conditioned on input signals.
```systemverilog
case (state_r)
  IDLE:    busy_o = 1'b0;  // output depends only on state
  ACTIVE:  busy_o = 1'b1;
endcase
```

**Why Moore dominates hardware**: Outputs glitch-free by construction (state register filters input transients). Timing closure easier. Formal proofs simpler (state-only assertions).

**Variants**:
| Variant | RTL Pattern | Output Timing |
|---------|------------|---------------|
| Combinational Moore | `always_comb case(state_r)` | Same cycle as state change (may glitch) |
| Registered Moore | `always_ff: out_r <= out_n; assign out_o = out_r;` | 1 cycle after state change |
| Pipelined Moore | Separate pipeline register for outputs | N cycles after state change |

**Design intent and trade-offs**: Moore outputs are pure functions of the state register, so an input glitch mid-cycle cannot leak into an output — the state register is the single filter point. That is the whole deal: you pay one extra state (or one cycle of output latency) for every output that in a Mealy machine would have been free. The registered variant buys a full cycle of settle time for the output logic at the cost of 1-cycle latency on every output; the combinational variant keeps outputs same-cycle but reintroduces glitch risk on the output cone itself. Designers pick Moore whenever the output is a control signal that gates other logic (clock gates, enables), because a glitch there corrupts state rather than just data; pick combinational only for decoders whose consumers re-register anyway. The state-only property also makes reachability proofs trivial — formal tools enumerate states, not state×input combos.

**Reference implementation**: common_cells `cc_cdc_reset_ctrlr` — the initiator's `isolate_out`/`clear_out`/`clear_seq_phase` outputs are assigned per-state in each `case (initiator_state_q)` branch without input conditions (combinational Moore; state transitions alone read the `*_ack_i` inputs): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

## 2. Mealy FSM

**Definition**: Output function depends on state AND input: G: S×Σ→Λ.

**RTL signature**: Output assignments inside `case(state_r)` conditioned on `if(input)` or `case(input)`.
```systemverilog
case (state_r)
  IDLE: begin
    if (req_i) grant_o = 1'b1;
    else       grant_o = 1'b0;
  end
endcase
```

**Use cases**: Combinational decoders, arbiter grant signals, glue logic that cannot add latency.
**Risk**: Outputs can glitch when inputs change mid-cycle. Not suitable for clock-gating or async interfaces.

**Design intent and trade-offs**: A Mealy output answers "given where I am and what just arrived, respond now" — zero-cycle response, no extra states to encode input conditions. The cost is the classic Moore/Mealy bargain (Cummings, *State Machine Coding Styles for Synthesis*): the output cone now includes the input, so the output can glitch on input transitions mid-cycle and the combinational path from input→output is long, hurting timing closure. Mealy is the right call only when the output is consumed by a register at the other end (arbiter grant feeding a flop) and the latency of a Moore machine would stall a protocol. The frequency budget for Mealy outputs is the whole input→output path, not state→output.

**Reference implementation**: common_cells `cc_rr_arb_tree` — the grant is computed combinationally from the *current* request vector `req_i` plus the rotating priority register `rr_q` (`gnt_o[gnt_id]` asserted out of a combinational select tree), the textbook Mealy-shaped "state + live input → combinational output" form: https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

## 3. Two-Process FSM

**RTL signature**: Separate `always_ff` (state register) and `always_comb` (next-state + output logic).
```systemverilog
always_ff @(posedge clk) state_r <= state_n;
always_comb begin
  state_n = state_r;  // default: hold
  case (state_r)
    IDLE: if (start) state_n = PROC;
    ...
  endcase
end
```
**Benefit**: Clean separation of sequential and combinational logic. Industry standard.

**Design intent and trade-offs**: The comb block is a pure function (state, inputs) → (next state, outputs), which makes the FSM *testable as a combinational box*: every transition is an assignment on a per-branch path, defaults make the hold behavior explicit, and there is exactly one place where the state register updates. The register process is trivial (`state_r <= state_n` plus reset), so synthesis sees a clean timing arc: clk→state_q→(decode+inputs)→state_d. The trade-off against one-process: the next-state default must be written by hand (`state_n = state_r`), and a forgotten default in one branch silently becomes a latch — the price of clarity is discipline. Common_cells uses this style uniformly, with the register macro (`FF`/`FFARNC`) standing in for the explicit `always_ff`.

**Reference implementation**: common_cells `cc_cdc_reset_ctrlr` (initiator side) — a 9-state `always_comb` next-state block with default `state_d = state_q` and a single `FF(initiator_state_q, initiator_state_d, ...)` register process; same shape in `cc_stream_delay` (`always_comb` + `FFARNC(state_q, state_d, clr_i, Idle, ...)`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

## 4. One-Process FSM

**RTL signature**: Single `always_ff @(posedge clk)` containing both state transition and output logic.
```systemverilog
always_ff @(posedge clk) begin
  if (reset_i) state_r <= RESET;
  else case (state_r)
    IDLE: if (start) begin state_r <= PROC; done <= 1'b0; end
    PROC: begin state_r <= DONE; done <= 1'b1; end
  endcase
end
```
**Risk**: All outputs registered = 1-cycle output latency. Not always intended.

**Design intent and trade-offs**: One block, one clock edge, zero hand-written defaults — every output and the state transition update in the same `<=`, so there is no way to forget a next-state default and no separate decode to maintain. The catch: every output is registered, so a "combinational" output now takes one extra cycle — and that latency is invisible in the RTL unless the reader counts edges. Worse, mixing registered outputs with combinational ones forces the designer to split the block anyway, defeating the single-block purpose. One-process suits small, slow, latency-tolerant controllers where state count is low; it is rare in high-performance dataplane logic. Common_cells has no one-process FSM — the library is deliberately uniform two-process, which is itself the recommendation.

**Reference implementation**: none in common_cells (the library is uniformly two-process; e.g. `cc_stream_fork`'s control FSM is `always_comb` + `FFARNC`, never a merged `always_ff`). The one-process form appears in hand-written controllers; verify the cycle count of every output when reviewing one: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_fork.sv

## 5. State Encoding

| Encoding | Recognition | Gate Count | Speed | Power |
|----------|------------|------------|-------|-------|
| **Binary** | Sequential values (0,1,2,3...) | Lowest | Slow | Medium |
| **One-hot** | Powers of 2 (1,2,4,8...) | Higher | Fastest | Higher |
| **Gray** | Adjacent states differ by 1 bit | Medium | Medium | Lowest |
| **Explicit** | Assigned values with gaps | Variable | Variable | Variable |

**Detection from RTL**:
```systemverilog
// Binary
typedef enum logic [2:0] { RESET=0, INIT=1, READY=2, ... } state_e;
// One-hot
typedef enum logic [3:0] { IDLE=4'b0001, FETCH=4'b0010, ... } state_e;
```

**Design intent and trade-offs**: This is the classic Sunburst Design trade (Cliff Cummings, *Synthesizable Finite State Machine Design Techniques Using the New SystemVerilog 3.0 Enhancements*): encoding choice trades flip-flop count, decode speed, and switching power. **Binary** (sequential values) needs only ⌈log₂(N)⌉ flops and is the smallest, but the next-state logic must decode the full value — a wide binary compare per transition, slow when N is large. **One-hot** (one flop per state) inverts the trade: no decode at all — the current state *is* a wire you can use directly for gating, so transitions are a single `&`/`|` per edge and the FSM runs at the fastest possible clock; you pay N flops instead of log₂(N), and exactly one flop toggles per transition (good for power on *sparse* sequences — but a dense 0,1,2,3… sequence in one-hot toggles 2 flops every step, so one-hot is a speed choice, not a power choice). **Gray** (adjacent states differ in one bit) is for power: a multi-cycle sequential loop (idle→a→b→c→a→…) toggles exactly one bit per transition, minimizing switching on the state bus — but the decode logic is the most expensive of the three and only pays off when states are *visited in sequence*, not randomly. As Cummings states it: binary when area-constrained with few states, one-hot when the FSM is on a critical path, gray for low-power sequential loops; never leave it to the synthesizer's guess if the encoding matters to the verification plan (functional coverage of "reached each encoding" must match the chosen encoding). Illegal-encoding coverage (one-hot 2-hot states) is only meaningful for one-hot machines.

**Reference implementation**: binary — `cc_stream_delay` (`typedef enum logic [1:0] {Idle, Valid, Ready}`, 3 states in 2 bits) and `cc_cdc_reset_ctrlr` (`typedef enum logic[3:0]`, 9 states in 4 bits); gray — `cc_binary_to_gray` (`Width`; `z_o = a_i ^ (a_i >> 1)`) / `cc_gray_to_binary` (XOR prefix scan), the exact converters used by the CDC gray-pointer counters; one-hot building blocks — `cc_onehot_to_bin` (`OnehotWidth`, `BinWidth = $clog2`, asserts `$onehot0`) and `cc_onehot` (half-adder-tree `$onehot` check). Common_cells ships no one-hot-encoded FSM; its FSMs are binary, and its one-hot hardware is the encode/decode primitives: https://github.com/pulp-platform/common_cells/blob/master/src/cc_binary_to_gray.sv

## 6. Special FSM Patterns

### Default Recovery
```systemverilog
default: state_n = RESET;  // safe: recovers from bit-flip
```
**Trade-off**: Hides bugs. A bit-flip sends FSM to RESET silently — state machine appears to "just work" while silently dropping transactions.

**Design intent and trade-offs**: A recovering default is the SEU/bring-up safety net: with N states in M≥⌈log₂N⌉ flops there are 2^M−N *illegal* encodings, and reset only guarantees the legal start state — the first bit-flip or power-on glitch in the other encodings must not park the machine. Cummings (*State Machine Coding Styles for Synthesis*) recommends the explicit recovering default for exactly this reason. The trade-off is diagnosability: recovering to RESET silently abandons the transaction in flight, and in simulation the reset-maskable bug becomes invisible — which is why the honest engineering answer is recover AND flag (record the illegal state before returning, or fire an assertion). The alternative — no default (hanging) — trades the silent-drop for a deadlock that simulation does catch, but that silicon cannot.

**Reference implementation**: common_cells `cc_cdc_reset_ctrlr` — `default: initiator_state_d = ISOLATE;` (recovers to a safe isolating state, not the idle state); `cc_stream_fork` likewise `default: inp_state_d = READY;` in both its control FSMs: https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

### Hanging Default (BUG)
```systemverilog
default: state_n = state_r;  // BUG: stuck in illegal state forever
```

**Design intent and trade-offs**: An anti-pattern that defeats the intent of FSM safety design: an illegal encoding latches itself forever, so the machine silently stops servicing the protocol while every legal-behavior test passes (reset always starts legal; simulation never visits the extra encodings). There is no trade-off to justify this — a hold default is only safe when the encoding space is provably exhausted (e.g. a single-bit state). Lint flags the missing/default-less `case` structurally, but only formal reachability proves which encodings are genuinely dead; treat a hold default as a defect unless you can prove the encoding is complete.

**Reference implementation**: none — this is the anti-pattern; the correct counterpart is the recovering default in `cc_cdc_reset_ctrlr` (`default: initiator_state_d = ISOLATE;`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

### Counter-Based Sub-State
```systemverilog
READ_FULL: if (cnt < max-1) begin cnt_inc=1; state_n = READ_FULL; end
           else begin cnt_clr=1; state_n = READY; end
```
**This is NOT a separate FSM** — it extends one state with counter-controlled iteration.

**Design intent and trade-offs**: A counter loop inside a state replaces a chain of N dedicated states with 1 state + ⌈log₂N⌉ counter flops — area scales logarithmically instead of linearly, and the "visit each iteration" coverage problem collapses to "reach the bound". The trade-off: the FSM's *observable progress* is now hidden in the counter, so a stuck counter (enable never asserted, compare never true) looks like a live state to a state-coverage tool while the machine is actually wedged — coverpoints must sample `cnt == max-1` and `cnt_inc`, not just the state. The compare-and-clear pair is the loaded detail: the comparison `cnt < max-1` must agree with the wrap width of the counter (a `cnt == MAX` compare on a wrapping counter is the classic off-by-wrap defect).

**Reference implementation**: common_cells `cc_trip_counter` (`bound_i`/`q_o`/`trip_o`, self-clears via `clr_i || trip_o`) is the packaged form of the iteration-with-bound idiom; `cc_counter`/`cc_delta_counter` (`Width`, `StickyOverflow`) the generic counter behind it: https://github.com/pulp-platform/common_cells/blob/master/src/cc_trip_counter.sv

### Implied Reset Gap
Missing `if (reset_i)` in the sequential block → state_r starts unknown. FSM may never reach RESET.

**Design intent and trade-offs**: Every state flop needs a defined power-on value — reset is the contract that gives simulation an X-free start and silicon a defined bring-up. Skipping the reset branch (or resetting only some states of the machine) leaves `state_r` unknown: simulation propagates X into every output and coverage of the "after reset" phase is meaningless, while silicon powers up to an arbitrary encoding that the no-recovery FSM may never escape. The discipline fix is to make reset structural: a single register macro that always carries the reset value, so "did I reset every flop" is a code-review question, not a per-branch audit. Common_cells makes this the norm — every state register is an `FF`/`FFARNC` macro invocation with an explicit reset value.

**Reference implementation**: common_cells register macros `FF`/`FFARNC` carry the reset value at the call site, e.g. `FFARNC(inp_state_q, inp_state_d, clr_i, READY, clk_i, rst_ni)` in `cc_stream_fork` — the reset value is a required macro argument, so a state flop without a defined reset cannot be written: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_fork.sv

### One-Shot Pulsed Output
```systemverilog
// Output valid for exactly 1 cycle
LAST_CYCLE: begin state_n = IDLE; valid_o = 1'b1; end
IDLE:       valid_o = 1'b0;
```
**Verification**: Pulse catcher needed to observe. Functional coverage must sample on the exact cycle.

**Design intent and trade-offs**: A one-shot output is a Moore machine saying "this event happened exactly here, for one cycle" — the consumer contracts on sampling it in the transition cycle, so it must be a *level* into a flop at the consumer, never a gating signal sampled combinationally. The design choice is where to put the pulse: emit from the last state (1 cycle, unmissable only if the consumer watches that edge) vs. register it at the exit (safe for a consumer that samples late, but then it is no longer one-shot from the consumer's view). The verification consequence is built into the pattern: a pulse that is not sampled on its exact cycle is invisible, so sims need a pulse catcher and coverage must bin the precise cycle — a missing `|=> !pulse` check is how one-shot bugs escape.

**Reference implementation**: common_cells `cc_trip_counter` — `trip_o = last_o && en_i` with `last_o = (q_o == bound_i)`, a one-cycle pulse that self-clears through `clr_i || trip_o` (bound reached → pulse → clear → re-arm): https://github.com/pulp-platform/common_cells/blob/master/src/cc_trip_counter.sv
