#!/usr/bin/env bash
# rampup.sh — thin bash wrapper for the ramp-up chain checks. Logic lives in awk.

RU_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $# -eq 0 ]]; then
  cat <<'EOF'
Usage: bash rampup.sh <subcommand> [args...]

Subcommands:
  lint <dir|file>       Check phase files for structural and back-anno gaps
  dispatch              Generate dispatch documents for ramp-up agents

Dispatch usage:
  bash rampup.sh dispatch --module=<name> (--phase=<1-4> | --target=<name>)
    [--spec=...] [--rtl=...] [--output=...] [--flow=...]
    [--entry-condition=...] [--fsm-states=...] [--output-ports=...]
    [--rtl-ranges=...]

  Phases:
    --phase=1   structural-topology agent
    --phase=2   pattern-classification agent
    --phase=3   behavior-analysis agent (handles internal fan-out)
    --phase=4   completeness-audit agent

  Internal targets:
    --target=flow-tracer  Trace one flow (dispatched by behavior-analysis)

Issue format: SEV|CATEGORY|FILE|LINE|MESSAGE
Exit: 0 no ERROR, 1 at least one ERROR, 2 usage or IO failure.
EOF
  exit 0
fi

_cmd="$1"
shift

case "$_cmd" in
  lint)
    if [[ $# -lt 1 ]]; then
      echo "Usage: bash rampup.sh lint <docs/ramp-up/<module>/ | one phase file>"
      exit 2
    fi
    TARGET="$1"
    FILES=()
    if [[ -d "$TARGET" ]]; then
      for f in phase1_topology.md phase2_patterns.md phase3a_flows.md phase3_behavior.md phase4_audit.md; do
        [[ -f "$TARGET/$f" ]] && FILES+=("$TARGET/$f")
      done
      shopt -s nullglob
      for f in "$TARGET"/phase3b_trace_*.md; do
        [[ -f "$f" ]] && FILES+=("$f")
      done
      shopt -u nullglob
      if [[ ${#FILES[@]} -eq 0 ]]; then
        echo "ERROR|io|-|0|no phase files found in $TARGET"
        exit 2
      fi
    elif [[ -f "$TARGET" ]]; then
      FILES=("$TARGET")
    else
      echo "ERROR|io|-|0|not found: $TARGET"
      exit 2
    fi
    if [[ ! -f "$RU_DIR/rampup_lint.awk" ]]; then
      echo "ERROR|io|-|0|lint engine not found: $RU_DIR/rampup_lint.awk"
      exit 2
    fi
    awk -f "$RU_DIR/rampup_lint.awk" "${FILES[@]}"
    exit $?
    ;;

  dispatch)
    MODULE=""; PHASE=""; OUT=""; TARGET=""
    SPEC=""; RTL=""; FLOW=""; ENTRY_COND=""
    FSM_STATES=""; OUTPUT_PORTS=""; RTL_RANGES=""

    while [[ $# -gt 0 ]]; do
      case "$1" in
        --module=*)          MODULE="${1#--module=}" ;;
        --phase=*)           PHASE="${1#--phase=}" ;;
        --target=*)          TARGET="${1#--target=}" ;;
        --spec=*)            SPEC="${1#--spec=}" ;;
        --rtl=*)             RTL="${1#--rtl=}" ;;
        --flow=*)            FLOW="${1#--flow=}" ;;
        --entry-condition=*) ENTRY_COND="${1#--entry-condition=}" ;;
        --fsm-states=*)      FSM_STATES="${1#--fsm-states=}" ;;
        --output-ports=*)    OUTPUT_PORTS="${1#--output-ports=}" ;;
        --rtl-ranges=*)      RTL_RANGES="${1#--rtl-ranges=}" ;;
        --output=*)          OUT="${1#--output=}" ;;
        *) echo "ERROR: unknown flag: $1" >&2; exit 2 ;;
      esac
      shift
    done

    [[ -z "$MODULE" ]] && { echo "ERROR: --module is required" >&2; exit 2; }
    if [[ -z "$PHASE" && -z "$TARGET" ]]; then
      echo "ERROR: --phase or --target is required" >&2; exit 2
    fi

    DOC_DIR="docs/ramp-up/$MODULE"
    DISPATCH_DIR="$DOC_DIR/_dispatch"

    # ── phase dispatch docs ────────────────────────────────────────────
    if [[ -n "$PHASE" ]]; then
      [[ -z "$OUT" ]] && OUT="$DISPATCH_DIR/dispatch_phase${PHASE}.md"
      mkdir -p "$(dirname "$OUT")"

      case "$PHASE" in
        1) SKILL="analyzing-structural-topology"
           AGENT="structural-topology"
           OUTPUT="$DOC_DIR/phase1_topology.md"
           INPUTS="- RTL source: ${RTL:-<from dispatch doc>}
- Spec: ${SPEC:-}" ;;

        2) SKILL="classifying-design-patterns"
           AGENT="pattern-classification"
           OUTPUT="$DOC_DIR/phase2_patterns.md"
           INPUTS="- RTL source: ${RTL:-<from dispatch doc>}
- \`$DOC_DIR/phase1_topology.md\` — structural framework" ;;

        3) SKILL="analyzing-module-behavior"
           AGENT="behavior-analysis"
           OUTPUT="$DOC_DIR/phase3_behavior.md"
           INPUTS="- RTL source: ${RTL:-<from dispatch doc>}
- \`$DOC_DIR/phase1_topology.md\`
- \`$DOC_DIR/phase2_patterns.md\`
- PRELIMINARY items in Phase 2 must be resolved" ;;

        4) SKILL="auditing-analysis-completeness"
           AGENT="completeness-audit"
           OUTPUT="$DOC_DIR/phase4_audit.md"
           INPUTS="- RTL source: ${RTL:-<from dispatch doc>}
- \`$DOC_DIR/phase1_topology.md\`
- \`$DOC_DIR/phase2_patterns.md\`
- \`$DOC_DIR/phase3_behavior.md\`
- \`$DOC_DIR/phase3a_flows.md\`
- \`$DOC_DIR/phase3b_trace_*.md\`" ;;

        *) echo "ERROR: unknown phase: $PHASE" >&2; exit 2 ;;
      esac

      cat > "$OUT" <<ENDDISPATCH
# Phase $PHASE Dispatch — $MODULE

## Your Task

Load skill **$SKILL**. Read the full procedure.

You are dispatched as agent **$AGENT**. Follow the skill's procedure strictly.

## Inputs to Read

$INPUTS

## Deliverable

Write \`$OUTPUT\` — full output per the doer skill's Output Format section.

Follow the subagent contract:
1. Read only the paths named above
2. Write complete output to the specified path
3. Return: checklist of completed deliverables + file path + ≤200 word summary

## Done When

- [ ] Output file exists at \`$OUTPUT\` (≥ 500 bytes)
- [ ] All required sections from the doer skill are present
- [ ] \`bash $RU_DIR/rampup.sh lint $DOC_DIR/\` exits 0
ENDDISPATCH
      echo "Wrote: $OUT" >&2
      cat "$OUT"
      exit 0
    fi

    # ── flow-tracer dispatch doc ───────────────────────────────────────
    if [[ "$TARGET" == "flow-tracer" ]]; then
      [[ -z "$OUT" ]] && OUT="$DISPATCH_DIR/flow-tracer_${FLOW:-unnamed}.md"
      [[ -z "$FLOW" ]] && { echo "ERROR: --flow is required for flow-tracer" >&2; exit 2; }

      mkdir -p "$(dirname "$OUT")"
      cat > "$OUT" <<ENDDISPATCH
# Flow Tracer Dispatch — $MODULE / $FLOW

## Your Task

Load skill **analyzing-module-behavior**. You are in TRACE mode.

Trace EXACTLY ONE flow: **$FLOW**.

## Flow Context

- Entry condition: ${ENTRY_COND:-<from dispatch doc>}
- FSM states: ${FSM_STATES:-<from dispatch doc>}
- Output ports: ${OUTPUT_PORTS:-<from dispatch doc>}
- RTL ranges: ${RTL_RANGES:-<from dispatch doc>}

Read \`$DOC_DIR/phase1_topology.md\` and \`$DOC_DIR/phase2_patterns.md\` for structural context.

## Deliverable

Write \`$DOC_DIR/phase3b_trace_${FLOW}.md\` — TRACE mode output format:
- Entry condition and triggering signal
- Path through FSM stages
- Register transitions and their fan-out
- Output port assertion condition
- Timing constraints and backpressure handling

## Rules

- Trace ONE flow only
- Trace THROUGH registers to their output fan-out
- Return: file path + ≤200 word summary
ENDDISPATCH
      echo "Wrote: $OUT" >&2
      cat "$OUT"
      exit 0
    fi

    echo "ERROR: unknown target: $TARGET" >&2
    echo "Valid targets: flow-tracer" >&2
    exit 2
    ;;

  *)
    echo "Unknown subcommand: $_cmd"
    exit 2
    ;;
esac
