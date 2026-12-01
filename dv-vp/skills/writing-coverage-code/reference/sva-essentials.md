# SVA Essentials (IEEE 1800-2017 §16)

The language layer under the assertion patterns. Where [sva-patterns-cookbook.md](sva-patterns-cookbook.md) gives copy-ready properties per archetype and [formal-coverage.md](formal-coverage.md) covers `assume`/`cover`/liveness for formal, this file explains the *constructs* those patterns are built from, so a fill agent can adapt them to real RTL without inventing illegal syntax.

All examples use real digital-design signals — valid/ready handshakes, FIFO `full_o`/`empty_o`, FSM `state_q` — and the house reset guard `disable iff (!rst_ni)`. Every `assert` shown assumes a paired `cover` exists (see the last section — an unexercised assertion is a silent false green).

## Concurrent vs immediate

Two distinct assertion kinds; do not confuse them.

- **Immediate** (`assert (expr);`) is a *procedural* statement inside `always`/`initial`/task. It tests `expr` exactly like an `if`, at the moment control reaches it, using the *current* variable values (no clock, no sampling). Use it for combinational sanity inside a process.
- **Concurrent** (`assert property (@(clk) ...)`) is *clocked*. It samples its operands in the Preponed region (the stable end-of-previous-timestep values) and evaluates in the Observed region. This sampled-value semantics is exactly why `$past`, `$rose`, and edge logic behave glitch-free. Place concurrent assertions at module/interface scope (or bind them in — see [sva-patterns-cookbook.md](sva-patterns-cookbook.md)).

```systemverilog
// IMMEDIATE — procedural, current values, fires when the statement executes
always_ff @(posedge clk_i) begin
  if (wr_en_i)
    a_imm_no_wr_full: assert (!full_o)
      else $error("write issued while FIFO full");
end

// CONCURRENT — clocked, sampled values, lives at module scope
a_no_wr_full: assert property (@(posedge clk_i) disable iff (!rst_ni)
    wr_en_i |-> !full_o)
  else $error("write issued while FIFO full");
```

Prefer concurrent assertions for protocol/temporal contracts; reserve immediate ones for single-cycle procedural checks. A deferred immediate form (`assert #0` / `assert final`) reports at the end of the time step to avoid glitch false-fires on combinational nets.

*Source: IEEE 1800-2017 §16 (subclauses "Immediate assertions", "Deferred assertions", "Concurrent assertions overview").*

## Sequences

A **sequence** describes behavior over consecutive clock ticks. Cycle delay `##n` advances exactly `n` ticks; `##[m:n]` is a range; `##[*]` means `##[0:$]` (any delay) and `##[+]` means `##[1:$]`. Sequences can be named (with optional formal arguments) and reused inside properties.

```systemverilog
// named sequence: a request, then a grant 1..3 cycles later
sequence s_req_to_gnt;
  req_i ##[1:3] gnt_o;
endsequence

// parameterized: signal stable until a condition, then that condition
sequence s_hold_until(sig, done);
  $stable(sig) [*1:$] ##1 done;
endsequence
```

A sequence used bare in `assert property (seq)` must match starting every clock — usually you want it as the antecedent or consequent of an *implication* instead, so it only checks after a trigger.

*Source: IEEE 1800-2017 §16 (subclauses "Sequences", "Declaring sequences", "Sequence operations").*

## Implication

Implication guards a consequent behind an antecedent sequence, and is the workhorse of temporal assertions. The two forms differ by one clock tick — this is the single most important distinction to get right.

- **Overlapping `|->`**: when the antecedent matches ending at tick *t*, the consequent is evaluated **starting on the same tick *t***. Use it when the reaction is combinationally visible in the same cycle as the trigger.
- **Non-overlapping `|=>`**: the consequent is evaluated **starting on the next tick *t+1***. `a |=> b` is exactly equivalent to `a |-> ##1 b`. Use it when the reaction is registered (visible one cycle later).

```systemverilog
// OVERLAPPING |-> : same-cycle reaction — grants are mutually exclusive the cycle valid asserts
a_grant_mutex: assert property (@(posedge clk_i) disable iff (!rst_ni)
  valid_i |-> $onehot0({grant_a_o, grant_b_o}));

// NON-OVERLAPPING |=> : next-cycle reaction — a request rising sets busy on the following cycle
a_req_then_busy: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(req_i) |=> busy_o);
```

When the antecedent never matches, the implication passes **vacuously** (see the final section — this is why every assert needs a paired cover). The antecedent may be any sequence; the consequent may be a sequence or a full property expression.

*Source: IEEE 1800-2017 §16 (subclause "Declaring properties"; overlapped/non-overlapped implication operators).*

## Sampled-value functions

These read the *sampled* (Preponed-region) value of an expression relative to the assertion's clock — never the raw combinational value — so they compose safely inside concurrent assertions.

- `$rose(e)` — true when the LSB of `e` changed to 1 versus the previous sampled tick (edge up).
- `$fell(e)` — LSB changed to 0 (edge down).
- `$stable(e)` — the sampled value equals the previous sampled value (`$changed(e)` is its negation).
- `$past(e)` — the sampled value of `e` one tick ago; `$past(e, n)` reaches `n` ticks back, with optional gating and clocking arguments.

```systemverilog
// $stable: payload must not change while stalled (valid held, ready low)
a_data_stable: assert property (@(posedge clk_i) disable iff (!rst_ni)
  (valid_i && !ready_i) |=> (valid_i && $stable(data_i)));

// $rose/$fell: done_o is a single-cycle pulse
a_done_pulse: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(done_o) |=> $fell(done_o));

// $past with depth: a 2-stage pipe reproduces its input product 2 cycles later
a_pipe_result: assert property (@(posedge clk_i) disable iff (!rst_ni)
  ce_i |-> ##2 (result_o == $past(a_i * b_i, 2)));
```

*Source: IEEE 1800-2017 §16 (subclause "Sampled value functions").*

## Repetition

Three repetition operators; picking the wrong one is a common bug.

- **Consecutive `[*n]` / `[*m:n]` / `[*m:$]`** — the expression/sequence holds on *back-to-back* ticks. `a[*3]` ≡ `a ##1 a ##1 a`.
- **Goto `[->n]` (nonconsecutive, ends on the match)** — the *n*-th true of a boolean, with any number of non-matching ticks between; the sequence ends **exactly on the tick of the n-th match**. Ideal for "the first grant after a request".
- **Nonconsecutive `[=n]`** — like goto, but the match need **not** be at the sequence end; extra ticks may follow the *n*-th occurrence before the next term. Use it when something else must happen *some time after* the n-th event.

```systemverilog
// consecutive: a stall lasts 2..5 back-to-back cycles
sequence s_stall;
  (valid_i && !ready_i) [*2:5];
endsequence

// goto [->]: the FIRST grant after a request rises, however long the gap — ends ON that grant
a_req_gnt: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(req_i) |-> ##1 gnt_o[->1]);

// nonconsecutive [=]: after start, 3 pops occur (not necessarily adjacent), THEN empty
c_drain: cover property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(start_i) ##1 pop_i[=3] ##1 empty_o);
```

*Source: IEEE 1800-2017 §16 (subclause "Repetition in sequences": consecutive, goto, nonconsecutive).*

## throughout & within

Two sequence operators that constrain *what holds during a window*.

- **`expr throughout seq`** — the boolean `expr` must be true at **every** tick of `seq`'s match. Formally equivalent to `(expr)[*0:$] intersect seq`. Use it to require a level to hold across a multi-cycle transaction.
- **`seq1 within seq2`** — `seq1` matches somewhere **inside** the match of `seq2`. Formally `(1[*0:$] ##1 seq1 ##1 1[*0:$]) intersect seq2`. Use it to require an event to occur during a window without pinning its exact cycle.

```systemverilog
// throughout: valid must stay high across the whole wait for the 4th ready
a_valid_throughout: assert property (@(posedge clk_i) disable iff (!rst_ni)
  $rose(burst_start_i) |-> (valid_i throughout ready_i[->4]));

// within: the grant pulse must land somewhere inside a busy window
a_gnt_within_busy: assert property (@(posedge clk_i) disable iff (!rst_ni)
  gnt_o within busy_o[*1:$]);
```

*Source: IEEE 1800-2017 §16 (subclause "Sequence operations": `throughout`, `within`).*

## Local variables

A property/sequence may declare **local variables** and assign them in a sequence match with the `(bool_expr, var = rhs)` form. The value is captured at the matching tick and can be compared later in the same evaluation — the canonical way to prove data integrity across a pipeline or request/response round-trip.

```systemverilog
// capture the request id at the accepted request; require the response to carry it back
property p_resp_matches_id;
  logic [7:0] id;
  @(posedge clk_i) disable iff (!rst_ni)
  (req_valid_i && req_ready_o, id = req_id_i)
    |-> ##[1:8] (resp_valid_i && (resp_id_o == id));
endproperty
a_resp_matches_id: assert property (p_resp_matches_id);
```

Each match attempt gets its own copy of the local variable, so overlapping in-flight transactions are tracked independently.

*Source: IEEE 1800-2017 §16 (subclause "Local variables").*

## Multiclock

A single property may span **multiple clocks**: a clock change is written by placing a new `@(posedge clkB)` on a sub-term, and the two clocked pieces are joined across a `##1` or an implication. The consequent then samples on the new clock. This is the natural expression of a CDC handshake contract.

```systemverilog
// request pulse sampled on clk_a; acknowledge checked on clk_b, 1..4 clk_b ticks later
a_cdc_req_ack: assert property (
  @(posedge clk_a) $rose(req_pulse_a)
    |=> @(posedge clk_b) ##[1:4] ack_b);
```

Only a single clock may be inferred per boolean term; the clock switch must sit at a `##1`/implication boundary, not inside a boolean expression.

*Source: IEEE 1800-2017 §16 (subclause "Multiclock support").*

## disable iff & vacuity

**`disable iff (cond)`** is the sanctioned reset guard. It is evaluated **asynchronously** (on the actual, not sampled, value): if `cond` is true — or becomes true — at any point before the attempt completes, that attempt is **aborted**, counting as neither pass nor fail. This is why `disable iff (!rst_ni)` on every concurrent assertion is mandatory: without it, in-flight attempts spanning a reset would spuriously fail. Keep the guard identical across a unit's assertions so reset behavior is uniform.

```systemverilog
// reset active-low: any attempt live when rst_ni drops is voided, not failed
a_handshake_hold: assert property (@(posedge clk_i) disable iff (!rst_ni)
  (valid_i && !ready_i) |=> valid_i);
```

**Vacuity** is the trap under implication: an assertion whose antecedent *never matches* passes trivially — green, but it proved nothing. A reset that is never released, an antecedent gated by a signal that never toggles, or an over-tight guard all hide this way. Defend with a **paired `cover property` on the antecedent**: if the cover never hits, the assertion was vacuous and the "pass" is meaningless.

```systemverilog
// pair the assert above with a cover of its trigger — proves the contract was actually exercised
c_handshake_stall_seen: cover property (@(posedge clk_i) disable iff (!rst_ni)
  valid_i && !ready_i);
```

For formal, this pairing generalizes to reachability `cover` and over-constraint checks on `assume` — see [formal-coverage.md](formal-coverage.md). For ready-to-instantiate handshake/FIFO/onehot/liveness/data-integrity/reset assertions built from these constructs, see [sva-patterns-cookbook.md](sva-patterns-cookbook.md).

*Source: IEEE 1800-2017 §16 (subclauses "Declaring properties" — `disable iff`; vacuous pass of implication).*
