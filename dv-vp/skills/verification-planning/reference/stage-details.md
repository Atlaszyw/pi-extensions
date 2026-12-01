# Stage Details

> Each stage is a dispatched subagent running the named doer skill. Stages 0, 6, 7 are run by the orchestrator.

## 语言政策 — 中文直写 (applies to every stage)

The vPlan is written in Chinese from the first `add-feature`; there is **no**
post-hoc translation step and **no** `vplan_zh.csv`. All free-text columns —
`Req_Location`, `Sub_Feature`, `Description`, `Verification_Goal` (Stage 1),
`Missing_Coverage` (Stage 2), `Cov` (Stage 3), `Gen`, `Chk`, `TB_Component`
(Stage 4) — are written in Chinese directly, on the day they are filled. Enum
columns (`Method`, `Level`, `Priority`, `Test_Type`, `Coverage_Method`,
`FV_Type`) keep their canonical English values; only the prose is Chinese. A
plan written this way is Chinese by construction, and every downstream export
is Chinese without a translator.

## Stage 0 — Prerequisites

Confirm what you have (do this yourself before dispatching):

- Design spec (source of requirements)
- **RTL source** (the biggest lever for deep extraction)
- Register description (IP-XACT/SystemRDL/CSV)
- Previous-generation vPlan / TB
- **Ramp-up analysis output** — when spec is missing, run `ramping-up-on-legacy-rtl` *before* the VP flow

**Degradation rules:**
- RTL missing → extraction depth limited
- Spec missing but ramp-up exists → Stage 1 uses ramp-up as primary feature source
- Both missing → Stage 1 degrades to RTL reverse-scan only

## Stage 1 — Extract Features

**Skill:** `extracting-verification-features`

Subagents in this environment retain the Task tool. Stage 1 is ONE subagent that orchestrates fan-out internally:

1. **Scout** — identifies major feature groups (≤500 RTL lines each)
2. **Per-group extraction** — dispatches N subagents in parallel, each extracting deep features from one group into `features_<Group>.db` (`vplan.py init` + `add-feature`)
3. **Merge** — unifies the per-group `.db` files via `vplan.py merge --inputs="features_<g1>.db,..." --output=vplan.db`, settles GROUP axis and MOD prefix
4. **Pass 10 level audit (first pass)** — applies the `feature-summary.md` judgement test to every merged row, records demotions
5. **Seam scan** — fresh agent enumerates all C(N,2) group pairs, writes `seam_scan_report.md`; may add interaction features
6. **Pass 10 level audit (second pass)** — re-applies the judgement test to the rows the seam scan added, since the row set is not complete until after step 5
7. **Extraction report** — writes `stage1_extraction_report.md`

The plan file is `docs/verif/<module>/vplan.db` — the persistent SQLite store every
stage writes through `vplan.py`. The review CSV is derived: a clean `validate` (the
stage gate) exports `vplan.csv` beside the `.db`, and `snapshot --tag=` freezes both at
a gate.

Free-text columns (`Feature`/`Sub_Feature`/`Description`/`Verification_Goal`) are
written in Chinese directly — the vPlan is the shipped language, and Stage 5c (the
English→Chinese translation) is deleted.

Ramp-up output (`phase4_audit.md`) feeds Pass 0 — saves roughly half the extraction time.

## Stage 2 — Assign Method and Hierarchy

**Skill:** `assigning-verification-method`

One reading of each feature settles: engine (`sim`/`formal`/`static`/`emulation`/`env`), hierarchy (`unit`…`defer`), and Priority (`basic`/`interactive`/`secondary`). Every feature must have a Priority.

## Stage 3 — Plan Coverage Model

**Skill:** `planning-coverage-model`

Fixes the coverage naming convention and fills `Link_to_Coverage`, `Cov`, and `FV_Type` (formal rows).

## Stage 4 — Design TB Architecture

**Skill:** `designing-tb-architecture`

Returns the architecture decision document and fills `Gen`, `Chk`, `TB_Component`. The TB architecture document IS its own report.

## Stage 5 — Review

**Skill:** `reviewing-verification-plan`

A **fresh** subagent (not one that authored the plan) confronts the `[RTL-only]` items without authorship bias. Designer should be present.

## Stage 5d — Feature-group split

Run it yourself (orchestrator step, read-only). After Stage 5 review freezes the
plan, split the `.db` into one readable Markdown file per feature group:

```
python3 $VT/vplan.py export-groups docs/verif/<module>/vplan.db --out=docs/verif/<module>/export/
```

The output is **中文结构 + 紧凑布局**: the file heading, summary-table headers,
per-feature bullet labels and the Method/Level/Priority enum values all render
in Chinese; each feature is one short section listing only its non-empty detail
fields, with `Description`/`Verification_Goal` as paragraphs. Because the plan
is Chinese-direct, the export is Chinese by construction — no translation
anywhere in the flow. Gate: `index.md` lists every group and its feature counts
sum to `python3 $VT/vplan.py query <db> --count`; the `.db` is unchanged.

## Stage 6 — Implement HVP + Check In

Land the feature table as HVP (see `reference/synopsys-toolchain.md`). Use `writing-coverage-code` to generate covergroup/SVA code.

## Stage 7 — Drive to Closure

Monitor five progress metrics (see `reference/coverage-closure.md`). Gate against project checkpoint: RTL0/RTL1 → **RTL2** (basic-function regression passes 100%) → RTL3 → GLS → TO.

## Feedback Loop

- **Spec change** → re-dispatch affected stages, re-read fresh reports
- **Coverage gap** → see `reference/coverage-closure.md`
- **Bug curve won't flatten** → back to Stage 1
- **Coverage hole survives regressions** → stimulus problem, bias constraints
