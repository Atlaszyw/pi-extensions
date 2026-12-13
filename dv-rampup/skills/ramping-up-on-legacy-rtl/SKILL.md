---
name: ramping-up-on-legacy-rtl
description: Use when a DV engineer faces an unfamiliar RTL module with missing or unreadable spec, uncommented code, or no existing testbench, or when asked "how do I start understanding this block." Do not use for modules with complete, trusted spec — use verification-planning instead.
---

# Ramping Up on Legacy RTL

## Overview

Four-phase layered analysis that builds understanding from structural facts through behavioral dynamics to pattern recognition, audited for completeness — and **yields a structured feature inventory that feeds directly into verification planning**. All analysis is static — no simulator, no waveform viewer, no testbench required.

**Core principle:** Analyze by analytical dimension, not by artifact type. Structure, behavior, patterns, and completeness are distinct layers — each phase examines the entire module through one lens.

**Downstream principle:** Every analysis output carries feature candidates. Phase 2 classifies patterns and lists corner cases; Phase 3 back-annotates and verifies them; Phase 4 synthesizes a Preliminary Feature List. The VP flow's `extracting-verification-features` reads this list directly — the ramp-up does not produce a vPlan CSV, but it produces its raw material in a form the next stage can consume without re-reading the RTL.

**Critical architectural constraint:** This orchestrator dispatches analysis to subagents. The orchestrator never reads RTL or performs analysis itself. Subagents produce artifacts; the orchestrator gate-checks and forwards them.

**Subagent nesting:** This skill targets OpenCode ≥ v1.17 where subagents retain the Task tool at runtime and can dispatch further subagents. The `analyzing-module-behavior` skill's parallel flow-tracing architecture can therefore execute inside a single Phase 3 subagent: it discovers flows, fans out to N parallel flow-tracing agents, aggregates, and back-annotates — all internally. Phase 3 is a single dispatch.

## When to Use

- Spec is missing, outdated, or in an unreadable language
- Code has zero comments and no existing testbench
- You need to build a verification plan from RTL alone
- You've been assigned a module and told "figure it out"

**When NOT to use:** Module has a complete, trusted spec → use `verification-planning` + `extracting-verification-features` instead.

## Environment

- `$RT` — this skill's directory (`ramping-up-on-legacy-rtl/`). `rampup.sh` lives here.
- `$VT` — the `vplan-tools` skill directory (Python-based CLI).
- Shell: `bash`. Scripts invoked via `bash $RT/rampup.sh [subcommand]`.
- `rtlq` (optional but strongly recommended): the dv-tools package's slang-based RTL query command (`rtlq` on PATH once dv-tools is installed, or its MCP tools `rtl_*`), makes structural and data-flow claims *mechanical* instead of grep-guessed — ports, resolved parameters, every signal with its width and writer, processes, state machines, clock domains and crossings, drivers/loads, and "does X depend on Y". **Needs:** the `slang` executable (`FSDBQ_SLANG`, `PATH` or `~/.local/bin`; installed locally and on THU). **Reference:** `reference/rtlq-usage.md` maps commands to phases; `$DV_TOOLS/fsdb-tool/rtlq.md` documents every command. If slang is unavailable, the phases proceed with direct RTL reading; it is an accelerant, not a dependency.

## Dispatch Protocol

```
Phase 1 (Topology) ──→ Phase 2 (Patterns) ──→ Phase 3 (Behavior + Back-Annotation)
                                                       │   ← subagent internally fans out:
                                                       │      flow discovery → N parallel traces → aggregate
                                                       ▼
                                               Phase 4 (Audit + Feature List)
                                                       │
                                                       ▼
                                              extracting-verification-features
```

Every phase consumes the previous phases' artifacts, so the chain is strictly sequential. All four phases run as single subagent dispatches. Phase 3 is the deepest — the subagent uses its Task tool to discover flows, dispatch parallel flow-tracing agents, and aggregate the results internally.

The orchestrator's entire job:

```
1.  Dispatch Phase 1 (general-purpose)        → phase1_topology.md
2.  Gate-check Phase 1                        → run LINT
3.  Dispatch Phase 2 (general-purpose)        → phase2_patterns.md
4.  Gate-check Phase 2                        → run LINT
5.  Dispatch Phase 3 (general-purpose)        → phase3_behavior.md
      (subagent internally: discovers flows → N parallel traces → aggregates + back-annotates)
6.  Gate-check Phase 3                        → run LINT
7.  Dispatch Phase 4 (general-purpose)        → phase4_audit.md
8.  Gate-check Phase 4                        → run LINT, must exit 0 → DONE

LINT = bash <skill dir>/rampup.sh lint docs/ramp-up/<module_name>/
```

**The lint runs at every gate, not only the last one.** It checks whatever phase
files exist and stays silent about the ones that do not, so the same command is
correct at step 2 and at step 12. Running it only at the end means a malformed
Phase 2 index is discovered after three more phases were built on top of it.

`rampup.sh lint` exits 0 when there are no ERRORs, 1 when there are, 2 on a
usage or IO failure. A non-zero exit at any gate is that phase's FAIL:
re-dispatch **that phase** with the reported issues. Do not edit the file
yourself — the lint reports what is wrong with the artifact, and the subagent
that wrote it is the one that must fix it.

The lint scans the whole directory, so a report may name a file this orchestrator
has never heard of — one a phase produced while fanning out internally. Forward the
report **verbatim** and re-dispatch the whole phase. Do not read the finding, do not
act on the filename, do not dispatch anything below phase granularity to repair it.
Calling a black-box checker is not the same as knowing how a phase is built; the line
is whether you make a decision keyed to a file that is not a contract artifact.

A phase that fans out internally writes its own intermediate files into the same
directory. Those belong to the phase, are documented in its doer skill, and are none
of this orchestrator's business — do not gate on them, do not name them when
re-dispatching. The lint checks them anyway; see the gate protocol above for what to
do with that.

**Hand over artifacts as paths, never as your own summary.** A phase reads its upstream documents itself; a précis written by the one participant who did not do the analysis is lossy by construction.

**Subagent contract (every phase):**
1. Load the referenced doer skill and follow its procedure strictly
2. Read only: the RTL source + upstream phase documents + doer skill file
3. Write complete output to the specified path — returning text-only is a FAIL
4. Return: checklist of completed deliverables + file path + ≤200 word summary

**Gate-check checklist (every phase):**
- [ ] Output file exists at `docs/ramp-up/<module_name>/phaseN_*.md`
- [ ] File is non-empty (≥ 500 bytes)
- [ ] All required sections from the doer skill's output format are present
- [ ] `bash rampup.sh lint docs/ramp-up/<module_name>/` exits 0
- [ ] If FAIL → re-dispatch with specific missing sections noted. Do NOT fill gaps yourself.

**Shared references:**

| File | What it settles |
|---|---|
| `reference/annotation-vocabulary.md` | Item IDs, the four resolution states, the four index lines, and the closure difference. The single source of truth; where a prompt disagrees with it, it wins |
| `reference/downstream-flow.md` | How `phase4_audit.md` feeds the VP pipeline |
| `reference/time-budget.md` | Per-phase wall-clock estimates |
| `reference/rtlq-usage.md` | rtlq commands that mechanically extract ports, parameters, signals, always blocks, state machines, clock domains and signal dependencies — feeds Phases 1–4. Read before dispatching any phase that will use it |
| `classifying-design-patterns/reference/` | The five-field pattern library (intent + reference implementations) |
| `analyzing-module-behavior/reference/transaction-chain-methods.md` | Chain taxonomy for flow classification and tracing |

The vocabulary file is not style guidance. The chain has exactly one property
worth checking mechanically — every PRELIMINARY item Phase 2 raises is resolved
by Phase 3 — and that check needs IDs on the items and a fixed set of words for
the resolutions. Everything else in the analysis is judgement, and no lint
reaches it.

**Output file structure:**
```
docs/ramp-up/<module_name>/
├── phase1_topology.md
├── phase2_patterns.md
├── phase3a_flows.md          ← flow discovery: list of candidate flows
├── phase3b_trace_<flow>.md   ← one per flow (N files)
├── phase3_behavior.md        ← aggregation + back-annotation
└── phase4_audit.md
```

---

### Phase 1: Structural Topology

Phase 1: dispatch `analyzing-structural-topology` to produce `phase1_topology.md`.

**Doer skill:** `analyzing-structural-topology`

**Full prompt template:** `reference/prompt-phase1.md`

**Must produce** the output file specified in the doer skill's Output Format section.

---

### Phase 2: Pattern Classification (Structural)

Phase 2: dispatch `classifying-design-patterns` to produce `phase2_patterns.md`.

**Doer skill:** `classifying-design-patterns`

**Full prompt template:** `reference/prompt-phase2.md`

**Must produce** the output file specified in the doer skill's Output Format section.

**Confidence model:** Classify everything structurally possible as `DEFINITE`. Behavioral-dependent items (flow control type, error activation, domain patterns, suspected defects, design rationale) get `PRELIMINARY` — these are the primary targets for Phase 3's back-annotation. Every classification table must include a "Behavior Confirmation" column set to `[PENDING Phase 3]`.

**Every PRELIMINARY item gets a `P<section>-<n>` ID and appears in the file's closing `PRELIMINARY-INDEX:` line** (`reference/annotation-vocabulary.md`). Phase 3 resolves that list item by item and Phase 4 subtracts the two sets. Without IDs there is no set to subtract, and "every PRELIMINARY item was resolved" becomes a sentence no one can check — which is exactly what a section-level `[PRELIMINARY]` note produces.

**Feature Candidates:** Per pattern, list normal-case + corner cases (boundary, concurrency, starvation, reset-in-flight, parameter degeneracy, protocol violation, illegal state, timing extreme). These are raw material for Phase 4's Preliminary Feature List.

---

### Phase 3: Behavioral Analysis + Pattern Back-Annotation

**Doer skill:** `analyzing-module-behavior`

Dispatch ONE subagent. The subagent uses its Task tool to fan out internally:

1. **Flow discovery** — read topology + patterns + RTL, identify candidate flows, write `phase3a_flows.md`
2. **Parallel flow tracing** — dispatch one agent per flow, all in a single message (parallel). Each traces one flow end-to-end through the RTL, producing `phase3b_trace_<flow>.md`
3. **Aggregation + back-annotation** — read all trace files + Phase 1 topology + Phase 2 patterns, perform pipeline analysis, backpressure mechanism, handshake protocols, module role, cross-reference, and Pattern Back-Annotation. Produces `phase3_behavior.md`

**Prompt template:** `reference/prompt-phase3.md` (or combine the 3a/3b/3c prompts into one compound instruction)

**Key instruction to the subagent:** "After discovering flows, dispatch ALL flow-tracing agents in a SINGLE message. They share no state and run in parallel. Do NOT dispatch them sequentially. Then aggregate the results."

**Gate-check:**
- [ ] `phase3a_flows.md` exists with ≥ 2 flows, each with RTL line ranges
- [ ] Number of `phase3b_trace_*.md` files equals number of flows discovered
- [ ] `phase3_behavior.md` exists with all required sections (§1-§7 + §8)
- [ ] `bash rampup.sh lint docs/ramp-up/<module_name>/` exits 0 — closure between Phase 2's and Phase 3's index lines
- [ ] Every resolution is one of `DEFINITE` / `REFINED` / `REJECTED` / `NEEDS-HUMAN`

---

### Phase 4: Completeness Audit + Preliminary Feature List

Phase 4: dispatch `auditing-analysis-completeness` to produce `phase4_audit.md`.

**Doer skill:** `auditing-analysis-completeness`

**Full prompt template:** `reference/prompt-phase4.md`

**Must produce** the output file specified in the doer skill's Output Format section.

**Additional deliverable:** the Synthesis / Preliminary Feature List subsection must be structured for direct ingestion by `extracting-verification-features`. Each feature row carries: Name, Origin (which pass found it), Risk (HIGH/MEDIUM/LOW), Corner cases (from Phase 2 taxonomy, verified by Phase 3 back-annotation), and Verification sketch. The downstream VP flow reads this list and converts it into vPlan rows — without re-reading the RTL. Features from Phase 2's Suspected Defects and Design Rationale (with Phase 3 verification) must be included.

---

## Downstream Integration

`phase4_audit.md`'s Synthesis / Preliminary Feature List is the primary handoff to the verification planning pipeline. The downstream `extracting-verification-features` skill:

1. Reads the audit document's Synthesis / Preliminary Feature List as its primary feature source
2. Cross-references against Phase 2's Feature Candidates (Phase 3 back-annotation verified) for corner case completeness
3. Applies its own RTL reverse-scan (Pass 2) to catch behaviors the ramp-up phases missed
4. Structures each feature into a vPlan row with `Feature_ID`, `Description`, `Verification_Goal`, and `[RTL-only]` attribution

Full pipeline: `phase4_audit.md` → `extracting-verification-features` → `assigning-verification-method` → `planning-coverage-model` → `designing-tb-architecture` → `auditing-vplan-traceability`.

Full pipeline diagram: `reference/downstream-flow.md`

## Time Budget

For a ~2000-line module: Phase 1 (~30 min), Phase 2 (~30-45 min), Phase 3 (~60-90 min wall-clock with parallel flow tracing), Phase 4 (~45-90 min). Total wall-clock ~3–4.5 hr.

Full table: `reference/time-budget.md`

## Anti-Patterns

| Don't | Do Instead |
|-------|-----------|
| Execute phases in the orchestrator conversation | Dispatch every phase as a subagent — context isolation is quality assurance |
| Fix subagent output yourself | Gate fails → re-dispatch with specific feedback. Never edit subagent files |
| Dispatch a phase before its upstream output exists | Every phase builds on the previous one. Gate-check first, then dispatch the next |
| Skip Phase 2 (Patterns) because "we'll find patterns during behavior tracing" | Structural classification before behavior gives the behavior analyst a map. Skipping it means tracing blind |
| Skip Phase 3 back-annotation because "Phase 2 already classified everything" | Every PRELIMINARY classification must be resolved. Behavior is the only source of truth for flow control, error activation, and design rationale |
| Skip Phase 4 because "everything looks right" | Every audit finds at least one mismatch or coverage gap |
| Analyze by reading top-to-bottom | Analyze by layer: structure, then patterns, then behavior |

## Common Mistakes

- **Running phases in the orchestrator conversation.** If you find yourself reading RTL, you've violated the architecture. Dispatch.
- **Dispatching Phase 2 (Patterns) without `phase1_topology.md`.** Phase 2 uses Phase 1's port groups, FSM registers, and CDC boundaries as its classification framework. Without it, pattern classification is untethered from structural facts.
- **Dispatching Phase 3b trace agents without knowing the flows.** The subagent must first discover flows, then dispatch flow-tracing agents. Dispatching trace agents blind produces incomplete or overlapping traces.
- **Dispatching Phase 3 flow-tracing agents sequentially.** All N trace agents MUST be dispatched in a single message. They share no state and run in parallel.
- **Providing insufficient context to subagents.** Phase 2 needs Phase 1's output. Phase 3 needs Phase 1 + Phase 2 + RTL. Phase 4 needs all prior outputs.

## Red Flags — STOP and Re-Dispatch

- "Phase 1 is basically the same as Phase 2, I'll combine them"
- "I can just classify patterns while tracing transactions" (patterns first, then behavior, then back-annotate)
- "I'll trace all flows myself in Phase 3b instead of dispatching parallel agents" (serial tracing wastes time and produces lower-quality traces — each agent needs focused context)
- "The back-annotation found nothing to refine — every item resolved to `DEFINITE`"
- "The audit found nothing — no mismatches"
- "Pass 3h confirms all N PRELIMINARY items were resolved" stated as a count rather than computed as a set difference — the auditor grading its own arithmetic reads identically whether it enumerated the items or trusted Phase 3's summary line
- "I'll fix this one gap myself instead of re-dispatching"
- "This module is simple, I don't need all four phases"

**All of these mean the architecture is being violated. Re-dispatch the missing phase.**
