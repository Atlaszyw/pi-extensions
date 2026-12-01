#!/bin/bash
# Stand-in for fsdbq in tests: records its arguments and prints a header plus one row.
echo "$@" > fsdbq_args.txt
echo "$@" >&2
printf "edge\ttime_ps"; for a in "${@:5}"; do case "$a" in -*) break;; esac; printf "\t%s" "$a"; done; printf "\n"; printf "pos\t100\t1\n"
