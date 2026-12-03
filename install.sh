#!/usr/bin/env bash
# Install every pi package in this folder into pi, in place (compaction-model,
# subagents, bg-process, dv-*, ...). pi loads them from here, so afterwards you
# only replace this folder's contents, run this again (for new packages and the
# MCP x bits below), then restart pi or /reload. Packages pi already has (as
# `pi list` shows them) are skipped.
#
# MCP servers are made executable in every selected package, installed or not,
# since copying the folder can drop the x bit: the files with a #! line in
# <package>/mcp/ (test_* aside), and the programs an MCP server runs directly,
# listed in <package>/mcp/executables (one path per line, relative to the package).
#
#   ./install.sh                  install all that are not installed yet
#   ./install.sh --list           show the packages, and which are installed
#   ./install.sh --only a,b       only these   (--skip a,b: all but these)
#   ./install.sh --dry-run        print the pi commands only
#   ./install.sh --uninstall      remove them from pi again
#   ./install.sh --pi /path/pi    the pi to use (default: pi on PATH)
#
# The pi config dir is PI_CODING_AGENT_DIR (default ~/.pi/agent). Needs only pi:
# no network, no node, no npm.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
PI=pi ONLY="" SKIP="" MODE=install DRY=0

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
	case $1 in
		--list) MODE=list ;;
		--uninstall) MODE=uninstall ;;
		--dry-run) DRY=1 ;;
		--only) ONLY=${2:?--only needs names}; shift ;;
		--skip) SKIP=${2:?--skip needs names}; shift ;;
		--pi) PI=${2:?--pi needs a command}; shift ;;
		-h | --help) sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) die "unknown argument $1 (see --help)" ;;
	esac
	shift
done

# A directory is a pi package when its package.json has a "pi" manifest (or
# the pi-package keyword).
is_package() {
	[ -f "$1/package.json" ] && grep -qE '"pi"[[:space:]]*:|"pi-package"' "$1/package.json"
}
# Runtime npm dependencies declared but not installed: the packages here are
# meant to have none, and the server has no npm to fetch them.
missing_deps() {
	[ ! -d "$1/node_modules" ] && tr -d ' \t\r\n' <"$1/package.json" | grep -q '"dependencies":{"'
}
selected() {
	[ -n "$ONLY" ] && [[ ",$ONLY," != *",$1,"* ]] && return 1
	[ -n "$SKIP" ] && [[ ",$SKIP," == *",$1,"* ]] && return 1
	return 0
}

PKGS=() # name<TAB>path
for d in "$ROOT"/*/; do
	[ -d "$d" ] || continue
	d=${d%/}
	is_package "$d" || continue
	PKGS+=("$(basename "$d")	$d")
done
[ ${#PKGS[@]} -gt 0 ] || die "no pi package found under $ROOT"
if [ -n "$ONLY" ]; then
	for n in ${ONLY//,/ }; do
		printf '%s\n' "${PKGS[@]}" | cut -f1 | grep -qxF "$n" || die "no package named $n (see --list)"
	done
fi

export PI_OFFLINE=1 # never reach the network

# Packages pi has installed for the user (the "User packages:" section of
# `pi list`, whose indented lines are resolved paths), one physical path per line.
installed_paths() {
	"$PI" list </dev/null 2>/dev/null | awk '
		/^[^ ].*:$/ { user = ($0 == "User packages:"); next }
		user && /^    \// { sub(/^    /, ""); print }' |
		while IFS= read -r p; do
			if [ -d "$p" ]; then (cd "$p" && pwd -P); else printf '%s\n' "$p"; fi
		done
}
is_installed() { [ -n "$INSTALLED" ] && printf '%s\n' "$INSTALLED" | grep -qxF "$1"; }

if [ "$MODE" = list ]; then
	# Which are installed is shown when pi is there; the list itself needs no pi.
	INSTALLED="" HAVE_PI=0
	if command -v "$PI" >/dev/null 2>&1; then INSTALLED=$(installed_paths) HAVE_PI=1; fi
	for p in "${PKGS[@]}"; do
		n=${p%%	*} d=${p#*	}
		selected "$n" || continue
		state=""
		[ $HAVE_PI -eq 1 ] && { is_installed "$d" && state=installed || state="-"; }
		printf '%-20s %-10s %s\n' "$n" "$state" "$d"
	done
	exit 0
fi

command -v "$PI" >/dev/null 2>&1 || die "'$PI' not found: install pi first, or pass --pi /path/to/pi"
AGENT_DIR=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
# A package inside the agent dir is stored as a bare relative path, which
# pi-subagents does not resolve: it would silently skip the package's agents.
if [ -d "$AGENT_DIR" ]; then
	agent_real=$(cd "$AGENT_DIR" && pwd -P)
	case "$ROOT/" in "$agent_real"/*) die "this folder is inside $AGENT_DIR: move it out (e.g. ~/pi-extensions), then run install.sh again" ;; esac
fi

# Files of package $1 that must be executable for its MCP servers (see the top).
mcp_executables() {
	local d=$1 f line
	[ -d "$d/mcp" ] || return 0
	while IFS= read -r f; do
		if [ "$(head -c 2 "$f" 2>/dev/null)" = '#!' ]; then printf '%s\n' "$f"; fi
	done < <(find "$d/mcp" -type f ! -name 'test_*' ! -path '*/__pycache__/*' | sort)
	[ -f "$d/mcp/executables" ] || return 0
	while IFS= read -r line || [ -n "$line" ]; do
		line=${line%%#*}
		line=$(printf '%s' "$line" | tr -d ' \t\r')
		[ -n "$line" ] || continue
		case $line in
			/* | ../* | */../* | *.. ) warn "$(basename "$d")/mcp/executables: $line is not a path inside the package" ;;
			*) if [ -f "$d/$line" ]; then printf '%s\n' "$d/$line"; else warn "$(basename "$d")/mcp/executables: no file $line"; fi ;;
		esac
	done <"$d/mcp/executables"
}
if [ "$MODE" = install ]; then
	for p in "${PKGS[@]}"; do
		n=${p%%	*} d=${p#*	}
		selected "$n" || continue
		while IFS= read -r f; do
			[ -x "$f" ] && continue
			if [ $DRY -eq 1 ]; then
				say "+ chmod +x $f"
			elif chmod +x "$f"; then
				say "== $n: made ${f#"$d"/} executable"
			else
				warn "could not make $f executable: its MCP server will not start"
			fi
		done < <(mcp_executables "$d")
	done
fi

INSTALLED=$(installed_paths)
run() { if [ $DRY -eq 1 ]; then say "+ $*"; else "$@" </dev/null; fi; }
found=0 changed=0 skipped=()
for p in "${PKGS[@]}"; do
	n=${p%%	*} d=${p#*	}
	selected "$n" || continue
	found=1
	if [ "$MODE" = uninstall ]; then
		if ! is_installed "$d"; then
			skipped+=("$n")
			continue
		fi
		say "== $n: remove"
		run "$PI" remove "$d"
	else
		if is_installed "$d"; then
			skipped+=("$n")
			continue
		fi
		say "== $n"
		missing_deps "$d" && warn "$n declares npm dependencies but has no node_modules: it may fail to load"
		run "$PI" install "$d"
	fi
	changed=1
done
[ $found -eq 1 ] || die "no package matched --only/--skip"
if [ ${#skipped[@]} -gt 0 ]; then
	if [ "$MODE" = uninstall ]; then say "not installed, skipped: ${skipped[*]}"; else say "already installed, skipped: ${skipped[*]}"; fi
fi

if [ $DRY -eq 0 ] && [ $changed -eq 1 ]; then
	say ""
	"$PI" list </dev/null || true
	[ "$MODE" = install ] && say "" && say "Restart pi (or /reload in a running session) to load them."
fi
exit 0
