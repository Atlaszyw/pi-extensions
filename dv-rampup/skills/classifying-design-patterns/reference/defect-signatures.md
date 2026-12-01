# Defect Signatures — Code Shapes That Are Bugs

Recognition priors for defects, not design patterns. Every entry is a **code shape** you can look for plus the condition under which it actually bites.

**Read this file on every module.** Unlike the domain files, defects are not confined to a subsystem.

## The organizing question: who can actually catch it?

Most of these survive functional simulation. Classifying a defect is only half the finding — the other half is naming the engine that can prove it, because "add a test for it" is the wrong recommendation for two thirds of this list.

| Exposure class | Caught by | Defects |
|---|---|---|
| Static code shape | lint | §1 |
| Physical timing at a clock boundary | CDC / RDC tools | §2 |
| Simulator's optimistic 4-state semantics | X-prop sim, gate-level sim | §3 |
| Only at untested parameter values | boundary-config elaboration | §4 |
| Only against a real, adversarial partner | protocol formal / SVA / directed | §5 |

When you report a defect from this file, state its exposure class. A finding that says "functional DV cannot catch this; needs CDC" is actionable. A finding that says "add a test" for a metastability bug is not.

**This list is not exhaustive.** Record any suspicious shape you cannot name, with the condition you think would expose it.

---

## 1. Statically visible — lint catches these

Lint rule names below are Verilator's unless noted; they map closely onto commercial equivalents.

**Combinational feedback loop** — `UNOPTFLAT`. A combinational signal reachable from itself through an unbroken comb-only chain (`assign x = {x[1:0], in};`, or `a→b→c→a` across `always_comb` blocks). Simulators iterate until settle, so RTL sim converges and passes; silicon gets an oscillator, or synthesis silently breaks the loop with a latch and changes behavior.

**Which design intent this violates**: Every combinational block is contracted to be a *function* of registered inputs and other comb signals in a single sweep — the "one settled value per cycle" contract that all same-cycle consumers (handshake readiness, decode, Moore/Mealy outputs of fsm-patterns) assume. A feedback loop asserts that a signal's value in the current cycle depends on itself, so there is no settled value, and synthesis's latch-breaking is the tool silently substituting a storage device for the combinational function the design intended.

**Unintended latch** — `LATCH`, Verible `case-missing-default`. A comb block where some assigned variable is not assigned on every path: an `if` without `else`, a `case` without `default`. Functional sim looks correct as long as the missing branch is never taken with a stale value in the register. Also breaks ATPG (latches need special handling) and complicates timing closure.

**Which design intent this violates**: The `always_comb` block is written under the "assign on every path" convention — every variable must get a value before the block ends, so its output is a pure combinational function (the Mealy/full-decode intent of computation-patterns §4 and fsm-patterns §3). The latch substitutes *implicit state*: a storage device nobody designed, whose value persists across cycles and defeats the same-cycle contract of the consumer, plus a timing obstacle (latch transparency) that the physical design never budgeted for.

**Blocking assignment in a sequential block** — `BLKSEQ`, Verible `always-ff-non-blocking`. `=` inside `always_ff`. Per Cummings (SNUG 2000, *Nonblocking Assignments in Verilog Synthesis, Coding Styles That Kill*), results depend on procedural statement order and inter-block scheduling; simulation may match intent by luck, then diverge under a different simulator's ordering or after synthesis, which assumes flop semantics regardless.

**Which design intent this violates**: Flops are contracted to *parallel-update semantics*: every register captures the value present at the edge, independent of statement order — the "all `<=` update together" convention that registered Moore outputs (fsm-patterns §1) and pipeline registers depend on. Blocking assignment inside the sequential block re-introduces intra-block ordering dependence, so the simulated timing is a function of statement order and simulator scheduling, not of the hardware the block describes.

**Nonblocking assignment in a combinational block** — `COMBDLY`, Verible `always-comb-blocking`. `<=` inside `always_comb`. Outputs lag by a delta cycle, so a consumer reading within the same clock period sees stale data — a schedule-order race that edge-sampling testbenches never observe.

**Which design intent this violates**: Same-cycle visibility — the contract that a combinational output is readable in the very cycle its inputs change (arbiter grants, decoder enables, handshake readiness) — is the point of `always_comb`. The nonblocking assignment makes the output lag one delta cycle, so every same-cycle consumer reads the previous value; the delay is invisible to edge-sampling sims but the hardware has no "delta", so synthesis removes the artifact and the netlist no longer matches what was simulated.

**Multiple drivers** — `MULTIDRIVEN`. The same variable assigned in more than one `always` block, or an `always` plus a continuous assign. In simulation the last driver in scheduling order silently wins; in the netlist this becomes contention or an unintended priority network matching neither driver's intent.

**Which design intent this violates**: Single-ownership — every signal has exactly one writer whose logic is the whole story of that signal's value (the "one always block per variable" rule that keeps a signal's intent reviewable and its timing arc defined). Multiple drivers break the contract in both directions: the simulator's arbitrary scheduling order picks a winner the designer never chose, and the synthesis result is a resolution function that matches neither driver's intended semantics — the mutual-exclusion invariant that debug-patterns §3 asserts is precisely the "exactly one active driver" guarantee this defect undermines.

**Incomplete sensitivity list** — legacy `always @(a or b)` reading a signal not in the list. Check by diffing listed signals against every identifier read in the block. The block fails to re-evaluate, showing stale outputs that real level-sensitive logic never produces. `always_comb` is immune by construction, so the real fix is the style, not the list.

**Which design intent this violates**: Re-evaluation on *every* input change is the defining contract of level-sensitive combinational logic — the "function of its inputs" intent of computation-patterns. An incomplete list makes the block's output a function of *when it happens to be re-evaluated*, so two situations with identical inputs can produce different outputs; the simulation is modeling a nonexistent "output holds" behavior, and silicon (which re-evaluates continuously by physics) diverges from the model.

**casex wildcard trap** — `CASEX`, `CASEWITHX`. `casex` treats X/Z **in the selector** as wildcards, so an uninitialized or corrupted selector happily "matches" a don't-care item that was never meant to fire, manufacturing an illusion of correctness. Prefer `casez` with `?`. The same paper family (Cummings, SNUG 1999, *full_case parallel_case, the Evil Twins*) covers the pragma version: `full_case`/`parallel_case` assert completeness and non-overlap that the simulator does not enforce, so synthesized hardware and RTL sim diverge exactly when the assertion is false.

**Which design intent this violates**: A case selector is a *decode* — the exact-match semantics of the decoder pattern (computation-patterns §3, interface-patterns §2) where an X or illegal encoding must produce "no match / error", never a spurious match. X-as-wildcard inverts that intent: the unknown value is rewarded with a defined (wrong) outcome, so X never propagates and the sim shows a coherent system operating on corrupted state — exactly the X-optimism failure mode of §3, and the exact behavior `unique case` (used throughout common_cells) exists to make an error instead of a silent match.

**Overlapping case / implicit priority** — `CASEOVERLAP`. An `if/else if` chain or `casez` with patterns that can both match; the textually first branch silently wins. If the author intended a parallel one-hot mux and added `parallel_case`, synthesis builds a parallel mux that behaves differently from the simulated priority chain. SystemVerilog `unique`/`priority case` is the safe replacement — it reports overlap or no-match at runtime instead of quietly picking one.

**Which design intent this violates**: Every case intends either *exactly-one-match* (the parallel one-hot decode of computation-patterns §2/§3 — all branches disjoint, order irrelevant) or *first-match priority* (the explicit priority mux of interface-patterns §4 — order meaningful). Overlapping patterns are a state where *neither* intent holds: the sim applies textual priority, the synthesized parallel mux applies no priority, and the divergence appears exactly on the overlapping encodings. The mutual-exclusion invariant (debug-patterns §3) is the designed guarantee that overlapping matches never occur — this defect is that guarantee failing silently.

**Signed/unsigned mismatch** — `UNSIGNED`/`SIGNED`. Mixing a signed operand with an unsigned one, or `if (u < 0)` on an unsigned value (always false). Compiles and simulates cleanly, computes the wrong comparison, and positive-range test vectors never expose it.

**Which design intent this violates**: The comparison and arithmetic operators carry the intent of *mathematical order* on the value's true domain — signed comparisons over the two's-complement range, unsigned over the natural range. Mixing the signedness contracts reinterprets the bit pattern under a different order, so the RTL is answering a question nobody asked; the comparison is only wrong in the half of the range (negative values, values ≥ 2^(W-1)) that positive-only vectors never visit, which is why the defect's exposure class is "only at boundary values".

**Width truncation or implicit extension** — `WIDTH`, split into `WIDTHTRUNC` and `WIDTHEXPAND`. LHS and RHS widths differ and Verilog silently truncates or extends. Works for every value that fits the narrow width; fails at a boundary, or after someone widens a signal elsewhere in the hierarchy without realizing this expression depends on the old width.

**Which design intent this violates**: Every expression has an *intended width* — the parameterized width contract of storage-patterns (tag widths, depths, pointer widths sized by `$clog2`/`idx_width`). Truncation asserts "the high bits can never matter", a claim that holds exactly until a boundary value; implicit extension asserts "the extra bits are zero", false for signed values. Both are the silent counterpart of the compile-time parameter guards of debug-patterns §2 — the guard makes an illegal width an error at elaboration; the truncation makes it a wrong value at runtime, and the widening hazard (a bus widened elsewhere invalidating a truncating expression) is a cross-hierarchy version of the same contract break.

## 2. Clock- and reset-boundary defects — need CDC/RDC tools

**These are invisible to functional simulation by construction.** Simulators do not model metastability, so every one of these "works" in every run.

**Crossing with no synchronizer** — a register clocked by `clkA` feeding logic clocked by `clkB` with no intervening 2-flop chain. The failure is a physical setup/hold violation appearing as intermittent, PVT-dependent behavior in silicon only.

**Which design intent this violates**: The single-clock-domain design intent (cdc-patterns §1) — every signal crossing a domain boundary must pass through a synchronizer, because the crossing flop samples during the source's transition window. The synchronizer's cost (2 cycles latency, 2 flops) is the price of the MTBF guarantee; skipping it keeps the latency and area but drops the guarantee, so the crossing "works" only until a physical timing margin is missed — the defect is a designed trade-off (pay for sync) silently taken to zero.

**Multi-bit bus synchronized bit-by-bit** — an N-bit binary value crossed through N independent 2-flop synchronizers rather than Gray-coded or moved as a unit via handshake/FIFO. Each bit resolves independently, so the destination can observe a value that never existed in the source (`0111→1000` sampled as `1111`). Classic cause of a corrupted FIFO pointer and a false full/empty.

**Which design intent this violates**: The "one bit changes per transition" gray-encoding intent (fsm-patterns §5, cdc-patterns §3) — multi-bit values cross as *codes with single-bit transitions* (gray) or as *units* (handshake/FIFO) precisely so that an in-flight sample can never be a bit-corrupted mixture. Parallel 2-FF chains defeat the intent of every one of those schemes: the destination sees a *bitwise mixture* of the old and new values, and because the mixture is a legal-looking value, the corruption is silent — the exact failure the async-FIFO pointer design exists to make impossible.

**Fast pulse lost across a slower domain** — a single-cycle pulse fed through a plain 2-flop synchronizer to a slower clock. If no destination edge lands while the pulse is high, the event vanishes with no error and no X. Needs toggle/level conversion.

**Which design intent this violates**: The pulse/edge-crossing intent (cdc-patterns §5) — an event must be carried by something a slower domain *cannot miss*: a level held for the ack round-trip, or an edge converted and reconstructed. A 2-FF chain only synchronizes *levels*; feeding it a pulse asserts "the event will still be there when sampled", which is false at any frequency ratio where the pulse is shorter than the destination period. The synchronizer was designed for a level-holding discipline, and the pulse is that discipline's violation.

**Reset domain crossing (RDC)** — one reset fanning out unsynchronized into flops of multiple clock domains. Assertion may be async safely, but **de-assertion must be synchronized per domain**, or domains leave reset on unpredictable relative cycles. Functional sim resets everything cleanly at time 0 and can never reproduce it; it shows up as silicon-only startup failures.

**Which design intent this violates**: The per-domain reset-release intent (cdc-patterns §6) — reset is asserted asynchronously but released synchronously *within each domain*, so every flop exits reset on its own domain's edge with the reset-tree delay budgeted. One unsynchronized reset shared across domains asserts "all domains observe the release in the same cycle", which is physically false; the result is domains starting at arbitrary relative offsets — the startup phase the whole reset design exists to make deterministic.

**Async reset release not synchronized** — `always @(posedge clk or negedge rst_n)` with `rst_n` straight from an external source. A de-assertion edge inside the recovery/removal window metastabilizes the flop. This is a timing-check class (`$recovery`/`$removal`) with no equivalent in zero-delay simulation.

**Which design intent this violates**: The async-assert/sync-release contract (cdc-patterns §6) — asynchrony is a one-way deal: assertion must work with the clock stopped, but *release* must be re-synchronized through a reset synchronizer so the de-assertion edge lands outside the recovery/removal window. Feeding the raw external reset straight to flops keeps the "async assert" half of the design and drops the "sync release" half; the metastable exit-from-reset corrupts the very first state the FSM depends on — the reset-defined power-on value that fsm-patterns §6's implied-reset-gap intent guarantees.

## 3. Hidden by the simulator's optimism — need X-prop or gate-level

**X-optimism in case/if decisions** is the single largest "passes RTL sim, fails silicon" category. When a `case` or `if` selector is X, no branch strictly matches, so the simulator **holds the previous value** instead of propagating X — masking genuinely undefined behavior. Real 2-state silicon instead resolves to a concrete, possibly wrong, value and propagates it. Catching this needs X-propagation-aware simulation (XPROP in VCS/Xcelium — off by default, ~15-20% slower), gate-level sim, or a formal X-optimism app.

**Which design intent this violates**: The conservative `x-assign 0` / X-propagation intent — undefined values must *spread* so that corrupted state is loudly visible (X in outputs, assertion failures on `$isunknown`) instead of quietly resolving. An X in a selector is the system's way of saying "this branch decision is undefined"; the simulator's hold-previous masks it into a stable, apparently-functional state, converting a real corruption into a passing test — the X-optimism note in the casex entry (§1) is this same intent defeated in the `casex` encoding, and the "recovering default" of fsm-patterns §6 is the designed response that this defect prevents from ever being exercised.

**Incomplete reset** — the reset branch assigns only a subset of the registers the block assigns. Collect LHS targets under reset versus overall; anything missing is a candidate. The un-reset register holds X in sim and an arbitrary power-on value in silicon. Testbenches usually mask it by driving enough traffic to overwrite the register before checking; it surfaces on a reset-then-immediately-read sequence, and RTL X-prop and gate-level sim disagree about it.

**Which design intent this violates**: The reset-completeness intent (fsm-patterns §6 implied reset gap) — every state-holding element must have a defined post-reset value, because "after reset" is the baseline every protocol sequence and coverage model builds on. An un-reset register makes that baseline X in sim (poisoning everything downstream until overwritten) and *arbitrary* in silicon; the arbitrariness is the physical counterpart of the simulator's X, and the two disagree exactly at the reset-then-read boundary where the design's reset contract is supposed to hold.

**SRAM same-address read/write collision** — a port writes address A while another reads A, with no explicitly defined collision policy. The behavioral model implements *some* policy by construction, so functional sim is always self-consistently "correct" — but the memory compiler's hard macro may implement a different one or declare the output undefined. No testbench comparing the RTL model to itself can ever detect the mismatch; it requires checking the target compiler's documented behavior and gate-level sim with the real macro.

**Which design intent this violates**: The defined-collision-policy intent of the storage patterns (storage-patterns §1) — a memory's read-vs-write priority is part of its *documented contract* (write-priority, read-priority, or undefined, per the macro's datasheet). The RTL model invents a policy silently; the real macro may implement the opposite one, so the two models of the "same" memory disagree exactly on the access the protocol must handle. The register-file forwarding compare (storage-patterns §2) is the designed form of the same question — made explicit in RTL; the SRAM leaves it implicit, which is the defect.

## 4. Only wrong at parameter values nobody instantiated

**Parameterization boundary degeneracy** — a width `[W-1:0]` legal at `W=1`, where downstream `$clog2(W)` yields 0 and `[$clog2(W)-1:0]` becomes `[-1:0]`. Grep for `$clog2(` used directly to size a range with no `>1` guard, and any `[PARAM-1:0]` where `PARAM` is not asserted positive at elaboration. The unit's own regression instantiates a "normal" size and never sees it; an integrator picking depth=1 builds broken hardware.

**Which design intent this violates**: The parameterized-reuse intent — a module's parameter space is a *promise*: every value the parameters can take (or that the guards of debug-patterns §2 do not reject) must produce working hardware, because the integrator cannot be expected to know that W=1 is secretly illegal. A `$clog2`-derived range that degenerates at W=1 breaks the promise at the most attractive instantiation point (the smallest config), and the `[-1:0]` range is a width the elaborator accepts and the netlist cannot honor. The guard-based legality boundary (debug-patterns §2) and the deliberate degenerate branches (interface-patterns §8 — cc_lzc `Width<=1`, which cc_lzc.sv genuinely handles at `gen_degenerate_lzc`) are the intended way to make the boundary a *designed* state instead of an accidental one — by contrast, cc_fifo's `Depth==0` pass-through branch exists in the RTL but is *rejected* by `ASSERT_INIT(depth_0, Depth > 0)`, a designed refusal rather than a designed branch.

**Generate boundary conditions** — `generate for` with hand-written special cases for `i==0` or `i==N-1`, never elaborated at `N==1` where first and last collapse into one iteration and both special branches must coexist. Regressions instantiate `N=4` or `N=8`; the minimal configuration is structurally different and usually untested.

**Which design intent this violates**: The generate-loop structural-equivalence intent — a `generate for` loop is contracted to produce the same *behavior* for every N, with the edge cases (i==0, i==N-1) written as degenerate handles on the general iteration. At N==1 both special cases land on the same iteration, so the two handwritten exceptions must *compose*; if the author only ever elaborated N≥4, the N=1 netlist is a structure nobody wrote and nobody tested — the composition assumption is the broken promise. This is the generate-side twin of §4's parameter degeneracy, violating the same parameterized-reuse intent.

For both: the remedy is deliberate elaboration at boundary parameters (`N=1`, `N=2`) plus elaboration-time width assertions. Lint does not find these.

## 5. Only wrong against a real partner — protocol and boundary testing

**valid depending on ready** — `assign valid = ... && ready;`, or valid withdrawn in the same cycle ready is sampled low. AXI-style protocols require the source to assert valid independently of ready and hold it until transfer completes; only the destination may condition ready on valid. Violating this creates a circular wait. **Most testbench drivers assert ready unconditionally, which hides it completely** — it appears only against a consumer that generates real backpressure. Assert `valid && !ready |=> valid`, and check valid is not combinationally driven by ready.

**Which design intent this violates**: The valid/ready *causality contract* (handshake-patterns §3) — valid must not be a function of ready, because the handshake's deadlock-freedom proof depends on each side advancing on signals it can observe independently: the source commits on valid, the destination accepts on ready. `valid = f(ready)` makes both sides wait on each other's permission — a circular dependency that only resolves when one side breaks the protocol. The same-cycle-consumer contract (debug §3) and the handshake's designed directionality (only the destination may gate) are exactly what this defect reverses, and it is invisible precisely because the verification environment never plays the adversarial partner role the protocol was designed for.

**FSM illegal state with no recovery** — a state register with more encodings than defined states, and a `case` whose `default` does not force a safe state (or has no `default`). Reset always starts legal, so functional sim never visits the undeclared encodings; they matter under SEU or bring-up glitches. Cummings (*State Machine Coding Styles for Synthesis*) recommends an explicit recovering default. `CASEINCOMPLETE`/`LATCH` catch the missing default structurally; formal reachability proves which encodings are genuinely dead.

**Which design intent this violates**: The FSM recovery intent (fsm-patterns §6) — with N states in M≥⌈log₂N⌉ flops, the 2^M−N illegal encodings are *guaranteed to exist in the hardware*, and the recovering default is the designed answer to "what does the machine do when it lands in one". A hold default or missing default asserts "illegal encodings are unreachable", which is false by construction in silicon (bit-flips, power-on glitches) and unverifiable in sim (reset always starts legal). The default-recovery pattern and this defect are the same design decision taken correctly and wrongly.

**Counter wraparound** — `cnt <= cnt + 1` where comparison logic elsewhere (`cnt == MAX`) assumes a wrap point that may not match the actual bit-width wrap. Correct for the whole normal run; wrong for the single cycle where compare and wrap must align. Needs a coverage bin on the `'1' → '0'` transition, not just long random runs.

**Which design intent this violates**: The counter/pointer terminate-at-bound intent (storage-patterns §4) — a counter's compare target and its register width are a *matched pair*: the comparison defines the termination, the width defines the wrap, and the design intends them to agree (the `StickyOverflow`/saturation contract). A compare that assumes a wrap the width doesn't produce is the pair disagreeing at exactly one cycle — the design's termination semantics silently become "keep counting through", and only the single `'1'→'0'` cycle distinguishes the two behaviors.

**FIFO full/empty off-by-one** — flags computed from pointer equality alone, with no extra MSB to distinguish full from empty (both are `wr_ptr == rd_ptr`). Shallow tests that never drive to full never hit it. In async FIFOs this compounds with the Gray-code requirement of §2: the CDC tool checks the synchronizer structure but not the flag equations.

**Which design intent this violates**: The pointer-extension intent of FIFO design (storage-patterns §3, cc_ring_buffer's `AddrWidth+1` pointers) — full and empty are *distinct states that compare equal in the address bits*, so the distinguishing information is the extra MSB (or an occupancy counter, cc_fifo's choice). Equality-only flags collapse two legal states into one flag value, so the consumer sees "empty" exactly when the buffer is full (or vice versa) — the one configuration (full) the shallow tests never reach. The flag equation is the storage pattern's designed answer to the ambiguity this defect reinstates.

**Assertion sampled on the wrong clock** — an SVA property using `$past` or a default clocking block whose clocking event differs from the domain of the signals it references. It elaborates and runs without error, then either never fires (permanently "passing", hiding every bug it was meant to catch) or fires spuriously. The danger is specifically that its presence creates false confidence. Check that every signal referenced in a property is in the property's own clock domain or properly synchronized first — standard simulation will never flag an assertion that simply never triggers.

**Which design intent this violates**: The same-domain sampling intent of assertion design (debug-patterns §1's negedge-sampling note, cdc-patterns §1) — a property's clocking event and its referenced signals must share a domain, because the assertion is contracted to observe *the signal's own timing*, not a domain's approximation of it. A wrong-domain clock doesn't fail — it elaborates and runs, and that is the defect: the assertion's presence promises coverage of the invariant while its dead/glitchy sampling delivers none, manufacturing the false confidence that turns a coverage instrument into a liability.

---

## Sources

Verilator warning reference (rule names and exact firing conditions): https://verilator.org/guide/latest/warnings.html
Verible lint rule reference: https://chipsalliance.github.io/verible/verilog_lint.html
Cliff Cummings SNUG papers: *Nonblocking Assignments in Verilog Synthesis* (2000), *full_case parallel_case, the Evil Twins* (1999), *SystemVerilog's priority & unique* , *State Machine Coding Styles for Synthesis* (1998), *CDC Design & Verification Techniques Using SystemVerilog* (2008), *Asynchronous & Synchronous Reset Design Techniques* (2002/2003).
Synopsys VC SpyGlass CDC check categories: https://www.synopsys.com/verification/static-and-formal-verification/vc-spyglass/vc-spyglass-cdc.html

Commercial lint rule names for reset-consistency and memory-collision checks are category-confirmed but not verified as exact strings; treat those two as "a rule of this class exists" rather than a quotable rule name.
