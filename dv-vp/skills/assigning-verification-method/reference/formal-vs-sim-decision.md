# Formal vs Simulation: Decision Guide (copy-ready)

Turn the sim/formal judgment call in [assigning-verification-method] into a lookup. This is the copy-paste layer: match the feature to a row, read off the engine. Backed by three fully-verified DVCon papers (sources at bottom).

## Contents
- Decision table (feature trait → engine)
- Formal-friendly vs formal-hostile design traits
- Making a block formal-friendly (design-side levers)
- Bounded-proof sign-off: is depth N enough?
- Abstraction menu (when formal won't converge)
- Sources

## Decision table (feature trait → engine)

| Feature trait | Engine | Why |
|---|---|---|
| Control logic, arbitration, FSM, protocol compliance | **Formal** | Corner cases "impossible to simulate all"; many concurrent ops to one destination |
| Deadlock / livelock / starvation / fairness | **Formal** | Needs exhaustive sequence search (see [archetype-control-arbiter.md]) |
| Concurrent requests to a shared resource (e.g. N CPUs → M banks) | **Formal** | State space too large for directed sim |
| Datapath / algorithmic correctness (crypto, compression, FP) | **Simulation** | Isolate & swap in a SW/reference model; formal chokes on multipliers |
| Deep-sequence / high-latency end-to-end behavior | **Simulation** | Sequential depth defeats formal convergence |
| Numeric/data value space | **Simulation** (constrained-random) | Hit combinations via randomization + coverage closure |
| Mixed-signal / analog behavior | **Simulation** | Formal not applicable |

**The complexity signal is COI size + internal connectivity, NOT gate/flop count.** A 7-stage pipeline with one thread per stage is well-suited to formal; the same gate count with same-thread multi-stage bypasses is much harder. Grade by connectivity, not size.

## Formal-friendly vs formal-hostile design traits

Use this to predict whether a feature will converge before you assign it to formal.

**Friendly (assign to formal):**
- Small leaf block from a functionally-partitioned hierarchy (enables assume-guarantee up the tree)
- Clean, explicit interfaces — no implicit info transfer (add an explicit `priority` signal rather than inferring it from cmd+length)
- Small cone-of-influence with **low connectivity** inside it
- Symmetry/replication (a 256-bit data-independent bus reduces to 1 bit)
- Regular, parameterizable structure (scale a 16-client arbiter down to 4; an 8-bit credit counter to 3-bit — preserving full/empty/rollover corners)
- Has design invariants you can assert as intermediate proof points (one-hot, "FIFO never full", grant-within-N)

**Hostile (keep in simulation, or abstract first):**
- Deep counters, large memories/FIFOs, datapath multipliers
- Large state space **with** high internal connectivity
- Monolithic event-driven FSM mixing unrelated concerns (runt/framing/parse) → cross-dependent properties
- Datapath tangled with control (isolate the datapath so it can be model-swapped)

## Making a block formal-friendly (design-side levers)

If a feature belongs in formal but the block is hostile, these are the design-review asks (map each to who reviews it):

| Guideline | Review owner |
|---|---|
| Functional paradigm (partition into small leaf blocks) | Micro-arch |
| Clean interfaces (explicit signals) | Interface review |
| Bounded state space | Micro-arch + formal testplan |
| Symmetry / replication | Micro-arch + formal testplan |
| Parameterization (scale-down) | Formal testplan |
| Design invariants as assertions | Assertion / coverage plan |
| Datapath/control code separation | Code review |
| Error isolation across uncorrelated contexts (verify one, black-box others) | Func-spec + micro-arch |

Error isolation is only valid if an error in one context provably cannot affect another (e.g. per-context MESI).

## Bounded-proof sign-off: is depth N enough?

Formal often gives a **bounded** proof, not a full one. A bounded proof to depth N guarantees the shortest failure is > N. It is sign-off-equivalent to a full proof **if all interesting behavior is observed within N cycles**. Determine the required depth with these 6 steps:

- **A. Latency analysis** — put a cover on output-valid; its depth is a lower bound and exposes hardware-init latency.
- **B. Micro-architectural analysis** — min cycles to fill each FIFO / traverse each FSM / walk each linked-list. (Example: an 18-entry FIFO → 4 + 17 = 21 cycles.)
- **C. Corner-case covers** — cover the interesting corners; filter out unrelated structures (don't require unrelated FIFO-full + counter-rollover together).
- **D. Formal coverage** — check line/expr/FSM/toggle coverage is reached within the achieved bound (100% toggle at 21 cyc validated a 24-cyc target).
- **E. Bugs-during-FV** — track the depth of each counterexample; first CEX at N with no new fails through N+6 → N+6 is the required depth. Watch multi-mode designs and multiples-of-latency.
- **F. Safety nets** — sim bugs, hybrid regression, a non-BFS engine as backup.

Add a small safety margin (a real case went 21→24). **Under-constrain inputs** to lower the required depth: if the design is oblivious to transfer count, allow >256 AXI transfers so the bound drops far below 256.

## Abstraction menu (when formal won't converge)

Sound abstraction **adds** behavior, never removes it → no false positives, only debuggable false negatives.

- **Localization / cut-points** — cut off logic outside the property
- **Counter abstraction** — n-bit counter → {0, 1, ≥2}
- **Tagging** — track one symbolic tag through the design
- **Memory abstraction** — large memory → a single line
- **Black-boxing** — replace a sub-block with a free/constrained input (open = under-constrained, stuck-at = over-constrained — see [archetype-control-arbiter.md])
- **Reset abstraction / warm start** — load a simulation timestamp as the start state

A real case (OpenSPARC CCX): counter + data-width abstraction → 600,000× speedup, required depth 24→9.

## Sources (all fully verified from source text)

- "Design Guidelines for Formal Verification" — Anamaya Sullerey, Juniper Networks, DVCon. (formal-friendly design; guideline→review table)
- "Never too late with formal: Stepwise guide…" — Jain, Gupta, KiranKumar et al., Intel, DVCon. (how to apply formal; constraint strategy; convergence techniques)
- "Sign-off with Bounded Formal Verification Proofs" — Kim, Park (Samsung); Singh, Singhal (Oski), DVCon. (bounded-proof sign-off 6-step; abstraction menu)
