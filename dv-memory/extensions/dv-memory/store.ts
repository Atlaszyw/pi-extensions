/** Memory files: parsing, serializing and loading across the seed, global and project scopes. Node built-ins only. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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

/** Strips one pair of matching quotes, unless that quote also occurs inside (`"a" 和 "b"` stays as it is). */
function unquote(s: string): string {
	const m = /^(["'])(.*)\1$/.exec(s);
	return m && !m[2].includes(m[1]) ? m[2] : s;
}

/** The frontmatter form of a value: wrapped in the other quote if unquote would strip its own. */
function quote(v: string): string {
	if (unquote(v) === v) return v;
	const q = v[0] === '"' ? "'" : '"';
	return `${q}${v}${q}`;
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
	const head = [`name: ${m.name}`, `description: ${quote(m.description)}`, `category: ${m.category}`];
	if (m.tags.length) head.push(`tags: [${m.tags.map(quote).join(", ")}]`);
	if (m.source) head.push(`source: ${quote(m.source)}`);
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

/**
 * Reads the memories of one scope. A file not named `<name>.md` is an error, not a memory (write and
 * delete go by that file name); duplicates of a name inside the scope are errors and the first is kept.
 */
function loadScope(dir: string, scope: Scope, errors: LoadResult["errors"]): Map<string, Memory> {
	const files = scope === "seed" ? listDir(dir, true).flatMap((d) => listDir(join(dir, d), false).map((f) => join(dir, d, f))) : listDir(dir, false).map((f) => join(dir, f));
	const out = new Map<string, Memory>();
	for (const path of files) {
		try {
			const m = parseMemory(readFileSync(path, "utf8"), path, scope);
			if (basename(path) !== `${m.name}.md`) throw new Error(`文件名和 name 不一致：name 是 ${m.name}，文件应叫 ${m.name}.md`);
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

export const CATEGORY_TITLES: Record<string, string> = {
	tb: "TB 构造",
	stimulus: "激励与约束",
	coverage: "覆盖、断言与形式验证",
	debug: "调试",
	bugs: "常见 RTL bug 模式",
	regression: "回归管理",
	process: "流程与思维",
};

/** How the model reads a memory in full: the memory tool, or the plain read tool. */
export type ReadVia = "tool" | "read";

const SCOPE_MARK: Record<Scope, string> = { seed: "", global: "〔全局〕", project: "〔项目〕" };

function indexHeader(via: ReadVia, roots: Roots): string {
	const head = "以下是你积累的 DV 验证经验索引（名称：摘要）。动手前先看这里，";
	const tail = "〔项目〕〔全局〕是你或用户写入的记忆，优先于种子经验。";
	return via === "tool"
		? `${head}相关的用 memory 工具 read 读全文（可一次读多条）；索引里没有的用 memory search 检索。${tail}`
		: `${head}相关的用 read 工具读全文：种子 ${roots.seed}/<类别>/<名称>.md，全局 ${roots.global}/<名称>.md，项目 ${roots.project}/<名称>.md。${tail}`;
}

/** Memories grouped by category, in the order they first appear (loadMemories already sorts them). */
function groupByCategory(memories: Memory[]): [string, Memory[]][] {
	const groups = new Map<string, Memory[]>();
	for (const m of memories) groups.set(m.category, [...(groups.get(m.category) ?? []), m]);
	return [...groups];
}

const heading = (category: string) => `### ${CATEGORY_TITLES[category] ?? category}（${category}）`;
const entryLine = (m: Memory) => `- ${m.name}${SCOPE_MARK[m.scope]}：${m.description}`;

/** Renders the memory index at the most detailed level that fits the budget; level 3 is returned even if it does not. */
export function renderIndex(memories: Memory[], via: ReadVia, roots: Roots, budget: number): { text: string; level: 1 | 2 | 3 } {
	const header = indexHeader(via, roots);
	const groups = groupByCategory(memories);

	const level1 = [header, ...groups.map(([c, ms]) => [heading(c), ...ms.map(entryLine)].join("\n"))].join("\n\n");
	if (level1.length <= budget) return { text: level1, level: 1 };

	const level2 = [
		header,
		...groups.map(([c, ms]) => {
			const seeds = ms.filter((m) => m.scope === "seed");
			return [heading(c), ...(seeds.length ? [seeds.map((m) => m.name).join(", ")] : []), ...ms.filter((m) => m.scope !== "seed").map(entryLine)].join("\n");
		}),
	].join("\n\n");
	if (level2.length <= budget) return { text: level2, level: 2 };

	const counts = groups.flatMap(([c, ms]) => {
		const n = ms.filter((m) => m.scope === "seed").length;
		return n ? [`${c} ${n} 条`] : [];
	});
	const hint = via === "tool" ? "用 memory search <关键词> 检索。" : `用 ls 浏览 ${roots.seed}/<类别>/ 。`;
	const own = groups.flatMap(([c, ms]) => {
		const mine = ms.filter((m) => m.scope !== "seed");
		return mine.length ? [[heading(c), ...mine.map(entryLine)].join("\n")] : [];
	});
	const level3 = [header, ...(counts.length ? [`种子经验：${counts.join("、")}；${hint}`] : []), ...own].join("\n\n");
	return { text: level3, level: 3 };
}

export interface Hit {
	memory: Memory;
	score: number;
}

/** Lowercase ASCII words (2+ chars) and CJK runs; CJK runs longer than two chars become overlapping bigrams. Deduplicated. */
export function queryTokens(query: string): string[] {
	const tokens: string[] = [];
	for (const seg of query.toLowerCase().match(/[a-z0-9_$.\-]+|[\u3400-\u9fff]+/g) ?? []) {
		if (/^[\u3400-\u9fff]/.test(seg)) {
			const chars = [...seg];
			if (chars.length <= 2) tokens.push(seg);
			else for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i] + chars[i + 1]);
		} else {
			const word = seg.replace(/^[.\-]+|[.\-]+$/g, "");
			if (word.length >= 2) tokens.push(word);
		}
	}
	return [...new Set(tokens)];
}

/** Name hit +3, description or tag hit +2, body hit +1, per token. No tokens lists everything (score 0) in category order. */
export function searchMemories(memories: Memory[], query: string, opts: { category?: string; limit?: number } = {}): Hit[] {
	const pool = opts.category ? memories.filter((m) => m.category === opts.category) : memories;
	const tokens = queryTokens(query);
	if (!tokens.length) return [...pool].sort(byCategory).slice(0, opts.limit).map((memory) => ({ memory, score: 0 }));
	const hits: Hit[] = [];
	for (const memory of pool) {
		const name = memory.name.toLowerCase();
		const desc = [memory.description, ...memory.tags].join("\n").toLowerCase();
		const body = memory.body.toLowerCase();
		let score = 0;
		for (const t of tokens) score += (name.includes(t) ? 3 : 0) + (desc.includes(t) ? 2 : 0) + (body.includes(t) ? 1 : 0);
		if (score > 0) hits.push({ memory, score });
	}
	hits.sort((a, b) => b.score - a.score || (a.memory.name < b.memory.name ? -1 : a.memory.name > b.memory.name ? 1 : 0));
	return hits.slice(0, opts.limit ?? 10);
}

export interface WriteInput {
	name: string;
	description: string;
	category: string;
	body: string;
	tags?: string[];
	source?: string;
}

/** Turns free text into a valid memory name; throws if nothing usable is left. */
export function normalizeName(raw: string): string {
	const name = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	if (!name) throw new Error("name 只能由小写字母、数字和连字符组成（不能用中文）");
	if (name.length > NAME_MAX) throw new Error(`name 太长（最多 ${NAME_MAX} 个字符）：${name}`);
	return name;
}

const SENSITIVE_RES: RegExp[] = [
	/\b\d{2,5}@[A-Za-z0-9][\w.-]*/g,
	// IPv4, but not LRM section numbers such as §16.12.1.2
	/(?<!§ ?)\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
	/\b[A-Z_]*LICENSE_FILE\s*[=:]\s*\S+/g,
	/\bsetenv\s+[A-Z_]*LICENSE_FILE\s+\S+/g,
	/(?:\b(?:password|passwd|pwd|token|secret|api[_-]?key)|密码|口令)\s*[:=：]\s*\S+/gi,
];

/** The fragments of text that look like license servers, IPs or credentials. */
export function findSensitive(text: string): string[] {
	return [...new Set(SENSITIVE_RES.flatMap((re) => [...text.matchAll(re)].map((m) => m[0])))];
}

/** A single-line field, trimmed; throws naming the field. */
function singleLine(field: string, value: string | undefined): string {
	const v = (value ?? "").trim();
	if (/[\r\n]/.test(v)) throw new Error(`${field} 不能含换行`);
	if (unquote(quote(v)) !== v) throw new Error(`${field} 首尾是同一种引号时，中间不能再有另一种引号`);
	return v;
}

function scopeDir(roots: Roots, scope: WritableScope): string {
	if (scope !== "global" && scope !== "project") throw new Error("scope 只能是 global 或 project");
	return roots[scope];
}

export function writeMemory(roots: Roots, scope: WritableScope, input: WriteInput): { path: string; name: string; created: boolean } {
	const dir = scopeDir(roots, scope);
	const name = normalizeName(input.name);
	const description = singleLine("description", input.description);
	if (!description) throw new Error("description 不能为空");
	if ([...description].length > DESCRIPTION_MAX) throw new Error(`description 太长（最多 ${DESCRIPTION_MAX} 个字符）`);
	const category = singleLine("category", input.category).toLowerCase();
	if (!category) throw new Error("category 不能为空");
	if (!/^[a-z0-9-]+$/.test(category)) throw new Error("category 只能由小写字母、数字和连字符组成");
	const source = singleLine("source", input.source);
	const tags = (input.tags ?? []).map((t) => singleLine("tags", t)).filter(Boolean);
	if (tags.some((t) => /[,\[\]]/.test(t))) throw new Error("tags 不能含 , [ ]");
	const body = (input.body ?? "").trim();
	if (!body) throw new Error("body 不能为空");

	const hits = findSensitive([name, description, category, ...tags, source, body].join("\n"));
	if (hits.length) throw new Error(`记忆里不能写入敏感信息（license 服务器、IP、密码等），命中：${hits.join("、")}。去掉具体值后重写。`);

	mkdirSync(dir, { recursive: true });
	if (scope === "project") writeFileSync(join(dir, "PROJECT"), roots.projectPath);
	const path = join(dir, `${name}.md`);
	const created = !existsSync(path);
	const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
	try {
		writeFileSync(tmp, serializeMemory({ name, description, category, tags, source, body }));
		renameSync(tmp, path);
	} catch (e) {
		rmSync(tmp, { force: true });
		throw e;
	}
	return { path, name, created };
}

/** Removes a memory of a writable scope; false if there was none. */
export function deleteMemory(roots: Roots, scope: WritableScope, name: string): boolean {
	const dir = scopeDir(roots, scope);
	if (!NAME_RE.test(name) || name.length > NAME_MAX) throw new Error(`name 不合法：${name}`);
	const path = join(dir, `${name}.md`);
	if (!existsSync(path)) return false;
	rmSync(path);
	return true;
}
