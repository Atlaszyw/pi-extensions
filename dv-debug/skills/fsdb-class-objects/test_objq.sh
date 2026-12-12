#!/usr/bin/env bash
# Tests for objq and its fsdbobj helper. Runs ON THU, with the license variables pointing
# nowhere (objq must not need a license):
#   cat test_objq.sh | ssh THU 'bash -s -- ~/Tools/fsdb_tool_dev ~/Projects/fsdb_debug_lab/fixture [~/Tools/fsdb_tool_dev/big]'
# <tooldir> holds objq, build_fsdbobj.sh and testdata/class_obj; <rtl_fixture_dir>/fixture.fsdb
# is an FSDB without class objects; [bigdir] holds gen_big.sh's FSDBs (their tests run only
# when it is given). The script reaches bash on stdin: every command here that could read
# stdin gets its own.
D=${1:?usage: test_objq.sh <tooldir> <rtl_fixture_dir> [bigdir]}
FIX=${2:?usage: test_objq.sh <tooldir> <rtl_fixture_dir> [bigdir]}
BIG=${3:-}
export SNPSLMD_LICENSE_FILE=1@127.0.0.1 LM_LICENSE_FILE=1@127.0.0.1
CLS=$D/testdata/class_obj
F=$FIX/fixture.fsdb
OUT=$(mktemp -d)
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
# same DESC WANT GOT  -- GOT equals WANT
same() { if [ "$3" = "$2" ]; then pass; else fail "$1"; echo "  want: $2"; printf '%s\n' "$3" | head -8 | sed 's/^/  got:  /'; fi; }

# ---- helper: fsdbobj serve
bash $D/build_fsdbobj.sh $OUT/fsdbobj </dev/null && pass || fail "build fsdbobj"
H="$OUT/fsdbobj serve"
U=$CLS/uvm.fsdb
# ask FSDB REQUEST [OPTION...]  -- the reply to one request
ask() { local f=$1 r=$2; shift 2; printf '%s\n' "$r" | $H "$f" "$@" 2>/dev/null; }
# rows FSDB REQUEST [OPTION...]  -- the reply without its closing "."
rows() { ask "$@" | grep -vx '\.'; }
expect_row "info unit"  $'unit\t1ps'   ask $U info
expect_row "info begin" $'begin\t0'    ask $U info
expect_row "info end"   $'end\t40000'  ask $U info
expect_row "info top"   $'top\ttb_top' ask $U info
expect_row "info objects top" $'top\t$object_root' ask $U info
same "info: hidden scopes are no tops" "tb_top \$object_root " "$(rows $U info | awk -F'\t' '$1=="top"{printf "%s ", $2}')"
same "reply ends with ." "." "$(ask $U info | tail -1)"
expect_row "objects born"      $'my_sb@1\t$unit.my_sb\t25\t0'           ask $U $'objects\t-\t1'
expect_row "objects born late" $'my_item@3\t$unit.my_item\t26\t20000'   ask $U $'objects\t-\t1'
out=$(ask $U $'objects\t$unit.my_item\t0')
same "objects class filter: 4 objects and ." "4 1" \
  "$(printf '%s\n' "$out" | grep -cP '^my_item@\d+\t\$unit\.my_item\t\d+\t-$') $(printf '%s\n' "$out" | grep -vcP '^my_item@\d+\t')"
same "objects class filter: . last" "." "$(printf '%s\n' "$out" | tail -1)"
IDX=$(rows $U $'index\tmy_sb@1')
row() { printf '%s\n' "$IDX" | awk -F'\t' -v o="$1" -v f="$2" '$1==o && $3==f {print $2"\t"$5"\t"$6}'; }
same "index match_cnt" $'$unit.my_sb\tvec\t32' "$(row my_sb@1 match_cnt)"
same "index handle"    $'$unit.my_sb\thandle\t-' "$(row my_sb@1 last)"
same "index lists only my_sb@1" "" "$(printf '%s\n' "$IDX" | awk -F'\t' '$1!="my_sb@1"')"
expect_row "uvm path" $'my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb' ask $U uvm
ID=$(printf '%s\n' "$IDX" | awk -F'\t' '$3=="match_cnt"{print $4}')
LID=$(printf '%s\n' "$IDX" | awk -F'\t' '$3=="last"{print $4}')
same "vc times" "0 10000 20000 30000 40000 " "$(rows $U $'vc\t0\t40000\t'$ID | cut -f2 | tr '\n' ' ')"
out=$(rows $U $'vc\t25000\t25000\t'$ID)
printf '%s\n' "$out" | grep -qxP "$ID\t20000\t[01]*010" && [ "$(printf '%s\n' "$out" | wc -l)" = 1 ] && pass \
  || { fail "vc value in effect at t0"; printf '%s\n' "$out" | sed 's/^/  got:  /'; }
expect_row "vc handle" "$LID"$'\t20000\t$unit::my_item@2' ask $U $'vc\t20000\t20000\t'$LID
S=$(rows $U sig --sig tb_top.clk --sig no.such)
printf '%s\n' "$S" | grep -qxP 'tb_top\.clk\t\d+\tvec\t1' && pass || { fail "sig clk"; printf '%s\n' "$S" | sed 's/^/  got:  /'; }
printf '%s\n' "$S" | grep -qxP 'no\.such\t-' && pass || fail "sig unknown name"
CID=$(printf '%s\n' "$S" | awk -F'\t' '$1=="tb_top.clk"{print $2}')
same "rising" "5000 15000 25000 35000 " "$(rows $U $'rising\t'$CID$'\t0\t40000' | tr '\n' ' ')"
same "edge 2 after" "25000" "$(rows $U $'edge\t'$CID$'\t5000\t2')"
same "edge 2 before" "5000" "$(rows $U $'edge\t'$CID$'\t25000\t-2')"
same "edge short" $'short\t4' "$(rows $U $'edge\t'$CID$'\t0\t100000000')"
out=$(printf 'bogus\ninfo\n' | $H $U 2>/dev/null)
printf '%s\n' "$out" | head -1 | grep -q '^!'$'\t' && [ "$(printf '%s\n' "$out" | sed -n 2p)" = . ] && pass \
  || { fail "bad request: ! line and ."; printf '%s\n' "$out" | head -3 | sed 's/^/  got:  /'; }
printf '%s\n' "$out" | grep -qx $'unit\t1ps' && pass || fail "bad request: next request answered"
printf 'info\nuvm\n' | $H $U >/dev/null 2>&1; same "exit 0 when stdin closes" 0 $?
expect_err "serve cannot open" 1 "fsdbobj: cannot open /nonexist.fsdb" $H /nonexist.fsdb </dev/null
expect_exit "serve usage" 2 $OUT/fsdbobj serve </dev/null
same "RTL-only FSDB: no objects" "." "$(ask $F $'objects\t-\t1')"
expect_row "RTL-only FSDB: info top" $'top\tfixture' ask $F info

# one process, several requests: each cursor unloads what it read, and a later request reads
# the same idcodes again (objects - 1 opens a cursor on every field)
out=$(printf 'objects\t-\t1\nvc\t0\t40000\t%s\nvc\t0\t40000\t%s\t%s\nrising\t%s\t0\t40000\nedge\t%s\t5000\t2\n' \
  $ID $ID $LID $CID $CID | $H $U 2>/dev/null)
# nth K  -- the rows of the Kth reply in $out
nth() { printf '%s\n' "$out" | awk -v k=$1 '$0=="."{n++; next} n==k-1'; }
same "stream: one . per request" 5 "$(printf '%s\n' "$out" | grep -cx '\.')"
same "stream: vc after objects read every field" "0 10000 20000 30000 40000 " "$(nth 2 | cut -f2 | tr '\n' ' ')"
same "stream: vc of two idcodes, one after the other" \
  "$ID:0 $ID:10000 $ID:20000 $ID:30000 $ID:40000 $LID:0 $LID:10000 $LID:20000 $LID:30000 $LID:40000 " \
  "$(nth 3 | awk -F'\t' '{printf "%s:%s ", $1, $2}')"
same "stream: handle value" "$LID"$'\t20000\t$unit::my_item@2' "$(nth 3 | grep -F "$LID"$'\t20000\t')"
same "stream: rising" "5000 15000 25000 35000 " "$(nth 4 | tr '\n' ' ')"
same "stream: edge" 25000 "$(nth 5)"
# my_item@3 is born at 20000; uvm.fsdb ends at 40000
A=$(rows $U $'index\tmy_item@3' | awk -F'\t' '$3=="addr"{print $4}')
same "vc before birth: no rows" "" "$(rows $U $'vc\t0\t10000\t'$A)"
same "vc from before birth: the first change" "$A 20000 00100000" "$(rows $U $'vc\t10000\t30000\t'$A | tr '\t' ' ')"
same "vc past the end: the last value" "$ID 40000 00000000000000000000000000000100" \
  "$(rows $U $'vc\t50000\t60000\t'$ID | tr '\t' ' ')"
same "rising past the end: none" "" "$(rows $U $'rising\t'$CID$'\t50000\t60000')"
same "edge -1 from past the end" 35000 "$(rows $U $'edge\t'$CID$'\t60000\t-1')"
same "edge 1 from past the end" $'short\t0' "$(rows $U $'edge\t'$CID$'\t60000\t1')"
same "rising: both bounds inclusive" "5000 15000 25000 " "$(rows $U $'rising\t'$CID$'\t5000\t25000' | tr '\n' ' ')"
same "edge -1 with none before" $'short\t0' "$(rows $U $'edge\t'$CID$'\t5000\t-1')"
# x to 1 is no edge: fixture.clk2 is x at 0, 1 at 3000, then 0 at 8000 and 1 at 13000
C2=$(rows $F sig --sig fixture.clk2 | cut -f2)
same "clk2 goes x->1 at 3000" "$C2 0 x|$C2 3000 1" "$(rows $F $'vc\t0\t5000\t'$C2 | tr '\t' ' ' | paste -sd'|')"
same "x->1 is no rising edge" "13000 23000 33000 " "$(rows $F $'rising\t'$C2$'\t0\t40000' | tr '\n' ' ')"
same "x->1 is no edge" 13000 "$(rows $F $'edge\t'$C2$'\t0\t1')"
same "error: bad time" $'!\tbad time: abc\n.' "$(ask $U $'vc\tabc\t10\t'$ID)"
same "error: window begin after its end" $'!\twindow begin 20 is after its end 10\n.' "$(ask $U $'vc\t20\t10\t'$ID)"
same "error: edge count 0" $'!\tbad edge count: 0\n.' "$(ask $U $'edge\t'$CID$'\t0\t0')"
same "error: idcode not in the FSDB" $'!\tno idcode 99999999\n.' "$(ask $U $'vc\t0\t10\t99999999')"
same "error: not a 1-bit signal" $'!\tidcode '$ID$' is not a 1-bit signal\n.' "$(ask $U $'edge\t'$ID$'\t0\t1')"

# ---- helper on big FSDBs (gen_big.sh): a read of 100 clock cycles costs the same in a
# 10x longer history
# big_read NAME FSDB B [RUNS]  -- RUNS (default 1) serve processes each ask for the rising clock
# edges in [B, B+1000000] (100 cycles; B a multiple of 10000); checks the last reply; sets ms_NAME
# to the fastest run and kb_NAME to the largest max RSS
big_read() {
  local name=$1 f=$2 b=$3 runs=${4:-1} e=$(($3 + 1000000)) c t0 ms kb i best= most=0
  c=$(rows $f sig --sig tb_top.clk | cut -f2)
  for i in $(seq $runs); do
    t0=$(date +%s%N)
    printf 'rising\t%s\t%s\t%s\n' "$c" $b $e | /usr/bin/time -f %M -o $OUT/$name.mem $H $f >$OUT/$name.out 2>/dev/null
    ms=$(( ($(date +%s%N) - t0) / 1000000 )); kb=$(tail -1 $OUT/$name.mem)
    { [ -z "$best" ] || [ $ms -lt $best ]; } && best=$ms
    [ $kb -gt $most ] && most=$kb
  done
  eval "ms_$name=$best kb_$name=$most"
  same "$name: 100 rising edges in $b..$e" "100 $((b + 5000)) $((e - 5000))" \
    "$(grep -vxc '\.' $OUT/$name.out) $(head -1 $OUT/$name.out) $(grep -vx '\.' $OUT/$name.out | tail -1)"
}
if [ -n "$BIG" ]; then
  if [ -f $BIG/long1.fsdb ] && [ -f $BIG/long10.fsdb ]; then
    big_read long1 $BIG/long1.fsdb 50000000 3
    big_read long10 $BIG/long10.fsdb 50000000 3
    echo "big: long1 ${ms_long1}ms ${kb_long1}KB, long10 ${ms_long10}ms ${kb_long10}KB (best of 3)"
    [ $ms_long10 -le $((2 * ms_long1)) ] && pass || fail "long10 time <= 2x long1"
    [ $kb_long10 -le $((2 * kb_long1)) ] && pass || fail "long10 memory <= 2x long1"
    # no walk from the first change: a window deep in long10 loads the flush session it lies in
    # (about 58 MB), not the history before it (a full load of the clock peaks at 183 MB)
    big_read deep $BIG/long10.fsdb 99000000000
    echo "big: long10 @99000000000 ${ms_deep}ms ${kb_deep}KB"
    [ $kb_deep -lt 120000 ] && pass || fail "long10 window at 99000000000: max RSS < 120 MB"
  else
    fail "no long1.fsdb/long10.fsdb in $BIG (run gen_big.sh $BIG)"
  fi
fi

rm -rf $OUT
echo "pass=$NPASS fail=$NFAIL"
[ $NFAIL -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NFAIL"; exit 1; }
