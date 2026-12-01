#!/usr/bin/env bash
# rc made by fsdbq + fsdbrc, checked in headless Verdi by rc_verify (dev only).
# Runs ON THU:  cat test_rc_verify.sh | ssh THU 'bash -s -- <tool dir> <fixture_dir> <cases_dir>'
T=${1:?usage: test_rc_verify.sh <tool dir> <fixture_dir> [cases_dir]}
FIX=${2:?usage: test_rc_verify.sh <tool dir> <fixture_dir> [cases_dir]}
CASES=${3:-}
Q=$T/fsdbq R=$T/fsdbrc V=$T/rc_verify
F=$FIX/fixture.fsdb
NFAIL=0; NPASS=0
fail() { echo "FAIL: $1"; NFAIL=$((NFAIL+1)); }
pass() { NPASS=$((NPASS+1)); }
expect_row() {
  local desc=$1 line=$2; shift 2
  local out; out=$("$@" 2>/dev/null)
  if printf '%s\n' "$out" | grep -Fxq -- "$line"; then pass; else
    fail "$desc"; echo "  want: $line"; printf '%s\n' "$out" | head -8 | sed 's/^/  got:  /'; fi
}
expect_exit() {
  local desc=$1 code=$2; shift 2
  "$@" >/dev/null 2>&1; local rc=$?
  if [ "$rc" -eq "$code" ]; then pass; else fail "$desc (rc=$rc want $code)"; fi
}
OUT=$(mktemp -d)
cd $FIX || exit 1
$Q timeline fixture.fsdb fixture.p3 @100ns --clk fixture.clk > $OUT/tl.tsv 2>/dev/null
$Q timeline fixture.fsdb fixture.ms @100ns --clk fixture.clk > $OUT/ms.tsv 2>/dev/null
$Q value fixture.fsdb fixture.cnt @70ns > $OUT/ev.tsv 2>/dev/null
RCB="$R --timeline $OUT/tl.tsv --rst fixture.rst_n --marker 100ns:first_error --marker 55ns:divergence"
$RCB -o $OUT/s.rc >/dev/null 2>&1
expect_row "fixture rc resolves" $'unresolved\t(none)' $V $OUT/s.rc $F
$RCB --group SL='fixture.p3[3:0]' -o $OUT/sl.rc >/dev/null 2>&1
expect_row "part-select resolves" $'unresolved\t(none)' $V $OUT/sl.rc $F
$R --timeline $OUT/ms.tsv --marker 55ns:divergence -o $OUT/ms.rc >/dev/null 2>&1
grep -q '^addGroup "ROOT CAUSE fixture.ms (2 stmts:' $OUT/ms.rc && pass || fail "multi-statement root cause title"
expect_row "multi-statement title loads" $'unresolved\t(none)' $V $OUT/ms.rc $F
$RCB --group BAD=fixture.nope -o $OUT/bad.rc >/dev/null 2>&1
expect_exit "unknown name exits 5" 5 $V $OUT/bad.rc $F
FSDBQ_VERDI_LICENSE=1@127.0.0.1 $V $OUT/s.rc $F >/dev/null 2>&1; [ $? -eq 4 ] && pass || fail "Verdi cannot run exits 4"
# notes: a narrow range is a PERIOD box plus an ATTACHED one
$RCB --seen $OUT/ev.tsv --note 55ns 'point' --note 30ns..90ns 'wide range note spanning six cycles' --note 50ns..51ns 'narrow' \
     --note 70ns@fixture.cnt 'added' -o $OUT/nv.rc >/dev/null 2>&1
expect_row "notes round trip" $'notes\t5/5' $V $OUT/nv.rc $F
expect_row "notes rc resolves" $'unresolved\t(none)' $V $OUT/nv.rc $F
$RCB --note 55ns '-txt -t SQUARE CMT_NODE_END' -o $OUT/nk.rc >/dev/null 2>&1
expect_row "keyword-like note text" $'notes\t1/1' $V $OUT/nk.rc $F
sed 's/-t ATTACHED/-t BOGUS/' $OUT/nv.rc > $OUT/nx.rc
expect_exit "broken note box exits 5" 5 $V $OUT/nx.rc $F
$V $OUT/nx.rc $F 2>/dev/null | grep -q '^unresolved.*note:"point"' && pass || fail "broken box named"
$RCB --color purple=fixture.p0 --color green=fixture.p2 -o $OUT/c.rc >/dev/null 2>&1
expect_row "colors resolve" $'unresolved\t(none)' $V $OUT/c.rc $F
# SIGTERM during a check: Xvfb/Verdi (Novas) stopped, work dir and X lock removed
procs() { pgrep -u $USER "Xvfb|verdi|Novas" | sort; }
work() { ls -d /tmp/fsdbq_rc.* 2>/dev/null | sort; }
locks() { find /tmp -maxdepth 1 -name '.X*-lock' -user $USER 2>/dev/null | sort; }
P0=$(procs); W0=$(work); X0=$(locks)
$V $OUT/s.rc $F >/dev/null 2>&1 &
KP=$!
sleep 2
P1=$(procs); W1=$(work)
kill -TERM $KP; wait $KP; KRC=$?
sleep 1
[ "$P1" != "$P0" ] && [ "$W1" != "$W0" ] && pass || fail "kill test: Verdi was running at the kill"
[ "$(procs)" = "$P0" ] && pass || { fail "kill leaves no Xvfb/Verdi"; pgrep -u $USER -l "Xvfb|verdi|Novas" | sed 's/^/  got:  /'; }
[ "$(work)" = "$W0" ] && [ "$(locks)" = "$X0" ] && pass || fail "kill removes work dir and X lock"
[ "$KRC" -ne 0 ] && pass || fail "kill exits non-zero (got $KRC)"
if [ -n "$CASES" ]; then
  cd $CASES/case_2d8 || exit 1
  $Q timeline novas.fsdb tb_top.dut.out_data @2094999ps --clk tb_top.clk > $OUT/soc.tsv 2>/dev/null
  $Q errors run.log > $OUT/err.tsv 2>/dev/null
  $Q value novas.fsdb tb_top.dut.u_rob.rd_slot @2095000ps > $OUT/sev.tsv 2>/dev/null
  $R --timeline $OUT/soc.tsv --errors $OUT/err.tsv --seen $OUT/sev.tsv --rst tb_top.dut.rst_n \
     --marker 2095ns:first_error -o $OUT/soc.rc >/dev/null 2>&1
  expect_row "2d8 rc resolves" $'unresolved\t(none)' $V $OUT/soc.rc novas.fsdb
  grep -qE '^addSignal .*/rob_data\[[0-9]+\]$' $OUT/soc.rc && pass || fail "2d8 array element without a range"
  ! grep -qE '/rob_data$' $OUT/soc.rc && pass || fail "2d8 no bare array"
fi
rm -rf $OUT
echo "pass=$NPASS fail=$NFAIL"
[ $NFAIL -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NFAIL"; exit 1; }
