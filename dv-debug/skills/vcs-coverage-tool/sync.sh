#!/usr/bin/env bash
# Push covq (covq, covq.py, unit tests, testdata), the shared verdi_env.sh, slang_db.py
# with vcs-compat.f (covq why) and
# the spike probe (lab/covfix/spike -> spike/) to THU:~/$TDIR/
# (TDIR defaults to Tools/covq_dev, the development copy).
cd "$(dirname "$0")" || exit 1
TDIR=${TDIR:-Tools/covq_dev}
F=() ; for f in covq covq.py test_covq_unit.py testdata; do [ -e "$f" ] && F+=("$f"); done
ssh THU "mkdir -p ~/$TDIR" 2>/dev/null
rsync -a "${F[@]}" ../fsdb-tool/verdi_env.sh ../fsdb-tool/slang_db.py ../fsdb-tool/vcs-compat.f "THU:$TDIR/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
if [ -d ../../lab/covfix/spike ]; then
  rsync -a ../../lab/covfix/spike/ "THU:$TDIR/spike/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
fi
ssh THU "[ -f ~/$TDIR/covq ] && chmod +x ~/$TDIR/covq; true" 2>/dev/null
echo "synced to THU:~/$TDIR"
