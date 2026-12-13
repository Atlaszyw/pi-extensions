#!/usr/bin/env bash
# Copy fsdbq, covq, fsdbrc and objq (with the files they load) into one directory:
# the layout the behavior-checker flow expects (env.toml `fsdbq`, default
# ~/Tools/fsdb_tool/fsdbq) and that DV_DEBUG_TOOL_DIR can point the MCP server at.
# Run it on the machine with Verdi, from this package:
#   scripts/install-tools.sh [DIR]        (DIR defaults to ~/Tools/fsdb_tool)
# The skills and the MCP server do not need it: they run the tools in place.
set -euo pipefail
pkg=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dir=${1:-$HOME/Tools/fsdb_tool}
s=$pkg/skills
mkdir -p "$dir"
(cd "$s/fsdb-tool" && cp fsdb_tool.py fsdbq_core.py fsdbq verdi_env.sh fsdbq_client.py slang_db.py vcs-compat.f rtlq.py rtlq.md "$dir/")
(cd "$s/fsdb-class-objects" && cp objq objq.py fsdbobj_client.py fsdbobj.cpp build_fsdbobj.sh "$dir/")
(cd "$s/vcs-coverage-tool" && cp covq covq.py "$dir/")
(cd "$s/fsdb-rc" && cp fsdbrc fsdbrc.py "$dir/")
chmod +x "$dir/fsdbq" "$dir/covq" "$dir/fsdbrc" "$dir/objq" "$dir/build_fsdbobj.sh"
echo "installed fsdbq, covq, fsdbrc and objq into $dir"
for t in fsdbq covq fsdbrc objq; do
	if "$dir/$t" --help >/dev/null 2>&1; then
		echo "  $t --help ok"
	else
		echo "  warning: $dir/$t --help failed: set VERDI_HOME (or NOVAS_HOME) in the environment or ~/.bashrc" >&2
	fi
done
