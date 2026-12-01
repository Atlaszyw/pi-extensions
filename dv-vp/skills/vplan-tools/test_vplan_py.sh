#!/usr/bin/env bash
# test_vplan_py.sh — end-to-end tests for the SQLite-backed vplan CLI.
#
# Everything here drives the CLI through python3 "$VP_DIR/vplan.py". The
# 2026-07-22 awk-centric refactor taught us to test the interface callers use.
# Internals get refactored, and a suite bound to them dies silently.
#
# 2026-07-28: rewritten for the qsv-backed vplan.sh (bash). Removed the
# sh-vs-csh wrapper parity tests — there is only one wrapper now.
#
# 2026-08-01: adapted to the persistent SQLite store — every plan is a
# .db, qsv assertions read through `query --fields`, CSV-era structural
# checks moved to import-csv rejection.

set -o pipefail

VP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

_pass=0 _fail=0 _failed=""

_tname() { echo "[TEST] $1"; }
_pass_msg() { echo "  PASS: $1"; ((_pass++)) || true; }
_fail_msg() { echo "  FAIL: $1  (expected: $2, got: $3)"; ((_fail++)) || true; _failed="$_failed\n  $1"; }

_assert_eq() {
  local e="$1" a="$2" n="$3"
  # xargs normalises whitespace — wc -l and qsv emit leading spaces.
  a="$(echo -n "$a" | xargs)"
  e="$(echo -n "$e" | xargs)"
  [[ "$a" == "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "'$e'" "'$a'"
}
_assert_ne() { local e="$1" a="$2" n="$3"; [[ "$a" != "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "not '$e'" "'$a'"; }
_assert_contains() { local h="$1" s="$2" n="$3"; [[ "$h" == *"$s"* ]] && _pass_msg "$n" || _fail_msg "$n" "contains '$s'" "not found"; }
_assert_not_contains() { local h="$1" s="$2" n="$3"; [[ "$h" != *"$s"* ]] && _pass_msg "$n" || _fail_msg "$n" "not contain '$s'" "found it"; }

_assert_exit() { local ee="$1" n="$2"; shift 2; "$@" &>/dev/null; local a=$?
  [[ $a -eq $ee ]] && _pass_msg "$n" || _fail_msg "$n" "exit $ee" "exit $a"; }

_newdb() { local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; python3 "$VP_DIR/vplan.py" init "$d/vplan.db" >/dev/null; echo "$d/vplan.db"; }

_summary() {
  echo ""
  echo "========================================"
  echo "Tests: $((_pass + _fail)) total, $_pass pass, $_fail fail"
  [[ $_fail -gt 0 ]] && echo -e "Failed:$_failed"
  [[ $_fail -gt 0 ]] && exit 1 || exit 0
}

# ── Validation-on-write ──

test_feature_id_validation() {
  _tname "feature_id_validation"
  local csv; csv="$(_newdb)"
  _assert_exit 0 "ARB.REQ.GRANT.01 accepted" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=ARB.REQ.GRANT.01
  _assert_exit 0 "two-segment MOD.A accepted" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A
  _assert_exit 2 "bad.id rejected (lowercase)" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=bad.id
  _assert_exit 2 "empty id rejected" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=
  _assert_exit 2 "an ID with no separator is rejected" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MODXA01
  _assert_exit 2 "an ID separated by letters is rejected" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MODxAx01
  _assert_exit 2 "an ID separated by spaces is rejected" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id="MOD A 01"
}

test_no_awk_warnings_on_write() {
  _tname "no_awk_warnings_on_write"
  local csv; csv="$(_newdb)"
  local out
  out="$(python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=OK.A.01 2>&1)"
  _assert_not_contains "$out" "warning" "add-feature emits no awk warning"
  out="$(python3 "$VP_DIR/vplan.py" set-field "$csv" --id=OK.A.01 --method=sim 2>&1)"
  _assert_not_contains "$out" "warning" "set-field emits no awk warning"
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)"
  _assert_not_contains "$out" "warning" "validate emits no awk warning"
}

test_coverage_link_format() {
  _tname "coverage_link_format"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --link-to-coverage=pkgXarb_cgYcp_grant >/dev/null 2>&1
  local out; out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)"
  _assert_contains "$out" "bad-coverage-name" "a link with no dot separators is reported"
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --link-to-coverage=pkg.arb_cg.cp_grant >/dev/null 2>&1
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)"
  _assert_not_contains "$out" "bad-coverage-name" "a well-formed link passes"
}

test_enum_case_insensitive() {
  _tname "enum_case_insensitive"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  _assert_exit 0 "Method sim accepted (lowercase)" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim
  _assert_exit 0 "Method FORMAL accepted (uppercase)" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=FORMAL
  _assert_exit 2 "Method quantum rejected" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=quantum
}

test_enum_case_sensitive() {
  _tname "enum_case_sensitive"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  _assert_exit 0 "Coverage_Method 'Functional Coverage' accepted" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --coverage-method="Functional Coverage"
  _assert_exit 2 "Coverage_Method 'functional coverage' rejected (case-sensitive)" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --coverage-method="functional coverage"
}

test_enum_empty_and_free_text() {
  _tname "enum_empty_and_free_text"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  _assert_exit 0 "empty Method accepted" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=
  _assert_exit 0 "free-text Description accepted" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --description="anything goes here"
}

# ── init / add ──

test_init_header_matches_columns() {
  # The .db has no header — the schema is fixed by the table. The header now
  # lives on the derived CSV, so the assertion reads it after an export-csv.
  _tname "init_header_matches_columns"
  local csv; csv="$(_newdb)"
  local expected
  expected="$(python3 "$VP_DIR/vplan.py" columns | awk 'NR==1{next} /^[[:space:]]*$/{exit} {print $1}' | paste -sd,)"
  _assert_ne "" "$expected" "columns lists at least one column"
  python3 "$VP_DIR/vplan.py" export-csv "$csv" --out="${csv%.db}.csv" >/dev/null
  _assert_eq "$expected" "$(head -1 "${csv%.db}.csv")" "the exported CSV header equals the columns schema"
}

test_init_refuses_overwrite() {
  _tname "init_refuses_overwrite"
  local csv; csv="$(_newdb)"
  _assert_exit 2 "init on an existing file is refused" \
    python3 "$VP_DIR/vplan.py" init "$csv"
  _assert_exit 0 "init --force overwrites" \
    python3 "$VP_DIR/vplan.py" init "$csv" --force
}

test_add_feature_valid() {
  _tname "add_feature_valid"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 >/dev/null
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$csv" --count)" "add-feature produces 1 row"
}

test_add_feature_duplicate_refused() {
  _tname "add_feature_duplicate_refused"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 >/dev/null
  _assert_exit 2 "a duplicate Feature_ID is refused on write" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$csv" --count)" "the refused row was not written"
}

test_add_feature_rtl_only() {
  _tname "add_feature_rtl_only"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 --rtl-only >/dev/null
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv")" "[RTL-only]" "RTL-only sets Req_Location"
}

test_add_feature_mutually_exclusive() {
  _tname "add_feature_mutually_exclusive"
  local csv; csv="$(_newdb)"
  _assert_exit 2 "--rtl-only with --req-loc is refused" \
    python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 --rtl-only --req-loc=SPEC
}

# ── set-field ──

test_set_field_single() {
  _tname "set_field_single"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.REQ.GRANT.01 --method=sim >/dev/null
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv")" "sim" "set-field single column"
}

test_set_field_multi() {
  _tname "set_field_multi"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.REQ.GRANT.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.REQ.GRANT.01 --method=sim --level=unit --priority=basic >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv")"
  _assert_contains "$out" "sim" "set-field multi: method"
  _assert_contains "$out" "unit" "set-field multi: level"
  _assert_contains "$out" "basic" "set-field multi: priority"
}

test_set_field_unknown_id() {
  _tname "set_field_unknown_id"
  local csv; csv="$(_newdb)"
  _assert_exit 2 "set-field on an unknown ID is refused" \
    python3 "$VP_DIR/vplan.py" set-field "$csv" --id=NO.SUCH.ID --method=sim
}

# ── rename-id ──

test_rename_prefix() {
  _tname "rename_prefix"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=PRE.A.X.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=PRE.A.Y.02 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=OTH.B.Z.01 >/dev/null
  python3 "$VP_DIR/vplan.py" rename-id "$csv" --prefix=PRE --to=NEW >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv")"
  _assert_contains "$out" "NEW.A.X.01" "rename-prefix: row renamed"
  _assert_contains "$out" "NEW.A.Y.02" "rename-prefix: second row renamed"
  _assert_contains "$out" "OTH.B.Z.01" "rename-prefix: other row unchanged"
  _assert_not_contains "$out" "PRE.A" "rename-prefix: old prefix gone"
}

test_rename_collision_refused() {
  _tname "rename_collision_refused"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.X.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.X.02 >/dev/null
  _assert_exit 2 "renaming onto an existing ID is refused" \
    python3 "$VP_DIR/vplan.py" rename-id "$csv" --id=MOD.X.01 --to=MOD.X.02
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv")" "MOD.X.01" "the refused rename left the table alone"
}

test_rename_swap_is_not_a_collision() {
  _tname "rename_swap_is_not_a_collision"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=AAA.X.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=AAA.Y.02 >/dev/null
  _assert_exit 0 "renaming an entire prefix is not a self-collision" \
    python3 "$VP_DIR/vplan.py" rename-id "$csv" --prefix=AAA --to=BBB
}

test_rename_prefix_swap() {
  # Renaming prefix AAA to BBB must fail when BBB is an existing, active prefix
  # on rows not being renamed away.
  _tname "rename_prefix_swap"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=AAA.X.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=BBB.X.01 >/dev/null
  _assert_exit 2 "renaming AAA->BBB with BBB already in use is refused" \
    python3 "$VP_DIR/vplan.py" rename-id "$csv" --prefix=AAA --to=BBB
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv")" "AAA.X.01" "the refused rename left the AAA row alone"
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv")" "BBB.X.01" "the existing BBB row is untouched"
}

test_rename_unknown_id() {
  _tname "rename_unknown_id"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.X.01 >/dev/null
  _assert_exit 2 "rename of an unknown ID is refused" \
    python3 "$VP_DIR/vplan.py" rename-id "$csv" --id=NO.SUCH.ID --to=MOD.Y.01
}

# ── query ──

test_query_rtl_only() {
  _tname "query_rtl_only"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 --rtl-only >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 --req-loc=SPEC >/dev/null
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$csv" --rtl-only --count)" "rtl-only filter count"
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --rtl-only)"
  _assert_contains "$out" "MOD.A.01" "rtl-only includes RTL-only row"
  _assert_not_contains "$out" "MOD.A.02" "rtl-only excludes non-RTL row"
}

test_query_priority() {
  _tname "query_priority"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --priority=basic >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --priority=secondary >/dev/null
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$csv" --priority=basic --count)" "priority=basic filter count"
  _assert_contains "$(python3 "$VP_DIR/vplan.py" query "$csv" --priority=basic)" "MOD.A.01" "priority=basic includes correct row"
}

test_query_count() {
  _tname "query_count"
  local csv; csv="$(_newdb)"
  local i
  for i in 01 02 03; do python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.$i >/dev/null; done
  _assert_eq "3" "$(python3 "$VP_DIR/vplan.py" query "$csv" --count)" "count returns 3"
}

test_query_json() {
  _tname "query_json"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --json)"
  _assert_contains "$out" "MOD.A.01" "json contains Feature_ID"
  if [[ "$out" == '['* ]] && [[ "$out" == *']' ]]; then
    _pass_msg "json is a bracketed list"
  else
    _fail_msg "json is a bracketed list" "JSON list" "$out"
  fi
}

test_query_group_by() {
  _tname "query_group_by"
  local csv; csv="$(_newdb)"
  local i
  for i in 01 02 03; do python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.$i >/dev/null; done
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --method=sim >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.03 --method=formal >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --group-by=Method)"
  _assert_contains "$out" "TOTAL" "group-by shows TOTAL"
  _assert_eq "3" "$(echo "$out" | grep TOTAL | awk '{print $1}')" "group-by total is 3"
}

test_query_diff() {
  _tname "query_diff"
  local csv; csv="$(_newdb)"
  local old="${csv%/*}/old.db"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  cp "$csv" "$old"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.03 >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --diff="$old")"
  _assert_contains "$out" "MOD.A.03" "diff shows the added feature ID"
}

test_query_missing_coverage() {
  _tname "query_missing_coverage"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --coverage-method="Functional Coverage" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --coverage-method="Functional Coverage" --link-to-coverage=pkg.x_cg.y >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --missing=coverage)"
  _assert_contains "$out" "MOD.A.01" "--missing=coverage finds row with FC but no link"
  _assert_not_contains "$out" "MOD.A.02" "--missing=coverage excludes row with a link"
}

test_query_missing_tb() {
  _tname "query_missing_tb"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --level=unit --coverage-method="Functional Coverage" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --level=unit --coverage-method="Functional Coverage" --tb-component=some_agent >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --missing=tb)"
  _assert_contains "$out" "MOD.A.01" "--missing=tb finds row with unit+FC but no TB"
  _assert_not_contains "$out" "MOD.A.02" "--missing=tb excludes row with TB_Component"
}

test_query_missing_gen() {
  _tname "query_missing_gen"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --method=sim --level=unit --gen="Constrained random" >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --missing=gen)"
  _assert_contains "$out" "MOD.A.01" "--missing=gen finds row with sim but no Gen"
  _assert_not_contains "$out" "MOD.A.02" "--missing=gen excludes row with Gen filled"
}

test_query_missing_chk() {
  _tname "query_missing_chk"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --method=sim --level=unit --chk="Scoreboard compare" >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --missing=chk)"
  _assert_contains "$out" "MOD.A.01" "--missing=chk finds row with Method but no Chk"
  _assert_not_contains "$out" "MOD.A.02" "--missing=chk excludes row with Chk filled"
}

test_query_missing_cov() {
  _tname "query_missing_cov"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --coverage-method="Functional Coverage" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --coverage-method="Functional Coverage" --cov="cp_grant: bins" >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" query "$csv" --missing=cov)"
  _assert_contains "$out" "MOD.A.01" "--missing=cov finds row with FC but no Cov"
  _assert_not_contains "$out" "MOD.A.02" "--missing=cov excludes row with Cov filled"
}

# ── lint ──

test_defer_no_pointer() {
  _tname "defer_no_pointer"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=defer >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_eq "1" "$rc" "defer-no-pointer exits 1"
  _assert_contains "$out" "defer-no-pointer" "defer-no-pointer in output"
  _assert_contains "$out" "ERROR" "defer-no-pointer is an ERROR"
}

test_basic_deferred() {
  _tname "basic_deferred"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=defer --priority=basic >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_eq "1" "$rc" "basic-deferred exits 1"
  _assert_contains "$out" "basic-deferred" "basic-deferred in output"
}

test_priority_missing_is_warn() {
  _tname "priority_missing_is_warn"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_eq "0" "$rc" "priority-missing exits 0 (WARN only)"
  _assert_contains "$out" "priority-missing" "priority-missing WARN in output"
}

test_duplicate_id_lint_still_fires() {
  _tname "duplicate_id_lint_still_fires"
  local d; d="$(mktemp -d "$TMPROOT/duplint.XXXXXX")"
  local csv="$d/dup.csv" db="$d/vplan.db"
  local hdr; hdr="$(python3 "$VP_DIR/vplan.py" columns | awk 'NR==1{next} /^[[:space:]]*$/{exit} {print $1}' | paste -sd,)"
  local blanks; blanks="$(printf ',%.0s' $(seq 1 $(( $(tr -cd ',' <<<"$hdr" | wc -c) ))))"
  { echo "$hdr"; echo "MOD.A.01$blanks"; echo "MOD.A.01$blanks"; } > "$csv"
  python3 "$VP_DIR/vplan.py" import-csv "$csv" --output="$db" >/dev/null 2>&1
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$db" 2>&1)" || rc=$?
  _assert_eq "1" "$rc" "a duplicated ID still exits 1"
  _assert_contains "$out" "duplicate-feature-id" "duplicate-feature-id still fires"
}

test_check_without_cover() {
  _tname "check_without_cover"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --fv-type=Assertion >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "check-without-cover" "an unpaired assertion is reported"

  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --fv-type=Cover >/dev/null
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)"
  _assert_not_contains "$out" "check-without-cover" "a cover on the same base ID pairs it"
}

test_gen_missing_lint() {
  _tname "gen_missing_lint"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "gen-missing" "gen-missing fires when Gen is empty with sim+unit"
  _assert_eq "0" "$rc" "gen-missing is WARN only (exits 0)"
}

test_chk_missing_lint() {
  _tname "chk_missing_lint"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "chk-missing" "chk-missing fires when Chk is empty with sim+unit"
  _assert_eq "0" "$rc" "chk-missing is WARN only (exits 0)"
}

test_cov_missing_lint() {
  _tname "cov_missing_lint"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 \
    --coverage-method="Functional Coverage" --link-to-coverage="pkg.x_cg.y" >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "cov-missing" "cov-missing fires when Cov is empty with FC"
  _assert_eq "0" "$rc" "cov-missing is WARN only (exits 0)"
}

test_orphan_coverage_lint() {
  _tname "orphan_coverage_lint"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --link-to-coverage=pkg.x_cg.point >/dev/null
  local cgfile; cgfile="$(mktemp "$TMPROOT/cg.XXXXXX")"
  printf '%s\n' 'pkg.x_cg.point' 'pkg.y_cg.orphan' > "$cgfile"
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" --covergroups="$cgfile" 2>&1)" || rc=$?
  _assert_contains "$out" "orphan-coverage" "orphan-coverage fires for unreferenced covergroup"
  _assert_not_contains "$out" "dangling-coverage-link" "no dangling link when all links match covergroups"
  _assert_contains "$out" "orphan" "orphan description names the unreferenced object"
}

test_mixed_module_prefix() {
  _tname "mixed_module_prefix"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=ARB.X.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=DEC.Y.01 >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "mixed-module-prefix" "mixed-module-prefix fires with two MOD prefixes"
  _assert_eq "0" "$rc" "mixed-module-prefix is WARN only (exits 0)"
}

test_clean_table_exit0() {
  _tname "clean_table_exit0"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 \
    --method=sim --level=unit --priority=basic \
    --coverage-method=Testcase --test-type=Other --tb-component=some_agent >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$csv" 2>&1)" || rc=$?
  _assert_eq "0" "$rc" "clean table exits 0"
  _assert_contains "$out" "0 ERROR" "clean table has 0 ERROR"
}

test_header_typo_is_fatal() {
  _tname "header_typo_is_fatal"
  # The CSV-era version of this test asserted that a mistyped header exits 0
  # with "0 ERROR": the row below has Level=defer and Priority=basic, which is
  # both basic-deferred (ERROR) and defer-no-pointer (ERROR); spelling the
  # column `Levl` made every read of it return empty, so neither rule fired
  # and the gate went green on a plan with two errors in one row. The .db has
  # no header to mistype, so the bad-header semantics moved to import-csv,
  # which refuses a header that is not the schema.
  local d; d="$(mktemp -d "$TMPROOT/typo.XXXXXX")"
  local csv="$d/typo.csv" db="$d/vplan.db"
  local hdr; hdr="$(python3 "$VP_DIR/vplan.py" columns | awk 'NR==1{next} /^[[:space:]]*$/{exit} {print $1}' | paste -sd,)"
  local typo="${hdr/,Level,/,Levl,}"
  _assert_ne "$hdr" "$typo" "the typo fixture actually changed the header"
  { echo "$typo"; echo "MOD.A.01,,,,,,,,,sim,defer,basic,,,,,,,,"; } > "$csv"
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" import-csv "$csv" --output="$db" 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "a mistyped header is refused at import"
  _assert_contains "$out" "header does not match" "and names the problem"
}

# test_ragged_rows_are_fatal is gone with the CSV era: the .db table structure
# is fixed by the schema, and the CSV reader pads short rows with empties, so
# nothing can detect a short row at import. The bad-header semantics it used to
# assert survive on import-csv (see test_header_typo_is_fatal).

test_structural_checks_do_not_fire_on_a_good_table() {
  _tname "structural_checks_do_not_fire_on_a_good_table"
  local db; db="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$db" --id=MOD.A.01 --feature=f --sub-feature=s \
    --desc="a value, with a comma" >/dev/null
  local out rc=0
  out="$(python3 "$VP_DIR/vplan.py" validate "$db" 2>&1)" || rc=$?
  _assert_not_contains "$out" "external-write" "a vplan.py-only table passes the digest"
  _assert_contains "$out" "Scanned" "and the content rules still run"
}

# ── explain ──

test_explain_basic() {
  _tname "explain_basic"
  local out; out="$(python3 "$VP_DIR/vplan.py" explain missing-feature-id 2>&1)"
  _assert_contains "$out" "missing-feature-id" "explain names the category"
  _assert_contains "$out" "[ERROR]" "explain shows severity"
  _assert_contains "$out" "fires when" "explain describes the firing condition"
}

test_explain_all() {
  _tname "explain_all"
  local out; out="$(python3 "$VP_DIR/vplan.py" explain 2>&1)"
  _assert_contains "$out" "missing-feature-id" "explain (no args) lists known categories"
  _assert_contains "$out" "gen-missing" "explain (no args) includes gen-missing"
  _assert_contains "$out" "chk-missing" "explain (no args) includes chk-missing"
}

# ── snapshot ──

test_snapshot_save_list() {
  _tname "snapshot_save_list"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null

  local out; out="$(python3 "$VP_DIR/vplan.py" snapshot "$csv" --tag=baseline 2>&1)"
  _assert_contains "$out" "baseline" "snapshot save reports the tag name"
  _assert_contains "$out" "digest" "snapshot save emits a digest"

  out="$(python3 "$VP_DIR/vplan.py" snapshot "$csv" --list 2>&1)"
  _assert_contains "$out" "baseline" "snapshot --list shows the saved tag"
  _assert_contains "$out" "digest" "snapshot --list shows a digest"

  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.03 >/dev/null
  out="$(python3 "$VP_DIR/vplan.py" snapshot "$csv" --tag=stale 2>&1)"
  _assert_contains "$out" "stale" "snapshot save works a second time"
}

# ── stage-columns ──

test_stage_columns() {
  _tname "stage_columns"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 \
    --method=sim --level=unit --priority=basic \
    --feature="Grant_logic" --sub-feature="GRANT_ONEHOT - single bit grant" \
    --gen="Constrained random" --chk="Scoreboard compare" \
    --coverage-method="Functional Coverage" --tb-component=some_agent >/dev/null
  local out; out="$(python3 "$VP_DIR/vplan.py" stage-columns "$csv" 2>&1)"
  _assert_contains "$out" "Stage" "stage-columns shows header"
  _assert_contains "$out" "Feature_ID" "stage-columns includes Feature_ID"
  _assert_contains "$out" "Method" "stage-columns includes Method"
  _assert_contains "$out" "TB_Component" "stage-columns includes TB_Component"
}

# ── stats ──

test_stats_digest_stable() {
  _tname "stats_digest_stable"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=sim --level=unit --priority=basic >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.02 --method=formal --level=unit --priority=basic >/dev/null
  local d1 d2
  d1="$(python3 "$VP_DIR/vplan.py" stats "$csv" | grep -oE 'digest [a-f0-9]+' | head -1 | awk '{print $2}')"
  d2="$(python3 "$VP_DIR/vplan.py" stats "$csv" | grep -oE 'digest [a-f0-9]+' | head -1 | awk '{print $2}')"
  _assert_ne "" "$d1" "stats prints a digest"
  _assert_eq "$d1" "$d2" "stats digest is stable across runs"
}

test_stats_digest_tracks_content() {
  _tname "stats_digest_tracks_content"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  local before after
  before="$(python3 "$VP_DIR/vplan.py" stats "$csv" | grep -oE 'digest [a-f0-9]+' | head -1 | awk '{print $2}')"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 >/dev/null
  after="$(python3 "$VP_DIR/vplan.py" stats "$csv" | grep -oE 'digest [a-f0-9]+' | head -1 | awk '{print $2}')"
  _assert_ne "$before" "$after" "the digest changes when a row is added"
}

# ── merge ──
#
# merge had no coverage at all, which is how it came to deduplicate on a single
# free-text column while extracting-verification-features/SKILL.md:188 specified
# three ("Merge on Sub_Feature + Description + Verification_Goal"), and how the
# "keep first occurrence" in its own comment came to be false — qsv dedup sorts
# and keeps an unpredictable member of each group.
#
# Losing a row here is the worst failure mode the vPlan has: validate cannot see
# a feature that was never there, stats just shows a smaller number, and every
# gate stays green.

_mkmerge() {  # $1=dir; writes two worker files, echoes the dir
  local d="$1"
  python3 "$VP_DIR/vplan.py" init "$d/w1.db" >/dev/null
  python3 "$VP_DIR/vplan.py" init "$d/w2.db" >/dev/null
}

test_merge_keeps_rows_differing_beyond_sub_feature() {
  _tname "merge_keeps_rows_differing_beyond_sub_feature"
  local d; d="$(mktemp -d "$TMPROOT/mg.XXXXXX")"; _mkmerge "$d"
  # Same Sub_Feature phrase, different feature entirely. Two fan-out workers
  # describing "timeout handling" for read and for write is not a duplicate.
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.RD.TIMEOUT \
    --feature=Read  --sub-feature="timeout handling" --desc="read path timeout" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w2.db" --id=L2.WR.TIMEOUT \
    --feature=Write --sub-feature="timeout handling" --desc="write path timeout" >/dev/null
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" >/dev/null 2>&1
  local n ids
  n="$(python3 "$VP_DIR/vplan.py" query "$d/m.db" --count)"
  ids="$(python3 "$VP_DIR/vplan.py" query "$d/m.db" --fields=Feature_ID | tail -n +2 | sort | paste -sd,)"
  _assert_eq "2" "$n" "merge keeps both rows when only Sub_Feature matches"
  _assert_eq "L2.RD.TIMEOUT,L2.WR.TIMEOUT" "$ids" "neither Feature_ID is dropped"
}

test_merge_collapses_full_triple_duplicates() {
  _tname "merge_collapses_full_triple_duplicates"
  local d; d="$(mktemp -d "$TMPROOT/mg.XXXXXX")"; _mkmerge "$d"
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.RD.SAME \
    --sub-feature="same item" --desc="same text" --goal="same goal" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w2.db" --id=L2.WR.SAME \
    --sub-feature="same item" --desc="same text" --goal="same goal" >/dev/null
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" >/dev/null 2>&1
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$d/m.db" --count)" "all three key columns equal collapses to one row"
}

test_merge_keeps_the_first_occurrence() {
  _tname "merge_keeps_the_first_occurrence"
  local d; d="$(mktemp -d "$TMPROOT/mg.XXXXXX")"; _mkmerge "$d"
  # Which row survives must be predictable: the first input file wins. qsv dedup
  # alone does not give this — it sorts and keeps an arbitrary group member.
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.AAA.DUP \
    --sub-feature="dup" --desc="d" --goal="g" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w2.db" --id=L2.ZZZ.DUP \
    --sub-feature="dup" --desc="d" --goal="g" >/dev/null
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" >/dev/null 2>&1
  _assert_eq "L2.AAA.DUP" "$(python3 "$VP_DIR/vplan.py" query "$d/m.db" --fields=Feature_ID | tail -n +2)" \
    "the row from the first input survives"
}

test_merge_preserves_input_order() {
  _tname "merge_preserves_input_order"
  local d; d="$(mktemp -d "$TMPROOT/mg.XXXXXX")"; _mkmerge "$d"
  # Deliberately anti-alphabetical, so a sorted output is visible.
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.ZZZ.ONE --sub-feature="z item" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.AAA.TWO --sub-feature="a item" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w2.db" --id=L2.MMM.THREE --sub-feature="m item" >/dev/null
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" >/dev/null 2>&1
  _assert_eq "L2.ZZZ.ONE L2.AAA.TWO L2.MMM.THREE" \
    "$(python3 "$VP_DIR/vplan.py" query "$d/m.db" --fields=Feature_ID | tail -n +2 | paste -sd' ')" \
    "merge does not reorder the rows it was given"
}

test_merge_report_names_dropped_ids() {
  _tname "merge_report_names_dropped_ids"
  local d; d="$(mktemp -d "$TMPROOT/mg.XXXXXX")"; _mkmerge "$d"
  python3 "$VP_DIR/vplan.py" add-feature "$d/w1.db" --id=L2.AAA.DUP \
    --sub-feature="dup" --desc="d" --goal="g" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$d/w2.db" --id=L2.ZZZ.DUP \
    --sub-feature="dup" --desc="d" --goal="g" >/dev/null
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" \
    --report="$d/r.md" >/dev/null 2>&1
  _assert_contains "$(cat "$d/r.md")" "L2.ZZZ.DUP" "the report names the dropped Feature_ID"
}

# ── delete-feature ──
#
# reviewing-verification-plan/SKILL.md:71 tells the reviewer to delete a feature
# that turned out to be imagined. Until this subcommand existed the documented
# workaround was init --force + re-add every kept row, which empties the table
# before rebuilding it: any failure part-way through loses the whole plan.

test_delete_removes_only_the_named_row() {
  _tname "delete_removes_only_the_named_row"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 --sub-feature=keep1 >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 --sub-feature=drop  >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.03 --sub-feature=keep2 >/dev/null
  python3 "$VP_DIR/vplan.py" delete-feature "$csv" --id=MOD.A.02 >/dev/null
  _assert_eq "2" "$(python3 "$VP_DIR/vplan.py" query "$csv" --count)" "row count drops by exactly one"
  _assert_eq "MOD.A.01 MOD.A.03" "$(python3 "$VP_DIR/vplan.py" query "$csv" --fields=Feature_ID | tail -n +2 | paste -sd' ')" \
    "the surviving rows keep their order"
}

test_delete_preserves_other_columns() {
  _tname "delete_preserves_other_columns"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 --sub-feature=s --desc="a, quoted value" >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 --sub-feature=t >/dev/null
  python3 "$VP_DIR/vplan.py" set-field "$csv" --id=MOD.A.01 --method=formal --priority=basic >/dev/null
  python3 "$VP_DIR/vplan.py" delete-feature "$csv" --id=MOD.A.02 >/dev/null
  _assert_eq "a, quoted value" "$(python3 "$VP_DIR/vplan.py" query "$csv" --fields=Description | tail -n +2)" \
    "a value containing a comma survives the rewrite intact"
  _assert_eq "formal" "$(python3 "$VP_DIR/vplan.py" query "$csv" --fields=Method | tail -n +2)" "filled columns are untouched"
}

test_delete_unknown_id_exits_2() {
  _tname "delete_unknown_id_exits_2"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 >/dev/null
  _assert_exit 2 "deleting an ID that is not there exits 2" \
    python3 "$VP_DIR/vplan.py" delete-feature "$csv" --id=MOD.A.99
  _assert_eq "1" "$(python3 "$VP_DIR/vplan.py" query "$csv" --count)" "and leaves the table untouched"
}

test_delete_requires_an_id() {
  _tname "delete_requires_an_id"
  local csv; csv="$(_newdb)"
  _assert_exit 2 "delete-feature without --id exits 2" \
    python3 "$VP_DIR/vplan.py" delete-feature "$csv"
}

test_delete_leaves_a_valid_table() {
  _tname "delete_leaves_a_valid_table"
  local csv; csv="$(_newdb)"
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.01 --feature=f --sub-feature=s >/dev/null
  python3 "$VP_DIR/vplan.py" add-feature "$csv" --id=MOD.A.02 --feature=f --sub-feature=t >/dev/null
  python3 "$VP_DIR/vplan.py" delete-feature "$csv" --id=MOD.A.02 >/dev/null
  python3 "$VP_DIR/vplan.py" export-csv "$csv" --out="${csv%.db}.csv" >/dev/null
  local hdr want
  hdr="$(head -1 "${csv%.db}.csv")"
  want="$(python3 "$VP_DIR/vplan.py" columns | awk 'NR==1{next} /^[[:space:]]*$/{exit} {print $1}' | paste -sd,)"
  _assert_eq "$want" "$hdr" "the exported header survives deletion"
  python3 "$VP_DIR/vplan.py" validate "$csv" >/dev/null 2>&1
  _assert_eq "0" "$?" "validate still runs clean on the shortened table"
}

# ── Bare command / help ──

test_bare_command_shows_help() {
  _tname "bare_command_shows_help"
  local out; out="$(python3 "$VP_DIR/vplan.py" 2>&1)"
  _assert_contains "$out" "Subcommands" "bare command lists subcommands"
}

test_unknown_subcommand_exits_2() {
  _tname "unknown_subcommand_exits_2"
  _assert_exit 2 "unknown subcommand exits 2" \
    python3 "$VP_DIR/vplan.py" bogus
}

test_help_flag() {
  _tname "help_flag"
  local out; out="$(python3 "$VP_DIR/vplan.py" --help 2>&1)"
  _assert_contains "$out" "Subcommands" "--help lists subcommands"
}

# ── Driver ──

mkdir -p "$HOME/.cache/vplan-tools-test"
TMPROOT="$(mktemp -d "$HOME/.cache/vplan-tools-test/t.XXXXXX")"
trap 'rm -rf "$TMPROOT"' EXIT

test_feature_id_validation
test_no_awk_warnings_on_write
test_coverage_link_format
test_enum_case_insensitive
test_enum_case_sensitive
test_enum_empty_and_free_text

test_init_header_matches_columns
test_init_refuses_overwrite
test_add_feature_valid
test_add_feature_duplicate_refused
test_add_feature_rtl_only
test_add_feature_mutually_exclusive

test_set_field_single
test_set_field_multi
test_set_field_unknown_id

test_rename_prefix
test_rename_collision_refused
test_rename_swap_is_not_a_collision
test_rename_prefix_swap
test_rename_unknown_id

test_query_rtl_only
test_query_priority
test_query_count
test_query_json
test_query_group_by
test_query_diff
test_query_missing_coverage
test_query_missing_tb
test_query_missing_gen
test_query_missing_chk
test_query_missing_cov

test_defer_no_pointer
test_basic_deferred
test_priority_missing_is_warn
test_duplicate_id_lint_still_fires
test_check_without_cover
test_gen_missing_lint
test_chk_missing_lint
test_cov_missing_lint
test_orphan_coverage_lint
test_mixed_module_prefix
test_clean_table_exit0
test_header_typo_is_fatal
test_structural_checks_do_not_fire_on_a_good_table

test_explain_basic
test_explain_all

test_snapshot_save_list
test_stage_columns

test_stats_digest_stable
test_stats_digest_tracks_content

test_merge_keeps_rows_differing_beyond_sub_feature
test_merge_collapses_full_triple_duplicates
test_merge_keeps_the_first_occurrence
test_merge_preserves_input_order
test_merge_report_names_dropped_ids

test_delete_removes_only_the_named_row
test_delete_preserves_other_columns
test_delete_unknown_id_exits_2
test_delete_requires_an_id
test_delete_leaves_a_valid_table

test_bare_command_shows_help
test_unknown_subcommand_exits_2
test_help_flag

_summary
