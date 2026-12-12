#!/usr/bin/env bash
# Local entry point: the pure-Python unit tests here (test_objq_unit, once it exists), then sync
# objq and fsdbq to THU:~/$TDIR (default Tools/fsdb_tool_dev, the development copy) and run
# test_objq.sh there against the RTL fixture and the big FSDBs in ~/$TDIR/big (gen_big.sh).
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/fsdb_tool_dev}
if [ -f test_objq_unit.py ]; then
  python3 -m unittest -q test_objq_unit 2>&1 | tail -1 | grep -qx OK \
    || { python3 -m unittest -q test_objq_unit 2>&1 | tail -20; echo "FAIL: test_objq_unit (local)"; exit 1; }
fi
bash sync.sh >/dev/null && bash ../fsdb-tool/sync.sh >/dev/null || exit 1
cat test_objq.sh | ssh THU "bash -s -- ~/$TDIR ~/Projects/fsdb_debug_lab/fixture ~/$TDIR/big" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS"
