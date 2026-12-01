# Testbench Architecture Decisions

The decisions an architect makes **before any TB code exists**: what predicts expected
behaviour, where checking lives, how the scoreboard compares, what gets reused, and what
emulation forces out of the class-based world. Companion to
[uvm-architecture.md](uvm-architecture.md), which covers the component structure itself —
this file is only the *choices* and their costs.

**Provenance.** **[A]** traceable to a standard, consortium doc, or published paper with
data; **[B]** a named practitioner's stated experience; **[C]** disputed or
tool-dependent — a question to settle on your project, not a rule. Numbers below were
verified against the primary source text.

---

## 1. Reference model strategy

The real question is not "do we need a golden model" but **what has to be predicted, and
how exactly**. Four production answers, each justified by a different constraint:

| Strategy | When it is justified | What it costs |
|---|---|---|
| **ISS in lock-step via DPI** | The DUT executes a defined ISA and you can compare after every retired instruction | Building the DPI control layer; the RM must be steppable, not just runnable |
| **Untimed predictor + async FIFO compare** | A cycle-accurate second model is unaffordable, and transaction order is deterministic | Buffering both sides; giving up cycle-level localization |
| **No reference model — property/classification checking** | Exact prediction is *physically* infeasible (async sampling, metastability, fine time resolution) | You verify derived properties, not values; must define tolerance explicitly |
| **Algorithmic / in-line check** | The correct answer is cheap to compute at the check site | Only works for local, stateless properties |

**Lock-step ISS.** OpenHW's CORE-V-VERIF wraps the ISS in DPI specifically so the
*testcase* — not just the harness — controls it at run time:

> "Wrapping the RM in a DPI layer allows the RM to be integrated into the UVM environment
> and thus controllable via the UVM run-flow." … "Without a comparison to a reference
> model, the pass/fail status of a given simulation is mostly vacuous."
> — OpenHW Group, core-v-verif documentation. **[A]**

That second sentence is the load-bearing one and generalizes past processors: a testbench
whose only verdict is "no assertion fired" has a weak notion of pass.

**Untimed predictor with buffered comparison.** Codasip verified a RISC-V core with an
instruction-accurate (untimed) C++ model against cycle-accurate RTL, and resolved the
speed mismatch in the scoreboard rather than by building a timed model:

> "the asynchronous nature of the C++ ISA model (RTL is cycle-accurate)… when data is
> present in both the golden predictor model FIFO and the DUT FIFO in the Scoreboard, the
> comparison is performed."
> — Zachariasova & Moravec (Codasip), DVCon. **[A]**

**No reference model at all.** CERN's FastRICH ASIC (25 ps resolution, asynchronous TDC)
*rejected* predict-then-compare, because clock-phase and metastability effects make any
exact prediction wrong by construction. They decode DUT output into discrete hits and
classify each as matched / mismatched / ghost / lost against an expected queue, with
explicit ±1-bin tolerance:

> "this approach is poorly suited to FastRICH, where precise prediction of readout data is
> intrinsically difficult due to its extremely fine time resolution and asynchronous TDC
> operation… enabling systematic evaluation of data integrity, without requiring
> deterministic prediction of exact bin placement."
> — Lupi *et al.* (CERN / LHCb), prepared for JINST. **[A]**

The generalizable move: when the exact value cannot be predicted, **check a derived
property with a declared tolerance** instead of abandoning checking. "We cannot predict it"
is not a reason to have no checker; it is a reason to change what the checker asserts.

---

## 2. Where checking lives

**Scoreboard and SVA are complementary because they fail differently.** A scoreboard
localizes an error only to a transaction boundary, often many cycles after the root cause;
an assertion localizes to the clock but costs simulation time every tick:

> "the scoreboard is incapable of checking and verifying more detailed protocol violations,
> down to the clock cycle level… this leads the debugging process to be lengthy and
> painful." … "the simulation has a performance penalty after turning on all concurrent
> assertions, since these concurrent assertions are… checked every clock tick."
> — Hui K. Zhang (Broadcom), *Calling All Checkers*, DVCon. **[A]**

Their resolution is worth stealing: keep detailed SVA **dormant by default** and enable it
via `uvm_config_db` only after the scoreboard flags an interest point — paying the
cycle-accurate cost only inside the debug window.

**Where the scoreboard taps the stream is genuinely contested** — and the choice
determines which bug class is even *reachable*:

- Tap at the **bus monitor / DUT pins**: matches what actually happened at the interface,
  and reuses cleanly at higher levels.
- Tap at the **sequencer / generation side**: simpler (no monitor-to-object translation),
  but the checker then sees the *intended* stimulus. That catches driver-corruption bugs
  the monitor tap would miss — because with a monitor tap, DUT and checker both observe
  the same corrupted signal and agree.

Practitioners argue both sides on the Verification Academy forum. **[C]** — decide it
deliberately per project; the trade is *reuse* against *driver-bug observability*.

---

## 3. Scoreboard patterns

SyoSil's open-sourced UVM scoreboard framework (DVCon Europe 2014 Honorable Mention;
Apache 2.0) encodes three decisions worth adopting even if you don't use the code:

**Make the compare algorithm a swappable strategy, not hardcoded logic.** How strict the
comparison can be is a function of how DUT-accurate the reference model is:

> "This algorithm might range between a precise in-order and a relaxed out-of-order compare,
> depending on how well the reference model is DUT accurate." **[A]**

**Designate one queue primary (trigger), the rest secondary (trailing).** Normally the slow
timed model drives evaluation and the zero-time model trails:

> "A time consuming RTL model will typically be set as primary mode, whereas a zero-time
> transactional reference model will be set as secondary queue." **[A]**

**Avoid the "expect function" pattern; keep REF and comparator separate.** A single blocking
`expect()` callback structurally limits you to checking exactly one model and welds
prediction to queue management. Splitting REF (produces expected transactions) from SCB
(queues and compares only) lets one scoreboard check several models at once — RTL,
gate-level, SystemC, FPGA — and reuse the SCB at a higher level:

> "the use of such a non-blocking function imposes numerous modeling restrictions. Most
> notably, only one model can be checked, namely the DUT… we specifically choose not to
> employ the 'expect' function concept." **[A]**

**One corollary is a real bug source:** the REF must *copy* the transaction it receives,
never mutate it —

> "It is mandatory for the REF to create its own transaction… as altering the transaction
> received from the analysis port will also alter the transaction received by the SCB from
> the DUT." **[A]**

Because both REF and SCB subscribe to the same analysis port, mutating in place silently
makes expected and actual identical — a self-fulfilling pass. Reported payoff for the
framework: "approximate 15% code reduction compared to creating the scoreboard from
scratch." **[A]**

Also plan **per-queue timeouts**: without one, a dropped transaction is invisible — the
queue simply never matches, and nothing declares an error.

---

## 4. Agent partitioning

**Keep reference-model control in its own agent, with zero pass/fail logic.** core-v-verif
separates RVFI (monitor watching retirement) from RVVI (reactive driver stepping the RM),
deliberately keeping verification decisions out:

> "The RVVI itself does not attempt to verify processor functionality. That testbench
> functionality should be handled by the processor UVM environment. The RVVI simply provides
> control and monitoring for a Reference Model."
> — OpenHW Group. **[A]**

That separation is what makes the RM-control layer reusable across unrelated cores.

**Layer the agents, not just the sequences, for stacked protocols** — with pass-through
sequences and delayering monitors, so each layer is independently peer-to-peer testable:

> "A reusable and scalable implementation for verifying layering protocols is achieved
> through (1) layering agents, (2) layering drivers, and (3) delayering monitors… Such a
> setup can verify individual layers with a peer-to-peer testbench (block level) and also
> use the complete protocol stack to run top-level scenarios."
> — Chauhan & Kaire (Broadcom), Ganti & Deb (Synopsys), SNUG. **[A]**

This requires **adaptive drivers with explicit control knobs** (e.g. disable automatic ACK
or retransmit), or error-injection sequences end up fighting the driver's own protocol
compliance.

**Buy-vs-build VIP.** The framing worth keeping is that the decision is about *maintenance
burden*, not first-version cost. Note the available source is a vendor that sells VIP and
offers **no cost or ROI data** — treat as advocacy, not evidence. **[B]**

---

## 5. Stimulus strategy

**Constrained-random has a measured point of diminishing returns.** See
[verification-planning] `reference/coverage-closure.md` for the Samsung/Cadence numbers —
20 regression iterations reached 94.84%, four more added 1.43 pp. The architectural
consequence is that the TB must make *targeted* stimulus cheap to add later; a design that
can only be steered by seed is a design that cannot close.

**Portable Stimulus does not remove the checker decision.** PSS raises stimulus to the
scenario/SoC level, but has no checking constructs:

> "There are no specific language constructs built into PSS to facilitate checking –
> external foreign-language code (reference models, checkers) to compute expected results
> during stimulus generation or in run-time."
> — Mike Bartley (TVS), DVCon tutorial. **[A]** *(verifiable against the PSS LRM)*

So adopting PSS changes §1 and §2 not at all — plan the reference model and checker
independently of the stimulus decision.

---

## 6. Where coverage is collected

No single UVM-prescribed location; it is a **scope** decision:

> "Agent-specific functional coverage, implemented within subscribers connected to
> individual agents, can collect coverage data for individual interfaces." … "Coverage
> collector components that receive transactions from multiple agents can cross data from
> multiple DUT interfaces." … "Code for the stimulus generation, drivers, monitors, the
> coverage model and the checkers should be complete and debugged before starting to
> accumulate functional coverage information."
> — Doulos, Easier UVM CDV guide. **[B]** *(training-company methodology)*

That last clause is a scheduling decision, not a coding one: **coverage numbers collected
while the environment is still being debugged are noise**, and worse, they get quoted in
status meetings. Decide when coverage goes live and say so in the architecture document.

Placement rules (not in the monitor; in a component not a transaction; construct in the
constructor) are in [writing-coverage-code] `reference/sampling-and-selfcheck.md`
§Placement rules.

---

## 7. Reuse and scalability

**Reuse whole environments, not components, if the design will scale.** Infineon integrated
50+ IP testbenches bottom-up into one SoC-level radar environment:

> "reuse of components rather than environments is more common… can easily lead to scaling
> issues… However the advantages of reusing complete environments outweighs the challenges."
> — Tanvir, Brosch, Siddiqi (Infineon / EPOS), DVCon. **[A]**

Two concrete enablers from the same work:

- **A global check-enable knob, plus selective enables** for checks that are meaningful at
  IP level but not in system context. Reported result: "no significant performance impact
  was observed/measured" with 50+ testbenches integrated; estimated effort reduction "at
  least 30%." **[A]**
- **Register maps added as sub-maps with a configurable offset**, never hardcoded — so the
  same IP environment drops into a different SoC at a different address:
  > "The maps of lower level blocks are then added as a sub-map of the top register block map
  > with a configurable offset." **[A]**

**Do not replace the processor with a BFM at SoC level.** Freescale routes UVM/RAL
transactions through a shared-memory handshake so an IP-level sequence becomes a real
instruction executed by the actual core — eliminating the usual "rewrite the IP sequences as
C tests" cliff:

> "There is no need to replace the processor core with a bus functional model (BFM) as is
> sometimes done in traditional SoC verification environments." … the block-level driver is
> simply set `UVM_PASSIVE` "without changing the existing environment."
> — Gupta, Prasad, Goyal, Jain, Verma (Freescale), DVCon. **[A]**

---

## 8. Emulation forces the architecture

If emulation is in the plan, the partition is decided **up front**, because it determines
what a change costs. Mentor's dual-domain split keeps all test control, stimulus, reference
model, checkers, and coverage on the untimed class-based side; only BFMs/drivers/monitors
cross into synthesizable HDL, communicating solely through transactors — and only HDL-side
changes force an emulation recompile. **[A]** (van der Schoot, Mentor, DVCon India)

**But the reference model may have to leave the testbench top entirely.** Codasip found
that cross-domain *data movement*, not compute, was the bottleneck:

> "having the golden predictor model and Scoreboard comparison as part of the software
> test-bench is not effective, as moving the content of transactions, registers and memories
> between the emulation top-level and the test-bench top-level negatively impacts the runtime
> performance. Thus we decided to locate the predictor outside of the test-bench top-level."
> — Codasip, DVCon. **[A]**

Their measured trajectory: a pure-emulation ceiling estimated at **"at least 100 times"**
acceleration; program *loading* alone initially cost **25×**; after moving the predictor
out, adding transactors, and using vendor memory-loading blocks, the environment reached
**75×**. The architectural lesson is that per-transaction comparison across the
hardware/software boundary is the thing that does not survive emulation — batch the
comparison instead.

---

## Sources

- OpenHW Group, core-v-verif environment documentation —
  https://docs.openhwgroup.org/projects/core-v-verif/en/latest/cv32_env.html
- Andersen, Jensen, Steffensen (SyoSil), *Versatile UVM Scoreboarding*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/versatile-uvm-scoreboarding-us-paper.pdf
- Zachariasova & Moravec (Codasip), *UVM-based Verification of a RISC-V Processor Core Using
  a Golden Predictor Model and a Configuration Layer*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/uvm-based-verification-of-a-risc-v-processor-core-using-a-golden-predictor-model-and-a-configuration-layer.pdf
- Zhang (Broadcom), *Calling All Checkers: Collaboratively Utilizing SVA in UVM-Based
  Simulation*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/calling-all-checkers-collaboratively-utilizing-sva-in-uvm-based-simulation.pdf
- Lupi *et al.* (CERN/LHCb), FastRICH ASIC verification — https://arxiv.org/abs/2511.03857
- Tanvir, Brosch, Siddiqi (Infineon/EPOS), *One Testbench to Rule Them All*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/one-testbench-to-rule-them-all-paper.pdf
- Gupta *et al.* (Freescale), *Bring IP Verification Closer to SoC*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/bring-ip-verification-closer-to-soc-scalable-methods-to-bridge-the-gap-between-ip-and-soc-verification.pdf
- Chauhan, Kaire (Broadcom), Ganti, Deb (Synopsys), *Layering Protocol Verification*, SNUG —
  https://www.synopsys.com/content/dam/synopsys/services/whitepapers/layering-protocol-verif.pdf
- van der Schoot (Mentor), *UVM and Emulation*, DVCon India —
  https://dvcon-proceedings.org/wp-content/uploads/UVM-Emulation-Creating-SystemVerilog-UVM-Testbenches-for-Simulation-Emulation-Platform-Portability-to-Boost-Block-to-System-Verification-Productivity.pdf
- Bartley (TVS), *Portable Stimulus Standard: Promises and Pitfalls of Early Adoption*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/portable-stimulus-standard-the-promises-and-pitfalls-of-early-adoption.pdf
- Doulos, Easier UVM CDV methodology —
  https://www.doulos.com/knowhow/systemverilog/uvm/easier-uvm/easier-uvm-deeper-explanations/coverage-driven-verification-methodology/

**See also:** [uvm-architecture.md](uvm-architecture.md) (component structure) ·
[verification-planning] `reference/coverage-closure.md` (the diminishing-returns data) ·
[writing-coverage-code] `reference/sampling-and-selfcheck.md` (coverage placement rules).
