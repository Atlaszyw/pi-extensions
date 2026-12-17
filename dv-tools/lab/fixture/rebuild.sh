#!/usr/bin/env bash
# Rebuild the fixture master on THU from a clean copy and make it read-only.
cd "$(dirname "$0")" || exit 1
ssh THU 'chmod -R u+w ~/Projects/fsdb_debug_lab/fixture 2>/dev/null; rm -rf ~/Projects/fsdb_debug_lab/fixture; mkdir -p ~/Projects/fsdb_debug_lab/fixture' 2>/dev/null
rsync -a fixture.sv Makefile THU:Projects/fsdb_debug_lab/fixture/ 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU 'source ~/.bashrc >/dev/null 2>&1; cd ~/Projects/fsdb_debug_lab/fixture && make > make.out 2>&1 && rm -rf csrc make.out && chmod -R a-w . && echo rebuilt' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
