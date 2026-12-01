#!/usr/bin/env python3
"""Generate standardized subagent dispatch documents for VP stages.

Usage: python3 dispatch.py --module=<name> --stage=<N> [--spec=...] [--rtl=...]

Replaces dispatch.sh. Output: docs/verif/<module>/dispatch_stage<N>.md
"""
import os
import subprocess
import sys
from datetime import datetime, timezone


VP_DIR = os.path.dirname(os.path.abspath(__file__))


def _find_vt():
    for d in (
        os.path.join(VP_DIR, "..", "vplan-tools"),
        os.path.join(os.path.expanduser("~"), ".config", "opencode", "skills", "vplan-tools"),
    ):
        if os.path.isfile(os.path.join(d, "vplan.py")):
            return os.path.realpath(d)
    return ""


def _find_ef():
    for d in (
        os.path.join(VP_DIR, "..", "extracting-verification-features"),
        os.path.join(os.path.expanduser("~"), ".config", "opencode", "skills",
                     "extracting-verification-features"),
    ):
        if os.path.isfile(os.path.join(d, "SKILL.md")):
            return os.path.realpath(d)
    return ""


def _exists(path):
    if not path:
        return "MISSING"
    return "EXISTS" if os.path.isfile(path) else "MISSING"


def _template(text, **vars):
    for k, v in vars.items():
        text = text.replace(f"__{k}__", str(v or ""))
    return text


def _write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(content)


def _run_survey(vt, rtl):
    if not vt or not rtl:
        return ""
    try:
        result = subprocess.run(
            ["python3", os.path.join(vt, "vplan.py"), "scan-rtl", rtl, "--survey"],
            capture_output=True, text=True, timeout=30,
        )
        return result.stdout + result.stderr if result.returncode == 0 else (
            f"(survey command failed: {result.stderr})"
        )
    except Exception as e:
        return f"(survey command failed: {e})"


def _stage_columns(vt, vplan, stage):
    if not vt or not os.path.isfile(vplan) or stage not in ("2", "3", "4", "5"):
        return ""
    try:
        result = subprocess.run(
            ["python3", os.path.join(vt, "vplan.py"),
             "stage-columns", vplan, f"--stage={stage}"],
            capture_output=True, text=True, timeout=10,
        )
        return result.stdout if result.returncode == 0 else ""
    except Exception:
        return ""


# ═══════════════════════════════════════════════════════════════════════════
# Stage configs
# ═══════════════════════════════════════════════════════════════════════════

STAGE_CONFIG = {
    "2": {
        "skill": "assigning-verification-method",
        "report": "stage2_method_report.md",
        "cols": "Test_Type, Method, Level, Priority, Coverage_Method, Missing_Coverage",
        "extra": ("Every feature must have a Priority (basic/interactive/secondary). "
                  "defer rows must have Missing_Coverage filled."),
    },
    "3": {
        "skill": "planning-coverage-model",
        "report": "stage3_coverage_report.md",
        "cols": "Link_to_Coverage, Cov, FV_Type",
        "extra": "Formal rows need FV_Type. Coverage naming convention settled before Stage 4.",
    },
    "4": {
        "skill": "designing-tb-architecture",
        "report": "stage4_tb_architecture.md",
        "cols": "Gen, Chk, TB_Component",
        "extra": "Architecture decision document IS the report. Paste stats in Section 0.",
    },
    "5": {
        "skill": "reviewing-verification-plan",
        "report": "stage5_review_report.md",
        "cols": "(review — may modify any column)",
        "extra": ("FRESH subagent (not from prior stage). Designer present. "
                  "Read ALL prior reports."),
    },
}

PRIOR_REPORT = {
    "2": "stage1_extraction_report.md",
    "3": "stage2_method_report.md",
    "4": "stage3_coverage_report.md",
    "5": "stage4_tb_architecture.md",
}


# ═══════════════════════════════════════════════════════════════════════════
# Templates
# ═══════════════════════════════════════════════════════════════════════════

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


# ═══════════════════════════════════════════════════════════════════════════
# Target: extraction-scout
# ═══════════════════════════════════════════════════════════════════════════

def cmd_extraction_scout(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(SCOUT_TEMPLATE, **vars)
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Target: extraction-worker
# ═══════════════════════════════════════════════════════════════════════════

def cmd_extraction_worker(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(WORKER_TEMPLATE, **vars)
    body = _template(body,
                     OUTPUT_CSV=args.get("OUTPUT_CSV", ""),
                     OUTPUT_LOG=args.get("OUTPUT_LOG", ""),
                     MATERIALS=f"{args['DOC_DIR']}/materials.md",
                     )
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Targets: coverage-worker, coverage-fill
# ═══════════════════════════════════════════════════════════════════════════

def cmd_coverage_worker(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(COVERAGE_WORKER_TEMPLATE, **vars)
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


def cmd_coverage_fill(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(COVERAGE_FILL_TEMPLATE, **vars)
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Stage 0 — Prerequisites
# ═══════════════════════════════════════════════════════════════════════════

def cmd_stage0(args):
    doc_dir = args["DOC_DIR"]
    vt = args.get("VT", "")
    vp_dir = os.path.realpath(VP_DIR)
    ef_dir = _find_ef()
    vt_abs = os.path.realpath(vt) if vt else ""
    spec_path = args.get("SPEC", "")
    rtl_path = args.get("RTL", "")
    rampup = args.get("RAMPUP", "")

    # Survey
    survey = _run_survey(vt, rtl_path)
    if not rtl_path:
        survey = "(No RTL provided — survey skipped)"
    elif not vt:
        survey = "(vplan-tools not found — survey skipped)"

    # Generate materials.md
    materials = os.path.join(doc_dir, "materials.md")
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    dispatch_dir = os.path.join(doc_dir, "_dispatch")
    vplan = os.path.join(doc_dir, "vplan.db")

    arch_files = [
        ("rtl-reverse-scan.md", "All extraction agents"),
        ("feature-summary.md", "All extraction agents"),
        ("seam-scan.md", "Merge + seam-scan agents"),
        ("archetype-datapath.md", "Datapath-assigned agents only"),
        ("archetype-control-arbiter.md", "Control-assigned agents only"),
        ("archetype-memory-cache.md", "Storage-assigned agents only"),
        ("archetype-bus-protocol.md", "Bus-assigned agents only"),
        ("archetype-reset.md", "Reset-assigned agents only"),
        ("archetype-cdc.md", "CDC-assigned agents only"),
    ]
    arch_rows = "\n".join(
        f"| `{f}` | `{os.path.join(ef_dir, 'reference', f)}` | "
        f"{_exists(os.path.join(ef_dir, 'reference', f))} | {who} |"
        for f, who in arch_files
    )

    vp_files = [
        "synopsys-toolchain.md", "coverage-closure.md",
        "worked-example-l2-evict.md", "stage-details.md",
        "gate-criteria.md", "report-format.md",
    ]
    vp_rows = "\n".join(
        f"| `{f}` | `{os.path.join(vp_dir, 'reference', f)}` | "
        f"{_exists(os.path.join(vp_dir, 'reference', f))} |"
        for f in vp_files
    )

    def status_str(val, label):
        return "PROVIDED" if val else "NOT PROVIDED"

    materials_text = f"""\
# Materials Manifest — {args['MODULE']}

> Generated: {timestamp}
>
> **Every subagent reads this file first.** All file paths, tool directories,
> and reference files are resolved below. Do not search for any file — every
> path you need is documented here.

## Tool Directories

Set these shell variables before running any tool commands:

```bash
VT={vt_abs}
VP={vp_dir}
```

## Source Materials

| Input | Path | Status |
|-------|------|--------|
| Design Spec | `{spec_path or '—'}` | {status_str(spec_path, 'spec')} |
| RTL Source | `{rtl_path or '—'}` | {status_str(rtl_path, 'rtl')} |
| Ramp-up Analysis | `{rampup or '—'}` | {status_str(rampup, 'rampup')} |

## Reference Files — Every Extraction Agent

**Read before your first `add-feature`.** Each agent reads only the files
for its assigned archetype(s):

| File | Absolute Path | Status | Who Reads It |
|------|---------------|--------|-------------|
{arch_rows}

## VP Reference Files (Orchestrator)

The verification-planning orchestrator reads these before dispatching:

| File | Absolute Path | Status |
|------|---------------|--------|
{vp_rows}

## RTL Structure Survey

Output of `vplan.py scan-rtl --survey` — module, clock, parameter, and include inventory:

```
{survey}
```

## Key Output Paths

| Artefact | Path |
|----------|------|
| vPlan (SQLite `.db`; the CSV review view is exported beside it) | `{vplan}` |
| This manifest | `{materials}` |
| Dispatch documents | `{dispatch_dir}/` |
| Feature groups (from scout) | `{doc_dir}/feature_groups.md` |
| Stage reports | `{doc_dir}/stage<N>_*_report.md` |
"""

    _write(materials, materials_text)

    # Stage 0 dispatch doc
    vars = dict(args)
    vars["MATERIALS"] = materials
    body = _template(STAGE0_TEMPLATE, **vars)
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(f"Wrote: {materials}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Stage 1 — Extract Features (fan-out)
# ═══════════════════════════════════════════════════════════════════════════

def cmd_stage1(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(STAGE1_TEMPLATE, **vars)

    spec_line = ""
    if args.get("SPEC"):
        spec_line = f"- `{args['SPEC']}` — Design spec"
    rtl_line = ""
    if args.get("RTL"):
        rtl_line = f"- `{args['RTL']}` — RTL source"
    rampup_line = ""
    if args.get("RAMPUP"):
        rampup_line = f"- `{args['RAMPUP']}` — Ramp-up analysis"

    body = body.replace("__SPEC_LINE__", spec_line)
    body = body.replace("__RTL_LINE__", rtl_line)
    body = body.replace("__RAMPUP_LINE__", rampup_line)

    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Stages 2, 3, 4, 5 — linear
# ═══════════════════════════════════════════════════════════════════════════

def cmd_linear(args):
    stage = args["STAGE"]
    doc_dir = args["DOC_DIR"]
    vplan = os.path.join(doc_dir, "vplan.db")
    cfg = STAGE_CONFIG.get(stage, {})
    prior_file = PRIOR_REPORT.get(stage, "")

    # Fill block from vplan.py stage-columns
    vt = args.get("VT", "")
    fill = _stage_columns(vt, vplan, stage)
    fill_block = ""
    if fill and fill.strip():
        fill_block = f"\n\nCurrent fill state:\n\n```\n{fill}```\n"

    # Prior report
    prior_path = os.path.join(doc_dir, prior_file) if prior_file else ""
    prior_block = ""
    prior_done = ""
    if prior_path:
        prior_block = (
            f"**You MUST read the prior-stage report** (`{prior_path}`). "
            "The reasoning chain carries through.\n"
        )
        prior_done = "- [ ] Report explicitly references the prior-stage report\n"

    # Source lines
    src_lines = ""
    if args.get("SPEC"):
        src_lines += f"- `{args['SPEC']}` — Design spec\n"
    if args.get("RTL"):
        src_lines += f"- `{args['RTL']}` — RTL source\n"

    # Prior line
    prior_line = ""
    if prior_path:
        prior_line = (
            f"- `{prior_path}` — Prior-stage report"
            " (read the reasoning, not just the stats)\n"
        )

    body = _template(STAGE2_TEMPLATE,
                     STAGE=stage,
                     MODULE=args["MODULE"],
                     VPLAN=vplan,
                     MATERIALS=f"{doc_dir}/materials.md",
                     SKILL=cfg.get("skill", ""),
                     DOC_DIR=doc_dir,
                     REPORT=cfg.get("report", ""),
                     COLS=cfg.get("cols", ""),
                     SRC_LINES=src_lines,
                     PRIOR_LINE=prior_line,
                     FILL=fill_block,
                     PRIOR_BLOCK=prior_block,
                     PRIOR_DONE=prior_done,
                     EXTRA=cfg.get("extra", ""),
                     )

    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# Stage 5d — feature-group split (orchestrator)
# ═══════════════════════════════════════════════════════════════════════════

def cmd_stage5d(args):
    vars = dict(args)
    vars["MATERIALS"] = f"{args['DOC_DIR']}/materials.md"
    body = _template(STAGE5D_TEMPLATE, **vars)
    _write(args["OUT"], body)
    print(f"Wrote: {args['OUT']}", file=sys.stderr)
    print(body)


# ═══════════════════════════════════════════════════════════════════════════
# CLI
# ═══════════════════════════════════════════════════════════════════════════

def usage():
    print("Usage: python3 dispatch.py --module=<name> (--stage=<N> | --target=<name>) [flags]")
    print()
    print("Top-level stages:")
    print("  --stage=0,1,2,3,4,5,5d   VP stage dispatch")
    print()
    print("Internal fan-out targets:")
    print("  --target=extraction-scout     Scout: identify feature groups")
    print("  --target=extraction-worker    Worker: extract features from one group")
    print("  --target=coverage-worker      Worker: fill coverage model for one group")
    print("  --target=coverage-fill        Worker: fill coverage code for one group")
    print()
    print("Flags:")
    print("  --spec= --rtl= --rampup= --group= --ranges= --spec-ref=")
    print("  --feature-ids= --cov-prefix= --fragments=")
    print("  --output= --output-csv= --output-log=")


def main(argv):
    args = {
        "MODULE": "", "STAGE": "", "TARGET": "",
        "SPEC": "", "RTL": "", "RAMPUP": "",
        "GROUP": "", "RANGES": "", "SPEC_REF": "",
        "FEATURE_IDS": "", "COV_PREFIX": "", "FRAGMENTS": "",
        "OUT": "", "OUTPUT_CSV": "", "OUTPUT_LOG": "",
    }

    for arg in argv:
        if arg.startswith("--module="):
            args["MODULE"] = arg[len("--module="):]
        elif arg.startswith("--stage="):
            args["STAGE"] = arg[len("--stage="):]
        elif arg.startswith("--target="):
            args["TARGET"] = arg[len("--target="):]
        elif arg.startswith("--spec="):
            args["SPEC"] = arg[len("--spec="):]
        elif arg.startswith("--rtl="):
            args["RTL"] = arg[len("--rtl="):]
        elif arg.startswith("--rampup="):
            args["RAMPUP"] = arg[len("--rampup="):]
        elif arg.startswith("--group="):
            args["GROUP"] = arg[len("--group="):]
        elif arg.startswith("--ranges="):
            args["RANGES"] = arg[len("--ranges="):]
        elif arg.startswith("--spec-ref="):
            args["SPEC_REF"] = arg[len("--spec-ref="):]
        elif arg.startswith("--feature-ids="):
            args["FEATURE_IDS"] = arg[len("--feature-ids="):]
        elif arg.startswith("--cov-prefix="):
            args["COV_PREFIX"] = arg[len("--cov-prefix="):]
        elif arg.startswith("--fragments="):
            args["FRAGMENTS"] = arg[len("--fragments="):]
        elif arg.startswith("--output="):
            args["OUT"] = arg[len("--output="):]
        elif arg.startswith("--output-csv="):
            args["OUTPUT_CSV"] = arg[len("--output-csv="):]
        elif arg.startswith("--output-log="):
            args["OUTPUT_LOG"] = arg[len("--output-log="):]
        elif arg in ("--help", "-h"):
            usage()
            return 0
        else:
            print(f"ERROR: unknown flag: {arg}", file=sys.stderr)
            return 2

    if not args["MODULE"]:
        print("ERROR: --module is required", file=sys.stderr)
        return 2
    if not args["STAGE"] and not args["TARGET"]:
        print("ERROR: --stage or --target is required", file=sys.stderr)
        return 2

    doc_dir = f"docs/verif/{args['MODULE']}"
    args["DOC_DIR"] = doc_dir
    args["VPLAN"] = f"{doc_dir}/vplan.db"

    if not args["OUT"]:
        if args["TARGET"] == "extraction-scout":
            args["OUT"] = os.path.join(doc_dir, "_dispatch", "extraction-scout.md")
        elif args["TARGET"] == "extraction-worker":
            args["OUT"] = os.path.join(
                doc_dir, "_dispatch",
                f"extraction-worker_{args['GROUP'] or 'unnamed'}.md",
            )
        elif args["TARGET"] == "coverage-worker":
            args["OUT"] = os.path.join(
                doc_dir, "_dispatch",
                f"coverage-worker_{args['GROUP'] or 'unnamed'}.md",
            )
        elif args["TARGET"] == "coverage-fill":
            args["OUT"] = os.path.join(
                doc_dir, "_dispatch",
                f"coverage-fill_{args['GROUP'] or 'unnamed'}.md",
            )
        elif args["STAGE"]:
            args["OUT"] = os.path.join(doc_dir, f"dispatch_stage{args['STAGE']}.md")

    vt = _find_vt()
    args["VT"] = vt

    # Dispatch
    target = args["TARGET"]
    stage = args["STAGE"]

    if target == "extraction-scout":
        cmd_extraction_scout(args)
    elif target == "extraction-worker":
        cmd_extraction_worker(args)
    elif target == "coverage-worker":
        cmd_coverage_worker(args)
    elif target == "coverage-fill":
        cmd_coverage_fill(args)
    elif stage == "0":
        cmd_stage0(args)
    elif stage == "1":
        cmd_stage1(args)
    elif stage in ("2", "3", "4", "5"):
        cmd_linear(args)
    elif stage == "5d":
        cmd_stage5d(args)
    else:
        print(f"ERROR: unknown stage: {stage}", file=sys.stderr)
        return 2

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
