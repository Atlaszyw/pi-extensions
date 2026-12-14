#!/usr/bin/env bash
# Golden signal.rc files from the PRE-v2 `fsdbq rc` (main d8c1d90), the reference
# fsdbrc must reproduce (test_fsdbrc.py normalizes the allowed differences).
# Runs ON THU:  bash make_golden.sh <fsdbq> <fixture_dir> <cases_dir> <out_dir>
# Each golden <name>.rc comes from one command below; its stderr is <name>.err.
#   p3      timeline fixture.p3 @100ns; --rst fixture.rst_n --marker 100ns:first_error --marker 55ns:divergence
#   ms      timeline fixture.ms @100ns; --marker 55ns:divergence
#   notes   p3 timeline; --rst --marker 55ns:divergence + 4 notes (story, range@signal, @group, added signal)
#   layout  p3 timeline; --rst --marker 55ns:divergence + point/wide/narrow/same-time notes
#   colors  p3 timeline; --rst --marker 55ns:divergence --color green=p2 --color cyan=p0,p3
#   big     p3 timeline; --marker 55ns:divergence --group BIG=fixture.f0..f40 (41 signals)
#   m2      timeline fixture.m @100ns; --group BIG=fixture.g0..g39 (stage input q0 trimmed)
#   2d8     case_2d8 timeline out_data @2094999; --rst --log run.log --marker 2095ns:first_error
#           --marker <deepest stage's produced>:divergence (that time is in 2d8.div, in ps).
#           fsdbrc reads no log: the ERROR group --log added was cut from 2d8.rc by hand
#   nonote  (copied from skills/fsdb-tool/testdata/rc_nonote_golden.rc: p3 timeline, --rst --marker 55ns:divergence)
Q=$1 FIX=$2 CASES=$3 O=$4; F=$FIX/fixture.fsdb; K=$FIX/simv.daidir; mkdir -p $O; cd $FIX || exit 1
for s in p3 ms m; do $Q timeline $F --kdb $K fixture.$s @100ns --clk fixture.clk > $O/tl_$s.old.tsv; done
RC="$Q rc $F --timeline $O/tl_p3.old.tsv --clk fixture.clk"
$RC --rst fixture.rst_n --marker 100ns:first_error --marker 55ns:divergence -o $O/p3.rc 2>$O/p3.err
$Q rc $F --timeline $O/tl_ms.old.tsv --clk fixture.clk --marker 55ns:divergence -o $O/ms.rc 2>$O/ms.err
$RC --rst fixture.rst_n --marker 55ns:divergence --note 55ns 'story note' --note '40ns-90ns@fixture.p2' 'p2 note' \
    --note '55ns@STAGE 1' 'group note' --note 70ns@fixture.cnt 'added note' -o $O/notes.rc 2>$O/notes.err
$RC --rst fixture.rst_n --marker 55ns:divergence --note 55ns 'point note' --note 30ns-90ns 'wide range note spanning six cycles' \
    --note 50ns-51ns 'one tick wide range note text' --note 55ns 'second note same time' -o $O/layout.rc 2>$O/layout.err
$RC --rst fixture.rst_n --marker 55ns:divergence --color green=fixture.p2 --color cyan=fixture.p0,fixture.p3 -o $O/colors.rc 2>$O/colors.err
BIG=$(for i in $(seq 0 40); do printf 'fixture.f%d,' $i; done); $RC --marker 55ns:divergence --group BIG=${BIG%,} -o $O/big.rc 2>$O/big.err
G40=$(for i in $(seq 0 39); do printf 'fixture.g%d,' $i; done); $Q rc $F --timeline $O/tl_m.old.tsv --clk fixture.clk --group BIG=${G40%,} -o $O/m2.rc 2>$O/m2.err
C=$CASES/case_2d8; $Q timeline $C/novas.fsdb tb_top.dut.out_data @2094999 --clk tb_top.clk > $O/tl_2d8.old.tsv
DIV=$(awk -F'\t' 'NR>1 && $5 ~ /^[0-9]+$/ {p=$5} END{print p}' $O/tl_2d8.old.tsv)   # deepest stage's produced_ps
$Q rc $C/novas.fsdb --timeline $O/tl_2d8.old.tsv --clk tb_top.clk --rst tb_top.dut.rst_n --log $C/run.log \
    --marker 2095ns:first_error --marker ${DIV}ps:divergence -o $O/2d8.rc 2>$O/2d8.err
echo "$DIV" > $O/2d8.div
echo ALL PASS
