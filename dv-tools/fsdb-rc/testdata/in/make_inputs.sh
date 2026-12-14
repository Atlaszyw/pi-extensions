#!/usr/bin/env bash
# fsdbrc test inputs: fsdbq value/sample/changes output (each with its '# fsdb' line).
# Runs ON THU:  bash make_inputs.sh <fsdbq> <fixture_dir> <cases_dir> <out_dir>
# then the home directory in the '# fsdb' paths is written as /home/user.
Q=$1 FIX=$2 CASES=$3 O=$4; mkdir -p $O
cd $FIX || exit 1
# the chain p3 <- p2 <- p1 <- p0 at 100ns; values for the added-signal note; a sample and a
# multi-signal changes table appended
$Q value fixture.fsdb fixture.p3 fixture.p2 fixture.p1 fixture.p0 @100ns --clk fixture.clk > $O/seen_fix.tsv
$Q value fixture.fsdb fixture.cnt fixture.q0 @70ns >> $O/seen_fix.tsv
$Q sample fixture.fsdb --clk fixture.clk -e 20ns fixture.p0 >> $O/seen_fix.tsv
$Q changes fixture.fsdb fixture.valid fixture.ready -e 30ns >> $O/seen_fix.tsv
cd $CASES/case_2d8 || exit 1
$Q value novas.fsdb tb_top.dut.out_data 'tb_top.dut.u_rob.rob_data[23]' tb_top.dut.u_rob.rd_slot @2094999ps --clk tb_top.clk > $O/seen_2d8.tsv
$Q value novas.fsdb tb_top.dut.u_xform.x_data tb_top.dut.u_xform.u_lut_hi.val @1915000ps --clk tb_top.clk >> $O/seen_2d8.tsv
echo ALL PASS
