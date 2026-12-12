#!/usr/bin/env bash
# Run on THU: compile big.sv once and simulate it three times into OUTDIR, the large FSDBs
# for fsdbobj's windowed-read tests (not committed):
#   long1.fsdb   +CYCLES=1000000
#   long10.fsdb  +CYCLES=10000000
#   lots.fsdb    +CYCLES=100 +OBJS=100000
# Usage: gen_big.sh OUTDIR   or   cat gen_big.sh | ssh THU 'bash -s -- OUTDIR'
# big.sv and big.config come from this script's directory, or, when piped, from
# OUTDIR/../testdata/class_obj (where sync.sh puts them). Prints the size of each FSDB.
source ~/.bashrc >/dev/null 2>&1
out=${1:?usage: gen_big.sh OUTDIR}
mkdir -p "$out" && out=$(cd "$out" && pwd) || exit 1
src=$(cd "$(dirname "$0")" 2>/dev/null && pwd)
[ -f "$src/big.sv" ] || src=$out/../testdata/class_obj
[ -f "$src/big.sv" ] && [ -f "$src/big.config" ] || { echo "gen_big: no big.sv/big.config in $src" >&2; exit 1; }
w=$out/build
rm -rf "$w" && mkdir -p "$w" && cp "$src/big.sv" "$src/big.config" "$w"/ || exit 1
cd "$w" || exit 1
vcs -full64 -sverilog -lca -debug_access+all big.sv -o simv >vcs.log 2>&1 || { tail -20 vcs.log; exit 1; }
# sim <name> <simv args...>
sim() {
  local name=$1; shift
  ./simv "$@" +FSDB="$out/$name.fsdb" >"$name.log" 2>&1 || { tail -20 "$name.log"; exit 1; }
  ls -l "$out/$name.fsdb" | awk -v n="$name.fsdb" '{print n "\t" $5}'
}
sim long1 +CYCLES=1000000
sim long10 +CYCLES=10000000
sim lots +CYCLES=100 +OBJS=100000
cd "$out" && rm -rf "$w"
