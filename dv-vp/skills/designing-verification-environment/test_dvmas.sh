#!/usr/bin/env bash
# test_dvmas.sh — tests for the DV MAS lint and coverage engines.
set -o pipefail

DV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DV="$DV_DIR/dvmas.sh"
FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT

_pass=0 _fail=0 _failed=""

_tname() { echo "[TEST] $1"; }
_pass_msg() { echo "  PASS: $1"; ((_pass++)) || true; }
_fail_msg() { echo "  FAIL: $1  (expected: $2, got: $3)"; ((_fail++)) || true; _failed="$_failed\n  $1"; }
_assert_eq() { local e="$1" a="$2" n="$3"; [[ "$a" == "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "'$e'" "'$a'"; }
_assert_contains() { local h="$1" s="$2" n="$3"; [[ "$h" == *"$s"* ]] && _pass_msg "$n" || _fail_msg "$n" "contains '$s'" "not found"; }
_assert_not_contains() { local h="$1" s="$2" n="$3"; [[ "$h" != *"$s"* ]] && _pass_msg "$n" || _fail_msg "$n" "not contain '$s'" "found it"; }

_summary() {
  echo ""
  echo "========================================"
  echo "Tests: $((_pass + _fail)) total, $_pass pass, $_fail fail"
  if [[ $_fail -gt 0 ]]; then echo -e "Failed:$_failed"; exit 1; fi
  exit 0
}

# Writes a syntactically complete DV MAS document to $1.
# Every req section present with the exact template title, non-empty body,
# in template order, no placeholders, no appendix.
_write_good_doc() {
  local out="$1"
  awk -F'|' '
    /^\|/ && $0 !~ /^\|[[:space:]]*-+/ {
      num=$2; req=$3; title=$4
      gsub(/^[ \t]+|[ \t]+$/, "", num)
      gsub(/^[ \t]+|[ \t]+$/, "", req)
      gsub(/^[ \t]+|[ \t]+$/, "", title)
      if (num == "Sec" || num == "" || req == "drop" || req == "opt") next
      n = split(num, p, ".")
      hashes = ""
      for (i = 0; i < n + 1; i++) hashes = hashes "#"
      printf "%s %s %s\n\nNA\n\n", hashes, num, title
    }
  ' "$DV_DIR/reference/dv-mas-sections.md" > "$out"
}

# Chapter numbers the section table assigns to $1, one per line, sorted.
_owned_by_table() {
  awk -F'|' -v o="$1" '
    /^\|/ && $0 !~ /^\|[ \t]*-+/ {
      num=$2; req=$3; own=$5
      gsub(/^[ \t]+|[ \t]+$/, "", num)
      gsub(/^[ \t]+|[ \t]+$/, "", req)
      gsub(/^[ \t]+|[ \t]+$/, "", own)
      if (num == "Sec" || num == "" || req == "drop") next
      if (own == o) print num
    }' "$DV_DIR/reference/dv-mas-sections.md" | sort -u
}

# Chapter numbers a prompt declares under "## Chapters You Own", restricted to
# numbers the section table knows. Unknown numbers are prose (band bounds,
# sibling task names) and are ignored; a number belonging to another task is not.
_owned_by_prompt() {
  local known; known="$(awk -F'|' '
    /^\|/ && $0 !~ /^\|[ \t]*-+/ {
      num=$2; req=$3
      gsub(/^[ \t]+|[ \t]+$/, "", num); gsub(/^[ \t]+|[ \t]+$/, "", req)
      if (num == "Sec" || num == "" || req == "drop") next
      print num
    }' "$DV_DIR/reference/dv-mas-sections.md" | sort -u)"
  awk '
    /^## Chapters You Own/ { f = 1; next }
    f { if (!NF) { if (started) exit; else next } started = 1; print }
  ' "$1" | grep -oE '[0-9]+(\.[0-9]+)*' | sort -u | comm -12 - <(echo "$known")
}

test_prompt_ownership_matches_table() {
  _tname "prompt_ownership_matches_table"
  # The one invariant nothing else checks: the Owner column and each prompt's
  # own declaration are two hand-maintained copies of the same partition, and
  # they drift silently. A chapter that slips out of both is written by nobody
  # and reported by no engine — dvmas_cover.awk checks that an owner has a
  # prompt file, never that the prompt claims the right chapters.
  local owner f declared expected
  for owner in task1a task1b task1c task1d task2 task3; do
    f="$(ls "$DV_DIR"/reference/prompt-"${owner#task}"*.md "$DV_DIR"/reference/prompt-"$owner"-*.md 2>/dev/null | head -1)"
    expected="$(_owned_by_table "$owner" | tr '\n' ' ')"
    declared="$(_owned_by_prompt "$f" | tr '\n' ' ')"
    _assert_eq "$expected" "$declared" "$owner declares exactly the chapters the table gives it"
  done
}

test_prescribed_vplan_commands_run() {
  _tname "prescribed_vplan_commands_run"
  # Every vplan.py invocation the prompts prescribe, extracted rather than
  # listed here: a command added to a prompt tomorrow is covered without editing
  # this test. Nothing else in the suite executes anything the skill tells a
  # subagent to run, so a prescribed command that cannot work fails for the first
  # time in front of a user.
  local vt="$DV_DIR/../vplan-tools"
  local db="$FIX/vplan.db"
  if [[ ! -f "$vt/vplan.py" ]]; then
    _fail_msg "vplan-tools sits beside this skill" "$vt/vplan.py" "not found"
    return
  fi
  python3 "$vt/vplan.py" init "$db" >/dev/null 2>&1
  python3 "$vt/vplan.py" add-feature "$db" --id=ARB.REQ.GRANT.01 \
    --feature="Requests (REQ)" >/dev/null 2>&1
  local cols; cols="$(python3 "$vt/vplan.py" columns | awk 'NR > 1 { print $1 }')"

  local cmds; cmds="$(grep -ohE 'vplan\.py [a-z-]+ <db>[^`]*' \
    "$DV_DIR"/reference/prompt-*.md "$DV_DIR"/SKILL.md 2>/dev/null | sort -u)"
  if [[ -z "$cmds" ]]; then
    _fail_msg "the prompts prescribe at least one vplan.py command" "one or more" "none extracted"
    return
  fi

  local line args out rc f
  while IFS= read -r line; do
    args="${line#vplan.py }"
    args="${args/<db>/$db}"
    # shellcheck disable=SC2086
    out="$(python3 "$vt/vplan.py" $args 2>&1)"; rc=$?
    _assert_eq 0 "$rc" "prescribed command exits 0: ${line:0:52}"
    _assert_not_contains "$out" "ERROR:" "prescribed command reports no error: ${line:0:52}"
    # This one does not rest on vplan.py: a --fields name that is not a column
    # is echoed back as an empty value and exits 0, so only comparing against
    # the columns listing can catch a phantom column name.
    if [[ "$line" == *--fields=* ]]; then
      f="${line#*--fields=}"; f="${f%% *}"
      local bad="" c
      for c in $(printf '%s' "$f" | tr ',' ' '); do
        [[ ",$(printf '%s' "$cols" | tr '\n' ',')," == *",$c,"* ]] || bad="$bad $c"
      done
      _assert_eq "" "$bad" "every --fields name is a real column: ${line:0:52}"
    fi
  done <<< "$cmds"
}

test_good_doc_is_clean() {
  _tname "good_doc_is_clean"
  _write_good_doc "$FIX/good.md"
  local out; out="$(bash "$DV" lint "$FIX/good.md" 2>&1)"
  _assert_contains "$out" "SUMMARY|0 ERROR" "complete doc reports zero errors"
  bash "$DV" lint "$FIX/good.md" >/dev/null 2>&1
  _assert_eq 0 $? "complete doc exits 0"
}

test_section_missing() {
  _tname "section_missing"
  _write_good_doc "$FIX/nosec.md"
  grep -v '^### 6.3 假设$' "$FIX/nosec.md" > "$FIX/nosec2.md"
  local out; out="$(bash "$DV" lint "$FIX/nosec2.md" 2>&1)"
  _assert_contains "$out" "ERROR|section-missing|6.3|" "deleting 6.3 heading is an ERROR"
  bash "$DV" lint "$FIX/nosec2.md" >/dev/null 2>&1
  _assert_eq 1 $? "missing required section exits 1"
}

test_title_mismatch() {
  _tname "title_mismatch"
  _write_good_doc "$FIX/title.md"
  sed 's|^### 6.3 假设$|### 6.3 前提假设|' "$FIX/title.md" > "$FIX/title2.md"
  local out; out="$(bash "$DV" lint "$FIX/title2.md" 2>&1)"
  _assert_contains "$out" "ERROR|section-title-mismatch|6.3|" "renamed req section is an ERROR"
}

test_authorial_title_is_not_compared() {
  _tname "authorial_title_is_not_compared"
  # 7.1.4.3's template title 主题 A is a fill-in. The section is required; the
  # heading text is the author's. Comparing it would force the shipped DV MAS to
  # carry a chapter literally headed 主题 A.
  printf '#### 7.1.4.3 乱序响应重排\n\nbody\n' > "$FIX/authtitle.md"
  local out; out="$(bash "$DV" lint "$FIX/authtitle.md" 2>&1)"
  _assert_not_contains "$out" "section-title-mismatch|7.1.4.3|" \
    "a real topic name under 7.1.4.3 is not a title mismatch"
  # An authorial title is still a required section, and a normal req title is
  # still compared — the exemption is one row wide, not a hole in the check.
  printf '#### 7.1.4.2 图示\n\nbody\n' > "$FIX/authtitle2.md"
  local out2; out2="$(bash "$DV" lint "$FIX/authtitle2.md" 2>&1)"
  _assert_contains "$out2" "ERROR|section-missing|7.1.4.3|" \
    "7.1.4.3 is still a required section"
  _assert_contains "$out2" "ERROR|section-title-mismatch|7.1.4.2|" \
    "a normal req title next door is still compared"
}

test_empty_body() {
  _tname "empty_body"
  printf '## 6.3 假设\n\n## 6.4 可扩展性\n\nNA\n' > "$FIX/empty.md"
  local out; out="$(bash "$DV" lint "$FIX/empty.md" 2>&1)"
  _assert_contains "$out" "ERROR|section-empty|6.3|" "req section with no body is an ERROR"
  _assert_not_contains "$out" "ERROR|section-empty|6.4|" "req section containing NA is not empty"
}

test_subheading_body_belongs_to_section() {
  _tname "subheading_body_belongs_to_section"
  # 7.1.3 written the way prompt-task1a-boundary.md prescribes: one non-numbered
  # subsection per agent, so the whole body sits below a sub-heading. A heading
  # carrying no section number must not end the section it appears inside.
  printf '## 7.1.3 接口 Agent\n\n#### Agent: axi_wr_agent\n\ndriver / monitor / sequencer\n' \
    > "$FIX/subhd.md"
  local out; out="$(bash "$DV" lint "$FIX/subhd.md" 2>&1)"
  _assert_not_contains "$out" "ERROR|section-empty|7.1.3|" \
    "body under a sub-heading still counts as the section's body"
}

test_container_with_children_is_not_empty() {
  _tname "container_with_children_is_not_empty"
  # 6 is a container: task 3 writes the heading and the children carry the text.
  # 6.2 is a leaf left genuinely empty in the same document, so this one fixture
  # proves the exemption fires for containers and does not fire for leaves.
  printf '## 6 验证方法\n\n### 6.1 设计概述\n\nNA\n\n### 6.2 功能列表\n\n### 6.3 假设\n\nNA\n' \
    > "$FIX/cont.md"
  local out; out="$(bash "$DV" lint "$FIX/cont.md" 2>&1)"
  _assert_not_contains "$out" "ERROR|section-empty|6|" \
    "container chapter with children present is not empty"
  _assert_contains "$out" "ERROR|section-empty|6.2|" \
    "a childless required section with no body is still an ERROR"
}

test_appendix_row_cannot_vouch_for_itself() {
  _tname "appendix_row_cannot_vouch_for_itself"
  # Writers quote the marker inside 缺什么 — it reads naturally. If the
  # placeholder scan counted appendix text as a body occurrence, that row would
  # register itself and appendix-orphan could never fire on it, which is half
  # the closure check gone with no symptom.
  printf '## 6.3 假设\n\nbody with no placeholder at all.\n' > "$FIX/vouch.md"
  printf '\n## 附录 A 出征清单\n\n' >> "$FIX/vouch.md"
  printf '| ID | 层 | 缺什么 | 找谁 | 为什么需要 | 阻塞哪一节 |\n' >> "$FIX/vouch.md"
  printf '|---|---|---|---|---|---|\n' >> "$FIX/vouch.md"
  printf '| D04 | 检查层 | the [NEEDS-DESIGNER:D04] reset value | designer | breaks 6.3 | 6.3 |\n' \
    >> "$FIX/vouch.md"
  local out; out="$(bash "$DV" lint "$FIX/vouch.md" 2>&1)"
  _assert_contains "$out" "ERROR|appendix-orphan|附录A|" \
    "an ID only ever named inside its own appendix row is an orphan"
}

test_optional_absent_is_ok() {
  _tname "optional_absent_is_ok"
  _write_good_doc "$FIX/opt.md"
  local out; out="$(bash "$DV" lint "$FIX/opt.md" 2>&1)"
  _assert_not_contains "$out" "|7.1.7|" "absent optional section produces no issue"
}

test_out_of_order() {
  _tname "out_of_order"
  printf '## 6.4 可扩展性\n\nNA\n\n## 6.3 假设\n\nNA\n' > "$FIX/order.md"
  local out; out="$(bash "$DV" lint "$FIX/order.md" 2>&1)"
  _assert_contains "$out" "WARN|section-order|6.3|" "6.3 after 6.4 warns"
}

test_unknown_section() {
  _tname "unknown_section"
  _write_good_doc "$FIX/unk.md"
  printf '\n## 6.6 自创章节\n\nNA\n' >> "$FIX/unk.md"
  local out; out="$(bash "$DV" lint "$FIX/unk.md" 2>&1)"
  _assert_contains "$out" "WARN|section-unknown|6.6|" "section outside the template warns"
  bash "$DV" lint "$FIX/unk.md" >/dev/null 2>&1
  _assert_eq 0 $? "a WARN alone still exits 0"
}

test_dropped_section_present() {
  _tname "dropped_section_present"
  _write_good_doc "$FIX/drop.md"
  printf '\n# 1 验证方法规范 (DV MAS) 规则（仅限模板，请删除）\n\nNA\n' >> "$FIX/drop.md"
  local out; out="$(bash "$DV" lint "$FIX/drop.md" 2>&1)"
  _assert_contains "$out" "ERROR|section-not-dropped|1|" "a template-only chapter surviving into the output is an ERROR"
}

test_missing_file() {
  _tname "missing_file"
  bash "$DV" lint "$FIX/nope.md" >/dev/null 2>&1
  _assert_eq 2 $? "nonexistent input exits 2"
}

# Appends a 附录 A table with the given IDs to $1.
_append_appendix() {
  local out="$1"; shift
  printf '\n## 附录 A 出征清单\n\n' >> "$out"
  printf '| ID | 层 | 缺什么 | 找谁 | 为什么需要 | 阻塞哪一节 |\n' >> "$out"
  printf '|---|---|---|---|---|---|\n' >> "$out"
  for id in "$@"; do
    printf '| %s | 边界层 | 示例条目 | 验证组 | 示例理由 | 7.1.2 |\n' "$id" >> "$out"
  done
}

test_placeholder_closed() {
  _tname "placeholder_closed"
  _write_good_doc "$FIX/ph.md"
  sed -i 's|^NA$|VIP release version is [NEEDS-TEAM:T01].|' "$FIX/ph.md"
  _append_appendix "$FIX/ph.md" T01
  local out; out="$(bash "$DV" lint "$FIX/ph.md" 2>&1)"
  _assert_not_contains "$out" "placeholder-unregistered" "registered placeholder is clean"
  _assert_not_contains "$out" "appendix-orphan" "no orphan when every entry is used"
}

test_placeholder_unregistered() {
  _tname "placeholder_unregistered"
  printf '## 6.3 假设\n\nReset behaviour is [NEEDS-DESIGNER:D07].\n' > "$FIX/unreg.md"
  _append_appendix "$FIX/unreg.md" D01
  local out; out="$(bash "$DV" lint "$FIX/unreg.md" 2>&1)"
  _assert_contains "$out" "ERROR|placeholder-unregistered|6.3|" "D07 in body but not in appendix"
  _assert_contains "$out" "ERROR|appendix-orphan|附录A|" "D01 in appendix but not in body"
}

test_placeholder_no_appendix() {
  _tname "placeholder_no_appendix"
  printf '## 6.3 假设\n\nReset behaviour is [RTL-inferred:R02].\n' > "$FIX/noappx.md"
  local out; out="$(bash "$DV" lint "$FIX/noappx.md" 2>&1)"
  _assert_contains "$out" "ERROR|appendix-missing|6.3|" "placeholder without any 附录 A is an ERROR"
}

test_placeholder_malformed() {
  _tname "placeholder_malformed"
  printf '## 6.3 假设\n\nBare marker [NEEDS-TEAM] and invented type [NEEDS-ARCH:A01].\n' > "$FIX/mal.md"
  local out; out="$(bash "$DV" lint "$FIX/mal.md" 2>&1)"
  _assert_contains "$out" "ERROR|placeholder-malformed|6.3|" "malformed markers are reported"
  _assert_eq 2 "$(echo "$out" | grep -c 'placeholder-malformed')" "both bare and invented types caught"
}

test_markdown_link_is_not_a_placeholder() {
  _tname "markdown_link_is_not_a_placeholder"
  printf '## 6.3 假设\n\nSee [phase3_behavior](../ramp-up/phase3_behavior.md) for detail.\n' > "$FIX/link.md"
  local out; out="$(bash "$DV" lint "$FIX/link.md" 2>&1)"
  _assert_not_contains "$out" "placeholder-malformed" "an ordinary markdown link is not scanned"
}

test_conventions_doc_lists_exactly_three_types() {
  _tname "conventions_doc_lists_exactly_three_types"
  local doc="$DV_DIR/reference/placeholder-conventions.md"
  _assert_eq 3 "$(grep -c '^| `\[NEEDS-TEAM\|^| `\[NEEDS-DESIGNER\|^| `\[RTL-inferred' "$doc")" "three marker rows in the table"
  # Search for the SHAPE of a type name, not for the three names we expect.
  # A fixed enumeration can only find what it already names, so it would stay
  # green if a fourth type were added to the engine's alternation. The leading
  # [A-Za-z] excludes the bare `NEEDS-` / `RTL-` prefixes that appear in the
  # engine's own suspicious-token regex.
  local legal; legal="$(grep -o 'NEEDS-[A-Za-z][A-Za-z-]*\|RTL-[A-Za-z][A-Za-z-]*' "$DV_DIR/dvmas_lint.awk" | sort -u | tr '\n' ' ')"
  _assert_eq "NEEDS-DESIGNER NEEDS-TEAM RTL-inferred " "$legal" "the engine names exactly the three documented types and no others"
}

# Builds a miniature skill tree under $FIX/mini and points a copy of the
# wrapper at it, so coverage can be tested independently of the real skill.
_make_mini_skill() {
  rm -rf "$FIX/mini"
  mkdir -p "$FIX/mini/reference"
  cp "$DV_DIR/dvmas_cover.awk" "$FIX/mini/" 2>/dev/null
  cp "$DV_DIR/dvmas_lint.awk" "$FIX/mini/" 2>/dev/null
  cp "$DV_DIR/dvmas.sh" "$FIX/mini/" 2>/dev/null
  cat > "$FIX/mini/reference/dv-mas-sections.md" <<'EOF'
| Sec | Req | Title | Owner |
|---|---|---|---|
| 1 | drop | 模板规则 | task3 |
| 6.2 | req | 功能列表 | task1d |
| 7.1.3 | req | 接口 Agent | task1a |
EOF
  printf 'See reference/prompt-task1a-boundary.md and reference/prompt-task1d-standalone.md\n' \
    > "$FIX/mini/SKILL.md"
  printf 'x\n' > "$FIX/mini/reference/prompt-task1a-boundary.md"
  printf 'x\n' > "$FIX/mini/reference/prompt-task1d-standalone.md"
}

test_coverage_complete() {
  _tname "coverage_complete"
  _make_mini_skill
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "SUMMARY|0 ERROR" "fully wired mini skill is clean"
  bash "$FIX/mini/dvmas.sh" coverage >/dev/null 2>&1
  _assert_eq 0 $? "clean coverage exits 0"
}

test_coverage_prompt_missing() {
  _tname "coverage_prompt_missing"
  _make_mini_skill
  rm "$FIX/mini/reference/prompt-task1a-boundary.md"
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "ERROR|prompt-missing|task1a|" "owner with no prompt file is an ERROR"
  _assert_contains "$out" "7.1.3" "the message names the orphaned section"
  _assert_contains "$out" "ERROR|prompt-dangling|" "SKILL.md still cites the deleted prompt"
  bash "$FIX/mini/dvmas.sh" coverage >/dev/null 2>&1
  _assert_eq 1 $? "missing prompt exits 1"
}

test_coverage_owner_missing() {
  _tname "coverage_owner_missing"
  _make_mini_skill
  printf '| 9 | req | 顶层验证建议 |  |\n' >> "$FIX/mini/reference/dv-mas-sections.md"
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "ERROR|owner-missing|9|" "section with no owner is an ERROR"
}

test_coverage_prompt_unreferenced() {
  _tname "coverage_prompt_unreferenced"
  _make_mini_skill
  printf 'x\n' > "$FIX/mini/reference/prompt-task9-ghost.md"
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "ERROR|prompt-unreferenced|reference/prompt-task9-ghost.md|" "orphan prompt is an ERROR"
}

test_coverage_ignores_dropped_sections() {
  _tname "coverage_ignores_dropped_sections"
  _make_mini_skill
  printf '| 1.1 | drop | 子规则 |  |\n' >> "$FIX/mini/reference/dv-mas-sections.md"
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "SUMMARY|0 ERROR" "a drop row needs no owner"
}

test_coverage_degenerate_table_fails_loud() {
  _tname "coverage_degenerate_table_fails_loud"
  _make_mini_skill
  printf 'the table was reformatted and no longer has leading pipes\n' \
    > "$FIX/mini/reference/dv-mas-sections.md"
  local out; out="$(bash "$FIX/mini/dvmas.sh" coverage 2>&1)"
  _assert_contains "$out" "ERROR|internal|-|0|section table parsed to zero rows" \
    "a table that parses to zero rows must not report a clean skill"
  bash "$FIX/mini/dvmas.sh" coverage >/dev/null 2>&1
  _assert_eq 2 $? "a degenerate section table exits 2, not 0"
}

test_real_skill_is_wired() {
  _tname "real_skill_is_wired"
  local out; out="$(bash "$DV" coverage 2>&1)"
  _assert_contains "$out" "SUMMARY|0 ERROR" "the real skill directory is fully wired"
  bash "$DV" coverage >/dev/null 2>&1
  _assert_eq 0 $? "real coverage exits 0"
}

test_skill_md_declares_main_conversation() {
  _tname "skill_md_declares_main_conversation"
  local doc="$DV_DIR/SKILL.md"
  _assert_contains "$(head -30 "$doc")" "mode: primary" \
    "the primary-agent constraint is in the first 30 lines"
}

test_upstream_skills_point_here() {
  _tname "upstream_skills_point_here"
  local tb="$DV_DIR/../designing-tb-architecture/SKILL.md"
  local vp="$DV_DIR/../verification-planning/SKILL.md"
  _assert_contains "$(cat "$tb")" "designing-verification-environment" \
    "designing-tb-architecture names the successor skill"
  _assert_contains "$(cat "$vp")" "designing-verification-environment" \
    "verification-planning names the successor skill"
  # Assert against the Sub-skill Index ROW, not the whole file. The skill name
  # and the dispatch constraint both occur in that single row, so a whole-file
  # search stays green even if the row is deleted outright, which is the one
  # thing this test exists to catch. Verified by deleting the row: the
  # file-wide form passed, this form goes red.
  local row; row="$(awk -F'|' '/^\|/ {gsub(/^[ \t]+|[ \t]+$/, "", $2); if ($2 == "DV MAS assembly") print}' "$vp")"
  _assert_contains "$row" "designing-verification-environment" \
    "verification-planning's index row names the successor skill"
  _assert_contains "$row" "standalone, dispatched separately" \
    "the index row records the dispatch constraint"
}

test_coupling_table_gates_exist() {
  _tname "coupling_table_gates_exist"
  # Extracted from the coupling table, not listed here: a row added tomorrow is
  # covered without editing this test. Each row names the task whose gate catches
  # the coupling (检查点) and the phrase that gate is written around (锚点). The
  # phrase must occur in that prompt's own Gate-Check Criteria section — scoped
  # there rather than searched file-wide, because the prose above every gate
  # already discusses the same coupling in similar words, so a whole-file search
  # would stay green after the gate itself was deleted.
  local ref="$DV_DIR/reference/uvm-structure-and-coupling.md"
  if [[ ! -f "$ref" ]]; then
    _fail_msg "the coupling reference exists" "$ref" "not found"; return
  fi
  local rows; rows="$(awk -F'|' '
    /^\|/ && $0 !~ /^\|[ \t]*-+/ {
      num=$2; where=$7; anchor=$8
      gsub(/^[ \t]+|[ \t]+$/, "", num)
      gsub(/^[ \t]+|[ \t]+$/, "", where)
      gsub(/^[ \t]+|[ \t]+$/, "", anchor)
      if (num !~ /^[0-9]+$/) next
      print num "\t" where "\t" anchor
    }' "$ref")"
  if [[ -z "$rows" ]]; then
    _fail_msg "the coupling table parses to at least one row" "one or more" "none extracted"
    return
  fi
  local n where anchor p gate
  while IFS=$'\t' read -r n where anchor; do
    p="$(ls "$DV_DIR/reference/prompt-$where-"*.md 2>/dev/null | head -1)"
    if [[ -z "$p" ]]; then
      _fail_msg "coupling $n names a task that has a prompt" \
                "reference/prompt-$where-*.md" "no such file"
      continue
    fi
    gate="$(awk '/^## Gate-Check/{f=1;next} f && /^## /{f=0} f' "$p")"
    _assert_contains "$gate" "$anchor" \
      "coupling $n is gated in $(basename "$p")"
  done <<< "$rows"
}

test_shared_references_are_cited() {
  _tname "shared_references_are_cited"
  # Every reference/*.md that is not a prompt must be named by SKILL.md or by at
  # least one prompt. A reference nothing points at is a file that drifts out of
  # agreement with the skill and is never noticed — the failure mode is that the
  # document keeps being produced, just without the knowledge the file holds.
  local f base
  for f in "$DV_DIR"/reference/*.md; do
    base="$(basename "$f")"
    [[ "$base" == prompt-* ]] && continue
    if grep -lF "$base" "$DV_DIR/SKILL.md" "$DV_DIR"/reference/prompt-*.md \
         >/dev/null 2>&1; then
      _pass_msg "$base is cited by the skill"
    else
      _fail_msg "$base is cited by the skill" "at least one citation" "none"
    fi
  done
}

test_prompt_ownership_matches_table
test_prescribed_vplan_commands_run
test_coupling_table_gates_exist
test_shared_references_are_cited
test_good_doc_is_clean
test_section_missing
test_title_mismatch
test_authorial_title_is_not_compared
test_empty_body
test_subheading_body_belongs_to_section
test_container_with_children_is_not_empty
test_appendix_row_cannot_vouch_for_itself
test_optional_absent_is_ok
test_out_of_order
test_unknown_section
test_dropped_section_present
test_missing_file
test_placeholder_closed
test_placeholder_unregistered
test_placeholder_no_appendix
test_placeholder_malformed
test_markdown_link_is_not_a_placeholder
test_conventions_doc_lists_exactly_three_types
test_coverage_complete
test_coverage_prompt_missing
test_coverage_owner_missing
test_coverage_prompt_unreferenced
test_coverage_ignores_dropped_sections
test_coverage_degenerate_table_fails_loud
test_real_skill_is_wired
test_skill_md_declares_main_conversation
test_upstream_skills_point_here
_summary
