#!/usr/bin/env bash
# test_schema.sh — asserts that every consumer of the column schema agrees with
# vplan_schema.tsv.
#
# Why this file exists: the column list used to be written out three times
# (COLS_READ, COLS_WRITE, cmd_columns), the enum values twice (cmd_columns and
# vplan_enum_check.awk), and the stage ownership a fourth time inside
# cmd_stagecolumns' if-blocks. None of those copies knew about the others.
#
# That is not a hypothetical risk. `columns` derived its flag names mechanically
# (Description -> --description) while add-feature parsed hand-written
# abbreviations (--desc). The two had no common source, so the advertised flag
# and the accepted flag drifted apart and stayed apart.
#
# Mutation-checked: every assertion below was verified to fail when the thing it
# guards is changed. A consistency test that cannot go red is decoration.

set -uo pipefail
VT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCHEMA="$VT_DIR/vplan_schema.tsv"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0; FAILED=()

_ok()  { PASS=$((PASS+1)); }
_bad() { FAIL=$((FAIL+1)); FAILED+=("$1"); echo "  FAIL: $1"; }

# Schema accessors. Comment and blank lines are dropped once, here.
sch()      { grep -v '^#' "$SCHEMA" | grep -v '^[[:space:]]*$'; }
sch_col()  { sch | cut -f1; }
sch_flag() { sch | cut -f2; }

t_schema_is_well_formed() {
  local n_rows n_bad
  n_rows=$(sch | wc -l)
  if [[ "$n_rows" -ge 20 ]]; then _ok
  else _bad "schema has $n_rows rows, expected >= 20"; return; fi
  # Every row must carry exactly 6 tab-separated fields. A row silently short by
  # one shifts every later field, which would make the enum checks compare the
  # wrong strings while still looking populated.
  n_bad=$(sch | awk -F'\t' 'NF != 6' | wc -l)
  if [[ "$n_bad" -eq 0 ]]; then _ok
  else _bad "$n_bad schema rows do not have exactly 6 fields"; fi
  # No duplicate column names, and no flag claimed by two columns.
  if [[ "$(sch_col | sort -u | wc -l)" -eq "$n_rows" ]]; then _ok
  else _bad "schema has duplicate column names"; fi
  local allflags
  allflags=$(sch | awk -F'\t' '{print $2; if ($3 != "-") { gsub(",", "\n", $3); print $3 }}')
  if [[ "$(echo "$allflags" | sort -u | wc -l)" -eq "$(echo "$allflags" | wc -l)" ]]; then _ok
  else _bad "schema has a flag claimed by two columns"; fi
}

t_schema_pins_the_facts_it_declares() {
  # Every other assertion in this file compares the schema against code that now
  # derives FROM the schema. That makes them blind in one direction: edit the
  # schema and both sides move together, silently. Mutation-testing showed
  # exactly that — changing Priority's enum or Cov's stage left all 18
  # assertions green.
  #
  # So these expectations are hardcoded on purpose. They are the outside anchor.
  # Changing the schema SHOULD fail here; that failure is the prompt to confirm
  # the change was intended, not a bug in this test.
  local got
  got=$(sch | wc -l)
  if [[ "$got" -eq 20 ]]; then _ok; else _bad "schema declares $got columns, expected 20"; fi

  got=$(sch | awk -F'\t' '$5 != "-"' | wc -l)
  if [[ "$got" -eq 7 ]]; then _ok; else _bad "schema declares $got enum columns, expected 7"; fi

  # Stage ownership: 8 / 6 / 3 / 3 across stages 1-4.
  got=$(sch | awk -F'\t' '$4 != "-" {print $4}' | sort | uniq -c | awk '{print $2":"$1}' | paste -sd,)
  if [[ "$got" == "1:8,2:6,3:3,4:3" ]]; then _ok
  else _bad "stage ownership is '$got', expected '1:8,2:6,3:3,4:3'"; fi

  # The four abbreviations add-feature has always taken. Dropping one is a
  # breaking change to every caller that still spells it the old way.
  local a
  for a in --id --req-loc --desc --goal; do
    if [[ -n "$(sch | awk -F'\t' -v f="$a" '$3 != "-" { n=split($3,x,","); for(i=1;i<=n;i++) if (x[i]==f) print $1 }')" ]]; then _ok
    else _bad "schema no longer declares the historical alias $a"; fi
  done

  # Case sensitivity is the distinction most easily lost, and the least visible
  # when it is: the tool keeps accepting values, just more or fewer of them.
  got=$(sch | awk -F'\t' '$5 == "ci" {print $1}' | sort | paste -sd,)
  if [[ "$got" == "FV_Type,Level,Method,Priority" ]]; then _ok
  else _bad "case-insensitive columns are '$got', expected 'FV_Type,Level,Method,Priority'"; fi

  # Method and Priority get their values pinned in full, the rest only counted.
  # vplan_lint.awk branches on these two by literal (`mtd == "formal"`,
  # `Priority=basic`), so renaming a value there does not break the schema — it
  # makes the rules that test for the old spelling quietly stop firing.
  got=$(sch | awk -F'\t' '$1 == "Method" {print $6}')
  if [[ "$got" == "sim|formal|static|emulation|env" ]]; then _ok
  else _bad "Method values are '$got'; vplan_lint.awk branches on the old spellings"; fi
  got=$(sch | awk -F'\t' '$1 == "Priority" {print $6}')
  if [[ "$got" == "basic|interactive|secondary" ]]; then _ok
  else _bad "Priority values are '$got'; vplan_lint.awk branches on the old spellings"; fi
}

t_init_header_matches_schema() {
  local csv="$WORK/h.csv" want got
  bash "$VT_DIR/vplan.sh" init "$csv" >/dev/null 2>&1
  want=$(sch_col | paste -sd,)
  got=$(head -1 "$csv")
  if [[ "$want" == "$got" ]]; then _ok
  else _bad "init header != schema column order"; fi
}

t_columns_command_matches_schema() {
  local out want got
  out=$(bash "$VT_DIR/vplan.sh" columns 2>&1)
  # Column names, in order.
  # Row filter is "field 2 is a flag", not "field 1 is capitalised": the trailing
  # `Feature_ID format: ...` / `Link_to_Coverage: ...` lines also start with a
  # capital and would otherwise be counted as columns.
  want=$(sch_col | paste -sd,)
  got=$(awk 'NR>1 && $2 ~ /^--/ {print $1}' <<<"$out" | paste -sd,)
  if [[ "$want" == "$got" ]]; then _ok
  else _bad "columns lists a different column set/order than the schema"; fi
  # Canonical flags.
  want=$(sch_flag | paste -sd,)
  got=$(awk 'NR>1 && $2 ~ /^--/ {print $2}' <<<"$out" | paste -sd,)
  if [[ "$want" == "$got" ]]; then _ok
  else _bad "columns advertises flags the schema does not declare"; fi
}

t_columns_command_shows_schema_legal_values() {
  # The legal-value strings shown by `columns` must come from the schema, not
  # from a second hand-maintained case statement.
  # Match on containment rather than by slicing fixed columns out of the row:
  # the table gained `aliases` and `stage` columns, and a positional extraction
  # would have to be re-tuned every time the layout shifts — failing for a
  # formatting reason and reading like a schema disagreement.
  local out col vals line miss=0
  out=$(bash "$VT_DIR/vplan.sh" columns 2>&1)
  while IFS=$'\t' read -r col _ _ _ _ vals; do
    [[ "$vals" == "*" ]] && continue
    line=$(grep -m1 "^$col " <<<"$out")
    if [[ "$line" != *"${vals//|/ | }"* ]]; then
      miss=$((miss+1))
      [[ "$miss" -le 2 ]] && echo "    $col: columns row does not carry '${vals//|/ | }'"
    fi
  done < <(sch)
  if [[ "$miss" -eq 0 ]]; then _ok
  else _bad "$miss columns show legal values that disagree with the schema"; fi
}

t_enum_check_enforces_schema_values() {
  # Ask the tool, do not re-read the awk table: what matters is what set-field
  # actually accepts and rejects, not what some file appears to declare.
  local csv="$WORK/e.csv" col vals cse v bad_accept=0 bad_reject=0
  bash "$VT_DIR/vplan.sh" init "$csv" >/dev/null 2>&1
  bash "$VT_DIR/vplan.sh" add-feature "$csv" --id=EN.UM.CHK --feature=f --sub-feature=s >/dev/null 2>&1
  while IFS=$'\t' read -r col flag _ _ cse vals; do
    [[ "$cse" == "-" ]] && continue
    # Every declared value must be accepted.
    while IFS= read -r v; do
      bash "$VT_DIR/vplan.sh" set-field "$csv" --id=EN.UM.CHK "$flag=$v" >/dev/null 2>&1 \
        || { bad_reject=$((bad_reject+1)); echo "    $col rejects declared value '$v'"; }
    done < <(tr '|' '\n' <<<"$vals")
    # And a value that is not declared must be refused.
    bash "$VT_DIR/vplan.sh" set-field "$csv" --id=EN.UM.CHK "$flag=zzz_not_a_value" >/dev/null 2>&1 \
      && { bad_accept=$((bad_accept+1)); echo "    $col accepts undeclared value"; }
  done < <(sch)
  if [[ "$bad_reject" -eq 0 ]]; then _ok
  else _bad "$bad_reject schema-declared enum values are rejected by set-field"; fi
  if [[ "$bad_accept" -eq 0 ]]; then _ok
  else _bad "$bad_accept enum columns accept values the schema does not declare"; fi
}

t_enum_case_sensitivity_matches_schema() {
  # ci columns must accept odd casing; cs columns must refuse it. This is the
  # distinction most likely to be lost when two enum tables become one.
  local csv="$WORK/c.csv" col flag cse vals first up wrong=0
  bash "$VT_DIR/vplan.sh" init "$csv" >/dev/null 2>&1
  bash "$VT_DIR/vplan.sh" add-feature "$csv" --id=CA.SE.CHK --feature=f --sub-feature=s >/dev/null 2>&1
  while IFS=$'\t' read -r col flag _ _ cse vals; do
    [[ "$cse" == "-" ]] && continue
    first=$(cut -d'|' -f1 <<<"$vals")
    up=$(tr '[:lower:]' '[:upper:]' <<<"$first")
    [[ "$up" == "$first" ]] && continue          # nothing to flip
    if bash "$VT_DIR/vplan.sh" set-field "$csv" --id=CA.SE.CHK "$flag=$up" >/dev/null 2>&1; then
      [[ "$cse" == "cs" ]] && { wrong=$((wrong+1)); echo "    $col is cs but accepted '$up'"; }
    else
      [[ "$cse" == "ci" ]] && { wrong=$((wrong+1)); echo "    $col is ci but rejected '$up'"; }
    fi
  done < <(sch)
  if [[ "$wrong" -eq 0 ]]; then _ok
  else _bad "$wrong columns disagree with their declared case sensitivity"; fi
}

t_stage_columns_matches_schema() {
  local csv="$WORK/s.csv" s want got
  bash "$VT_DIR/vplan.sh" init "$csv" >/dev/null 2>&1
  for s in 1 2 3 4; do
    want=$(sch | awk -F'\t' -v s="$s" '$4 == s {print $1}' | sort | paste -sd,)
    got=$(bash "$VT_DIR/vplan.sh" stage-columns "$csv" --stage="$s" 2>&1 \
          | awk '$1 == "'"$s"'" {print $2}' | sort | paste -sd,)
    if [[ -n "$want" && "$want" == "$got" ]]; then _ok
    else _bad "stage $s owns '$got' but the schema says '$want'"; fi
  done
}

t_every_schema_flag_is_accepted_by_both_writers() {
  # The drift this whole file exists to prevent: `columns` advertising a flag
  # that add-feature answers with "unknown flag". Aliases count — they are the
  # historical spellings and must keep working.
  local csv="$WORK/f.csv" col flag aliases f bad_add=0 bad_set=0
  bash "$VT_DIR/vplan.sh" init "$csv" >/dev/null 2>&1
  while IFS=$'\t' read -r col flag aliases _ _ _; do
    local list="$flag"
    [[ "$aliases" != "-" ]] && list="$flag,$aliases"
    while IFS= read -r f; do
      # Capture, then match. Piping into `grep -q` looks equivalent but is not:
      # under `set -o pipefail` the pipeline inherits vplan.sh's exit 2 even when
      # grep matches, so the `&&` branch never runs and the check reports clean
      # for the one reason proving it detected nothing.
      local o
      o=$(bash "$VT_DIR/vplan.sh" add-feature "$csv" --id=FL.AG.CHK "$f=x" 2>&1)
      [[ "$o" == *"unknown flag"* ]] && { bad_add=$((bad_add+1)); echo "    add-feature rejects $f ($col)"; }
      o=$(bash "$VT_DIR/vplan.sh" set-field "$csv" --id=FL.AG.CHK "$f=x" 2>&1)
      [[ "$o" == *"unknown flag"* ]] && { bad_set=$((bad_set+1)); echo "    set-field rejects $f ($col)"; }
    done < <(tr ',' '\n' <<<"$list")
  done < <(sch)
  if [[ "$bad_add" -eq 0 ]]; then _ok
  else _bad "$bad_add schema flags are rejected by add-feature"; fi
  if [[ "$bad_set" -eq 0 ]]; then _ok
  else _bad "$bad_set schema flags are rejected by set-field"; fi
}

t_column_schema_doc_agrees_with_the_schema() {
  # reference/column-schema.md is what a dispatched subagent reads instead of the
  # tool source, so a stale row there is worse than a stale comment. It had drifted
  # twice: the title said 17 columns above a 20-row table, and Coverage_Method was
  # filed under stage 3 while stage-columns — and therefore the gate — counted it
  # under stage 2.
  local doc="$VT_DIR/reference/column-schema.md" want got
  if [[ -f "$doc" ]]; then _ok; else _bad "reference/column-schema.md is missing"; return; fi

  # Table rows look like: | `Column` | `--flag` | alias | stage | values |
  want=$(sch_col | sort | paste -sd,)
  got=$(grep -oE '^\| `[A-Z][A-Za-z_]*` \|' "$doc" | tr -d '|` ' | sort | paste -sd,)
  if [[ "$want" == "$got" ]]; then _ok
  else _bad "column-schema.md documents a different column set than the schema"; fi

  # Stage column is field 5 of the markdown row (leading empty field before the
  # first pipe), and must match the schema's stage for that column.
  local col st bad=0
  while IFS= read -r line; do
    col=$(awk -F'|' '{gsub(/[` ]/,"",$2); print $2}' <<<"$line")
    st=$(awk -F'|' '{gsub(/ /,"",$5); print $5}' <<<"$line")
    [[ -z "$col" ]] && continue
    want=$(sch | awk -F'\t' -v c="$col" '$1 == c {print $4}')
    [[ -n "$want" && "$st" != "$want" ]] && {
      bad=$((bad+1)); echo "    $col: doc says stage $st, schema says stage $want"; }
  done < <(grep -E '^\| `[A-Z][A-Za-z_]*` \|' "$doc")
  if [[ "$bad" -eq 0 ]]; then _ok
  else _bad "$bad columns have a stage in the doc that the gate does not agree with"; fi

  # The count in the title.
  want=$(sch | wc -l)
  got=$(grep -m1 -oE '^# Column Schema — [0-9]+' "$doc" | grep -oE '[0-9]+$')
  if [[ "$want" == "$got" ]]; then _ok
  else _bad "column-schema.md title says $got columns, schema has $want"; fi
}

t_explain_covers_exactly_the_rules_lint_emits() {
  # cmd_explain is a second, hand-written copy of the rule catalogue. It happens
  # to be in sync today; nothing enforced that, so nothing would have caught it
  # falling out of sync.
  local e l
  e=$(bash "$VT_DIR/vplan.sh" explain 2>&1 | grep -oE '^[a-z][a-z0-9-]+ +\[' | tr -d ' [' | sort -u)
  l=$(grep -oE 'issue\("(ERROR|WARN|INFO)", *"[a-z0-9-]+"' "$VT_DIR/vplan_lint.awk" \
      | grep -oE '"[a-z0-9-]+"$' | tr -d '"' | sort -u)
  if [[ -n "$e" && "$e" == "$l" ]]; then _ok
  else
    _bad "explain and vplan_lint.awk disagree on the rule catalogue"
    comm -3 <(echo "$e") <(echo "$l") | head -6 | sed 's/^/    /'
  fi
}

for t in $(declare -F | awk '{print $3}' | grep '^t_'); do
  echo "[TEST] ${t#t_}"
  "$t"
done

echo ""
echo "----------------------------------------"
if [[ "$FAIL" -eq 0 ]]; then
  echo "PASS: $PASS assertions, 0 failures"
else
  echo "FAIL: $FAIL of $((PASS+FAIL)) assertions"
  for n in "${FAILED[@]}"; do echo "  - $n"; done
  exit 1
fi
