#!/usr/bin/env bash
# Local entry point: run the unit tests locally, sync covq to THU:~/$TDIR
# (default Tools/fsdb_tool_dev) and run its tests there.
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/fsdb_tool_dev}
python3 -m unittest -q test_covq_unit 2>&1 | tail -1 | grep -qx OK || { echo "FAIL: test_covq_unit (local)"; exit 1; }
bash sync.sh >/dev/null || exit 1
cat test_covq.sh | ssh THU "bash -s -- ~/$TDIR/covq ~/Projects/fsdb_debug_lab/covfix" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS"
