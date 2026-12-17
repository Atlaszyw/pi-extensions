#!/usr/bin/env bash
# Verify generated cases: every case's run.log matches its symptom regex and
# THU holds no BUG_/ANSWER/DIV: leak and no comment that sat inside a BUG_
# block. Reads the answer key and bug_comments.txt written by gen_cases.sh.
SCRATCH=${SCRATCH:-${TMPDIR:-/tmp}/fsdb_debug_lab}   # answer key and bug comments: never in the repo, never on THU
KEY=$SCRATCH/answer_key.tsv
BUGC=$SCRATCH/bug_comments.txt
[ -f "$KEY" ] || { echo "no answer key at $KEY (run gen_cases.sh)"; exit 1; }
[ -f "$BUGC" ] || { echo "no $BUGC (run gen_cases.sh)"; exit 1; }
# the comment list never goes to THU: pull THU's comment lines back and compare here
if [ -s "$BUGC" ]; then
  thu_comments=$(ssh THU 'grep -rh "//" ~/Projects/fsdb_debug_lab/cases --include=*.sv --include=*.svh --include=Makefile' 2>/dev/null)
  if printf '%s\n' "$thu_comments" | grep -qF -f "$BUGC"; then echo "BUG_ block comment on THU"; echo "CASES BAD"; exit 1; fi
fi
{
  echo 'cd ~/Projects/fsdb_debug_lab/cases || exit 1; bad=0'
  tail -n +2 "$KEY" | while IFS=$'\t' read -r id bug f l rx div; do
    printf "n=\$(grep -cE '%s' %s/run.log); echo \"%s %s symptom_hits=\$n\"; [ \"\$n\" -gt 0 ] || bad=1\n" "$rx" "$id" "$id" "$bug"
  done
  echo 'if grep -rlE "BUG_|ANSWER|DIV:" . --include=*.sv --include=Makefile >/dev/null; then echo LEAK; bad=1; fi'
  echo '[ $bad -eq 0 ] && echo "CASES OK" || { echo "CASES BAD"; exit 1; }'
} | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "CASES OK"
