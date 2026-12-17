#!/usr/bin/env bash
# Verify the fixture on THU was built with KDB and contains the asserted signals.
cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
source ~/.bashrc >/dev/null 2>&1
cd ~/Projects/fsdb_debug_lab/fixture || exit 1
[ -d simv.daidir/kdb.elab++ ] || { echo "no KDB"; exit 1; }
n=$(fsdbdebug -hier_tree fixture.fsdb 2>&1 | grep -cE "fixture\.u_sub\.a_q|fixture\.xreg|fixture\.cnt")
echo "found=$n"; [ "$n" -eq 3 ]
EOS
