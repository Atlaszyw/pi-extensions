#!/usr/bin/env bash
# Run on THU: regenerate es.fsdb (enum / struct / array values) into this script's directory.
source ~/.bashrc >/dev/null 2>&1
here=$(cd "$(dirname "$0")" && pwd)
w=$(mktemp -d)
cp "$here/es.sv" "$w/"
( cd "$w" || exit 1
  vcs -full64 -sverilog -debug_access+all es.sv -o simv >vcs.log 2>&1 \
    || { tail -20 vcs.log; exit 1; }
  ./simv >sim.log 2>&1 || { tail -20 sim.log; exit 1; }
  cp es.fsdb "$here"/ )
rc=$?
rm -rf "$w"
exit $rc
