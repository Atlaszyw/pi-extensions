/**
 * Pure logic of the subagents extension: agent discovery, child command lines, parsing a
 * child's JSON event stream, run ids, and the text handed back to the model.
 *
 * Imports only node built-ins, so `node --test` can test it without pi. The YAML
 * frontmatter parser is passed in (pi's own parseFrontmatter at runtime).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";

export type ParseFrontmatter = (text: string) => { frontmatter: Record<string, unknown>; body: string };

export type AgentSource = "package" | "user" | "project";

export interface AgentDef {
	name: string;
	description: string;
	/** Allowlist for the child's --tools; undefined keeps pi's defaults. */
	tools?: string[];
	model?: string;
	thinking?: string;
	/** Skill names the child gets. */
	skills: string[];
	/** false: the child sees only `skills`, not every installed skill. */
	inheritSkills: boolean;
	systemPromptMode: "append" | "replace";
	/** The child may dispatch subagents itself. */
	allowNested: boolean;
	prompt: string;
	source: AgentSource;
	file: string;
}

export interface Discovery {
	agents: Map<string, AgentDef>;
	/** Files that were skipped, and why. */
	problems: string[];
	/** The project's .pi/agents, when it has agents that were not loaded for want of trust. */
	withheldProjectAgents?: string;
}

// ---------------------------------------------------------------- frontmatter values

/** "a, b" or [a, b] -> ["a", "b"]. */
export function toList(value: unknown): string[] {
	const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	return raw.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
}

export function toBool(value: unknown, fallback: boolean): boolean {
	if (typeof value === "boolean") return value;
	if (typeof value === "string") {
		const v = value.trim().toLowerCase();
		if (v === "true" || v === "yes") return true;
		if (v === "false" || v === "no") return false;
	}
	return fallback;
}

function toText(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** One agent file -> its definition, or why it was skipped. */
export function parseAgent(text: string, file: string, source: AgentSource, parse: ParseFrontmatter): AgentDef | string {
	let parsed: ReturnType<ParseFrontmatter>;
	try {
		parsed = parse(text);
	} catch (e) {
		return `${file}: bad frontmatter (${e instanceof Error ? e.message : String(e)})`;
	}
	const fm = parsed.frontmatter ?? {};
	const name = toText(fm.name);
	const description = toText(fm.description);
	if (!name || !description) return `${file}: needs name and description in its frontmatter`;
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return `${file}: bad agent name "${name}"`;
	const tools = toList(fm.tools);
	const mode = toText(fm.systemPromptMode)?.toLowerCase();
	return {
		name,
		description,
		tools: tools.length > 0 ? tools : undefined,
		model: toText(fm.model),
		thinking: toText(fm.thinking),
		skills: toList(fm.skills),
		inheritSkills: toBool(fm.inheritSkills, true),
		systemPromptMode: mode === "replace" ? "replace" : "append",
		allowNested: toBool(fm.allowNestedSubagents, false),
		prompt: parsed.body ?? "",
		source,
		file,
	};
}

// ---------------------------------------------------------------- where agents live

function isDir(p: string): boolean {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

/**
 * A `packages` entry of a settings file -> the package's directory. Local paths are
 * relative to the directory of the settings file; git and npm packages live where
 * `pi install` puts them, under that same directory.
 */
export function resolvePackageRoot(source: string, baseDir: string, home = homedir()): string | undefined {
	const s = source.trim();
	if (!s) return undefined;
	const gitPath = (spec: string): string | undefined => {
		const m = spec
			.replace(/^git:/, "")
			.replace(/^(https?|ssh):\/\//, "")
			.replace(/^[^@/]+@/, "")
			.replace(/#.*$/, "")
			.replace(/@[^/]*$/, "")
			.replace(/\.git$/, "")
			.replace(":", "/")
			.match(/^([^/]+)\/(.+)$/);
		return m ? join(baseDir, "git", m[1], m[2]) : undefined;
	};
	if (s.startsWith("git:")) return gitPath(s);
	if (/^(https?|ssh):\/\//.test(s)) return gitPath(s);
	if (s.startsWith("npm:")) {
		const m = s.slice(4).match(/^(@[^/@]+\/[^@]+|[^@]+)/);
		return m ? join(baseDir, "npm", "node_modules", m[1]) : undefined;
	}
	const p = s.startsWith("file:") ? s.slice(5) : s;
	if (p === "~") return home;
	if (p.startsWith("~/")) return join(home, p.slice(2));
	if (s.startsWith("github:") || s.startsWith("builtin:")) return undefined;
	// Anything else is a local path relative to the settings file (pi's rule), with or without ./
	return isAbsolute(p) ? p : resolve(baseDir, p);
}

/** Package directories listed in a settings file. */
export function packageRootsFromSettings(settingsFile: string): string[] {
	const settings = readJson(settingsFile) as { packages?: unknown } | undefined;
	if (!settings || !Array.isArray(settings.packages)) return [];
	const out: string[] = [];
	for (const entry of settings.packages) {
		const src =
			typeof entry === "string"
				? entry
				: entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string"
					? (entry as { source: string }).source
					: undefined;
		const root = src ? resolvePackageRoot(src, dirname(settingsFile)) : undefined;
		if (root) out.push(root);
	}
	return out;
}

/** Agent directories a package declares: "pi-subagents": {agents} or "pi": {subagents: {agents}}. */
export function agentDirsOfPackage(root: string): string[] {
	const pkg = readJson(join(root, "package.json")) as Record<string, unknown> | undefined;
	if (!pkg || typeof pkg !== "object") return [];
	const blocks: unknown[] = [pkg["pi-subagents"]];
	const pi = pkg.pi as Record<string, unknown> | undefined;
	if (pi && typeof pi === "object") blocks.push(pi.subagents);
	const dirs: string[] = [];
	for (const block of blocks) {
		if (!block || typeof block !== "object") continue;
		const agents = (block as { agents?: unknown }).agents;
		for (const d of typeof agents === "string" ? [agents] : toList(agents)) dirs.push(resolve(root, d));
	}
	return dirs;
}

/** The project's `.pi` directory: pi reads only <cwd>/.pi, and ~/.pi is pi's own home. */
export function projectConfigDir(cwd: string, home = homedir()): string | undefined {
	const dir = resolve(cwd);
	if (dir === resolve(home)) return undefined;
	const candidate = join(dir, ".pi");
	return isDir(candidate) ? candidate : undefined;
}

function agentFiles(dir: string): string[] {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names
		.filter((n) => n.endsWith(".md") && !n.startsWith("."))
		.sort()
		.map((n) => join(dir, n))
		.filter((f) => {
			try {
				return statSync(f).isFile();
			} catch {
				return false;
			}
		});
}

export interface DiscoverOptions {
	agentDir: string;
	cwd: string;
	/** pi trusts the project: the packages of its .pi/settings.json count. */
	projectTrusted: boolean;
	/**
	 * Load the project's .pi/agents too. pi asks no trust question for a folder whose .pi holds
	 * only agents, so the caller decides this from an explicit decision, not from projectTrusted.
	 */
	projectAgents: boolean;
	/** Package roots pi reports for loaded resources (catches what settings parsing misses). */
	extraPackageRoots?: string[];
	parse: ParseFrontmatter;
	home?: string;
}

/**
 * Every agent the session can dispatch. Later sources override earlier ones with the
 * same name: packages (the user's, then the project's), then ~/.pi/agent/agents, then the
 * project's .pi/agents.
 */
export function discoverAgents(o: DiscoverOptions): Discovery {
	const agents = new Map<string, AgentDef>();
	const problems: string[] = [];
	const load = (dir: string, source: AgentSource) => {
		const seenHere = new Set<string>();
		for (const file of agentFiles(dir)) {
			let text: string;
			try {
				text = readFileSync(file, "utf8");
			} catch {
				continue;
			}
			const a = parseAgent(text, file, source, o.parse);
			if (typeof a === "string") {
				problems.push(a);
				continue;
			}
			if (seenHere.has(a.name)) {
				problems.push(`${file}: agent "${a.name}" is defined twice in ${dir}; the first one is used`);
				continue;
			}
			seenHere.add(a.name);
			agents.set(a.name, a);
		}
	};

	const projectDir = projectConfigDir(o.cwd, o.home);
	const roots: string[] = [];
	roots.push(...packageRootsFromSettings(join(o.agentDir, "settings.json")));
	if (projectDir && o.projectTrusted) roots.push(...packageRootsFromSettings(join(projectDir, "settings.json")));
	roots.push(...(o.extraPackageRoots ?? []));
	const seenRoots = new Set<string>();
	const packageAgentDirs: string[] = [];
	for (const root of roots) {
		const r = resolve(root);
		if (seenRoots.has(r)) continue;
		seenRoots.add(r);
		for (const d of agentDirsOfPackage(r)) if (!packageAgentDirs.includes(d)) packageAgentDirs.push(d);
	}
	for (const d of packageAgentDirs) load(d, "package");
	load(join(o.agentDir, "agents"), "user");
	let withheldProjectAgents: string | undefined;
	if (projectDir) {
		const dir = join(projectDir, "agents");
		if (o.projectTrusted && o.projectAgents) load(dir, "project");
		else if (agentFiles(dir).length > 0) withheldProjectAgents = dir;
	}
	return { agents, problems, withheldProjectAgents };
}

/** The APPEND_SYSTEM.md pi loads for a session in cwd: the project's when trusted, else the user's. */
export function appendSystemFileFor(cwd: string, agentDir: string, projectTrusted: boolean): string | undefined {
	const project = join(cwd, ".pi", "APPEND_SYSTEM.md");
	if (projectTrusted && existsSync(project)) return project;
	const user = join(agentDir, "APPEND_SYSTEM.md");
	return existsSync(user) ? user : undefined;
}

/** Whether pi finds a helper binary (rg, fd) without downloading it: in <agentDir>/bin or on PATH. */
export function hasBinary(names: string[], agentDir: string, pathEnv = process.env.PATH ?? ""): boolean {
	const win = process.platform === "win32";
	const exts = win ? [".exe", ".cmd", ""] : [""];
	const isFile = (f: string) => {
		try {
			return statSync(f).isFile();
		} catch {
			return false;
		}
	};
	if (isFile(join(agentDir, "bin", names[0] + (win ? ".exe" : "")))) return true;
	for (const dir of pathEnv.split(delimiter)) {
		if (!dir) continue;
		for (const n of names) for (const x of exts) if (isFile(join(dir, n + x))) return true;
	}
	return false;
}

// ---------------------------------------------------------------- child command line

/**
 * "approve": --approve, the child trusts its folder; "no-approve": it does not; "default": no
 * flag, pi decides from its trust store (a print-mode child never asks, so an undecided folder
 * with project resources stays untrusted).
 */
export type ChildTrust = "approve" | "no-approve" | "default";

/**
 * --approve makes pi trust whatever folder the child starts in, so it is passed only for the
 * folder this session trusts. A child elsewhere gets pi's own decision for its folder.
 */
export function childTrust(parentTrusted: boolean, parentCwd: string, childCwd: string): ChildTrust {
	if (!parentTrusted) return "no-approve";
	return resolve(childCwd) === resolve(parentCwd) ? "approve" : "default";
}

/** pi reads an argument that starts with @ as a file to attach, even after --. */
export function taskArg(task: string): string {
	return task.startsWith("@") ? `Task: ${task}` : task;
}

/** A command line as bash -c takes it: every word quoted when it needs it. */
export function shellCommand(command: string, args: string[]): string {
	const quote = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
	return [command, ...args].map(quote).join(" ");
}

export interface ChildSpec {
	agent: AgentDef;
	task: string;
	/** provider/id of the dispatching session, used when the agent names no model. */
	inheritModel?: string;
	inheritThinking?: string;
	/** SKILL.md of every skill the agent lists, already resolved. */
	skillFiles: string[];
	/** File holding the agent prompt, for systemPromptMode append. */
	promptFile?: string;
	/** The APPEND_SYSTEM.md pi would load; --append-system-prompt turns that discovery off. */
	appendSystemFile?: string;
	sessionDir: string;
	/** Session file of the run to continue: the child forks it into sessionDir and leaves it as it was. */
	forkFrom?: string;
	sessionName?: string;
	trust: ChildTrust;
	/** --offline: no pi.dev checks, no package installs, and no download of rg/fd. */
	offline: boolean;
	/** The child gets the subagent tool (allowNestedSubagents and depth allows it). */
	nested: boolean;
	toolName: string;
}

export function childArgs(s: ChildSpec): string[] {
	const a = s.agent;
	const args = ["--mode", "json", "-p"];
	if (s.offline) args.push("--offline");
	const model = a.model ?? s.inheritModel;
	if (model) args.push("--model", model);
	const thinking = a.thinking ?? (a.model ? undefined : s.inheritThinking);
	if (thinking) args.push("--thinking", thinking);
	if (a.tools) {
		const own = a.tools.filter((t) => t.replace(/^[+-]/, "") !== s.toolName);
		if (own.length > 0 && own.every((t) => t.startsWith("+") || t.startsWith("-"))) {
			// +name/-name entries change pi's default tool set; MCP stays as pi has it.
			if (s.nested) own.push(`+${s.toolName}`);
			args.push("--tools", own.join(","));
		} else {
			if (s.nested) own.push(s.toolName);
			args.push("--tools", own.join(","));
			// The tool list is the agent's contract: MCP servers only when it may name an MCP tool.
			if (!own.some((t) => t.startsWith("mcp__") || t.includes("*"))) args.push("--no-mcp");
		}
	}
	if (!s.nested) args.push("--exclude-tools", s.toolName);
	if (!a.inheritSkills) args.push("--no-skills");
	for (const f of s.skillFiles) args.push("--skill", f);
	if (a.prompt.trim()) {
		if (a.systemPromptMode === "replace") args.push("--system-prompt", a.prompt);
		else if (s.promptFile) {
			if (s.appendSystemFile) args.push("--append-system-prompt", s.appendSystemFile);
			args.push("--append-system-prompt", s.promptFile);
		}
	}
	args.push("--session-dir", s.sessionDir);
	if (s.forkFrom) args.push("--fork", s.forkFrom);
	else if (s.sessionName) args.push("--name", s.sessionName);
	if (s.trust === "approve") args.push("--approve");
	else if (s.trust === "no-approve") args.push("--no-approve");
	args.push("--", taskArg(s.task));
	return args;
}

// ---------------------------------------------------------------- the child's event stream

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	contextTokens: number;
	turns: number;
}

export const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 });

export interface Progress {
	sessionId?: string;
	/** Short lines for the UI: "$ make", "read rtl/top.sv", ... (most recent last). */
	activity: string[];
	/** Text of the last assistant message that has text. */
	finalText: string;
	usage: Usage;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
}

export const emptyProgress = (): Progress => ({ activity: [], finalText: "", usage: emptyUsage() });

const ACTIVITY_KEEP = 30;

function oneLine(s: string, max: number): string {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function describeToolCall(name: string, args: Record<string, unknown> | undefined): string {
	const a = args ?? {};
	const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
	switch (name) {
		case "bash":
			return `$ ${oneLine(str("command"), 100)}`;
		case "read":
		case "write":
		case "edit":
		case "ls":
			return `${name} ${oneLine(str("path") || str("file_path"), 100)}`;
		case "grep":
		case "find":
			return `${name} ${oneLine(str("pattern"), 60)}${str("path") ? ` in ${oneLine(str("path"), 60)}` : ""}`;
		default: {
			const preview = JSON.stringify(a);
			return `${name} ${oneLine(preview, 80)}`;
		}
	}
}

/** Apply one line of `pi --mode json` output. Returns true when something visible changed. */
export function applyEvent(p: Progress, line: string): boolean {
	if (!line.trim()) return false;
	// Skip the events this does not use without parsing them: agent_end carries the whole run.
	const kind = /^\s*\{\s*"type"\s*:\s*"([^"]*)"/.exec(line.slice(0, 80));
	if (kind && kind[1] !== "session" && kind[1] !== "message_end") return false;
	let e: Record<string, unknown>;
	try {
		e = JSON.parse(line);
	} catch {
		return false;
	}
	if (e.type === "session" && typeof e.id === "string") {
		p.sessionId = e.id;
		return false;
	}
	if (e.type !== "message_end") return false;
	const m = e.message as Record<string, unknown> | undefined;
	if (!m || m.role !== "assistant") return false;
	const content = Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [];
	let text = "";
	for (const part of content) {
		if (part.type === "text" && typeof part.text === "string") text += part.text;
		else if (part.type === "toolCall" && typeof part.name === "string")
			p.activity.push(describeToolCall(part.name, part.arguments as Record<string, unknown>));
	}
	if (text.trim()) {
		p.finalText = text;
		p.activity.push(`» ${oneLine(text, 120)}`);
	}
	if (p.activity.length > ACTIVITY_KEEP) p.activity.splice(0, p.activity.length - ACTIVITY_KEEP);
	const u = m.usage as Record<string, unknown> | undefined;
	if (u) {
		const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
		p.usage.turns++;
		p.usage.input += n("input");
		p.usage.output += n("output");
		p.usage.cacheRead += n("cacheRead");
		p.usage.cacheWrite += n("cacheWrite");
		const cost = u.cost as Record<string, unknown> | undefined;
		if (cost && typeof cost.total === "number") p.usage.cost += cost.total;
		p.usage.contextTokens = n("totalTokens");
	}
	if (typeof m.model === "string") p.model = m.model;
	p.stopReason = typeof m.stopReason === "string" ? m.stopReason : undefined;
	p.errorMessage = typeof m.errorMessage === "string" ? m.errorMessage : undefined;
	return true;
}

/** Splits a byte stream into lines; a long line costs time in proportion to its length. */
export class LineSplitter {
	private rest = "";
	private readonly onLine: (line: string) => void;
	constructor(onLine: (line: string) => void) {
		this.onLine = onLine;
	}
	push(chunk: string): void {
		let start = 0;
		for (let nl = chunk.indexOf("\n"); nl !== -1; nl = chunk.indexOf("\n", start)) {
			const piece = chunk.slice(start, nl);
			this.onLine(this.rest ? this.rest + piece : piece);
			this.rest = "";
			start = nl + 1;
		}
		if (start < chunk.length) this.rest += chunk.slice(start);
	}
	end(): void {
		if (this.rest) this.onLine(this.rest);
		this.rest = "";
	}
}

// ---------------------------------------------------------------- runs

export type RunStatus = "queued" | "running" | "completed" | "failed" | "aborted";

/** Next free id for an agent: <agent>-1, <agent>-2, ... */
export function nextRunId(agent: string, taken: Iterable<string>): string {
	let max = 0;
	const prefix = `${agent}-`;
	for (const id of taken) {
		if (!id.startsWith(prefix)) continue;
		const n = Number(id.slice(prefix.length));
		if (Number.isInteger(n) && n > max) max = n;
	}
	return `${prefix}${max + 1}`;
}

/** The session file of a session id inside a session directory. */
export function findSessionFile(dir: string, sessionId: string): string | undefined {
	try {
		const f = readdirSync(dir).find((n) => n.endsWith(`_${sessionId}.jsonl`) || n === `${sessionId}.jsonl`);
		return f ? join(dir, f) : undefined;
	} catch {
		return undefined;
	}
}

export function sessionExists(file: string | undefined): boolean {
	return !!file && existsSync(file);
}

/** Only the first `max` bytes of text, cut at a line end when one is near. */
export function capText(text: string, maxBytes: number): { text: string; cut: boolean } {
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, cut: false };
	let t = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8").replace(/�$/, "");
	const nl = t.lastIndexOf("\n");
	if (nl > maxBytes * 0.8) t = t.slice(0, nl);
	return { text: t, cut: true };
}

export function formatDuration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

export function formatTokens(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1000000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1000000).toFixed(1)}M`;
}

export function formatUsage(u: Usage): string {
	const parts: string[] = [];
	if (u.turns) parts.push(`${u.turns} turn${u.turns > 1 ? "s" : ""}`);
	if (u.input) parts.push(`↑${formatTokens(u.input)}`);
	if (u.output) parts.push(`↓${formatTokens(u.output)}`);
	if (u.cacheRead) parts.push(`R${formatTokens(u.cacheRead)}`);
	if (u.cost) parts.push(`$${u.cost.toFixed(4)}`);
	return parts.join(" ");
}

/** Counting semaphore: at most `limit` holders at once, first come first served. */
export class Semaphore {
	private active = 0;
	private readonly waiting: (() => void)[] = [];
	private readonly limit: number;
	constructor(limit: number) {
		this.limit = limit;
	}
	async acquire(signal?: AbortSignal): Promise<() => void> {
		if (signal?.aborted) throw new Error("aborted");
		if (this.active < this.limit) {
			this.active++;
			return this.releaser();
		}
		await new Promise<void>((ok, fail) => {
			const go = () => {
				signal?.removeEventListener("abort", stop);
				ok();
			};
			const stop = () => {
				const i = this.waiting.indexOf(go);
				if (i >= 0) this.waiting.splice(i, 1);
				fail(new Error("aborted"));
			};
			this.waiting.push(go);
			signal?.addEventListener("abort", stop, { once: true });
		});
		this.active++;
		return this.releaser();
	}
	private releaser(): () => void {
		let done = false;
		return () => {
			if (done) return;
			done = true;
			this.active--;
			this.waiting.shift()?.();
		};
	}
	get busy(): number {
		return this.active;
	}
}

export function parseIntEnv(value: string | undefined, fallback: number, min: number, max: number): number {
	const n = Number(value);
	if (value === undefined || value.trim() === "" || !Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(n)));
}

/** First sentence-ish of a description, for the tool's agent list. */
export function shortDescription(d: string, max = 110): string {
	return oneLine(d, max);
}

export function sessionNameFor(agent: string, task: string): string {
	return `${agent}: ${oneLine(task, 60)}`;
}

/** Safe file name piece. */
export function safeName(s: string): string {
	return basename(s).replace(/[^\w.-]+/g, "_");
}
