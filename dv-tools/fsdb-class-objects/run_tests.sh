#!/usr/bin/env bash
# Local entry point: the pure-Python unit tests here (test_objq_unit), then sync objq and fsdbq
# to THU:~/$TDIR (default Tools/fsdb_tool_dev, the development copy), run the unit tests there
# under THU's Python 3.6, and test_objq.sh against the RTL fixture and the big FSDBs in
# ~/$TDIR/big (gen_big.sh).
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/fsdb_tool_dev}
python3 -m unittest -q test_objq_unit 2>&1 | tail -1 | grep -qx OK \
  || { python3 -m unittest -q test_objq_unit 2>&1 | tail -20; echo "FAIL: test_objq_unit (local)"; exit 1; }
bash sync.sh >/dev/null && bash ../fsdb-tool/sync.sh >/dev/null || exit 1
ssh THU "cd ~/$TDIR && /usr/bin/python3 -m unittest -q test_objq_unit 2>&1 | tail -1" | grep -qx OK \
  || { echo "FAIL: test_objq_unit (THU python3.6)"; exit 1; }
cat test_objq.sh | ssh THU "bash -s -- ~/$TDIR ~/Projects/fsdb_debug_lab/fixture ~/$TDIR/big" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS"
