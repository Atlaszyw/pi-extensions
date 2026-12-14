"""The dispatch-doc templates dispatch.py fills in (__MODULE__ and the other placeholders)."""

SCOUT_TEMPLATE = """\
# Extraction Scout — __MODULE__

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Read the spec and RTL. Identify major feature groups (≤500 RTL lines each).
Do NOT extract features — you are scouting only.

## Inputs

- Spec: __SPEC__
- RTL: __RTL__

Run `python3 $VT/vplan.py scan-rtl --survey __RTL__` for structural hints.

## Deliverable

Write `__DOC_DIR__/feature_groups.md` as a table:

| Group | Est. Features | RTL Range | Spec Reference |
|-------|---------------|-----------|----------------|

A group is one coherent design unit: one FSM, one data pipeline, one bus interface.

## Done When

- [ ] Output file exists with ≥ 2 feature groups identified
- [ ] Each group ≤500 RTL lines
- [ ] Archetype decision recorded per group
"""

WORKER_TEMPLATE = """\
# Extraction Worker — __MODULE__ / __GROUP__

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Extract every verification feature from this group and write them into a vPlan `.db`.
Target: 5-15 features with 2-5 subfeatures each.

## Inputs

- Group: __GROUP__
- RTL range: __RANGES__
- Spec reference: __SPEC_REF__
- RTL source: __RTL__

Read only the RTL lines assigned to your group. Read only the archetype reference files
your group requires (e.g. `archetype-datapath.md`).

## Deliverable

- `__OUTPUT_CSV__` (a `.db` — vPlan SQLite store) via `vplan.py init` + `add-feature` (Stage 1 columns)
- Log: `__OUTPUT_LOG__` — decisions, alternatives, corner cases, open questions

## Tool Constraint

Every vPlan write through `python3 $VT/vplan.py add-feature`. No `Write`/`Edit` on the
`.db`, no hand-written `sqlite3`/SQL. Read through `query --json`, never hand-parse the store.

## Done When

- [ ] `.db` exists with 5-15 features
- [ ] All Stage 1 columns filled: Feature_ID … Pass_Fail
- [ ] Log file exists with decisions, alternatives, corner cases, open questions
"""

COVERAGE_WORKER_TEMPLATE = """\
# Coverage Worker — __MODULE__ / __GROUP__

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Fill the Stage 3 coverage columns (`Link_to_Coverage`, `Cov`, `FV_Type`) for exactly
ONE feature group, following the allocated coverage prefix and template.

## Inputs

- Group: __GROUP__
- Feature IDs: __FEATURE_IDS__
- Allocated `Link_to_Coverage` prefix: __COV_PREFIX__
- Spec reference: __SPEC_REF__
- RTL source: __RTL__

Touch ONLY the feature IDs above. Read the RTL lines / spec sections that support them.

## Coverage Template

Follow the allocated prefix __COV_PREFIX__ exactly. Names must match `pkg.x_cg.point`
and the `bad-coverage-name` lint. Keep bin granularity, sampling events, and cross policy
stylistically uniform across groups.

## Deliverable

- `__OUTPUT_CSV__` — every feature ID above gets `Link_to_Coverage`, `Cov`, `FV_Type` filled
- Log: `__OUTPUT_LOG__` — decisions, alternatives, corner cases, open questions

## Tool Constraint

Every vPlan write through `python3 $VT/vplan.py set-field` as a direct inline shell
command — one call per `--id` per field. No `Write`/`Edit` on the `.db`, no hand-written
`sqlite3`/SQL, no collecting commands into a /tmp script. Read through `query --json`.

## Done When

- [ ] Every feature ID in your list has `Link_to_Coverage`, `Cov`, `FV_Type` filled
- [ ] All names start with __COV_PREFIX__
- [ ] Log file exists with decisions, alternatives, corner cases, open questions
"""

COVERAGE_FILL_TEMPLATE = """\
# Coverage Fill Worker — __MODULE__ / __GROUP__

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Replace every `/*TODO*/` placeholder in your assigned fragment files with real DUT
signal wiring, bins, and SVA antecedent–consequent. Do NOT rename any covergroup,
coverpoint, or property.

## Inputs

- Group: __GROUP__
- Fragment files: __FRAGMENTS__
- RTL source: __RTL__

Edit ONLY the fragment files listed above. Read the RTL lines supporting them.

## Deliverable

Every `/*TODO*/` in your fragments replaced with real code. Zero TODO residue in your files.

## Tool Constraint

The vPlan `.db` is read-only to you — read via `python3 $VT/vplan.py query --fields=Link_to_Coverage,Cov`.
Never open it in `Write`/`Edit`. Coverage code files are yours to edit.

## Done When

- [ ] `grep -Rc "TODO" <your fragment files>` returns 0
- [ ] No covergroup, coverpoint, or property renamed
- [ ] Any DUT signal that does not exist reported in your return value (never invented)
"""

STAGE0_TEMPLATE = """\
# Stage 0 — Prerequisites — __MODULE__

**Materials manifest** was generated at **`__MATERIALS__`**.
Every downstream subagent reads this file first — it contains all resolved
file paths, tool directories, reference file listings, RTL structure survey,
and output path conventions.

**You (the orchestrator) run this stage. Do not dispatch a subagent.**

## Input Inventory

| Input | Status |
|---|---|
| Design spec | __SPEC__ |
| RTL source | __RTL__ |
| Register description | ? |
| Previous-gen vPlan / TB | ? |
| Ramp-up analysis | __RAMPUP__ |

## Depth Rules

| What you have | Extraction depth |
|---|---|
| Spec + RTL | Full |
| RTL only | Reverse-scan driven |
| Ramp-up only | Ramp-up is spec substitute |
| None | Cannot proceed — ask user |

## Materials Manifest

**`__MATERIALS__`** — all paths, tools, and references in one place.
"""

STAGE1_TEMPLATE = """\
# Stage 1 — Extract Features (__MODULE__)

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Load skill **extracting-verification-features** first. Read its reference files.

**Your job: extract all features for this module. You have the Task tool and can
dispatch further subagents. Use it to fan out internally.**

## Fan-Out Protocol (inside this subagent)

You are the coordinator. Run these steps inside this dispatch:

1. **Scout** — read spec + RTL, identify major feature groups.
   Each group ≤500 RTL lines, one coherent behavior area.
   Write `__DOC_DIR__/feature_groups.md` (a table: group name, ~count, RTL ranges, spec ranges).

2. **Per-group extraction (parallel)** — read the group list, then dispatch ONE
   subagent per group, ALL in a SINGLE message. Each agent reads only its assigned
   RTL ranges and produces `features_<Group>.db` (vPlan schema, Stage 1 columns).
   Target 5-15 features with 2-5 subfeatures each.

3. **Merge** — after all per-group agents return, unify with:
   ```bash
   python3 $VT/vplan.py merge \\
     --inputs="features_<g1>.db,features_<g2>.db,..." \\
     --output="__VPLAN__" \\
     --prefix="<MOD>" \\
     --report="__DOC_DIR__/merge_report.md"
   ```
   Review auto-dedup decisions. Settle one GROUP axis and one MOD prefix.

4. **Pass 10 level audit (first pass)** — apply the feature-summary.md judgement test to
   every merged row (keep / delete / move to Cov / defer). Record demotions with their
   destination (`删` / `移入 Cov` / `合并`) in the extraction report.

5. **Seam scan** — dispatch a FRESH agent to read `reference/seam-scan.md`, enumerate
   all C(N,2) group pairs, judge each HAS/NO (NO must state why), add missing
   interaction features via `add-feature`, and write `seam_scan_report.md`.

6. **Pass 10 level audit (second pass)** — the seam scan added interaction features, so
   the row set is not complete until after step 5. Apply the feature-summary.md judgement
   test again, this time to every row the seam scan added (and any row its ruling left
   doubtful). Record rulings with their destination as in step 4.

7. **Extraction report** — write `__DOC_DIR__/stage1_extraction_report.md`:
   decisions, alternatives, corner cases, open questions, RTL-only count,
   Pass 10 audit counts (both passes), seam pair coverage, stats block.

## Inputs You May Read

- `__VPLAN__` — vPlan `.db` (empty at this stage)
__SPEC_LINE__
__RTL_LINE__
__RAMPUP_LINE__

## Tool Constraint — Non-Negotiable

> Every change to the vPlan goes through `python3 $VT/vplan.py`. No `Write`/`Edit` tools.
> The sanctioned `vplan.py` CLI is the only writer of the `.db` — hand-written
> `sqlite3`/SQL is an Iron Law breach, and `validate`'s content digest exposes it.

## Done When

- [ ] `__VPLAN__` exists with all Stage 1 columns filled, single MOD prefix
- [ ] `python3 $VT/vplan.py validate __VPLAN__` exits 0 with 0 ERROR
- [ ] Merge report records every dropped row
- [ ] `__DOC_DIR__/seam_scan_report.md` exists and covers every C(N,2) group pair (validate with `--seams=` shows no seam-missing WARN)
- [ ] Pass 10 audit counts recorded for BOTH passes (after merge and after seam scan)
- [ ] `__DOC_DIR__/stage1_extraction_report.md` has all sections + stats block
"""

STAGE2_TEMPLATE = """\
# Stage __STAGE__ Dispatch — __MODULE__

**Before anything else, read `__MATERIALS__`** — it has every file path,
tool directory, and reference you need. Do not search for files; they are
all listed there.

## Your Task

Load skill **__SKILL__** first. Read any reference files that skill requires.

Read this dispatch document in full. Every section below is binding.

## Inputs You May Read

- `__VPLAN__` — vPlan `.db` (read via `python3 $VT/vplan.py query`, never hand-edit)
__SRC_LINES____PRIOR_LINE__

## Tool Constraint — Non-Negotiable

> Every change to the vPlan goes through `python3 $VT/vplan.py` (`add-feature` / `set-field`).
> Do not edit the `.db` with `Write`/`Edit` tools, and do not read-modify-write it with
> hand-written Python (`import csv`, pandas) / `sqlite3` / `awk` / `sed` / `>>`. A bulk
> change is not an exception — put the loop *outside* `set-field`. **Do NOT collect
> `vplan.py` commands into a /tmp script or any file** — that is still hand-rolling the
> write path.
> The sanctioned `vplan.py` CLI is fine — it is the only writer of the `.db`; `validate`'s
> content digest exposes anything else that touched the store (`external-write` ERROR).
>
> Reading is unrestricted, but read through the CLI rather than a reader of your own:
> `query --json` (whole table), `--fields A,B` (selected columns), `--group-by <col>`
> (distribution), `--diff <other.db>` (compare two versions). If `query` cannot answer
> the question you have, say so in your return value instead of writing a reader.
>
> **The rule covers this one vPlan only.**

## Deliverable

Fill these columns for **every row, no row skipped:**

```
__COLS__
```
__FILL__### Modification Report

Write a report at `__DOC_DIR__/__REPORT__`. Five sections:

1. **Decisions made** — what you decided and why
2. **Alternatives considered** — paths you rejected and why
3. **Corner cases identified** — edge cases that influenced your choices
4. **Open questions** — what you were uncertain about (phrased as questions)
5. **Stats block** — `python3 $VT/vplan.py stats __VPLAN__` verbatim, digest included
__PRIOR_BLOCK__
## Done When

- [ ] Every row has the target columns filled — no blanks
- [ ] `python3 $VT/vplan.py validate __VPLAN__` exits 0 with 0 ERROR
- [ ] Report exists at `__DOC_DIR__/__REPORT__` with all five sections
__PRIOR_DONE__
- [ ] `python3 $VT/vplan.py stats __VPLAN__` digest pasted verbatim in report
__EXTRA__

## Environment

- `$VT` is the vplan-tools skill directory (Python-based CLI). Load that skill.
- The vPlan is a persistent SQLite `.db` on disk; every change to it goes through
  `python3 $VT/vplan.py`. The review CSV is derived — a clean `validate` exports it.
"""

STAGE5D_TEMPLATE = """\
# Stage 5d — Feature-group Split (__MODULE__)

**Orchestrator runs this stage. Do not dispatch a subagent.**

The vPlan was written Chinese-direct from Stage 1, so its prose is already
Chinese. Stage 5d only re-slices the frozen `.db` into one readable Markdown
file per feature group; nothing is translated.

## Your Task

Split the vPlan into per-group Markdown (read-only export, never writes the
vPlan):

```bash
python3 $VT/vplan.py export-groups docs/verif/__MODULE__/vplan.db \\
  --out=docs/verif/__MODULE__/export/
```

Output: one `<MOD>.<GROUP>.md` per feature group (the first two Feature_ID
segments), plus `index.md` listing every group with its feature count. The
document structure is Chinese (headings, table headers, bullet labels, enum
values); each feature is a short section with only its non-empty detail
fields.

## Gate

- [ ] `docs/verif/__MODULE__/export/index.md` lists every group
- [ ] `index.md` group counts sum to `python3 $VT/vplan.py query docs/verif/__MODULE__/vplan.db --count`
- [ ] No vPlan write occurred — the `.db` is unchanged by this stage
"""
