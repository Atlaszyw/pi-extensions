#!/usr/bin/env bash
# test_dispatch.sh — guards the layer contract for the VP flow.
#
# The contract: this skill and the documents dispatch.sh generates name stages,
# vPlan columns, and reports. How a stage decomposes internally belongs to that
# stage's agent definition and doer skill. Stage 1 is the only stage that fans
# out today, and its procedure is already written in two authoritative places:
#   agents/feature-extraction.md   (injected as system prompt — always present)
#   skills/extracting-verification-features/SKILL.md   (Self-Orchestration)
# A third copy in the dispatch doc is what this file exists to prevent. That is
# not hypothetical: the copy that used to live here had already drifted, omitting
# the generate-doc-then-dispatch step the other two require.
#
# See docs/superpowers/specs/2026-07-29-ramp-up-layer-contract-design.md for the
# same contract applied to the ramp-up flow.

set -uo pipefail
VP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAIL=0; FAILED_NAMES=()

_ok()  { PASS=$((PASS+1)); }
_bad() { FAIL=$((FAIL+1)); FAILED_NAMES+=("$1"); echo "  FAIL: $1"; }

# Sub-level identifiers that must not appear above the layer they belong to.
# Word-anchored: "merge" alone is a vplan.sh subcommand and legitimate here.
INTERNALS='extraction-scout|extraction-worker|feature_groups|per-group|features_<'

t_skill_does_not_name_sub_level_internals() {
  local leak
  leak="$(grep -nE "$INTERNALS" "$VP_DIR/SKILL.md" || true)"
  if [[ -z "$leak" ]]; then _ok
  else _bad "SKILL.md names a sub-level internal: ${leak%%$'\n'*}"; fi
}

t_dispatch_docs_do_not_name_sub_level_internals() {
  local s doc out
  for s in 0 1 2 3 4 5; do
    out="$WORK/d$s.md"
    doc="$(bash "$VP_DIR/dispatch.sh" --module=m --stage="$s" \
           --spec=s.md --rtl=r.v --output="$out" 2>/dev/null || true)"
    # Non-emptiness first. A mistyped flag makes dispatch.sh exit early with empty
    # stdout, and a grep over an empty string matches nothing — the leak check
    # would then pass for the one reason proving it inspected nothing.
    if [[ -s "$out" && -n "$doc" ]]; then _ok
    else _bad "stage $s dispatch doc is empty — its leak check is vacuous"; continue; fi
    if grep -qE "$INTERNALS" <<<"$doc"; then
      _bad "stage $s dispatch doc restates a sub-level procedure"
    else _ok; fi
  done
}

t_fanout_procedure_still_exists_where_it_belongs() {
  # Deleting the third copy is only safe while the two authoritative copies are
  # intact. If both vanish, Stage 1 silently degrades to one agent reading the
  # whole module — the exact failure the fan-out exists to prevent, and one that
  # produces a plausible-looking vPlan rather than an error.
  local agent="$VP_DIR/../../agents/feature-extraction.md"
  local doer="$VP_DIR/../extracting-verification-features/SKILL.md"
  if [[ -f "$agent" ]] && grep -qE 'extraction-scout' "$agent"; then _ok
  else _bad "agents/feature-extraction.md no longer carries the fan-out procedure"; fi
  if [[ -f "$doer" ]] && grep -qiE 'self-orchestration' "$doer"; then _ok
  else _bad "extracting-verification-features lost its Self-Orchestration section"; fi
}

t_every_dispatched_stage_names_its_doer_skill() {
  # A dispatch doc whose skill name is empty tells the subagent to "Load skill ****".
  # dispatch.sh exits 0 and writes a plausible-looking document, so this fails
  # silently — the subagent proceeds on whatever its agent definition happens to
  # carry. Stages 0, 5d and 7 are run by the orchestrator itself and are excluded.
  #
  local s doc name
  for s in 1 2 3 4 5 6; do
    doc="$(bash "$VP_DIR/dispatch.sh" --module=m --stage="$s" --spec=s.md --rtl=r.v \
           --output="$WORK/n$s.md" 2>/dev/null || true)"
    name="$(grep -m1 -oE 'Load skill \*\*[^*]*\*\*' <<<"$doc" | sed 's/Load skill \*\*//; s/\*\*//')"
    if [[ -n "$name" ]]; then _ok
    else _bad "stage $s dispatch doc names no doer skill (Load skill ****)"; fi
  done

  # Stages 0 and 7 are the mirror case: the orchestrator runs them, so their docs
  # must NOT read as a subagent brief. Stage 7 had no branch and fell through to
  # the subagent template, producing a dispatch document for something never
  # dispatched — the same defect as stage 6, pointing the other way.
  for s in 0 7; do
    doc="$(bash "$VP_DIR/dispatch.sh" --module=m --stage="$s" --spec=s.md --rtl=r.v \
           --output="$WORK/o$s.md" 2>/dev/null || true)"
    if [[ -n "$doc" ]] && ! grep -q 'Load skill' <<<"$doc"; then _ok
    else _bad "stage $s is orchestrator-run but its doc briefs a subagent"; fi
  done
}

t_documented_gate_commands_actually_parse() {
  # Every value-taking vplan.sh flag is --name=value; the space form exits 2 with
  # "unknown flag". Three of the six gate commands were documented with spaces and
  # had therefore never run — and the tool's own success message printed the space
  # form, which is where the docs copied it from.
  #
  # Run the commands EXTRACTED FROM THE DOCS, never a restatement of them: a
  # hand-written copy here would drift the same way, and would pass while the docs
  # stayed broken. All six are covered, not the three that happened to be easy.
  local vt="$VP_DIR/../vplan-tools/vplan.sh"
  local csv="$WORK/gate.csv"
  bash "$vt" init "$csv" >/dev/null 2>&1
  if [[ -s "$csv" ]]; then _ok; else _bad "could not init a vPlan to test gate commands"; return; fi
  # `query --since=` needs a snapshot to diff against, so make one first.
  bash "$vt" snapshot "$csv" --tag=prev >/dev/null 2>&1

  local doc cmd n=0
  for doc in "$VP_DIR/SKILL.md" "$VP_DIR/reference/gate-criteria.md"; do
    while read -r cmd; do
      [[ -z "$cmd" ]] && continue
      n=$((n+1))
      cmd="${cmd//<csv>/$csv}"
      cmd="${cmd//--stage=N/--stage=2}"
      cmd="${cmd//--since=<previous tag>/--since=prev}"
      cmd="${cmd//--tag=stage<N>/--tag=stage2}"
      cmd="${cmd//\$VT/$VP_DIR/../vplan-tools}"
      if bash -c "$cmd" >/dev/null 2>&1; then _ok
      else _bad "$(basename "$doc") documents a gate command that fails: $cmd"; fi
    done < <(grep -oE 'bash \$VT/vplan\.sh (validate|stage-columns|query|stats|snapshot) <csv>[^`]*' "$doc" | sort -u)
  done
  # Guard the guard: if the extraction regex stops matching, every assertion above
  # silently disappears and the test reports success for having checked nothing.
  if [[ "$n" -ge 8 ]]; then _ok
  else _bad "extracted only $n gate commands from the docs (want >= 8); the regex has drifted"; fi
}

t_stage1_gates_only_on_deliverables() {
  local done_block
  done_block="$(bash "$VP_DIR/dispatch.sh" --module=m --stage=1 --spec=s.md --rtl=r.v \
                --output="$WORK/g1.md" 2>/dev/null | awk '/^## Done When/,0')"
  if [[ -n "$done_block" ]]; then _ok
  else _bad "stage 1 dispatch doc has no Done When block"; return; fi
  if grep -qE "$INTERNALS" <<<"$done_block"; then
    _bad "stage 1 gates on a file the subagent invented"
  else _ok; fi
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
  for n in "${FAILED_NAMES[@]}"; do echo "  - $n"; done
  exit 1
fi
