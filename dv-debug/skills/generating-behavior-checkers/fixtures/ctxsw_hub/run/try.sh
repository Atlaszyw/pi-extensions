#!/bin/bash
# 快速迭代：编译后跑若干 seed，只看每个 seed 的第一个错误。用法：run/try.sh [seed 数] [额外 plusarg...]
source ~/.bashrc >/dev/null 2>&1
cd "$(dirname "$0")/.."
N=${1:-8}; shift
mkdir -p build
FILES="common/ctxsw_hub_pkg.sv rtl/ctxsw_hub.sv common/ctxsw_hub_if.sv rm_tb/rm/ctxsw_hub_rm_pkg.sv rm_tb/tb/ctxsw_hub_env_pkg.sv rm_tb/tb/tb_top.sv"
vcs -full64 -sverilog -ntb_opts uvm-1.2 -timescale=1ns/1ps $FILES -Mdir=build/base.csrc -o build/base.simv -l build/base.comp.log >/dev/null 2>&1 || { echo COMPILE_FAIL; grep -nE '^Error-\[' -A8 build/base.comp.log | head -30; exit 1; }
for s in $(seq 1 "$N"); do
  ( timeout 300 build/base.simv +ntb_random_seed=$s +UVM_TESTNAME=ctxsw_hub_test +UVM_NO_RELNOTES +UVM_MAX_QUIT_COUNT=1,NO "$@" -l build/try.$s.log >/dev/null 2>&1 ) &
  [ $((s % 6)) = 0 ] && wait
done
wait
for s in $(seq 1 "$N"); do printf 'seed %-3s ' "$s"; grep -m1 -E '^UVM_(ERROR|FATAL) .*\[' build/try.$s.log | sed -E 's/^UVM_([A-Z]+) [^ ]+ @ [0-9]+: [^ ]+ /\1 /' | cut -c1-150 || true; grep -q -E '^UVM_(ERROR|FATAL) .*\[' build/try.$s.log || grep -m1 RM_SUMMARY build/try.$s.log | sed -E 's/.*RM_SUMMARY\] /PASS /'; done
