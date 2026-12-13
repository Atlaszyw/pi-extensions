#!/usr/bin/env bash
# Hook dv-tools into Claude Code: its MCP server (user scope, every project) and its commands on
# PATH (links in ~/.local/bin, or $DV_TOOLS_BIN_LINKS), so skills linked into ~/.claude/skills can
# run `fsdbq`, `rtlq`, ... as well. Run it again any time: what is already in place is kept, and a
# command of the same name that is not ours is left alone and reported.
set -euo pipefail
pkg=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)
server=$pkg/mcp/dv-tools-mcp
links=${DV_TOOLS_BIN_LINKS:-$HOME/.local/bin}

if command -v claude >/dev/null 2>&1; then
	if info=$(claude mcp get dv-tools 2>/dev/null); then
		cur=$(printf '%s\n' "$info" | sed -n 's/^ *Command: *//p' | head -1)
		if [ "$cur" = "$server" ]; then
			echo "claude: MCP server dv-tools already registered (see: claude mcp get dv-tools)"
		else  # another checkout's (a removed worktree, say): point it at this one
			claude mcp remove --scope user dv-tools >/dev/null
			claude mcp add --scope user dv-tools -- "$server"
			echo "claude: re-registered MCP server dv-tools -> $server (was: ${cur:-unknown})"
		fi
	else
		claude mcp add --scope user dv-tools -- "$server"
		echo "claude: registered MCP server dv-tools -> $server"
	fi
else
	echo "claude is not on PATH; register the server yourself: claude mcp add --scope user dv-tools -- $server" >&2
fi

mkdir -p "$links"
for f in "$pkg"/bin/*; do
	l=$links/$(basename "$f")
	if [ -L "$l" ] && [ "$(readlink -f "$l")" = "$(readlink -f "$f")" ]; then
		echo "link ok: $l"
	elif [ -L "$l" ] && { [ ! -e "$l" ] || case "$(readlink "$l")" in */dv-tools/bin/*) true ;; *) false ;; esac; }; then
		ln -sfn "$f" "$l"  # a link into a removed or another dv-tools checkout
		echo "relinked: $l -> $f"
	elif [ -e "$l" ] || [ -L "$l" ]; then
		echo "left alone: $l exists and is not a link to $f" >&2
	else
		ln -s "$f" "$l"
		echo "linked: $l -> $f"
	fi
done
case ":$PATH:" in
*":$links:"*) ;;
*) echo "note: $links is not on PATH; add it so the commands are found" >&2 ;;
esac
