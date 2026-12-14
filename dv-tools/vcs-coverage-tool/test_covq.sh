#!/usr/bin/env bash
# Tests for covq against the covfix fixture (lab/covfix/covfix.sv). Runs ON THU:
#   cat test_covq.sh | ssh THU 'bash -s -- ~/Tools/covq_dev/covq ~/Projects/fsdb_debug_lab/covfix'
source ~/.bashrc >/dev/null 2>&1   # urg is called directly below
# Optional: FSDBQ_LICENSE=port@host lists only the NPI license server (saves ~10 s per call).
[ -n "${FSDBQ_LICENSE:-}" ] && export FSDBQ_LICENSE
Q=${1:?usage: test_covq.sh <covq> <fixture_dir>}
FIX=${2:?usage: test_covq.sh <covq> <fixture_dir>}
V=$FIX/covfix.vdb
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
# lines_of KIND METRIC -- line numbers of the "// KIND:m1,m2" markers naming METRIC
lines_of() { grep -nE "// $1:([a-z]+,)*$2([, ]|\$)" $FIX/covfix.sv | cut -d: -f1; }
row() { awk -F'\t' "$1"; }          # row 'awk program' < input

# ---- unit tests (pure Python parts) under Verdi's Python
D=$(dirname $Q)
E=$D/verdi_env.sh; [ -f "$E" ] || E=$D/../fsdb-tool/verdi_env.sh   # flat tool dir, or the skills
UT=$( (who=test; . "$E" && cd "$D" && "$py" -m unittest -q test_covq_unit) 2>&1 ) && pass || { fail "unit tests"; printf '%s\n' "$UT" | tail -15 | sed 's/^/  /'; }

# ---- Task 4: tests, argument errors
expect_row "tests header" 'test' $Q tests $V
expect_row "tests t_a"    't_a'  $Q tests $V
expect_row "tests t_b"    't_b'  $Q tests $V
expect_row "tests t_c"    't_c'  $Q tests $V
expect_exit "missing vdb" 2 $Q tests $FIX/nope.vdb
expect_exit "no args"     1 $Q tests
expect_exit "bad option"  1 $Q tests $V --bogus

# ---- Task 5: items, summary
expect_row "summary header" $'metric\tcovered\tcoverable\tpct' $Q summary $V
while IFS=$'\t' read -r t m cv ca; do
  [ "$t" = tests ] && continue
  $Q summary $V --tests "$t" --metric "$m" | grep -qP "^$m\t$cv\t$ca\t" && pass || fail "summary $t $m (want $cv/$ca: $($Q summary $V --tests "$t" --metric "$m" 2>&1 | tail -1))"
done < "$D/testdata/covfix_expect.tsv"
expect_exit "unknown test" 2 $Q items $V --tests t_zz
$Q items $V --tests t_zz 2>&1 >/dev/null | grep -q t_b && pass || fail "unknown test lists tests"
expect_exit "bad metric"   1 $Q items $V --metric bogus
expect_exit "unknown scope" 2 $Q items $V --scope covfix.nope
expect_row "items header" $'id\tmetric\tinstance\tfile\tline\tgroup\titem\tstatus\tcount\tgoal' $Q items $V
H=$($Q items $V --holes); HA=$($Q items $V --holes --tests t_a)
for m in line branch cond; do
  for L in $(lines_of HOLE $m) $(lines_of UNREACH $m); do
    printf '%s\n' "$H" | row "\$2==\"$m\" && \$5==$L" | grep -q . && pass || fail "hole $m $L"; done
  for L in $(lines_of ONLY_B $m); do
    printf '%s\n' "$HA" | row "\$2==\"$m\" && \$5==$L" | grep -q . && pass || fail "t_a hole $m $L"
    printf '%s\n' "$H"  | row "\$2==\"$m\" && \$5==$L" | grep -q . && fail "merged hole $m $L" || pass; done
done
printf '%s\n' "$H"  | row '$2=="tgl" && $6=="tied"'                 | grep -q . && pass || fail "hole tgl tied"
printf '%s\n' "$H"  | row '$2=="fsm" && $7 ~ /S_ERR/'               | grep -q . && pass || fail "hole fsm S_ERR"
printf '%s\n' "$H"  | row '$2=="group" && $6=="cp_a" && $7=="hi"'   | grep -q . && pass || fail "hole cp_a/hi"
printf '%s\n' "$HA" | row '$2=="group" && $6=="cp_b" && $7=="one"'  | grep -q . && pass || fail "t_a hole cp_b/one"
printf '%s\n' "$H"  | row '$2=="group" && $6=="cp_b" && $7=="one"'  | grep -q . && fail "merged hole cp_b/one" || pass
printf '%s\n' "$H"  | row '$7=="ign"'                               | grep -q . && fail "ignore bin is a hole" || pass
[ "$(printf '%s\n' "$H" | row '$2=="assert" {print $6}' | sort | tr '\n' ' ')" = "a_vac c_never " ] && pass || fail "assert holes are a_vac c_never"
# generate instances: g[0] is a hole, g[1] is covered by t_b (q <= ~q is the IF block's statement on that line)
LL=$(grep -n 'q <= ~q' $FIX/covfix.sv | cut -d: -f1)
G0=$($Q items $V --metric line --scope 'covfix.u_dut.g[0].u_leaf' | row "\$5==$LL && \$6==\"IF\" {print \$8}")
G1=$($Q items $V --metric line --scope 'covfix.u_dut.g[1].u_leaf' --tests t_b | row "\$5==$LL && \$6==\"IF\" {print \$8}")
[ "$G0" = uncovered ] && pass || fail "g[0] leaf uncovered (got '$G0')"
[ "$G1" = covered ]   && pass || fail "g[1] leaf covered by t_b (got '$G1')"
# package covergroups (covfix_pkg) belong to no instance and are reported under every scope
$Q items $V --scope 'covfix.u_dut.g[1].u_leaf' | row 'NR>1 && $3 !~ /^covfix\.u_dut\.g\[1\]\.u_leaf/ && $3 != "covfix_pkg"' | grep -q . && fail "scope leaks" || pass
$Q items $V --scope covfix       | row '$2=="group" && $3=="covfix"' | grep -q . && pass || fail "cg under covfix"
gi() { $Q items $V --metric group "$@" | row 'NR>1 {print $3}' | LC_ALL=C sort -u | tr '\n' ' '; }
[ "$(gi --scope covfix.u_dut)" = "covfix.u_dut covfix.u_dut.g[0].u_leaf covfix.u_dut.g[1].u_leaf covfix_pkg " ] && pass || fail "covergroups under u_dut (got: $(gi --scope covfix.u_dut))"
[ "$(gi --scope 'covfix.u_dut.g[0].u_leaf')" = "covfix.u_dut.g[0].u_leaf covfix_pkg " ] && pass || fail "covergroups under g[0] (got: $(gi --scope 'covfix.u_dut.g[0].u_leaf'))"
# automatic bins: an uncovered one is listed as [auto[1]], a covered one as auto[1]; the id must not change
I1=$($Q items $V --tests t_a --metric group --scope 'covfix.u_dut.g[1].u_leaf' | row '$6=="cp_q" && $7=="auto[1]" {print $1, $8}')
I2=$($Q items $V --tests t_b --metric group --scope 'covfix.u_dut.g[1].u_leaf' | row '$6=="cp_q" && $7=="auto[1]" {print $1, $8}')
[ -n "$I1" ] && [ "${I1% *}" = "${I2% *}" ] && [ "${I1#* }" = uncovered ] && [ "${I2#* }" = covered ] && pass || fail "auto bin id stable (t_a: $I1 / t_b: $I2)"
# ignore and default bins are ignored (not holes, not exclusions), an illegal bin is illegal
ST=$($Q items $V --tests t_c --metric group | row '$6=="cp_a" && $7=="ign" {a=$8} $6=="cp_m" && $7=="others" {o=$8" "$9} $6=="cp_m" && $7=="bad" {b=$8} END {print a"|"o"|"b}')
[ "$ST" = "ignored|ignored 1|illegal" ] && pass || fail "ignore/default/illegal bins (got: $ST)"
# --tests: an empty list is an error, a repeated name counts once
E=$(mktemp); expect_exit "empty --tests file" 1 $Q items $V --tests @$E; rm -f $E
expect_exit "empty --tests list" 1 $Q items $V --tests ,
[ "$($Q summary $V --tests t_a,t_a)" = "$($Q summary $V --tests t_a)" ] && pass || fail "repeated test counts once"
# --el
$Q items $V --el "$D/testdata/covfix_hi.el" | row '$2=="group" && $6=="cp_a" && $7=="hi" {print $8}' | grep -qx excluded && pass || fail "--el excludes hi"
# ids: unique, the same on every call
[ "$($Q items $V | cut -f1 | sort | uniq -d | wc -l)" -eq 0 ] && pass || fail "ids unique"
[ "$($Q items $V | md5sum)" = "$($Q items $V | md5sum)" ] && pass || fail "items deterministic"

# ---- Task 6: hits, grade
L1=$(lines_of ONLY_B line | head -1)
B=$($Q items $V --tests t_a --metric line --scope covfix.u_dut | row "\$5==$L1 && \$8==\"uncovered\" {print \$1}")
[ "$(printf '%s\n' "$B" | grep -c .)" -eq 1 ] && pass || fail "exactly one ONLY_B line item (got: $B)"
expect_row "hits header" $'id\ttest' $Q hits $V
expect_row "hits only t_b" "$B"$'\tt_b' $Q hits $V --ids <(printf 'id\n%s\n' "$B")
[ "$($Q hits $V --ids <(printf '%s\n' "$B") | grep -c $'\tt_a$')" -eq 0 ] && pass || fail "hits no t_a"
CB=$($Q items $V --metric assert | row '$6=="c_b" {print $1}')
expect_row "hits assert c_b" "$CB"$'\tt_b' $Q hits $V --ids <(printf '%s\n' "$CB")
[ "$($Q hits $V --ids <(printf '%s\n' "$CB") | grep -c $'\tt_a$')" -eq 0 ] && pass || fail "hits assert no t_a"
expect_exit "hits bad id" 2 $Q hits $V --ids <(printf 'deadbeef00\n')
G=$($Q grade $V)
printf '%s\n' "$G" | head -1 | grep -qx $'test\tcovered\tunique' && pass || fail "grade header"
ub=$(printf '%s\n' "$G" | row '$1=="t_b"{print $3}'); ua=$(printf '%s\n' "$G" | row '$1=="t_a"{print $3}')
uc=$(printf '%s\n' "$G" | row '$1=="t_c"{print $3}')
# t_a's stimulus is covered by t_b and t_c together: only t_b and t_c add items of their own
[ "${ub:-0}" -gt 0 ] && [ "${uc:-0}" -gt 0 ] && [ "${ua:-x}" = 0 ] && pass || fail "grade unique (t_a=$ua t_b=$ub t_c=$uc)"
[ "$(printf '%s\n' "$G" | grep -c .)" -eq 4 ] && pass || fail "grade lists three tests"
EB=$($Q items $V --metric branch --scope covfix | row '$3=="covfix" && $6=="(m == 1)" && $8=="covered" && $7=="10" {print $1}')
[ "$($Q hits $V --ids <(printf '%s\n' "$EB") | cut -f2 | tr '\n' ' ')" = "test t_a t_c " ] && pass || fail "hits else branch: t_a and t_c"
CK=$($Q items $V --metric tgl --scope covfix | row '$3=="covfix" && $6=="clk" && $7=="0 -> 1" {print $1}')
[ "$($Q hits $V --ids <(printf '%s\n' "$CK") | cut -f2 | tr '\n' ' ')" = "test t_a t_b t_c " ] && pass || fail "hits clk toggle: all three tests"
[ "$(printf '%s\n' "$G" | sed -n 2p | cut -f1)" = t_b ] && pass || fail "grade sorted by unique"

# ---- Task 7: asserts, delta
expect_row "asserts header" $'id\tinstance\tname\tkind\tfile\tline\tattempts\tsuccess\tvacuous\tfailure\tverdict' $Q asserts $V
A=$($Q asserts $V)
# default VCS records no vacuous count: a_vac (attempted, never a real success) is no_success
printf '%s\n' "$A" | row '$3=="a_vac"   {print $11}' | grep -qx no_success && pass || fail "a_vac no_success"
printf '%s\n' "$A" | row '$3=="a_vac"   {print $9}'  | grep -qx -- -       && pass || fail "a_vac vacuous unknown"
at() { $Q asserts $V "$@" | row '$3=="a_vac" {print $7}'; }
[ "$(printf '%s\n' "$A" | row '$3=="a_vac" {print $4, $7}')" = "assert $(( $(at --tests t_a) + $(at --tests t_b) + $(at --tests t_c) ))" ] && pass || fail "a_vac kind, attempts summed over tests"
printf '%s\n' "$A" | row '$3=="c_never" {print $11}' | grep -qx uncovered    && pass || fail "c_never uncovered"
printf '%s\n' "$A" | row '$3=="c_b"     {print $11}' | grep -qx ok           && pass || fail "c_b merged ok"
printf '%s\n' "$A" | row '$3=="c_b"     {print $4}'  | grep -qx cover_property && pass || fail "c_b kind"
$Q asserts $V --tests t_a | row '$3=="c_b" {print $11}' | grep -qx uncovered && pass || fail "c_b t_a uncovered"
AV=$(printf '%s\n' "$A" | row '$3=="a_vac" {print $1}')
$Q items $V --metric assert | row "\$1==\"$AV\"" | grep -q . && pass || fail "asserts id == items id"
T=$(mktemp -d); $Q items $V --tests t_a > $T/a.tsv; $Q items $V > $T/ab.tsv
D2=$($Q delta $T/a.tsv $T/ab.tsv)
printf '%s\n' "$D2" | head -1 | grep -qx $'id\tchange\tmetric\tinstance\tfile\tline\titem' && pass || fail "delta header"
printf '%s\n' "$D2" | grep -q $'\tlost\t' && fail "delta lost" || pass
printf '%s\n' "$D2" | row "\$2==\"newly_covered\" && \$3==\"line\" && \$6==$(lines_of ONLY_B line | head -1)" | grep -q . && pass || fail "delta ONLY_B line"
printf '%s\n' "$D2" | row '$2=="newly_covered" && $3=="group" && $7=="lo|one"' | grep -q . && pass || fail "delta cross bin renamed auto"
printf '%s\n' "$D2" | row '$7=="auto"' | grep -q . && fail "delta reports auto bins" || pass
H=$'id\tmetric\tinstance\tfile\tline\tgroup\titem\tstatus\tcount\tgoal'
printf '%s\nk1\tline\tu\t中文.sv\t3\tb\ts\tuncovered\t0\t-\n' "$H" > $T/o.tsv
printf '%s\nk1\tline\tu\t中文.sv\t3\tb\ts\tcovered\t1\t-\n'   "$H" > $T/n.tsv
env -i PATH=/usr/bin:/bin HOME=$T bash $Q delta $T/o.tsv $T/n.tsv | grep -q $'k1\tnewly_covered\tline\tu\t中文.sv' && pass || fail "delta without Verdi, non-ASCII"
expect_exit "delta not an items file" 1 $Q delta $T/o.tsv $FIX/covfix.sv
$Q items $V --tests t_a --holes > $T/ha.tsv; $Q items $V --holes > $T/hab.tsv
$Q delta $T/ha.tsv $T/hab.tsv 2>&1 >/dev/null | grep -q 'holes' && pass || fail "delta warns about --holes tables"
rm -rf $T

# ---- Task 8: exclude (flow-owned exclusion file)
T=$(mktemp -d)
HI=$($Q items $V | row '$2=="group" && $6=="cp_a" && $7=="hi" {print $1}')
L1=$(lines_of ONLY_B line | head -1)
OB=$($Q items $V --tests t_a --metric line --scope covfix.u_dut | row "\$5==$L1 && \$8==\"uncovered\" {print \$1}")
CV=$($Q items $V --tests t_a --metric line | row '$8=="covered" {print $1}' | head -1)
[ "$(printf '%s\n' "$HI" | grep -c .)" -eq 1 ] && [ "$(printf '%s\n' "$OB" | grep -c .)" -eq 1 ] && pass || fail "single ids (HI=$HI OB=$OB)"
printf 'id\treason\n%s\tbin unreachable by spec 1.2\n' "$HI" > $T/r1.tsv
printf 'id\treason\n%s\tclaimed unreachable in t_a\n' "$OB" > $T/r2.tsv
expect_row "exclude first"  $'excluded\t1' $Q exclude $V --tests t_a --ids $T/r1.tsv --out $T/flow.el
expect_row "exclude append" $'excluded\t1' $Q exclude $V --tests t_a --ids $T/r2.tsv --out $T/flow.el --el $T/flow.el
grep -q 'spec 1.2' $T/flow.el.reasons.tsv && grep -q 'claimed unreachable' $T/flow.el.reasons.tsv && pass || fail "reasons merged"
head -1 $T/flow.el.reasons.tsv | grep -qx $'id\tkey\treason' && pass || fail "reasons header"
$Q items $V --el $T/flow.el | row "\$1==\"$HI\" {print \$8}" | grep -qx excluded && pass || fail "hi excluded"
$Q items $V --el $T/flow.el | row "\$1==\"$OB\" {print \$8, (\$9>0)}" | grep -qx 'excluded 1' && pass || fail "excluded but hit by t_b keeps count"
printf 'id\treason\n%s\tagain, without --el\n' "$OB" > $T/r3.tsv
expect_row "exclude again without --el" $'excluded\t0' $Q exclude $V --tests t_a --ids $T/r3.tsv --out $T/flow.el
$Q items $V --el $T/flow.el | row "\$1==\"$HI\" {print \$8}" | grep -qx excluded && pass || fail "earlier exclusion kept without --el"
$Q items $V --holes > $T/holes.tsv
expect_exit "items table is not a reasons file" 1 $Q exclude $V --ids $T/holes.tsv --out $T/h.el
expect_exit "reasons file needs its header" 1 $Q exclude $V --tests t_a --ids <(printf '%s\tno header\n' "$HI") --out $T/h.el
printf 'id\treason\n%s\tnot reachable in any test\n' "$HI" > $T/rm.tsv
expect_row "exclude over all tests" $'excluded\t1' $Q exclude $V --ids $T/rm.tsv --out $T/m.el
$Q items $V --el $T/m.el | row "\$1==\"$HI\" {print \$8}" | grep -qx excluded && pass || fail "merged-tests exclusion applies"
expect_exit "refuse covered" 1 $Q exclude $V --tests t_a --ids <(printf 'id\treason\n%s\tx\n' "$CV") --out $T/c.el
echo '// project exclusions' > $T/proj.el
expect_exit "refuse foreign out" 1 $Q exclude $V --tests t_a --ids $T/r1.tsv --out $T/proj.el
grep -qx '// project exclusions' $T/proj.el && pass || fail "foreign el untouched"
expect_exit "refuse foreign --el" 1 $Q exclude $V --tests t_a --ids $T/r1.tsv --out $T/n.el --el $T/proj.el
expect_exit "bad id" 2 $Q exclude $V --ids <(printf 'id\treason\ndeadbeef00\tx\n') --out $T/x.el
[ ! -e $T/x.el ] && [ ! -e $T/n.el ] && [ ! -e $T/c.el ] && [ ! -e $T/h.el ] && pass || fail "refusals write nothing"
expect_exit "empty reason" 1 $Q exclude $V --tests t_a --ids <(printf 'id\treason\n%s\t\n' "$HI") --out $T/y.el
cp -r --no-preserve=mode $V $T/v.vdb
urg -dir $T/v.vdb -elfile $T/flow.el -format text -report $T/r -log $T/urg.log >/dev/null 2>&1 && pass || fail "urg accepts flow.el"
urg -dir $T/v.vdb -elfile $T/m.el -format text -report $T/r2 -log $T/urg2.log >/dev/null 2>&1 && pass || fail "urg accepts the merged-tests el"
rm -rf $T

# ---- stale waiver entries: each entry that excludes nothing is a '# note:', the table is pynpi's
T=$(mktemp -d)
$Q items $V --holes --metric line,tgl > $T/h.tsv
{ printf 'id\treason\n'; row 'NR>1 && (($2=="line" && $3=="covfix.u_dut" && $5==34) || ($2=="tgl" && $3=="covfix.u_dut" && $6=="tied") || ($2=="line" && $3=="covfix.u_dut.g[0].u_leaf")) {print $1"\twaiver test"}' < $T/h.tsv; } > $T/r.tsv
expect_row "el test waiver" $'excluded\t4' $Q exclude $V --ids $T/r.tsv --out $T/ok.el
notes() { "$@" 2>/dev/null | grep '^# note: '; }
[ -z "$(notes $Q summary $V --el $T/ok.el)" ] && pass || fail "a valid el gives no note"
awk '{l[NR]=$0} END{for(i=1;i<=NR;i++){s=l[i]; if(s ~ /^CHECKSUM/ && l[i+1]=="INSTANCE: covfix.u_dut") sub(/"[0-9]+ /,"\"1111111111 ",s); print s}}' $T/ok.el > $T/stale.el
L=$(grep -n "y = 2'd2;" $T/stale.el | cut -d: -f1)
notes $Q summary $V --el $T/stale.el | grep -qF "# note: $T/stale.el:$L excluded nothing: Block" && pass || fail "stale block noted with its line"
notes $Q summary $V --el $T/stale.el | grep -qF 'CHECKSUM stale (file 1111111111' && pass || fail "stale reason"
notes $Q summary $V --el $T/stale.el | grep -qF "$T/stale.el: 3 of 4 entries excluded nothing" && pass || fail "stale count"
expect_row "table is what pynpi applied" $'line\t61\t65\t93.8' $Q summary $V --el $T/stale.el --metric line
expect_exit "notes keep exit 0" 0 $Q summary $V --el $T/stale.el
grep -v '^CHECKSUM' $T/ok.el > $T/nosum.el
notes $Q summary $V --el $T/nosum.el | grep -qF "none of its 4 entries excluded anything (mostly: no CHECKSUM line" && pass || fail "no-checksum file"
{ cat $T/ok.el; awk 'p!="" && $0=="INSTANCE: covfix.u_dut" {getline b; if (b ~ /^Block/) {print p; exit}} {p = /^CHECKSUM/ ? $0 : ""}' $T/ok.el; echo 'INSTANCE: covfix.u_dut'; echo 'Block 99 "1" "nosuch = 1;"'; } > $T/unknown.el
notes $Q summary $V --el $T/unknown.el | grep -qF 'nosuch = 1;" (INSTANCE covfix.u_dut): CHECKSUM matches but the item no longer exists' && pass || fail "missing item"
sed 's/^INSTANCE: covfix.u_dut.g\[0\].u_leaf$/INSTANCE: covfix.u_nope/' $T/ok.el > $T/noinst.el
notes $Q summary $V --el $T/noinst.el | grep -qF 'no instance covfix.u_nope in the vdb' && pass || fail "missing instance"
sed 's/^INSTANCE: covfix.u_dut.g\[0\].u_leaf$/MODULE: covfix_leaf/' $T/ok.el > $T/mod.el
[ -z "$(notes $Q summary $V --el $T/mod.el)" ] && pass || fail "module scope applies, no note"
# readers of saved tables skip the notes
$Q items $V --el $T/nosum.el > $T/a.tsv; $Q items $V > $T/b.tsv
expect_exit "delta reads a table with notes" 0 $Q delta $T/a.tsv $T/b.tsv
expect_exit "hits --ids reads a table with notes" 0 $Q hits $V --ids $T/a.tsv
# Review Focus 1: no note left over in the server; 5: one note per line for a repeated --el
[ -z "$(notes $Q summary $V)" ] && pass || fail "no note leaks into the next call"
[ "$(notes $Q summary $V --el $T/stale.el --el $T/stale.el | wc -l)" -eq "$(notes $Q summary $V --el $T/stale.el | wc -l)" ] && pass || fail "repeated --el, notes once"
# Review Focus 4: 200 entries (the 4 of ok.el, 50 times) checked quickly
awk 'BEGIN{n=0} /^\/\//{print; next} {b[++n]=$0} END{for(k=0;k<50;k++) for(i=1;i<=n;i++) print b[i]}' $T/ok.el > $T/big.el
s=$(date +%s); $Q summary $V --el $T/big.el >/dev/null; [ $(( $(date +%s) - s )) -lt 10 ] && pass || fail "200-entry waiver under 10 s"
# exclude refuses to rewrite its own --out with stale entries
cp $T/stale.el $T/st.el; cp $T/ok.el.reasons.tsv $T/st.el.reasons.tsv; cp $T/st.el $T/st.bak
expect_exit "exclude refuses a stale --out" 1 $Q exclude $V --ids $T/r.tsv --out $T/st.el
cmp -s $T/st.el $T/st.bak && pass || fail "refused --out untouched"
$Q exclude $V --ids $T/r.tsv --out $T/st.el 2>&1 >/dev/null | grep -qF 'covq remap' && pass || fail "refusal points to remap"
# byte-safe reading: GBK bytes in an ANNOTATION line must not break --el
printf 'ANNOTATION: "\xd6\xd0\xce\xc4"\n' > $T/ann.txt
L=$(grep -n "y = 2'd2;" $T/ok.el | cut -d: -f1)
sed "$((L-1))r $T/ann.txt" $T/ok.el > $T/gbk.el
expect_exit "gbk annotation loads" 0 $Q summary $V --el $T/gbk.el
[ -z "$(notes $Q summary $V --el $T/gbk.el)" ] && pass || fail "gbk annotation gives no note"
expect_row "gbk annotation same table" $'line\t61\t64\t95.3' $Q summary $V --el $T/gbk.el --metric line
awk '{l[NR]=$0} END{for(i=1;i<=NR;i++){s=l[i]; if(s ~ /^CHECKSUM/ && l[i+1]=="INSTANCE: covfix.u_dut") sub(/"[0-9]+ /,"\"1111111111 ",s); print s}}' $T/gbk.el > $T/gbk-stale.el
LG=$(grep -n "y = 2'd2;" $T/gbk-stale.el | cut -d: -f1)
expect_exit "stale gbk still exits 0" 0 $Q summary $V --el $T/gbk-stale.el
notes $Q summary $V --el $T/gbk-stale.el | grep -qF "# note: $T/gbk-stale.el:$LG excluded nothing: Block" && pass || fail "stale gbk block noted"
rm -rf $T

# ---- remap: stale entries of a covfix waiver, matched against covfix2 (RTL changed)
T=$(mktemp -d); mkdir $T/c2
bash $D/testdata/covfix2/build.sh $T/c2 && pass || fail "covfix2 builds"
V2=$T/c2/covfix2.vdb
$Q items $V --holes --metric line,branch,fsm,tgl > $T/h.tsv
{ printf 'id\treason\n'; row 'NR>1 && (($2=="line" && $3=="covfix.u_dut" && ($5==25||$5==28||$5==34||$5==42)) || ($2=="branch" && $3=="covfix.u_dut" && $5==25) || ($2=="fsm" && ($7=="states/S_ERR"||$7=="transitions/S_RUN->S_ERR")) || ($2=="tgl" && $3=="covfix.u_dut" && $6=="tied" && $7=="0 -> 1") || ($2=="line" && $3=="covfix.u_dut.g[0].u_leaf")) {print $1"\tx"}' < $T/h.tsv; } > $T/r.tsv
expect_row "old waiver" $'excluded\t9' $Q exclude $V --ids $T/r.tsv --out $T/old0.el
awk '/y = 2.d2;/{print "ANNOTATION: \"y=2 only in debug mode\""} {print}' $T/old0.el > $T/old.el
R=$($Q remap $V2 $T/old.el 2>&1)
res() { printf '%s\n' "$R" | awk -F'\t' -v e="$1" 'index($9, e) {print $2}' | sort | uniq -c | awk '{print $2"x"$1}' | tr '\n' ' '; }
[ "$(res 'State S_ERR')" = "matchedx1 " ] && pass || fail "State S_ERR matched ($(res 'State S_ERR'))"
[ "$(res 'S_RUN ,-,1')" = "matchedx1 " ] && pass || fail "branch arm matched"
[ "$(res 'st <= S_ERR;')" = "gonex1 " ] && pass || fail "removed statement gone"
[ "$(res 'st <= S_IDLE;')" = "ambiguousx3 " ] && pass || fail "repeated statement ambiguous ($(res 'st <= S_IDLE;'))"
printf '%s\n' "$R" | awk -F'\t' 'index($9,"st <= S_IDLE;") {print $4}' | sort | tr '\n' ' ' | grep -qx 'covered covered uncovered ' && pass || fail "ambiguous rows carry status"
[ "$(res "y = 2'd2;")" = "matchedx1 " ] && pass || fail "shifted block matched"
printf '%s\n' "$R" | awk -F'\t' 'index($9,"y = 2") {print $10}' | grep -qx 'y=2 only in debug mode' && pass || fail "annotation carried"
[ "$(res 'dead <= 1;')" = "now_coveredx1 " ] && pass || fail "now covered"
[ "$(res 'Toggle 0to1 tied')" = "gonex1 " ] && pass || fail "renamed signal gone"
printf '%s\n' "$R" | grep -qF "# note: $T/old.el: 1 of 8 entries still apply" && pass || fail "leaf entry still applies"
printf '%s\n' "$R" | grep -qF "# note: stale lines in $T/old.el, to drop once each is migrated or checked by hand:" && pass || fail "drop list"
[ "$(printf '%s\n' "$R" | grep -F 'to drop once each is migrated' | awk -F': ' '{print $NF}' | wc -w)" -eq 7 ] && pass || fail "seven lines to drop"
# draft: matched rows, UNCONFIRMED until rewritten
expect_exit "remap --draft" 0 $Q remap $V2 $T/old.el --draft $T/d.tsv
[ "$(tail -n +2 $T/d.tsv | wc -l)" -eq 3 ] && pass || fail "three matched rows in the draft"
[ "$(tail -n +2 $T/d.tsv | cut -f2 | grep -c '^UNCONFIRMED: ')" -eq 3 ] && pass || fail "draft reasons UNCONFIRMED"
expect_exit "exclude refuses an unconfirmed draft" 1 $Q exclude $V2 --ids $T/d.tsv --out $T/new.el
[ ! -e $T/new.el ] && pass || fail "refusal writes nothing"
sed 's/\tUNCONFIRMED: /\tchecked against covfix2: /' $T/d.tsv > $T/ok.tsv
expect_row "confirmed draft excludes" $'excluded\t3' $Q exclude $V2 --ids $T/ok.tsv --out $T/new.el
[ -z "$($Q summary $V2 --el $T/new.el 2>/dev/null | grep '^# note: ')" ] && pass || fail "migrated waiver applies fully"
expect_exit "draft never overwrites" 1 $Q remap $V2 $T/old.el --draft $T/d.tsv
expect_exit "missing waiver" 2 $Q remap $V2 $T/nosuch.el
# MODULE entries matched per instance, and --draft still prints the table
sed 's/^INSTANCE: covfix.u_dut.g\[0\].u_leaf$/MODULE: covfix_leaf/' $T/old.el > $T/oldmod0.el
awk '{l[NR]=$0} END{for(i=1;i<=NR;i++){s=l[i]; if(s ~ /^CHECKSUM/ && l[i+1]=="MODULE: covfix_leaf") sub(/"[0-9]+ /,"\"1111111111 ",s); print s}}' $T/oldmod0.el > $T/oldmod.el
RM=$($Q remap $V2 $T/oldmod.el 2>&1)
printf '%s\n' "$RM" | awk -F'\t' 'index($9,"q <= (~q);") {print $2"|"$6}' | sort | tr '\n' ' ' | grep -Fqx 'matched|covfix.u_dut.g[0].u_leaf now_covered|covfix.u_dut.g[1].u_leaf ' && pass || fail "module matched per instance"
printf '%s\n' "$RM" | grep -qF 'MODULE entries are matched per instance: the draft excludes them per instance' && pass || fail "module per-instance note"
expect_exit "module draft" 0 $Q remap $V2 $T/oldmod.el --draft $T/dmod.tsv
G0=$(printf '%s\n' "$RM" | awk -F'\t' 'index($9,"q <= (~q);") && $2=="matched" {print $3}')
G1=$(printf '%s\n' "$RM" | awk -F'\t' 'index($9,"q <= (~q);") && $2=="now_covered" {print $3}')
tail -n +2 $T/dmod.tsv | cut -f1 | grep -qx "$G0" && pass || fail "module draft has the g[0] id"
tail -n +2 $T/dmod.tsv | cut -f1 | grep -qx "$G1" && fail "module draft must not have the g[1] id" || pass
$Q remap $V2 $T/old.el > $T/r1.txt
$Q remap $V2 $T/old.el --draft $T/d3.tsv > $T/r2.txt
cmp <(grep -v '^# note:' $T/r1.txt) <(grep -v '^# note:' $T/r2.txt) && pass || fail "--draft keeps the table"
rm -rf $T

# ---- fsdbq's background server runs covq too: one license; daemon and direct agree
for c in "tests $V" "summary $V --tests t_a" "items $V --holes --metric line,branch" "asserts $V" "grade $V" \
         "hits $V --tests t_b" "tests /nonexistent.vdb" "items $V --metric bogus" "summary $V --tests nosuch"; do
  a=$($Q $c 2>&1; echo "rc=$?"); b=$(FSDBQ_DAEMON=0 $Q $c 2>&1; echo "rc=$?")
  [ "$a" = "$b" ] && pass || { fail "daemon/direct differ: $c"; diff <(echo "$a") <(echo "$b") | head -5; }
done
FQ=$D/fsdbq; [ -x "$FQ" ] || FQ=$D/../fsdb-tool/fsdbq
$FQ daemon status | grep -q '^pid' && pass || fail "covq calls run in fsdbq's server"
s=$(date +%s%N); $Q tests $V >/dev/null; ms=$(( ($(date +%s%N) - s) / 1000000 ))
[ $ms -lt 3000 ] && pass || fail "a served covq call reuses the license (${ms} ms)"

# ---- why: each hole unreachable by design (static, with the reason), or what it needs
WY=$($Q why $V 2>/dev/null)
HOLES=$($Q items $V --holes 2>/dev/null)
printf '%s\n' "$WY" | head -1 | grep -qx $'id\tmetric\tverdict\treason' && pass || fail "why header"
idv() { printf '%s\n' "$HOLES" | awk -F'\t' -v m="$1" -v i="$2" -v l="$3" -v g="$4" '$2==m && $3==i && $5==l && (g=="" || $6==g){print $1}'; }
verdict() { printf '%s\n' "$WY" | awk -F'\t' -v id="$1" '$1==id{print $3}'; }
reason() { printf '%s\n' "$WY" | awk -F'\t' -v id="$1" '$1==id{print $4}'; }
[ -n "$(idv tgl covfix.u_dut 18 tied)" ] || fail "why: fixture lost the tied toggle holes"
for id in $(idv tgl covfix.u_dut 18 tied); do
  [ "$(verdict $id)" = static ] && reason $id | grep -qF "1'b0" && pass || fail "why: tied toggle static ($id: $(verdict $id) $(reason $id))"; done
for id in $(idv line 'covfix.u_dut.g[0].u_leaf' 4); do
  [ "$(verdict $id)" = static ] && pass || fail "why: g[0] line 4 static ($(verdict $id) $(reason $id))"; done
# a branch item does not say which arm it is: needs, with the tie noted
for id in $(idv branch 'covfix.u_dut.g[0].u_leaf' 4); do
  [ "$(verdict $id)" = needs ] && reason $id | grep -q "always false here" && pass || fail "why: g[0] branch 4 needs, tie noted ($(verdict $id) $(reason $id))"; done
for id in $(idv tgl 'covfix.u_dut.g[0].u_leaf' 2 en); do
  [ "$(verdict $id)" = static ] && pass || fail "why: g[0] en tied ($(verdict $id) $(reason $id))"; done
G1=$(printf '%s\n' "$HOLES" | awk -F'\t' '$3=="covfix.u_dut.g[1].u_leaf"{print $1}')
for id in $G1; do [ "$(verdict $id)" != static ] && pass || fail "why: g[1] $id must not be static"; done
for id in $(idv line covfix.u_dut 34); do
  [ "$(verdict $id)" = needs ] && reason $id | grep -qF "mode == 3'd7" && pass || fail "why: line 34 needs mode == 3'd7 ($(verdict $id) $(reason $id))"; done
for id in $(idv line covfix.u_dut 42) $(idv tgl covfix.u_dut 17 dead); do
  [ "$(verdict $id)" != static ] && pass || fail "why: a value-range hole ($id) is not static"; done
id=$(printf '%s\n' "$HOLES" | awk -F'\t' '$2=="fsm" && $7=="states/S_ERR"{print $1}')
[ "$(verdict $id)" = needs ] && reason $id | grep -qF "a == 4'hf" && pass || fail "why: S_ERR needs a == 4'hf ($(verdict $id) $(reason $id))"
id=$(idv assert covfix.u_dut 48 a_vac)
[ "$(verdict $id)" = needs ] && reason $id | grep -q "disable iff" && pass || fail "why: a_vac context ($(verdict $id) $(reason $id))"
id=$(idv group covfix 70 cp_a)
[ "$(verdict $id)" = needs ] && reason $id | grep -qF "[12:15]" && pass || fail "why: cp_a hi values ($(verdict $id) $(reason $id))"
EX=$(mktemp -d); $Q why $V --exclude-ids > $EX/ids.tsv 2>/dev/null
head -1 $EX/ids.tsv | grep -qx $'id\treason' && [ "$(tail -n +2 $EX/ids.tsv | wc -l)" -ge 3 ] && pass || fail "why --exclude-ids format"
tail -n +2 $EX/ids.tsv | cut -f1 | while read i; do [ "$(verdict $i)" = static ] || echo bad; done | grep -q bad && fail "why --exclude-ids lists only static holes" || pass
$Q exclude $V --ids $EX/ids.tsv --out $EX/flow.el >/dev/null 2>&1 && [ -s $EX/flow.el ] && pass || fail "why --exclude-ids is accepted by exclude"
rm -rf $EX
expect_exit "why without a design" 3 $Q why $V --daidir /nonexistent

echo "pass=$NPASS fail=$NFAIL"
[ $NFAIL -eq 0 ] && echo "ALL PASS" || { echo "FAIL $NFAIL"; exit 1; }
