#!/usr/bin/env bash
# Rebuild the covq fixture master on THU from a clean copy and make it read-only.
cd "$(dirname "$0")" || exit 1
R=Projects/fsdb_debug_lab/covfix   # the only place the master's path is written
ssh THU "chmod -R u+w ~/$R 2>/dev/null; rm -rf ~/$R; mkdir -p ~/$R" 2>/dev/null
rsync -a covfix_pkg.sv covfix.sv Makefile "THU:$R/" 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
ssh THU "source ~/.bashrc >/dev/null 2>&1; cd ~/$R && if make > make.out 2>&1; then rm -rf csrc make.out && chmod -R a-w . && echo rebuilt; else tail -30 make.out; fi" 2>&1 \
  | grep -vE "WARNING|store now|need to be upgraded" | tee /dev/stderr | tail -1 | grep -qx rebuilt
