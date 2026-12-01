# Handshake & Flow Control Patterns

Complete taxonomy of data transfer handshake mechanisms found in RTL.

## 1. Valid-Only (No Ready / Fire-and-Forget)

**Recognition**: Input `valid` signal with NO corresponding `ready` output.
**Transfer**: Data transferred when `valid_i == 1` at clock edge.
**Backpressure**: None at this interface. Upstream must avoid asserting valid when module is busy.
**Design intent and trade-offs**: The cheapest possible consumer interface — one wire, no return path, no state. It is correct only when the upstream *knows* the consumer can accept every cycle (guaranteed latency, rate-limited source, or lossy-by-design semantics). The moment acceptance can be refused, valid-only either drops data or requires an out-of-band busy check, which reintroduces the timing coupling it saved. Against valid-ready: valid-only saves the ready wire and its gating logic but gives the consumer zero control over its own input rate.
**Reference implementation**: common_cells `cc_lossy_valid_to_stream` (`DataWidth`/`data_t`) — its name says it: a valid-only input whose pending-transaction counter drives `busy_o`, and data is dropped when no buffer slot is free: https://github.com/pulp-platform/common_cells/blob/master/src/cc_lossy_valid_to_stream.sv

**RTL pattern**:
```systemverilog
READY: if (r_v_i) begin  // only checked when FSM is in READY
  capture <= data_i;
  state_n = BUSY;
end
assign busy_o = (state_r != READY);  // implicit backpressure
```

## 2. Busy-Gated Valid

**Recognition**: Module provides `busy_o`. No explicit `ready`. Upstream checks `busy_o` before asserting `valid_i`.
**vs valid-ready**: `busy` and `valid` are NOT a handshake pair. `busy` is state-driven, `valid` is upstream's choice.
**Risk**: Upstream ignores `busy`, asserts `valid` anyway → data consumed at wrong time.
**Design intent and trade-offs**: `busy_o` is a *status flag*, not a handshake — it tells the upstream "I am occupied", and correct operation depends on the upstream sampling it in time. This is one wire cheaper than valid-ready and lets the module internally decide when it is busy (e.g. a multi-cycle operation) without exposing a ready protocol. The catch: it is not composable. There is no way to build a chain of busy-gated modules without the upstream replicating the busy logic, and a timing race exists if busy changes combinationally in the same cycle the upstream samples. Prefer valid-ready wherever modules connect in a chain; keep busy-gated only at top-level control boundaries.
**Reference implementation**: common_cells `cc_lossy_valid_to_stream` — `assign busy_o = pending_tx_counter_q != 0` is the canonical busy flag (module accepts while not busy, drops otherwise): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lossy_valid_to_stream.sv

## 3. Valid-Ready (Full Handshake)

**Recognition**: Both `valid` (producer→consumer) and `ready` (consumer→producer) signals.
**Transfer**: `valid && ready` at same clock edge.
**Design intent and trade-offs**: Ready/valid decouples producer and consumer — either side can wait arbitrarily without data loss, which is what makes it the universal on-chip streaming protocol. Cost: one extra wire per direction plus the gating logic on both sides; worst-case throughput falls to one transfer per two cycles if ready and valid arrive in different cycles unless a skid buffer / fall-through register is added. Against credit-based: valid-ready needs no counter state and handles flow automatically, but credit flow keeps the producer's valid independent of the consumer's combinational ready path — shorter critical path. Against busy-gated: valid-ready composes — a chain of valid-ready stages backpressures all the way upstream, which busy flags cannot do.
**Reference implementation**: common_cells `cc_stream_register` (the canonical valid-ready register, 39 lines — minimal version): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_register.sv

**AXI rules**:
- `valid` MUST be independent of `ready` (can assert without waiting)
- `ready` CAN depend on `valid` (combinational gating allowed)
- Once `valid` asserts, must remain until handshake completes
- `ready` can assert before `valid` (pipeline optimization)

## 4. One-Shot Output (Pulsed Valid)

**Recognition**: Output `valid` is asserted for exactly 1 cycle.
**RTL**: `valid_n = 1'b1` on last cycle, `valid_n = 1'b0` otherwise.
**Design intent and trade-offs**: A pulse packs "a single event happened" into one wire and one cycle — no level to maintain, no enable handshake, no state the receiver must track between transfers. It is the natural encoding for commands, completion events, and edges. The cost is on the receiver: it must capture the pulse in that exact cycle (edge detector / pulse catcher) or the event is lost; there is no in-band retry or acknowledgement. Also, a pulse stream cannot be backpressured — if the consumer may be busy, use a level/valid-ready pair instead.
**Reference implementation**: common_cells `cc_edge_detect` (`re_o`/`fe_o` one-cycle pulses on rising/falling edges of `d_i`, built on `cc_sync_wedge`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_edge_detect.sv

**Consumer requirement**: Must capture valid in that exact cycle (edge detector / pulse catcher).
**Verification**: Functional coverage must sample on the exact valid cycle.

## 5. Comb-Gated Output

**Recognition**: Output valid = combinational function of registered signals.
**RTL**: `assign data_v_o = data_v_r & enable_r;`
**Timing**: Valid 1 cycle after `enable_r` asserts. Glitch-free (gate follows register timing).
**Design intent and trade-offs**: Generating the valid combinationally from *registered* inputs saves a pipeline stage (no extra valid register, one cycle less latency) while staying glitch-free, because all inputs to the gate settle long before the sampling edge. This is exactly how handshake signals are built in practice. The trap: as soon as any input to the gate is itself combinational (a chain of two comb-gated outputs), glitches become possible and the path grows, undoing the timing benefit. The rule of thumb: comb-gating is free for the first hop from a register, and costs you a stage-boundary the moment it feeds another combinational gate.
**Reference implementation**: common_cells `cc_stream_register` — its combinational handshake logic `ready_o = ready_i | ~valid_o` is the pattern: a handshake output derived purely from registers, glitch-free by construction: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_register.sv

## 6. Credit-Based Flow Control

**Recognition**: Counter tracks available buffer slots. Decrement on send, increment on credit return.
**RTL**: `credit_cnt <= credit_cnt - send + credit_return;`
**Stall condition**: `credit_cnt == 0` → upstream stalls.
**Deadlock**: Consumer must eventually return credits. Circular credit dependency → deadlock.
**Design intent and trade-offs**: Credits replace the consumer's ready wire with a local counter: the producer asserts valid whenever it has credits, completely independent of the consumer's combinational ready path — the critical path shrinks to "counter nonzero", which matters for long links and high fan-out. The counter state encodes in-flight transfers, so the producer may pipeline arbitrarily ahead, bounded by the credit budget. Costs: credit initialization and return protocol (the consumer must return credits even when it consumes out-of-order or drops data), a counter per link, and deadlock risk if credits are never returned. Against valid-ready: credit flow can't be stalled by a slow ready computation, but it cannot do *conditional* backpressure the way a ready signal can.
**Reference implementation**: common_cells `cc_credit_counter` (`NumCredits`, `InitCreditEmpty`, `credit_give_i`/`credit_take_i`, `credit_left_o`/`credit_crit_o`/`credit_full_o`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_credit_counter.sv

## 7. Read-Over-Write Priority

**Recognition**: `if (r_v_i)` checked before `else if (w_v_i)` in case statement.
**RTL**: Read wins when both asserted simultaneously.
**Design intent and trade-offs**: When two operations compete for one resource (a single SRAM port, a register file, a shared interface) and only one can be granted per cycle, a fixed priority encodes the dataflow semantic: reads of in-flight data must not be deferred behind writes, or the write may clobber the value the read was supposed to get. Priority order is therefore not arbitrary — it must match the protocol (e.g. reads beat writes, control beats data, retire beats fetch). The cost is starvation: the lower-priority operation waits whenever the higher one is active, so the priority must be chosen so the loser's latency budget still holds; otherwise a round-robin scheme (`FairArb=1'b1`) trades determinism for fairness.
**Reference implementation**: common_cells `cc_stream_arbiter` with `ArbMode = ARB_PRIO` (fixed priority, first-valid-wins semantics), or `cc_rr_arb_tree` with `FairArb = 1'b0` (blind rotation: the priority state is advanced by one on every grant without regard to which inputs actually have requests, so with sparse request patterns the priority can sit on an inactive input and throughput is distributed unfairly): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

**RTL**: Read wins when both asserted simultaneously.
```systemverilog
READY: if (r_v_i) begin ... end      // checked first → wins
       else if (w_v_i) begin ... end  // only if r_v_i=0
```

## 8. Fixed-Latency Interface

**Recognition**: No handshake signals. Input → N cycles → output. Upstream must know N.
**Throughput**: 1 per cycle (pipelined) or 1 per N cycles (blocking).
**Example**: SRAM read: address → 1 cycle → data. Pipeline: valid_i → 3 cycles → valid_o.
**Design intent and trade-offs**: When both sides know the latency exactly (SRAM access, a fixed-depth register pipeline, a converter with known delay), handshake signals are pure overhead — the consumer just counts cycles. This gives the shortest latency and smallest area per transfer and the highest possible throughput (one per cycle). The contract is implicit, which is the weakness: if the producer ever stalls (variable latency), the consumer misaligns silently — there is no in-band error, so fixed latency requires either a guaranteed-constant source or a wrapper that converts stalls into a handshake at the boundary.
**Reference implementation**: common_cells `cc_stream_delay` (`FixedDelay`, `payload_t`) — a fixed-latency register chain with a valid/ready wrapper; the pure-register form is `cc_shift_register` (`data_t`, `Depth`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_delay.sv
