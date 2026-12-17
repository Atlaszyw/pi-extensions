#!/usr/bin/env bash
# Build the seeded-bug cases: strip locally (THU never sees BUG_* or ANSWER
# markers), push each case to THU, compile + simulate there, and write the
# answer key to $SCRATCH/answer_key.tsv.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
SCRATCH=${SCRATCH:-${TMPDIR:-/tmp}/fsdb_debug_lab}   # answer key and bug comments: never in the repo, never on THU
OUT=$SCRATCH/lab_out
KEY=$SCRATCH/answer_key.tsv
REMOTE=Projects/fsdb_debug_lab/cases

# case id : macro : source tree (ids are opaque on purpose)
CASES="case_3e1:CLEAN:src case_7a2:BUG_MISMATCH:src case_b54:BUG_HANG:src case_c19:BUG_XPROP:src case_f06:BUG_PROTO:src
       case_4a0:CLEAN:src_soc case_2d8:BUG_HARD_LUT:src_soc case_9e3:BUG_HARD_WRAP:src_soc case_5c7:BUG_HARD_LAT:src_soc"
declare -A SYMPTOM=(
  [CLEAN]='UVM_ERROR :    0'
  [BUG_MISMATCH]='UVM_ERROR .*\[SCB\] MISMATCH'
  [BUG_HANG]='UVM_FATAL .*\[TIMEOUT\]'
  [BUG_XPROP]='\[SCB\] X_ON_DATA'
  [BUG_PROTO]='\[SVA\] OUT_VALID_DROP'
  [BUG_HARD_LUT]='UVM_ERROR .*\[SCB\] MISMATCH'
  [BUG_HARD_WRAP]='UVM_FATAL .*\[TIMEOUT\]'
  [BUG_HARD_LAT]='UVM_ERROR .*\[LAT\]'
)

rm -rf "$OUT"; mkdir -p "$OUT"
BUGC=$SCRATCH/bug_comments.txt   # comment text that sat inside BUG_ blocks (never shipped)
: > "$BUGC"
printf 'case_id\tbug\tfile\tline\tsymptom_regex\tdiv_signal\n' > "$KEY"
for c in $CASES; do
  id=${c%%:*}; rest=${c#*:}; bug=${rest%%:*}; tree=${rest#*:}
  en=(); [ "$bug" != CLEAN ] && en=(--enable "$bug")
  ans=$(python3 "$here/tools/strip_bugs.py" "$here/$tree" "$OUT/$id" "${en[@]}")
  mv "$OUT/$id/Makefile.case" "$OUT/$id/Makefile"
  if [ "$bug" = CLEAN ]; then
    printf '%s\t%s\t-\t-\t%s\t-\n' "$id" "$bug" "${SYMPTOM[$bug]}" >> "$KEY"
  else
    [ "$(printf '%s\n' "$ans" | grep -c '^ANSWER')" -eq 1 ] || { echo "no unique ANSWER for $bug"; exit 1; }
    f=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $2}')
    l=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $3}')
    d=$(printf '%s\n' "$ans" | awk -F'\t' '/^ANSWER/{print $4}')
    [ -n "$d" ] && [ "$d" != "-" ] || { echo "no DIV for $bug"; exit 1; }
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$bug" "$f" "$l" "${SYMPTOM[$bug]}" "$d" >> "$KEY"
  fi
  printf '%s\n' "$ans" | awk -F'\t' '/^BUGCOMMENT/{print $3}' >> "$BUGC"
  if grep -rqE 'BUG_|ANSWER|DIV:' "$OUT/$id"; then echo "leak in $id"; exit 1; fi
  if [ -s "$BUGC" ] && grep -rqF -f "$BUGC" "$OUT/$id"; then echo "BUG_ block comment leaked into $id"; exit 1; fi
done

ssh THU "chmod -R u+w ~/$REMOTE 2>/dev/null; rm -rf ~/$REMOTE && mkdir -p ~/$REMOTE" 2>/dev/null
rsync -a "$OUT"/ "THU:$REMOTE/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded" || true

cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
source ~/.bashrc >/dev/null 2>&1
cd ~/Projects/fsdb_debug_lab/cases
for d in case_*; do ( cd $d && make > make.out 2>&1 ) & done
wait
for d in case_*; do
  printf '%s  fsdb=%s  ' $d "$( [ -f $d/novas.fsdb ] && echo yes || echo NO )"
  grep -E "^UVM_(ERROR|FATAL) :" $d/run.log | tr -s ' ' | tr '\n' ' '; echo
done
EOS
# masters are read-only: eval runs work on private copies (eval/run_eval.sh SRC=)
ssh THU "chmod -R a-w ~/$REMOTE/case_*" 2>/dev/null
echo "answer key: $KEY"
