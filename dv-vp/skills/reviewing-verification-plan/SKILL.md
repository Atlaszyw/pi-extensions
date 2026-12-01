---
name: reviewing-verification-plan
description: Review a verification plan (vPlan/testplan) for completeness, attribution, and hierarchy gaps before it is signed off or handed to implementation. Use when reviewing a vPlan, checking a testplan for gaps, preparing a plan review meeting, or auditing feature coverage against a spec. An unreviewed vPlan is itself a risk — the verifier's reading of the spec may differ from the designer's intent.
---

# Reviewing a Verification Plan

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the decision frameworks, trade-off analyses, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect decisions that cascade through all subsequent verification stages.

**Gate check:** Before you review a single feature, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/review-practice.md` | The full breakdown of how 47 RTL issues were found in CV32E40P (13 by human inspection alone), the two-gate review process, sign-off gates from Intel/Google/OpenHW, and evidence grading by provenance. Without it, the review becomes a checkbox exercise instead of an engineering discipline with measurable outcomes. |

---

Walk the checklist once before the vPlan is handed to implementation or signed off.

**Core belief**: an unreviewed vPlan is itself a risk. The verifier's reading of the spec may not match the designer's intent — catching that mismatch at plan review is far cheaper than discovering it after months of simulation.

**This is not a formality, and there is public data.** OpenHW published how every RTL issue in CV32E40P was found before RTL Freeze: of 47 issues, **human inspection found 13 — as many as formal verification, and more than any single simulation method except directed tests**. See [reference/review-practice.md] for the full breakdown, the two-gate review process, sign-off gates from Intel/Google/OpenHW, and an honest accounting of which review data is hardware-derived and which is imported from software-inspection literature.

## Participants

- Architect, RTL designer, verification engineer, (when software is involved) software/firmware, DFT
- Automotive/functional-safety projects add: functional safety engineer
- **The designer must be present** — the main value of the review is aligning the verifier's and the designer's understanding of the spec. OpenHW enforces this structurally, listing the designer responsible for the DUT feature as a *required attendee* on every vPlan review call, tracked as a public issue.
- **Circulate the plan with a real preparation window.** The software-inspection literature is split on whether the meeting or the solo preparation finds the defects — one field study attributes 90% of detection to preparation. Whichever holds for RTL, a review whose participants first read the plan in the room is the weak form of this gate.

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect decisions caused by skipping reference material cascade through all downstream stages.

## Run the machine first; the review judges only semantics

Run the [auditing-vplan-traceability] lint before the review starts. The **mechanical part** of items F/G/H below (presence of hand-off pointers, naming convention, Link fields filled in, Check paired with Cover, untethered coverage) has already been checked automatically by the lint — **the review does not repeat what the machine can do**, it judges only what the lint cannot: whether the hand-off decision is correct, the intent behind the naming, whether the method assignment is sound. A fully green lint is the precondition for entering the review meeting, not the conclusion.

**The review records findings; it does not edit the plan.** Never open the vPlan in `Write`/`Edit` and never patch it with a `sqlite3`/csv/`awk`/`sed` script — not even for something you are certain about. Fixes go back to the stage that owns the column, applied with `python3 $VT/vplan.py set-field`, so they are validated on write and attributable. A reviewer who edits the artifact under review has stopped being an independent reading of it. Reading is unrestricted: `query --fields`/`--group-by`/`--diff` (see [vplan-tools]).

**When your findings do change the plan, say what you invalidated.** A review that adds rows or re-ranks priorities has moved every number that the earlier stages' documents quote — most of all the TB architecture document, which states the feature count and the Method/Priority splits. Those files are prose; no lint opens them. So end the report with the fresh `python3 $VT/vplan.py stats <db>` block and name the documents whose digests no longer match. This exact drift shipped once: two rows added, four re-ranked, six numbers in the architecture doc silently wrong, gate green.

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

## Review checklist

Copy it and go item by item:

```
vPlan review progress:
- [ ] A. Completeness: every shall in the spec has a corresponding feature
- [ ] B. Attribution: every feature has a source
- [ ] C. RTL-only confrontation: high-risk items flagged in pass 2 go through the designer one by one
- [ ] D. Ambiguity clarification: items flagged in pass 3 have been clarified
- [ ] E. Destructive coverage: all four questions from pass 6 have a corresponding feature
- [ ] F. Hierarchy assignment: deferred items all have pointers, no inter-level gaps
- [ ] G. Coverage mappable: naming convention consistent, Link column filled in, Cov column describes elements
- [ ] H. Method sound: sim/formal assignment holds up, Gen describes stimulus, Chk describes detection
- [ ] I. Priority alignment: high priority aimed at known high-risk areas
- [ ] J. pass/fail explicit: no ambiguous criteria
```

### A. Completeness

- Check off against the spec line by line: does every shall land as a feature?
- **Present in the spec but missing from the feature list** — the most common review finding, look for it deliberately.

### B. Attribution

- Does every feature have a source (document + section number + git hash)?
- For any that has no traceable source: either the spec left it out (fix the spec) or it was imagined (delete it). No hand-waving past it.

### C. RTL-only confrontation (the high-value part of the review)

- For every high-risk feature flagged `[RTL-only]` in pass 2, **ask the designer directly**:
  - Is this RTL behavior intentional?
  - If so, why isn't it in the spec? → fix the spec
  - If the designer can't explain it either → it's very likely the seed of a bug
- This is where the "landed a big fish" moments most often happen.

### D. Ambiguity clarification

- Have the ambiguous requirements flagged in pass 3 been clarified with the designer and the spec wording improved?
- Following Intel: the very act of being forced to write an ambiguous requirement precisely is what finds bugs.

### E. Destructive coverage

- The four questions from pass 6 (silent corruption / concurrency / starvation & backpressure / reset-in-flight) — does each one relevant to the module have a corresponding feature?
- Engineers most often leave gaps here; the review fills them in on purpose.

### F. Hierarchy assignment

- Does every "defer upward" feature record, in the Missing Coverage column, a pointer to the vPlan that takes it over?
- Are there features that are neither verified at this level nor marked as deferred? → **an inter-level gap, the most dangerous case**.
- Are there features that should be verified at unit level (high-controllability scenarios) but were pushed upward? → the upper level cannot construct them.

### G. Coverage mappable

- Do covergroup/coverpoint names follow the unified convention (so they can be batch-bound by a `source=` pattern)?
- Is the Link to Coverage column filled in completely? Can every coverpoint point back to a feature bidirectionally?
- Are there untethered coverage points (they get hit but don't correspond to any feature)?
- Does every feature with Functional/Assertion Coverage have its `Cov` column describing the cover elements (covergroup, coverpoints, bins, sampled signals)?
- **Internal invariants stated as standalone features** (counter no-wrap, scan termination, equality compare, storage layout, parameter formulas): ask — does this property back an externally observable contract, or is it the contract itself? If it only *backs* a host feature's contract, it is a **fundamental**, not a feature; it should live in the host's `Cov`/coverage layer, and a standalone row that merely restates the host's behavior is duplicate coverage. (CORE-V rule: plans state *what*, not *how*; Formal templates carry properties as a column under a feature.) Flag such rows for merging into their host — this is a plan-granularity defect the lint cannot see (`impl-detail-lang` only hints at the wording).

### H. Method sound

- Does the sim/formal assignment hold up? (control/FSM/protocol → formal, deep timing → sim)
- Does every formal entry's Check have a paired Cover?
- Does every sim/formal/emulation feature have a `Gen` column describing stimulus generation?
- Does every feature have a `Chk` column describing how correctness is detected?

### I. Priority alignment

Audited against the vPlan's **`Priority`** column (`basic` / `interactive` / `secondary`); `python3 $VT/vplan.py query <db> --priority=basic` lists the set under discussion.

- Is the `basic` set actually the *basic* set — would the module be considered functional if exactly these passed and nothing else? A `basic` list that covers most of the plan is not a ranking.
- Is priority aimed at known high-risk areas? (common problem: priority tracks spec-chapter order rather than the risk profile)
- Are the high-risk `[RTL-only]` items from pass 2 ranked, or did they all default to `secondary` because nobody owned them?
- Is the coverage target set to fit the module's risk (not a mindless 100%)?

The lint catches the two mechanical contradictions (`priority-missing`, `basic-deferred`); this section is for the judgement it cannot make — whether the ranking matches where the bugs actually are.

### J. pass/fail explicit

- Is every feature's Pass/Fail Criteria unambiguous?
- Ambiguous criteria cause endless bickering during implementation; nail them down at review.

## Sign-off criteria (if this is a sign-off review)

Sign-off is not triggered automatically by "coverage reached the threshold" — it is an engineering decision based on evidence, risk, and confidence. **Fill this sheet in; do not summarise it in prose.** An unfilled cell is an open question, and the point of the artifact is that an unfilled cell cannot hide inside a paragraph.

| # | Criterion | Evidence (number / report path) | Verdict | Owner |
|---|---|---|---|---|
| 1 | Regression pass rate | | pass / fail / waived | |
| 2 | **`basic` regression list 100% pass** (`query --priority basic`) | | | |
| 3 | Code coverage (with waivers listed) | | | |
| 4 | Functional coverage vs the vPlan | | | |
| 5 | Assertion coverage — no assertion unactivated | | | |
| 6 | Bug curve flattened, **and the reason confirmed** | | | |
| 7 | Every waiver reviewed and justified in writing | | | |
| 8 | Every `Level=defer` row points at a named owner in the upper-level plan | | | |
| 9 | `vplan.py validate` exits 0 on the final table | | | |

Add four rows when formal is in scope:

| # | Formal criterion | Evidence | Verdict | Owner |
|---|---|---|---|---|
| F1 | 100% functional coverage, no assertion failures on the cover trace | | | |
| F2 | 100% COI + reachability coverage (dead code may be waived, list them) | | | |
| F3 | Every assertion fully proven, **or** bounded-proven with the bound justified | | | |
| F4 | No conflicts in the FV constraints; every `assume` reviewed as a real environment claim | | | |

Two readings that override a green sheet:

- **The bug curve says more than the coverage curve.** If coverage is 100% but bugs are still coming out steadily, the coverage model itself is underwritten — go back to [extracting-verification-features]. Row 6 asks for the *reason* the curve flattened precisely because a curve also flattens when the stimulus stopped exploring.
- **Functional 100% with code coverage lagging is the dangerous shape**, not the safe one: the model is blind, not the design clean. Diagnose the direction before signing (see [verification-planning] §Feedback Loop).

## After the review

- Record each finding as an action item and assign an owner
- Spec changes needed → trigger a spec update → update the corresponding vPlan entry (git hash changes)
- Disputed items → clarify separately after the meeting, don't burn the review meeting on them

## Review twice: the plan, then the annotated plan

This skill runs at **two** points in the flow, not one — OpenHW mandates the same:

> "a similar procedure should be followed for reviewing final vplan annotation after the vplan is fully executed." — OpenHW Group, *Verification Planning 101*

| Gate | What is reviewed | Question it answers |
|---|---|---|
| **Stage 5** | the plan, before implementation | Is this the right thing to verify? |
| **Stage 7** | the plan **annotated with actual coverage** | Did the plan actually bind to evidence? |

The second gate is the one teams skip, and it is the one that catches the plan that looked complete on paper but whose coverage never bound to anything real — a feature marked closed by a covergroup that was never instantiated, or a `Check` whose `Cover` never fired. Run the sign-off sheet above at Stage 7; run the checklist at Stage 5.

## Common Mistakes

| Mistake | Why It's Dangerous |
|---|---|
| Skipping reference files | The #1 root cause of incorrect decisions. Every decision made without the reference framework becomes a rework item at review time. Read ALL reference files before making a single decision. |
| Editing the plan during review | A reviewer who edits the artifact under review has stopped being an independent reading of it. Fixes go back to the stage that owns the column via `vplan.py set-field`. |
| Not running the lint before the review | The review wastes time re-checking what the machine already caught. A fully green lint is the precondition, not the conclusion. |
| Stale numbers in downstream documents | Adding rows or re-ranking priorities moves every count quoted in the TB architecture doc. End the report with a fresh `vplan.py stats` block and name the documents whose digests no longer match. |
| Internal invariants as standalone features | A plan that lists "counter no-wrap", "scan terminates", "equality compare hits" as peer features has substituted implementation structure for behavior — each is a fundamental backing a host feature (CORE-V: plans state *what*, not *how*). The lint misses this (it only sees field-fill); the review must judge it. Flag for merge into the host feature's Cov, and confirm the host's coverage still carries the invariant's assertion. |
| Skipping the Stage 7 annotation review | The second gate catches features marked closed by covergroups that were never instantiated, or Checks whose Covers never fired. This is the gate teams skip, and it is the one that finds the plan that never bound to evidence. |
