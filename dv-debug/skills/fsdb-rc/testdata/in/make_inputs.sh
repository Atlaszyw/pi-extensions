#!/usr/bin/env bash
# fsdbrc test inputs: fsdbq (v2) output for the scenarios of ../golden/make_golden.sh.
# Runs ON THU:  bash make_inputs.sh <fsdbq> <fixture_dir> <cases_dir> <out_dir>
# Run from the fixture / case directory, so timeline loc is relative (as in the debug loop).
Q=$1 FIX=$2 CASES=$3 O=$4; mkdir -p $O
cd $FIX || exit 1
for s in p3 ms m; do $Q timeline fixture.fsdb fixture.$s @100ns --clk fixture.clk > $O/tl_$s.tsv; done
# --seen: value (fixture.cnt for the added-signal note), then appended sample and multi-signal changes tables
$Q value fixture.fsdb fixture.cnt fixture.q0 @70ns > $O/seen_fix.tsv
$Q sample fixture.fsdb --clk fixture.clk -e 20ns fixture.p0 >> $O/seen_fix.tsv
$Q changes fixture.fsdb fixture.valid fixture.ready -e 30ns >> $O/seen_fix.tsv
cd $CASES/case_2d8 || exit 1
$Q timeline novas.fsdb tb_top.dut.out_data @2094999ps --clk tb_top.clk > $O/tl_2d8.tsv
$Q errors run.log > $O/err_2d8.tsv
echo ALL PASS
