# Pipeline Design Patterns

Classification of pipeline structures in RTL — from simple retiming chains to complex iterative multi-cycle engines.

## 1. Simple Pipeline (Retiming)

**Recognition**: Chain of registers with only combinational pass-through (wire rename, mux) between them.
**Latency**: N cycles for N registers.
**Throughput**: 1 per cycle (fully pipelined — new input every cycle).
**RTL**: `data_q1 <= data_i; data_q2 <= data_q1; assign data_o = data_q2;`
**Design intent and trade-offs**: Registers between stages buy frequency — the critical path is bounded by the slowest stage, not the whole datapath — at the cost of latency (one cycle per stage) and area (a register per stage per bit). Pipeline depth is a frequency/latency trade: deeper stages on a balanced critical path pay latency the throughput amortizes; the balance point is where every stage's combinational depth is similar (see ZipCPU's "Why does a pipeline need to be balanced" and Wikipedia's Pipeline stage-balancing). A chain that is too deep wastes area and latency; too shallow leaves one stage dominating the clock period. This simple form assumes the input rate is always exactly 1 per cycle — as soon as the source can stall, the pipeline needs valid/ready (Pattern 2).
**Reference implementation**: common_cells `cc_shift_register` (`data_t`, `Depth`) — a k-deep register chain with data entering each cycle; the streaming form with a fixed latency is `cc_stream_delay` (`FixedDelay`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_shift_register.sv

## 2. Stalled Pipeline (Valid-Ready)

**Recognition**: Each stage has `valid`/`ready` handshake. Registers enable gated by downstream ready.
**Stall propagation**: Downstream `ready=0` → all upstream stages stall.
**Skid buffer variant**: Last stage can accept 1 more beat when output stalled (2-entry deep). Absorbs 1 cycle of backpressure.
**Design intent and trade-offs**: Adding valid/ready to every stage makes the pipeline tolerate arbitrary input and output stalls without losing data — the throughput becomes "1 per cycle *when both neighbors are ready*", and backpressure propagates cleanly up the chain. The cost is per-stage handshake logic (an enable gate per register, ready logic per stage) and a subtle throughput loss: when ready and valid arrive in different cycles, a stage wastes a cycle unless it can buffer one beat ahead (the skid buffer / fall-through register variant, which decouples the output stage from the input stage for one cycle of mismatch). Against a fully combinational ready chain: each registered stage re-times the ready path, so deep pipelines stay fast at the price of latency.
**Reference implementation**: common_cells `cc_stream_register` is the canonical stalled stage (`valid_o`/`ready_i` handshake, `ready_o = ready_i | ~valid_o`); the skid-buffer variant is `cc_spill_register` (with `Bypass` option) — exactly the "absorb one beat" buffer: https://github.com/pulp-platform/common_cells/blob/master/src/cc_spill_register.sv

**RTL**:
```systemverilog
wire stage_en = ready_down || ~valid;
always_ff @(posedge clk)
  if (stage_en) valid <= valid_in;
```

## 3. Iterative Multi-Cycle

**Recognition**: FSM loops in a state with counter increment until termination condition.
**Latency**: Variable (parameterized: `rows_per_set_lp` cycles).
**Throughput**: 1 per N cycles (no pipelining of iterations).
**RTL signature**:
```systemverilog
READ_FULL: if (cnt < max-1) begin cnt_inc=1; state_n = READ_FULL; end
           else begin cnt_clr=1; state_n = READY; end
```
**Design intent and trade-offs**: When an operation is repeated N times over shared state (a cache miss walk, a serial loop) or the datapath is too big to replicate, the FSM reuses one hardware instance across cycles — massive area saving versus N parallel copies, at the cost of throughput (1 result per N cycles, not 1 per cycle) and variable latency. The iteration count is a parameter, so timing depends on data. Iteration pays off when N is small or the loop is rare; when the loop dominates performance, pipelining the iterations or unrolling (N copies) wins. The hard parts are correctness ones: the boundary condition (`cnt < N` vs `cnt < N-1`), guaranteeing termination (bounded counter, unconditional increment), and the last iteration's partial data.
**Reference implementation**: common_cells `cc_trip_counter` (`Width`, `delta_i`, `bound_i`, `trip_o`/`last_o`) is the loop-termination counter — accumulate to `bound_i`, fire `trip_o`, self-clear; the FSM around it is user RTL: https://github.com/pulp-platform/common_cells/blob/master/src/cc_trip_counter.sv

**Key verification points**:
- Counter off-by-one: `cnt < N` vs `cnt < N-1`
- Termination guaranteed? (counter bounded, increment unconditional)
- Last iteration partial handling (odd number of elements)

## 4. Pre-Fetch / Pre-Computation

**Recognition**: Next-cycle's value computed in current cycle, stored in `_n` register.
**Purpose**: Reduces critical path. Address computation can take full cycle instead of needing to meet setup in current cycle.
**RTL**: `addr_n = addr + offset;` (computed NOW, used NEXT cycle via `addr_r <= addr_n`)
**Design intent and trade-offs**: Moving a computation one cycle earlier splits a long combinational path across a register boundary, which is the cheapest retiming that exists — no extra registers on the data path, just a "next state" register. The cost is a cycle of added latency on the dependent operation and register/area for the `_n` value, plus the mental model that `*_n` is *not* a pipeline stage; it is the current cycle's future value. Pre-fetching too eagerly wastes area (values computed and never used) and can create pointless speculation; its real limit is when the pre-computed value depends on the very data it would accelerate (a loop-carried dependency), at which point the path cannot be split this way.
**Reference implementation**: common_cells has no dedicated pre-fetch module — the pattern is embedded in stateful modules' next-state logic, e.g. `cc_fifo`'s `read_pointer_n`/`write_pointer_n`/`status_cnt_n` computed combinationally and registered for use next cycle: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 5. Feed-Forward (Bypass)

**Recognition**: Data from later pipeline stage bypassed directly to earlier stage input.
**Hazard**: RAW (Read-After-Write) — earlier stage needs result that hasn't been written yet.
**RTL**: `data_early = bypass_en ? data_late : data_normal;`
**Design intent and trade-offs**: A bypass short-circuits the pipeline so a consumer doesn't wait for a result to traverse the remaining stages and write back — it restores 1-per-cycle throughput across dependent operations at the cost of a mux per bypassed path, mux inputs on the critical path, and compare logic (bypass_en detection). The alternative is stalling (insert bubbles) which is cheaper in hardware but costs throughput exactly when dependencies are common — so bypasses pay off on dependency-heavy streams and stall is right on dependency-rare ones. Every additional bypass stage adds a mux level to the fan-in, so pipelines cap bypass depth at the point where the mux delay eats the cycle saved.
**Reference implementation**: common_cells `cc_fall_through_register` — a depth-1 fall-through FIFO (`FallThrough = 1'b1`) that forwards input data to the output combinationally when the output is ready, the same "don't wait a cycle, forward now" semantics as a bypass; `cc_fifo` with `FallThrough = 1'b1` generalizes it: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fall_through_register.sv

## 6. Structural Hazard

**Recognition**: Two operations compete for the same hardware resource.
**Common causes**:
- 1RW SRAM: one port, read OR write per cycle (not both)
- Single ALU: one operation per cycle
- Shared bus: multiple masters, one can transmit at a time

**RTL signature**: FSM-gated access. `busy_o` asserted while resource is occupied.
**Pipeline effect**: Throughput = 1 per (hazard_duration) cycles.
**Design intent and trade-offs**: Sharing a scarce resource (port, ALU, bus) saves area but serializes otherwise-parallel work, turning a clean 1-per-cycle pipeline into a bursty one: throughput = 1 per hazard duration, and the scheduling of who wins each cycle is the design decision (fixed priority, round-robin, FSM-gated access). Mitigations are the classic area/throughput dial: replicate the resource (2RW SRAM, dual ALU), widen the access (split read and write ports), or restructure so conflicts are rare (banking, interleaving). The pattern's danger in verification: the arbitration FSM is where lost-update and starvation bugs live, and the "busy" gating must be exact or a consumer captures data mid-hazard.
**Reference implementation**: common_cells `cc_stream_arbiter` (`NumInp`, `ArbMode = ARB_RR`/`ARB_PRIO`) — N requesters sharing one output stream is a structural-hazard resource, and the arbiter is the scheduler; `cc_rr_arb_tree` (`NumIn`) is the scalable tree form: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_arbiter.sv

## 7. Accumulation Pipeline

**Recognition**: Results from multiple iterations accumulated into a wider register array.
**RTL signature**:
```systemverilog
for (int j = 0; j < N; j++)
  accum_n[(cnt<<1)+j] = result[j];  // indexed by iteration counter
```
**Design intent and trade-offs**: Iterations write into a growing array, so the resource cost is an accumulator register per partial result (widened to hold the sum's range) and the logic is an add per iteration. The throughput gain is that accumulation is pipelinable: each iteration adds one partial and the chain can accept one partial per cycle. The costs are arithmetic (adder width grows with log2(iterations) or worse), index arithmetic (the `(cnt<<1)+j` indexing is where off-by-one and overflow bugs hide), and the fact that a serial dependency between iterations (loop-carried) cannot be pipelined — the accumulation tree must be rebalanced instead. Against an array of parallel accumulators: N accumulators trade N adders and N register arrays for 1-per-cycle throughput on all N lanes simultaneously.
**Reference implementation**: common_cells `cc_delta_counter` (`Width`, `delta_i`, `d_i`, `down_i`, `en_i`/`load_i`/`clr_i`, `StickyOverflow`) — an up/down counter with variable delta: direction is one-hot (`down_i`; up is the default — there is no `up_i` port), the accumulator is unsigned (`logic [Width:0]`, MSB is the transient overflow flag), and `overflow_o` flags the carry-out MSB (or a sticky overflow flag when `StickyOverflow = 1'b1`), the arithmetic core of accumulation patterns: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

**Verification**: Index computation correctness (shift+add for power-of-2 stride). Overflow of index range.

## 8. AND-Tree Completion Barrier

**Recognition**: `assign combined_valid = valid_a & valid_b & valid_c;`
**Purpose**: Cross-segment synchronization — all segments must finish before output.
**Rule**: Disabled segments must drive `valid=1'b1` (not `1'b0`) so they don't block the AND.
**Design intent and trade-offs**: The barrier waits on the *slowest* participant: output asserts only when every input does, so it is exactly the "all done" signal for a fan-out of parallel workers. Trade-off: the AND delays the output by the worst-case segment, and a dead (disabled) segment must drive `1'b1` or it blocks the barrier forever — which is why the identity element (1) is the safe default, the same defaulting rule as structural Pattern 5. Latency and area are trivial (one gate tree); the design effort is entirely in the defaulting contract, because an AND-tree whose disabled inputs drive `0` is a hung design that passes simulation until the disable case is exercised. Alternatives: an OR-tree signals "any done" (different semantics, same gate cost), and a counter-based barrier counts completions instead of AND-ing valids — needed when completion is a bus event rather than a valid wire.
**Reference implementation**: common_cells `cc_stream_join` (`NumInp`) — the stream-form completion barrier: output valid only when *all* `NumInp` input streams are valid and ready, holding the handshake until the slowest arrives: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_join.sv
