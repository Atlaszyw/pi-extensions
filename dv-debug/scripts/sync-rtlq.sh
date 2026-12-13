#!/usr/bin/env bash
# Copy rtlq (rtlq.py, slang_db.py, vcs-compat.f, rtlq.md) from dv-debug/skills/fsdb-tool, where it is
# edited, into the packages that carry their own copy. test_rtlq.py fails while a copy differs.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
src="$here/../../dv-tools/fsdb-tool"
repo="$(cd "$here/../.." && pwd)"
for d in dv-vp/skills/vplan-tools/rtlq dv-rampup/skills/ramping-up-on-legacy-rtl/rtlq; do
  [ -d "$repo/${d%%/*}" ] || continue
  mkdir -p "$repo/$d"
  cp "$src/rtlq.py" "$src/slang_db.py" "$src/vcs-compat.f" "$src/rtlq.md" "$repo/$d/"
  chmod +x "$repo/$d/rtlq.py"
  echo "synced $d"
done
