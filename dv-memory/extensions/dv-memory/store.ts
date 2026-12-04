/** Memory files: parsing, serializing and loading across the seed, global and project scopes. Node built-ins only. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type Scope = "seed" | "global" | "project";
export type WritableScope = "global" | "project";

export const SEED_CATEGORIES: readonly string[] = ["tb", "stimulus", "coverage", "debug", "bugs", "regression", "process"];
export const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const NAME_MAX = 64;
export const DESCRIPTION_MAX = 60;

export interface Memory {
	name: string;
	description: string;
	category: string;
	tags: string[];
	/** "" if absent. */
	source: string;
	body: string;
	scope: Scope;
	path: string;
}

export interface Roots {
	seed: string;
	global: string;
	project: string;
	/** The project's root directory (what the PROJECT file records). */
	projectPath: string;
}

export interface LoadResult {
	memories: Memory[];
	/** Memories overridden by a higher scope with the same name. */
	shadowed: Memory[];
	errors: { path: string; error: string }[];
}

/** Strips one pair of matching quotes. */
function unquote(s: string): string {
	const m = /^(["'])(.*)\1$/.exec(s);
	return m ? m[2] : s;
}

/** Parses a memory file; throws Error with a Chinese reason. */
export function parseMemory(text: string, path: string, scope: Scope): Memory {
	const lines = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
	if (lines[0].trimEnd() !== "---") throw new Error("缺少 frontmatter（文件须以 --- 开头）");
	const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
	if (end < 0) throw new Error("frontmatter 没有结束的 ---");

	const fields = new Map<string, string>();
	for (const line of lines.slice(1, end)) {
		if (!line.trim()) continue;
		const i = line.indexOf(": ");
		if (i < 0) {
			if (line.trimEnd().endsWith(":")) fields.set(line.trimEnd().slice(0, -1).trim(), "");
			continue;
		}
		fields.set(line.slice(0, i).trim(), line.slice(i + 2).trim());
	}
	for (const key of ["name", "description", "category"]) {
		if (!fields.get(key)) throw new Error(`缺少 ${key}`);
	}
	const name = unquote(fields.get("name")!);
	const description = unquote(fields.get("description")!);
	if (!NAME_RE.test(name) || name.length > NAME_MAX) throw new Error(`name 不合法：${name}`);
	if (description.length > DESCRIPTION_MAX) throw new Error(`description 超过 ${DESCRIPTION_MAX} 个字符`);

	const rawTags = fields.get("tags") ?? "";
	const inner = /^\[(.*)\]$/.exec(rawTags);
	const tags = (inner ? inner[1] : rawTags)
		.split(",")
		.map((t) => unquote(t.trim()))
		.filter(Boolean);

	return {
		name,
		description,
		category: unquote(fields.get("category")!),
		tags,
		source: unquote(fields.get("source") ?? ""),
		body: lines.slice(end + 1).join("\n").trim(),
		scope,
		path,
	};
}

export function serializeMemory(m: Pick<Memory, "name" | "description" | "category" | "tags" | "source" | "body">): string {
	const head = [`name: ${m.name}`, `description: ${m.description}`, `category: ${m.category}`];
	if (m.tags.length) head.push(`tags: [${m.tags.join(", ")}]`);
	if (m.source) head.push(`source: ${m.source}`);
	return `---\n${head.join("\n")}\n---\n\n${m.body.trim()}\n`;
}

function listDir(dir: string, dirs: boolean): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((e) => (dirs ? e.isDirectory() : e.name.endsWith(".md") && !e.isDirectory()))
			.map((e) => e.name)
			.sort();
	} catch {
		return [];
	}
}

/** Reads the memories of one scope; duplicates of a name inside the scope are errors and the first is kept. */
function loadScope(dir: string, scope: Scope, errors: LoadResult["errors"]): Map<string, Memory> {
	const files = scope === "seed" ? listDir(dir, true).flatMap((d) => listDir(join(dir, d), false).map((f) => join(dir, d, f))) : listDir(dir, false).map((f) => join(dir, f));
	const out = new Map<string, Memory>();
	for (const path of files) {
		try {
			const m = parseMemory(readFileSync(path, "utf8"), path, scope);
			const prev = out.get(m.name);
			if (prev) errors.push({ path, error: `${scope} 范围内 name 重复：${m.name}（已保留 ${prev.path}）` });
			else out.set(m.name, m);
		} catch (e) {
			errors.push({ path, error: e instanceof Error ? e.message : String(e) });
		}
	}
	return out;
}

function categoryRank(c: string): number {
	const i = SEED_CATEGORIES.indexOf(c);
	return i < 0 ? SEED_CATEGORIES.length : i;
}

/** Seed categories in their fixed order, then others alphabetically; by name within a category. */
function byCategory(a: Memory, b: Memory): number {
	return categoryRank(a.category) - categoryRank(b.category) || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function loadMemories(roots: Roots): LoadResult {
	const errors: LoadResult["errors"] = [];
	const merged = new Map<string, Memory>();
	const shadowed: Memory[] = [];
	for (const [dir, scope] of [[roots.seed, "seed"], [roots.global, "global"], [roots.project, "project"]] as const) {
		for (const m of loadScope(dir, scope, errors).values()) {
			const prev = merged.get(m.name);
			if (prev) shadowed.push(prev);
			merged.set(m.name, m);
		}
	}
	return { memories: [...merged.values()].sort(byCategory), shadowed: shadowed.sort(byCategory), errors };
}

/** The first directory upwards from cwd that holds a .git (directory or file); cwd itself if none. */
export function projectRoot(cwd: string): string {
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return dir;
		if (dirname(dir) === dir) return cwd;
	}
}

/** Same encoding as pi's sessions directory names. */
export function projectKey(root: string): string {
	return `--${root.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

export function memoryRoots(o: { seedDir: string; agentDir: string; cwd: string }): Roots {
	const projectPath = projectRoot(o.cwd);
	return {
		seed: o.seedDir,
		global: join(o.agentDir, "memory", "global"),
		project: join(o.agentDir, "memory", "projects", projectKey(projectPath)),
		projectPath,
	};
}
