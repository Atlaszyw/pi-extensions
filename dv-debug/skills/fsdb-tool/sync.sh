#!/usr/bin/env bash
# Push fsdb_tool.py + fsdbq_core.py (+ its unit test) + fsdbq + verdi_env.sh + fsdbq_client.py
# + slang_db.py, vcs-compat.f (+ test_slang_db.py), rtlq.py, rtlq.md (+ test_rtlq.py)
# + testdata/ to THU:~/$TDIR/
# (TDIR defaults to Tools/fsdb_tool_dev, the development copy; deploying is install.sh, or TDIR=Tools/fsdb_tool explicitly).
cd "$(dirname "$0")" || exit 1
TDIR=${TDIR:-Tools/fsdb_tool_dev}
ssh THU "mkdir -p ~/$TDIR" 2>/dev/null
rsync -a fsdb_tool.py fsdbq_core.py test_fsdbq_core.py fsdbq verdi_env.sh fsdbq_client.py slang_db.py vcs-compat.f test_slang_db.py test_slang_parity.py rtlq.py rtlq.md test_rtlq.py THU:$TDIR/ 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
rsync -a testdata THU:$TDIR/ 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU "chmod +x ~/$TDIR/fsdbq" 2>/dev/null
echo "synced to THU:~/$TDIR"
