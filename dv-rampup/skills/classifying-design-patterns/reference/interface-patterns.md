# Interface & Bus Design Patterns

Classification of multi-module communication and data-routing patterns.

## 1. Broadcast Fan-Out

**Recognition**: One input drives identical signals to multiple sub-modules.
**RTL**:
```systemverilog
wire sub_a_valid = r_v_i & (cmd == OP_BROADCAST);
wire sub_b_valid = r_v_i & (cmd == OP_BROADCAST);
```

**Why**: Some operations apply to all sub-units (e.g., rdw reads all cache segments).
**Verification**: Each sub-unit sees the same command. Sub-units may have different gating (e.g., LCE type filtering).

**Design intent and trade-offs**: Broadcasting is the "apply one operation to everything" pattern, and its fundamental property is that **data need not be duplicated** — every receiver reads the same wires, so the cost is N valid/ready *control* paths, not N copies of the data. The real design decision is the *completion contract*: does the broadcast complete when all targets have accepted (AND of ready — the input handshake only fires once every target has), or independently (each target may accept at different times — which needs per-target state to track outstanding broadcasts)? The first is the fork form (all-or-nothing, deadlock risk if one target never accepts — a stuck target stalls the whole broadcast); the second is the demux-broadcast form (no global progress dependency, but the data must be *held* stable until the slowest target reads it). The verification requirement is symmetric: with independent targets, a test asserting "all sub-units saw the command" must check each target's own valid, because they do not fire together.

**Reference implementation**: common_cells `cc_stream_fork` — connects the input stream to *all* `NumOup` outputs, "This module has no data ports because stream data does not need to be forked: the data of the input stream can just be applied at all output streams" (source comment); the input handshakes only when every output has handshaked (`valid_o == all_ones && ready_i == all_ones`), with per-output FSMs tracking the stragglers; `cc_stream_demux` is the same no-data-ports shape for the select-one case: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_fork.sv

## 2. Conditional Fan-Out (Gated)

**Recognition**: Input valid is gated by target selection for each sub-unit.
**RTL**:
```systemverilog
wire sub_a_valid = r_v_i & lce_is_type_a;
wire sub_b_valid = r_v_i & lce_is_type_b;
```

**Verification**: Exactly one sub-unit receives the command. Zero or multiple → bug.

**Design intent and trade-offs**: Conditional fan-out is the "exactly-one target" routing form: the same command bus is gated per target by a *predicate* (target type, ID, capability), so routing costs one AND per target instead of a mux tree — and the selection semantics live in the predicates, not in a central decode. The pattern's characteristic risk is the *exclusive-OR contract*: the predicates must be disjoint (no target gets the command twice) and complete (someone gets it), and both are only true by construction of the predicate logic — a predicate bug (two true, or all false) silently drops or duplicates the operation while every single-target test passes. This is exactly the class of invariant that formal/assertion checks (mutual exclusion of the gated valids) are better at than directed tests. The trade-off against a centralized decode + demux: gating per target is flat and fast (one AND per path, no select encoding) but has no single choke point where the routing policy can be reviewed; a central `case` on a target ID concentrates the policy at the cost of the decode and the wide select wires.

**Reference implementation**: common_cells `cc_stream_fork_dynamic` — per-output gating: `NumOup` outputs, a `sel_i`-based enable per output (`int_oup_valid` gated per generated output) with handshake per target, `ASSERT_INIT(n_oup_0, NumOup >= 1)`; the static-select form is `cc_stream_demux` (`oup_valid_o = '0; oup_valid_o[oup_sel_i] = inp_valid_i;` — exactly one-hot destination from a binary select): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_fork_dynamic.sv

## 3. Interleave + Combine

**Recognition**: Per-segment vectors interleaved into global output vector via generate loop.
**RTL**:
```systemverilog
for (int i = 0; i < N; i++) begin
  out[2*i]   = seg_a[i];
  out[2*i+1] = seg_b[i];
end
```

**Combine**: OR (busy_o = busy_a | busy_b), AND (valid_o = valid_a & valid_b — all must finish).

**Design intent and trade-offs**: Interleave and combine are the two directions of the same aggregation problem — merging N sub-unit results into one view. **Interleave** is for *index-addressed* data: the output slot of each element is a function of (segment, element) so consumers address the global vector directly without a per-segment decode — cost: the hard-coded stride arithmetic (`2*i`, `2*i+1`) which is exactly the parameterization trap of storage-patterns §6. **Combine** is for *flags*: OR-combine says "any busy" (the identity element for disabled segments is 0 — a disabled segment contributes nothing), AND-combine says "all done" (identity element is 1 — a disabled segment must output valid=1 or it blocks the tree forever). The design intent of both is *fan-in without arbitration*: no priority, no fairness, no round-robin — the sub-units just merge, and the merge policy is the operator. Verification: each combine operator needs the identity-element test (disabled segment present) and the all-zero/all-one boundary.

**Reference implementation**: the combine direction is common_cells `cc_stream_join` — `NumInp` input streams, output valid when *all* inputs are valid ("Joins a parametrizable number of input streams... all inputs are valid" — the AND-tree of valids) with ready forwarded to all: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_join.sv

## 4. Priority Mux Chain

**Recognition**: Cascaded ternary expressions selecting highest-priority valid source.
**RTL**: `out = a_v ? a : b_v ? b : c_v ? c : '0;`
**Priority**: a > b > c. If multiple valid, a wins.

**Design intent and trade-offs**: The priority mux is the "decide without arbitrating" pattern: selection is a *fixed, static order* — no state, no fairness bookkeeping — so the critical path is the cascade depth (N ternaries in series, which is why the priority chain is usually restructured into a tree or a select-encode + decode for wide N). The design decision is *what the priority encodes*: priority by request class (correct answers first: responses before new requests, faults before normal traffic), priority by latency budget, or priority by protocol rule (the owner must win). The trade-off against round-robin/fair arbitration is exactly the ZipCPU arbiter argument: a fixed priority order is simple and deterministic but can *starve* the low-priority sources under sustained high-priority load — so priority muxes are correct only where the protocol guarantees the low-priority source will eventually get service (bounded request rates), while fair arbiters (round-robin) trade the starvation risk for a state register and rotation logic. The verification requirement follows: the starvation property (lower-priority source eventually served) is a *liveness* property — impossible to close with directed tests, needs formal or long-run coverage.

**Reference implementation**: common_cells `cc_stream_arbiter` — the parameterized packaged form: `ArbMode` selects `ARB_PRIO` (static priority, the exact priority-mux behavior) or `ARB_RR` (round-robin), with `$fatal(1, "Invalid value for parameter 'ArbMode'!")` guarding the parameter; `cc_rr_arb_tree` is the fair/rotating alternative: https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_arbiter.sv

## 5. Hash-Based Address Mapping

**Recognition**: Physical address → hash function → {target_id, local_index}.
**RTL**: `bsg_hash_bank(.i(addr), .bank_o(target_id), .index_o(local_index));`
**Purpose**: Distribute addresses across processing elements for load balancing.

**Design intent and trade-offs**: Hashing is the answer to a skewed-access problem: if addresses were mapped by low-order bits alone, consecutive addresses (or worse, addresses sharing a hot low-order pattern) would collide on one target while others idle — so the mapping *scrambles* the address through a hash before the target split, trading a few levels of XOR/shuffle logic for load balance. The design choices are the hash's shape and strength. **Strength**: a hash that preserves locality (e.g. XOR of bit-fields) keeps some address structure for the local-index side but may correlate across targets; a full permutation destroys all correlation at the cost of logic and of losing any analytical address-to-target mapping. Note that the substitution-permutation form of the reference implementation below is *not* such a permutation: it XORs pseudo-randomly permuted bits per round and truncates the result to `HashWidth`, so it is a many-to-one, distribution-preserving hash rather than a bijection. **The key trade-off is *invertibility* vs. *distribution***: a permutation hash is bijective (every target/local-index combination maps back to exactly one address — no capacity waste), while a many-to-one hash can overload some targets; and when the target count is a power of two, only a *bit-scrambling* permutation avoids losing the local-index bits entirely. The pattern's verification surface: pathological address patterns (stride = target count, power-of-two strides) must be covered — those are exactly the sequences a good hash exists to defeat.

**Reference implementation**: common_cells `cc_sub_per_hash` — "fully parameterizable substitution-permutation hash function" (defaults `InpWidth=11`/`HashWidth=5`; `hash_o = xored[NoRounds-1][HashWidth-1:0]` — the final round *truncated* to `HashWidth`: a distribution-preserving truncating hash, NOT bijective, and `HashWidth` is independent of `InpWidth`; the source's only claim is distribution preservation — "As shifting and xoring of a signal do not change its distribution…" — plus the honest note "The hash function is NOT cryptographically secure!", i.e. a distribution hash, not a security primitive); `cc_cb_filter` pairs it with a bloom-filter structure (`hash_onehot_o` per hash function): https://github.com/pulp-platform/common_cells/blob/master/src/cc_sub_per_hash.sv

## 6. Bit-Reversal Scrambling

**Recognition**: `{ << {addr_bits} }` applied to address before hashing.
**Purpose**: Low-order address bits (most variable) used for set-index striping. Ensures consecutive addresses map to different CCEs.

**Design intent and trade-offs**: Bit-reversal is the cheapest possible hash — a pure wiring permutation, zero gates, zero latency — and it targets a specific skew: low-order address bits change on every consecutive access while high-order bits are nearly static, so *striping on the low bits* (or on the hash of them) spreads consecutive accesses across targets at no logic cost. The trade-off is the exact inverse of §5's: a permutation spreads *consecutive* addresses perfectly but is powerless against *stride-correlated* patterns — every 2^k-th address maps to the same target because reversal preserves the power-of-two structure. So bit-reversal is the right tool when the access pattern is dominated by sequential streaming (DMA, bulk copies) and the wrong tool when the workload has power-of-two strides (FFT butterflies, strided array walks) — the designer must know the access mix, because the scrambling is *structural* (wires) and cannot be tuned post-silicon. Reversal also preserves bijectivity, so no capacity is lost to collisions.

**Reference implementation**: no dedicated bit-reversal module in common_cells; the pattern is a pure wiring permutation that appears as address-field pre-processing before a bank split — the bank-split logic it feeds is `cc_mem_to_banks`/`cc_mem_to_banks_detailed` (`NumBanks`, `AddrWidth`), whose `AddrSplit`-style field extraction the reversal must compose with: https://github.com/pulp-platform/common_cells/blob/master/src/cc_mem_to_banks.sv

## 7. AND-Tree Barrier Synchronization

**Recognition**: `assign global_valid = seg_a_valid & seg_b_valid & seg_c_valid;`
**Rule**: Disabled segments must output `valid = 1'b1` (not `1'b0`) so they don't block the AND-tree.

**Design intent and trade-offs**: The AND-tree is the hardware join primitive: a multi-cycle operation completes when *every* participant has finished, and the AND of per-segment valid flags answers "all done" in one gate level. The pattern's entire correctness hinges on the **identity-element contract** — a segment that is not participating must drive `valid = 1'b1`, the identity of AND, or it blocks the barrier forever. That contract is why the pattern is paired with §8 (conditional instantiation): the `else` branch of a generate-if must hardwire the *identity*, not `'0` — and the classic bug is writing `'0` by symmetry with the OR-combine pattern (§3), which blocks the barrier only when the segment count is configured ≥2, escaping any single-segment test. The trade-off against a counter-based barrier (count completions until N) is latency and logic: the AND-tree is one cycle, no state, no counting width — but the counter version detects *over*-completion (two segments both claim done) that the AND-tree silently accepts. Verification: the disabled-segment configuration must be a first-class test — it is the only configuration where the identity-element bug is visible.

**Reference implementation**: common_cells `cc_stream_join` — `NumInp` inputs, output valid only when all input valids are asserted (the AND-tree of valids with ready broadcast; it instantiates `cc_stream_join_dynamic` with `sel_i` all-ones, whose `ASSERT_INIT(n_inp_0, NumInp >= 1)` guard only requires at least one input — the identity-element contract is the *caller's* obligation, not something the guard enforces): https://github.com/pulp-platform/common_cells/blob/master/src/cc_stream_join.sv

## 8. Conditional Instantiation (Generate-If)

**Recognition**: `if (NUM > 0) begin` wrapping a sub-module instance.
**Else-block**: Hardwires safe defaults (`'0`, `e_COH_I`, `1'b1` for AND-tree compatibility).

**Design intent and trade-offs**: Conditional instantiation is the *configuration boundary*: a parameter decides whether a sub-module exists at all, so the design's resource footprint (and its bug surface) is a function of configuration. The intent is honest elision — at NUM=0 the instance's area, clock, and reset fan-out must not exist — and the price is that every consumer of the module's outputs must have a defined value when the module is absent. The `else` block is where the pattern lives or dies: its hardwired defaults are a *contract* with the downstream logic — `'0` for data, the invalid state for enums, and critically `1'b1` for signals feeding AND-trees (§7) versus `1'b0` for OR-trees (§3). The defaults must be chosen per destination operator, not uniformly. The verification consequence is structural: the NUM=0 (and NUM=1) configurations are *different netlists* from NUM=4 — different timing, different logic — and the "zero or one or many" boundaries are exactly what parameterized regressions skip.

**Reference implementation**: common_cells is full of generated degenerate branches: `cc_fifo` (`if (Depth == 0) begin : gen_pass_through` — zero-register wire FIFO, *rejected* at elaboration by `ASSERT_INIT(depth_0, Depth > 0)`) and `cc_shift_register_gated` (`if (Depth == 0) ... assign valid_o = valid_i` — pass-through) for the *module-degenerate* form, and `cc_lzc` (`if (Width <= 1) begin : gen_degenerate_lzc`) for the *size-degenerate* form — each with the consuming logic adjusted per branch: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv
