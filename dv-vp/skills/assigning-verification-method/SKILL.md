---
name: assigning-verification-method
description: For each verification feature, decide the verification engine (simulation vs formal vs emulation) and the hierarchy level (must-verify-at-unit vs defer-upward). Use after feature extraction, when planning how each feature will be verified, choosing between simulation and formal verification, or deciding what to verify at block level versus subsystem/SoC. Method is a field on each feature, not a separate plan — the feature list stays methodology-agnostic.
---

# Assigning Verification Method and Hierarchy

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the decision frameworks, trade-off analyses, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect decisions that cascade through all subsequent verification stages.

**Gate check:** Before you make a single method assignment, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/formal-vs-sim-decision.md` | The full feature-trait→engine decision table, formal-friendly vs formal-hostile design traits, the bounded-proof sign-off 6-step procedure, and an abstraction menu — backed by three verified DVCon papers. Without it, the sim-vs-formal judgment becomes opinion instead of a structured lookup. |

---

After the features are extracted, decide two things for **every single** feature: which engine to verify it with, and at which level to verify it.

**Core principle**: requirements are **methodology-agnostic**. The method is just one **column** in the vPlan, not a separate plan. The same feature can be tagged Simulation or Formal and loaded into the same column of the same HVP. (Intel DVCon 2019 evidence: 400+ methodology-agnostic requirements, with the most suitable method chosen for each one individually.)

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect decisions caused by skipping reference material cascade through all downstream stages.

## 1. Engine selection: sim vs formal vs others

> **Decision lookup**: for a full feature-trait → engine table, formal-friendly vs formal-hostile design traits, the bounded-proof sign-off 6-step, and an abstraction menu, see [reference/formal-vs-sim-decision.md] (backed by three verified DVCon papers). Use it to turn this judgment call into a lookup.

For each feature, ask which engine suits it best:

| Characteristic | Leaning | Rationale |
|---|---|---|
| Control logic, arbitration, FSM, protocol compliance | **Formal** | The state space can be proven exhaustively; simulation struggles to cover obscure sequences |
| Deadlock/livelock/starvation | **Formal** | Requires exhaustive triggering sequences that simulation almost never hits |
| Deep timing, data movement, end-to-end scenarios | **Simulation** | Large timing depth causes formal to be bounded and non-convergent |
| Numeric/data space | **Simulation** (constrained random) | Relies on random hits on combinations + coverage convergence |
| Mixed-signal, analog behavior | **Simulation** | Formal does not apply |
| **Clock-domain crossing, reset-domain crossing, structural/lint rules** | **`static`** | No stimulus, no percentage — a structural checker enumerates violations. Simulating a CDC is the classic way to *miss* it: metastability is not modelled, so a passing regression is not evidence |
| Environment capability (does not map to a concrete test) | ENV capability | Just annotate it; it does not occupy an engine |

After deciding, fill in the vPlan's Test Type / Method column.

`static` rows should carry `Coverage_Method = Testcase` or `N/A` and point at the tool's report as evidence — the lint flags `static` + a percentage-style Coverage_Method (`static-percentage-coverage`), because a violation list has no denominator. Locate CDC candidates mechanically with `scan-rtl --kinds cdc`, which also surfaces the designer's CDC waiver comments — those are written claims to confront in review, and the spec usually does not repeat them.

**REQUIRED TOOL:** add method/hierarchy columns with [vplan-tools], not by hand-editing the vPlan:
`python3 $VT/vplan.py set-field vplan.db --id=<FID> --test-type=<T> --method=<M> --level=<L> --priority=<P> [--fv-type=<F>] [--missing-coverage=<pointer>]`, with the complete value sets:

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

| Flag | Legal values |
|---|---|
| `--method` | `sim` `formal` `static` `emulation` `env` |
| `--level` | `unit` `block` `defer` `soc` `subsystem` |
| `--priority` | `basic` `interactive` `secondary` |
| `--fv-type` | `assertion` `cover` `assumption` `check` `cover statement` `observation` `observation coverage` |
| `--test-type` | case-sensitive: `Directed Self-Checking` `Directed Non-Self-Checking` `Constrained-Random` `ENV capability not specific test` `Other` |

Enum columns are validated on write (e.g. `--method quantum` errors immediately). Everything else about the CLI — every column, every value, every lint category — is documented in [vplan-tools], so the tool sources never need opening.

**Never hand-write the table.** Every change goes through `vplan.py` as a direct invocation — no writing commands into /tmp scripts, no batch execution. No `Write`/`Edit` on the store, no `sqlite3`/`import csv`/pandas/`awk`/`sed`, bulk included (put the loop *around* `set-field`; this stage touches every row, which is exactly when the temptation peaks). Read it with `query --json`. A hand-written pass that shifts one column makes the lint read the shifted columns as empty and report a clean gate — see [vplan-tools] for the full rule.

Two things this table cannot show you, both of which cost a real agent time to re-derive:

- **`--test-type` for a formal row is `Other`.** All five `Test_Type` values describe simulation stimulus; there is no formal-specific one. `Method=formal` and `FV_Type` carry the engine, and `Other` is a deliberate choice here, not a shrug.
- **`Pass_Fail` for a formal row must be `Assertion Check`.** `Pass_Fail` is filled at Stage 1 as an inference (the extraction agent guesses Self-Checking / Check against RM from the verification sketch), and the schema lists it as a Stage-1 column — but its correct value *depends on* this stage's `Method`. A `formal` row left as `Self-Checking` or `Check against RM` is a contradiction: the engine proves properties, it does not self-check or compare against an RM. **This stage must revisit `Pass_Fail` on every row whose `Method` it sets**, exactly as Stage 2 is empowered to do: `formal` → `Assertion Check` (or `Other` when the property is cover-only); `sim` rows keep the Stage-1 inference if it still fits the chosen `Test_Type`. A 49%-formal-plan with Self-Checking residue (real production case) shipped because Stage 1 said "Stage 2 may revisit" and Stage 2 never did — the fix is a hard rule here, not a hope.
- **A `check` and its paired `cover` must share a base ID.** The lint groups by the Feature_ID with any trailing `.NN` stripped, so `ARB.REQ.GRANT_ONEHOT.01` (assertion) pairs with `ARB.REQ.GRANT_ONEHOT.02` (cover). Number the pair off one base or `check-without-cover` fires even though both rows exist. **The converse is the same rule.** `.NN` marks variants of *one* feature, never a serial number over unrelated ones: number two different features off a shared base and the lint reads them as a check/cover pair and reports the gate clean. Different features take different `ITEM` segments (see [extracting-verification-features]).

## 1b. Priority: the three-level ranking

Assign `Priority` in this stage, alongside Method and Level — the same reading of the feature tells you all three.

| Value | Meaning | Test |
|---|---|---|
| `basic` | Basic function. If this fails, nothing else matters. | Would the module be considered *functional* if exactly the `basic` set passed and nothing else? |
| `interactive` | Interaction between features, or between this module and its neighbours. | |
| `secondary` | Degradable or deferrable. | |

Two rules the lint enforces, both worth understanding rather than just satisfying:

- **`basic` + `Level=defer` is an ERROR** (`basic-deferred`). Deferring a basic feature upward means this unit can never meet its own RTL2 gate — the evidence would live in another plan on another schedule.
- **A `basic` list that covers most of the plan is not a ranking.** The value of the column is entirely in what it *excludes*; if everything is basic, the RTL2 gate is just "everything passes" and buys nothing.

This column is what later makes the RTL2 gate a query instead of an argument: `vplan.py query <db> --priority=basic` **is** the basic-function regression list.

**Mixing is the norm**: give a module's control portion to formal and its datapath to simulation. Intel's second design was partitioned exactly this way — same module, with the deep-timing logic simulated and the highly concurrent control logic verified formally, two TBs running in parallel and results mapped back to the same vPlan.

## 2. Extra fields for formal features

Formal coverage semantics (proven / bounded / covered) are **not percentages** but discrete states. The simulation template is insufficient, so formal entries carry extra fields:

| Field | Values |
|---|---|
| Type | Assertion / Cover / Assumption / Observation Coverage |
| Result | Unbounded Proof / Bounded Proof / Witness / TBD |
| Proof Depth | The depth of a bounded proof |

The Type trichotomy (generate constraints / check / cover) = Intel's Generate/Check/Cover, which converges independently with the OpenHW formal template, so it is adopted:
- **Generate** (stimulus constraints) → `assume property`
- **Check** (behavior checks) → `assert property`
- **Cover** (behaviors that must be covered) → `cover property` / covergroup

**Pairing rule**: every Check must have a paired Cover. An assert alone is not enough — you have to prove that this assert was actually activated under the conditions you intended, otherwise it may be a vacuous assertion that is always true.

## 3. Unified metric: nullification

To place formal (discrete) and sim (percentage) on the same progress chart, collapse them with a **veto/nullify** (Intel's key mechanism):

> **A cover's score is nullified by the health of its check.**
> If any associated check (assertion) fails, or the proof depth is insufficient, its cover score drops directly to zero.

This way formal's proven/bounded/failed is collapsed into a percentage isomorphic to simulation, and in a conservative direction — insufficient depth nullifies to zero, giving no illusion of "partial trust." So a feature, whether covered by simulation or proven formally, is the same kind of "green" on the same chart.

**Why formal must have coverage**: not to keep up with simulation as a KPI. Formal has two fatal failure modes — (1) over-constraining the environment makes the legal state space unreachable, and the tool reports proven, but what it proved is a world you unintentionally shrank; (2) a bounded proof does not converge. Without coverage analysis, formal's "proven" is not trustworthy. Intel's measured result: proving all assertions found only 80% of the bugs, and the remaining 20% surfaced only during the coverage-convergence phase (because coverage analysis flushed out the over-constraints and missing assertions).

## 4. Hierarchy assignment

For each feature, decide: **must be verified at unit level** vs **deferred upward**.

The criterion is **controllability** (Freescale DVCon India 2014) — the unit level's unique asset is the highest controllability, with the BFM driving the interface directly:

- **Must be unit level**: scenarios that require high controllability to construct — error injection, protocol violations, obscure FSM transitions, FIFO full/empty boundaries, ECC error injection. Missing these at unit level means they **can never be recovered** — the SoC level has no means to construct them.
- **Defer upward**: things that only surface with real interconnect/concurrency/software involvement — cross-IP contention, livelock under bus arbitration, CDC under real frequency combinations.
- **Deferral must carry a pointer**: fill in the vPlan's Missing Coverage column, naming the vPlan that takes it over (`Refer to <name> vplan for ...`). No pointer = an inter-level crack.

## 5. Workflow — Dispatch Mode (Fan-Out)

This skill runs as a single subagent under `verification-planning`. When the vPlan has **fewer than 20 features**, process sequentially: read the feature list, apply sections 1-4 to each, call `vplan.py set-field` for each.

When the vPlan has **20 or more features** (the typical case), use internal fan-out via your Task tool:

### Scout phase
Read the vPlan via `query --json`. Reuse Stage 1's feature groups — features within a group share design patterns and signal domains, so `--method`/`--level`/`--priority` decisions are homogeneous within a group. Produce a **group map**: `{group_name: [feature_ids]}`.

### Worker phase (N parallel)
Dispatch ONE worker per group. Each worker's prompt contains:
- Its group name and feature ID list
- The Tool Constraint Block (copied verbatim from `verification-planning`)
- Instruction to read the Stage 1 extraction report for its group's RTL context
- Instruction to apply sections 1-4 of this skill to every feature

Each worker calls `python3 $VT/vplan.py set-field` as a **direct Bash invocation** — one call per `--id` per field (`--method`, `--level`, `--priority`, `--fv-type`, `--test-type`). The loop runs in the worker's shell, never written to disk.

> ⚠️ **Worker Iron Law**: `for id in group_ids; do python3 $VT/vplan.py set-field --id=$id --method=formal --level=unit; done` runs directly. Writing this loop to `/tmp/fill_group.sh` and executing it is an Iron Law breach.

### Merge phase
1. `python3 $VT/vplan.py validate <db>` — structural lint
2. Cross-group anomaly scan: `python3 $VT/vplan.py query <db>` — any group whose features got different `--method` values without documented `--notes` rationale is a flag to resolve
3. Write `stage2_method_report.md` summarizing decisions, anomalies, and rationale

## Tool Implementation

For how sim/formal results are mapped back to the same HVP under a Synopsys environment, and the URG/VC Formal commands, see reference/synopsys-toolchain.md in [verification-planning].

## Common Mistakes

| Mistake | Why It's Dangerous |
|---|---|
| Skipping reference files | The #1 root cause of incorrect decisions. Every decision made without the reference framework becomes a rework item at review time. Read ALL reference files before making a single decision. |
| Hand-editing the vPlan | Shifts columns so the lint reads empty cells as clean. Every change goes through `vplan.py set-field`. |
| Picking formal for deep-timing features | Causes bounded, non-convergent proofs. Deep timing and data movement belong to simulation. |
| Deferring basic features upward | The unit can never meet its own RTL2 gate — evidence lives in another plan on another schedule. |

## Next Step

Once method and hierarchy are decided → [planning-coverage-model] (bind each feature to a covergroup/SVA).
