---
name: designing-tb-architecture
description: Produce a testbench architecture decision document for a unit-level module — agent partitioning, checker strategy, reference model choice, stimulus approach, coverage collection points. Use after the coverage model is planned, when designing a UVM testbench architecture, deciding checker/scoreboard strategy, choosing a reference model, or planning TB structure before writing any TB code. Outputs decisions and rationale, NOT code.
---

# Designing the TB Architecture

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the decision frameworks, trade-off analyses, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect decisions that cascade through all subsequent verification stages.

**Gate check:** Before you make a single architecture decision, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/architecture-decisions.md` | Reference-model strategy (lock-step ISS / untimed predictor / no model), checker placement, scoreboard compare strategies, agent partitioning, PSS, reuse across hierarchy levels, emulation impact — sourced to DVCon/SNUG papers and production environments (OpenHW, Infineon, Codasip, Freescale, CERN). Without it, each decision section below is a blank page instead of a structured choice with known alternatives. |
| `reference/uvm-architecture.md` | UVM component roles reference + a fully worked example decision doc for `l2_evict_manager`. Without it, you lack the filled-in decision doc to mimic and the UVM component reference to consult. |

Produce a **TB architecture decision document** for a unit-level module. This step answers "how to verify" — carrying over from the "what to verify" produced by [extracting-verification-features].

**Output boundary**: emit **decisions and rationale** only, not code. Code is a downstream implementation concern. The document must let an implementer build from it with no ambiguity left at the architecture level.

## Decision document structure

> **UVM component roles + a fully worked example**: if you're unsure what each UVM component does or want a filled-in decision doc to mimic, see [reference/uvm-architecture.md] — Part 1 is the component reference, Part 2 is a complete decision doc for `l2_evict_manager`.

> **The decisions themselves, with published trade-offs**: [reference/architecture-decisions.md] — reference-model strategy (lock-step ISS / untimed predictor / no model at all), where checking lives, scoreboard compare strategies, agent partitioning, PSS, reuse across hierarchy levels, and what emulation forces out of the class-based testbench. Sourced to DVCon/SNUG papers and production environments (OpenHW, Infineon, Codasip, Freescale, CERN), each finding graded by provenance. Consult it when a section below is a genuine fork rather than a fill-in.

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect decisions caused by skipping reference material cascade through all downstream stages.

Copy this skeleton and fill in decisions + rationale section by section:

```
TB Architecture Decision Document: <module>
- [ ] 0. Plan statistics block (paste `vplan.py stats`, digest included)
- [ ] 1. DUT interface list and agent partitioning
- [ ] 2. Stimulus strategy (directed / constrained random / mixed) — populates `Gen` column
- [ ] 3. Checker strategy (scoreboard / reference model / assertions) — populates `Chk` column
- [ ] 4. Reference model selection
- [ ] 5. Coverage collection points
- [ ] 6. Reset/config/clock infrastructure
- [ ] 7. Reuse boundary (which assets are reused by upper levels)
```

**Never hand-count the plan.** Section 0 is the verbatim output of
`python3 $VT/vplan.py stats <db>`, digest line and
all, and every count elsewhere in the document is read off that block.

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

The reason is that this document outlives the numbers in it. `validate` lints the vPlan;
nothing lints this file. One production document stated the feature count and the Method and
Priority splits correctly on the day it was written — the review stage then added two rows
and re-ranked four, and six numbers went stale behind a green gate. With the block pasted in,
the gate re-runs `vplan.py stats` and compares one digest instead of re-auditing prose.

## 1. Interface list and agent partitioning

- List every DUT interface (directly reuse the output of the 4th pass, interface-contract extraction)
- Each interface → one UVM agent (driver+monitor+sequencer)
- Annotate each agent's direction: active driving / passive listening (passive)
- **Prefer off-the-shelf VIP for protocol interfaces** (AXI/ACE have standard VIP), do not roll your own
- Measured example (`l2_evict_manager`): backend evict interface (active driving), snoop channels ×NoMstPorts (response agent), ACE downstream interface (passive listening + slave-side response)

## 2. Stimulus strategy

Summarize against the vPlan's Test Type column:
- Constrained random as the mainstay (hitting combinations + coverage convergence) — most unit-level features
- Directed tests to fill in the obscure scenarios random cannot hit (the scenarios produced by the 6th pass's destructive questioning often need directed tests)
- Error-injection infrastructure (the error-injection features judged "must be unit level" in the 8th pass — ECC errors, protocol violations — need dedicated injection channels, which must be designed in here)
- Constraint hierarchy of randomization: who is randomized (address, data, timing interval), and how the constraints are layered

## 3. Checker strategy

Land each feature's Pass/Fail Criteria (a vPlan column) onto a concrete mechanism:
- **Reference model comparison**: first choice when there is a golden model ("only correct when design runs correctly")
- **Scoreboard**: transaction-level in/out comparison
- **SVA assertions**: timing contracts, protocol compliance, "must be within N cycles" (the 4th pass's contracts, and features tagged as assertions in the archetype)
- **End-to-end vs local**: make it clear which segment each checker watches

**Key**: every coverpoint must have a corresponding checker as fallback ([planning-coverage-model] item 4), otherwise coverage is false green. List the "coverpoint ↔ checker" correspondence clearly here.

## 4. Reference model selection

- Is there an off-the-shelf golden reference (ISS, C model, previous-generation TB's ref model)?
- Accuracy level: cycle-accurate vs transaction-level vs data-correctness only
- If self-built: model to what granularity (just enough for the checker, no over-modeling)
- Measured examples: cache coherence needs a ref model that can track MESI state; ECC needs an independent encode/decode golden model

## 5. Coverage collection points

- Carry over the covergroup plan from [planning-coverage-model], marking which component each covergroup hangs on (agent monitor / scoreboard / standalone subscriber)
- Multi-interface cross coverage hangs on a collector that can see multiple interfaces at once
- Sampling event (transaction completion/state transition, not the system clock)

## 6. Infrastructure

- Reset sequences (hard reset/soft reset, ability to inject reset-in-flight — the feature from the 6th pass's 4th question needs it)
- Config mechanism (parameterization: NoMstPorts/BankId and other parameters caught in the 2nd pass; the TB must be able to sweep these configs)
- Clock (single clock/multiple clock domains, CDC if involved)

## 7. Reuse boundary

- Which agents/monitors/checkers should be designed to be reusable at the subsystem/SoC level (Freescale: what is mainly reusable at the SoC level is the monitors and checkers)
- The split between passive monitor and active agent, to ease reuse during upper-level integration

## Consistency check against the vPlan

Read back after writing: every feature in the vPlan can find, in this architecture, "who produces stimulus, who checks, who collects coverage." A feature with no landing spot = a gap in the architecture.

### The `Gen` column — per-feature stimulus description

For each feature whose `Method` is `sim`, `formal`, or `emulation`, fill `Gen` with a concise description of how stimulus is generated. This is read in conjunction with the architecture's Section 2 but is *per-feature*, not per-agent. Write it so a reviewer can see what drives this specific behavior:

- **Directed test**: "BFM drives valid=1, data=0xDEAD on cycle 5"
- **Constrained-random**: "rand addr constrained to 4kB-aligned; rand data in [0:255]"
- **Error injection**: "ECC agent flips bit 3 of read data before valid assertion"
- **Formal assumption**: "assume property req stable until gnt"
- **BFM-driven, no randomness**: "AXI VIP master issues single beat write to addr 0x100"

The `Gen` column is **descriptive**, not mechanically validated — its contents are read by humans at review time. The lint only checks that it is not empty when the feature consumes stimulus.

### The `Chk` column — per-feature detection description

For each feature, fill `Chk` with a concise description of how correctness is detected. This makes the checker strategy from Section 3 concrete at the feature level:

- **Scoreboard**: "scoreboard compares DUT response txn against reference model prediction"
- **Reference model**: "ISS lock-step compare at instruction retire; mismatch triggers UVM_ERROR"
- **SVA assertion**: "a_req_stable checks request does not change between valid->ready handshake"
- **Self-checking**: "test reads back register and compares against written value"
- **Signature check**: "end-of-test signature compared to golden .signature file"

The `Chk` column is the per-feature answer to "how do I know this passed?" A feature with `Method` set but `Chk` empty is a gap the lint flags as `chk-missing`.

**REQUIRED TOOL:** record each feature's TB landing point with [vplan-tools]:
`python3 $VT/vplan.py set-field vplan.db --id=<FID> --gen=<"directed write BFM drives AXI AW/W channels"> --chk=<"scoreboard compares DUT output against reference model"> --tb-component=<agent+scoreboard|...>`. A missing landing point gets caught at the gate by `validate` (`gap-no-tb`, `gen-missing`, `chk-missing`).

**Never hand-write the table.** Every change goes through `vplan.py` as a direct invocation, never collected into a /tmp script. No `Write`/`Edit` on the store, no `sqlite3`/`import csv`/pandas/`awk`/`sed`, bulk included (put the loop *around* `set-field`). Read it with `query --json`. A hand-written pass that shifts one column makes the lint read the shifted columns as empty and report a clean gate — see [vplan-tools] for the full rule.

## Common Mistakes

| Mistake | Why It's Dangerous |
|---|---|
| Skipping reference files | The #1 root cause of incorrect decisions. Every decision made without the reference framework becomes a rework item at review time. Read ALL reference files before making a single decision. |
| Hand-editing the CSV | Shifts columns so the lint reads empty cells as clean. Every change goes through `vplan.py set-field`. |
| Hand-counting the plan | Numbers in the architecture doc go stale the moment the plan changes. Paste `vplan.py stats` verbatim — it stays self-validating. |
| Leaving a feature with no TB landing point | A feature with no producer/checker/collector is a gap in the architecture that `validate` must catch via `gap-no-tb`. |

## Next Step

Once the architecture is settled → before delivering the whole vPlan, run
[reviewing-verification-plan].

**If the deliverable is a DV MAS (验证方法规范) document** rather than an
implementation, run [designing-verification-environment] next. It reads this
decision document together with the vPlan and the `ramping-up-on-legacy-rtl`
outputs, and assembles the nine-chapter DV MAS. It does not re-make any decision
recorded here; it re-presents them in the template's structure and marks what
the inputs could not answer.

This skill and `designing-verification-environment` are easy to confuse. The
split: **this one chooses**, that one **assembles**. If the question is "should
there be a reference model, and at what level" the answer belongs here. If the
question is "which chapter does the reference-model decision go in, and what is
still missing before an integrator could build from it" the answer belongs
there.

Implementation (writing the TB code) is covered by neither.
