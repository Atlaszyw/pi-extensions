#!/usr/bin/env bash
# Run on THU: regenerate the plain/many/uvm FSDB fixtures into this script's directory.
source ~/.bashrc >/dev/null 2>&1
here=$(cd "$(dirname "$0")" && pwd)

# run <name> <extra vcs flags...> -- <simv args...>
run() {
  local name=$1; shift
  local vflags=() sargs=()
  while [ "$1" != "--" ]; do vflags+=("$1"); shift; done
  shift
  sargs=("$@")
  local w; w=$(mktemp -d)
  cp "$here"/*.sv "$here"/*.config "$w"/
  ( cd "$w" || exit 1
    vcs -full64 -sverilog "${vflags[@]}" -lca -debug_access+all "$name.sv" -o simv >vcs.log 2>&1 \
      || { tail -20 vcs.log; exit 1; }
    ./simv "${sargs[@]}" >sim.log 2>&1
    cp "$name.fsdb" "$here"/ )
  rm -rf "$w"
}

run plain --
run many --
run uvm -ntb_opts uvm-1.2 -timescale=1ns/1ps -- +UVM_TESTNAME=my_test +UVM_NO_RELNOTES
