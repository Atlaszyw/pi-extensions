#!/usr/bin/env bash
# Copy fsdbq, covq, fsdbrc, objq and rtlq (with the files they load) into one directory: a flat
# install for DV_TOOLS_TOOL_DIR (the MCP server then runs these copies) or for a machine without
# this repository; flow scripts in other packages also fall back to ~/Tools/fsdb_tool.
# Run it on the machine with Verdi, from this package:
#   scripts/install-tools.sh [DIR]        (DIR defaults to ~/Tools/fsdb_tool)
# pi, the MCP server and the skills do not need it: they run the tools in place.
set -euo pipefail
pkg=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dir=${1:-$HOME/Tools/fsdb_tool}
s=$pkg
mkdir -p "$dir"
(cd "$s/fsdb-tool" && cp fsdb_tool.py fsdbq_core.py fsdbq verdi_env.sh fsdbq_client.py slang_db.py vcs-compat.f rtlq.py rtlq.md "$dir/")
(cd "$s/fsdb-class-objects" && cp objq objq.py fsdbobj_client.py fsdbobj.cpp build_fsdbobj.sh "$dir/")
(cd "$s/vcs-coverage-tool" && cp covq covq.py covq_el.py "$dir/")
(cd "$s/fsdb-rc" && cp fsdbrc fsdbrc.py "$dir/")
(cd "$s/vcd-tool" && cp vcdq vcdq.py "$dir/")
chmod +x "$dir/fsdbq" "$dir/covq" "$dir/fsdbrc" "$dir/objq" "$dir/vcdq" "$dir/build_fsdbobj.sh"
echo "installed fsdbq, vcdq, covq, fsdbrc and objq into $dir"
for t in fsdbq vcdq covq fsdbrc objq; do
	if "$dir/$t" --help >/dev/null 2>&1; then
		echo "  $t --help ok"
	else
		echo "  warning: $dir/$t --help failed: set VERDI_HOME (or NOVAS_HOME) in the environment or ~/.bashrc" >&2
	fi
done
