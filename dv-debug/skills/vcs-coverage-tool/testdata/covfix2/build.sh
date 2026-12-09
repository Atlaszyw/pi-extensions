#!/usr/bin/env bash
# Build covfix2.vdb in OUTDIR: covfix with the RTL changed (see covfix2.sv comments); same tests as covfix.
set -e
here=$(cd "$(dirname "$0")" && pwd); cd "$1"
CM=line+cond+fsm+tgl+branch+assert
vcs -full64 -sverilog -cm $CM -cm_dir covfix2.vdb "$here/covfix_pkg.sv" "$here/covfix2.sv" -o simv -l comp.log >/dev/null
./simv -cm $CM -cm_name t_a -l run_a.log >/dev/null
./simv -cm $CM -cm_name t_b +MODE=1 -l run_b.log >/dev/null
./simv -cm $CM -cm_name t_c +MODE=2 -l run_c.log >/dev/null
