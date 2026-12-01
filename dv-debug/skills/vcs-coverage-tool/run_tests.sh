#!/usr/bin/env bash
# Local entry point: sync covq to THU:~/$TDIR (default Tools/covq_dev) and run its tests there.
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/covq_dev}
bash sync.sh >/dev/null || exit 1
cat test_covq.sh | ssh THU "bash -s -- ~/$TDIR/covq ~/Projects/fsdb_debug_lab/covfix" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS"
