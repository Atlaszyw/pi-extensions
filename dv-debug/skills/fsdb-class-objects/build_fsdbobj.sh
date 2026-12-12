#!/usr/bin/env bash
# Compile fsdbobj.cpp (beside this script) against Verdi's FsdbReader into OUT.
# Usage: build_fsdbobj.sh OUT
# Writes OUT.tmp and renames it, so OUT is either absent or complete. Exits
# non-zero on failure with the compiler output on stderr. Verdi comes from
# VERDI_HOME (or NOVAS_HOME); if neither is set, ~/.bashrc is sourced to find
# it. The compiler is ${OBJQ_CXX:-${FSDBQ_CXX:-g++}}.
out=${1:?usage: build_fsdbobj.sh OUT}
if [ -z "${VERDI_HOME:-}${NOVAS_HOME:-}" ]; then
	source ~/.bashrc >/dev/null 2>&1
fi
VERDI_HOME=${VERDI_HOME:-$NOVAS_HOME}
if [ -z "$VERDI_HOME" ]; then
	echo "build_fsdbobj: VERDI_HOME (or NOVAS_HOME) is not set; point it at the Verdi install" >&2
	exit 1
fi
H=$VERDI_HOME/share/FsdbReader
CXX=${OBJQ_CXX:-${FSDBQ_CXX:-g++}}
src=$(cd "$(dirname "$0")" && pwd)/fsdbobj.cpp
mkdir -p "$(dirname "$out")" || exit 1
if ! $CXX -O2 -I"$H" -DPORT_LINUXAMD64 -DSVR4 "$src" -o "$out.tmp" \
	-L"$H/linux64" -lnffr -lnsys -lpthread -ldl -lrt -lz -Wl,-rpath,"$H/linux64" >&2; then
	rm -f "$out.tmp"
	exit 1
fi
mv -f "$out.tmp" "$out"
