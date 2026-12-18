#!/usr/bin/env bash
# Tests for objq and its fsdbobj helper. Runs ON THU, with the license variables pointing
# nowhere (objq must not need a license; the one fsdbq run, a try: line, gets them back in a
# subshell):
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
same "rising" "5000 15000 25000 35000 " "$(rows $U $'rising\t'$CID$'\t0\t40000' --sig tb_top.clk | tr '\n' ' ')"
same "edge 2 after" "25000" "$(rows $U $'edge\t'$CID$'\t5000\t2' --sig tb_top.clk)"
same "edge 2 before" "5000" "$(rows $U $'edge\t'$CID$'\t25000\t-2' --sig tb_top.clk)"
same "edge short" $'short\t4' "$(rows $U $'edge\t'$CID$'\t0\t100000000' --sig tb_top.clk)"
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
  $ID $ID $LID $CID $CID | $H $U --sig tb_top.clk 2>/dev/null)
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
same "rising past the end: none" "" "$(rows $U $'rising\t'$CID$'\t50000\t60000' --sig tb_top.clk)"
same "edge -1 from past the end" 35000 "$(rows $U $'edge\t'$CID$'\t60000\t-1' --sig tb_top.clk)"
same "edge 1 from past the end" $'short\t0' "$(rows $U $'edge\t'$CID$'\t60000\t1' --sig tb_top.clk)"
same "rising: both bounds inclusive" "5000 15000 25000 " "$(rows $U $'rising\t'$CID$'\t5000\t25000' --sig tb_top.clk | tr '\n' ' ')"
same "edge -1 with none before" $'short\t0' "$(rows $U $'edge\t'$CID$'\t5000\t-1' --sig tb_top.clk)"
# x to 1 is no edge: fixture.clk2 is x at 0, 1 at 3000, then 0 at 8000 and 1 at 13000
C2=$(rows $F sig --sig fixture.clk2 | cut -f2)
same "clk2 goes x->1 at 3000" "$C2 0 x|$C2 3000 1" "$(rows $F $'vc\t0\t5000\t'$C2 --sig fixture.clk2 | tr '\t' ' ' | paste -sd'|')"
same "x->1 is no rising edge" "13000 23000 33000 " "$(rows $F $'rising\t'$C2$'\t0\t40000' --sig fixture.clk2 | tr '\n' ' ')"
same "x->1 is no edge" 13000 "$(rows $F $'edge\t'$C2$'\t0\t1' --sig fixture.clk2)"
same "error: bad time" $'!\tbad time: abc\n.' "$(ask $U $'vc\tabc\t10\t'$ID)"
same "error: window begin after its end" $'!\twindow begin 20 is after its end 10\n.' "$(ask $U $'vc\t20\t10\t'$ID)"
same "error: edge count 0" $'!\tbad edge count: 0\n.' "$(ask $U $'edge\t'$CID$'\t0\t0' --sig tb_top.clk)"
same "error: idcode not in the FSDB" $'!\tno idcode 99999999\n.' "$(ask $U $'vc\t0\t10\t99999999')"
same "error: edge count overflow" $'!\tbad edge count: 99999999999999999999\n.' \
  "$(ask $U $'edge\t'$CID$'\t0\t99999999999999999999' --sig tb_top.clk)"
same "error: idcode overflow does not alias a real idcode" $'!\tbad idcode: 4294967303\n.' \
  "$(ask $U $'vc\t0\t10\t4294967303')"
same "error: not a 1-bit signal" $'!\tidcode '$ID$' is not a 1-bit signal\n.' "$(ask $U $'edge\t'$ID$'\t0\t1')"

# ---- objq: values and names (from fsdbq's class-object queries)
O=$D/objq
PL=$CLS/plain.fsdb
expect_row "obj value"        $'my_sb@1.match_cnt\t32\'h00000002'            $O value $U my_sb@1.match_cnt @25000ps
expect_row "obj pkg prefix"   $'$unit::my_sb@1.match_cnt\t32\'h00000002'     $O value $U '$unit::my_sb@1.match_cnt' @25000ps
expect_row "obj uvm path"     $'uvm_test_top.env.sb.match_cnt\t32\'h00000002' $O value $U uvm_test_top.env.sb.match_cnt @25000ps
expect_row "obj super field"  $'my_sb@1.m_name\tuvm_test_top.env.sb'       $O value $U my_sb@1.m_name @25000ps
expect_row "obj handle"       $'my_sb@1.last\tmy_item@2'                   $O value $U my_sb@1.last @25000ps
expect_row "obj handle null"  $'my_sb@1.last\tnull'                        $O value $U my_sb@1.last @5000ps
expect_row "obj before born"  $'my_item@3.addr\t-'                         $O value $U my_item@3.addr @10000ps
expect_row "obj item"         $'my_item@3.data\t32\'h00000066'               $O value $U my_item@3.data @30000ps
expect_row "plain new obj"    $'pkt@2.addr\t8\'haa'                         $O value $PL pkt@2.addr @45ns
expect_row "plain old obj"    $'pkt@1.addr\t8\'h09'                         $O value $PL pkt@1.addr @40ns
expect_row "plain string"     $'pkt@1.name\tp0'                            $O value $PL pkt@1.name @40ns
expect_row "plain real"       $'pkt@1.ratio\t0.25'                         $O value $PL pkt@1.ratio @40ns
expect_row "pkg qualified"    $'pa::item@1.v\t32\'h00000001'                 $O value $PL pa::item@1.v @10ns
expect_exit "obj not found"   2                                            $O value $U my_sb@1.match_cnnt @0
$O value $U my_sb@1.match_cnnt @0 2>&1 >/dev/null | grep -qE '^did you mean: (.* )?my_sb@1\.match_cnt( |$)' && pass || fail "obj suggests field"
expect_exit "obj ambiguous"   2                                            $O value $PL item@1.v @10ns
$O value $PL item@1.v @10ns 2>&1 >/dev/null | grep -q 'pa::item@1.*pb::item@1' && pass || fail "ambiguous lists both"
$O value $PL item@1.v @10ns 2>&1 >/dev/null | grep -qE '^did you mean: .*pa::item@1.*pb::item@1' && pass || fail "ambiguous candidates on the did-you-mean line"
expect_row "deref"          $'my_sb@1.last.addr (=my_item@2.addr)\t8\'h10'           $O value $U my_sb@1.last.addr @25000ps
expect_row "deref null"     $'my_sb@1.last.addr (=null)\t-'                        $O value $U my_sb@1.last.addr @5000ps
expect_row "pkg.name handle" $'my_sb@1.m_domain\tuvm_domain@2'                   $O value $U my_sb@1.m_domain @25000ps
expect_row "deref pkg.name" $'my_sb@1.m_domain.m_leaf_name (=uvm_domain@2.m_leaf_name)\tuvm' $O value $U my_sb@1.m_domain.m_leaf_name @25000ps

# ---- objq: changes, find, sample (from fsdbq's class-object queries), --clk
expect_row "obj changes"      $'40000ps\t32\'h00000004'                      $O changes $U my_sb@1.match_cnt -b 0 -e 40ns
expect_row "obj changes 0"    $'0ps\t32\'h00000000'                          $O changes $U my_sb@1.match_cnt -b 0 -e 40ns
expect_row "obj find"         $'30000ps\t32\'h00000003'                      $O find $U my_sb@1.match_cnt --eq 3
# an object born after the window start (my_item@3: 20000): changes/find begin at its first change
expect_row "obj changes late born"     $'20000ps\t32\'h00000066'             $O changes $U my_item@3.data
expect_row "obj changes born in window" $'20000ps\t32\'h00000066'            $O changes $U my_item@3.data -b 5ns -e 30ns
same "obj changes born after window: header and (none)" $'time\tvalue\n(none in 0ps..15000ps)' "$($O changes $U my_item@3.data -e 15ns 2>/dev/null)"
expect_row "obj find late born"        $'20000ps\t32\'h00000066'             $O find $U my_item@3.data --eq "'h66"
expect_row "obj find --all late born"  $'20000ps\t32\'h00000066'             $O find $U my_item@3.data --eq "'h66" --all
same "obj find: the empty time before birth is no 0" $'time\tvalue\n(none in 0ps..40000ps)' "$($O find $U my_item@3.addr --eq 0 2>/dev/null)"
expect_row "obj sample late born"      $'2\t25000ps\t32\'h00000066'          $O sample $U --clk tb_top.clk my_item@3.data -e 40ns
expect_row "obj sample"       $'2\t25000ps\t32\'h00000002'                   $O sample $U --clk tb_top.clk my_sb@1.match_cnt -e 40ns
expect_row "obj sample when"  $'3\t35000ps\t32\'h00000003'                   $O sample $U --clk tb_top.clk --when 'my_sb@1.match_cnt == 3' my_sb@1.match_cnt
expect_row "obj changes rel cyc" $'20000ps\t-1cyc\t32\'h00000002'            $O changes $U my_sb@1.match_cnt @25000ps -b -1cyc -e +1cyc --clk tb_top.clk
expect_row "value @T+Ncyc"    $'my_sb@1.match_cnt\t32\'h00000002'            $O value $U my_sb@1.match_cnt @5000ps+2cyc --clk tb_top.clk
expect_row "value @T+Ncyc: # at" '# at 25000ps clk tb_top.clk'              $O value $U my_sb@1.match_cnt @5000ps+2cyc --clk tb_top.clk
expect_exit "deref in changes" 1                                             $O changes $U my_sb@1.last.addr
$O changes $U my_sb@1.last.addr 2>&1 >/dev/null | grep -q 'only in value' && pass || fail "deref hint"
# Review Focus 4: --clk is a 1-bit RTL signal (many.fsdb's top.n is a 32-bit int)
expect_err "--clk object field: exit 1" 1 "objq sample: error: --clk must be an RTL clock, not a class object field: my_sb@1.match_cnt" \
  $O sample $U --clk my_sb@1.match_cnt my_sb@1.match_cnt
expect_err "--clk 32 bits: exit 1" 1 "objq value: error: --clk must be a 1-bit signal: top.n is 32 bits" \
  $O value $CLS/many.fsdb pkt@1.addr @5ns+1cyc --clk top.n
expect_err "--clk not in the FSDB: exit 2" 2 "objq sample: error: signal not found: no.clk" $O sample $U --clk no.clk my_sb@1.match_cnt

# ---- objq: list, fields, info
expect_row "list sb"        $'my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb\t0ps\t25'   $O list $U
expect_row "list item"      $'my_item@3\t$unit.my_item\t-\t20000ps\t26'            $O list $U --class my_item
[ "$($O list $U --class '$unit.my_item' | tail -n +2 | wc -l)" -eq 4 ] && pass || fail "list --class count"
[ "$($O list $U --class my_item -b 15ns -e 25ns | tail -n +2 | cut -f1)" = "my_item@3" ] && pass || fail "list born window"
same "list --grep: name or UVM path" "my_sb@1" "$($O list $U --grep env.sb | tail -n +2 | cut -f1)"
expect_row "list pkgs"      $'pa::item@1\tpa.item\t-\t0ns\t1'                      $O list $PL --class item
expect_row "fields"         $'match_cnt\t32\t32\'h00000002'                         $O fields $U my_sb@1 @25000ps
expect_row "fields handle"  $'last\thandle\tmy_item@2'                           $O fields $U my_sb@1 @25000ps
expect_row "fields by path" $'super.m_name\tstring\tuvm_test_top.env.sb'         $O fields $U uvm_test_top.env.sb @25000ps
expect_row "info unit" $'unit\t1ps'   $O info $U
expect_row "info top"  $'top\ttb_top' $O info $U
same "info: no \$ tops" "" "$($O info $U | awk -F'\t' '$1=="top" && $2 ~ /^\$/')"
: > $OUT/empty.fsdb
expect_err "not an FSDB: exit 4" 4 "objq info: error: cannot open FSDB: $OUT/empty.fsdb" $O info $OUT/empty.fsdb

# an RTL name is fsdbq's: exit 1, and the try: line (fsdbq, so it needs the license) runs
expect_err "RTL name: exit 1" 1 "objq value: error: objq reads class object fields only: tb_top.clk" $O value $U tb_top.clk @0
same "RTL name: try: line" "try: $D/fsdbq value $U tb_top.clk @0" "$($O value $U tb_top.clk @0 2>&1 | grep '^try: ')"
expect_err "RTL name in fields: exit 1" 1 "objq fields: error: objq reads class object fields only: tb_top.clk" $O fields $U tb_top.clk @0
same "RTL name in fields: no bogus try: line" "" "$($O fields $U tb_top.clk @0 2>&1 | grep '^try: ')"
expect_err "RTL name in writers: exit 1" 1 "objq writers: error: objq reads class object fields only: tb_top.clk" $O writers $U tb_top.clk
same "RTL name in writers: no bogus try: line" "" "$($O writers $U tb_top.clk 2>&1 | grep '^try: ')"
( unset SNPSLMD_LICENSE_FILE LM_LICENSE_FILE; source ~/.bashrc >/dev/null 2>&1; export FSDBQ_DAEMON=0
  try_ok $O value $U tb_top.clk @0 ) </dev/null && pass || fail "RTL name: the try: line runs (fsdbq)"

# Review Focus 2: a relative FSDB path (MCP passes cwd), a path with a space
rel_value() { (cd $CLS && $O value uvm.fsdb my_sb@1.match_cnt @25000ps); }
expect_row "relative FSDB path" $'my_sb@1.match_cnt\t32\'h00000002' rel_value
ln -s $U "$OUT/a b.fsdb"
expect_row "FSDB path with a space" $'my_sb@1.match_cnt\t32\'h00000002' $O value "$OUT/a b.fsdb" my_sb@1.match_cnt @25000ps
expect_row "info of a path with a space" "file	$OUT/a b.fsdb" $O info "$OUT/a b.fsdb"

# Review Focus 5: an RTL-only FSDB has no objects
same "RTL-only FSDB: list is the note, header and (none)" \
  $'# note: no class objects in the FSDB: dump them with $fsdbDumpClassObjectByFile or UVM COMPWAVE\nobject\tclass\tuvm_path\tborn\tfields\n(none)' \
  "$($O list $F)"
same "list filter matches none: note names the object count" \
  $'# note: 52 class objects in the FSDB, none matched\nobject\tclass\tuvm_path\tborn\tfields\n(none)' \
  "$($O list $U --class no_such_class)"
expect_err "RTL-only FSDB: value exit 2" 2 "objq value: error: object not found: my_sb@1 (no class objects)" $O value $F my_sb@1.x @0
# one fsdbobj process per command (a logging wrapper as the helper)
BW=$OUT/bw; mkdir -p $BW
printf '#!/bin/sh\necho "$1" >> %s/calls\nexec %s/fsdbobj "$@"\n' $BW $OUT > $BW/fsdbobj; chmod +x $BW/fsdbobj
OBJQ_HELPER=$BW/fsdbobj $O value $U my_sb@1.match_cnt my_sb@1.last.addr my_item@3.data @25000ps >/dev/null 2>&1
same "value of three fields: one fsdbobj" "serve" "$(cat $BW/calls)"
rm -f $BW/calls
OBJQ_HELPER=$BW/fsdbobj $O value $F my_sb@1.x @0 >/dev/null 2>&1
same "RTL-only FSDB: one fsdbobj" "serve" "$(cat $BW/calls)"
# sample --when reads the fields and the --when names with one vc request (a wrapper that logs
# the requests too)
rm -f $BW/calls
printf '#!/bin/sh\necho "$1" >> %s/calls\ntee -a %s/reqs | %s/fsdbobj "$@"\n' $BW $BW $OUT > $BW/fsdbobj_tee; chmod +x $BW/fsdbobj_tee
OBJQ_HELPER=$BW/fsdbobj_tee $O sample $U --clk tb_top.clk --when 'my_sb@1.match_cnt == 3' my_item@3.data my_sb@1.last >/dev/null 2>&1
same "sample --when: one fsdbobj, one vc" "serve 1" "$(cat $BW/calls) $(grep -c '^vc'$'\t' $BW/reqs)"

# ---- objq: building fsdbobj -- a fresh dir, two concurrent first uses, a failing compiler
BD=$OUT/bd
OBJQ_BUILDDIR=$BD $O value $U my_sb@1.match_cnt @0 >$OUT/c1 2>$OUT/c1.err & P1=$!
OBJQ_BUILDDIR=$BD $O value $PL pkt@1.cnt @0 >$OUT/c2 2>$OUT/c2.err & P2=$!
wait $P1; R1=$?; wait $P2; R2=$?
[ $R1 -eq 0 ] && [ $R2 -eq 0 ] && grep -qx $'my_sb@1.match_cnt\t32\'h00000000' $OUT/c1 \
  && grep -qx $'pkt@1.cnt\t32\'h00000000' $OUT/c2 && pass || fail "concurrent first build (rc $R1 $R2)"
[ -x $BD/fsdbobj ] && [ ! -e $BD/fsdbobj.tmp ] && pass || fail "built into OBJQ_BUILDDIR, no partial binary"
OBJQ_BUILDDIR=$OUT/bd2 OBJQ_CXX=false $O value $U my_sb@1.match_cnt @0 >/dev/null 2>$OUT/bf; [ $? -eq 3 ] && pass || fail "build failure rc 3"
grep -q 'fsdbobj build failed' $OUT/bf && pass || fail "build failure message"
grep -q 'OBJQ_BUILDDIR' $OUT/bf && pass || fail "build failure names OBJQ_BUILDDIR"
expect_exit "build failure: list rc 3" 3 env OBJQ_BUILDDIR=$OUT/bd2 OBJQ_CXX=false $O list $U
# an explicit OBJQ_BUILDDIR never falls back; the default dir falls back to the user's cache
mkdir -p $OUT/ro; chmod 555 $OUT/ro
OBJQ_BUILDDIR=$OUT/ro/bd XDG_CACHE_HOME=$OUT/xdg0 $O value $U my_sb@1.match_cnt @0 >/dev/null 2>$OUT/ro.err; r=$?
[ $r -eq 3 ] && grep -q OBJQ_BUILDDIR $OUT/ro.err && [ ! -e $OUT/xdg0 ] && pass || fail "unwritable OBJQ_BUILDDIR: rc 3, no fallback (rc=$r)"
chmod 755 $OUT/ro
restore_build() { chmod 755 $D/build 2>/dev/null; rmdir $D/build 2>/dev/null; [ -e $D/build.keep ] && mv $D/build.keep $D/build; }
trap restore_build EXIT
[ -e $D/build ] && mv $D/build $D/build.keep
mkdir $D/build; chmod 555 $D/build
expect_row "unwritable tool dir: built in the cache" $'my_sb@1.match_cnt\t32\'h00000000' env XDG_CACHE_HOME=$OUT/xdg $O value $U my_sb@1.match_cnt @0
ls $OUT/xdg/objq/*/fsdbobj >/dev/null 2>&1 && pass || fail "fallback binary in \$XDG_CACHE_HOME/objq/<hash>"
restore_build; trap - EXIT

# ---- objq on 3000 objects (many.fsdb): list, value and changes under 1 s
M=$CLS/many.fsdb
# ms CMD...  -- wall time of CMD in ms
ms() { local s; s=$(date +%s%N); "$@" >/dev/null 2>&1; echo $(( ($(date +%s%N) - s) / 1000000 )); }
t_list=$(ms $O list $M --class pkt --max 5); t_value=$(ms $O value $M pkt@2999.addr @2999ns)
t_changes=$(ms $O changes $M pkt@2999.addr)
echo "many.fsdb: list --class pkt --max 5 ${t_list}ms, value pkt@2999.addr ${t_value}ms, changes pkt@2999.addr ${t_changes}ms"
[ $t_list -lt 1000 ] && pass || fail "list on 3000 objects took ${t_list}ms"
[ $t_value -lt 1000 ] && pass || fail "value on 3000 objects took ${t_value}ms"
[ $t_changes -lt 1000 ] && pass || fail "changes on 3000 objects took ${t_changes}ms"
expect_row "many.fsdb value" $'pkt@2999.addr\t8\'hb6' $O value $M pkt@2999.addr @2999ns
expect_row "many.fsdb changes" $'2998ns\t8\'hb6' $O changes $M pkt@2999.addr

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
# best NAME CMD...  -- runs CMD 3 times; ms_NAME is the fastest, in ms; $OUT/NAME.out its output
best() {
  local name=$1 i s t b=; shift
  for i in 1 2 3; do
    s=$(date +%s%N); "$@" >$OUT/$name.out 2>&1; t=$(( ($(date +%s%N) - s) / 1000000 ))
    { [ -z "$b" ] || [ $t -lt $b ]; } && b=$t
  done
  eval "ms_$name=$b"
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
    # objq on them: sample 100 cycles of ctr@1.cnt (it counts the rising edges of tb_top.clk) and
    # its value 5 cycles after T. FsdbReader decompresses whole flush sessions: up to 4294965000
    # both files have the same session 0, where long10 must cost what long1 does (2x margin).
    # 5ms lies in session 1, which is 6x longer in long10 ([4294965000, 37848825000] against
    # [4294965000, 9999995000]), and 90ms in long10's session 3: these are recorded, not checked.
    C=tb_top.clk N=ctr@1.cnt
    for f in long1 long10; do
      best s1_$f $O sample $BIG/$f.fsdb --clk $C $N -b 1ms -e 1001us
      same "$f: sample from 1ms: 100 edges, the first" "101 0"$'\t1000005000ps\t32\'h000186a0' \
        "$(wc -l < $OUT/s1_$f.out) $(sed -n 2p $OUT/s1_$f.out)"
      best v1_$f $O value $BIG/$f.fsdb $N @1ms+5cyc --clk $C
      same "$f: value @1ms+5cyc" $'ctr@1.cnt\t32\'h000186a5' "$(tail -1 $OUT/v1_$f.out)"
      best s5_$f $O sample $BIG/$f.fsdb --clk $C $N -b 5ms -e 5001us
      best v5_$f $O value $BIG/$f.fsdb $N @5ms+5cyc --clk $C
      same "$f: value @5ms+5cyc" $'ctr@1.cnt\t32\'h0007a125' "$(tail -1 $OUT/v5_$f.out)"
    done
    same "sample from 5ms: long10 rows = long1 rows" "$(cat $OUT/s5_long1.out)" "$(cat $OUT/s5_long10.out)"
    echo "big objq from 1ms (best of 3): sample long1 ${ms_s1_long1}ms long10 ${ms_s1_long10}ms," \
      "value @T+5cyc long1 ${ms_v1_long1}ms long10 ${ms_v1_long10}ms"
    [ $ms_s1_long10 -le $((2 * ms_s1_long1)) ] && pass || fail "objq sample from 1ms: long10 time <= 2x long1"
    [ $ms_v1_long10 -le $((2 * ms_v1_long1)) ] && pass || fail "objq value @1ms+5cyc: long10 time <= 2x long1"
    echo "big objq from 5ms (best of 3, not checked): sample long1 ${ms_s5_long1}ms long10 ${ms_s5_long10}ms," \
      "value @T+5cyc long1 ${ms_v5_long1}ms long10 ${ms_v5_long10}ms"
    best sd $O sample $BIG/long10.fsdb --clk $C $N -b 90ms -e 90001us
    same "long10: sample from 90ms: 100 edges" 101 "$(wc -l < $OUT/sd.out)"
    best vd $O value $BIG/long10.fsdb $N @90ms+5cyc --clk $C
    same "long10: value @90ms+5cyc" $'ctr@1.cnt\t32\'h00895445' "$(tail -1 $OUT/vd.out)"
    echo "big objq deep in long10, from 90ms (best of 3, not checked): sample ${ms_sd}ms, value @T+5cyc ${ms_vd}ms"
    # sparse deep reads: pkt@1.addr is written once, at 0 (as a UVM m_name is), and read near
    # the end. FsdbReader finds the value in effect without walking the flush sessions in
    # between, so a 10x longer history costs the same: helper (vc at the end; best of 3, max
    # RSS) and objq (value at 90% and at the end, list; best of 3)
    for f in long1 long10; do
      id=$(rows $BIG/$f.fsdb $'index\tpkt@1' | awk -F'\t' '$3=="addr"{print $4}')
      end=$(rows $BIG/$f.fsdb info | awk -F'\t' '$1=="end"{print $2}')
      best hv_$f sh -c "printf 'vc\t%s\t%s\t%s\n' $end $end $id | /usr/bin/time -f %M -o $OUT/hv_$f.mem $H $BIG/$f.fsdb 2>/dev/null"
      same "$f: helper vc of pkt@1.addr at the end: the value written at 0" "$id 0 00000000" \
        "$(grep -vx '\.' $OUT/hv_$f.out | tr '\t' ' ')"
      eval "kb_hv_$f=$(tail -1 $OUT/hv_$f.mem)"
      best ve_$f $O value $BIG/$f.fsdb pkt@1.addr @${end}ps
      same "$f: value pkt@1.addr at the end" $'pkt@1.addr\t8\'h00' "$(tail -1 $OUT/ve_$f.out)"
      best ls_$f $O list $BIG/$f.fsdb
      same "$f: list" $'pkt@1\t$unit.pkt\t-\t0ps\t1' "$(grep '^pkt@1' $OUT/ls_$f.out)"
    done
    best vs_long1 $O value $BIG/long1.fsdb pkt@1.addr @9ms
    best vs_long10 $O value $BIG/long10.fsdb pkt@1.addr @90ms
    same "long10: value pkt@1.addr @90ms" $'pkt@1.addr\t8\'h00' "$(tail -1 $OUT/vs_long10.out)"
    echo "big sparse deep read (best of 3): helper vc at the end long1 ${ms_hv_long1}ms ${kb_hv_long1}KB," \
      "long10 ${ms_hv_long10}ms ${kb_hv_long10}KB; objq value long1 @9ms ${ms_vs_long1}ms, long10 @90ms" \
      "${ms_vs_long10}ms; at the end long1 ${ms_ve_long1}ms, long10 ${ms_ve_long10}ms; list long1" \
      "${ms_ls_long1}ms, long10 ${ms_ls_long10}ms"
    [ $ms_hv_long10 -le $((2 * ms_hv_long1)) ] && pass || fail "helper vc of a field written at 0, at the end: long10 time <= 2x long1"
    [ $kb_hv_long10 -le $((2 * kb_hv_long1)) ] && pass || fail "helper vc of a field written at 0, at the end: long10 memory <= 2x long1"
    [ $ms_vs_long10 -le $((2 * ms_vs_long1)) ] && pass || fail "objq value of a field written at 0, at 90%: long10 time <= 2x long1"
    [ $ms_ve_long10 -le $((2 * ms_ve_long1)) ] && pass || fail "objq value of a field written at 0, at the end: long10 time <= 2x long1"
    [ $ms_ls_long10 -le $((2 * ms_ls_long1)) ] && pass || fail "objq list: long10 time <= 2x long1"
  else
    fail "no long1.fsdb/long10.fsdb in $BIG (run gen_big.sh $BIG)"
  fi
fi

rm -rf $OUT
echo "pass=$NPASS fail=$NFAIL"
[ $NFAIL -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NFAIL"; exit 1; }
