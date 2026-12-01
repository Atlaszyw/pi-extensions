# NoC and Interconnect Patterns

Router internals, flow control, allocators, and bus-fabric structures. Signal shapes below are grep-confirmed against the Stanford CVA router, pulp-platform `axi`/`common_cells`/FlooNoC, UCB constellation, and rocket-chip.

**Read this file when** signals match `vc|flit|credit|route|xbar|crossbar|arb|alloc|grant|gnt|req_in|req_out|noc|router|port_id|dest_id|qos|axi.*id|outstanding|deinterleav`, when a module fans several sources into fewer destinations, or when Phase 1 shows an ID field whose width differs between two sides of the module.

## Two cross-cutting signatures worth learning first

**`$clog2(N+1)` means "counts occupancy 0..N inclusive."** It appears independently in credit counters, AXI per-ID transaction counters, and reorder-buffer pending counters. Whenever you see a counter sized `$clog2(X+1)`, the `+1` exists because the count must represent *both* empty and completely full. Sized as `$clog2(X)` instead, it silently wraps at exactly full — a very common bug.

**An additive `$clog2` between two width parameters means fan-in.** `AxiIdWidthMstPorts = AxiIdWidthSlvPorts + $clog2(NoSlvPorts)` is the signature of a genuine N:1 crossbar stage: the extra ID bits *are* the return-routing tag telling responses which input port to go back to. A 1:1 adapter never needs them.

**This taxonomy is not exhaustive.** Adaptive routing in particular has no single recognizable RTL shape. Record unplaceable structures with their arbitration and flow-control mechanisms described.

---

## 1. VC State Tracking

**Recognition**: Two competing shapes — grep for both, because assuming the first will miss the second entirely.
- **Flag composition** (production routers): **no state register at all.** Behavior derives from combinational flags — `allocated`, `free_nonspec`, `free_spec`, `fb_empty`, `flit_sent_tail`, `hdr_capture` — and occupancy lives in a *separate* tracker module (`rtr_fc_state`, `c_fifo_tracker`).
- **Enumerated FSM**: `typedef enum {IDLE, ROUTING, VC_ALLOC, ACTIVE}` with a `case` gating `req_va`/`req_sa`.

Regardless of form: per-VC buses are flattened (`[0:num_ports*num_vcs-1]`), and VC selects are **one-hot** (`vc_sel_ovc`), not binary.

**Design intent**: Flag composition drops a redundant register — the state is reconstructible each cycle from occupancy plus allocation flags — saving flops at the cost of a wider combinational cone into the allocators. An enumerated FSM costs a register and mux per VC but is far easier to trace and verify.

**Verification**: If you grep only for `IDLE`/`ACTIVE` state names, flag-composition designs escape detection — trace `req_va`/`req_sa` back through the flag logic instead. The escape bug that matters: a VC marked `allocated` that never issues its free signal is a **permanent VC leak** — that VC never returns to the pool and capacity silently shrinks under load. Also check atomic vs pipelined VC allocation agrees between neighboring routers; a mismatch lets a head flit grab a VC whose previous tail has not vacated.

**Reference implementation**: no VC-router module in common_cells (routers are FlooNoC/axi-family RTL); the flag-composition occupancy tracker this entry's first shape describes is closest to `cc_fifo`'s status counter (`Depth`, `usage_o`)/`cc_delta_counter` (`Width`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 2. Switching Discipline (usually a build-time parameter)

**Recognition**: A top-level `router_type` selecting `WORMHOLE` / `VC` / `COMBINED`, instantiating entirely different top modules (`whr_top` vs `vcr_top`). The coexistence of parallel `whr_*` and `vcr_*` module families in one repo is itself the tell. Switching discipline is a **module selection, not a runtime mode bit**.

**Design intent**: Wormhole buffers in flits rather than packets, saving area but letting one stalled packet block the physical channel across multiple hops. Virtual cut-through and store-and-forward need a buffer of at least one full packet to decouple hop occupancy from downstream stalls.

**Verification**: For wormhole, verify a blocked packet holds *all* intermediate channels — the escape is freeing an intermediate channel before the tail passes, letting a later packet's data corrupt the gap. For VCT, test with `buffer_size` set to exactly one maximum payload to hit the "full packet before forward" corner.

**Reference implementation**: no router module in common_cells — switching discipline is a module-selection parameter in user RTL; the packaged parameter-selects-implementation idiom is `cc_stream_fifo_optimal_wrap` (selects `cc_spill_register_flushable` at `Depth==2` vs `cc_stream_fifo` above): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_fifo_optimal_wrap.sv

## 3. Credit-Based Flow Control

**Recognition**: The counter usually lives in a FIFO occupancy tracker, so grep `push`/`pop` rather than `credit_inc`/`credit_dec`, with derived flags `empty`, `almost_empty`, `full`, `two_free`. In credit-explicit RTL: a `NumCredits` parameter with `credit_i` (increment) and `credit_take_i = valid_o & ready_o` (decrement).

**Width law**: for a buffer of depth `D` (per VC, if statically partitioned, `D = buffer_size / num_vcs`):

```
credit_counter_width = $clog2(D + 1)
```

**Design intent**: Credits let the sender know downstream capacity without a round-trip request, which is what keeps a link full across a multi-cycle hop. Static per-VC partitioning is simple and starvation-free but wastes capacity when traffic is skewed.

**Verification**: **Credit leakage is the number one silent-hang bug class in NoC flow control.** Assert the invariant `sent_flits - returned_credits == occupied_slots` per VC across the whole simulation, not per transaction. Verify the counter's reset value equals `D` (all credits available), not 0. Stress the `full ↔ almost_full ↔ empty` boundaries. And check the credit-return path is not itself blockable by the forward path — credits returning over a channel that stalls under the very congestion they exist to relieve is a deadlock.

**Reference implementation**: common_cells `cc_credit_counter` (`NumCredits`, `InitCreditEmpty`; `credit_give_i`/`credit_take_i`; `credit_left_o`/`credit_crit_o`/`credit_full_o`; under/overflow `ASSERT_NEVER`) — the §3 counter with the `$clog2(D+1)` width law via `cc_pkg::idx_width`: https://github.com/pulp-platform/common_cells/blob/master/src/cc_credit_counter.sv

## 4. Route Computation

**Recognition**:
- **Table-driven**: the routing relation is evaluated at elaboration and synthesized as a decoder — a large `case` or constant array keyed by `{src_id, dst_id}` with mostly don't-care entries, output one-hot.
- **Algorithmic (dimension-order)**: explicit per-dimension arithmetic comparing current against destination address, decoded to a one-hot `route_op`, often with a `restrict_turns` parameter.

**Design intent**: A table lets an offline solver *prove* deadlock freedom for irregular topologies and bakes the answer into silicon — no runtime routing logic to get wrong — at the cost of table size and zero adaptivity. Algorithmic DOR is compact and scales with radix but only works on regular topologies.

**Verification**: For table-driven routing, **verification moves upstream to the generator** — independently re-verify the compiled table against the topology graph rather than trusting the tool. For algorithmic routing, the escape is edge masking: a router at a mesh boundary computing a route toward a neighbor that does not exist.

**Reference implementation**: the table-driven decode (constant rule table → matched output) is common_cells `cc_addr_decode` (`NoRules`, `NoIndices`, `Napot` — rule table producing `idx_o` + `dec_valid_o`/`dec_error_o`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_addr_decode.sv

## 5. Separable Allocators (switch and VC)

**Recognition**: A two-stage naming grammar. Stage 1 arbitrates within each input port (`req_in_*`, `gnt_in_*`); stage 2 arbitrates across inputs for each output port (`req_out_*`, `gnt_out_*`); a select/decode mux sits between them. Speculation appears as **parallel nonspec/spec signal families** (`req_nonspec_ip_ivc` alongside `req_spec_ip_ivc`) under a `spec_type` parameter. The VC allocator uses the same grammar with wider subscripts — a name like `req_out_ip_irc_icvc_op_orc_ocvc` (input port / resource class / class-VC, then the same three for output) is the unmistakable fingerprint of a resource-class-aware separable VC allocator. Eligibility masking is separate: `elig_op_ovc` under `ELIG_MASK_NONE|FULL|USED`.

**Design intent**: Separable allocation uses O(N) arbiters instead of an O(N²) bipartite matcher, giving up some matchings a true matcher would find. Input-first favors already-active packets; output-first is fairer across inputs. Speculative switch allocation overlaps SA with VA to remove a pipeline stage, wasting crossbar cycles when the guess is wrong. Eligibility masking avoids granting a downstream VC that is already full.

**Verification**: Verify starvation-freedom of the **composition**, not just each stage — livelock is possible even when both arbiters are individually fair, if stage-1 winners never line up with stage-2 winners. For speculation, the required check is that a non-speculative grant **always overrides** a conflicting speculative one in the same cycle; a speculative grant winning the crossbar in a cycle where its VC allocation actually failed corrupts the output. For VC allocation, test masking against **stale** credit state: sampling `full_ovc` from the previous cycle lets VA grant a VC that just filled. Test `num_resource_classes > 1` — resource-class bugs are invisible at 1.

**Reference implementation**: no allocator module in common_cells — the two-stage separable grammar is composed from the library's per-stage arbiters `cc_rr_arb_tree` (`NumIn`, `FairArb`, `ExtPrio`, `LockIn`) and `cc_stream_arbiter` (`NumInp`, `ArbMode` = `ARB_PRIO`/`ARB_RR`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

## 6. Matrix Arbiter vs Round-Robin Tree

This is the hardest structure in the domain to identify correctly, so the shapes are given exactly.

**Matrix arbiter recognition**: An `N×N` flattened array (`state`, `prio_matrix`, `arb_state`) where

- the **diagonal is a tied constant `1`**,
- **only the strictly upper triangle (`col > row`) is backed by real flip-flops**,
- the lower triangle is `~` of the transposed upper-triangle wire, with no storage of its own.

```verilog
// upper triangle only — the arbiter's entire state
assign state_s = update ? ((state_q | gnt[col]) & ~gnt[row]) : state_q;
// lower triangle is derived, not stored
if (col < row) assign state[row*N+col] = ~state[col*N+row];
// row wins iff it requests and beats every other active requestor
assign gnt[row] = req[row] & (&(state[row*N +: N] | ~req));
```

Total flops are `N(N-1)/2`, **not** `N²` — if you count `N²` flops you have probably found an unrelated crossbar control matrix. The update rule clears the winner's row and sets the columns it beat: "whoever lost keeps priority over whoever was just served."

**Round-robin tree recognition**: a **binary-encoded** pointer `rr_q` of width `$clog2(NumIn)` — not a matrix — feeding a `log2(NumIn)`-deep tree of 2-input nodes (`req_nodes`, `gnt_nodes`, `index_nodes` arrays sized `2**NumLevels-1`), with a `FairArb` parameter switching the pointer update between plain increment and jump-to-next-active-requestor.

Both are frequently hidden behind one generic wrapper with an `arbiter_type` parameter; if you only see the wrapper, check the instance parameters one level down.

**Design intent**: The matrix arbiter gives exact, provable LRU fairness at O(N²) area and wiring. The tree gives O(N log N) area and O(log N) delay with only approximate LRU — the tree shape biases priority slightly by subtree position. **Expect the tree in industrial AXI crossbars and the matrix in NoC routers and academic-lineage allocators.**

**Verification**: For a matrix arbiter, verify the update rule fires under exactly the right condition — updating when `gnt` is all-zero, or when the winner did not actually get accepted downstream (`gnt & ~ready`), permanently corrupts future priority. Confirm the diagonal stays a hardwired constant after synthesis. For a tree arbiter, verify lock-in under backpressure (the decision must not change while `req_o & ~gnt_i`) and test `FairArb=0` against a *static* partial-request pattern (only inputs 0 and 2 ever request) — it will provably starve one of them, which is a bug only if the spec promised fairness.

**Reference implementation**: the round-robin-tree half is common_cells `cc_rr_arb_tree` (`NumIn`, `FairArb`, `ExtPrio`, `LockIn` — binary-encoded `rr_q` pointer of width `$clog2(NumIn)` feeding a `log2(NumIn)`-deep tree of `req_nodes`/`gnt_nodes`/`index_nodes` arrays, the §6 recognition verbatim); the matrix arbiter has no packaged equivalent: https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

## 7. Crossbar Datapath

**Recognition**: A control matrix `ctrl_ip_op` of shape `[0:num_in*num_out-1]`, one-hot per output column, feeding one of three realizations selected by a `crossbar_type` parameter — a per-output mux (default), a tristate bus (`assign out = ctrl ? in : {W{1'bz}}` — a red flag outside FPGA/legacy code), or a **daisy-chained distributed mux** (`out = ctrl ? in : thru`, `thru` from the previous stage), whose `for`-loop chain is its signature.

**Design intent**: Flat mux is standard for ASIC. Tristate is FPGA/legacy since most standard-cell libraries have no tristate primitive. Distributed mux trades an O(N) chain delay for lower per-stage fan-out, useful at very high radix.

**Verification**: Assert `$onehot0` on **each output column slice**, not the whole vector — multiple simultaneous drivers corrupt data, and this is silently masked in a mux build while producing X or contention in a tristate build. Test the distributed-mux chain at `num_in_ports == 1`, where the chain degenerates and the first `thru` is unused.

**Reference implementation**: common_cells `cc_stream_xbar` (`NumInp`, `NumOut`, `DataWidth`/`payload_t`, `OutSpillReg`, `ExtPrio`, `AxiVldRdy`, `LockIn`, `AxiVldMask` — built on `cc_stream_demux`, `cc_rr_arb_tree`, `cc_spill_register`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_xbar.sv

## 8. Deadlock Avoidance

**Recognition**:
- **Escape VC**: implemented by **VC index partitioning**, not a separate wire — VCs below `NumEscapeVCs` form a provably acyclic escape subnetwork routed by a restrictive relation, the rest use the normal (possibly cyclic, faster) relation. Grep for a comparison against an escape-VC-count parameter selecting between two routing branches.
- **Dateline**: one statically designated edge; a packet's VC index flips when it crosses, turning a cycle into an acyclic spiral. Grep for a single-bit `crossed_dateline` register set once per packet lifetime and never cleared until delivery.
- **Turn model**: combinational logic comparing consecutive-hop direction vectors (`turn = (nxtX != srcX) && (nxtY != srcY)`) gating which turns are legal. No dedicated VC involved.

**Design intent**: Escape VC costs one extra VC network-wide and is often idle during normal operation, but avoids topology-specific turn restrictions that constrain adaptive routing. Dateline needs no extra VCs beyond two but only applies to ring and torus topologies.

**Verification**: This is the highest-value and hardest-to-catch bug class in the domain. Three specific checks: (a) **escape-VC starvation** — under adversarial load, can traffic prefer the normal VCs forever and never drain into the escape VC; (b) **dateline crossing count** — the bit must flip *exactly once* per traversal, and an off-by-one lets a packet cross twice and re-enter the cycle; (c) full-topology deadlock timeout across all VCs at once. Note (c) carefully: **a unit-level per-router testbench structurally cannot exercise a global cyclic dependency.** Deadlock freedom is a defer-upward property — record it as must-verify-at-system, not at unit.

**Reference implementation**: none in common_cells — deadlock avoidance is a network-level routing property (escape VC / dateline / turn model), not a library module; the escape-VC partition is a routing-relation choice in router RTL (FlooNoC / constellation, per this file's preamble): https://github.com/pulp-platform/common_cells/blob/master/src/cc_rr_arb_tree.sv

## 9. AXI ID Structures

**Recognition**:
- **ID remap (compression)**: parameters `AxiSlvPortMaxUniqIds`, `AxiMaxTxnsPerId`, and a table of `{inp_id, cnt}` entries with `cnt` sized `$clog2(MaxTxnsPerId+1)`. A slot frees only at `cnt == 0`.
- **Crossbar ID expansion**: the additive width law above. Plus an ordering stall — two transactions with the same ID targeting *different* master ports must serialize, compared using only the low `AxiIdUsedSlvPorts` bits (a deliberate under-comparison trading false stalls for comparator area).
- **Read-data deinterleaver**: **one small FIFO per outstanding ID** sized to the max burst, plus a lock register and a currently-draining-ID register that only update on a burst boundary, plus per-ID pending counters sized `$clog2(beats+1)`.

**Design intent**: Remapping compresses a wide sparse upstream ID space into the narrow one a target actually needs, avoiding ID-width blow-up downstream. Expansion is the opposite and happens at every genuine fan-in: the appended bits carry return-routing in-band instead of needing a separate reorder buffer. A deinterleaver exists only at boundaries where the upstream may legally interleave beats of different bursts but the downstream requires each ID's beats contiguous — it re-serializes what the network was allowed to interleave.

**Verification**: For remapping, verify no two concurrently in-flight input IDs ever alias to the same slot while `cnt > 0` — a collision silently merges two independent transactions' completions and returns wrong data to the wrong master. Verify the per-ID limit stalls rather than overwriting the counter, and that a slot frees strictly after the *last* response, not the first. For expansion, specifically test `AxiIdUsedSlvPorts < AxiIdWidthSlvPorts`: false-conflict stalls are *expected* there and must be distinguished in coverage from real ordering violations; also verify the appended bits are stripped correctly at every level of a cascaded crossbar tree. For the deinterleaver, verify a burst is never released before all beats arrive, and that an ID whose burst never completes (an error response, say) unlocks the output rather than hanging it.

**Reference implementation**: common_cells `cc_id_queue` (`IdWidth`, `Capacity`, `FullBw`, `CutOupPopInpGnt`, `NumCmpPorts` — per-ID FIFO ordering with head-tail chains, the §9 deinterleaver/reorder shape); the crossbar ID-expansion width law lives in the axi crossbar family (pulp-platform `axi`), not the library: https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 10. Protocol Bridges and QoS

**Recognition**:
- **Bridge**: the "narrowing" direction is often pure combinational struct remapping with hardwired constants — an AXI-Lite to AXI4 bridge fabricates `burst = BURST_FIXED`, `last = 1'b1`, `size = $clog2(DataWidth/8)` and has no state machine at all. The reverse direction is where state appears, because it must split or reject bursts the subset protocol cannot express.
- **QoS**: a 4-bit `AWQOS`/`ARQOS` field. Its **presence in a struct is not evidence it does anything** — trace it into an arbiter's priority or weight input to confirm. Several real crossbars pass it through untouched.

**Design intent**: Whenever one side of a conversion is a strict subset of the other, the bridge is asymmetric: the subset-to-superset direction is nearly free, and all complexity concentrates in the other. QoS lets software prioritize latency-sensitive traffic without hardwiring per-port priority; leaving it unconsumed is a legitimate simplification.

**Verification**: For the free direction, verify every hardwired field is legal for *all* input combinations. For the hard direction, cover every burst type — WRAP bursts crossing the wrap boundary are the classic escape, silently truncated instead of split or rejected. For QoS, **first establish from the RTL whether it is consumed at all**; a design that never wired it up is a spec-to-RTL mismatch, and many reported QoS bugs are exactly that. Where it is consumed, check that sustained high-QoS traffic cannot starve QoS=0 indefinitely — that needs a liveness check, not a functional ordering check.

**Reference implementation**: no bridge module in common_cells (protocol bridges are user/axi-family RTL); the QoS-into-arbitration path (trace `AWQOS` into the arbiter's priority input) is `cc_stream_arbiter` (`NumInp`, `ArbMode` = `ARB_PRIO` — static priority): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_arbiter.sv
