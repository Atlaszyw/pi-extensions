#!/usr/bin/env node
/**
 * File work for sync.sh, done in Node so it behaves the same on macOS (BSD tools,
 * bash 3.2) and Linux (GNU tools).
 *
 *   copy <src> <dst> [--exclude a,b] [--ext .md]   copy a tree (see SKIP below)
 *   has-deps <pkgdir>                              exit 0 if package.json has runtime dependencies
 *   native-check <pkgdir>                          list native / OS-specific things in node_modules
 *   fingerprint <dir>                              hash of every path + content (BUNDLE_INFO ignored)
 *   skill-refs <skilldir> <a,b,c> <self>           which of the other skill names this skill mentions
 *   group-refs <pkgdir> <self> <p1=a,b;p2=c>        which other packages (by their skill names) this package mentions
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";

/** Never shipped: VCS data, deps (reinstalled per package), Python caches, macOS litter. */
const SKIP = new Set([".git", "node_modules", "__pycache__", ".DS_Store"]);

function die(msg) {
	console.error(`helper: ${msg}`);
	process.exit(2);
}

function option(args, name) {
	const i = args.indexOf(name);
	return i === -1 ? undefined : args[i + 1];
}

function copy(src, dst, args) {
	if (!existsSync(src)) die(`not found: ${src}`);
	const excludes = (option(args, "--exclude") ?? "")
		.split(",")
		.map((e) => e.replace(/^\.\//, "").replace(/\/+$/, ""))
		.filter(Boolean);
	const ext = option(args, "--ext");
	cpSync(src, dst, {
		recursive: true,
		verbatimSymlinks: true,
		filter: (path) => {
			const rel = relative(src, path);
			if (rel === "") return true;
			const parts = rel.split(sep);
			const name = basename(rel);
			if (parts.some((p) => SKIP.has(p)) || name.endsWith(".pyc") || name.startsWith("._")) return false;
			if (excludes.some((e) => rel === e || rel.startsWith(e + sep))) return false;
			if (ext && !lstatSync(path).isDirectory() && !name.endsWith(ext)) return false;
			return true;
		},
	});
}

function hasDeps(dir) {
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	process.exit(Object.keys(pkg.dependencies ?? {}).length > 0 ? 0 : 1);
}

/** Anything that only runs on the OS/CPU it was installed on. */
function nativeCheck(dir) {
	const root = join(dir, "node_modules");
	const found = [];
	const walk = (d) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, entry.name);
			if (entry.isDirectory()) {
				walk(p);
			} else if (entry.name.endsWith(".node") || entry.name === "binding.gyp") {
				found.push(`${relative(dir, p)} (native binary/build)`);
			} else if (entry.name === "package.json") {
				try {
					const pkg = JSON.parse(readFileSync(p, "utf8"));
					if (pkg.os || pkg.cpu) found.push(`${relative(dir, d)} (restricted to os=${pkg.os ?? "*"} cpu=${pkg.cpu ?? "*"})`);
					if (pkg.gypfile) found.push(`${relative(dir, d)} (gypfile)`);
				} catch {
					/* not a manifest we care about */
				}
			}
		}
	};
	if (existsSync(root)) walk(root);
	for (const f of found) console.log(f);
}

function fingerprint(dir) {
	const hash = createHash("sha256");
	const walk = (d) => {
		const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const p = join(d, entry.name);
			const rel = relative(dir, p);
			if (rel === "BUNDLE_INFO") continue;
			if (entry.isSymbolicLink()) hash.update(`L ${rel} -> ${readlinkSync(p)}\n`);
			else if (entry.isDirectory()) walk(p);
			else hash.update(`F ${rel}\n`).update(readFileSync(p));
		}
	};
	walk(dir);
	console.log(hash.digest("hex"));
}

/** Other skills this one names in its text files (instructions, references, scripts). */
function skillRefs(dir, namesCsv, self) {
	const names = namesCsv.split(",").filter((n) => n && n !== self);
	const patterns = names.map((n) => [n, new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`)]);
	const text = /\.(md|txt|py|sh|tcl|toml|ya?ml|json)$/i;
	const found = new Set();
	const walk = (d) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, entry.name);
			if (entry.isDirectory()) walk(p);
			else if (text.test(entry.name) && !(d === dir && entry.name === "package.json")) {
				const body = readFileSync(p, "utf8");
				for (const [name, re] of patterns) if (!found.has(name) && re.test(body)) found.add(name);
			}
		}
	};
	walk(dir);
	console.log([...found].sort().join(","));
}

function groupRefs(dir, self, spec) {
	const groups = spec
		.split(";")
		.filter(Boolean)
		.map((g) => {
			const [gname, names] = g.split("=");
			return [gname, names.split(",").filter(Boolean)];
		})
		.filter(([gname]) => gname !== self);
	const text = /\.(md|txt|py|sh|tcl|toml|ya?ml|json)$/i;
	const bodies = [];
	const walk = (d) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, entry.name);
			if (entry.isDirectory()) walk(p);
			else if (text.test(entry.name) && !(d === dir && entry.name === "package.json")) bodies.push(readFileSync(p, "utf8"));
		}
	};
	walk(dir);
	const all = bodies.join("\n");
	const hit = (n) => new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(all);
	console.log(groups.filter(([, names]) => names.some(hit)).map(([g]) => g).join(","));
}

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
	case "copy":
		copy(args[0], args[1], args.slice(2));
		break;
	case "has-deps":
		hasDeps(args[0]);
		break;
	case "native-check":
		nativeCheck(args[0]);
		break;
	case "fingerprint":
		fingerprint(args[0]);
		break;
	case "skill-refs":
		skillRefs(args[0], args[1], args[2]);
		break;
	case "group-refs":
		groupRefs(args[0], args[1], args[2]);
		break;
	default:
		die("usage: copy | has-deps | native-check | fingerprint | skill-refs | group-refs");
}
