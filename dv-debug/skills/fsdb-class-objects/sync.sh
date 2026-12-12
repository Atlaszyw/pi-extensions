#!/usr/bin/env bash
# Push objq (objq, objq.py, fsdbobj_client.py, fake_fsdbobj.py, test_objq_unit.py), the fsdbobj
# source and build script, and testdata/class_obj to THU:~/$TDIR/ (TDIR defaults to
# Tools/fsdb_tool_dev, the development copy; testdata lands in $TDIR/testdata/class_obj).
# objq.py imports fsdbq_core.py, which ../fsdb-tool/sync.sh pushes to the same directory.
cd "$(dirname "$0")" || exit 1
TDIR=${TDIR:-Tools/fsdb_tool_dev}
ssh THU "mkdir -p ~/$TDIR/testdata" 2>/dev/null
rsync -a objq objq.py fsdbobj_client.py fake_fsdbobj.py test_objq_unit.py fsdbobj.cpp build_fsdbobj.sh \
  "THU:$TDIR/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
rsync -a testdata/class_obj "THU:$TDIR/testdata/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU "cd ~/$TDIR && chmod +x objq build_fsdbobj.sh" 2>/dev/null
echo "synced to THU:~/$TDIR"
