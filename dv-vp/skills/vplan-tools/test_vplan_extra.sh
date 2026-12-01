#!/usr/bin/env bash
# test_vplan_extra.sh — assertions the inherited suite does not make.
#
# Every test here exists because a mutation survived test_vplan_py.sh: the
# behaviour was correct, and nothing was watching it. Two groups:
#
#   1. gaps in the inherited suite (they apply to vplan.sh just as much)
#   2. the defects this implementation fixed, pinned so they cannot come back
#
# Each one was checked by breaking the code it covers and confirming it goes
# red. "Passes" and "can go red" are different properties.

set -o pipefail

VP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VP="python3 $VP_DIR/vplan.py"
TMPROOT="${TMPROOT:-$(mktemp -d)}"
mkdir -p "$TMPROOT"

_pass=0 _fail=0 _failed=""
_tname() { echo "[TEST] $1"; }
_pass_msg() { echo "  PASS: $1"; ((_pass++)) || true; }
_fail_msg() { echo "  FAIL: $1  (expected: $2, got: $3)"; ((_fail++)) || true; _failed="$_failed\n  $1"; }
_assert_eq() { local e="$1" a="$2" n="$3"; a="$(echo -n "$a" | xargs)"; e="$(echo -n "$e" | xargs)"
  [[ "$a" == "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "'$e'" "'$a'"; }
_assert_contains() { [[ "$1" == *"$2"* ]] && _pass_msg "$3" || _fail_msg "$3" "contains '$2'" "not found"; }
_assert_not_contains() { [[ "$1" != *"$2"* ]] && _pass_msg "$3" || _fail_msg "$3" "not contain '$2'" "found it"; }
_newdb() { local d; d="$(mktemp -d "$TMPROOT/x.XXXXXX")"; $VP init "$d/vplan.db" >/dev/null; echo "$d/vplan.db"; }

# ── Group 1: gaps the inherited suite left open ────────────────────────

test_gap_no_coverage_is_an_error() {
  _tname "gap_no_coverage_is_an_error"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --coverage-method="Functional Coverage" >/dev/null
  local out rc=0; out="$($VP validate "$csv" 2>&1)" || rc=$?
  # The severity is the whole point: a WARN here would leave the gate green on a
  # feature that claims coverage and points at nothing.
  _assert_contains "$out" "[ERROR] gap-no-coverage" "gap-no-coverage is reported at ERROR"
  _assert_eq "1" "$rc" "an ERROR makes validate exit 1"
}

test_orphan_coverage_names_the_unlinked_object() {
  _tname "orphan_coverage_names_the_unlinked_object"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --link-to-coverage=pkg.x_cg.point >/dev/null
  local cg; cg="$(mktemp "$TMPROOT/cg.XXXXXX")"
  printf '%s\n' 'pkg.x_cg.point' 'pkg.y_cg.lonely' > "$cg"
  local out; out="$($VP validate "$csv" --covergroups="$cg" 2>&1)"
  # Asserting only that the word "orphan" appears passes when the rule reports
  # the linked object instead of the unlinked one.
  _assert_contains "$out" "'pkg.y_cg.lonely' is not referenced" "orphan names the unreferenced object"
  _assert_not_contains "$out" "'pkg.x_cg.point' is not referenced" "orphan does not name the linked object"
}

test_missing_tb_excludes_na_coverage() {
  _tname "missing_tb_excludes_na_coverage"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --level=unit --coverage-method="Functional Coverage" >/dev/null
  $VP add-feature "$csv" --id=MOD.A.02 >/dev/null
  $VP set-field "$csv" --id=MOD.A.02 --level=unit --coverage-method="N/A" >/dev/null
  local out; out="$($VP query "$csv" --missing=tb)"
  _assert_contains "$out" "MOD.A.01" "--missing=tb keeps a row that needs a TB component"
  _assert_not_contains "$out" "MOD.A.02" "--missing=tb drops Coverage_Method=N/A"
}

test_priority_missing_fires_on_level_alone() {
  _tname "priority_missing_fires_on_level_alone"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  # Level set, Method still empty: the rule has two arms and only one of them
  # was ever exercised.
  $VP set-field "$csv" --id=MOD.A.01 --level=unit >/dev/null
  local out; out="$($VP validate "$csv" 2>&1)"
  _assert_contains "$out" "priority-missing" "priority-missing fires when only Level is set"
}

test_stage_columns_counts_filled_not_all() {
  _tname "stage_columns_counts_filled_not_all"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.A.02 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --method=sim >/dev/null
  local line; line="$($VP stage-columns "$csv" --stage=2 | grep ' Method ')"
  # "2 of 2 filled" is what a gate reads as "stage 2 is done".
  _assert_eq "2 Method 1 2" "$line" "Method shows 1 filled of 2"
}

test_stats_keeps_the_null_bucket() {
  _tname "stats_keeps_the_null_bucket"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.A.02 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --method=sim >/dev/null
  local out; out="$($VP stats "$csv")"
  _assert_contains "$out" "(NULL)" "empty cells are counted under (NULL)"
  # The digest is quoted verbatim in stage reports and compared at later gates.
  # Pinning a literal is the only way to notice the formula moving; deriving the
  # expectation from the same code proves nothing. This value was read off
  # `LC_ALL=C bash vplan.sh stats` on the same table, not off this tool -- an
  # anchor taken from the thing it anchors is not an anchor.
  _assert_contains "$out" "digest a682bc74" "the digest still matches vplan.sh under LC_ALL=C"
}

# ── Group 2: defects fixed here, pinned so they cannot return ──────────

test_a_filter_matching_nothing_returns_nothing() {
  _tname "a_filter_matching_nothing_returns_nothing"
  local csv; csv="$(_newdb)"
  local i; for i in 01 02 03; do $VP add-feature "$csv" --id=MOD.A.$i >/dev/null; done
  $VP set-field "$csv" --id=MOD.A.01 --priority=basic >/dev/null
  # vplan.sh ran each filter as its own process and skipped installing the
  # result when the filter exited non-zero, which is what "no match" looks like.
  # `--priority=zzz --count` answered 3.
  _assert_eq "0" "$($VP query "$csv" --priority=zzz --count)" "a filter with no matches counts 0"
  _assert_eq "1" "$($VP query "$csv" --priority=basic --count)" "and a filter with one match counts 1"
  local out; out="$($VP query "$csv" --priority=zzz)"
  _assert_not_contains "$out" "MOD.A." "and prints no rows"
}

test_group_by_composes_with_filters() {
  _tname "group_by_composes_with_filters"
  local csv; csv="$(_newdb)"
  local i; for i in 01 02 03; do $VP add-feature "$csv" --id=MOD.A.$i >/dev/null; done
  $VP set-field "$csv" --id=MOD.A.01 --method=sim --priority=basic >/dev/null
  $VP set-field "$csv" --id=MOD.A.02 --method=sim >/dev/null
  $VP set-field "$csv" --id=MOD.A.03 --method=formal >/dev/null
  local out; out="$($VP query "$csv" --priority=basic --group-by=Method)"
  # vplan.sh computed the frequency over the whole file while printing the
  # filtered count as TOTAL, so the buckets did not add up to the total under them.
  _assert_contains "$out" "sim,1" "the buckets are taken over the filtered rows"
  _assert_not_contains "$out" "formal" "an excluded row contributes no bucket"
  _assert_eq "1" "$(echo "$out" | grep TOTAL | awk '{print $1}')" "TOTAL agrees with the buckets"
}

test_rename_rejects_an_illegal_target_id() {
  _tname "rename_rejects_an_illegal_target_id"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  # vplan.sh rewrote with `sed 's/^OLD,/NEW,/'` and never looked at the result:
  # this wrote the primary key as `not` and reported success.
  local out rc=0; out="$($VP rename-id "$csv" --id=MOD.A.01 --to='not an id' 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "an illegal --to is refused"
  _assert_contains "$out" "illegal Feature_ID" "and says why"
  _assert_contains "$($VP query "$csv")" "MOD.A.01" "the original ID is untouched"
}

test_a_newline_in_a_field_survives_a_write() {
  _tname "a_newline_in_a_field_survives_a_write"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --description="line one
line two" >/dev/null
  # vplan.sh passed values through a line-based key=value temp file, so
  # everything after the first newline was dropped without a word.
  local out; out="$($VP query "$csv" --id=MOD.A.01 --fields=Description --json)"
  _assert_contains "$out" 'line one\nline two' "both lines survive the round trip"
  _assert_eq "0" "$($VP validate "$csv" >/dev/null 2>&1; echo $?)" "and the table is still well-formed"
}

test_a_bad_header_is_refused_on_write_not_repaired() {
  # The .db has no header for a write to repair — the bad-header semantics
  # moved to import-csv, which refuses a mistyped header before any row is read.
  _tname "a_bad_header_is_refused_on_write_not_repaired"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local csv="$d/bad.csv" db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP export-csv "$db" --out="$csv" >/dev/null
  sed -i '1s/Level/Levl/' "$csv"
  local out rc=0; out="$($VP import-csv "$csv" --output="$db.2" 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "importing a mistyped header exits 2"
  _assert_contains "$out" "header does not match" "and names the problem"
}

# ── Group 3: Stage 1 extraction quality ───────────────────────────────

test_impl_detail_lang_fires_on_mechanism_keyword() {
  _tname "impl_detail_lang_fires_on_mechanism_keyword"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --description="grant 信号由 always_comb 生成" >/dev/null
  local out rc=0; out="$($VP validate "$csv" 2>&1)" || rc=$?
  _assert_contains "$out" "impl-detail-lang" "a mechanism keyword fires impl-detail-lang"
  _assert_eq "0" "$rc" "a WARN does not fail the gate"
}

test_impl_detail_lang_fires_on_bit_select() {
  _tname "impl_detail_lang_fires_on_bit_select"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 --sub-feature="数据通路跨 [7:0] 位宽" >/dev/null
  local out; out="$($VP validate "$csv" 2>&1)"
  _assert_contains "$out" "impl-detail-lang" "a bit select fires impl-detail-lang"
}

test_impl_detail_lang_clean_behavior_proposition() {
  _tname "impl_detail_lang_clean_behavior_proposition"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.A.01 >/dev/null
  $VP set-field "$csv" --id=MOD.A.01 \
    --description="仲裁器在竞争时把 grant 给最高优先级请求者" \
    --verification-goal="验证无请求时 grant 保持；验证竞争时最高优先级获胜" >/dev/null
  local out; out="$($VP validate "$csv" 2>&1)"
  _assert_not_contains "$out" "impl-detail-lang" "a behaviour proposition does not fire impl-detail-lang"
}

test_seam_missing_requires_pairs_covered() {
  _tname "seam_missing_requires_pairs_covered"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.DATA.PIPE.01 >/dev/null
  local seam; seam="$(mktemp "$TMPROOT/seam.XXXXXX.md")"
  cat > "$seam" <<'EOF'
| Group A | Group B | Verdict | Interaction description | Feature_ID |
|---|---|---|---|---|
| ARB | DATA | NO | 两域独立，无共享信号/状态 | — |
EOF
  local out; out="$($VP validate "$csv" --seams="$seam" 2>&1)"
  _assert_not_contains "$out" "seam-missing" "covering every pair clears seam-missing"
}

test_seam_missing_fires_on_uncovered_pair() {
  _tname "seam_missing_fires_on_uncovered_pair"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.DATA.PIPE.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.RESET.SYNC.01 >/dev/null
  local seam; seam="$(mktemp "$TMPROOT/seam.XXXXXX.md")"
  printf '%s\n' \
    '| Group A | Group B | Verdict | Interaction description | Feature_ID |' \
    '|---|---|---|---|---|' \
    '| ARB | DATA | NO | 两域独立 | — |' > "$seam"
  local out; out="$($VP validate "$csv" --seams="$seam" 2>&1)"
  _assert_contains "$out" "seam-missing" "an uncovered pair fires seam-missing"
  _assert_contains "$out" "ARB x RESET" "the message names the missing pair"
  _assert_contains "$out" "DATA x RESET" "and any other missing pair"
}

test_seam_missing_is_blindspot_without_seams_flag() {
  _tname "seam_missing_is_blindspot_without_seams_flag"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.DATA.PIPE.01 >/dev/null
  local out; out="$($VP validate "$csv" 2>&1)"
  _assert_contains "$out" "seam-missing  --seams was not supplied" "no --seams reports a blind spot, not silence"
}

test_seam_missing_single_group_is_blindspot() {
  _tname "seam_missing_single_group_is_blindspot"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  local seam; seam="$(mktemp "$TMPROOT/seam.XXXXXX.md")"
  printf '%s\n' \
    '| Group A | Group B | Verdict | Interaction description | Feature_ID |' \
    '|---|---|---|---|---|' > "$seam"
  local out; out="$($VP validate "$csv" --seams="$seam" 2>&1)"
  _assert_contains "$out" "seam-missing  fewer than 2 feature groups" "one group reports a blindspot, not a WARN"
  _assert_not_contains "$out" "ARB x" "no spurious pair WARNs with one group"
}

test_seam_missing_bad_file_exits_2() {
  _tname "seam_missing_bad_file_exits_2"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.DATA.PIPE.01 >/dev/null
  local out rc=0; out="$($VP validate "$csv" --seams="$TMPROOT/nope.md" 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "a nonexistent --seams file exits 2"
  _assert_contains "$out" "no such seam report" "and names the problem"
}

test_seam_missing_normalizes_pair_order() {
  _tname "seam_missing_normalizes_pair_order"
  local csv; csv="$(_newdb)"
  $VP add-feature "$csv" --id=MOD.ARB.REQ.01 >/dev/null
  $VP add-feature "$csv" --id=MOD.DATA.PIPE.01 >/dev/null
  local seam; seam="$(mktemp "$TMPROOT/seam.XXXXXX.md")"
  printf '%s\n' \
    '| Group A | Group B | Verdict | Interaction description | Feature_ID |' \
    '|---|---|---|---|---|' \
    '| DATA | ARB | NO | 两域独立 | — |' > "$seam"
  local out; out="$($VP validate "$csv" --seams="$seam" 2>&1)"
  _assert_not_contains "$out" "seam-missing" "reversed pair order still counts as covered"
}

# ── Group 4: export-groups (Chinese structure + compact layout) ────────

test_export_groups_splits_per_group() {
  _tname "export_groups_splits_per_group"
  local db; db="$(_newdb)"
  local i; for i in 01 02; do
    $VP add-feature "$db" --id=MOD.A.$i >/dev/null
    $VP add-feature "$db" --id=MOD.B.$i >/dev/null
  done
  local odir; odir="$(mktemp -d "$TMPROOT/export.XXXXXX")"
  local msg; msg="$($VP export-groups "$db" --out="$odir")"
  _assert_contains "$msg" "4 features in 2 groups" "export reports the group split"
  [[ -f "$odir/MOD.A.md" ]] && _pass_msg "MOD.A.md written" || _fail_msg "MOD.A.md written" "exists" "missing"
  [[ -f "$odir/MOD.B.md" ]] && _pass_msg "MOD.B.md written" || _fail_msg "MOD.B.md written" "exists" "missing"
  [[ -f "$odir/index.md" ]] && _pass_msg "index.md written" || _fail_msg "index.md written" "exists" "missing"
  _assert_contains "$(head -1 "$odir/MOD.A.md")" "# 特征组 MOD.A" "the file starts with a Chinese heading"
  _assert_not_contains "$(head -1 "$odir/MOD.A.md")" "Feature_ID,Req_Location" "no CSV header leaks into the export"
}

test_export_groups_renders_chinese_structure() {
  _tname "export_groups_renders_chinese_structure"
  local db; db="$(_newdb)"
  $VP add-feature "$db" --id=MOD.A.01 --sub-feature="单请求无竞争" >/dev/null
  $VP set-field "$db" --id=MOD.A.01 --method=formal --level=unit --priority=basic \
    --description="最高优先级请求者获胜" --verification-goal="验证竞争时最高优先级获胜" >/dev/null
  local odir; odir="$(mktemp -d "$TMPROOT/export.XXXXXX")"
  $VP export-groups "$db" --out="$odir" >/dev/null
  local body; body="$(cat "$odir/MOD.A.md")"
  _assert_contains "$body" "特征组" "the heading label is Chinese"
  _assert_contains "$body" "| 特征ID |" "the summary-table header is Chinese"
  _assert_contains "$body" "**描述**" "the Description label is Chinese"
  _assert_contains "$body" "**验证目标**" "the Verification_Goal label is Chinese"
  _assert_contains "$body" "形式验证" "the Method enum value renders in Chinese"
  _assert_contains "$body" "单元" "the Level enum value renders in Chinese"
  _assert_contains "$body" "基础" "the Priority enum value renders in Chinese"
}

test_export_groups_compact_hides_empty_and_noise() {
  _tname "export_groups_compact_hides_empty_and_noise"
  local db; db="$(_newdb)"
  $VP add-feature "$db" --id=MOD.A.01 --sub-feature="x | y" >/dev/null
  $VP set-field "$db" --id=MOD.A.01 --method=sim >/dev/null
  local odir; odir="$(mktemp -d "$TMPROOT/export.XXXXXX")"
  $VP export-groups "$db" --out="$odir" >/dev/null
  local body; body="$(cat "$odir/MOD.A.md")"
  _assert_contains "$body" 'x \| y' "a pipe in a summary-table cell is escaped"
  _assert_not_contains "$body" "规格哈希" "Spec_Hash is omitted by default"
  _assert_not_contains "$body" "激励生成" "an empty Gen field is omitted"
  # Method lives in the summary table only — the per-feature section must not
  # repeat it, which is what keeps the layout compact.
  _assert_eq "1" "$(grep -c '| 仿真 |' <<<"$body")" "Method appears once (summary table, not per-feature)"
}

test_export_groups_buckets_malformed_ids() {
  _tname "export_groups_buckets_malformed_ids"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local db="$d/vplan.db" csv="$d/vplan.csv"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  $VP export-csv "$db" --out="$csv" >/dev/null
  # Deliberately malformed fixture: a row whose Feature_ID has no group segment.
  printf 'A\n' >> "$csv"
  local odir; odir="$(mktemp -d "$TMPROOT/export.XXXXXX")"
  $VP export-groups "$csv" --out="$odir" >/dev/null
  [[ -f "$odir/_unclassified.md" ]] && _pass_msg "malformed IDs land in _unclassified.md" \
    || _fail_msg "malformed IDs land in _unclassified.md" "exists" "missing"
  _assert_contains "$(head -1 "$odir/_unclassified.md")" "未分类" "the unclassified heading is Chinese"
}

test_export_groups_refuses_unknown_column() {
  _tname "export_groups_refuses_unknown_column"
  local db; db="$(_newdb)"
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  local odir; odir="$(mktemp -d "$TMPROOT/export.XXXXXX")"
  local out rc=0; out="$($VP export-groups "$db" --out="$odir" --fields=Feature_ID,Bogus 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "an unknown --fields column exits 2"
  _assert_contains "$out" "no such column" "and names the column"
}

test_export_groups_requires_out_dir() {
  _tname "export_groups_requires_out_dir"
  local db; db="$(_newdb)"
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  local out rc=0; out="$($VP export-groups "$db" 2>&1)" || rc=$?
  _assert_eq "2" "$rc" "missing --out exits 2"
  _assert_contains "$out" "--out" "and says the flag is required"
}

for t in \
  test_gap_no_coverage_is_an_error \
  test_orphan_coverage_names_the_unlinked_object \
  test_missing_tb_excludes_na_coverage \
  test_priority_missing_fires_on_level_alone \
  test_stage_columns_counts_filled_not_all \
  test_stats_keeps_the_null_bucket \
  test_a_filter_matching_nothing_returns_nothing \
  test_group_by_composes_with_filters \
  test_rename_rejects_an_illegal_target_id \
  test_a_newline_in_a_field_survives_a_write \
  test_a_bad_header_is_refused_on_write_not_repaired \
  test_impl_detail_lang_fires_on_mechanism_keyword \
  test_impl_detail_lang_fires_on_bit_select \
  test_impl_detail_lang_clean_behavior_proposition \
  test_seam_missing_requires_pairs_covered \
  test_seam_missing_fires_on_uncovered_pair \
  test_seam_missing_is_blindspot_without_seams_flag \
  test_seam_missing_single_group_is_blindspot \
  test_seam_missing_bad_file_exits_2 \
  test_seam_missing_normalizes_pair_order \
  test_export_groups_splits_per_group \
  test_export_groups_renders_chinese_structure \
  test_export_groups_compact_hides_empty_and_noise \
  test_export_groups_buckets_malformed_ids \
  test_export_groups_refuses_unknown_column \
  test_export_groups_requires_out_dir ; do "$t"; done

echo ""
echo "========================================"
echo "Tests: $((_pass + _fail)) total, $_pass pass, $_fail fail"
[[ $_fail -gt 0 ]] && echo -e "Failed:$_failed"
[[ $_fail -gt 0 ]] && exit 1 || exit 0
