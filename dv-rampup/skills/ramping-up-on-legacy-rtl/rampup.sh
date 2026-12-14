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
    bash "$RU_DIR/rampup_dispatch.sh" "$@"
    exit $?
    ;;

  *)
    echo "Unknown subcommand: $_cmd"
    exit 2
    ;;
esac
