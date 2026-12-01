#!/usr/bin/env bash
# Push fsdbrc to THU:~/$TDIR/ next to fsdbq (TDIR defaults to Tools/fsdb_tool_dev, the development
# copy): fsdbrc, fsdbrc.py and the dev-only Verdi check (rc_verify*, rc_check.tcl, test_rc_verify.sh)
# into the tool dir; test_fsdbrc.py and its testdata into <tool dir>/fsdb-rc/ (fsdbq owns testdata/).
cd "$(dirname "$0")" || exit 1
TDIR=${TDIR:-Tools/fsdb_tool_dev}
F=(); for f in fsdbrc fsdbrc.py rc_verify rc_verify.py rc_check.tcl test_rc_verify.sh; do [ -e "$f" ] && F+=("$f"); done
ssh THU "mkdir -p ~/$TDIR/fsdb-rc" 2>/dev/null
rsync -a "${F[@]}" "THU:$TDIR/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
rsync -a test_fsdbrc.py testdata "THU:$TDIR/fsdb-rc/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU "cd ~/$TDIR && chmod +x fsdbrc && ln -sf ../fsdbrc.py fsdb-rc/fsdbrc.py && { [ ! -e rc_verify ] || chmod +x rc_verify; }" 2>/dev/null
echo "synced to THU:~/$TDIR"
