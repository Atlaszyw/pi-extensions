#!/usr/bin/env bash
# Unit tests for fsdb_tool against the directed fixture (lab/fixture/fixture.sv).
# Runs ON THU:  cat test_fsdb_tool.sh | ssh THU 'bash -s -- ~/Tools/fsdb_tool/fsdbq ~/Projects/fsdb_debug_lab/fixture'
Q=${1:?usage: test_fsdb_tool.sh <fsdbq> <fixture_dir>}
FIX=${2:?usage: test_fsdb_tool.sh <fsdbq> <fixture_dir> [cases_dir]}
CASES=${3:-}
F=$FIX/fixture.fsdb
export FSDBQ_CACHE=$(mktemp -d)   # slang index cache of this run
case $FIX in "$HOME"/*) FIXR=${FIX#$HOME/} ;; *) FIXR=$FIX ;; esac   # R5: $FIX as the tests' cwd ($HOME) sees it
NFAIL=0; NPASS=0
fail() { echo "FAIL: $1"; NFAIL=$((NFAIL+1)); }
pass() { NPASS=$((NPASS+1)); }
# expect_row DESC EXACT_LINE CMD...   -- some output line must equal EXACT_LINE
expect_row() {
  local desc=$1 line=$2; shift 2
  local out; out=$("$@" 2>/dev/null)
  if printf '%s\n' "$out" | grep -Fxq -- "$line"; then pass; else
    fail "$desc"; echo "  want: $line"; printf '%s\n' "$out" | head -8 | sed 's/^/  got:  /'; fi
}
# expect_exit DESC CODE CMD...
expect_exit() {
  local desc=$1 code=$2; shift 2
  "$@" >/dev/null 2>&1; local rc=$?
  if [ "$rc" -eq "$code" ]; then pass; else fail "$desc (rc=$rc want $code)"; fi
}
# expect_err DESC CODE LINE CMD...  -- exit CODE, stdout empty, some stderr line == LINE
expect_err() {
  local d=$1 c=$2 l=$3; shift 3; local o e r t; t=$(mktemp)
  o=$("$@" 2>$t); r=$?; e=$(cat $t); rm -f $t
  if [ $r -eq $c ] && [ -z "$o" ] && printf '%s\n' "$e" | grep -Fxq -- "$l"; then pass; else
    fail "$d (rc=$r want $c)"; echo "  want: $l"; printf '%s\n' "$e" | head -5 | sed 's/^/  err:  /'
    [ -n "$o" ] && printf '%s\n' "$o" | head -3 | sed 's/^/  out:  /'; fi
}
# try_ok CMD...  -- the first try: line CMD prints runs with exit 0
try_ok() { local t; t=$("$@" 2>&1 >/dev/null | sed -n 's/^try: //p' | head -1); [ -n "$t" ] && eval "$t" >/dev/null 2>&1; }

# ---- Task 3: basic queries
expect_row "info unit"        $'unit\t1ps'                 $Q info $F
expect_row "info top"         $'top\tfixture'              $Q info $F
$Q info $F 2>/dev/null | grep -qP '^end\t\d+ps$' && pass || fail "info end"
expect_row "changes header"   $'time\tvalue'             $Q changes $F fixture.cnt -e 30ns
expect_row "sample header"    $'edge\ttime\tfixture.cnt' $Q sample $F --clk fixture.clk -e 30ns fixture.cnt
expect_row "xscan header"     $'signal\tx_since\trel\tvalue'  $Q xscan $F fixture @100ns
expect_row "last header"      $'signal\tlast_change\trel\tvalue' $Q last-activity $F fixture
expect_row "sigs cnt"         $'fixture.cnt\t8'            $Q sigs $F fixture --grep cnt
expect_row "value cnt@100ns"  $'fixture.cnt\t8\'h09'           $Q value $F fixture.cnt @100ns
expect_row "value slice"      $'fixture.cnt[3:0]\t4\'h9'    $Q value $F 'fixture.cnt[3:0]' @100ns
expect_row "value xreg x"     $'fixture.xreg\t8\'h5x'       $Q value $F fixture.xreg @80ns
expect_row "value enum"       $'fixture.st\t2\'h2(RUN)'     $Q value $F fixture.st @60ns
expect_row "value --bin"      $'fixture.xreg\t8\'b01011x10' $Q value $F fixture.xreg @80ns --bin
expect_err "value past end" 1 "fsdbq value: error: @999us = 999000000ps is past end 160000ps" $Q value $F fixture.cnt @999us
expect_row "changes first"    $'0ps\t8\'hxx'            $Q changes $F fixture.cnt -b 0 -e 30ns
expect_row "changes 15ns"     $'15000ps\t8\'h01'        $Q changes $F fixture.cnt -b 0 -e 30ns
expect_row "changes 25ns"     $'25000ps\t8\'h02'        $Q changes $F fixture.cnt -b 0 -e 30ns
expect_err "changes past end" 1 "fsdbq changes: error: window begin 500000ps is after end 160000ps" $Q changes $F fixture.cnt -b 500ns
expect_exit "not found"       2                            $Q value $F fixture.cnnt @10ns
$Q scopes $F | grep -q '^fixture.u_sub'$'\t' && pass || fail "scopes u_sub"
out=$($Q changes $F fixture.clk --max 5 2>/dev/null)
[ "$(printf '%s\n' "$out" | grep -vc '^\.\.\.')" -eq 6 ] && pass || fail "max keeps header+5 rows"
printf '%s\n' "$out" | tail -1 | grep -q '^\.\.\. [0-9]* more' && pass || fail "max trunc notice"
$Q value $F fixture.cnnt @10ns 2>&1 >/dev/null | grep -q 'fixture.cnt' && pass || fail "suggest close names"

# ---- Task 4: clocked sampling, search, x-scan, handshake
HS="--clk fixture.clk --valid fixture.valid --ready fixture.ready"
expect_row "sample pre-edge"  $'2\t25000ps\t8\'h01'   $Q sample $F --clk fixture.clk -e 30ns fixture.cnt
expect_row "sample post"      $'2\t25000ps\t8\'h02'   $Q sample $F --clk fixture.clk --post -e 30ns fixture.cnt
expect_row "sample when"      $'5\t55000ps\t8\'h04'   $Q sample $F --clk fixture.clk --when 'fixture.valid && fixture.ready' fixture.cnt
expect_row "sample when last" $'9\t95000ps\t8\'h08'   $Q sample $F --clk fixture.clk --when 'fixture.valid && fixture.ready' fixture.cnt
expect_row "x->1 not edge"    $'0\t13000ps\t8\'h00'   $Q sample $F --clk fixture.clk2 -e 20ns fixture.cnt
expect_row "find eq"          $'40000ps\t8\'h5a'   $Q find $F fixture.xreg --eq 5A
expect_row "find x first"     $'0ps\t8\'hxx'      $Q find $F fixture.xreg --x
expect_row "find x after"     $'70000ps\t8\'h5x'   $Q find $F fixture.xreg --x -b 41ns
expect_row "xscan xreg"       $'fixture.xreg\t70000ps\t-30000ps\t8\'h5x'   $Q xscan $F fixture @100ns
expect_row "last rst_n"       $'fixture.rst_n\t12000ps\t-148000ps\t1'   $Q last-activity $F fixture
expect_row "last xreg"        $'fixture.xreg\t70000ps\t-90000ps\t8\'h5x'   $Q last-activity $F fixture
expect_row "hs transfers"     $'transfers\t5'                  $Q hs $F $HS
expect_row "hs first"         $'first_transfer\t55000ps'      $Q hs $F $HS
expect_row "hs stall n"       $'longest_stall_cycles\t5'       $Q hs $F $HS
expect_row "hs stall b"       $'longest_stall_begin\t115000ps' $Q hs $F $HS
expect_row "hs stall e"       $'longest_stall_end\t155000ps'   $Q hs $F $HS
expect_row "hs pending"       $'pending_at_end\t1'             $Q hs $F $HS
$Q xscan $F fixture @100ns 2>/dev/null | tail -1 | grep -q '^fixture.xreg' && pass || fail "xscan order (xreg last)"
$Q xscan $F fixture @100ns 2>/dev/null | grep -q '^fixture.cnt' && fail "xscan lists non-X cnt" || pass
[ "$($Q sample $F --clk fixture.clk --when 'fixture.valid && fixture.ready' fixture.cnt 2>/dev/null | grep -vc '^edge')" -eq 5 ] && pass || fail "sample when row count"

# ---- Task 5: KDB driver/load lookup and x-source tracing
K=$FIX/simv.daidir
LY=$(grep -n "assign y" $FIX/fixture.sv | cut -d: -f1)
LA=$(grep -n "a_q <= din" $FIX/fixture.sv | cut -d: -f1)
$Q drivers $F --kdb $K fixture.u_sub.y 2>/dev/null | grep -q "fixture.sv:$LY" && pass || fail "drivers y -> assign line"
$Q drivers $F --kdb $K fixture.y_w 2>/dev/null | grep -q "fixture.sv:$LY" && pass || fail "drivers through port"
$Q loads   $F --kdb $K fixture.u_sub.a_q 2>/dev/null | grep -q "fixture.sv:$LY" && pass || fail "loads a_q"
out=$($Q xtrace $F --kdb $K fixture.out_x @100ns 2>/dev/null)
printf '%s\n' "$out" | tail -1 | grep -q "^SOURCE"$'\t'"fixture.u_sub.a_q" && pass || { fail "xtrace source"; printf '%s\n' "$out" | sed 's/^/  got:  /'; }
printf '%s\n' "$out" | tail -1 | grep -q "fixture.sv:$LA" && pass || fail "xtrace source line"
expect_exit "no kdb"          3 $Q drivers $F --kdb /nonexistent fixture.u_sub.y
expect_exit "drivers unknown" 2 $Q drivers $F --kdb $K fixture.nope
expect_row "value array elem"  $'fixture.arr[1]\t4\'h2'         $Q value $F 'fixture.arr[1]' @20ns
out=$($Q xtrace $F --kdb $K fixture.arr_out @50ns 2>/dev/null)
printf '%s\n' "$out" | tail -1 | grep -q "^SOURCE"$'\t'"fixture.arr\[1\]" && pass || { fail "xtrace through array read"; printf '%s\n' "$out" | sed 's/^/  got:  /'; }
# interface member driven only through a port connection: slang follows the
# port; the KDB has no driver statement for it (no SOURCE, a hint)
D=$($Q drivers $F --kdb $K fixture.fif.v 2>/dev/null)
printf '%s\n' "$D" | grep -qP "^port\t\S*fixture.sv:\d+\ty\tfixture.u_sub2.y$" && pass || { fail "drivers interface member through port"; printf '%s\n' "$D" | sed 's/^/  got:  /'; }
printf '%s\n' "$D" | grep -q "fixture.sv:$LY" && pass || fail "drivers interface member reaches assign y"
$Q xtrace $F --kdb $K fixture.fif.v @50ns 2>/dev/null | tail -1 | grep -q "^SOURCE"$'\t'"fixture.u_sub2.a_q" && pass || fail "xtrace interface member to its source"
FSDBQ_ENGINE=kdb $Q drivers $F --kdb $K fixture.fif.v 2>/dev/null | grep -q "^# note: no driver statements" && pass || fail "kdb: drivers empty hint"
FSDBQ_ENGINE=kdb $Q xtrace $F --kdb $K fixture.fif.v @50ns 2>/dev/null | tail -1 | grep -q "^SOURCE?" && pass || fail "kdb: xtrace no-driver is SOURCE?"
expect_row "xtrace on clean signal" "no X on fixture.cnt at 100000ps" $Q xtrace $F --kdb $K fixture.cnt @100ns

# ---- slang design database (default), the KDB optional (FSDBQ_ENGINE)
NK=$(mktemp -d); mkdir -p $NK/simv.daidir; cp $K/vcs_rebuild $K/.elabcomCmd $NK/simv.daidir/
$Q drivers $F --kdb $NK/simv.daidir fixture.u_sub.y 2>/dev/null | grep -q "fixture.sv:$LY" && pass || fail "slang: vcs_rebuild alone is enough (no KDB)"
expect_exit "kdb engine needs the KDB" 3 env FSDBQ_ENGINE=kdb $Q drivers $F --kdb $NK/simv.daidir fixture.u_sub.y
rm -rf $NK
$Q drivers $F --kdb $K fixture.ms 2>/dev/null | grep -qF "ms <= p1 + 8'h01;" && pass || fail "slang is the default (source text)"
FSDBQ_ENGINE=kdb $Q drivers $F --kdb $K fixture.ms 2>/dev/null | grep -qF "ms <= (p1 + 'h01);" && pass || fail "FSDBQ_ENGINE=kdb uses the KDB"
FSDBQ_SLANG=/nonexistent/slang $Q drivers $F --kdb $K fixture.ms 2>/dev/null | grep -q "^# note: slang unavailable (slang not found: /nonexistent/slang); using the KDB" && pass || fail "fallback to the KDB is noted"
# the copied vcs_rebuild is newer than the FSDB: a recompile after the simulation
$Q drivers $F --kdb $K fixture.ms 2>/dev/null | grep -q "compiled after" && fail "no recompile note for the real compile" || pass
NK=$(mktemp -d); mkdir -p $NK/simv.daidir; cp $K/vcs_rebuild $K/.elabcomCmd $NK/simv.daidir/
$Q drivers $F --kdb $NK/simv.daidir fixture.u_sub.y 2>/dev/null | grep -q "^# note: .*simv.daidir was compiled after .*fixture.fsdb was written" && pass || fail "recompile after the FSDB is noted"
rm -rf $NK
# a module slang does not have (VHDL, encrypted, missing): a note, and the KDB for those names when there is one
NK=$(mktemp -d); mkdir -p $NK/simv.daidir
awk '/^module sub/{skip=1} !skip{print} skip&&/^endmodule/{skip=0}' $FIX/fixture.sv > $NK/fx.sv
printf "vcs 'fx.sv' '-o' 'simv'\n" > $NK/simv.daidir/vcs_rebuild; printf 'cd %s\n' $NK > $NK/simv.daidir/.elabcomCmd
D=$($Q drivers $F --kdb $NK/simv.daidir fixture.u_sub.y 2>/dev/null)
printf '%s\n' "$D" | grep -q "^# note: fixture.u_sub.y is not in slang's index" && pass || { fail "unknown module noted"; printf '%s\n' "$D" | sed 's/^/  got:  /'; }
printf '%s\n' "$D" | grep -q "driven only from the testbench" && fail "unknown module gets the testbench hint" || pass
cp -r $K/. $NK/simv.daidir.k; chmod -R u+w $NK/simv.daidir.k; cp $NK/simv.daidir/vcs_rebuild $NK/simv.daidir/.elabcomCmd $NK/simv.daidir.k/
D=$($Q drivers $F --kdb $NK/simv.daidir.k fixture.u_sub.y 2>/dev/null)
printf '%s\n' "$D" | grep -q "not in slang's index.*; using the KDB for it" && printf '%s\n' "$D" | grep -q "fixture.sv:$LY" && pass || { fail "unknown module: the KDB answers"; printf '%s\n' "$D" | sed 's/^/  got:  /'; }
rm -rf $NK
# an index that breaks on an AST it does not expect falls back like a missing slang
FK=$(mktemp -d); cat > $FK/slang <<'EOS'
#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --ast-json ] && out=$2; shift; done
echo '{"kind":"Instance","name":"fixture","body":{"kind":"InstanceBody","members":[{"kind":"ProceduralBlock","procedureKind":"Always","body":{"kind":"Conditional","conditions":[null]}}]}}' > "$out"
EOS
chmod +x $FK/slang
FSDBQ_SLANG=$FK/slang $Q drivers $F --kdb $K fixture.ms 2>/dev/null | grep -q "^# note: slang unavailable (slang index failed (AttributeError" && pass || fail "index failure falls back to the KDB"
# a failing slang runs once per compile in the server, not once per command
if [ "${FSDBQ_DAEMON:-1}" != 0 ]; then
  printf '#!/bin/sh\necho x >> %s/runs\nexit 7\n' $FK > $FK/bad; chmod +x $FK/bad
  FSDBQ_SLANG=$FK/bad $Q drivers $F --kdb $K fixture.ms >/dev/null 2>&1; FSDBQ_SLANG=$FK/bad $Q drivers $F --kdb $K fixture.p2 >/dev/null 2>&1
  [ "$(wc -l < $FK/runs)" -eq 1 ] && pass || fail "failed slang is not rerun per command ($(wc -l < $FK/runs) runs)"
fi
rm -rf $FK
# exit 2 says why a name is missing: in the design but not dumped, or a parameter
NK=$(mktemp -d); mkdir -p $NK/simv.daidir
sed 's/^module fixture;/module fixture;\n  logic extra;/' $FIX/fixture.sv > $NK/fx.sv
printf "vcs 'fx.sv' '-o' 'simv'\n" > $NK/simv.daidir/vcs_rebuild; printf 'cd %s\n' $NK > $NK/simv.daidir/.elabcomCmd
E=$($Q value $F fixture.extra @10ns --kdb $NK/simv.daidir 2>&1 >/dev/null)
printf '%s\n' "$E" | grep -q "^# note: fixture.extra is in the design but not in the FSDB" && pass || { fail "not dumped is noted"; printf '%s\n' "$E" | sed 's/^/  err:  /'; }
rm -rf $NK
$Q value $F fixture.nope @10ns 2>&1 >/dev/null | grep -q "in the design" && fail "a typo is not 'in the design'" || pass
expect_exit "a name not in the FSDB is still exit 2" 2 $Q value $F fixture.nope @10ns
if [ -n "$CASES" ]; then
  E=$($Q value $CASES/case_5c7/novas.fsdb 'tb_top.dut.g_lane[0].u_lane.LAT' @10ns 2>&1 >/dev/null)
  printf '%s\n' "$E" | grep -qx "# note: tb_top.dut.g_lane\[0\].u_lane.LAT is a parameter: 1" && pass || { fail "parameter noted"; printf '%s\n' "$E" | sed 's/^/  err:  /'; }
fi
# --clk inferred from the register when omitted
A=$($Q timeline $F fixture.p3 @100ns 2>/dev/null | grep -v '^# note: --clk '); B=$($Q timeline $F fixture.p3 @100ns --clk fixture.clk 2>/dev/null)
[ -n "$A" ] && [ "$A" = "$B" ] && pass || fail "timeline without --clk = with the register's clock"
$Q timeline $F fixture.p3 @100ns 2>/dev/null | grep -qx "# note: --clk fixture.clk (the clock of fixture.p2)" && pass || fail "inferred clock noted"
$Q sample $F fixture.cnt -e 30ns 2>/dev/null | grep -qx "# note: --clk fixture.clk (the clock of fixture.cnt)" && pass || fail "sample infers --clk"
expect_exit "hs: nothing to infer from (valid set by the testbench)" 1 $Q hs $F --valid fixture.valid --ready fixture.ready
# xtrace says why a source holds X
X=$($Q xtrace $F --kdb $K fixture.out_x @100ns 2>/dev/null | grep -v '^#')
[ "$(printf '%s\n' "$X" | head -1 | awk -F'\t' '{print $NF}')" = "cause" ] && pass || fail "xtrace header ends with cause"
[ "$(printf '%s\n' "$X" | tail -1 | awk -F'\t' '{print $NF}')" = "no-reset" ] && pass || { fail "xtrace cause no-reset"; printf '%s\n' "$X" | sed 's/^/  got:  /'; }
[ "$($Q xtrace $F --kdb $K fixture.arr_out @50ns 2>/dev/null | tail -1 | awk -F'\t' '{print $NF}')" = "tb-driven" ] && pass || fail "xtrace cause tb-driven"
[ "$(FSDBQ_ENGINE=kdb $Q xtrace $F --kdb $K fixture.out_x @100ns 2>/dev/null | tail -1 | awk -F'\t' '{print $NF}')" = "-" ] && pass || fail "kdb: xtrace cause is -"
# sva: an assertion's clock, disable iff and signals, sampled on its clock
if [ -n "$CASES" ]; then
  C6=$CASES/case_f06/novas.fsdb
  SV=$($Q sva $C6 tb_top.a_out_hold @255000ps 2>/dev/null)
  printf '%s\n' "$SV" | grep -qP "^# assertion tb_top.a_out_hold assert \S*tb/tb_top.sv:28$" && pass || { fail "sva assertion line"; printf '%s\n' "$SV" | head -8 | sed 's/^/  got:  /'; }
  printf '%s\n' "$SV" | grep -qx "# clock posedge tb_top.clk" && pass || fail "sva clock"
  printf '%s\n' "$SV" | grep -qx "# disable iff !vif.rst_n" && pass || fail "sva disable"
  printf '%s\n' "$SV" | grep -q "^# property vif.out_valid && !vif.out_ready |=> " && pass || fail "sva property"
  H=$(printf '%s\n' "$SV" | grep -v '^#' | head -1)
  for c in edge time rel tb_top.vif.out_valid tb_top.vif.out_ready tb_top.vif.out_data tb_top.vif.rst_n; do
    printf '%s\n' "$H" | tr '\t' '\n' | grep -qx "$c" && pass || fail "sva column $c"; done
  [ "$(printf '%s\n' "$SV" | grep -v '^#' | tail -n +2 | wc -l)" -ge 9 ] && pass || fail "sva window -8cyc..+1cyc"
  expect_row "sva by suffix" "# clock posedge tb_top.clk" $Q sva $C6 a_out_hold @255000ps
  expect_exit "sva unknown" 2 $Q sva $C6 a_nope @255000ps
  expect_exit "sva needs slang" 3 env FSDBQ_ENGINE=kdb $Q sva $C6 a_out_hold @255000ps
  ST=$($Q state $C6 tb_top.dut @255000ps 2>/dev/null)
  printf '%s\n' "$ST" | grep -qP "^tb_top.dut.wr_ptr\tpointer\t" && pass || { fail "state pointer"; printf '%s\n' "$ST" | sed 's/^/  got:  /'; }
fi
# state: state machines, counters and pointers under a scope at a time
ST=$($Q state $F fixture 2>/dev/null)
printf '%s\n' "$ST" | grep -v '^#' | head -1 | grep -qx $'signal\tkind\tlast_change\trel\tvalue' && pass || { fail "state header"; printf '%s\n' "$ST" | sed 's/^/  got:  /'; }
printf '%s\n' "$ST" | grep -qP "^fixture.cnt\tcounter\t" && pass || fail "state counter"
expect_exit "state needs slang" 3 env FSDBQ_ENGINE=kdb $Q state $F fixture
E=$($Q drivers $F --kdb /nonexistent fixture.u_sub.y 2>&1 >/dev/null)
printf '%s\n' "$E" | grep -q "slang: no vcs_rebuild" && printf '%s\n' "$E" | grep -q "KDB: " && pass || { fail "exit 3 names both reasons"; printf '%s\n' "$E" | sed 's/^/  err:  /'; }

# ---- timeline/path
L3=$(grep -n "assign p3" $FIX/fixture.sv | cut -d: -f1)
L2=$(grep -n "p2 <= p1" $FIX/fixture.sv | cut -d: -f1)
TL="$Q timeline $F --kdb $K fixture.p3 @100ns --clk fixture.clk"
expect_row "timeline header" $'stage\tkind\tsignal\tvalue\tproduced\tproduced_rel\tinputs@produce\texpected_cyc\tactual_cyc\tloc\tnote' $TL
expect_row "timeline p3"  $'0\tcomb\tfixture.p3\t8\'hdd\t55000ps\t-4cyc\tfixture.p2=8\'h22\t0\t0\t'"$FIXR/fixture.sv:72"$'\t-'        $TL
expect_row "timeline p2"  $'1\treg\tfixture.p2\t8\'h22\t55000ps\t-4cyc\tfixture.p1=8\'h22\t1\t3\t'"$FIXR/fixture.sv:71"$'\theld 2'  $TL
expect_row "timeline p1"  $'2\treg\tfixture.p1\t8\'h22\t25000ps\t-7cyc\tfixture.p0=8\'h22\t1\t1\t'"$FIXR/fixture.sv:70"$'\t-'        $TL
expect_row "timeline p0"  $'2\tsrc\tfixture.p0\t8\'h22\t21000ps\t-8cyc\t-\t-\t-\t'"$FIXR/fixture.sv:68"$'\t-'                    $TL
$Q path $F --kdb $K fixture.p3 2>/dev/null | grep -qP "^0\tcomb\tfixture.p3\t.*fixture.sv:$L3" && pass || fail "path p3 comb"
$Q path $F --kdb $K fixture.p3 2>/dev/null | grep -qP "^1\treg\tfixture.p2\t.*fixture.sv:$L2\t.*\tfixture.en2" && pass || fail "path p2 reg + ctrl en2"
expect_row "path --to"    "total register stages to fixture.p0: 2"  $Q path $F --kdb $K fixture.p3 --to fixture.p0
timeout 60 $Q timeline $F --kdb $K fixture.cnt @100ns --clk fixture.clk >/dev/null 2>&1 && pass || fail "timeline terminates on self-loop"
$Q timeline $F --kdb $K fixture.fif.v @50ns --clk fixture.clk 2>/dev/null | awk -F'\t' '$3=="fixture.u_sub2.a_q"' | grep -q . && pass || fail "timeline on interface signal follows the port"
FSDBQ_ENGINE=kdb $Q timeline $F --kdb $K fixture.fif.v @50ns --clk fixture.clk 2>/dev/null | grep -q "^# note: no driver statements" && pass || fail "kdb: timeline on interface signal"
expect_exit "timeline no kdb" 3 $Q timeline $F --kdb /nonexistent fixture.p3 @100ns --clk fixture.clk
expect_row "timeline --follow ctrl" $'1\tsrc\tfixture.en2\t1\t52000ps\t-5cyc\t-\t-\t-\t'"$FIXR/fixture.sv:69"$'\t-' $TL --follow fixture.en2
[ "$($TL --follow fixture.en2 2>/dev/null | awk -F'\t' '$3=="fixture.p1"' | wc -l)" -eq 0 ] && pass || fail "timeline --follow leaves default branch"
[ "$($TL --stop fixture.p2 2>/dev/null | awk -F'\t' '$3 ~ /^fixture\.p[01]$/' | wc -l)" -eq 0 ] && pass || fail "timeline --stop"

# fix round 1: src leaves keep selector values, min-register path, value-match branch
LUT=$($Q timeline $F --kdb $K fixture.lut @100ns --clk fixture.clk 2>/dev/null | grep -v '^#' | tail -n +2)
[ "$(printf '%s\n' "$LUT" | wc -l)" -eq 1 ] && pass || fail "lut chain is one row"
printf '%s\n' "$LUT" | awk -F'\t' '$2=="src" && $3=="fixture.lut" && $4=="8'\''h5a" && $7 ~ /fixture\.p1=8'\''h22/ && $8=="-" && $9=="-"' | grep -q . && pass || { fail "lut src leaf with selector input"; printf '%s\n' "$LUT" | sed 's/^/  got:  /'; }
expect_row "path min stages" "total register stages to fixture.p0: 0" $Q path $F --kdb $K fixture.p4 --to fixture.p0
M=$($Q timeline $F --kdb $K fixture.m @100ns --clk fixture.clk 2>/dev/null | grep -v '^#' | tail -n +2 | sed -n 2p | cut -f3)
[ "$M" = "fixture.p1" ] && pass || fail "value-match default branch (got $M)"

# final review: several assignments listed in path's file:line; walk budget 4 x --max
LM0=$(grep -n "ms <= 8'h00" $FIX/fixture.sv | cut -d: -f1)
LM1=$(grep -n "ms <= p1 + 8'h01" $FIX/fixture.sv | cut -d: -f1)
LM2=$(grep -n "ms <= p0;" $FIX/fixture.sv | cut -d: -f1)
$Q path $F --kdb $K fixture.ms 2>/dev/null | grep -qP "^1\treg\tfixture.ms\t\S*fixture.sv:$LM0,$LM1,$LM2\t" && pass || fail "path lists every data statement line"
$Q path $F --kdb $K fixture.p3 2>/dev/null | grep -qP "^0\tcomb\tfixture.p3\t\S*fixture.sv:$L3\t" && pass || fail "path single statement keeps one line"
TRUNC="... walk truncated after 4 signals (raise --max or narrow with --to/--max-stages)"
expect_row "path budget hit" "$TRUNC" $Q path $F --kdb $K fixture.wide --max 1
$Q path $F --kdb $K fixture.p3 --max 1 2>/dev/null | grep -q "walk truncated" && fail "path budget exactly met is not truncated" || pass
expect_row "timeline input budget" "... inputs of fixture.wide truncated after 4 signals (raise --max)" $Q timeline $F --kdb $K fixture.wide @100ns --clk fixture.clk --max 1
W=$($Q timeline $F --kdb $K fixture.wide @100ns --clk fixture.clk --max 1 2>/dev/null | awk -F'\t' '$3=="fixture.wide"{print $7}')
[ "$(printf '%s\n' "$W" | tr ',' '\n' | grep -c '=')" -eq 4 ] && pass || fail "timeline input budget keeps 4 inputs (got $W)"

# ---- fanin: one level of driver signals, their changes merged in time order
FI=$($Q fanin $F --kdb $K fixture.p2 -b 0 -e 100ns 2>/dev/null)
printf '%s\n' "$FI" | head -1 | grep -qx $'time\tsignal\tvalue\trole\tfile:line' && pass || fail "fanin header"
printf '%s\n' "$FI" | grep -qP "^25000ps\tfixture.p1\t8'h22\tdata\t\S*fixture.sv:$L2$" && pass || { fail "fanin p1 data row"; printf '%s\n' "$FI" | sed 's/^/  got:  /'; }
printf '%s\n' "$FI" | grep -qP "^5000ps\tfixture.p1\t8'h11\tdata\t" && pass || fail "fanin p1 every change"
printf '%s\n' "$FI" | grep -qP "^52000ps\tfixture.en2\t1\tctrl\t\S*fixture.sv:$L2$" && pass || fail "fanin en2 ctrl row"
printf '%s\n' "$FI" | grep -qP "^55000ps\tfixture.p2\t8'h22\ttarget\t\S*fixture.sv:$L2$" && pass || fail "fanin p2 target row"
printf '%s\n' "$FI" | grep -qP "^0ps\tfixture.en2\t0\tctrl\t" && pass || fail "fanin value at -b"
[ "$(printf '%s\n' "$FI" | awk -F'\t' '$1=="0ps" {print $4}' | tail -1)" = "target" ] && pass || fail "fanin target after drivers at one time"
[ "$(printf '%s\n' "$FI" | tail -n +2 | cut -f1 | sed 's/ps$//' | sort -n -c 2>&1)" = "" ] && pass || fail "fanin rows in time order"
printf '%s\n' "$FI" | awk -F'\t' 'NR>1 && $1+0>100000' | grep -q . && fail "fanin rows past -e" || pass
FI=$($Q fanin $F --kdb $K fixture.y_w 2>/dev/null)
printf '%s\n' "$FI" | grep -qP "^\d+ps\tfixture.u_sub.a_q\t\S+\tdata\t\S*fixture.sv:$LY$" && pass || { fail "fanin through port"; printf '%s\n' "$FI" | sed 's/^/  got:  /'; }
printf '%s\n' "$FI" | grep -qx "via port: fixture.y_w is driven by fixture.u_sub.y" && pass || fail "fanin via-port note"
printf '%s\n' "$FI" | grep -qP "^\d+ps\tfixture.y_w\t\S+\ttarget\t" && pass || fail "fanin keeps the asked name as target"
FI=$($Q fanin $F --kdb $K fixture.arr_out 2>/dev/null)
for s in fixture.idx 'fixture.arr\[0\]' 'fixture.arr\[1\]'; do
  printf '%s\n' "$FI" | grep -qP "^\d+ps\t$s\t" && pass || { fail "fanin array read lists $s"; printf '%s\n' "$FI" | sed 's/^/  got:  /'; }
done
expect_row "fanin budget" "... drivers of fixture.wide truncated after 4 signals (raise --max)" $Q fanin $F --kdb $K fixture.wide --max 1
$Q fanin $F --kdb $K fixture.cnt 2>/dev/null | awk -F'\t' '$2=="fixture.cnt" && $4!="target"' | grep -q . && fail "fanin self-read is not a driver row" || pass
$Q fanin $F --kdb $K fixture.fif.v 2>/dev/null | grep -qP "^\d+ps\tfixture.u_sub2.a_q\t\S+\tdata\t" && pass || fail "fanin interface member through port"
FSDBQ_ENGINE=kdb $Q fanin $F --kdb $K fixture.fif.v 2>/dev/null | grep -q "^# note: no driver statements" && pass || fail "kdb: fanin no-driver hint"
expect_exit "fanin unknown" 2 $Q fanin $F --kdb $K fixture.nope
expect_exit "fanin no kdb"  3 $Q fanin $F --kdb /nonexistent fixture.p2

# ---- errors (UVM/SVA log parse and signal mapping)
TD=$(dirname $Q)/testdata
expect_row "errors mismatch row" $'1\t215000ps\tUVM_ERROR\tSCB\tuvm_test_top.env.scb\ttb/lab_pkg.sv:112\tn=10 exp=e7d5 got=b280\tMISMATCH output #10 exp=e7d5 got=b280' $Q errors $TD/mismatch.log
expect_row "errors id summary"   $'SCB\t'"$(grep -c 'MISMATCH' $TD/mismatch.log)"$'\t215000ps\t'"$(grep 'MISMATCH' $TD/mismatch.log | tail -1 | sed -E 's/.*@ ([0-9]+):.*/\1/')ps" $Q errors $TD/mismatch.log
expect_row "errors header"       $'row\ttime\tsev\tid\tcomponent\tchecker\tfields\tmessage' $Q errors $TD/mismatch.log
expect_row "errors timeout"      $'1\t300000000ps\tUVM_FATAL\tTIMEOUT\tuvm_test_top\ttb/soc_pkg.sv:174\tsent=32 received=16\tno progress: sent=32 received=16' $Q errors $TD/timeout.log
$Q errors $TD/sva.log 2>/dev/null | grep -qP "^1\t255000ps\tSVA\ttb_top.a_out_hold\t.*\ttb/tb_top.sv:28\t.*started=245000ps.*offending=.*\tOUT_VALID_DROP" && pass || fail "errors sva row"
expect_row "errors no file prefix" $'1\t100000ps\tUVM_ERROR\tNOFILE\tuvm_test_top.env\t-\t-\tsomething broke' $Q errors $TD/nofile.log
expect_row "errors no fsdb block3" $'vif_signal\tfsdb_path\tdut_signal\tvia\tdut_via' $Q errors $TD/mismatch.log
[ "$($Q errors $TD/mismatch.log 2>/dev/null | grep -cx '# note: no FSDB, log times assumed in ps')" -eq 1 ] && pass || fail "errors no fsdb note"
[ "$($Q errors $TD/mismatch.log 2>/dev/null | sed -n '/^vif_signal/,$p' | wc -l)" -eq 2 ] && pass || fail "errors no fsdb block3 only header + (none)"
# $timeformat stamps (unit + decimals) for UVM and SVA lines; unreadable UVM_ERROR lines reported
expect_row "errors timeformat uvm" $'1\t215000ps\tUVM_ERROR\tSCB\tuvm_test_top.env.scb\ttb/lab_pkg.sv:112\tn=10 exp=e7d5 got=b280\tMISMATCH output #10 exp=e7d5 got=b280' $Q errors $TD/timeformat.log
$Q errors $TD/timeformat.log 2>/dev/null | grep -qP "^2\t255000ps\tSVA\ttb_top.a_out_hold\t-\ttb/tb_top.sv:28\tstarted=245000ps offending=.*\tOUT_VALID_DROP: out_valid fell$" && pass || fail "errors timeformat sva"
expect_row "errors timeformat us" $'3\t1500000ps\tUVM_FATAL\tTIMEOUT\tuvm_test_top\ttb/lab_pkg.sv:120\t-\tno progress' $Q errors $TD/timeformat.log
[ "$($Q errors $TD/timeformat.log 2>/dev/null | grep -cxF '# note: 2 UVM_ERROR/FATAL lines not parsed (first: UVM_ERROR: custom report server line the parser cannot read)')" -eq 1 ] && pass || fail "errors unparsed lines reported"
$Q errors $TD/mismatch.log 2>/dev/null | grep -q 'not parsed' && fail "errors summary lines are not unparsed errors" || pass
expect_err "M11 errors missing --fsdb" 1 "fsdbq errors: error: no such FSDB: /nonexistent.fsdb" $Q errors $TD/mismatch.log --fsdb /nonexistent.fsdb
if [ -n "$CASES" ]; then
  expect_row "errors map value" $'out_data\ttb_top.vif.out_data\ttb_top.dut.out_data\tvalue\tslang' $Q errors $CASES/case_7a2/run.log
  $Q errors $CASES/case_c19/run.log 2>/dev/null | grep -qP "^out_data\ttb_top.vif.out_data\ttb_top.dut.out_data\tsrc\tslang$" && pass || fail "errors map src"
  $Q errors $CASES/case_f06/run.log 2>/dev/null | grep -qP "^out_valid\ttb_top.vif.out_valid\ttb_top.dut.out_valid\tsrc\tslang$" && pass || fail "errors map offending"
  expect_row "errors offending dut name" $'-\ttb_top.dut.out_valid\ttb_top.dut.out_valid\tsrc\tname' $Q errors $TD/sva_dut.log --fsdb $CASES/case_f06/novas.fsdb
  expect_row "errors offending vif name"  $'out_ready\ttb_top.vif.out_ready\ttb_top.dut.out_ready\tsrc\tslang' $Q errors $TD/sva_dut.log --fsdb $CASES/case_f06/novas.fsdb
  expect_row "errors bound checker out_valid" $'-\ttb_top.dut.g_lane[2].u_lane.out_valid\ttb_top.dut.g_lane[2].u_lane.out_valid\tsrc\tname' $Q errors $CASES/case_5c7/run.log
  expect_row "errors bound checker out_seq"   $'-\ttb_top.dut.g_lane[2].u_lane.out_seq\ttb_top.dut.g_lane[2].u_lane.out_seq\tsrc\tname' $Q errors $CASES/case_5c7/run.log
  expect_row "errors map name fallback" $'out_data\ttb_top.vif.out_data\ttb_top.dut.out_data\tvalue\tname' $Q errors $CASES/case_7a2/run.log --kdb /nonexistent
  $Q errors $CASES/case_f06/run.log 2>/dev/null | grep -qP "^out_valid\ttb_top.vif.out_valid\ttb_top.dut.out_valid\tsrc\tslang$" && pass || fail "errors map offending dut_via"
  [ "$($Q errors $CASES/case_3e1/run.log 2>/dev/null | grep -cvP '^(row\t|id\t|vif_signal\t|\(none\)$|# )|^$')" -eq 0 ] && pass || fail "errors clean log"
  # m_vif.x / cfg.vif.x handles in checker source; --tb/--vif/--dut instead of tb_top
  V7=$CASES/case_7a2/novas.fsdb
  expect_row "errors m_vif source" $'out_valid\ttb_top.vif.out_valid\ttb_top.dut.out_valid\tsrc\tslang' $Q errors $TD/vifsrc/run.log --fsdb $V7
  expect_row "errors cfg.vif source" $'in_ready\ttb_top.vif.in_ready\ttb_top.dut.in_ready\tsrc\tslang' $Q errors $TD/vifsrc/run.log --fsdb $V7
  expect_row "errors default tb names" $'in_tag\ttb_top.vif.in_tag\ttb_top.dut.in_tag\tname\tslang' $Q errors $TD/tbnames.log --fsdb $V7
  expect_row "errors --vif/--dut" $'in_tag\ttb_top.dut.in_tag\ttb_top.dut.in_tag\tname\tname' $Q errors $TD/tbnames.log --fsdb $V7 --vif tb_top.dut --dut tb_top.dut
  [ "$($Q errors $TD/tbnames.log --fsdb $V7 --tb nosuch 2>/dev/null | sed -n '/^vif_signal/,$p' | wc -l)" -eq 2 ] && pass || fail "errors --tb names the vif/dut scopes"
fi

# ---- v2 errors: exit codes by next step, one stderr format, try lines, daemon = direct
expect_err "unknown option of another cmd" 1 "fsdbq drivers: error: --follow belongs to timeline" $Q drivers $F --kdb $K fixture.p2 --follow fixture.p1
$Q drivers $F fixture.p2 --follow fixture.p1 2>&1 | grep -q '^usage: fsdbq drivers ' && pass || fail "belongs-to prints the subcommand usage"
$Q drivers $F fixture.p2 --frobnicate 2>&1 | grep -q '^usage: fsdbq drivers ' && pass || fail "subcommand usage line"
$Q drivers $F fixture.p2 --frobnicate 2>&1 | grep -qE '\{info,|usage: fsdbq \[-h\]' && fail "top-level usage printed" || pass
expect_exit "near option" 1 $Q timeline $F fixture.p3 @100ns --clk fixture.clk --folow fixture.en2
$Q timeline $F fixture.p3 @100ns --clk fixture.clk --folow fixture.en2 2>&1 | grep -qE '^did you mean: --follow( |$)' && pass || fail "near option lists --follow first"
expect_exit "missing --clk is usage (kdb: nothing to infer it from)" 1 env FSDBQ_ENGINE=kdb $Q timeline $F fixture.p3 @100ns
FSDBQ_ENGINE=kdb $Q timeline $F fixture.p3 @100ns 2>&1 | grep -q '^usage: fsdbq timeline ' && pass || fail "missing --clk prints timeline usage"
expect_err "not found" 2 "fsdbq value: error: signal not found: fixture.cnnt" $Q value $F fixture.cnnt @10ns
$Q value $F fixture.cnnt @10ns 2>&1 | grep -qE '^did you mean: fixture.cnt( |$)' && pass || fail "not found: near names on one line"
expect_err "no such FSDB" 1 "fsdbq info: error: no such FSDB: /nonexistent.fsdb" $Q info /nonexistent.fsdb
BADF=$(mktemp --suffix=.fsdb); echo junk > $BADF; expect_exit "cannot open FSDB is 4" 4 $Q info $BADF; rm -f $BADF
expect_err "internal error one line" 4 "fsdbq info: internal error: RuntimeError: fault injected" env FSDBQ_FAULT=internal $Q info $F
[ "$(FSDBQ_FAULT=internal $Q info $F 2>&1 | grep -c Traceback)" -eq 0 ] && pass || fail "no traceback"
[ "$(FSDBQ_FAULT=internal FSDBQ_DEBUG=1 $Q info $F 2>&1 | grep -c Traceback)" -eq 1 ] && pass || fail "FSDBQ_DEBUG=1 prints the traceback"
expect_exit "unknown command" 1 $Q valeu $F fixture.cnt @10ns
$Q valeu $F fixture.cnt @10ns 2>&1 | grep -qE '^did you mean: value( |$)' && pass || fail "unknown command near"
expect_exit "daemon bad action" 1 $Q daemon frob
timeout 120 env FSDBQ_DAEMON=0 FSDBQ_LICENSE=1@127.0.0.1 $Q info $F >/dev/null 2>&1; [ $? -eq 4 ] && pass || fail "license failure is 4"
# daemon and direct agree (exit code, stdout, stderr)
for c in "value $F fixture.cnnt @10ns" "drivers $F fixture.p2 --follow x" "info /nonexistent.fsdb" "drivers $F --kdb $K fixture.fif.v"; do
  a=$($Q $c 2>&1; echo "rc=$?"); b=$(FSDBQ_DAEMON=0 $Q $c 2>&1; echo "rc=$?"); [ "$a" = "$b" ] && pass || { fail "daemon/direct differ: $c"; diff <(echo "$a") <(echo "$b") | head -5; }; done

# ---- v2 time: units required, @T anywhere, cyc terms, range checks, clipping, relative windows
expect_err "bare number" 1 "fsdbq value: error: bad time '@100000': give a unit" $Q value $F fixture.cnt @100000
[ "$($Q value $F fixture.cnt @100000 2>&1 | grep -c '^try: ')" -eq 1 ] && pass || fail "bare: only the in-range try line"
try_ok $Q value $F fixture.cnt @100000 && pass || fail "bare try runs"
[ "$($Q value $F fixture.cnt @100 2>&1 | grep -c '^try: ')" -eq 2 ] && pass || fail "bare: two try lines"
expect_err "bare -b" 1 "fsdbq changes: error: bad time '3000': give a unit" $Q changes $F fixture.cnt -b 3000
expect_row "zero is fine"   $'fixture.cnt\t8\'hxx'   $Q value $F fixture.cnt @0
expect_row "@ anywhere"     $'fixture.cnt\t8\'h09'   $Q value $F @100ns fixture.cnt
expect_row "--at"           $'fixture.cnt\t8\'h09'   $Q value $F fixture.cnt --at 100ns
expect_row "@T-1ps"         $'fixture.cnt\t8\'h08'   $Q value $F fixture.cnt @95000ps-1ps
expect_row "@T+1cyc"        $'fixture.cnt\t8\'h0a'   $Q value $F fixture.cnt @100ns+1cyc --clk fixture.clk
expect_row "@T-2cyc"        $'fixture.cnt\t8\'h08'   $Q value $F fixture.cnt @100ns-2cyc --clk fixture.clk
expect_row "@T+1cyc-1ps"    $'fixture.cnt\t8\'h09'   $Q value $F fixture.cnt @100ns+1cyc-1ps --clk fixture.clk
expect_err "two times" 1 "fsdbq value: error: more than one time: @1ns @2ns" $Q value $F fixture.cnt @1ns @2ns
expect_err "past end" 1 "fsdbq value: error: @200ns = 200000ps is past end 160000ps" $Q value $F fixture.cnt @200ns
expect_err "edges short" 1 "fsdbq value: error: @100ns+7cyc: only 6 rising edges after 100000ps" $Q value $F fixture.cnt @100ns+7cyc --clk fixture.clk
expect_err "cyc no clk" 1 "fsdbq value: error: cyc needs --clk" $Q value $F fixture.cnt @100ns+1cyc
expect_err "P9 begin after end" 1 "fsdbq changes: error: window begin 3000000ps is after end 2000000ps" $Q changes $F fixture.cnt -b 3us -e 2us
expect_err "no overlap" 1 "fsdbq changes: error: window 500000ps..600000ps is outside the dump 0ps..160000ps" $Q changes $F fixture.cnt -b 500ns -e 600ns
expect_row "clipped note" '# window clipped to 100000ps..160000ps' $Q changes $F fixture.cnt -b 100ns -e 1us
$Q changes $F fixture.cnt -b 100ns 2>/dev/null | grep -q '^# window' && fail "default end is not a clip" || pass
R=$($Q changes $F fixture.clk @100ns -b -2cyc -e +1cyc --clk fixture.clk 2>/dev/null | cut -f1)
printf '%s\n' "$R" | grep -qx 85000ps && printf '%s\n' "$R" | grep -qx 105000ps && ! printf '%s\n' "$R" | grep -qx 110000ps && pass || { fail "relative window"; printf '%s\n' "$R" | head -12 | sed 's/^/  got:  /'; }
expect_err "relative needs @T" 1 "fsdbq changes: error: -2cyc is relative: give @T" $Q changes $F fixture.clk -b -2cyc --clk fixture.clk
expect_row "relative clipped" '# window clipped to 0ps..105000ps' $Q changes $F fixture.clk @100ns -b -20cyc -e +1cyc --clk fixture.clk
expect_row "relative clipped end" '# window clipped to 95000ps..160000ps' $Q changes $F fixture.clk @100ns -b -1cyc -e +20cyc --clk fixture.clk
expect_err "M5 -b past last edge" 1 "fsdbq changes: error: -b +7cyc: only 6 rising edges after 100000ps" $Q changes $F fixture.clk @100ns -b +7cyc --clk fixture.clk
expect_err "M5 -e before first edge" 1 "fsdbq changes: error: -e -20cyc: only 10 rising edges before 100000ps" $Q changes $F fixture.clk @100ns -e -20cyc --clk fixture.clk
expect_err "M5 absolute -b past last edge" 1 "fsdbq changes: error: -b 150ns+2cyc: only 1 rising edges after 150000ps" $Q changes $F fixture.clk -b 150ns+2cyc --clk fixture.clk
R=$($Q changes $F fixture.cnt @100ns -b -20ns -e +20ns 2>/dev/null | grep -v '^#' | cut -f1 | grep 'ps$')
[ "$(printf '%s\n' "$R" | head -1)" = 80000ps ] && [ "$(printf '%s\n' "$R" | tail -1)" = 115000ps ] && pass || fail "relative time window"
expect_exit "xscan needs @T" 1 $Q xscan $F fixture
expect_exit "value needs @T" 1 $Q value $F fixture.cnt

# ---- v2 rel: '# at' anchor line and rel offsets (cycles by counting edges, or time)
TLR=$($Q timeline $F fixture.p3 @100ns --clk fixture.clk 2>/dev/null)
printf '%s\n' "$TLR" | grep '^# at ' | grep -qx '# at 100000ps clk fixture.clk period 10000ps' && pass || fail "timeline # at"
for x in "fixture.p3 -4cyc" "fixture.p2 -4cyc" "fixture.p1 -7cyc" "fixture.p0 -8cyc"; do set -- $x
  printf '%s\n' "$TLR" | awk -F'\t' -v s=$1 -v r=$2 '$3==s && $6==r' | grep -q . && pass || fail "produced_rel $1"; done
CH="$Q changes $F fixture.cnt @100ns -b 80ns -e 120ns"
expect_row "rel cyc before"   $'80000ps\t-2cyc\t8\'h07'    $CH --clk fixture.clk
expect_row "rel cyc 0"        $'95000ps\t0cyc\t8\'h09'     $CH --clk fixture.clk
expect_row "rel cyc after"    $'105000ps\t+1cyc\t8\'h0a'   $CH --clk fixture.clk
expect_row "rel time default" $'85000ps\t-15000ps\t8\'h08' $CH
expect_row "rel none"         $'85000ps\t8\'h08'           $CH --clk fixture.clk --rel none
expect_err "rel cyc no clk" 1 "fsdbq changes: error: --rel cyc needs --clk" $CH --rel cyc
expect_row "anchor-only note" '# note: @T sets only the rel column; the window is -b/-e' $CH
$Q changes $F fixture.clk @100ns -b -2cyc -e +1cyc --clk fixture.clk 2>/dev/null | grep -q '^# note: @T sets only' && fail "relative window: no @T-only note" || pass
expect_row "no anchor no rel" $'time\tvalue'               $Q changes $F fixture.cnt -b 80ns -e 120ns
expect_row "rel needs @T note" '# note: --rel needs @T; no rel column' $Q changes $F fixture.cnt -b 80ns -e 120ns --rel time
expect_row "value # at"       '# at 100000ps'              $Q value $F fixture.cnt @100ns
expect_row "value # at clk"   '# at 100000ps clk fixture.clk' $Q value $F fixture.cnt @100ns --clk fixture.clk
expect_row "hs rel first"     $'first_transfer\t55000ps\t-4cyc'     $Q hs $F $HS @100ns
expect_row "hs rel stall e"   $'longest_stall_end\t155000ps\t+6cyc' $Q hs $F $HS @100ns
expect_row "hs plain key"     $'transfers\t5'                        $Q hs $F $HS @100ns
expect_row "last-activity default anchor" '# at 160000ps'           $Q last-activity $F fixture
expect_row "last-activity cyc" $'fixture.rst_n\t12000ps\t-15cyc\t1' $Q last-activity $F fixture --clk fixture.clk
expect_row "last-activity @T"  $'fixture.cnt\t95000ps\t0cyc\t8\'h09' $Q last-activity $F fixture @100ns --clk fixture.clk
expect_row "xtrace rel header" $'depth\tsignal\tchanged\trel\tfile:line\tcause' $Q xtrace $F fixture.xreg @80ns
expect_row "sample rel"       $'2\t25000ps\t-7cyc\t8\'h01' $Q sample $F --clk fixture.clk -e 30ns fixture.cnt @100ns
expect_row "fanin rel"        $'25000ps\t-7cyc\tfixture.p1\t8\'h22\tdata\t'"$(cd /tmp; echo $FIX)/fixture.sv:$L2" bash -c "cd /tmp && $Q fanin $F --kdb $K fixture.p2 @100ns -b 0 -e 100ns --clk fixture.clk"
expect_row "find rel"         $'40000ps\t-60000ps\t8\'h5a' $Q find $F fixture.xreg --eq 5a @100ns

# ---- v2 values: one literal rule for --eq and --when; ambiguous numbers refused with try lines
for v in "8'h5a" "'h5a" 0x5a 5a "'d90" "8'b01011010"; do expect_row "eq $v" $'40000ps\t8\'h5a' $Q find $F fixture.xreg --eq "$v"; done
expect_err "eq ambiguous" 1 "fsdbq find: error: ambiguous value '10': write 'h10 (hex) or 'd10 (decimal)" $Q find $F fixture.cnt --eq 10
[ "$($Q find $F fixture.cnt --eq 10 2>&1 | grep -c '^try: ')" -eq 2 ] && pass || fail "eq ambiguous: two try lines"
try_ok $Q find $F fixture.cnt --eq 10 && pass || fail "eq try runs"
expect_err "eq x" 1 "fsdbq find: error: value '1x' has x/z: use find --x" $Q find $F fixture.xreg --eq 1x
expect_err "eq x literal" 1 "fsdbq find: error: value '8'h5x' has x/z: use find --x" $Q find $F fixture.xreg --eq "8'h5x"
expect_err "P11 when bare hex" 1 "fsdbq sample: error: bare hex '97d1' in --when: write 'h97d1" $Q sample $F --clk fixture.clk --when 'fixture.cnt == 97d1' fixture.cnt
expect_err "P12 when ambiguous" 1 "fsdbq sample: error: ambiguous value '10': write 'h10 (hex) or 'd10 (decimal)" $Q sample $F --clk fixture.clk --when 'fixture.cnt == 10' fixture.cnt
try_ok $Q sample $F --clk fixture.clk --when 'fixture.cnt == 10' fixture.cnt && pass || fail "when try with a quote runs"
expect_row "when verilog literal" $'6\t65000ps\t8\'h05' $Q sample $F --clk fixture.clk --when "fixture.cnt == 8'h05" fixture.cnt
expect_row "when decimal literal" $'6\t65000ps\t8\'h05' $Q sample $F --clk fixture.clk --when "fixture.cnt == 'd5" fixture.cnt
expect_row "when one digit" $'6\t65000ps\t8\'h05' $Q sample $F --clk fixture.clk --when 'fixture.cnt == 5' fixture.cnt

# ---- v2 names: --depth, --grep substring + --re, several SIGs, --follow/--stop checked
expect_row "sigs grep substring" $'fixture.cnt\t8' $Q sigs $F fixture --grep cnt
expect_row "sigs grep not regex" '(none)'          $Q sigs $F fixture --grep 'c.t'
expect_row "sigs --re"           $'fixture.cnt\t8' $Q sigs $F fixture --re 'c.t$'
expect_exit "bad --re" 1 $Q sigs $F fixture --re '['
$Q sigs $F fixture --re '[' 2>&1 | grep -q '^fsdbq sigs: error: bad --re: ' && pass || fail "bad --re message"
[ "$($Q last-activity $F fixture --depth 1 2>/dev/null | grep -c '^fixture.u_sub\.')" -gt 0 ] && pass || fail "last-activity --depth 1"
[ "$($Q last-activity $F fixture 2>/dev/null | grep -c '^fixture.u_sub\.')" -eq 0 ] && pass || fail "last-activity default depth 0"
[ "$($Q last-activity $F fixture --recursive 2>/dev/null | wc -l)" -eq "$($Q last-activity $F fixture --depth 99 2>/dev/null | wc -l)" ] && pass || fail "--recursive = unlimited"
expect_exit "depth-limit renamed" 1 $Q xtrace $F fixture.xreg @80ns --depth-limit 3
$Q xtrace $F fixture.xreg @80ns --depth-limit 3 2>&1 | grep -qE '^did you mean: --depth( |$)' && pass || fail "depth-limit suggests --depth"
MC=$($Q changes $F fixture.valid fixture.ready -e 60ns 2>/dev/null)
printf '%s\n' "$MC" | head -1 | grep -qx $'time\tsignal\tvalue' && pass || fail "multi changes header"
[ "$(printf '%s\n' "$MC" | tail -n +2 | cut -f1 | sed 's/ps$//' | sort -n -c 2>&1)" = "" ] && pass || fail "multi changes time order"
printf '%s\n' "$MC" | awk -F'\t' '$1=="0ps"{print $2}' | tr '\n' ' ' | grep -qx 'fixture.valid fixture.ready ' && pass || fail "multi changes: argument order within one time"
$Q drivers $F fixture.p2 fixture.p3 2>/dev/null | head -1 | grep -qx $'signal\tkind\tfile:line\tstatement\treads' && pass || fail "multi drivers header"
$Q drivers $F fixture.p2 fixture.p3 2>/dev/null | grep -qP '^fixture.p3\tdata\t' && pass || fail "multi drivers rows name the signal"
$Q loads $F fixture.p1 fixture.p2 2>/dev/null | head -1 | grep -qx $'signal\tkind\tfile:line\tstatement\tdrives' && pass || fail "multi loads header"
expect_row "single drivers keeps header" $'kind\tfile:line\tstatement\treads' $Q drivers $F fixture.p2
expect_exit "hs --valid not found" 2 $Q hs $F --clk fixture.clk --valid fixture.nosuch --ready fixture.ready
expect_err "P10 follow not found" 2 "fsdbq timeline: error: signal not found: fixture.nosuch" $Q timeline $F fixture.p3 @100ns --clk fixture.clk --follow fixture.nosuch
expect_exit "stop not found" 2 $Q timeline $F fixture.p3 @100ns --clk fixture.clk --stop fixture.nosuch
expect_row "follow not read note" '# note: --follow fixture.q0: no stage of this chain reads it' $Q timeline $F fixture.p3 @100ns --clk fixture.clk --follow fixture.q0
$Q timeline $F fixture.p3 @100ns --clk fixture.clk --follow fixture.en2 2>/dev/null | grep -q '^# note: --follow' && fail "follow that is read: no note" || pass

# ---- v2 common options: every FSDB command takes them, unused ones noted; -h examples
expect_row "ignores --clk" '# note: drivers ignores --clk' $Q drivers $F fixture.p2 --clk fixture.clk
expect_row "ignores --max" '# note: info ignores --max'     $Q info $F --max 5
expect_row "value ignores -b" '# note: value ignores -b'   $Q value $F fixture.cnt @100ns -b 10ns
expect_row "ignored still answers" $'fixture.cnt\t8\'h09'  $Q value $F fixture.cnt @100ns -b 10ns
expect_row "drivers ignores @T" '# note: drivers ignores --at' $Q drivers $F fixture.p2 @10ns
expect_err "sample needs --clk (kdb: nothing to infer it from)" 1 "fsdbq sample: error: sample needs --clk" env FSDBQ_ENGINE=kdb $Q sample $F fixture.cnt
expect_err "hs needs --clk" 1 "fsdbq hs: error: hs needs --clk" $Q hs $F --valid fixture.valid --ready fixture.ready
$Q drivers -h 2>/dev/null | grep -q '^  fsdbq drivers F ' && pass || fail "-h examples"
expect_err "unknown option still an error" 1 "fsdbq drivers: error: --follow belongs to timeline" $Q drivers $F fixture.p2 --follow fixture.p1

# ---- v2 for fsdbrc: timeline/errors '# fsdb', '# at ... period', timeline loc
TLF=$(cd $FIX && $Q timeline fixture.fsdb fixture.p3 @100ns --clk fixture.clk 2>/dev/null)
printf '%s\n' "$TLF" | grep '^# ' | sed -n 1p | grep -qxF "# fsdb $FIX/fixture.fsdb scale 1ps begin 0ps end 160000ps" && pass || { fail "timeline # fsdb"; printf '%s\n' "$TLF" | head -3 | sed 's/^/  got:  /'; }
printf '%s\n' "$TLF" | grep '^# ' | sed -n 2p | grep -qxF '# at 100000ps clk fixture.clk period 10000ps' && pass || fail "timeline # at period"
printf '%s\n' "$TLF" | grep -qx $'stage\tkind\tsignal\tvalue\tproduced\tproduced_rel\tinputs@produce\texpected_cyc\tactual_cyc\tloc\tnote' && pass || fail "timeline header has loc"
printf '%s\n' "$TLF" | awk -F'\t' '$3=="fixture.p2"{print $10}' | grep -qx 'fixture.sv:71' && pass || fail "timeline loc relative"
(cd $FIX && $Q timeline fixture.fsdb fixture.ms @100ns --clk fixture.clk 2>/dev/null) | awk -F'\t' '$3=="fixture.ms"{print $10}' | grep -qx "fixture.sv:$LM1,$LM2" && pass || fail "timeline loc = data statements that read"
$Q errors $CASES/case_2d8/run.log 2>/dev/null | grep '^# ' | grep -q '^# fsdb .*/case_2d8/novas.fsdb scale ' && pass || fail "errors # fsdb"
$Q errors $TD/mismatch.log 2>/dev/null | grep -q '^# fsdb' && fail "errors without FSDB has no # fsdb" || pass
$Q timeline $F fixture.p3 @100ns --clk fixture.clk 2>/dev/null | grep '^#' | grep -qP '\t' && fail "tab in a comment line" || pass

# ---- v2 cells: units on times, width and radix on values, - for empty, (none) rows, relative file:line
expect_row "R2 slice"        $'fixture.cnt[3:0]\t4\'h9'   $Q value $F 'fixture.cnt[3:0]' @100ns
expect_row "R2 1-bit"        $'fixture.valid\t1'          $Q value $F fixture.valid @55ns
expect_row "R2 8-bit"        $'fixture.cnt\t8\'h09'       $Q value $F fixture.cnt @100ns
expect_row "R4 window none"  '(none in 0ps..30000ps)'     $Q find $F fixture.xreg --eq "'h77" -e 30ns
expect_row "R4 plain none"   '(none)'                     $Q sigs $F fixture --grep nosuchname
(cd $FIX && $Q drivers fixture.fsdb fixture.p2 2>/dev/null) | grep -qP '^data\tfixture.sv:71\t' && pass || fail "R5 relative file:line"
(cd /tmp && $Q drivers $F fixture.p2 2>/dev/null) | grep -qP "^data\t$FIX/fixture.sv:71\t" && pass || fail "R5 absolute outside cwd"
(cd $FIX && $Q info fixture.fsdb 2>/dev/null) | grep -qx $'file\tfixture.fsdb' && pass || fail "R5 info file"
expect_row "errors row header" $'row\ttime\tsev\tid\tcomponent\tchecker\tfields\tmessage' $Q errors $TD/mismatch.log
expect_row "errors id header"  $'id\tcount\tfirst\tlast'  $Q errors $TD/mismatch.log
expect_row "errors no fsdb note" '# note: no FSDB, log times assumed in ps' $Q errors $TD/mismatch.log
expect_row "errors empty block 3" '(none)'                $Q errors $TD/mismatch.log
expect_row "info begin"      $'begin\t0ps'                $Q info $F
$Q timeline $F --kdb $K fixture.p3 @100ns --clk fixture.clk 2>/dev/null | awk -F'\t' '$3=="fixture.p3"{print $NF}' | grep -qx -- '-' && pass || fail "R3 empty note is -"

# ---- timeline on the cases: part-select reads, one register per base vector
OUT=$(mktemp -d)
if [ -n "$CASES" ]; then
  # part-select reads (KDB prints them unqualified) are inputs and can be followed
  C=$CASES/case_7a2
  $Q timeline $C/novas.fsdb tb_top.dut.out_data @214999ps --clk tb_top.clk 2>/dev/null > $OUT/ps.tsv
  awk -F'\t' '$3=="tb_top.dut.s2_data" && $7 ~ /tb_top\.dut\.s1_data\[11:0\]=12'\''h5c6/' $OUT/ps.tsv | grep -q . && pass || fail "timeline part-select read in inputs"
  $Q path $C/novas.fsdb tb_top.dut.s2_data --max-stages 2 2>/dev/null | awk -F'\t' '$3=="tb_top.dut.s1_data[11:0]"' | grep -q . && pass || fail "path part-select read"
  # default chain on 7a2 after the part-select fix: mem[1] after the symptom, latest-produced
  # s1_data[11:0] at stage 3; --follow s1_tag reaches the s1_tag stage (same-value older write)
  expect_row "7a2 default row 1" $'1\treg\ttb_top.dut.mem[1]\t16\'hb280\t185000ps\t-2cyc\ttb_top.dut.s2_data=16\'hb280\t1\t1\t'"${CASES#$HOME/}/case_7a2/rtl/lab_pipe.sv:91"$'\t-' cat $OUT/ps.tsv
  expect_row "7a2 default stage 3" $'3\treg\ttb_top.dut.s1_data[11:0]\t12\'h5c6\t165000ps\t-4cyc\ttb_top.dut.in_data=16\'h75c6\t1\t1\t'"${CASES#$HOME/}/case_7a2/rtl/lab_pipe.sv:49"$'\t-' cat $OUT/ps.tsv
  expect_row "7a2 --follow s1_tag" $'3\treg\ttb_top.dut.s1_tag\t4\'he\t135000ps\t-7cyc\ttb_top.dut.tag_q=4\'hb,tb_top.dut.in_tag=4\'he,tb_top.dut.count=3\'h1\t1\t1\t'"${CASES#$HOME/}/case_7a2/rtl/lab_pipe.sv:50"$'\t-' $Q timeline $C/novas.fsdb tb_top.dut.out_data @214999ps --clk tb_top.clk --follow tb_top.dut.s1_tag
  # a part-select read and its base vector are one register: stage counted once
  C=$CASES/case_9e3
  HS=$($Q timeline $C/novas.fsdb tb_top.dut.u_rob.out_valid @305100ps --clk tb_top.clk --follow tb_top.dut.u_rob.rd_slot 2>/dev/null)
  [ "$(printf '%s\n' "$HS" | awk -F'\t' '$3 ~ /^tb_top\.dut\.u_rob\.head_seq/ {print $1}' | sort -u)" = "1" ] && pass || { fail "timeline head_seq[3:0] + head_seq one stage"; printf '%s\n' "$HS" | sed 's/^/  got:  /'; }
  [ "$($Q path $C/novas.fsdb tb_top.dut.u_rob.rd_slot --max-stages 3 2>/dev/null | awk -F'\t' '$3 ~ /^tb_top\.dut\.u_rob\.head_seq/ {print $1}' | sort -u)" = "1" ] && pass || fail "path head_seq[3:0] + head_seq one stage"
fi

# ---- rc moved to fsdbrc (no license, no Verdi): fsdbq rc says the fsdbrc command
RD=$(dirname $Q); [ -e $RD/fsdbrc ] || RD=$(cd $RD/../fsdb-rc && pwd)   # flat tool dir, or the skills
expect_err "rc moved" 1 "fsdbq rc: error: rc moved to fsdbrc (no license, no Verdi)" $Q rc $F --timeline $OUT/tl.tsv --clk fixture.clk -o $OUT/s.rc --check
expect_err "rc try is the fsdbrc command" 1 "try: $RD/fsdbrc --timeline $OUT/tl.tsv -o $OUT/s.rc" $Q rc $F --timeline $OUT/tl.tsv --clk fixture.clk -o $OUT/s.rc --check
[ "$($Q rc $F --timeline $OUT/tl.tsv --clk fixture.clk --log $TD/mismatch.log -o $OUT/s.rc 2>&1 | grep -c '^try: ')" -eq 2 ] && pass || fail "rc --log two try lines"
expect_err "rc --log first try" 1 "try: $Q errors $TD/mismatch.log > $OUT/err.tsv" $Q rc $F --timeline $OUT/tl.tsv --clk fixture.clk --log $TD/mismatch.log -o $OUT/s.rc
$Q rc $F --verify $OUT/s.rc 2>&1 | grep -q 'rc --verify is gone: fsdbrc never starts Verdi' && pass || fail "rc --verify gone"
$Q timeline $F fixture.p3 @100ns --clk fixture.clk > $OUT/tl.tsv 2>/dev/null
try_ok $Q rc $F --timeline $OUT/tl.tsv --clk fixture.clk -o $OUT/s.rc && grep -q '^addGroup "STAGE 2 fixture"' $OUT/s.rc && pass || fail "rc try runs fsdbrc"

# ---- enum / struct (testdata/enum_struct/es.sv)
ES=$(dirname $Q)/testdata/enum_struct/es.fsdb
ES_END=$($Q info $ES 2>/dev/null | sed -n 's/^end\t\([0-9]*\)ps$/\1/p')
expect_row "enum idle"      $'es.st\t2\'h0(IDLE)' $Q value $ES es.st @5ns
expect_row "enum run"       $'es.st\t2\'h2(RUN)'  $Q value $ES es.st @15ns
expect_row "enum not a literal" $'es.st\t2\'h1' $Q value $ES es.st @25ns
expect_row "enum x"         $'es.st\t2\'hx'     $Q value $ES es.st @35ns
expect_row "enum --bin"     $'es.st\t2\'b11(DONE)' $Q value $ES es.st @45ns --bin
expect_row "enum slice"     $'es.st[1:0]\t2\'h2' $Q value $ES 'es.st[1:0]' @15ns
expect_row "enum field"     $'es.pk.s\t2\'h3(DONE)' $Q value $ES es.pk.s @15ns
expect_row "changes enum"   $'10000ps\t2\'h2(RUN)' $Q changes $ES es.st
expect_row "changes enum x" $'30000ps\t2\'hx'   $Q changes $ES es.st
expect_row "sample enum"    $'1\t15000ps\t2\'h2(RUN)' $Q sample $ES --clk es.clk -e 20ns es.st
expect_row "last enum"      $'es.st	40000ps	'"$(( 40000 - ES_END ))ps"$'	2\'h3(DONE)' $Q last-activity $ES es
expect_row "packed struct"    $'es.pk\t{a=4\'h5,s=2\'h3(DONE),b=1}'   $Q value $ES es.pk @15ns
expect_row "struct x field"   $'es.pk\t{a=4\'hx,s=2\'h3(DONE),b=1}'   $Q value $ES es.pk @25ns
expect_row "struct --bin"     $'es.pk\t{a=4\'b0101,s=2\'b11(DONE),b=1}' $Q value $ES es.pk @15ns --bin
expect_row "unpacked struct"  $'es.up\t{x=8\'h3c,s=2\'h2(RUN)}'        $Q value $ES es.up @15ns
expect_row "enum array"       $'es.arr\t{[0]=2\'h0(IDLE),[1]=2\'h2(RUN)}' $Q value $ES es.arr @5ns
expect_row "struct array"     $'es.pka\t{[0]={a=4\'h0,s=2\'h0(IDLE),b=0},[1]={a=4\'h0,s=2\'h2(RUN),b=0}}' $Q value $ES es.pka @15ns
expect_row "plain array"      $'es.mem\t{[0]=8\'h11,[1]=8\'h22}'       $Q value $ES es.mem @5ns
expect_row "changes struct"   $'10000ps\t{a=4\'h5,s=2\'h3(DONE),b=1}' $Q changes $ES es.pk
expect_row "xscan struct"     $'es.pk\t20000ps\t-5000ps\t{a=4\'hx,s=2\'h3(DONE),b=1}' $Q xscan $ES es @25ns
expect_row "find literal"     $'10000ps\t2\'h2(RUN)' $Q find $ES es.st --eq RUN
expect_row "find hex on enum" $'10000ps\t2\'h2(RUN)' $Q find $ES es.st --eq 2
expect_row "find literal last" $'40000ps\t2\'h3(DONE)' $Q find $ES es.st --eq DONE
out=$($Q find $ES es.st --eq NOPE 2>/dev/null); rc=$?
[ $rc -eq 0 ] && printf '%s\n' "$out" | grep -q 'literals seen: IDLE, RUN, DONE' && pass || fail "find unknown literal note (rc=$rc: $out)"
[ "$($Q find $ES es.st --eq NOPE 2>/dev/null | grep -vc '^#')" -eq 2 ] && pass || fail "find unknown literal: header and (none)"
expect_row "sigs struct width"  $'es.pk\t7'   $Q sigs $ES es
expect_row "sigs unpacked struct" $'es.up\t10' $Q sigs $ES es
expect_row "sigs enum width"    $'es.st\t2'   $Q sigs $ES es
expect_row "sigs array count"   $'es.pka\t2'  $Q sigs $ES es
expect_row "find printed enum"   $'10000ps\t2\'h2(RUN)'      $Q find $ES es.st --eq "2'h2(RUN)"
expect_row "find printed struct" $'10000ps\t{a=4\'h5,s=2\'h3(DONE),b=1}' $Q find $ES es.pk --eq "{a=4'h5,s=2'h3(DONE),b=1}"
expect_row "find printed --bin struct" $'10000ps\t{a=4\'h5,s=2\'h3(DONE),b=1}' $Q find $ES es.pk --eq "{a=4'b0101,s=2'b11(DONE),b=1}"
expect_row "sigs struct with array field" $'es.sa\t17' $Q sigs $ES es
expect_row "descending array order" $'es.memd\t{[1]=8\'h33,[0]=8\'h44}' $Q value $ES es.memd @5ns
expect_row "packed enum array"      $'es.pe\t{[1]=2\'h2(RUN),[0]=2\'h0(IDLE)}' $Q value $ES es.pe @5ns

# ---- class objects moved to objq (no license): objs and object field names exit 1 before
# the license is checked out, with the objq command; fsdbq never builds or runs fsdbobj
CLS=$(dirname $Q)/testdata/class_obj
U=$CLS/uvm.fsdb
expect_err "objs moved" 1 "fsdbq objs: error: class objects moved to objq (no license)" $Q objs $U
try_ok $Q objs $U && pass || fail "objs try runs objq list"
expect_err "objs OBJ @T moved" 1 "try: $(dirname $Q)/objq fields $U my_sb@1 @25000ps" $Q objs $U my_sb@1 @25000ps
expect_exit "obj field moved" 1 $Q value $U my_sb@1.match_cnt @25000ps
expect_err "obj field try" 1 "try: $(dirname $Q)/objq value $U my_sb@1.match_cnt @25000ps" $Q value $U my_sb@1.match_cnt @25000ps
try_ok $Q value $U my_sb@1.match_cnt @25000ps && pass || fail "obj field try runs objq value"
try_ok $Q value $U my_sb@1.match_cnt @25000ps -b 0 --rel time --kdb /nonexistent && pass || fail "obj field try leaves out the options objq refuses"
expect_err "objs two objects" 1 "fsdbq objs: error: give at most one object" $Q objs $U my_sb@1 my_item@3 @25000ps
expect_err "obj and RTL mixed" 1 "fsdbq value: error: read RTL signals with fsdbq and class object fields with objq: my_sb@1.match_cnt" $Q value $U tb_top.clk my_sb@1.match_cnt @0
expect_err "obj field has no driver" 1 "fsdbq drivers: error: class object field has no RTL driver: my_sb@1.match_cnt (objq reads class objects)" $Q drivers $U my_sb@1.match_cnt
timeout 120 env FSDBQ_DAEMON=0 FSDBQ_LICENSE=1@127.0.0.1 $Q value $U my_sb@1.match_cnt @0 >/dev/null 2>&1; r=$?
[ $r -eq 1 ] && pass || fail "obj field exits 1 before the license (rc=$r, 4 = license tried)"
# in daemon mode (the default) too: the client runs them directly, no server (and its license) starts
RDO=$OUT/rundir
FSDBQ_RUNDIR=$RDO $Q value $U my_sb@1.match_cnt @0 >/dev/null 2>&1; r1=$?
FSDBQ_RUNDIR=$RDO $Q objs $U >/dev/null 2>&1; r2=$?
[ $r1 -eq 1 ] && [ $r2 -eq 1 ] && [ ! -e $RDO ] && ! pgrep -u "$USER" -f -- "--serve $RDO/" >/dev/null && pass \
  || { fail "daemon mode: obj field and objs exit 1 without a server (rc=$r1 $r2)"; ls -la $RDO 2>&1 | sed 's/^/  got:  /'; }
out=$($Q value $U uvm_test_top.env.sb.match_cnt @0 2>&1); r=$?
[ $r -eq 2 ] && printf '%s\n' "$out" | grep -q 'are read by objq' && pass || { fail "UVM path: rc 2 and the objq note (rc=$r)"; printf '%s\n' "$out" | head -5 | sed 's/^/  got:  /'; }
expect_row "RTL value in an FSDB with objects" $'tb_top.clk\t0' $Q value $U tb_top.clk @0
$Q value $U tbtop.clk @0 >/dev/null 2>$OUT/tb.err; r=$?
[ $r -eq 2 ] && grep -qE '^did you mean: (.* )?tb_top.clk( |$)' $OUT/tb.err && pass \
  || { fail "misspelled RTL name in an FSDB with objects: rc 2, did you mean tb_top.clk (rc=$r)"; head -4 $OUT/tb.err | sed 's/^/  err:  /'; }
$Q value $F fixture.cnnt @10ns 2>&1 | grep -q 'read by objq' && fail "RTL-only FSDB: no objq note" || pass
for c in "objs $U" "value $U my_sb@1.match_cnt @0" "value $U uvm_test_top.env.sb.match_cnt @0" "drivers $U my_sb@1.match_cnt"; do
  OBJQ_CXX=false OBJQ_BUILDDIR=$OUT/nb FSDBQ_DAEMON=0 $Q $c >/dev/null 2>&1
done
[ ! -e $OUT/nb ] && pass || fail "fsdbq builds no fsdbobj"
# ---- background server: same answers as a direct run, FSDB/KDB kept, stop/restart
if [ "${FSDBQ_DAEMON:-1}" != 0 ]; then
  $Q drivers $F fixture.u_sub.y > $OUT/srv.txt 2>&1
  FSDBQ_DAEMON=0 $Q drivers $F fixture.u_sub.y > $OUT/dir.txt 2>&1
  cmp -s $OUT/srv.txt $OUT/dir.txt && pass || fail "server output == direct output"
  ST=$($Q daemon status)
  printf '%s\n' "$ST" | grep -qx "fsdb"$'\t'"$(readlink -f $F)" && pass || fail "server keeps the FSDB open"
  printf '%s\n' "$ST" | grep -qx "slang"$'\t'"$(readlink -f $FIX/simv.daidir)" && pass || fail "server keeps the slang index"
  P=$(printf '%s\n' "$ST" | awk '$1=="pid"{print $2}')
  $Q info $F >/dev/null 2>&1
  [ "$($Q daemon status | awk '$1=="pid"{print $2}')" = "$P" ] && pass || fail "second call reuses the server"
  $Q daemon stop >/dev/null; ! kill -0 "$P" 2>/dev/null && pass || fail "daemon stop ends the server"
  expect_row "server restarts" $'top\tfixture' $Q info $F
  printf '%s\n' "$($Q daemon status)" | grep -q "^exits_in"$'\t' && pass || fail "status shows exits_in"
  # idle exit counts from the last command; status calls do not keep it alive
  $Q daemon stop >/dev/null
  FSDBQ_IDLE=3 $Q info $F >/dev/null 2>&1
  P=$($Q daemon status | awk '$1=="pid"{print $2}')
  sleep 2; $Q daemon status >/dev/null; sleep 2
  [ -n "$P" ] && ! kill -0 "$P" 2>/dev/null && pass || fail "idle exit not extended by status"
  $Q daemon stop >/dev/null
fi
# ---- M4: a reader that closes the pipe early: no traceback, no internal error, exit 0, daemon and direct alike
for mode in 1 0; do
  r=$( (FSDBQ_DAEMON=$mode $Q changes $F fixture.clk --max 0 2>$OUT.pipe.err; echo $? >$OUT.pipe.rc) | true; sleep 1; cat $OUT.pipe.rc)
  if [ "$r" = 0 ] && ! grep -qE 'Traceback|internal error' $OUT.pipe.err; then pass; else fail "M4 closed pipe (daemon=$mode rc=$r)"; head -3 $OUT.pipe.err | sed 's/^/  err:  /'; fi
  rm -f $OUT.pipe.err $OUT.pipe.rc
done
rm -rf $OUT

rm -rf "$FSDBQ_CACHE"
echo "pass=$NPASS fail=$NFAIL"
[ $NFAIL -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NFAIL"; exit 1; }
