#!/usr/bin/env bash
# 同步 pi 扩展仓库，并打成可以离线安装的包（在能上网的机器上运行；macOS / Linux 均可）。
#
#   sync.sh [run]     更新全部 git 来源并打包（默认）；内容没变就不出新包
#   sync.sh fetch     只 clone / 更新 git 来源
#   sync.sh bundle    只用现有镜像打包
#   sync.sh list      列出来源和镜像当前所在的 commit
#
# 选项：--conf FILE  --work DIR  --out DIR  --only a,b  --force（内容没变也打包）
# 环境变量：PI_OFFLINE_CONF  PI_OFFLINE_WORK  PI_OFFLINE_OUT  PI_OFFLINE_KEEP（保留几个旧包，默认 5）
#
#   扩展包（默认）：sync.sh                         → pi-offline-bundle-*.tar.gz
#   skill 包：      sync.sh --conf skills.conf      → pi-skills-bundle-*.tar.gz
#   两份配置都在本仓库的 offline/ 下，路径相对于配置文件；在能上网的 Mac 上运行。
#
# 依赖：bash（macOS 自带的 3.2 即可）、git、node、npm。
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
HELPER=$SCRIPT_DIR/helper.mjs
CONF=${PI_OFFLINE_CONF:-$SCRIPT_DIR/sources.conf}
WORK=${PI_OFFLINE_WORK:-${XDG_CACHE_HOME:-$HOME/.cache}/pi-offline}
OUT=${PI_OFFLINE_OUT:-$HOME/pi-offline-bundles}
KEEP=${PI_OFFLINE_KEEP:-5}
ONLY=""
FORCE=0
STAGE_TMP=""
LOCK_DIR=""

log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

cleanup() {
	if [[ -n $STAGE_TMP ]]; then rm -rf "$STAGE_TMP"; fi
	if [[ -n $LOCK_DIR ]]; then rm -rf "$LOCK_DIR"; fi
	return 0
}
trap cleanup EXIT

# ---------------------------------------------------------------- arguments

CMD=run
POSITIONAL=0
while (($#)); do
	case $1 in
		--conf) CONF=$2; shift 2 ;;
		--work) WORK=$2; shift 2 ;;
		--out) OUT=$2; shift 2 ;;
		--only) ONLY=$2; shift 2 ;;
		--force) FORCE=1; shift ;;
		-h | --help) sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
		-*) die "unknown option $1" ;;
		*)
			((POSITIONAL == 0)) || die "unexpected argument $1"
			CMD=$1 POSITIONAL=1
			shift
			;;
	esac
done
CONF_DIR=$(cd "$(dirname "$CONF")" && pwd)

# ---------------------------------------------------------------- sources.conf

# local paths: absolute, ~/..., or relative to the directory holding sources.conf
resolve_local() {
	case $1 in
		/*) printf '%s\n' "$1" ;;
		"~" | "~/"*) printf '%s\n' "$HOME${1#\~}" ;;
		*) (cd "$CONF_DIR" && cd "$1" 2>/dev/null && pwd) || printf '%s\n' "$CONF_DIR/$1" ;;
	esac
}

# Parallel arrays (bash 3.2 has no associative arrays).
S_KIND=() S_NAME=() S_LOC=() S_REF=() S_TYPE=() S_EXCL=()
BUNDLE_NAME=pi-offline-bundle
load_conf() {
	[[ -f $CONF ]] || die "config not found: $CONF"
	local n=0 line next kind name loc ref rest opt type excl
	while IFS= read -r line || [[ -n $line ]]; do
		n=$((n + 1))
		while [[ $line == *\\ ]] && IFS= read -r next; do # "\" at the end continues the line
			n=$((n + 1))
			line="${line%\\} $next"
		done
		line=${line%%#*}
		[[ -z ${line//[[:space:]]/} ]] && continue
		rest="" name="" loc="" ref=""
		read -r kind name loc ref rest <<<"$line"
		if [[ $kind == bundle ]]; then # "bundle <name>": names the tarball and its root directory
			[[ $name =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "$CONF:$n: bad bundle name '$name'"
			BUNDLE_NAME=$name
			continue
		fi
		[[ $kind == git || $kind == local ]] || die "$CONF:$n: kind must be git, local or bundle, got '$kind'"
		[[ $name =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "$CONF:$n: bad name '$name'"
		[[ -n $loc && -n $ref ]] || die "$CONF:$n: expected: kind name location ref [options]"
		type=package excl=""
		for opt in $rest; do
			case $opt in
				type=package | type=skills | type=skill-each | type=agents) type=${opt#type=} ;;
				exclude=*) excl=${opt#exclude=} ;;
				*) die "$CONF:$n: unknown option '$opt'" ;;
			esac
		done
		[[ $kind == local ]] && loc=$(resolve_local "$loc")
		if [[ -n $ONLY && ",$ONLY," != *",$name,"* ]]; then continue; fi
		S_KIND+=("$kind") S_NAME+=("$name") S_LOC+=("$loc") S_REF+=("$ref") S_TYPE+=("$type") S_EXCL+=("$excl")
	done <"$CONF"
	((${#S_NAME[@]})) || die "no sources selected"
}

# ---------------------------------------------------------------- portability shims

sha256_file() { # prints "hash  file" like sha256sum (Linux) / shasum (macOS)
	if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi
}

# No flock on macOS: an atomic mkdir plus the owner's pid, so a crashed run can be detected.
take_lock() {
	mkdir -p "$WORK"
	local lock=$WORK/.sync-lock pid
	if ! mkdir "$lock" 2>/dev/null; then
		pid=$(cat "$lock/pid" 2>/dev/null || true)
		if [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null; then
			die "another sync is running (pid $pid)"
		fi
		warn "removing stale lock $lock"
		rm -rf "$lock"
		mkdir "$lock" || die "cannot create lock $lock"
	fi
	LOCK_DIR=$lock
	echo $$ >"$lock/pid"
}

# Archive without macOS metadata: no ._AppleDouble files, no xattrs (quarantine, provenance)
# that GNU tar on the server would warn about.
make_tarball() { # out_file dir_containing_root root_name
	if tar --version 2>/dev/null | grep -q bsdtar; then
		if [[ $(uname -s) == Darwin ]]; then
			COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs -C "$2" -czf "$1" "$3"
		else
			tar --no-xattrs -C "$2" -czf "$1" "$3"
		fi
	else
		tar -C "$2" -czf "$1" "$3"
	fi
}

# ---------------------------------------------------------------- git mirrors

mirror() { printf '%s\n' "$WORK/repos/$1"; }

fetch_one() {
	local name=$1 url=$2 ref=$3 dir old target
	dir=$(mirror "$name")
	if [[ ! -d $dir/.git ]]; then
		log "$name: clone $url"
		mkdir -p "$(dirname "$dir")"
		git clone --quiet "$url" "$dir"
		old=none
	else
		git -C "$dir" remote set-url origin "$url"
		git -C "$dir" fetch --quiet --prune --tags --force origin
		old=$(git -C "$dir" rev-parse HEAD)
	fi
	if [[ $ref == - ]]; then
		git -C "$dir" remote set-head origin --auto >/dev/null
		target=$(git -C "$dir" rev-parse origin/HEAD)
	else
		target=$(git -C "$dir" rev-parse --verify --quiet "origin/$ref^{commit}" ||
			git -C "$dir" rev-parse --verify --quiet "$ref^{commit}") || die "$name: ref '$ref' not found"
	fi
	# Mirrors are never edited by hand: always land exactly on the target commit.
	git -C "$dir" checkout --quiet --force --detach "$target"
	git -C "$dir" clean --quiet -fdx
	if [[ $old == "$target" ]]; then log "$name: ${target:0:7}（无更新）"; else log "$name: ${old:0:7} -> ${target:0:7}"; fi
}

cmd_fetch() {
	local i
	for i in "${!S_NAME[@]}"; do
		if [[ ${S_KIND[$i]} == git ]]; then fetch_one "${S_NAME[$i]}" "${S_LOC[$i]}" "${S_REF[$i]}"; fi
	done
	return 0
}

# ---------------------------------------------------------------- bundling

source_commit() { # kind location name
	if [[ $1 == git ]]; then
		git -C "$(mirror "$3")" rev-parse HEAD
	elif git -C "$2" rev-parse --git-dir >/dev/null 2>&1; then
		git -C "$2" describe --always --dirty --abbrev=12
	else
		echo -
	fi
}

NATIVE_FOUND=0
stage_one() { # index stage_root
	local i=$1 root=$2
	local kind=${S_KIND[$1]} name=${S_NAME[$1]} loc=${S_LOC[$1]} type=${S_TYPE[$1]} excl=${S_EXCL[$1]}
	local src dst native
	if [[ $kind == git ]]; then
		src=$(mirror "$name")
		[[ -d $src/.git ]] || die "$name: no mirror yet, run '$0 fetch' first"
	else
		src=$loc
		[[ -d $src ]] || die "$name: directory not found: $src"
	fi

	case $type in
		skill-each)
			stage_skills "$i" "$src" "$root"
			return 0
			;;
		agents)
			dst=$root/agents/$name
			node "$HELPER" copy "$src" "$dst" --exclude "$excl" --ext .md
			;;
		package | skills)
			dst=$root/packages/$name
			node "$HELPER" copy "$src" "$dst" --exclude "$excl"
			if [[ $type == skills ]]; then
				[[ -e $dst/package.json ]] && die "$name: type=skills but the source already has a package.json"
				printf '{\n  "name": "%s",\n  "private": true,\n  "keywords": ["pi-package"],\n  "pi": { "skills": ["./"] }\n}\n' "$name" >"$dst/package.json"
			else
				[[ -f $dst/package.json ]] || die "$name: type=package but there is no package.json"
				if node "$HELPER" has-deps "$dst"; then
					log "$name: npm install（运行时依赖，随包带走）"
					# Same flags pi uses for git packages, plus --ignore-scripts: no third-party install hooks.
					(cd "$dst" && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --ignore-scripts --loglevel=error >/dev/null)
					native=$(node "$HELPER" native-check "$dst")
					if [[ -n $native ]]; then
						NATIVE_FOUND=1
						warn "$name: dependencies contain OS/CPU-specific parts, built for $(uname -s)/$(uname -m):"
						printf '%s\n' "$native" | sed 's/^/    /' >&2
					fi
				fi
			fi
			;;
	esac
	printf '%s\t%s\t%s\t%s\t%s\t-\n' "$name" "$type" "$kind" "${S_REF[$i]}" "$(source_commit "$kind" "$loc" "$name")" >>"$root/manifest.tsv"
}

# type=skill-each: every top-level directory holding a SKILL.md becomes its own pi package,
# named after the directory. Skills find each other as siblings ($VT/../<skill>), so the
# package name must stay equal to the directory name.
stage_skills() { # index src stage_root
	local i=$1 src=$2 root=$3
	local name=${S_NAME[$1]} kind=${S_KIND[$1]} loc=${S_LOC[$1]} excl=${S_EXCL[$1]}
	local d skill declared names="" n=0 commit refs
	for d in "$src"/*/; do
		[[ -f $d/SKILL.md ]] || continue
		skill=$(basename "$d")
		if [[ ",$excl," == *",$skill,"* ]]; then continue; fi
		[[ $skill =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "$name: skill directory '$skill' is not a valid package name"
		[[ -e $root/packages/$skill ]] && die "$name: package '$skill' already exists in this bundle"
		declared=$(awk '/^---[[:space:]]*$/ {c++; next} c == 1 && /^name:/ {sub(/^name:[[:space:]]*/, ""); gsub(/["'\'']/, ""); print; exit}' "$d/SKILL.md")
		[[ $declared == "$skill" ]] || warn "$name/$skill: SKILL.md declares name '$declared' (directory is '$skill')"
		node "$HELPER" copy "$d" "$root/packages/$skill"
		printf '{\n  "name": "%s",\n  "private": true,\n  "keywords": ["pi-package"],\n  "pi": { "skills": ["./"] }\n}\n' "$skill" >"$root/packages/$skill/package.json"
		names="$names,$skill"
		n=$((n + 1))
	done
	names=${names#,}
	((n)) || die "$name: no skill directories (with SKILL.md) under $src"
	commit=$(source_commit "$kind" "$loc" "$name")
	for skill in ${names//,/ }; do
		refs=$(node "$HELPER" skill-refs "$root/packages/$skill" "$names" "$skill")
		printf '%s\tskill\t%s\t%s\t%s\t%s\n' "$skill" "$kind" "${S_REF[$i]}" "$commit" "${refs:--}" >>"$root/manifest.tsv"
	done
	log "$name: $n 个 skill，各自成为独立的包"
}

# Which other packages in this bundle each package mentions, by skill name (skills/<name>/
# or a root SKILL.md). Agent names are left out on purpose: generic ones such as "worker" or
# "reviewer" would match ordinary prose. install.sh warns when a referenced package is missing.
fill_refs() { # stage_root
	local root=$1 spec="" name type kind ref commit refs d members tmp=$1/manifest.tsv.new
	while IFS=$'\t' read -r name type kind ref commit refs; do
		[[ $name == name || ! -d $root/packages/$name ]] && continue
		members=""
		[[ -f $root/packages/$name/SKILL.md ]] && members=$name
		for d in "$root/packages/$name"/skills/*/; do
			[[ -d $d ]] && members="$members,$(basename "$d")"
		done
		spec="$spec$name=${members#,};"
	done <"$root/manifest.tsv"
	while IFS=$'\t' read -r name type kind ref commit refs; do
		if [[ $name != name && -d $root/packages/$name ]]; then
			refs=$(node "$HELPER" group-refs "$root/packages/$name" "$name" "$spec")
			refs=${refs:--}
		fi
		printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$type" "$kind" "$ref" "$commit" "$refs"
	done <"$root/manifest.tsv" >"$tmp"
	mv "$tmp" "$root/manifest.tsv"
}

cmd_bundle() {
	command -v node >/dev/null 2>&1 || die "node is required"
	local ts root fp last file i old
	ts=$(date +%Y%m%d-%H%M%S)
	STAGE_TMP=$(mktemp -d "${TMPDIR:-/tmp}/pi-offline-stage.XXXXXX")
	root=$STAGE_TMP/$BUNDLE_NAME
	mkdir -p "$root/packages" "$root/agents"
	printf 'name\ttype\tkind\tref\tcommit\trefs\n' >"$root/manifest.tsv"
	for i in "${!S_NAME[@]}"; do
		log "${S_NAME[$i]}: 打包（${S_TYPE[$i]}）"
		stage_one "$i" "$root"
	done
	fill_refs "$root"
	install -m 0755 "$SCRIPT_DIR/install-on-server.sh" "$root/install.sh"

	fp=$(node "$HELPER" fingerprint "$root")
	mkdir -p "$OUT"
	last=$(cat "$OUT/.last-fingerprint-$BUNDLE_NAME" 2>/dev/null || true)
	if [[ $fp == "$last" && $FORCE == 0 ]]; then
		log "内容与上一个包相同，不生成新包（用 --force 强制）"
		return 0
	fi
	{
		echo "created=$(date +%Y-%m-%dT%H:%M:%S%z)"
		echo "pi_version=$(pi --version 2>/dev/null || echo unknown)"
		echo "node_version=$(node --version)"
		echo "built_on=$(uname -s)/$(uname -m)"
		echo "native_deps=$([[ $NATIVE_FOUND == 1 ]] && echo yes || echo no)"
		echo "fingerprint=$fp"
	} >"$root/BUNDLE_INFO"

	file=$BUNDLE_NAME-$ts.tar.gz
	make_tarball "$OUT/$file" "$STAGE_TMP" "$BUNDLE_NAME"
	(cd "$OUT" && sha256_file "$file" >"$file.sha256")
	ln -sfn "$file" "$OUT/$BUNDLE_NAME-latest.tar.gz"
	echo "$fp" >"$OUT/.last-fingerprint-$BUNDLE_NAME"
	log "生成 $OUT/$file（$(du -h "$OUT/$file" | cut -f1)）"

	# Keep the newest $KEEP bundles of this name.
	{ ls -1t "$OUT/$BUNDLE_NAME"-2*.tar.gz 2>/dev/null || true; } | tail -n +$((KEEP + 1)) | while read -r old; do
		rm -f "$old" "$old.sha256"
		log "删除旧包 $(basename "$old")"
	done
}

cmd_list() {
	local i dir
	printf '%-18s %-6s %-8s %s\n' NAME KIND TYPE "COMMIT / LOCATION"
	for i in "${!S_NAME[@]}"; do
		dir=$(mirror "${S_NAME[$i]}")
		if [[ ${S_KIND[$i]} == git && ! -d $dir/.git ]]; then
			printf '%-18s %-6s %-8s %s\n' "${S_NAME[$i]}" git "${S_TYPE[$i]}" "(not fetched) ${S_LOC[$i]}"
		else
			printf '%-18s %-6s %-8s %s\n' "${S_NAME[$i]}" "${S_KIND[$i]}" "${S_TYPE[$i]}" \
				"$(source_commit "${S_KIND[$i]}" "${S_LOC[$i]}" "${S_NAME[$i]}" | cut -c1-20)  ${S_LOC[$i]}"
		fi
	done
}

# ---------------------------------------------------------------- main

case $CMD in
	run) load_conf; take_lock; cmd_fetch; cmd_bundle ;;
	fetch) load_conf; take_lock; cmd_fetch ;;
	bundle) load_conf; take_lock; cmd_bundle ;;
	list) load_conf; cmd_list ;;
	*) die "unknown command '$CMD' (run | fetch | bundle | list)" ;;
esac
