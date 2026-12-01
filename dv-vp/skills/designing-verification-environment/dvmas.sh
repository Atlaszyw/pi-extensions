#!/usr/bin/env bash
# dvmas.sh — thin bash wrapper for the DV MAS checks. All logic lives in awk.

DV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SECTIONS="$DV_DIR/reference/dv-mas-sections.md"

if [[ $# -eq 0 ]]; then
  cat <<'EOF'
Usage: bash dvmas.sh <subcommand> [args...]

  lint <dv_mas.md>   check section presence, titles, bodies, order and
                     placeholder closure. Exit 0 clean, 1 has ERRORs,
                     2 usage or IO failure.
  coverage           check that every template section names an owning
                     task, every owner has a reference/prompt-<owner>-*.md,
                     and SKILL.md and reference/ agree on which prompts exist.
  dispatch           generate dispatch documents for DV MAS agents

Dispatch usage:
  bash dvmas.sh dispatch --module=<name> (--target=<agent>) [--output=...]

  Targets:
    mas-interface-contracts    Task 0: extract interface contracts
    mas-boundary               Task 1a: boundary layer
    mas-checking               Task 1b: checking layer
    mas-stimulus               Task 1c: stimulus layer
    mas-standalone             Task 1d: standalone chapters
    mas-convergence            Task 2: convergence layer
    mas-assembly               Task 3: final assembly

Issue format: SEV|CATEGORY|SECTION|LINE|MESSAGE
Categories:   section-missing section-title-mismatch section-empty
              section-order section-unknown section-not-dropped
              placeholder-malformed placeholder-unregistered
              appendix-orphan appendix-missing
              owner-missing prompt-missing prompt-unreferenced prompt-dangling
              internal (the lint could not start) io (an input is unreadable)
EOF
  exit 0
fi

_cmd="$1"
shift

case "$_cmd" in
  lint)
    if [[ $# -lt 1 ]]; then
      echo "Usage: bash dvmas.sh lint <dv_mas.md>"
      exit 2
    fi
    if [[ ! -f "$1" ]]; then
      echo "ERROR|io|-|0|file not found: $1"
      exit 2
    fi
    if [[ ! -f "$SECTIONS" ]]; then
      echo "ERROR|io|-|0|section table not found: $SECTIONS"
      exit 2
    fi
    awk -v sections="$SECTIONS" -f "$DV_DIR/dvmas_lint.awk" "$1"
    exit $?
    ;;
  coverage)
    if [[ ! -f "$SECTIONS" ]]; then
      echo "ERROR|io|-|0|section table not found: $SECTIONS"
      exit 2
    fi
    SKILL_MD="$DV_DIR/SKILL.md"
    [[ ! -f "$SKILL_MD" ]] && SKILL_MD=/dev/null
    awk -v skilldir="$DV_DIR" -f "$DV_DIR/dvmas_cover.awk" "$SECTIONS" "$SKILL_MD"
    exit $?
    ;;

  dispatch)
    MODULE=""; TARGET=""; OUT=""

    while [[ $# -gt 0 ]]; do
      case "$1" in
        --module=*) MODULE="${1#--module=}" ;;
        --target=*) TARGET="${1#--target=}" ;;
        --output=*) OUT="${1#--output=}" ;;
        *) echo "ERROR: unknown flag: $1" >&2; exit 2 ;;
      esac
      shift
    done

    [[ -z "$MODULE" ]] && { echo "ERROR: --module is required" >&2; exit 2; }
    [[ -z "$TARGET" ]] && { echo "ERROR: --target is required" >&2; exit 2; }

    DOC_DIR="docs/dv-mas/$MODULE"
    DISPATCH_DIR="$DOC_DIR/_dispatch"
    WORK_DIR="$DOC_DIR/_work"
    RAMPUP_DIR="docs/ramp-up/$MODULE"
    VERIF_DIR="docs/verif/$MODULE"

    declare -A TASK_INFO=()
    TASK_INFO[mas-interface-contracts]="0|prompt-task0-interface-contracts|_work/00_interface_contracts|${RAMPUP_DIR}/phase1_topology.md ${RAMPUP_DIR}/phase3_behavior.md §5 §6|interface contract extraction per port group"
    TASK_INFO[mas-boundary]="1a|prompt-task1a-boundary|_work/1a_boundary|${WORK_DIR}/00_interface_contracts.md ${VERIF_DIR}/stage4_tb_architecture.md|boundary layer — VIP, interface agents"
    TASK_INFO[mas-checking]="1b|prompt-task1b-checking|_work/1b_checking|${WORK_DIR}/00_interface_contracts.md ${VERIF_DIR}/stage4_tb_architecture.md ${VERIF_DIR}/vplan.db|checking layer — assertions, scoreboard, FCOV"
    TASK_INFO[mas-stimulus]="1c|prompt-task1c-stimulus|_work/1c_stimulus|${WORK_DIR}/00_interface_contracts.md ${VERIF_DIR}/stage4_tb_architecture.md ${VERIF_DIR}/vplan.db|stimulus layer — sequences, virtual sequences, tests"
    TASK_INFO[mas-standalone]="1d|prompt-task1d-standalone|_work/1d_standalone|${RAMPUP_DIR}/phase{1,2,3,4}_*.md ${VERIF_DIR}/vplan.db ${VERIF_DIR}/stage4_tb_architecture.md|standalone chapters — intro, refs, terminology, integration"
    TASK_INFO[mas-convergence]="2|prompt-task2-convergence|_work/20_convergence|${WORK_DIR}/1a_boundary.md ${WORK_DIR}/1b_checking.md ${WORK_DIR}/1c_stimulus.md|convergence — exit conditions, FCOV hooks"
    TASK_INFO[mas-assembly]="3|prompt-task3-assembly|dv_mas|${WORK_DIR}/*.md ${RAMPUP_DIR}/phase{1,2,3,4}_*.md ${VERIF_DIR}/vplan.db ${VERIF_DIR}/stage4_tb_architecture.md|final assembly — all chapters"

    if [[ -z "${TASK_INFO[$TARGET]:-}" ]]; then
      echo "ERROR: unknown target: $TARGET" >&2
      echo "Valid: mas-interface-contracts mas-boundary mas-checking mas-stimulus mas-standalone mas-convergence mas-assembly" >&2
      exit 2
    fi

    IFS='|' read -r TASK_NO PROMPT OUT_FILE INPUTS DESC <<< "${TASK_INFO[$TARGET]}"

    [[ -z "$OUT" ]] && OUT="$DISPATCH_DIR/${TARGET}.md"
    mkdir -p "$(dirname "$OUT")"

    cat > "$OUT" <<ENDDISPATCH
# MAS $TARGET Dispatch — $MODULE

## Task $TASK_NO: $DESC

## Your Task

Load skill **designing-verification-environment**.
Read \`reference/${PROMPT}.md\` — your full procedure.
Read \`reference/uvm-structure-and-coupling.md\` and \`reference/placeholder-conventions.md\`.

## Inputs to Read

$INPUTS

## Deliverable

Write \`${DOC_DIR}/${OUT_FILE}\`.

Follow the subagent contract:
1. Read only the paths named above
2. Write complete output to the specified path
3. Mark anything inputs cannot answer with a placeholder (\`[NEEDS-TEAM:T<nn>]\`,
   \`[NEEDS-DESIGNER:D<nn>]\`, \`[RTL-inferred:R<nn>]\`)
4. Never guess, never omit
5. Return: file path + gate-check status + ≤200 word summary
ENDDISPATCH

    echo "Wrote: $OUT" >&2
    cat "$OUT"
    exit 0
    ;;

  *)
    echo "Unknown subcommand: $_cmd"
    exit 2
    ;;
esac
