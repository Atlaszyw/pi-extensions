#!/usr/bin/env bash
# Tests for strip_bugs.py: BUG_* conditionals resolved, markers removed,
# answer lines reported against the OUTPUT file's line numbers.
here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p $T/src/rtl
cat > $T/src/rtl/a.sv <<'SV'
module m;
`ifdef BUG_A
  assign x = 1;   // ANSWER:BUG_A DIV:tb_top.dut.x
`else
  assign x = 0;
`endif
`ifndef BUG_B
  assign y = 0;
`else
  assign y = 1;   // ANSWER:BUG_B
`endif
`ifdef SYNTH
  keep_me;
`endif
endmodule
SV
NF=0; fail() { echo "FAIL: $1"; NF=$((NF+1)); }

ans=$(python3 "$here/strip_bugs.py" $T/src $T/out1 --enable BUG_A) || fail "exit status"
o=$T/out1/rtl/a.sv
grep -q 'BUG_' $o && fail "BUG_ left in output"
grep -q 'ANSWER' $o && fail "ANSWER marker left in output"
grep -q 'ifdef BUG\|ifndef BUG' $o && fail "BUG conditional left"
grep -q 'ifdef SYNTH' $o || fail "non-BUG ifdef must be kept"
grep -q 'assign x = 1;' $o || fail "enabled branch missing"
grep -q 'assign x = 0;' $o && fail "disabled branch kept"
grep -q 'assign y = 0;' $o || fail "ifndef of disabled macro must be kept"
[ "$(printf '%s\n' "$ans" | grep -c '^ANSWER')" -eq 1 ] || fail "exactly one ANSWER line"
ln=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $3}')
f=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $2}')
[ "$f" = "rtl/a.sv" ] || fail "ANSWER file is relative path (got $f)"
sed -n "${ln}p" $o | grep -q 'assign x = 1;' || fail "ANSWER line number points at the bug line"

d=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $4}')
[ "$d" = "tb_top.dut.x" ] || fail "DIV column (got '$d')"
grep -q 'DIV:' $o && fail "DIV marker left in output"
ans=$(python3 "$here/strip_bugs.py" $T/src $T/out2)
[ -z "$(printf '%s\n' "$ans" | grep '^ANSWER')" ] || fail "clean build reports no ANSWER"
grep -q 'assign x = 0;' $T/out2/rtl/a.sv || fail "clean build takes else branch"

# old format without DIV: reports '-'
ans=$(python3 "$here/strip_bugs.py" $T/src $T/out3 --enable BUG_B)
d=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $4}')
[ "$d" = "-" ] || fail "no-DIV marker must report '-' (got '$d')"

# comments inside a BUG_ block (either branch) never reach the output
mkdir -p $T/src4/rtl
cat > $T/src4/rtl/c.sv <<'SV'
module c;
  // keep: outside comment
`ifdef BUG_C
  // the enabled branch shifts by one: secret
  assign z = 2;   // trailing secret
`else
  // clean branch note
  assign z = 3;
`endif
endmodule
SV
for en in "--enable BUG_C" ""; do
  ans=$(python3 "$here/strip_bugs.py" $T/src4 $T/out4 $en)
  o=$T/out4/rtl/c.sv
  grep -q 'secret\|clean branch note' $o && fail "comment inside BUG_ block left in output ($en)"
  grep -q 'keep: outside comment' $o || fail "comment outside BUG_ block must be kept ($en)"
  [ "$(printf '%s\n' "$ans" | grep -c '^BUGCOMMENT')" -eq 3 ] || fail "three BUGCOMMENT lines ($en)"
done
grep -q 'assign z = 3;' $o || fail "clean branch code kept"
ans=$(python3 "$here/strip_bugs.py" $T/src4 $T/out5 --enable BUG_C)
grep -qx '  assign z = 2;' $T/out5/rtl/c.sv || fail "trailing comment cut, code kept"

[ $NF -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NF"; exit 1; }
