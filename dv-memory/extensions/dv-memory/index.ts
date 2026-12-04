/**
 * dv-memory — a senior DV verification engineer persona and a searchable, growing memory of
 * verification experience, in one extension with no npm dependencies.
 *
 *   section `dv_persona`   persona.md, in main sessions only (not in subagents)
 *   section `dv_memory`    the memory index, one line per memory within a character budget
 *   tool `memory`          search / read / write / delete
 *   /memory                scopes, counts, parse errors and the index size; search <词> | show <name> | rm <name>
 *
 * Memories are markdown files with frontmatter (store.ts), in three scopes: seed (read-only,
 * <package>/memory/<category>/), global (<agent dir>/memory/global/) and project
 * (<agent dir>/memory/projects/<key>/). A project's own .pi/memory/ is never read.
 * Both sections are rebuilt before every run (persona.md is read again too), so new memories and
 * persona edits show up on the next turn.
 *
 * Imports only node built-ins and modules pi itself provides (pi-ai, pi-tui, typebox).
 *
 * Environment:
 *   PI_DV_MEMORY=0                  the extension registers nothing
 *   PI_DV_PERSONA=0                 no persona, only the index
 *   PI_DV_MEMORY_INDEX_CHARS=16000  character budget of the index
 *   PI_SUBAGENT_DEPTH               > 0 in subagents (set by the subagents package): no persona
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import {
	deleteMemory,
	loadMemories,
	type Memory,
	memoryRoots,
	normalizeName,
	queryTokens,
	type ReadVia,
	renderIndex,
	type Roots,
	type Scope,
	SEED_CATEGORIES,
	searchMemories,
	type WritableScope,
	writeMemory,
} from "./store.ts";

const TOOL = "memory";
const PACKAGE_DIR = fileURLToPath(new URL("../..", import.meta.url));
/** PI_DV_MEMORY_SEED_DIR is for tests only. */
const SEED_DIR = process.env.PI_DV_MEMORY_SEED_DIR || join(PACKAGE_DIR, "memory");
const INDEX_CHARS = positiveInt(process.env.PI_DV_MEMORY_INDEX_CHARS, 16000);
const IS_SUBAGENT = (Number.parseInt(process.env.PI_SUBAGENT_DEPTH ?? "", 10) || 0) > 0;

const SCOPE_LABEL: Record<Scope, string> = { seed: "种子", global: "全局", project: "项目" };
const NO_MATCH = "没有匹配的记忆";

/** The whole string as a positive integer, else the fallback ("12000abc" and "2.5" are not). */
function positiveInt(raw: string | undefined, fallback: number): number {
	const n = Number(raw);
	return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** persona.md, or undefined if it cannot be read. */
function readPersona(): string | undefined {
	try {
		return readFileSync(join(PACKAGE_DIR, "persona.md"), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

const rootsFor = (cwd: string): Roots => memoryRoots({ seedDir: SEED_DIR, agentDir: getAgentDir(), cwd });

/** How the index tells the model to read a memory in full, given the active tools; null: no index. */
const readVia = (tools: string[]): ReadVia | null => (tools.includes(TOOL) ? "tool" : tools.includes("read") ? "read" : null);

/** Search hits as lines `<name>〔作用域〕[<category>] <description>`; a query without usable words matches nothing. */
function searchText(memories: Memory[], query: string, opts: { category?: string; limit?: number } = {}): string {
	if (query.trim() && !queryTokens(query).length) return NO_MATCH;
	const hits = searchMemories(memories, query, opts);
	if (!hits.length) return NO_MATCH;
	return hits.map(({ memory: m }) => `${m.name}〔${SCOPE_LABEL[m.scope]}〕[${m.category}] ${m.description}`).join("\n");
}

/** `# <name>〔作用域〕` and the file as it is on disk. */
function fullText(m: Memory): string {
	return `# ${m.name}〔${SCOPE_LABEL[m.scope]}〕\n${readFileSync(m.path, "utf8").trimEnd()}`;
}

/** `未找到 <name>` and up to three near names; a kebab-case name is searched word by word. */
function notFoundText(memories: Memory[], name: string): string {
	const query = name.replace(/-/g, " ");
	const near = queryTokens(query).length ? searchMemories(memories, query).slice(0, 3) : [];
	return `未找到 ${name}${near.length ? `；相近：${near.map((h) => h.memory.name).join(", ")}` : ""}`;
}

// ---------------------------------------------------------------- tool schema

const parameters = Type.Object({
	action: StringEnum(["search", "read", "write", "delete"] as const, {
		description: "search：关键词检索。read：读全文。write：新建或覆盖。delete：删除。",
	}),
	query: Type.Optional(Type.String({ description: "search：关键词，空格分隔；空 query 列出全部" })),
	category: Type.Optional(
		Type.String({ description: "search：只在这个类别里找；write：类别（tb、stimulus、coverage、debug、bugs、regression、process，或别的小写词）" }),
	),
	limit: Type.Optional(Type.Integer({ minimum: 1, description: "search：最多返回几条（默认 10）" })),
	names: Type.Optional(Type.Array(Type.String(), { description: "read：要读的记忆 name，可一次读多条" })),
	name: Type.Optional(Type.String({ description: "write/delete：记忆 name，小写字母、数字和连字符" })),
	description: Type.Optional(Type.String({ description: "write：进索引的一行摘要，最多 60 个字符" })),
	body: Type.Optional(Type.String({ description: "write：正文，写成 **规则**/**原因**/**怎么用**" })),
	scope: Type.Optional(
		StringEnum(["global", "project"] as const, { description: "write/delete：global 是通用经验，project 只和当前项目有关" }),
	),
	tags: Type.Optional(Type.Array(Type.String(), { description: "write：标签" })),
	source: Type.Optional(Type.String({ description: "write：来源（链接、文档或会话）" })),
});

interface Params {
	action: "search" | "read" | "write" | "delete";
	query?: string;
	category?: string;
	limit?: number;
	names?: string[];
	name?: string;
	description?: string;
	body?: string;
	scope?: WritableScope;
	tags?: string[];
	source?: string;
}

/** Throws naming the parameters the action needs but did not get. */
function need(p: Params, keys: (keyof Params)[]): void {
	const missing = keys.filter((k) => {
		const v = p[k];
		return v === undefined || v === "" || (Array.isArray(v) && !v.length);
	});
	if (missing.length) throw new Error(`${p.action} 缺少参数：${missing.join("、")}`);
}

export default function (pi: ExtensionAPI) {
	if (process.env.PI_DV_MEMORY === "0") return;
	const withPersona = process.env.PI_DV_PERSONA !== "0" && !IS_SUBAGENT;

	// ------------------------------------------------------------ system prompt

	pi.on("before_agent_start", (event, ctx) => {
		const { sections, selectedTools } = event.systemPromptOptions;
		// Read every run, so persona.md edits take effect on the next turn.
		const persona = withPersona ? readPersona() : undefined;
		if (persona) sections.dv_persona = persona;
		else delete sections.dv_persona;

		const via = readVia(selectedTools);
		if (!via) {
			delete sections.dv_memory;
			return;
		}
		const roots = rootsFor(ctx.cwd);
		sections.dv_memory = renderIndex(loadMemories(roots).memories, via, roots, INDEX_CHARS).text;
	});

	// ------------------------------------------------------------ tool

	pi.registerTool({
		name: TOOL,
		label: "Memory",
		description:
			"检索、读取、写入你积累的 DV 验证经验记忆。search 按关键词检索（空 query 列出全部）；read 读一条或多条全文；write 新建或覆盖全局/项目记忆；delete 删除全局/项目记忆。种子经验只读，在全局或项目里写同名记忆即可覆盖它。",
		promptSnippet: "DV 经验记忆：search / read / write / delete",
		promptGuidelines: [
			"动手设计 TB、写 sequence/covergroup/SVA、分诊仿真失败、规划回归之前，先看 dv_memory 索引，相关条目用 memory read 读全文。",
			'什么时候写 memory：本会话里经过验证、而且不显而易见的教训（bug 根因、项目约定、工具陷阱），以及用户的纠正或明确偏好。写之前先 search，已有相近条目就用同一个 name 覆盖更新，不要重复新建。一条记忆只写一件事，正文写成"**规则**/**原因**/**怎么用**"。',
			"不要写进 memory 的：一次性的状态、代码或 git 历史里已有的信息、没验证过的猜测，以及任何密码、license 服务器地址、IP 和内部主机名。只和当前项目有关的写 scope project，通用的写 scope global。",
		],
		parameters,

		async execute(_toolCallId, raw, _signal, _onUpdate, ctx) {
			const p = raw as Params;
			const roots = rootsFor(ctx.cwd);
			const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });

			switch (p.action) {
				case "search":
					return result(searchText(loadMemories(roots).memories, p.query ?? "", { category: p.category, limit: p.limit }));

				case "read": {
					need(p, ["names"]);
					const { memories } = loadMemories(roots);
					const parts = p.names!.map((raw) => {
						let name: string;
						try {
							name = normalizeName(raw);
						} catch (e) {
							return `${raw}：${e instanceof Error ? e.message : String(e)}`;
						}
						const m = memories.find((x) => x.name === name);
						return m ? fullText(m) : notFoundText(memories, name);
					});
					return result(parts.join("\n\n"));
				}

				case "write": {
					need(p, ["scope", "name", "description", "category", "body"]);
					const w = writeMemory(roots, p.scope!, {
						name: p.name!,
						description: p.description!,
						category: p.category!,
						body: p.body!,
						tags: p.tags,
						source: p.source,
					});
					return result(`已写入${SCOPE_LABEL[p.scope!]}记忆 ${w.name}（${w.created ? "新建" : "覆盖"}）：${w.path}`);
				}

				case "delete": {
					need(p, ["scope", "name"]);
					const name = normalizeName(p.name!);
					if (!deleteMemory(roots, p.scope!, name)) throw new Error(`没有${SCOPE_LABEL[p.scope!]}记忆 ${name}`);
					return result(`已删除${SCOPE_LABEL[p.scope!]}记忆 ${name}`);
				}

				default:
					throw new Error(`未知的 action：${String((p as { action: unknown }).action)}`);
			}
		},

		renderCall(args, theme) {
			const a = args as Partial<Params>;
			const target =
				a.action === "write" || a.action === "delete"
					? [a.scope, a.name].filter(Boolean).join("/")
					: a.action === "read"
						? (a.names ?? []).join(", ")
						: (a.query ?? "");
			let text = theme.fg("toolTitle", theme.bold("memory ")) + theme.fg("accent", a.action ?? "");
			if (target) text += ` ${theme.fg("muted", target)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme) {
			const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("");
			const lines = text.split("\n");
			const shown = expanded ? lines : lines.slice(0, 1);
			let out = shown.map((l, i) => theme.fg(i === 0 ? "text" : "toolOutput", l)).join("\n");
			if (lines.length > shown.length) out += `\n${theme.fg("dim", `… 还有 ${lines.length - shown.length} 行`)}`;
			return new Text(out, 0, 0);
		},
	});

	// ------------------------------------------------------------ /memory

	/** Scopes, counts per scope, shadowed memories, parse errors, and the index as the current tools would get it. */
	function summary(roots: Roots): string {
		const { memories, shadowed, errors } = loadMemories(roots);
		// Shadowed memories still count for their own scope.
		const inScope = (scope: Scope) => [...memories, ...shadowed].filter((m) => m.scope === scope);
		const seeds = inScope("seed");
		const seedCats = [...new Set([...SEED_CATEGORIES, ...seeds.map((m) => m.category)])]
			.flatMap((c) => {
				const n = seeds.filter((m) => m.category === c).length;
				return n ? [`${c} ${n}`] : [];
			})
			.join("、");

		const lines = [
			`种子目录：${roots.seed}`,
			`全局目录：${roots.global}`,
			`项目目录：${roots.project}（项目 ${roots.projectPath}）`,
			`种子 ${seeds.length} 条${seedCats ? `（${seedCats}）` : ""}`,
			`全局 ${inScope("global").length} 条`,
			`项目 ${inScope("project").length} 条`,
		];
		if (shadowed.length) {
			lines.push(`被覆盖 ${shadowed.length} 条：${shadowed.map((m) => `${m.name}〔${SCOPE_LABEL[m.scope]}〕`).join(", ")}`);
		}
		if (errors.length) {
			lines.push(`解析出错 ${errors.length} 个文件：`, ...errors.map((e) => `  ${e.path}：${e.error}`));
		}
		const via = readVia(pi.getActiveTools());
		if (via) {
			const index = renderIndex(memories, via, roots, INDEX_CHARS);
			lines.push(`索引：级别 ${index.level}，${index.text.length} 个字符（预算 ${INDEX_CHARS}）`);
		} else {
			lines.push("索引：memory 和 read 工具都没开，不注入");
		}
		return lines.join("\n");
	}

	pi.registerCommand("memory", {
		description: "DV 经验记忆：概况，或 search <词> | show <name> | rm <name>",
		handler: async (args, ctx) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
			const arg = rest.join(" ");
			const say = (text: string, level: "info" | "warning" | "error" = "info") => ctx.ui.notify(text, level);
			const roots = rootsFor(ctx.cwd);

			switch (sub) {
				case "":
					say(summary(roots));
					return;

				case "search":
					if (!arg) return say("用法：/memory search <词>", "warning");
					say(searchText(loadMemories(roots).memories, arg));
					return;

				case "show": {
					if (!arg) return say("用法：/memory show <name>", "warning");
					const { memories } = loadMemories(roots);
					const m = memories.find((x) => x.name === arg);
					say(m ? fullText(m) : notFoundText(memories, arg), m ? "info" : "warning");
					return;
				}

				case "rm": {
					if (!arg) return say("用法：/memory rm <name>", "warning");
					const { memories, shadowed } = loadMemories(roots);
					const all = [...memories, ...shadowed];
					const scope = (["project", "global"] as const).find((s) => all.some((m) => m.scope === s && m.name === arg));
					if (!scope) {
						if (all.some((m) => m.scope === "seed" && m.name === arg)) say("种子记忆只读，可在全局写同名记忆覆盖", "warning");
						else say(`没有记忆 ${arg}`, "warning");
						return;
					}
					if (!ctx.hasUI) return say("/memory rm 要在交互界面里运行（需要确认）", "warning");
					if (!(await ctx.ui.confirm("删除记忆？", `${SCOPE_LABEL[scope]}记忆 ${arg}`))) return say("已取消");
					try {
						say(deleteMemory(roots, scope, arg) ? `已删除${SCOPE_LABEL[scope]}记忆 ${arg}` : `没有${SCOPE_LABEL[scope]}记忆文件 ${arg}.md`);
					} catch (e) {
						say(e instanceof Error ? e.message : String(e), "error");
					}
					return;
				}

				default:
					say("用法：/memory [search <词> | show <name> | rm <name>]", "warning");
			}
		},
	});
}
