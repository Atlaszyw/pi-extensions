# vplan-tools awk-centric re-architecture — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Converge bash and tcsh vPlan CLIs onto a shared awk engine layer; shell wrappers become ~180-line thin argument parsers.

**Architecture:** 10 awk engines implement all business logic (read/write/row/validate/query/stats/stagecols/lint). Two shell wrappers (bash + tcsh, ~180 lines each) parse arguments, call awk, and manage temp files. No business logic in shell.

**Tech Stack:** awk (gawk or POSIX), bash 4+, tcsh 6.24+, sha1sum, mktemp.

## Global Constraints

- Written to `docs/superpowers/plans/2026-07-22-vplan-awk-centric-plan.md`
- All 10 awk scripts live in `$VT_DIR/` side by side with vplan.sh/vplan.sh
- US (Unit Separator 0x1F) is hardcoded in every awk script as `BEGIN { US = sprintf("%c", 31) }` — never passed via `-v us=`
- Shell wrappers NEVER iterate over internal-format rows
- Temp files use `/tmp/vplan_<op>_XXXXXX` naming
- Atomic writes: write to temp, mv to target
- Exit codes: 0=success, 1=ERRORs found (validate only), 2=usage/validation error

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `vplan_flag2col.awk` | **Modify** | Add stdin fallback |
| `vplan_lint.awk` | **Fix** | Coverage file loading with cgfile split |
| `vplan_query.awk` | **Create** | 5 query modes (filter/count/group/json/diff) |
| `vplan_stats.awk` | **Create** | 6-column distribution + sha1 digest |
| `vplan_stagecols.awk` | **Create** | Stage fill-rate report |
| `vplan.sh` | **Rewrite** | Bash wrapper (~180L), delegates to awk |
| `vplan.sh` | **Rewrite** | Tcsh wrapper (~180L), delegates to awk |
| `vplan_setfield.awk` | **Delete** | Logic moved to shell+row.awk |
| `vplan_schema.sh` | **Delete** | Schema now in awk BEGIN blocks |
| `vplan_table.sh` | **Delete** | Row ops now in vplan_row.awk |
| `vplan_lint.sh` | **Delete** | Lint now exclusively in vplan_lint.awk |
| `test_vplan.sh` | **Modify** | Run against both wrappers |

---

### Task 1: Fix vplan_flag2col.awk — add stdin fallback

**Files:**
- Modify: `vplan_flag2col.awk`

**Interfaces:**
- Produces: `Foo_Bar` column name to stdout, one per input flag
- Consumes: flags via ARGV (existing) OR stdin (new fallback)

When called as `echo "--foo-bar=val" | awk -f flag2col.awk`, current code reads ARGV which is empty for stdin. Add detection: if ARGC == 1 (only the script name), read from stdin instead.

- [ ] **Step 1: Write the fixed file**

```awk
#!/usr/bin/env awk -f
# vplan_flag2col.awk — convert --foo-bar=val to Foo_Bar column name
BEGIN {
    if (ARGC > 1) {
        for (i = 1; i < ARGC; i++) {
            process(ARGV[i])
        }
    } else {
        # stdin fallback
        while ((getline line < "-") > 0) {
            process(line)
        }
    }
    exit
}

function process(s) {
    sub(/^--/, "", s)
    sub(/=.*/, "", s)
    n = split(s, w, "-")
    for (j = 1; j <= n; j++)
        printf "%s%s", (j > 1 ? "_" : ""), toupper(substr(w[j], 1, 1)) substr(w[j], 2)
    printf "\n"
}
```

- [ ] **Step 2: Test ARGV mode**

```bash
awk -f vplan_flag2col.awk "--method=sim" "--level=unit"
```
Expected output:
```
Method
Level
```

- [ ] **Step 3: Test stdin mode**

```bash
echo "--method=sim" | awk -f vplan_flag2col.awk
```
Expected output:
```
Method
```

- [ ] **Step 4: Commit**

```bash
git add vplan_flag2col.awk
git commit -m "fix(flag2col): add stdin fallback for pipe usage"
```

---

### Task 2: Fix vplan_lint.awk — repair covergroup loading

**Files:**
- Modify: `vplan_lint.awk:1-250` (restructure BEGIN and file handling)

**Interfaces:**
- Consumes: `-v cgfile="" -v spechash="" -v fre="regex" -v crev="regex" rows_file`
- Produces: `SEVERITY|CATEGORY|FID|ROWNUM|MESSAGE` lines to stdout

**Root cause:** The `FILENAME == cgfile` trick in the original awk processes the covergroups file BEFORE the rows file, but the main body also matches covergroup lines as rows. Fix: explicitly handle both files with `NR == FNR` pattern (first file = rows) and load covergroups before processing.

- [ ] **Step 1: Rewrite the file loading section**

Replace the current `FILENAME == cgfile && cgfile != ""` block at the top and the main processing block. The new structure:

```awk
BEGIN { US = sprintf("%c", 31) }

# Load covergroups BEFORE processing rows (if provided)
# Use BEGINFILE or a separate invocation approach:
# Since we need cgfile loaded before rows, and NR==FNR doesn't work
# when cgfile is optional, use a simpler approach: if cgfile is set,
# load it first with getline, then process rows.

{
    rown = NR + 1
    fid = get_field($0, "Feature_ID")
    rows[nr] = $0
    fids[nr] = fid
    rownums[nr] = rown
    nr++
}

END {
    # Load covergroups from file if specified
    if (cgfile != "") {
        while ((getline < cgfile) > 0) {
            gsub(/^[[:space:]]+|[[:space:]]+$/, "")
            sub(/#.*/, "")
            if ($0 != "") cgset[$0] = 1
        }
        close(cgfile)
    }

    # ... (existing check logic unchanged, all 8 checks in END block)
}
```

- [ ] **Step 2: Verify with a sample CSV**

```bash
# Create test CSV with 1 feature
rm -f /tmp/vplan_lint_test.csv
./vplan.sh init /tmp/vplan_lint_test.csv
./vplan.sh add-feature /tmp/vplan_lint_test.csv --id=ARB.REQ.X.01 --pass-fail="Self-Checking"

# Run lint — should find 1 feature
awk -v cgfile="" -v spechash="" \
    -v fre='^[A-Z0-9]+(\.[A-Z0-9_]+){1,3}$' \
    -v crev='^\w+\.\w+_cg\.\w+$' \
    -f vplan_lint.awk <(awk -v cols="Feature_ID|Req_Location|Spec_Hash|Feature|Sub_Feature|Description|Verification_Goal|Pass_Fail|Test_Type|Method|Level|Priority|Coverage_Method|Link_to_Coverage|Missing_Coverage|FV_Type|TB_Component" \
        -f vplan_read.awk /tmp/vplan_lint_test.csv)
```

Expected: `Scanned 1 features:` (not 0).

- [ ] **Step 3: Test with covergroups file**

```bash
echo "arbcov.foo_cg.cp_bar" > /tmp/cg.txt
# Expect INFO or no issue about orphan-coverage
```

- [ ] **Step 4: Commit**

```bash
git add vplan_lint.awk
git commit -m "fix(lint): move covergroup loading to END block, fix 0-feature scan"
```

---

### Task 3: Create vplan_query.awk

**Files:**
- Create: `vplan_query.awk`

**Interfaces:**
- Consumes: `-v mode=filter|count|group|json|diff -v fields=FID,Feat -v group_col=Method -v filter_rtlonly=1 -v filter_priority=basic -v filter_id=FID -v filter_missing=coverage|tb -v diff_file=old.csv` plus rows file (and optional old_rows_file for diff)
- Produces: mode-dependent output to stdout

- [ ] **Step 1: Write vplan_query.awk**

```awk
#!/usr/bin/env awk -f
# vplan_query.awk — filter/project/group/count/json/diff on internal-format rows
BEGIN { US = sprintf("%c", 31) }

function get_field(row, name,    n, i, key, val) {
    n = split(row, parts, US)
    for (i = 1; i <= n; i++) {
        split(parts[i], kv, "=")
        key = kv[1]; val = kv[2]
        for (j = 3; j <= length(kv); j++) val = val "=" kv[j]
        if (key == name) {
            gsub(/\\\\/, "\\", val)
            gsub(/\\x1F/, US, val)
            return val
        }
    }
    return ""
}

function matches(row) {
    fid = get_field(row, "Feature_ID")
    rl  = get_field(row, "Req_Location")
    lvl = tolower(get_field(row, "Level"))
    pr  = tolower(get_field(row, "Priority"))
    cm  = get_field(row, "Coverage_Method")
    tb  = get_field(row, "TB_Component")
    link = get_field(row, "Link_to_Coverage")

    if (filter_id != "" && fid != filter_id) return 0
    if (filter_rtlonly == 1 && rl != "[RTL-only]") return 0
    if (filter_priority != "" && pr != filter_priority) return 0

    if (filter_missing != "") {
        if (filter_missing == "coverage") {
            if ((cm == "Functional Coverage" || cm == "Assertion Coverage") && link == "")
                return 1
            return 0
        } else if (filter_missing == "tb") {
            if ((lvl == "unit" || lvl == "block" || lvl == "") && cm != "N/A" && tb == "")
                return 1
            return 0
        }
    }
    return 1
}

# ── DIFF mode ──
ARGV[1] == diff_file { diffsrc = ARGV[1]; next }

# ── Main row processing ──
{
    if (matches($0)) {
        filt_rows[nf] = $0
        fid_val = get_field($0, "Feature_ID")
        nf++
    }
    if (mode == "diff" && diffsrc != "") {
        diff_new[fid_val] = $0
    }
}

END {
    if (mode == "diff") {
        # Load old rows from diff_file
        while ((getline < diffsrc) > 0) {
            old_fid = get_field($0, "Feature_ID")
            diff_old[old_fid] = $0
        }
        close(diffsrc)
        added = 0; removed = 0; changed = 0;
        for (f in diff_new) {
            if (!(f in diff_old)) { printf "+ %-30s only in new\n", f; added++ }
        }
        for (f in diff_old) {
            if (!(f in diff_new)) { printf "- %-30s only in old\n", f; removed++ }
        }
        for (f in diff_new) {
            if (f in diff_old) {
                n_r = split(diff_new[f], nflds, US)
                o_r = split(diff_old[f], oflds, US)
                # Compare all fields
                for (c in colnames) {
                    nv = get_field(diff_new[f], colnames[c])
                    ov = get_field(diff_old[f], colnames[c])
                    if (nv != ov) { printf "~ %-30s %s: '%s' -> '%s'\n", f, colnames[c], ov, nv; changed++ }
                }
            }
        }
        printf "\n%d added / %d removed / %d field change(s)\n", added, removed, changed
        exit
    }

    if (mode == "count") { print nf; exit }

    if (mode == "group") {
        for (i = 0; i < nf; i++) {
            gv = get_field(filt_rows[i], group_col)
            if (gv == "") gv = "(empty)"
            gcounts[gv]++
        }
        n = asorti(gcounts, sorted_keys, "@val_num_desc")
        for (i = 1; i <= n; i++) {
            k = sorted_keys[i]
            printf "%6d  %s\n", gcounts[k], k
        }
        printf "%6d  %s\n", nf, "TOTAL"
        exit
    }

    if (mode == "json") {
        nfields = split(fields, flist, ",")
        printf "["
        for (i = 0; i < nf; i++) {
            if (i > 0) printf ","
            printf "\n  {"
            for (j = 1; j <= nfields; j++) {
                if (j > 1) printf ","
                v = get_field(filt_rows[i], flist[j])
                gsub(/"/, "\\\"", v)
                printf "\"%s\":\"%s\"", flist[j], v
            }
            printf "}"
        }
        printf "\n]\n"
        exit
    }

    # Default: filter (tab-separated output)
    nfields = split(fields, flist, ",")
    for (i = 0; i < nf; i++) {
        out = ""
        for (j = 1; j <= nfields; j++) {
            if (j > 1) out = out "\t"
            out = out get_field(filt_rows[i], flist[j])
        }
        print out
    }
}
```

- [ ] **Step 2: Create test CSV and verify filter mode**

```bash
# Create test data with 3 rows
rm -f /tmp/qt.csv
vplan.sh init /tmp/qt.csv
vplan.sh add-feature /tmp/qt.csv --id=A.REQ.X.01 --pass-fail="Self-Checking"
vplan.sh add-feature /tmp/qt.csv --id=A.REQ.Y.01 --pass-fail="Self-Checking"
vplan.sh add-feature /tmp/qt.csv --id=A.TIMEOUT.01 --rtl-only --pass-fail="Self-Checking"

# Generate internal rows
awk -v cols="Feature_ID|Req_Location|Pass_Fail" -f vplan_read.awk /tmp/qt.csv > /tmp/qt_rows.txt

# Filter mode
awk -v mode=filter -v fields="Feature_ID,Req_Location,Pass_Fail" -f vplan_query.awk /tmp/qt_rows.txt
# Expected: 3 tab-separated lines
```

- [ ] **Step 3: Test count, group, json, rtl-only filter**

```bash
# Count
awk -v mode=count -f vplan_query.awk /tmp/qt_rows.txt
# Expected: 3

# Group by Req_Location
awk -v mode=group -v group_col=Req_Location -f vplan_query.awk /tmp/qt_rows.txt
# Expected: 1 (empty) 2, 1 [RTL-only]

# RTL-only filter
awk -v mode=filter -v filter_rtlonly=1 -v fields=Feature_ID -f vplan_query.awk /tmp/qt_rows.txt
# Expected: A.TIMEOUT.01

# JSON
awk -v mode=json -v fields=Feature_ID,Pass_Fail -f vplan_query.awk /tmp/qt_rows.txt
# Expected: JSON array with 3 objects
```

- [ ] **Step 4: Test diff mode**

```bash
# Copy first 3 rows as "old"
head -5 /tmp/qt.csv > /tmp/qt_old.csv
awk -v cols="Feature_ID|Req_Location|Pass_Fail" -f vplan_read.awk /tmp/qt_old.csv > /tmp/qt_old_rows.txt
awk -v mode=diff -v diff_file=/tmp/qt_old_rows.txt -f vplan_query.awk /tmp/qt_rows.txt
# Expected: shows changes
```

- [ ] **Step 5: Commit**

```bash
git add vplan_query.awk
git commit -m "feat: vplan_query.awk — 5-mode query engine (filter/count/group/json/diff)"
```

---

### Task 4: Create vplan_stats.awk

**Files:**
- Create: `vplan_stats.awk`

**Interfaces:**
- Consumes: `-v csv_name=plan.csv` + rows file on stdin/file
- Produces: distribution summary + 8-char digest to stdout

- [ ] **Step 1: Write vplan_stats.awk**

```awk
#!/usr/bin/env awk -f
# vplan_stats.awk — distribution summary with digest
BEGIN { US = sprintf("%c", 31) }

function get_field(row, name,    n, i, key, val) {
    n = split(row, parts, US)
    for (i = 1; i <= n; i++) {
        split(parts[i], kv, "=")
        key = kv[1]; val = kv[2]
        for (j = 3; j <= length(kv); j++) val = val "=" kv[j]
        if (key == name) {
            gsub(/\\\\/, "\\", val)
            gsub(/\\x1F/, US, val)
            return val
        }
    }
    return ""
}

{
    rows[nr++] = $0
    m = get_field($0, "Method");        m = (m != "" ? m : "(empty)")
    l = get_field($0, "Level");         l = (l != "" ? l : "(empty)")
    p = get_field($0, "Priority");      p = (p != "" ? p : "(empty)")
    cm = get_field($0, "Coverage_Method"); cm = (cm != "" ? cm : "(empty)")
    fv = get_field($0, "FV_Type");      fv = (fv != "" ? fv : "(empty)")
    rl = get_field($0, "Req_Location")
    if (rl == "") rl = "(empty)"
    else if (rl == "[RTL-only]") rl = "[RTL-only]"
    else rl = "spec-sourced"

    mc[ tolower(m) ]++
    lc[ tolower(l) ]++
    pc[ tolower(p) ]++
    cmc[ cm ]++
    fvc[ tolower(fv) ]++
    rlc[ rl ]++
}

function fmt_dist(arr,     out, i, sorted, n) {
    n = 0; for (v in arr) { sorted_keys[++n] = v; sorted_vals[v] = arr[v] }
    # Sort by count desc
    for (i = 1; i <= n; i++) {
        for (j = i+1; j <= n; j++) {
            if (sorted_vals[sorted_keys[j]] > sorted_vals[sorted_keys[i]]) {
                tmp = sorted_keys[i]; sorted_keys[i] = sorted_keys[j]; sorted_keys[j] = tmp
            }
        }
    }
    out = ""
    for (i = 1; i <= n; i++) {
        if (out != "") out = out " | "
        out = out sorted_keys[i] " " sorted_vals[sorted_keys[i]]
    }
    return out
}

END {
    body = sprintf("rows              %d\n", nr)
    body = body sprintf("%-18s%s\n", "Method", fmt_dist(mc))
    body = body sprintf("%-18s%s\n", "Level", fmt_dist(lc))
    body = body sprintf("%-18s%s\n", "Priority", fmt_dist(pc))
    body = body sprintf("%-18s%s\n", "Coverage_Method", fmt_dist(cmc))
    body = body sprintf("%-18s%s\n", "FV_Type", fmt_dist(fvc))
    body = body sprintf("%-18s%s", "Req_Location", fmt_dist(rlc))

    cmd = "echo '" body "' | sha1sum | cut -c1-8"
    cmd | getline digest
    close(cmd)
    sub(/[[:space:]]+$/, "", digest)

    printf "vplan-stats %s  digest %s\n", csv_name, digest
    print body
}
```

- [ ] **Step 2: Test with multi-row CSV**

```bash
awk -v csv_name=plan.csv -f vplan_stats.awk /tmp/qt_rows.txt
```
Expected: header line with digest, 6 distribution lines.

- [ ] **Step 3: Verify digest is deterministic**

```bash
# Run twice, same digest
awk -v csv_name=plan.csv -f vplan_stats.awk /tmp/qt_rows.txt | head -1
awk -v csv_name=plan.csv -f vplan_stats.awk /tmp/qt_rows.txt | head -1
# Expected: identical digest values
```

- [ ] **Step 4: Commit**

```bash
git add vplan_stats.awk
git commit -m "feat: vplan_stats.awk — distribution summary with digest"
```

---

### Task 5: Create vplan_stagecols.awk

**Files:**
- Create: `vplan_stagecols.awk`

**Interfaces:**
- Consumes: `-v stage=N` (optional, omit for all stages) + rows file
- Produces: stage completion report to stdout

- [ ] **Step 1: Write vplan_stagecols.awk**

```awk
#!/usr/bin/env awk -f
# vplan_stagecols.awk — stage column fill-rate report
BEGIN {
    US = sprintf("%c", 31)

    # Stage definitions (hardcoded from schema)
    # Stage 1
    s1[1]="Feature_ID"; s1[2]="Req_Location"; s1[3]="Spec_Hash"; s1[4]="Feature"
    s1[5]="Sub_Feature"; s1[6]="Description"; s1[7]="Verification_Goal"; s1[8]="Pass_Fail"
    # Stage 2
    s2[1]="Test_Type"; s2[2]="Method"; s2[3]="Level"; s2[4]="Priority"; s2[5]="Missing_Coverage"
    # Stage 3
    s3[1]="Coverage_Method"; s3[2]="Link_to_Coverage"; s3[3]="FV_Type"
    # Stage 4
    s4[1]="TB_Component"

    # Conditional notes
    cond["Spec_Hash"] = "only when the spec is under version control (no hash to stamp otherwise)"
    cond["Missing_Coverage"] = "required exactly when Level is defer/soc/subsystem"
    cond["Link_to_Coverage"] = "not applicable when Coverage_Method is N/A or Testcase"
    cond["FV_Type"] = "formal rows only (assertion/cover pairs); blank on pure sim rows"
    cond["TB_Component"] = "not expected on rows deferred above this level"

    stages[1]=s1; ns[1]=8
    stages[2]=s2; ns[2]=5
    stages[3]=s3; ns[3]=3
    stages[4]=s4; ns[4]=1
}

function get_field(row, name,    n, i, key, val) {
    n = split(row, parts, US)
    for (i = 1; i <= n; i++) {
        split(parts[i], kv, "=")
        key = kv[1]; val = kv[2]
        for (j = 3; j <= length(kv); j++) val = val "=" kv[j]
        if (key == name) {
            gsub(/\\\\/, "\\", val)
            gsub(/\\x1F/, US, val)
            return val
        }
    }
    return ""
}

{ rows[nr++] = $0 }

END {
    nrows = nr
    for (sg = 1; sg <= 4; sg++) {
        if (want_stage != "" && sg != want_stage) continue
        cols = stages[sg]
        ncols = ns[sg]

        printf "\nStage %d owns %d columns of %d rows:\n", sg, ncols, nrows
        printf "  %-20s %8s %8s   %s\n", "column", "filled", "blank", "note"

        owed_count = 0
        for (ci = 1; ci <= ncols; ci++) {
            col = cols[ci]
            filled = 0
            for (ri = 0; ri < nrows; ri++) {
                if (get_field(rows[ri], col) != "") filled++
            }
            blank = nrows - filled
            note = (col in cond ? cond[col] : "")
            printf "  %-20s %8d %8d   %s\n", col, filled, blank, note
            if (blank > 0 && !(col in cond)) owed_count++
        }
        if (owed_count > 0) {
            printf "\n  Deliverable: fill unconditional columns on all %d rows.\n", nrows
        } else {
            printf "\n  Deliverable: nothing unconditionally owed at stage %d.\n", sg
        }
    }
}
```

- [ ] **Step 2: Test with sample data**

```bash
awk -v want_stage=1 -f vplan_stagecols.awk /tmp/qt_rows.txt
awk -v want_stage=2 -f vplan_stagecols.awk /tmp/qt_rows.txt
# Expected: Stage 1 report (all columns have fill rates), Stage 2 report
```

- [ ] **Step 3: Test all stages**

```bash
awk -f vplan_stagecols.awk /tmp/qt_rows.txt
# Expected: reports for stages 1-4
```

- [ ] **Step 4: Commit**

```bash
git add vplan_stagecols.awk
git commit -m "feat: vplan_stagecols.awk — stage column fill-rate report"
```

---

### Task 6: Rewrite vplan.sh — thin bash wrapper

**Files:**
- Modify: `vplan.sh` (full rewrite, ~180 lines)

**Interfaces:**
- Consumes: same CLI flags as original vplan.sh
- Produces: identical behavior, all logic delegated to awk scripts

- [ ] **Step 1: Write the thin wrapper skeleton**

The wrapper follows this pattern for every subcommand:

```bash
#!/usr/bin/env bash
set -o pipefail

# ── Self-location ──
VP="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COLS_READ="$(IFS='|'; echo "${COLUMNS[*]}")"  # hardcode the pipe-separated list
COLS_WRITE="$(IFS=','; echo "${COLUMNS[*]}")" # hardcode the comma-separated list

# ── Helpers ──
die() { echo "ERROR: $*" >&2; exit 2; }

# ── Column list (hardcoded) ──
COLUMNS=(Feature_ID Req_Location Spec_Hash Feature Sub_Feature
  Description Verification_Goal Pass_Fail Test_Type Method
  Level Priority Coverage_Method Link_to_Coverage
  Missing_Coverage FV_Type TB_Component)

COLS_READ="Feature_ID|Req_Location|Spec_Hash|Feature|Sub_Feature|Description|Verification_Goal|Pass_Fail|Test_Type|Method|Level|Priority|Coverage_Method|Link_to_Coverage|Missing_Coverage|FV_Type|TB_Component"

COLS_WRITE="Feature_ID,Req_Location,Spec_Hash,Feature,Sub_Feature,Description,Verification_Goal,Pass_Fail,Test_Type,Method,Level,Priority,Coverage_Method,Link_to_Coverage,Missing_Coverage,FV_Type,TB_Component"

FID_RE='^[A-Z0-9]+(\.[A-Z0-9_]+){1,3}$'
COV_RE='^\w+\.\w+_cg\.\w+$'

# ── Dispatch ──
case "${1:-}" in
  init)          shift; cmd_init "$@" ;;
  add-feature)   shift; cmd_add "$@" ;;
  set-field)     shift; cmd_set "$@" ;;
  rename-id)     shift; cmd_rename "$@" ;;
  query)         shift; cmd_query "$@" ;;
  validate)      shift; cmd_validate "$@" ;;
  explain)       shift; cmd_explain "$@" ;;
  columns)       shift; cmd_columns "$@" ;;
  stats)         shift; cmd_stats "$@" ;;
  snapshot)      shift; cmd_snapshot "$@" ;;
  stage-columns) shift; cmd_stagecols "$@" ;;
  *) die "unknown subcommand" ;;
esac
```

- [ ] **Step 2: Write cmd_init**

```bash
cmd_init() {
  local csv="" force=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --force) force=1 ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: init <csv> [--force]"
  [[ -f "$csv" && $force -eq 0 ]] && die "$csv already exists; use --force"

  local tmp; tmp=$(mktemp /tmp/vplan_init_XXXXXX.csv)
  </dev/null awk -v cols="$COLS_WRITE" -f "$VP/vplan_write.awk" > "$tmp"
  mv "$tmp" "$csv"
}
```

- [ ] **Step 3: Write cmd_add**

```bash
cmd_add() {
  local csv="" id="" rl="" ro=0 sh="" ft="" sf="" de="" gl="" pf=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --id=*)        id="${1#*=}" ;;
      --req-loc=*)   rl="${1#*=}" ;;
      --rtl-only)    ro=1 ;;
      --spec-hash=*) sh="${1#*=}" ;;
      --feature=*)   ft="${1#*=}" ;;
      --sub-feature=*) sf="${1#*=}" ;;
      --desc=*)      de="${1#*=}" ;;
      --goal=*)      gl="${1#*=}" ;;
      --pass-fail=*) pf="${1#*=}" ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: add-feature <csv> --id=<FID> [...]"
  [[ -z "$id" ]] && die "--id is required"
  [[ $ro -eq 1 && -n "$rl" ]] && die "--rtl-only and --req-loc are mutually exclusive"

  # Validate
  echo "$id" | awk -v fre="$FID_RE" -f "$VP/vplan_fid_check.awk" || exit 2
  echo "Pass_Fail=$pf" | awk -v val="$pf" -f "$VP/vplan_enum_check.awk" || exit 2
  [[ $ro -eq 1 ]] && rl="[RTL-only]"

  # Build new row
  local kv; kv=$(mktemp /tmp/vplan_kv_XXXXXX)
  printf "Feature_ID=%s\nReq_Location=%s\nSpec_Hash=%s\nFeature=%s\nSub_Feature=%s\nDescription=%s\nVerification_Goal=%s\nPass_Fail=%s\n" \
    "$id" "$rl" "$sh" "$ft" "$sf" "$de" "$gl" "$pf" > "$kv"
  local new_row; new_row=$(awk -v op=make -v cols_list="$COLS_WRITE" -f "$VP/vplan_row.awk" "$kv")
  rm -f "$kv"

  # If CSV exists, read old rows and append
  local old_rows=""
  if [[ -f "$csv" ]]; then
    old_rows=$(mktemp /tmp/vplan_rd_XXXXXX)
    awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$old_rows"
  fi

  local out; out=$(mktemp /tmp/vplan_wr_XXXXXX)
  if [[ -n "$old_rows" && -s "$old_rows" ]]; then
    (cat "$old_rows"; echo "$new_row") | awk -v cols="$COLS_WRITE" -f "$VP/vplan_write.awk" > "$out"
    rm -f "$old_rows"
  else
    echo "$new_row" | awk -v cols="$COLS_WRITE" -f "$VP/vplan_write.awk" > "$out"
  fi
  mv "$out" "$csv"
}
```

- [ ] **Step 4: Write cmd_query** (delegates entirely to vplan_query.awk)

```bash
cmd_query() {
  local csv="" mode=filter rtl=0 miss="" prio="" qid="" cnt=0 json=0
  local fields="Feature_ID,Req_Location,Method,Level,Priority,Description"
  local grp="" diff="" since=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --rtl-only)   rtl=1 ;;
      --missing=*)  miss="${1#*=}" ;;
      --priority=*) prio="${1#*=}" ;;
      --id=*)       qid="${1#*=}" ;;
      --count)      cnt=1 ;;
      --json)       json=1 ;;
      --fields=*)   fields="${1#*=}" ;;
      --group-by=*) grp="${1#*=}" ;;
      --diff=*)     diff="${1#*=}" ;;
      --since=*)    since="${1#*=}" ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: query <csv> [filters...]"

  # Resolve --since to a snapshot path
  if [[ -n "$since" ]]; then
    diff="$csv:h/.vplan-snapshots/${since}.csv"
    [[ -f "$diff" ]] || die "no snapshot tagged '${since}'"
  fi

  local rows; rows=$(mktemp /tmp/vplan_qr_XXXXXX)
  awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$rows"

  # Determine mode and delegate
  local awkmode="filter"
  [[ $cnt -eq 1 ]] && awkmode="count"
  [[ $json -eq 1 ]] && awkmode="json"
  [[ -n "$grp" ]]   && awkmode="group"
  [[ -n "$diff" ]]  && awkmode="diff"

  awk -v mode="$awkmode" \
      -v fields="$fields" \
      -v group_col="${grp:-}" \
      -v filter_rtlonly="$rtl" \
      -v filter_priority="$prio" \
      -v filter_id="$qid" \
      -v filter_missing="$miss" \
      -v diff_file="$diff" \
      -f "$VP/vplan_query.awk" "$rows"

  rm -f "$rows"
}
```

- [ ] **Step 5: Write cmd_set** (delegates row manipulation to vplan_row.awk)

```bash
cmd_set() {
  local csv="" id="" updates=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --id=*) id="${1#*=}" ;;
      --*=*) updates+=("$1") ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: set-field <csv> --id=<FID> [--<col>=<val> ...]"
  [[ -z "$id" ]] && die "--id is required"
  [[ ${#updates[@]} -eq 0 ]] && die "no --<column>=<value> given"

  # Validate enum columns in updates
  for u in "${updates[@]}"; do
    col=$(echo "${u%%=*}" | sed 's/^--//; s/-/_/g' | awk '{
      n=split($0,w,"_"); for(i=1;i<=n;i++) printf "%s%s",(i>1?"_":""),toupper(substr(w[i],1,1))substr(w[i],2); print""}')
    val="${u#*=}"
    echo "${col}=${val}" | awk -v val="$val" -f "$VP/vplan_enum_check.awk" || exit 2
  done

  local rows; rows=$(mktemp /tmp/vplan_rd_XXXXXX)
  awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$rows"
  if [[ ! -s "$rows" ]]; then
    rm -f "$rows"
    die "Feature_ID not found: $id"
  fi

  local out; out=$(mktemp /tmp/vplan_sf_XXXXXX)
  local found=0
  while IFS= read -r row; do
    [[ -z "$row" ]] && continue
    local fid; fid=$(echo "$row" | awk -v op=get -v col=Feature_ID -f "$VP/vplan_row.awk")
    if [[ "$fid" == "$id" ]]; then
      found=1; local mr="$row"
      for u in "${updates[@]}"; do
        col=$(echo "${u%%=*}" | sed 's/^--//; s/-/_/g' | awk '{
          n=split($0,w,"_"); for(i=1;i<=n;i++) printf "%s%s",(i>1?"_":""),toupper(substr(w[i],1,1))substr(w[i],2); print""}')
        val="${u#*=}"
        mr=$(echo "$mr" | awk -v op=set -v col="$col" -v val="$val" -f "$VP/vplan_row.awk")
      done
      echo "$mr"
    else
      echo "$row"
    fi
  done < "$rows" > "$out"
  rm -f "$rows"

  [[ $found -eq 0 ]] && { rm -f "$out"; die "Feature_ID not found: $id"; }

  local tmp; tmp=$(mktemp /tmp/vplan_wr_XXXXXX)
  cat "$out" | awk -v cols="$COLS_WRITE" -f "$VP/vplan_write.awk" > "$tmp"
  mv "$tmp" "$csv"
  rm -f "$out"
}
```

- [ ] **Step 6: Write cmd_stats** (pure delegation)

```bash
cmd_stats() {
  [[ $# -eq 0 ]] && die "usage: stats <csv>"
  local csv="$1"
  local rows; rows=$(mktemp /tmp/vplan_st_XXXXXX)
  awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$rows"
  awk -v csv_name="$(basename "$csv")" -f "$VP/vplan_stats.awk" "$rows"
  rm -f "$rows"
}
```

- [ ] **Step 7: Write cmd_stagecols**

```bash
cmd_stagecols() {
  local csv="" stage=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --stage=*) stage="${1#*=}" ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: stage-columns <csv> [--stage=N]"
  local rows; rows=$(mktemp /tmp/vplan_sc_XXXXXX)
  awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$rows"
  awk -v want_stage="$stage" -f "$VP/vplan_stagecols.awk" "$rows"
  rm -f "$rows"
}
```

- [ ] **Step 8: Write cmd_validate**

```bash
cmd_validate() {
  local csv="" cgfile="" spechash=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --covergroups=*) cgfile="${1#*=}" ;;
      --spec-hash=*) spechash="${1#*=}" ;;
      --*) die "unknown flag: $1" ;;
      *) csv="$1" ;;
    esac; shift
  done
  [[ -z "$csv" ]] && die "usage: validate <csv> [--covergroups=FILE] [--spec-hash=HASH]"

  local rows; rows=$(mktemp /tmp/vplan_vr_XXXXXX)
  awk -v cols="$COLS_READ" -f "$VP/vplan_read.awk" "$csv" > "$rows"
  local nf; nf=$(wc -l < "$rows")

  awk -v cgfile="${cgfile:-}" -v spechash="${spechash:-}" \
      -v fre="$FID_RE" -v crev="$COV_RE" \
      -f "$VP/vplan_lint.awk" "$rows" \
    | sort -t'|' -k1,1 -k4,4n \
    | awk -F'|' '{printf "[%-5s] %-22s %-28s (row %d) %s\n", $1, $2, $3, $4, $5}'

  local nerr; nerr=$(grep -c '^ERROR|' "$rows" 2>/dev/null || echo 0)
  echo ""; echo "Scanned $nf features: ..."
  rm -f "$rows"
  [[ $nerr -gt 0 ]] && exit 1
  exit 0
}
```

- [ ] **Step 9: Write cmd_snapshot, cmd_rename, cmd_explain, cmd_columns**

These are thin: snapshot = `cp`, rename = `read.awk` + inline awk rename + `write.awk`,
explain = shell heredoc, columns = shell echo.

- [ ] **Step 10: Test the full bash wrapper**

```bash
bash test_vplan.sh
# Expected: all tests pass
```

- [ ] **Step 11: Commit**

```bash
git add vplan.sh
git commit -m "refactor: thin bash wrapper — all logic in awk engines"
```

---

### Task 7: Rewrite vplan.sh — thin tcsh wrapper

**Files:**
- Modify: `vplan.sh` (full rewrite, ~180 lines)

**Interfaces:** Identical to bash wrapper — same arguments, same awk engines, same output.

- [ ] **Step 1: Write the tcsh wrapper with same skeleton**

```tcsh
#!/bin/tcsh -f
# vplan.sh — thin tcsh wrapper, delegates to awk engines

set VP_DIR = "$0:h"
if ("$VP_DIR" == "$0") set VP_DIR = "."

# Note: no US variable needed — awk engines hardcode US
set COLS_READ = "Feature_ID|Req_Location|Spec_Hash|Feature|Sub_Feature|Description|Verification_Goal|Pass_Fail|Test_Type|Method|Level|Priority|Coverage_Method|Link_to_Coverage|Missing_Coverage|FV_Type|TB_Component"
set COLS_WRITE = "Feature_ID,Req_Location,Spec_Hash,Feature,Sub_Feature,Description,Verification_Goal,Pass_Fail,Test_Type,Method,Level,Priority,Coverage_Method,Link_to_Coverage,Missing_Coverage,FV_Type,TB_Component"
set FID_RE = '^[A-Z0-9]+(\.[A-Z0-9_]+){1,3}$'
set COV_RE = '^\w+\.\w+_cg\.\w+$'

# ... dispatch and commands follow same delegation pattern as bash
```

Keep it minimal — no aliases, no `\_` tricks, no inline awk with `!` characters.

- [ ] **Step 2: Write cmd_init, cmd_add (tcsh syntax)**

```tcsh
cmd_init:
  set _csv = ""; set _force = 0
  while ($#argv > 0)
    if ("$argv[1]" == "--force") then; set _force = 1
    else if ("$argv[1]" =~ "--*") then; echo "ERROR: unknown flag: $argv[1]" >&2; exit 2
    else; set _csv = "$argv[1]"
    endif; shift
  end
  if ("$_csv" == "") then; echo "ERROR: usage: init <csv> [--force]" >&2; exit 2; endif
  if (-f "$_csv" && $_force == 0) then; echo "ERROR: $_csv already exists" >&2; exit 2; endif
  set _t = `mktemp /tmp/vplan_init_XXXXXX.csv`
  awk -v cols="$COLS_WRITE" -f "$VP_DIR/vplan_write.awk" /dev/null > "$_t"
  mv "$_t" "$_csv"
  exit 0
```

- [ ] **Step 3: Write cmd_query (tcsh, delegates to vplan_query.awk)**

```tcsh
cmd_query:
  set _csv = ""; set _rtl = 0; set _miss = ""; set _prio = ""
  set _qid = ""; set _cnt = 0; set _json = 0; set _flds = ""
  set _grp = ""; set _diff = ""; set _since = ""
  while ($#argv > 0)
    if ("$argv[1]" == "--rtl-only") then; set _rtl = 1
    else if ("$argv[1]" =~ "--missing=*") then; set _miss = `echo "$argv[1]" | sed 's/^--missing=//'`
    else if ("$argv[1]" =~ "--priority=*") then; set _prio = `echo "$argv[1]" | sed 's/^--priority=//'`
    else if ("$argv[1]" =~ "--id=*") then; set _qid = `echo "$argv[1]" | sed 's/^--id=//'`
    else if ("$argv[1]" == "--count") then; set _cnt = 1
    else if ("$argv[1]" == "--json") then; set _json = 1
    else if ("$argv[1]" =~ "--fields=*") then; set _flds = `echo "$argv[1]" | sed 's/^--fields=//'`
    else if ("$argv[1]" =~ "--group-by=*") then; set _grp = `echo "$argv[1]" | sed 's/^--group-by=//'`
    else if ("$argv[1]" =~ "--diff=*") then; set _diff = `echo "$argv[1]" | sed 's/^--diff=//'`
    else if ("$argv[1]" =~ "--since=*") then; set _since = `echo "$argv[1]" | sed 's/^--since=//'`
    else if ("$argv[1]" =~ "--*") then; echo "ERROR: unknown flag: $argv[1]" >&2; exit 2
    else; set _csv = "$argv[1]"
    endif; shift
  end
  if ("$_csv" == "") then; echo "ERROR: usage: query <csv> [filters...]" >&2; exit 2; endif

  if ("$_since" != "") then
    set _snf = "$_csv:h/.vplan-snapshots/${_since}.csv"
    if (! -f "$_snf") then; echo "ERROR: no snapshot tagged '${_since}'" >&2; exit 2; endif
    set _diff = "$_snf"
  endif

  if ("$_flds" == "") set _flds = "Feature_ID,Req_Location,Method,Level,Priority,Description"

  set _rows = `mktemp /tmp/vplan_qr_XXXXXX`
  awk -v cols="$COLS_READ" -f "$VP_DIR/vplan_read.awk" "$_csv" > "$_rows"

  set _awkmode = "filter"
  if ($_cnt == 1) set _awkmode = "count"
  if ($_json == 1) set _awkmode = "json"
  if ("$_grp" != "") set _awkmode = "group"
  if ("$_diff" != "") set _awkmode = "diff"

  awk -v mode="$_awkmode" \
      -v fields="$_flds" \
      -v group_col="$_grp" \
      -v filter_rtlonly="$_rtl" \
      -v filter_priority="$_prio" \
      -v filter_id="$_qid" \
      -v filter_missing="$_miss" \
      -v diff_file="$_diff" \
      -f "$VP_DIR/vplan_query.awk" "$_rows"

  rm -f "$_rows"
  exit 0
```

- [ ] **Step 4: Test against same test suite**

```bash
bash test_vplan.sh --shell=tcsh
# Expected: all tests pass (identical to bash results)
```

- [ ] **Step 5: Commit**

```bash
git add vplan.sh
git commit -m "refactor: thin tcsh wrapper — all logic in awk engines"
```

---

### Task 8: Delete deprecated files, update test suite

**Files:**
- Delete: `vplan_schema.sh`, `vplan_table.sh`, `vplan_lint.sh`, `vplan_setfield.awk`
- Modify: `test_vplan.sh` (add `--shell=tcsh` mode)

- [ ] **Step 1: Delete deprecated files**

```bash
rm vplan_schema.sh vplan_table.sh vplan_lint.sh vplan_setfield.awk
```

- [ ] **Step 2: Update test_vplan.sh to support both shells**

Add at top of test_vplan.sh:
```bash
SHELL_MODE="${1:-bash}"  # --shell=tcsh for tcsh mode
if [[ "$SHELL_MODE" == "--shell=tcsh" ]]; then
  VP="tcsh -f $VP_DIR/vplan.sh"
else
  VP="bash $VP_DIR/vplan.sh"
fi
```

Replace all `bash $VP_DIR/vplan.sh` calls with `$VP`.

- [ ] **Step 3: Run tests against both shells**

```bash
bash test_vplan.sh             # bash wrapper
bash test_vplan.sh --shell=tcsh  # tcsh wrapper
# Expected: identical results
```

- [ ] **Step 4: Commit**

```bash
git rm vplan_schema.sh vplan_table.sh vplan_lint.sh vplan_setfield.awk
git add test_vplan.sh
git commit -m "chore: delete deprecated files, add dual-shell test support"
```

---
