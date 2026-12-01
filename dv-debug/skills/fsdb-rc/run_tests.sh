#!/usr/bin/env bash
# Local entry point: fsdbrc's tests here, then sync to THU:~/$TDIR (default Tools/fsdb_tool_dev) and
# run them again under THU's /usr/bin/python3 (3.6), then the Verdi check (test_rc_verify.sh) when present.
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/fsdb_tool_dev}
python3 -W ignore test_fsdbrc.py 2>&1 | tail -1 | grep -qx OK || { python3 -W ignore test_fsdbrc.py 2>&1 | tail -20; echo "FAIL: test_fsdbrc (local)"; exit 1; }
bash sync.sh >/dev/null || exit 1
ssh THU "cd ~/$TDIR/fsdb-rc && /usr/bin/python3 -W ignore test_fsdbrc.py 2>&1 | tail -1" | grep -qx OK || { echo "FAIL: test_fsdbrc (THU python3.6)"; exit 1; }
if [ -f test_rc_verify.sh ]; then
  cat test_rc_verify.sh | ssh THU "bash -s -- ~/$TDIR ~/Projects/fsdb_debug_lab/fixture ~/Projects/fsdb_debug_lab/cases" 2>&1 \
    | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS" || exit 1
fi
echo OK
