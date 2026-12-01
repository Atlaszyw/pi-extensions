# vplan-tools: awk-centric re-architecture

**Date:** 2026-07-22
**Status:** draft

## 1. Motivation

The vPlan CLI currently exists in two parallel implementations — `vplan.sh` (bash, ~1600
lines across 4 files) and `vplan.sh` (tcsh, ~1050 lines). Both contain substantial
business logic inline in shell code: row iteration, field manipulation, filtering, stats
computation. This duplication is fragile: every bug fix, lint enhancement, or schema change
must be done twice.

The tcsh port exposed fundamental incompatibilities: `!` history expansion inside single
quotes, 0x1F Unit Separator loss in aliases, pipe-to-alias only reaching the first
sub-command, `foreach` splitting on US characters, and no multi-line single-quoted strings.

This design converges both implementations onto a shared awk engine layer. Shell scripts
become thin wrappers that parse arguments and call awk — no business logic in shell.

## 2. Architecture

```
                    bash wrapper         tcsh wrapper
                   (vplan.sh ~180L)     (vplan.sh ~180L)
                         │                    │
                         └────────┬───────────┘
                                  │
                    ┌─────────────┴──────────────┐
                    │     10 awk engines         │
                    │  (the shared business      │
                    │   logic layer)             │
                    │                            │
                    │  vplan_read.awk     (CSV→) │
                    │  vplan_write.awk    (→CSV) │
                    │  vplan_row.awk      (g/s/m)│
                    │  vplan_enum_check.awk       │
                    │  vplan_fid_check.awk        │
                    │  vplan_flag2col.awk         │
                    │  vplan_query.awk    [new]   │
                    │  vplan_stats.awk    [new]   │
                    │  vplan_stagecols.awk[new]   │
                    │  vplan_lint.awk     [fix]   │
                    └─────────────────────────────┘
```

**Shell wrapper responsibilities (only these):**

1. Parse command-line arguments (`=~` in tcsh, `case` in bash)
2. Call validation scripts (`fid_check`, `enum_check`) and abort on failure
3. Construct awk invocations with correct `-v` parameters
4. Manage temp files (`mktemp`, `mv` for atomic write, `rm`)
5. Print user-facing output (error messages, usage)

**Shell wrappers must NOT:**

- Iterate over internal-format rows
- Manipulate CSV fields
- Compute statistics or distributions
- Perform lint checks
- Filter or transform query results

## 3. Component Specifications

### 3.1 Existing engines (no changes or minimal fixes)

| Engine | Status | Notes |
|--------|--------|-------|
| `vplan_read.awk` | Done | US hardcoded `sprintf("%c",31)`. Fixed `arr[0]=n` in csv_split. |
| `vplan_write.awk` | Done | US hardcoded. Reads stdin (`-`), writes CSV to stdout. |
| `vplan_row.awk` | Done | US hardcoded. `op=get` uses `printf` (no trailing newline). |
| `vplan_enum_check.awk` | Done | `|`-separated enum lists. Exits 2 on invalid. |
| `vplan_fid_check.awk` | Done | Takes `fre` regex via `-v`. Exits 2 on invalid. |
| `vplan_flag2col.awk` | Fix needed | Currently reads `ARGV` only. Add stdin fallback: if ARGC==1, read from stdin. |

### 3.2 vplan_query.awk [new]

Replaces the tcsh `foreach` loop in `cmd_query`. The shell calls this once and gets
already-filtered results on stdout.

**Interface:**
```
awk -v mode=<filter|count|group|json|diff> \
    [-v fields=FID,Feature] [-v group_col=Method] \
    [-v filter_rtlonly=1] [-v filter_priority=basic] \
    [-v filter_id=ARB.REQ.X.01] [-v filter_missing=coverage|tb] \
    [-v diff_file=/path/to/old.csv] \
    -f vplan_query.awk rows_file [old_rows_file]
```

**Modes and output:**

| Mode | Output |
|------|--------|
| `filter` | Tab-separated columns (default fields) to stdout |
| `count` | Single integer to stdout |
| `group` | `COUNT\tVALUE\n` lines, sorted desc, with `TOTAL` footer |
| `json` | JSON array of objects to stdout |
| `diff` | Added/removed/changed lines + summary footer |

**Filter logic:** Apply all non-empty `filter_*` parameters. Rows matching all filters
proceed to the selected output mode. US separator `sprintf("%c",31)` in internal rows.

### 3.3 vplan_stats.awk [new]

Replaces bash `cmd_stats`. Computes distributions and an 8-char digest.

**Interface:**
```
awk -v csv_name=plan.csv -f vplan_stats.awk rows_file
```

**Output:**
```
vplan-stats plan.csv  digest a1b2c3d4
rows              69
Method            sim 34 | formal 20 | static 15
Level             unit 55 | block 10 | defer 4
Priority          basic 50 | interactive 12 | secondary 7
Coverage_Method   Functional Coverage 30 | Assertion Coverage 25 | N/A 14
FV_Type           assertion 20 | cover 20 | (empty) 29
Req_Location      spec-sourced 60 | [RTL-only] 9
```

**Digest:** `sha1sum` of the body text (rows line + all distribution lines).

### 3.4 vplan_stagecols.awk [new]

Replaces bash `cmd_stage_columns`. Reports column fill rates per stage.

**Interface:**
```
awk -v stage=N -f vplan_stagecols.awk rows_file   # single stage
awk -f vplan_stagecols.awk rows_file               # all stages
```

**Schema (hardcoded):**
```
Stage 1: Feature_ID, Req_Location, Spec_Hash, Feature, Sub_Feature,
         Description, Verification_Goal, Pass_Fail
Stage 2: Test_Type, Method, Level, Priority, Missing_Coverage
Stage 3: Coverage_Method, Link_to_Coverage, FV_Type
Stage 4: TB_Component
```

**Conditional columns (blank is OK when condition met):**
- `Spec_Hash`: only when spec under version control
- `Missing_Coverage`: required when Level in (defer, soc, subsystem)
- `Link_to_Coverage`: not applicable when Coverage_Method is N/A or Testcase
- `FV_Type`: formal rows only
- `TB_Component`: not expected on rows deferred above this level

**Output format:**
```
Stage 2 owns 5 columns of 69 rows:
  column              filled    blank   note
  Test_Type                45       24   
  Method                   60        9   
  Level                    60        9   
  Priority                 55       14   
  Missing_Coverage         10       59   required exactly when Level is defer/soc/subsystem

  Deliverable: fill Test_Type on all 69 rows.
               Missing_Coverage — required exactly when Level is defer/soc/subsystem
```

### 3.5 vplan_lint.awk [fix]

Current issue: reports "Scanned 0 features". Root cause TBD — likely the `FILENAME == cgfile`
trick consuming row input. Fix: redesign the covergroup loading to use a separate file
descriptor or `NR==FNR` pattern with explicit file list.

### 3.6 Deletion: vplan_setfield.awk

Remove this file. Its logic is a simple row-level field update that can be decomposed
into shell-callable steps:

1. `vplan_read.awk` → internal rows
2. `vplan_query.awk` (future) or awk one-liner to match target FID and apply updates
3. `vplan_write.awk` → CSV

The shell uses `vplan_row.awk -v op=set` in a loop (once per update column), which
is precisely what `add-feature` already does via `_rs`. Consistency preferred.

## 4. Shell Wrapper Specification

Both wrappers are ~180 lines and share an identical behavioral contract.

### 4.1 Argument parsing

Each subcommand parses `--flag=value` and positional `<csv>` arguments. The parsing
logic is implementation-specific (bash `case` vs tcsh `=~`), but the resulting variable
values are identical.

### 4.2 Common patterns

Every subcommand follows this skeleton:

```bash
# 1. Parse args into shell variables
while [[ $# -gt 0 ]]; do ... done

# 2. Validate (shell calls awk, checks exit code)
echo "$feature_id" | awk -v fre="$FID_RE" -f fid_check.awk || exit 2
echo "Pass_Fail=$pass_fail" | awk -v val="$pass_fail" -f enum_check.awk || exit 2

# 3. Read CSV to internal format
TMP=$(mktemp)
awk -v cols="$COLS_READ" -f read.awk "$csv" > "$TMP"

# 4. Process (call the appropriate awk engine)
awk -v mode=... -f query.awk "$TMP"   # or stats, stagecols, lint, etc.

# 5. Write back (for mutations)
awk -v cols="$COLS_WRITE" -f write.awk "$TMP" > "$TMP2"
mv "$TMP2" "$csv"   # atomic replace

# 6. Cleanup
rm -f "$TMP"
```

### 4.3 Temp file naming

All temp files use `/tmp/vplan_<op>_XXXXXX` pattern (`mktemp` template):

| Operation | Template |
|-----------|----------|
| read | `vplan_rd_XXXXXX` |
| write | `vplan_wr_XXXXXX` |
| row ops | `vplan_kv_XXXXXX` |
| filter output | `vplan_fo_XXXXXX` |

### 4.4 Exit codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Validation found ERRORs (validate only) |
| 2 | Usage error, file not found, invalid argument value |

### 4.5 Self-discovery

The wrapper determines the awk script directory relative to its own location:

```bash
# bash
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# tcsh
set DIR = "$0:h"
if ("$DIR" == "$0") set DIR = "."
```

## 5. Data Flow (per subcommand)

```
init:
  echo "" | write.awk > tmp; mv tmp csv

add-feature:
  fid_check.awk → enum_check.awk → read.awk → row.awk make → write.awk → mv csv

set-field:
  read.awk → [for each update: row.awk set] → write.awk → mv csv

query:
  read.awk → query.awk (filter/count/group/json/diff) → stdout

validate:
  read.awk → lint.awk → sort | awk format → stdout + exit 1 if ERRORs

stats:
  read.awk → stats.awk → stdout

stage-columns:
  read.awk → stagecols.awk → stdout

snapshot:
  cp csv → snapdir/tag.csv

rename-id:
  read.awk → awk rename logic → write.awk → mv csv

columns / explain:
  No awk — pure shell output (schema/enum data hardcoded in wrapper).
```

## 6. Testing Strategy

A single test suite (`test_vplan.sh`) validates both bash and tcsh wrappers identically:

```
test_vplan.sh --shell=bash   # runs against vplan.sh
test_vplan.sh --shell=tcsh   # runs against vplan.sh
```

**Test categories:**

1. **Schema tests** — Feature_ID regex, enum case sensitivity, column list completeness
2. **CRUD tests** — init, add-feature (single, multi, duplicate rejection, rtl-only)
3. **Mutation tests** — set-field (single field, multi-field, enum validation, unknown column)
4. **Query tests** — filter by id/priority/rtl-only, count, group-by, fields projection, JSON output, diff
5. **Validation tests** — each of 19 lint categories with fixtures, exit code 1 on ERROR
6. **Stats tests** — digest stability (same input → same digest)
7. **Snapshot tests** — save, list, since query
8. **Rename tests** — single id, prefix-based, collision rejection
9. **Boundary tests** — empty CSV, spaces in values, `[RTL-only]` glob protection, special chars in descriptions

## 7. Migration Plan

1. **Create new awk scripts** (Phase 1): `vplan_query.awk`, `vplan_stats.awk`, `vplan_stagecols.awk`
2. **Fix existing awk scripts** (Phase 1): `vplan_lint.awk`, `vplan_flag2col.awk`
3. **Rewrite bash wrapper** (Phase 2): strip to ~180 lines, delegate to awk
4. **Rewrite tcsh wrapper** (Phase 2): strip to ~180 lines, delegate to awk
5. **Delete deprecated files** (Phase 2): `vplan_setfield.awk`, `vplan_schema.sh`, `vplan_table.sh`, `vplan_lint.sh`
6. **Update test suite** (Phase 3): run both wrappers, verify identical output
7. **Verify against verification-planning skill** (Phase 4): run the full stage 1-4 workflow

Files kept:
- `vplan.sh` (rewritten)
- `vplan.sh` (rewritten)
- `scan_rtl.sh` (unchanged)
- `gen_cov.sh` (unchanged)
- `test_vplan.sh` (updated)
- 10 awk engines in the skill directory
- Reference docs in `reference/`

Files removed:
- `vplan_schema.sh` (schema now in awk BEGIN blocks)
- `vplan_table.sh` (row ops now in `vplan_row.awk`)
- `vplan_lint.sh` (merged into `vplan_lint.awk`)
