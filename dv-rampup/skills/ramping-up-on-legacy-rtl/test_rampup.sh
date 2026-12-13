#!/usr/bin/env bash
# test_rampup.sh — test suite for rampup.csh / rampup_lint.awk and for the
# skill's own wiring.
#
# Every fixture below is fictional. None of it is copied from a real analysed
# module: a suite whose fixtures are last run's output stops testing the lint
# and starts testing that last run did not change.

set -u
RU_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PASS=0; FAIL=0; FAILED_NAMES=()

_ok()   { PASS=$((PASS+1)); }
_bad()  { FAIL=$((FAIL+1)); FAILED_NAMES+=("$1"); echo "  FAIL: $1"; }

assert_eq() {  # want got name
  if [[ "$1" == "$2" ]]; then _ok; else _bad "$3 (want '$1', got '$2')"; fi
}
assert_has() { # haystack needle name
  if grep -qF -- "$2" <<<"$1"; then _ok; else _bad "$3 (missing '$2')"; fi
}
assert_lacks() {
  if grep -qF -- "$2" <<<"$1"; then _bad "$3 (unexpectedly found '$2')"; else _ok; fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

lint() { tcsh "$RU_DIR/rampup.csh" lint "$1" 2>&1; }
lint_rc() { tcsh "$RU_DIR/rampup.csh" lint "$1" >/dev/null 2>&1; echo $?; }

# ---------------------------------------------------------------- fixtures

# A valid four-phase set. Callers override individual files afterwards.
mk_chain() {
  local d="$1"; mkdir -p "$d"

  cat >"$d/phase1_topology.md" <<'EOF'
# Structural Topology: foo_arb

## 1. Port Inventory
| Port | Dir | Width |
|---|---|---|
| `req_v_i` | in | 4 |

## 5. FSM State Register Catalog
| Register | Reset | Location |
|---|---|---|
| `state_r` | IDLE | foo_arb.sv:40 |
EOF

  cat >"$d/phase2_patterns.md" <<'EOF'
# Pattern Classification: foo_arb

## 5. Flow Control Classification
| ID | Pattern | Classification | Behavior Confirmation |
|---|---|---|---|
| P5-1 | `rx_credit` backpressure | Credit-Based `[PRELIMINARY]` | [PENDING Phase 3] |
| P5-2 | `tx_stall` backpressure | Busy-Gated `[PRELIMINARY]` | [PENDING Phase 3] |

## 10. Error Handling Classification
| ID | Pattern | Classification | Behavior Confirmation |
|---|---|---|---|
| P10-1 | error output sticky | Sticky `[PRELIMINARY]` | [PENDING Phase 3] |

## 14. Suspected Defects
| ID | Defect | Behavior Confirmation |
|---|---|---|
| P14-1 | `depth_p` dual-use | [PENDING Phase 3] |

PRELIMINARY-INDEX: P5-1,P5-2,P10-1,P14-1
EOF

  cat >"$d/phase3a_flows.md" <<'EOF'
# Flow Discovery: foo_arb

## Flow Inventory

| # | Flow Name | Entry Condition | FSM States | Output Port Group | Category | PRELIMINARY Targets |
|---|---|---|---|---|---|---|
| 1 | reset sweep | `reset_i` | RESET → IDLE | none | Initialization | P14-1 |
| 2 | grant a request | `req_v_i` | IDLE → GRANT → IDLE | `gnt_o` | Primary | P5-1, P5-2 |
| 3 | illegal command | `cmd_i` unrecognised | IDLE → IDLE | none | Corner | P10-1 |

## RTL Regions Per Flow

A second numbered table below the inventory. The flow count must not include
these rows — the count drives how many agents get dispatched.

| # | Flow | File | Lines |
|---|---|---|---|
| 1 | reset sweep | foo_arb.sv | 30-45 |
| 2 | grant a request | foo_arb.sv | 50-88 |
| 3 | illegal command | foo_arb.sv | 90-95 |
EOF

  local i
  for i in 1 2 3; do
    cat >"$d/phase3b_trace_flow$i.md" <<EOF
# Trace: flow $i

Entry point: foo_arb.sv:40. Exit point: foo_arb.sv:88.
Latency 3 cycles. Throughput one per 3 cycles.
Objective: show what flow $i does. Key result: it completes.
EOF
  done

  cat >"$d/phase3_behavior.md" <<'EOF'
# Behavioral Analysis: foo_arb

## 1. Primary Data Flows
Flow 1 grants a request. Return to ready when `busy_o` drops.

## 4. Backpressure Mechanism
Credit-based, drains at foo_arb.sv:210.

## 5. Handshake Protocols
valid-only on the request side.

## 6. Module Role
Arbiter, secondary role none.

## 8. Pattern Back-Annotation
| ID | Phase 2 Classification | State | Behavioral Evidence | Refinement |
|---|---|---|---|---|
| P5-1 | Credit-Based | DEFINITE | Credit decrements at foo_arb.sv:210; Flow 1 | — |
| P5-2 | Busy-Gated | REFINED | Gate is FIFO occupancy (foo_arb.sv:88); Flow 2 | §8.2 row 1 |
| P10-1 | sticky | REJECTED | Cleared every cycle at foo_arb.sv:145; Flow 3 | §8.2 row 2 |
| P14-1 | `depth_p` dual-use | NEEDS-HUMAN | No flow reaches the second use | — |

BACKANNO-INDEX: P5-1=DEFINITE,P5-2=REFINED,P10-1=REJECTED,P14-1=NEEDS-HUMAN
DISCOVERED-INDEX: D1
EOF

  cat >"$d/phase4_audit.md" <<'EOF'
# Completeness Audit: foo_arb

## Pass 1: Signal Completeness
[PASS] every port accounted for.

## 5. Preliminary Feature List

| # | Name | Origin | Spec status | Risk | Corner cases | Verification sketch |
|---|---|---|---|---|---|---|
| 1 | Grant is one-hot | Pass1 | NO-SPEC | HIGH — blast radius is the whole fabric | all requests asserted, NUM_PORTS=1 | Formal one-hot assertion |
| 2 | Credit never underflows | Pass2 | NO-SPEC | MEDIUM | credit==0 with request | Constrained-random credit sweep |
| 3 | Debug port has no effect | Pass4 | NO-SPEC | LOW | n/a | Directed toggle, compare outputs |

**Total: 3 features, 1 HIGH / 1 MEDIUM / 1 LOW**

BACKANNO-GAP: none
EOF
}

# ------------------------------------------------------------------- tests

t_valid_chain_is_clean() {
  local d="$WORK/valid"; mk_chain "$d"
  local out; out="$(lint "$d")"
  assert_eq "0" "$(lint_rc "$d")" "a valid chain exits 0"
  assert_lacks "$out" "ERROR" "a valid chain reports no ERROR"
}

t_missing_prelim_index() {
  local d="$WORK/nopi"; mk_chain "$d"
  grep -v '^PRELIMINARY-INDEX:' "$d/phase2_patterns.md" >"$d/t" && mv "$d/t" "$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|index-missing" "a missing PRELIMINARY-INDEX is an ERROR"
}

t_empty_prelim_index_fails() {
  # The anti-vacuity rule: an empty set passes every downstream check silently.
  local d="$WORK/emptypi"; mk_chain "$d"
  sed -i 's/^PRELIMINARY-INDEX:.*/PRELIMINARY-INDEX: none/' "$d/phase2_patterns.md"
  sed -i 's/^BACKANNO-INDEX:.*/BACKANNO-INDEX: none/' "$d/phase3_behavior.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|index-empty" "an empty PRELIMINARY-INDEX is an ERROR, not a clean run"
  assert_eq "1" "$(lint_rc "$d")" "an empty PRELIMINARY-INDEX exits 1"
}

t_malformed_id() {
  local d="$WORK/badid"; mk_chain "$d"
  sed -i 's/^PRELIMINARY-INDEX:.*/PRELIMINARY-INDEX: 5-1,P5-2,P10-1,P14-1/' "$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|id-malformed" "a bare 5-1 without the P prefix is an ERROR"
}

t_duplicate_id() {
  local d="$WORK/dupid"; mk_chain "$d"
  sed -i 's/^PRELIMINARY-INDEX:.*/PRELIMINARY-INDEX: P5-1,P5-1,P10-1,P14-1/' "$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|id-duplicate" "a repeated ID in one index is an ERROR"
}

t_backanno_gap() {
  local d="$WORK/gap"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/BACKANNO-INDEX: P5-1=DEFINITE,P5-2=REFINED,P10-1=REJECTED/' "$d/phase3_behavior.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|backanno-gap" "an unresolved PRELIMINARY item is an ERROR"
  assert_has "$out" "P14-1" "the gap names the dropped ID"
}

t_backanno_orphan() {
  local d="$WORK/orphan"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/&,P99-9=DEFINITE/' "$d/phase3_behavior.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|backanno-orphan" "resolving an ID Phase 2 never raised is an ERROR"
  assert_has "$out" "P99-9" "the orphan names the ID"
}

t_illegal_state() {
  local d="$WORK/state"; mk_chain "$d"
  sed -i 's/P5-1=DEFINITE/P5-1=CONFIRMED/' "$d/phase3_behavior.md"
  assert_has "$(lint "$d")" "ERROR|state-illegal" "CONFIRMED is not a legal state"
}

t_compound_state_rejected() {
  # The exact drift that produced 61 DEFINITE and 2 CONFIRMED in a real run.
  local d="$WORK/compound"; mk_chain "$d"
  sed -i 's/P5-1=DEFINITE/P5-1=CONFIRMED → DEFINITE/' "$d/phase3_behavior.md"
  assert_has "$(lint "$d")" "ERROR|state-illegal" "a compound state is an ERROR"
}

t_all_definite_warns() {
  local d="$WORK/uniform"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/BACKANNO-INDEX: P5-1=DEFINITE,P5-2=DEFINITE,P10-1=DEFINITE,P14-1=DEFINITE/' "$d/phase3_behavior.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "WARN|state-uniform" "an all-DEFINITE back-annotation warns"
  assert_eq "0" "$(lint_rc "$d")" "the all-DEFINITE warning does not fail the run"
}

t_d_id_in_backanno() {
  local d="$WORK/dinb"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/&,D3=DEFINITE/' "$d/phase3_behavior.md"
  assert_has "$(lint "$d")" "ERROR|id-malformed" "a D ID in BACKANNO-INDEX is an ERROR"
}

t_p_id_in_discovered() {
  local d="$WORK/pind"; mk_chain "$d"
  sed -i 's/^DISCOVERED-INDEX:.*/DISCOVERED-INDEX: D1,P5-1/' "$d/phase3_behavior.md"
  assert_has "$(lint "$d")" "ERROR|id-malformed" "a P ID in DISCOVERED-INDEX is an ERROR"
}

t_gap_under_reported() {
  local d="$WORK/gapunder"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/BACKANNO-INDEX: P5-1=DEFINITE,P5-2=REFINED,P10-1=REJECTED/' "$d/phase3_behavior.md"
  # Phase 3 dropped P14-1 but Phase 4 claims a clean closure.
  assert_has "$(lint "$d")" "ERROR|gap-mismatch" "a BACKANNO-GAP of none against a real gap is an ERROR"
}

t_gap_over_reported() {
  local d="$WORK/gapover"; mk_chain "$d"
  sed -i 's/^BACKANNO-GAP:.*/BACKANNO-GAP: P5-1/' "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|gap-mismatch" "claiming a resolved ID is unresolved is an ERROR"
}

t_gap_order_insensitive() {
  # A set difference has no order; Phase 4 must not fail for listing it differently.
  local d="$WORK/gaporder"; mk_chain "$d"
  sed -i 's/^BACKANNO-INDEX:.*/BACKANNO-INDEX: P5-1=DEFINITE/' "$d/phase3_behavior.md"
  sed -i 's/^BACKANNO-GAP:.*/BACKANNO-GAP: P14-1,P10-1,P5-2/' "$d/phase4_audit.md"
  assert_lacks "$(lint "$d")" "gap-mismatch" "the gap is compared as a set, not as a string"
}

t_feature_total_mismatch() {
  local d="$WORK/fcount"; mk_chain "$d"
  sed -i 's/^\*\*Total:.*/**Total: 9 features, 1 HIGH \/ 1 MEDIUM \/ 1 LOW**/' "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|feature-count" "a stated total that misses the row count is an ERROR"
}

t_feature_risk_mismatch() {
  local d="$WORK/frisk"; mk_chain "$d"
  sed -i 's/^\*\*Total:.*/**Total: 3 features, 2 HIGH \/ 1 MEDIUM \/ 0 LOW**/' "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|feature-risk" "a stated risk split that misses the rows is an ERROR"
}

t_feature_risk_sum() {
  local d="$WORK/fsum"; mk_chain "$d"
  sed -i 's/^\*\*Total:.*/**Total: 3 features, 1 HIGH \/ 1 MEDIUM \/ 9 LOW**/' "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|feature-count" "a risk split that does not sum to the total is an ERROR"
}

t_high_row_with_empty_cell() {
  local d="$WORK/fblank"; mk_chain "$d"
  sed -i 's#| 1 | Grant is one-hot | Pass1 | NO-SPEC | HIGH — blast radius is the whole fabric | all requests asserted, NUM_PORTS=1 | Formal one-hot assertion |#| 1 | Grant is one-hot | Pass1 | NO-SPEC | HIGH | | Formal one-hot assertion |#' "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|feature-incomplete" "a HIGH row with an empty cell is an ERROR"
}

t_risk_cell_may_carry_a_reason() {
  # The valid fixture's HIGH cell is "HIGH — blast radius is the whole fabric".
  local d="$WORK/freason"; mk_chain "$d"
  assert_lacks "$(lint "$d")" "feature-risk" "a risk cell may state the level then its reason"
}

t_empty_feature_table() {
  local d="$WORK/fempty"; mk_chain "$d"
  grep -v '^| [0-9] |' "$d/phase4_audit.md" >"$d/t" && mv "$d/t" "$d/phase4_audit.md"
  assert_has "$(lint "$d")" "ERROR|feature-empty" "a feature list with no rows is an ERROR"
}

t_phase1_missing_fsm_section() {
  local d="$WORK/nofsm"; mk_chain "$d"
  sed -i 's/^## 5\. FSM State Register Catalog/## 5. Registers/' "$d/phase1_topology.md"
  assert_has "$(lint "$d")" "ERROR|section-missing" "phase 1 without an FSM register catalogue is an ERROR"
}

t_phase3_missing_numbered_section() {
  local d="$WORK/nosec"; mk_chain "$d"
  sed -i 's/^## 4\. Backpressure Mechanism/## Backpressure Mechanism/' "$d/phase3_behavior.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|section-missing" "phase 3 missing a numbered section is an ERROR"
  assert_has "$out" "section 4" "the message names which section"
}

t_index_spacing() {
  local d="$WORK/space"; mk_chain "$d"
  sed -i 's/^PRELIMINARY-INDEX: /PRELIMINARY-INDEX:/' "$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|index-malformed" "a missing space after the colon is an ERROR"
}

t_duplicate_index_line() {
  local d="$WORK/dupline"; mk_chain "$d"
  echo "PRELIMINARY-INDEX: P5-1" >>"$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|index-malformed" "two PRELIMINARY-INDEX lines is an ERROR"
}

t_partial_run_checks_only_what_exists() {
  # The lint sits in every gate, so Phase 2 alone must not be failed for the
  # absence of Phase 3.
  local d="$WORK/partial"; mkdir -p "$d"
  mk_chain "$WORK/src"
  cp "$WORK/src/phase1_topology.md" "$WORK/src/phase2_patterns.md" "$d/"
  local out; out="$(lint "$d")"
  assert_lacks "$out" "BACKANNO-INDEX" "a phase-2-only run is not failed for Phase 3's index"
  assert_lacks "$out" "feature-empty" "a phase-2-only run is not failed for Phase 4's feature list"
  assert_eq "0" "$(lint_rc "$d")" "a valid phase-2-only run exits 0"
}

t_partial_run_still_checks_phase2() {
  local d="$WORK/partial2"; mkdir -p "$d"
  mk_chain "$WORK/src2"
  cp "$WORK/src2/phase2_patterns.md" "$d/"
  sed -i 's/^PRELIMINARY-INDEX:.*/PRELIMINARY-INDEX: none/' "$d/phase2_patterns.md"
  assert_has "$(lint "$d")" "ERROR|index-empty" "a phase-2-only run still checks Phase 2"
}

t_exit_codes() {
  local d="$WORK/valid"
  assert_eq "2" "$(lint_rc "$WORK/does-not-exist")" "a missing target exits 2"
  assert_eq "0" "$(tcsh "$RU_DIR/rampup.csh" >/dev/null 2>&1; echo $?)" "usage exits 0"
  assert_eq "2" "$(tcsh "$RU_DIR/rampup.csh" bogus >/dev/null 2>&1; echo $?)" "an unknown subcommand exits 2"
}

t_empty_dir_is_io_error() {
  local d="$WORK/emptydir"; mkdir -p "$d"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|io" "a directory with no phase files is an IO error"
  assert_eq "2" "$(lint_rc "$d")" "a directory with no phase files exits 2"
}

t_one_trace_per_discovered_flow() {
  local d="$WORK/flowok"; mk_chain "$d"
  assert_lacks "$(lint "$d")" "flow-untraced" "three flows and three traces is clean"
}

t_dropped_flow_is_caught() {
  # The hole this check exists for: 3a discovered it, the dispatch missed it,
  # and Phase 3b's own gate only ever asked about the agents that were sent.
  local d="$WORK/flowdrop"; mk_chain "$d"
  rm "$d/phase3b_trace_flow3.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|flow-untraced" "a discovered flow with no trace is an ERROR"
  assert_has "$out" "3 flows but 2 trace" "the message names both counts"
}

t_extra_trace_is_caught() {
  local d="$WORK/flowextra"; mk_chain "$d"
  cp "$d/phase3b_trace_flow1.md" "$d/phase3b_trace_flow9.md"
  assert_has "$(lint "$d")" "ERROR|flow-untraced" "a trace with no matching flow is an ERROR"
}

t_traces_without_inventory() {
  local d="$WORK/noinv"; mk_chain "$d"
  rm "$d/phase3a_flows.md"
  assert_has "$(lint "$d")" "ERROR|flow-untraced" "traces with no flow inventory is an ERROR"
}

t_inventory_without_traces_is_fine() {
  # Phase 3a has run and Phase 3b has not. That is a normal moment in the chain.
  local d="$WORK/noyet"; mk_chain "$d"
  rm "$d"/phase3b_trace_*.md
  assert_lacks "$(lint "$d")" "flow-untraced" "3a done and 3b not yet started is not an error"
}

t_single_flow_fails() {
  local d="$WORK/oneflow"; mk_chain "$d"
  grep -v '^| [23] |' "$d/phase3a_flows.md" >"$d/t" && mv "$d/t" "$d/phase3a_flows.md"
  rm "$d/phase3b_trace_flow2.md" "$d/phase3b_trace_flow3.md"
  local out; out="$(lint "$d")"
  assert_has "$out" "ERROR|flow-count" "a single discovered flow is an ERROR"
}

t_empty_inventory_fails() {
  local d="$WORK/noflow"; mk_chain "$d"
  grep -v '^| [0-9] |' "$d/phase3a_flows.md" >"$d/t" && mv "$d/t" "$d/phase3a_flows.md"
  rm "$d"/phase3b_trace_*.md
  assert_has "$(lint "$d")" "ERROR|flow-count" "an inventory with no rows is an ERROR"
}

t_too_many_flows_warns_only() {
  # Above 7 is a judgement call, not a structural impossibility: a genuinely
  # complex module may have eight. Warn, do not fail.
  local d="$WORK/manyflow"; mk_chain "$d"
  local i
  for i in 4 5 6 7 8; do
    sed -i "/^| 3 |/a | $i | extra flow $i | \`x\` | IDLE | none | Secondary | — |" "$d/phase3a_flows.md"
    cp "$d/phase3b_trace_flow1.md" "$d/phase3b_trace_flow$i.md"
  done
  local out; out="$(lint "$d")"
  assert_has "$out" "WARN|flow-count-high" "more than 7 flows warns"
  assert_lacks "$out" "ERROR|flow-count" "more than 7 flows does not fail"
}

# ------------------------------------------------- the skill's own wiring

t_states_match_the_vocabulary() {
  # Extract the four states from the vocabulary file's Part C table, then check
  # the prompt that must emit them lists exactly those. Derived, not enumerated:
  # renaming a state in the vocabulary makes this test demand the new name.
  local vocab="$RU_DIR/reference/annotation-vocabulary.md"
  local states
  states="$(awk '/^## Part C/{f=1;next} f && /^## /{f=0} f && /^\| `[A-Z]/{
      s=$0; sub(/^\| *`/,"",s); sub(/`.*$/,"",s); print s
    }' "$vocab")"
  local n; n="$(wc -l <<<"$states")"
  assert_eq "4" "$n" "Part C defines exactly four resolution states"
  local p3c="$RU_DIR/reference/prompt-phase3c-aggregate.md"
  local st
  while read -r st; do
    [[ -z "$st" ]] && continue
    assert_has "$(cat "$p3c")" "$st" "phase3c prompt names the state $st"
  done <<<"$states"
  # And the states the lint accepts are the same set.
  while read -r st; do
    [[ -z "$st" ]] && continue
    assert_has "$(cat "$RU_DIR/rampup_lint.awk")" "\"$st\"" "the lint accepts the state $st"
  done <<<"$states"
}

t_retired_vocabulary_is_gone() {
  # CONFIRMED and REFUTED are the two names this skill used to carry. Prose
  # forbidding them is fine and wanted — what must not happen is either name
  # appearing in a *table row* or an *index line*, because those are what a
  # subagent copies. That is the exact mechanism that produced 61 DEFINITE and 2
  # CONFIRMED in a real run: the state list said CONFIRMED, one example row said
  # "✅ CONFIRMED → DEFINITE", and the example won.
  local f base bad
  for f in "$RU_DIR"/reference/prompt-*.md "$RU_DIR/reference/annotation-vocabulary.md"; do
    base="$(basename "$f")"
    bad="$(grep -nE '^\||^(BACKANNO-INDEX|PRELIMINARY-INDEX|DISCOVERED-INDEX):' "$f" \
           | grep -E '\b(CONFIRMED|REFUTED)\b')"
    if [[ -n "$bad" ]]; then
      _bad "$base uses a retired state name in an example: ${bad%%$'\n'*}"
    else _ok; fi
  done
}

t_lint_has_an_execution_moment() {
  # A rule with no numbered step that runs it is a rule that never runs — so
  # check the numbered steps, not the file. SKILL.md names rampup.csh in three
  # other places (the shared-reference table, the per-phase gates, the closing
  # checks), and a file-wide search stays green after the dispatch protocol
  # itself stops invoking it. Deleting the "run LINT" markers from the steps
  # while leaving those three mentions is exactly the regression this catches.
  local steps
  steps="$(awk '/^```/{f=!f; next} f' "$RU_DIR/SKILL.md" | awk '/Dispatch Phase 1/,/DONE/')"
  assert_has "$steps" "run LINT" "the numbered dispatch steps invoke the lint"
  # Five gate steps must run it: 2, 4, 8, 10, 12. The number is not arbitrary —
  # each of those is the first moment some check becomes possible, and the last
  # moment it is still cheap to fix:
  #   2  phase 1's FSM catalogue          4  phase 2's index, before anything builds on it
  #   8  one trace per discovered flow    10 the phase2/phase3 closure
  #   12 the feature table's arithmetic
  # Step 8 matters most: flow-untraced is only meaningful between 3b and 3c. Run
  # it later and 3c has already aggregated the traces that happen to exist, with
  # nothing recording that a sixth was expected.
  local n; n="$(grep -c 'run LINT' <<<"$steps")"
  if [[ "$n" -ge 5 ]]; then _ok; else _bad "only $n gate steps run the lint (want >= 5: steps 2, 4, 8, 10, 12)"; fi
  assert_has "$(cat "$RU_DIR/SKILL.md")" "rampup.csh lint" "SKILL.md spells out the lint command"
}

t_shared_references_are_cited() {
  # Every non-prompt reference must be named by SKILL.md or by a prompt,
  # otherwise it is a file no subagent is ever told to open.
  local f base
  for f in "$RU_DIR"/reference/*.md; do
    base="$(basename "$f")"
    [[ "$base" == prompt-* ]] && continue
    if grep -lF "$base" "$RU_DIR/SKILL.md" "$RU_DIR"/reference/prompt-*.md >/dev/null 2>&1; then
      _ok
    else
      _bad "reference/$base is cited by nothing"
    fi
  done
}

t_index_prefixes_agree() {
  # Each prefix the lint matches must be documented in the vocabulary, and each
  # one the vocabulary defines must be matched by the lint.
  local vocab="$RU_DIR/reference/annotation-vocabulary.md"
  local awkf="$RU_DIR/rampup_lint.awk"
  local p
  for p in PRELIMINARY-INDEX BACKANNO-INDEX DISCOVERED-INDEX BACKANNO-GAP; do
    assert_has "$(cat "$vocab")" "$p:" "vocabulary defines $p"
    assert_has "$(cat "$awkf")" "/^$p:/" "the lint matches $p"
  done
}

t_no_pyslang_left() {
  # pyslang is installed nowhere this plugin runs; the phases use rtlq (slang CLI) instead.
  local hits
  hits="$(grep -rln 'pyslang' "$RU_DIR/../.." --include='*.md' 2>/dev/null)"
  assert_eq "" "$hits" "no dv-rampup document mentions pyslang"
}

rtlq_dir() {
  # rtlq lives in the dv-tools package: the repository's, else the one whose bin/ is on PATH
  local d
  d="$(cd "$(readlink -f "$RU_DIR")/../../../dv-tools/fsdb-tool" 2>/dev/null && pwd)"
  if [[ -z "$d" ]] && command -v rtlq >/dev/null 2>&1; then
    d="$(cd "$(dirname "$(readlink -f "$(command -v rtlq)")")/../fsdb-tool" && pwd)"
  fi
  echo "$d"
}

t_rtlq_usage_names_real_commands() {
  # Every '$RQ <cmd>' in rtlq-usage.md must be a command the bundled rtlq has.
  local doc="$RU_DIR/reference/rtlq-usage.md"
  [[ -f "$doc" ]] || { _bad "reference/rtlq-usage.md exists"; return; }
  local cmds known c
  cmds="$(grep -oE '\$RQ [a-z]+' "$doc" | awk '{print $2}' | sort -u)"
  known="$(cd "$(rtlq_dir)" && python3 -c 'import rtlq; print("\n".join(rtlq.USAGE))')"
  assert_has "$cmds" "depends" "rtlq-usage.md shows the dependency check"
  while read -r c; do
    [[ -z "$c" ]] && continue
    if grep -qx -- "$c" <<<"$known"; then _ok; else _bad "rtlq-usage.md uses unknown rtlq command '$c'"; fi
  done <<<"$cmds"
}

t_rtlq_bundle_runs() {
  # rtlq from dv-tools runs (the phases call it as `rtlq`).
  local rc d
  d="$(rtlq_dir)"
  [[ -n "$d" ]] || { _bad "rtlq found (dv-tools beside the repository or rtlq on PATH)"; return; }
  python3 "$d/rtlq.py" >/dev/null 2>&1; rc=$?
  assert_eq "1" "$rc" "rtlq without arguments is a usage error (exit 1), not an import failure"
  local f="$WORK/rq_t.sv"
  printf 'module rq_t(input logic clk, input logic v, output logic r);\n  assign r = v;\nendmodule\n' >"$f"
  if command -v slang >/dev/null 2>&1 || [[ -x "$HOME/.local/bin/slang" ]] || [[ -n "${FSDBQ_SLANG:-}" ]]; then
    assert_has "$(python3 "$d/rtlq.py" depends rq_t.r rq_t.v "$f" 2>&1)" "assign r = v" \
      "rtlq depends finds a combinational path"
  fi
}

# ---------------------------------------------------------------- driver

for t in $(declare -F | awk '{print $3}' | grep '^t_'); do
  "$t"
done

echo
echo "----------------------------------------"
if [[ $FAIL -eq 0 ]]; then
  echo "PASS: $PASS assertions, 0 failures"
  exit 0
else
  echo "FAIL: $FAIL of $((PASS+FAIL)) assertions"
  printf '  - %s\n' "${FAILED_NAMES[@]}"
  exit 1
fi
