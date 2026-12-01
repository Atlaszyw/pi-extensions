# Phase 4: Completeness Audit — Subagent Prompt

## Skill to Load
`auditing-analysis-completeness`

## Input Files
- Module RTL source: `<file_path>`
- Phase 1 output: `docs/ramp-up/<module_name>/phase1_topology.md`
- Phase 2 output: `docs/ramp-up/<module_name>/phase2_patterns.md`
- Phase 3 output: `docs/ramp-up/<module_name>/phase3_behavior.md` (with §8 back-annotation)
- `reference/annotation-vocabulary.md` — the pass verdicts and the gap line you must emit

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase4_audit.md`

## Parameters
- Available spec fragments: `<spec_summary or "none">`

## Constraints
RTL is truth: if RTL contradicts a prior-phase claim, document with exact line numbers.

Open every pass with `[PASS]`, `[MISMATCH]` or `[CORRECTION]` per
`reference/annotation-vocabulary.md` Part E. `[MISMATCH]` means the earlier claim
was false and what was built on it is suspect; `[CORRECTION]` means it was true
but misleadingly worded. Do not collapse the two.

## Pass 3h: back-annotation closure — compute it, do not report it

Read two lines: `PRELIMINARY-INDEX:` at the end of `phase2_patterns.md` and
`BACKANNO-INDEX:` at the end of `phase3_behavior.md`. Compute both differences.

End your file with:

```
BACKANNO-GAP: none
```

or, if Phase 3 dropped items, the IDs it dropped:

```
BACKANNO-GAP: P13-4,P15-2
```

Report any reverse-direction ID — one Phase 3 resolved that Phase 2 never raised
— in the pass body as a `[MISMATCH]`, naming the ID. It means a typo or a `D`
item misfiled as a `P` item, and either way one of the two indexes is wrong.

**State no count of your own.** "All 23 items were resolved" is the auditor
grading its own arithmetic: it reads identically whether the audit enumerated the
items or accepted Phase 3's summary line, and no reader can tell which happened.
The two index lines are on disk; the difference between them is reproducible by
anyone, and that is the whole point. Spot-check three resolutions against RTL and
show the evidence — that part cannot be computed and is where your judgement is
actually needed.

## Structured Preliminary Feature List (load-bearing for VP ingestion)

Section 5 of the Synthesis (Preliminary Feature List) is the primary handoff to the verification planning pipeline. It must be structured so that `extracting-verification-features` can consume it mechanically.

### Feature list format

For each feature found across all five audit passes, produce a row with these fields:

| Field | Source | Example |
|-------|--------|---------|
| Name | Descriptive label — one sentence what the feature IS | "Grant output is always one-hot" |
| Origin | Where this behavior was discovered: `Phase4-PassN` referencing the specific finding | `Pass3 mismatch #2` or `Pass5 SURPRISE #1` or `Phase2 §4 row 2 (Phase3 back-annotation verified)` |
| Spec status | `NO-SPEC` (legacy) or `SPEC-§X.Y` (if fragments exist) | `NO-SPEC` |
| Risk | `HIGH` / `MEDIUM` / `LOW` based on: corner case likelihood × blast radius. The cell must **begin** with the bare level; a short reason may follow it | `HIGH — silent data corruption, no error output` |
| Corner cases | List of specific edge-case scenarios, using the taxonomy from Phase 2 (verified by Phase 3 back-annotation) | `all requests asserted, reset-in-flight, NUM_PORTS=1` |
| Verification sketch | One sentence on engine + approach — this is a sketch, not a decision; `assigning-verification-method` makes the final call | `Formal: assert one-hot property on grant; sim: constrained-random sweep of request patterns` |

### Feature aggregation rules

1. **Merge by behavior, not by source.** A signal gap from Pass 1, an uncovered block from Pass 2, and a pattern feature candidate from Phase 2 that all describe the same behavior → one feature row. List all sources.
2. **Keep distinct behaviors separate.** A FIFO has full/empty, wrap-around, read-during-write — these are three features, not one "FIFO" feature.
3. **Include Phase 2 candidate features verified by Phase 3.** Every Feature Candidate from Phase 2 pattern tables that Phase 3's back-annotation confirmed or refined must appear.
4. **Prioritize by risk, not by pass number.** High-risk items first regardless of which pass found them.
5. **Count everything.** End the feature list with: `Total: N features, H HIGH / M MEDIUM / L LOW`.

### Annotations for downstream extraction

These are the key quality markers the VP flow reads:

- **`[RTL-only]` is the default for legacy modules** — there is no spec, so every feature is `[RTL-only]` unless spec fragments exist. The downstream `extracting-verification-features` skill must confront these.
- **Features from Phase 2's "Suspected Defects" (§14) must be included** — a defect is itself a feature (verify the fix works) and a corner case for the feature it broke. Phase 3 back-annotation must have verified or refined these.
- **Features from Phase 2's "Design Rationale" (§15) must be included** — a parameter the design trusts but doesn't check is a configuration-space feature; a designer-authored assertion is a signal that the author already identified a weak point. Phase 3 behavioral evidence must support the rationale.
- **Features from "Known Unknowns" (§6) carry a `[NEEDS-DESIGNER]` tag** — these are questions, not assertions, and the VP review stage must resolve them.

## Design-Engineer Lens

In Pass 4, cross-check the module against chain-specific defects of the classified chain types — an audit is not complete until every chain structure has been checked against the defect catalogue.

## Gate-Check Criteria
- Output file exists and is non-empty
- All required sections from the doer skill's output format are present
- Every pass opens with `[PASS]`, `[MISMATCH]` or `[CORRECTION]`
- The final line is `BACKANNO-GAP:` carrying either `none` or the dropped IDs, computed as a set difference over the two index lines — not restated from Phase 3's own summary
- Preliminary Feature List has ≥1 feature per pattern found in Phase 2
- Every HIGH-risk feature has explicit corner cases listed
- **The stated feature total and risk distribution equal the actual rows.** Write `Total: N features, H HIGH / M MEDIUM / L LOW` and make `H + M + L == N == the number of rows in your table`. A total that is merely *stated* is a number no one can check against anything; a total that must match a row count is one the lint recomputes. Count the rows after you finish writing the table, not while planning it.
