#!/usr/bin/env bash
# 在服务器上安装 pi 离线包（不需要联网，也不需要 npm）。
#
#   sha256sum -c pi-offline-bundle-XXXX.tar.gz.sha256
#   tar xzf pi-offline-bundle-XXXX.tar.gz
#   ./pi-offline-bundle/install.sh
#
# skill 包（pi-skills-bundle）同样用法；每个 skill 是一个独立的包，可以用 --only 挑选。
# skill 之间按"同级目录"互相引用，所以同一套 skill 必须装在同一个 --prefix 下（默认就是）。
#
# 选项：
#   --agent-dir DIR       pi 配置目录（默认 $PI_CODING_AGENT_DIR 或 ~/.pi/agent）
#   --prefix DIR          包的存放位置（默认 <agent-dir 的上一级>/offline-packages，即 ~/.pi/offline-packages；
#                         放在 agent-dir 外面，pi 才会把它写成 ../ 开头的路径，pi-subagents 才能找到包里的子代理）
#   --only a,b            只处理这些包（名字见 manifest.tsv）
#   --skip a,b            跳过这些包
#   --agent-models MODE   子代理的 model 字段：auto（默认，本机没有该模型就去掉，改为沿用会话模型）
#                         | keep（原样保留）| drop（全部去掉）
#   --uninstall           卸载本包里的内容
#   --dry-run             只打印将要执行的操作
#   --pi CMD              pi 命令（默认 pi）
#
# 重复运行是安全的：同名包会被整体替换为新版本，pi 的 settings 里不会出现重复条目。
set -euo pipefail
shopt -s extglob

BUNDLE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
AGENT_DIR=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
PREFIX=""
ONLY="" SKIP="" MODELS=auto UNINSTALL=0 DRY=0 PI=pi
STAMP=$(date +%Y%m%d-%H%M%S)

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

while (($#)); do
	case $1 in
		--agent-dir) AGENT_DIR=$2; shift 2 ;;
		--prefix) PREFIX=$2; shift 2 ;;
		--only) ONLY=$2; shift 2 ;;
		--skip) SKIP=$2; shift 2 ;;
		--agent-models) MODELS=$2; shift 2 ;;
		--uninstall) UNINSTALL=1; shift ;;
		--dry-run) DRY=1; shift ;;
		--pi) PI=$2; shift 2 ;;
		-h | --help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) die "unknown argument $1 (see --help)" ;;
	esac
done
[[ $MODELS == auto || $MODELS == keep || $MODELS == drop ]] || die "--agent-models must be auto, keep or drop"
[[ -f $BUNDLE/manifest.tsv ]] || die "manifest.tsv not found next to install.sh — run it from the extracted bundle"
command -v "$PI" >/dev/null || die "'$PI' not found: install pi first, or pass --pi /path/to/pi"
mkdir -p "$AGENT_DIR"
PREFIX=${PREFIX:-$(cd "$AGENT_DIR/.." && pwd)/offline-packages}
export PI_OFFLINE=1 # never reach the network

run() { if ((DRY)); then say "+ $*"; else "$@"; fi; }
pi_cmd() { run "$PI" --agent-dir "$AGENT_DIR" "$@"; }
selected() {
	[[ -n $ONLY && ",$ONLY," != *",$1,"* ]] && return 1
	[[ -n $SKIP && ",$SKIP," == *",$1,"* ]] && return 1
	return 0
}

# ---------------------------------------------------------------- packages

install_package() {
	local name=$1 src=$BUNDLE/packages/$1 dst=$PREFIX/$1
	local new=$PREFIX/.$1.new.$$ old=$PREFIX/.$1.old.$$
	[[ -d $src ]] || die "$name: missing packages/$name in the bundle"
	say "== $name → $dst"
	run mkdir -p "$PREFIX"
	run rm -rf "$new"
	run cp -a "$src" "$new"
	# Swap the whole directory so a half-copied package is never visible to pi.
	if [[ -e $dst ]]; then run mv "$dst" "$old"; fi
	run mv "$new" "$dst"
	run rm -rf "$old"
	pi_cmd install "$dst"
}

uninstall_package() {
	local name=$1 dst=$PREFIX/$1
	say "== $name: remove $dst"
	pi_cmd remove "$dst" || warn "$name: not registered in pi settings"
	run rm -rf "$dst"
}

# pi stores a package inside the agent dir as a bare relative path ("offline-packages/x").
# pi accepts that, but pi-subagents only resolves "./", "../", "~/" or absolute paths and
# silently skips the package's agents. Rewrite bare entries to "./x" (same location).
normalize_settings() {
	local f=$AGENT_DIR/settings.json
	[[ -f $f ]] || return 0
	local n
	n=$(node -e '
		const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8"));
		let n = 0;
		if (Array.isArray(s.packages)) s.packages = s.packages.map((p) => {
			if (typeof p !== "string" || p === "." || p === ".." || /^(\.\.?\/|\/|~|npm:|git:|file:|https?:)/.test(p)) return p;
			n++; return "./" + p;
		});
		if (n) fs.writeFileSync(f, JSON.stringify(s, null, 2) + "\n");
		console.log(n);' "$f")
	if ((n > 0)); then
		warn "rewrote $n package path(s) in settings.json to ./… so pi-subagents can find their agents;" \
			"a later manual 'pi install' may undo this — prefer a --prefix outside $AGENT_DIR"
	fi
}

# ---------------------------------------------------------------- agents

AVAILABLE=""
load_available_models() {
	[[ $MODELS == auto ]] || return 0
	# `pi --list-models` prints a table whose header starts with "provider  model".
	AVAILABLE=$("$PI" --agent-dir "$AGENT_DIR" --list-models 2>/dev/null |
		awk '/^provider[[:space:]]+model/ {h = 1; next} h && NF >= 2 {print $1 "/" $2}') || true
}

model_available() {
	local m=${1%:@(off|minimal|low|medium|high|xhigh|max)}
	if [[ $m == */* ]]; then
		grep -qxF -- "$m" <<<"$AVAILABLE"
	else # bare id: match the part after "provider/"
		awk -v m="$m" '{ if (substr($0, index($0, "/") + 1) == m) f = 1 } END { exit !f }' <<<"$AVAILABLE"
	fi
}

# Print the agent file as it should be installed (model line handled per --agent-models).
render_agent() {
	local file=$1 model
	model=$(awk 'NR == 1 && /^---$/ {fm = 1; next} fm && /^---$/ {exit} fm && /^model:/ {sub(/^model:[[:space:]]*/, ""); print; exit}' "$file")
	if [[ -n $model && $MODELS != keep ]] && { [[ $MODELS == drop ]] || ! model_available "$model"; }; then
		[[ $MODELS == auto && $UNINSTALL == 0 ]] && warn "$(basename "$file"): model '$model' is not available here; the agent will use the session model"
		awk 'NR == 1 && /^---$/ {fm = 1; print; next} fm && /^---$/ {fm = 0; print; next} fm && /^model:/ {next} {print}' "$file"
	else
		cat "$file"
	fi
}

process_agents() { # name
	local name=$1 src=$BUNDLE/agents/$1 rel target tmp
	[[ -d $src ]] || die "$name: missing agents/$name in the bundle"
	say "== $name → $AGENT_DIR/agents/"
	while IFS= read -r -d '' rel; do
		rel=${rel#./}
		target=$AGENT_DIR/agents/$rel
		tmp=$(mktemp)
		render_agent "$src/$rel" >"$tmp"
		if ((UNINSTALL)); then
			if [[ -f $target ]] && { cmp -s "$tmp" "$target" || cmp -s "$src/$rel" "$target"; }; then
				run rm -f "$target"
				say "   removed $rel"
			elif [[ -f $target ]]; then
				warn "$rel was edited locally, keeping it"
			fi
		elif [[ -f $target ]] && cmp -s "$tmp" "$target"; then
			say "   $rel unchanged"
		else
			if [[ -f $target ]]; then
				run cp -a "$target" "$target.bak-$STAMP"
				say "   $rel differs locally, backup: $rel.bak-$STAMP"
			fi
			run mkdir -p "$(dirname "$target")"
			run install -m 0644 "$tmp" "$target"
			say "   installed $rel"
		fi
		rm -f "$tmp"
	done < <(cd "$src" && find . -type f -name '*.md' -print0 | sort -z)
}

# ---------------------------------------------------------------- main

if [[ -f $BUNDLE/BUNDLE_INFO ]]; then
	want=$(sed -n 's/^pi_version=//p' "$BUNDLE/BUNDLE_INFO")
	have=$("$PI" --version 2>/dev/null || echo unknown)
	say "bundle: $(sed -n 's/^created=//p' "$BUNDLE/BUNDLE_INFO")  (built with pi $want; this machine: pi $have)"
	[[ $want == "$have" ]] || warn "pi version differs from the one the bundle was built with; extensions may depend on pi's API"
fi
((DRY)) && say "(dry run — nothing will change)"
load_available_models

found=0 SELECTED=" "
while IFS=$'\t' read -r name type kind ref commit refs; do
	[[ $name == name ]] && continue # header
	selected "$name" || continue
	found=1 SELECTED="$SELECTED$name "
	case $type in
		package | skills | skill | extension)
			if ((UNINSTALL)); then uninstall_package "$name"; else install_package "$name"; fi ;;
		agents) process_agents "$name" ;;
		*) warn "$name: unknown type '$type', skipped" ;;
	esac
done <"$BUNDLE/manifest.tsv"
((found)) || die "no package matched --only/--skip"

# A skill / extension that names another one needs it installed beside it (same prefix).
if ((!UNINSTALL)); then
	while IFS=$'\t' read -r name type kind ref commit refs; do
		[[ -n ${refs:-} && $refs != - ]] || continue
		[[ $SELECTED == *" $name "* ]] || continue
		missing=""
		for r in ${refs//,/ }; do
			[[ -d $PREFIX/$r || $SELECTED == *" $r "* ]] || missing="$missing $r"
		done
		[[ -z $missing ]] || warn "$name refers to packages that are not installed:$missing (add them with --only)"
	done <"$BUNDLE/manifest.tsv"
fi

if ((!DRY && !UNINSTALL)); then normalize_settings; fi

if ((!DRY)); then
	say ""
	say "pi packages now configured:"
	"$PI" --agent-dir "$AGENT_DIR" list || true
fi
