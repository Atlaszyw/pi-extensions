#!/usr/bin/env bash
# Verify the covq fixture master on THU: both tests' coverage data, the URG report, clean run logs.
cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx OK
cd ~/Projects/fsdb_debug_lab/covfix || exit 1
ok=1
for t in t_a t_b t_c; do [ -d covfix.vdb/snps/coverage/db/testdata/$t ] || { echo "no testdata/$t"; ok=0; }; done
[ -f urg_all/dashboard.txt ] || { echo "no urg_all/dashboard.txt"; ok=0; }
for l in run_a.log run_b.log run_c.log; do grep -q 'Error' $l && { echo "Error in $l"; ok=0; }; done
[ $ok -eq 1 ] && echo OK
EOS
