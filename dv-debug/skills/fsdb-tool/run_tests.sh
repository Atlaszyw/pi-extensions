#!/usr/bin/env bash
# Local entry point: the pure-Python tests here (fsdbq_core, skill docs), then sync the tool to
# THU:~/$TDIR (default Tools/fsdb_tool_dev, the development copy) and run fsdbq_core's tests under THU's Python 3.6 and
# the unit tests there.
cd "$(dirname "$0")" || exit 1
export TDIR=${TDIR:-Tools/fsdb_tool_dev}
python3 -m unittest -q test_fsdbq_core 2>&1 | tail -1 | grep -qx OK || { echo "FAIL: test_fsdbq_core (local)"; exit 1; }
python3 -m unittest -q test_slang_db 2>&1 | tail -1 | grep -qx OK || { echo "FAIL: test_slang_db (local)"; exit 1; }
python3 test_skill_docs.py 2>&1 | tail -1 | grep -qx OK || { python3 test_skill_docs.py 2>&1 | tail -20; echo "FAIL: test_skill_docs"; exit 1; }
bash sync.sh >/dev/null && bash ../fsdb-class-objects/sync.sh >/dev/null && bash ../fsdb-rc/sync.sh >/dev/null || exit 1
ssh THU "cd ~/$TDIR && /usr/bin/python3 -m unittest -q test_fsdbq_core 2>&1 | tail -1" | grep -qx OK || { echo "FAIL: test_fsdbq_core (THU python3.6)"; exit 1; }
ssh THU "cd ~/$TDIR && PATH=\$HOME/.local/bin:\$PATH /usr/bin/python3 -m unittest -q test_slang_db 2>&1 | tail -1" | grep -qx OK || { echo "FAIL: test_slang_db (THU python3.6)"; exit 1; }
cat test_fsdb_tool.sh | ssh THU "bash -s -- ~/$TDIR/fsdbq ~/Projects/fsdb_debug_lab/fixture ~/Projects/fsdb_debug_lab/cases" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx "ALL PASS"
