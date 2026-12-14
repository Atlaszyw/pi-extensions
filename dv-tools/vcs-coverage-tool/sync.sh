#!/usr/bin/env bash
# Push fsdbq's files first (via ../fsdb-tool/sync.sh: fsdbq, fsdbq_client.py,
# verdi_env.sh, ...), then covq's files into the same flat THU:~/$TDIR/ so that
# covq finds fsdbq_client.py beside it (TDIR defaults to Tools/fsdb_tool_dev).
cd "$(dirname "$0")" || exit 1
TDIR=${TDIR:-Tools/fsdb_tool_dev}
TDIR=$TDIR bash ../fsdb-tool/sync.sh || exit 1
rsync -a covq covq.py covq_el.py test_covq_unit.py testdata "THU:$TDIR/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU "chmod +x ~/$TDIR/covq" 2>/dev/null
echo "synced to THU:~/$TDIR"
