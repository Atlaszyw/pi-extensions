/**
 * subagents — delegate tasks to named agents, each in its own pi process, with no npm
 * dependencies.
 *
 *   tool `subagent`   {agent, task} | {tasks: [...]} (parallel) | {resume: id, task}
 *   /subagents        list the agents this session can dispatch and the runs so far
 *
 * Agents are markdown files with frontmatter (name, description, tools, model, thinking,
 * skills, inheritSkills, systemPromptMode, allowNestedSubagents) found in:
 *   - packages that declare them: "pi-subagents": {"agents": ["./agents"]} in package.json
 *     (or "pi": {"subagents": {"agents": [...]}})
 *   - ~/.pi/agent/agents/*.md
 *   - <cwd>/.pi/agents/*.md, once the folder is trusted explicitly (pi asks nothing for a
 *     .pi that holds only agents; /subagents trust records a Yes in pi's trust.json)
 * A later source overrides an earlier one with the same name.
 *
 * Each run is `pi --mode json -p` with the agent's tools, skills and prompt. Its session
 * is kept (under <agent dir>/subagent-sessions/<session id>/), so a finished run can be
 * resumed with its whole context, also after a restart of this session. A resume forks that
 * session into a new file, so every branch and fork of this session keeps its own copy.
 *
 * Environment:
 *   PI_SUBAGENT_CONCURRENCY=4   subagents running at once per pi process (queued beyond)
 *   PI_SUBAGENT_MAX_DEPTH=3     nesting limit (top session is depth 0)
 * Set for children: PI_SUBAGENT_DEPTH, PI_SUBAGENT_SKILLS (skill name -> SKILL.md, so a
 * child started with --no-skills can still resolve the skills of agents it dispatches),
 * PI_SUBAGENT_RUN_ID.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	getMarkdownTheme,
	hasTrustRequiringProjectResources,
	ProjectTrustStore,
	parseFrontmatter,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import {
	type AgentDef,
	appendSystemFileFor,
	applyEvent,
	capText,
	childArgs,
	childTrust,
	discoverAgents,
	emptyProgress,
	findSessionFile,
	formatDuration,
	formatUsage,
	hasBinary,
	LineSplitter,
	nextRunId,
	type ParseFrontmatter,
	parseIntEnv,
	type Progress,
	type RunStatus,
	safeName,
	Semaphore,
	sessionExists,
	sessionNameFor,
	shortDescription,
	type Usage,
} from "./core.ts";

const TOOL = "subagent";
const ENTRY = "subagent-run";
const CONCURRENCY = parseIntEnv(process.env.PI_SUBAGENT_CONCURRENCY, 4, 1, 32);
const DEPTH = parseIntEnv(process.env.PI_SUBAGENT_DEPTH, 0, 0, 1000);
const MAX_DEPTH = parseIntEnv(process.env.PI_SUBAGENT_MAX_DEPTH, 3, 1, 20);
const MAX_TASKS = 16;
/** Bytes of a run's answer that go back to the model; the whole answer stays in its session. */
const OUTPUT_BUDGET = 160 * 1024;
const OUTPUT_MAX_PER_RUN = 50 * 1024;
const OUTPUT_MIN_PER_RUN = 8 * 1024;
/** Bytes of an answer kept in the tool result details (saved in the session) for the UI. */
const DETAILS_OUTPUT_MAX = 20 * 1024;
const STDERR_KEEP = 8 * 1024;
/** SIGTERM to SIGKILL. Shorter in a nested pi, so it escalates on its children before its parent does on it. */
const KILL_GRACE_MS = Math.max(1000, 5000 - 1500 * DEPTH);
/** Options before `--` on this pi's own command line. */
const CLI_ARGS = (() => {
	const a = process.argv.slice(2);
	const end = a.indexOf("--");
	return end === -1 ? a : a.slice(0, end);
})();
const isTruthy = (v: string | undefined) => !!v && /^(1|true|yes)$/i.test(v);

const parse = parseFrontmatter as unknown as ParseFrontmatter;

interface RunView {
	id: string;
	agent: string;
	task: string;
	resumed: boolean;
	status: RunStatus;
	startedAt?: number;
	endedAt?: number;
	activity: string[];
	output: string;
	error?: string;
	usage: Usage;
	model?: string;
	sessionFile?: string;
}

interface Details {
	runs: RunView[];
	/** Every run failed (or the call was refused): the tool result is marked as an error. */
	failed?: boolean;
}

/** What a finished run leaves behind for resume (also saved as a session entry). */
interface RunRecord {
	id: string;
	agent: string;
	cwd: string;
	sessionFile: string;
}

interface Job {
	agent?: string;
	resume?: string;
	task: string;
	cwd?: string;
}

/** How to start pi again: the same runtime and script, or the same single binary. */
function piInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	const bunVirtual = !!script && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
	if (script && !bunVirtual && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
	if (!/^(node|bun)(\.exe)?$/i.test(process.execPath.split(/[\\/]/).pop() ?? "")) return { command: process.execPath, args };
	return { command: "pi", args };
}

function killGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
	if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) return;
	try {
		process.kill(-proc.pid, signal);
	} catch {
		try {
			proc.kill(signal);
		} catch {
			/* gone */
		}
	}
}

const isDone = (s: RunStatus) => s === "completed" || s === "failed" || s === "aborted";
const isFailed = (s: RunStatus) => s === "failed" || s === "aborted";

/**
 * Per pi process, shared by every instance of this extension (/reload makes a new one):
 * running children and the temp dir for sessions that are not saved. Both are cleaned up when
 * the process exits, also when it exits without a session_shutdown (a crash, a second signal).
 */
interface ProcessState {
	livePids: Set<number>;
	ephemeralRoot?: string;
}
const STATE_KEY = Symbol.for("pi-subagents-lite.process");

function processState(): ProcessState {
	const g = globalThis as unknown as Record<symbol, ProcessState | undefined>;
	const existing = g[STATE_KEY];
	if (existing) return existing;
	const st: ProcessState = { livePids: new Set() };
	g[STATE_KEY] = st;
	process.on("exit", () => {
		for (const pid of st.livePids) {
			try {
				process.kill(-pid, "SIGTERM");
			} catch {
				/* gone */
			}
		}
		if (st.ephemeralRoot) rmSync(st.ephemeralRoot, { recursive: true, force: true });
	});
	return st;
}

/** Resolves once every process has exited; what is left after graceMs gets SIGKILL. */
function waitOrKill(procs: ChildProcess[], graceMs: number): Promise<void> {
	const alive = (p: ChildProcess) => p.exitCode === null && p.signalCode === null;
	const pending = procs.filter(alive);
	if (pending.length === 0) return Promise.resolve();
	return new Promise((done) => {
		let left = pending.length;
		const timer = setTimeout(() => {
			for (const p of pending) if (alive(p)) killGroup(p, "SIGKILL");
			done();
		}, graceMs);
		for (const p of pending)
			p.once("exit", () => {
				if (--left > 0) return;
				clearTimeout(timer);
				done();
			});
	});
}

interface EntryLike {
	type?: string;
	customType?: string;
	data?: unknown;
}

function asRecord(e: EntryLike): RunRecord | undefined {
	if (e.type !== "custom" || e.customType !== ENTRY) return undefined;
	const d = e.data as Partial<RunRecord> | undefined;
	return d?.id && d.agent && d.cwd && d.sessionFile ? (d as RunRecord) : undefined;
}

export default function subagents(pi: ExtensionAPI) {
	/** Finished runs on the current branch of this session: what resume can continue. */
	const records = new Map<string, RunRecord>();
	/** Every run id in the session file, on any branch: a new run never reuses one. */
	const usedIds = new Set<string>();
	const runningIds = new Set<string>();
	/** Ids of runs queued or running, reserved while a call is validated (parallel calls see each other). */
	const claimed = new Set<string>();
	const live = new Set<ChildProcess>();
	const semaphore = new Semaphore(CONCURRENCY);
	/** skill name -> SKILL.md: inherited from the parent, then this session's own catalog. */
	const skillFiles = new Map<string, string>();
	const packageRoots = new Set<string>();
	/** This session's id, and whether it is saved (its subagent sessions are kept too). */
	let sessionKey = "session";
	let persistent = false;
	let statusCtx: ExtensionContext | undefined;
	/** Set by session_shutdown: a queued run that gets its turn afterwards must not start a child. */
	let closed = false;

	try {
		const inherited = JSON.parse(process.env.PI_SUBAGENT_SKILLS ?? "{}") as Record<string, unknown>;
		for (const [name, file] of Object.entries(inherited)) if (typeof file === "string") skillFiles.set(name, file);
	} catch {
		/* ignore a malformed value */
	}

	/** Skills and package roots pi has loaded, from its command list (skills show up as /skill:name). */
	const refreshCatalog = () => {
		try {
			for (const c of pi.getCommands()) {
				const info = c.sourceInfo as { path?: string; origin?: string; baseDir?: string; source?: string } | undefined;
				if (c.source === "skill" && info?.path) skillFiles.set(c.name.replace(/^skill:/, ""), info.path);
				if (info?.origin === "package" && (info.baseDir ?? info.source)) packageRoots.add((info.baseDir ?? info.source) as string);
			}
		} catch {
			/* not available yet */
		}
	};

	/** pi's saved trust decision for a folder: true, false, or null when there is none. */
	const storedTrust = (cwd: string): boolean | null => {
		try {
			return new ProjectTrustStore(getAgentDir()).get(cwd);
		} catch {
			return null;
		}
	};
	const approvedOnCommandLine = CLI_ARGS.includes("--approve") || CLI_ARGS.includes("-a");

	/**
	 * A project's own agents need an explicit Yes. pi asks only about folders whose .pi has
	 * settings, extensions, skills and the like; for one that holds only agents,
	 * isProjectTrusted() is true without anyone having been asked.
	 */
	const projectAgentsAllowed = (cwd: string, trusted: boolean) =>
		trusted && (approvedOnCommandLine || hasTrustRequiringProjectResources(cwd) || storedTrust(cwd) === true);

	const discover = (cwd: string, trusted: boolean) =>
		discoverAgents({
			agentDir: getAgentDir(),
			cwd,
			projectTrusted: trusted,
			projectAgents: projectAgentsAllowed(cwd, trusted),
			extraPackageRoots: [...packageRoots],
			parse,
		});

	/** Where this session's subagent sessions go. */
	const baseDir = (): string => {
		if (persistent) return join(getAgentDir(), "subagent-sessions", sessionKey);
		const st = processState();
		st.ephemeralRoot ??= mkdtempSync(join(tmpdir(), "pi-subagents-"));
		return join(st.ephemeralRoot, sessionKey);
	};

	const rebuild = (ctx: ExtensionContext) => {
		records.clear();
		usedIds.clear();
		const sm = ctx.sessionManager;
		for (const e of sm.getEntries() as EntryLike[]) {
			const r = asRecord(e);
			if (r) usedIds.add(r.id);
		}
		for (const e of sm.getBranch() as EntryLike[]) {
			const r = asRecord(e);
			if (r) records.set(r.id, r);
		}
	};

	const updateStatus = () => {
		const ctx = statusCtx;
		if (!ctx?.hasUI) return;
		const n = runningIds.size;
		ctx.ui.setStatus("subagents", n > 0 ? `⏳ ${n} subagent${n > 1 ? "s" : ""}` : undefined);
	};

	pi.on("session_start", (_event, ctx) => {
		closed = false;
		statusCtx = ctx;
		refreshCatalog();
		loadout = { cwd: ctx.cwd, trusted: ctx.isProjectTrusted() };
		const sm = ctx.sessionManager;
		sessionKey = safeName(sm.getSessionId());
		persistent = !!sm.getSessionFile();
		rebuild(ctx);
		if (ctx.hasUI && DEPTH === 0) {
			const { withheldProjectAgents } = discover(ctx.cwd, ctx.isProjectTrusted());
			if (withheldProjectAgents && ctx.isProjectTrusted())
				ctx.ui.notify(`The agents in ${withheldProjectAgents} are not loaded until you trust this folder: /subagents trust`, "info");
		}
	});

	// Moving to another point of the session tree changes which runs exist there.
	pi.on("session_tree", (_event, ctx) => rebuild(ctx));

	pi.on("before_agent_start", (event) => {
		for (const s of event.systemPromptOptions.skills ?? []) {
			skillFiles.set(s.name, s.filePath);
			const info = s.sourceInfo as { origin?: string; baseDir?: string; source?: string } | undefined;
			if (info?.origin === "package" && (info.baseDir ?? info.source)) packageRoots.add((info.baseDir ?? info.source) as string);
		}
	});

	// Children are stopped and waited for (pi awaits this), so a nested pi stops its own children
	// before it exits. Unsaved sessions stay until the process exits: /reload and /fork keep them.
	pi.on("session_shutdown", async () => {
		closed = true;
		const procs = [...live];
		for (const proc of procs) killGroup(proc, "SIGTERM");
		runningIds.clear();
		claimed.clear();
		updateStatus();
		statusCtx = undefined;
		await waitOrKill(procs, KILL_GRACE_MS);
	});

	// ------------------------------------------------------------ one run

	async function runOne(
		view: RunView,
		agent: AgentDef,
		cwd: string,
		resumeFile: string | undefined,
		ctx: ExtensionContext,
		signal: AbortSignal | undefined,
		changed: () => void,
	): Promise<string> {
		let release: (() => void) | undefined;
		let promptDir: string | undefined;
		try {
			try {
				release = await semaphore.acquire(signal);
			} catch {
				view.status = "aborted";
				view.error = "aborted before it started";
				return "";
			}
			if (closed || signal?.aborted) {
				view.status = "aborted";
				view.error = "aborted before it started";
				return "";
			}
			view.status = "running";
			view.startedAt = Date.now();
			runningIds.add(view.id);
			updateStatus();
			changed();

			let promptFile: string | undefined;
			if (agent.prompt.trim() && agent.systemPromptMode === "append") {
				promptDir = mkdtempSync(join(tmpdir(), "pi-subagent-prompt-"));
				promptFile = join(promptDir, `${safeName(agent.name)}.md`);
				writeFileSync(promptFile, agent.prompt, { mode: 0o600 });
			}
			const sessionDir = baseDir();
			mkdirSync(sessionDir, { recursive: true });
			const agentDir = getAgentDir();
			const trust = childTrust(ctx.isProjectTrusted(), ctx.cwd, cwd);
			const childTrusted = trust === "approve" || (trust === "default" && storedTrust(cwd) === true);
			const args = childArgs({
				agent,
				task: view.task,
				inheritModel: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
				inheritThinking: ctx.thinkingLevel,
				skillFiles: agent.skills.map((n) => skillFiles.get(n) as string),
				promptFile,
				appendSystemFile: promptFile ? appendSystemFileFor(cwd, agentDir, childTrusted) : undefined,
				sessionDir,
				forkFrom: resumeFile,
				sessionName: sessionNameFor(agent.name, view.task),
				trust,
				// Offline skips pi.dev and package installs, but also the download of rg/fd for grep/find.
				offline: isTruthy(process.env.PI_OFFLINE) || (hasBinary(["rg"], agentDir) && hasBinary(["fd", "fdfind"], agentDir)),
				nested: agent.allowNested && DEPTH + 1 < MAX_DEPTH,
				toolName: TOOL,
			});
			const env = {
				...process.env,
				PI_SUBAGENT_DEPTH: String(DEPTH + 1),
				PI_SUBAGENT_SKILLS: JSON.stringify(Object.fromEntries(skillFiles)),
				PI_SUBAGENT_RUN_ID: view.id,
			};
			const progress: Progress = emptyProgress();
			let stderr = "";
			let aborted = false;
			const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((done) => {
				const inv = piInvocation(args);
				let proc: ChildProcess;
				try {
					proc = spawn(inv.command, inv.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
				} catch (e) {
					done({ code: null, signal: null, error: e instanceof Error ? e : new Error(String(e)) });
					return;
				}
				live.add(proc);
				const pid = proc.pid;
				if (pid !== undefined) processState().livePids.add(pid);
				let killTimer: NodeJS.Timeout | undefined;
				const onAbort = () => {
					aborted = true;
					killGroup(proc, "SIGTERM");
					killTimer = setTimeout(() => killGroup(proc, "SIGKILL"), KILL_GRACE_MS);
					killTimer.unref?.();
				};
				const lines = new LineSplitter((line) => {
					if (applyEvent(progress, line)) {
						view.activity = [...progress.activity];
						view.output = capText(progress.finalText, DETAILS_OUTPUT_MAX).text;
						view.usage = { ...progress.usage };
						view.model = progress.model;
						changed();
					}
				});
				proc.stdout?.setEncoding("utf8");
				proc.stdout?.on("data", (d: string) => lines.push(d));
				proc.stderr?.setEncoding("utf8");
				proc.stderr?.on("data", (d: string) => {
					stderr = (stderr + d).slice(-STDERR_KEEP);
				});
				let settled = false;
				const finish = (r: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => {
					if (settled) return;
					settled = true;
					lines.end();
					live.delete(proc);
					if (pid !== undefined) processState().livePids.delete(pid);
					if (killTimer) clearTimeout(killTimer);
					signal?.removeEventListener("abort", onAbort);
					done(r);
				};
				proc.on("error", (error) => finish({ code: null, signal: null, error }));
				proc.on("close", (code, sig) => finish({ code, signal: sig }));
				if (signal?.aborted) onAbort();
				else signal?.addEventListener("abort", onAbort, { once: true });
			});

			// A resumed run is a fork with an id of its own; the run it continued is left as it was.
			view.sessionFile = progress.sessionId ? findSessionFile(sessionDir, progress.sessionId) : undefined;
			const stderrTail = stderr.trim() ? stderr.trim().split("\n").slice(-20).join("\n") : "";
			if (aborted) {
				view.status = "aborted";
				view.error = "aborted";
			} else if (outcome.error) {
				view.status = "failed";
				view.error = `could not start pi: ${outcome.error.message}`;
			} else if (outcome.signal) {
				view.status = "failed";
				view.error = `pi was killed by ${outcome.signal}${stderrTail ? `\n${stderrTail}` : ""}`;
			} else if (outcome.code !== 0) {
				view.status = "failed";
				view.error = `pi exited with code ${outcome.code}${progress.errorMessage ? `: ${progress.errorMessage}` : ""}${stderrTail ? `\n${stderrTail}` : ""}`;
			} else if (progress.stopReason === "error") {
				view.status = "failed";
				view.error = `model error: ${progress.errorMessage ?? "unknown"}`;
			} else if (progress.stopReason === "aborted") {
				view.status = "aborted";
				view.error = "aborted";
			} else if (progress.stopReason === "length") {
				view.status = "failed";
				view.error = "the answer was cut off at the model's output limit";
			} else {
				view.status = "completed";
			}
			return progress.finalText;
		} catch (e) {
			view.status = "failed";
			view.error = `could not start the run: ${e instanceof Error ? e.message : String(e)}`;
			return "";
		} finally {
			release?.();
			if (promptDir) rmSync(promptDir, { recursive: true, force: true });
			view.endedAt = Date.now();
			// Recorded before the id is released, so no other call can take the id in between.
			if (view.sessionFile && view.startedAt) {
				const rec: RunRecord = { id: view.id, agent: view.agent, cwd, sessionFile: view.sessionFile };
				records.set(rec.id, rec);
				usedIds.add(rec.id);
				pi.appendEntry(ENTRY, rec);
			}
			runningIds.delete(view.id);
			claimed.delete(view.id);
			updateStatus();
			changed();
		}
	}

	// ------------------------------------------------------------ the tool

	// A tool result cannot mark itself as an error; this hook does it from the details.
	pi.on("tool_result", (event) => {
		if (event.toolName === TOOL && (event.details as Details | undefined)?.failed) return { isError: true };
	});

	const JobSchema = Type.Object({
		agent: Type.Optional(Type.String({ description: "Agent name (for a new run)" })),
		resume: Type.Optional(Type.String({ description: "Id of a finished run to continue with its context" })),
		task: Type.String({ description: "What the subagent should do; for resume, the follow-up message" }),
		cwd: Type.Optional(Type.String({ description: "Working directory (default: this session's)" })),
	});

	const params = Type.Object({
		agent: Type.Optional(Type.String({ description: "Agent name, for one new run" })),
		resume: Type.Optional(
			Type.String({ description: "Id of a finished run (e.g. traceability-audit-1) to continue it with its context" }),
		),
		task: Type.Optional(Type.String({ description: "The task (with agent) or the follow-up message (with resume)" })),
		cwd: Type.Optional(Type.String({ description: "Working directory for a new run (default: this session's)" })),
		tasks: Type.Optional(
			Type.Array(JobSchema, { description: `Several runs at once, in parallel (max ${MAX_TASKS})`, maxItems: MAX_TASKS }),
		),
	});

	const describe = (cwd: string, trusted: boolean): string => {
		let list: string;
		try {
			const { agents } = discover(cwd, trusted);
			const lines = [...agents.values()]
				.sort((a, b) => a.name.localeCompare(b.name))
				.map((a) => `- ${a.name}: ${shortDescription(a.description)}`);
			list = lines.length > 0 ? lines.join("\n") : "(none found; /subagents shows where agents are looked for)";
		} catch {
			list = "(see /subagents)";
		}
		return [
			"Delegate a task to a subagent: a separate pi process with a fresh context window and only the tools, skills and instructions of its agent definition. This is the Task tool that agent and prompt files refer to. Returns the subagent's final answer and a run id.",
			`- One run: {agent, task}. Several in parallel: {tasks: [{agent, task}, ...]} (max ${MAX_TASKS}, ${CONCURRENCY} at a time); several subagent calls in one message also run in parallel.`,
			'- Continue a finished run with its whole context: {resume: "<run id>", task: "<follow-up>"}.',
			"- The task text is all the subagent knows of this conversation: give file paths and the exact deliverable.",
			"Agents:",
			list,
		].join("\n");
	};
	/** cwd and trust of the session, for the description the model sees. */
	let loadout: { cwd: string; trusted: boolean } | undefined;

	pi.registerTool({
		name: TOOL,
		label: "Subagent",
		description: describe(process.cwd(), false),
		prepareLoadout() {
			return loadout ? { descriptions: { [TOOL]: describe(loadout.cwd, loadout.trusted) } } : undefined;
		},
		promptSnippet: "Delegate tasks to named agents in their own context (parallel runs, resume by run id)",
		parameters: params,
		prepareArguments(raw: unknown) {
			// Accept Claude Code style Task arguments too: {subagent_type, prompt}.
			const fix = (o: Record<string, unknown>) => {
				const r = { ...o };
				if (r.agent === undefined && typeof r.subagent_type === "string") r.agent = r.subagent_type;
				if (r.task === undefined && typeof r.prompt === "string") r.task = r.prompt;
				delete r.subagent_type;
				delete r.prompt;
				delete r.description;
				return r;
			};
			if (!raw || typeof raw !== "object") return raw as never;
			const r = fix(raw as Record<string, unknown>);
			if (Array.isArray(r.tasks)) r.tasks = r.tasks.map((t) => (t && typeof t === "object" ? fix(t as Record<string, unknown>) : t));
			return r as never;
		},

		async execute(_toolCallId, p, signal, onUpdate, ctx) {
			const fail = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: { runs: [], failed: true } as Details,
			});
			if (DEPTH >= MAX_DEPTH) return fail(`Subagents cannot nest deeper than ${MAX_DEPTH} levels (PI_SUBAGENT_MAX_DEPTH). Do this task yourself.`);
			const single = p.agent !== undefined || p.resume !== undefined || p.task !== undefined;
			if (p.tasks?.length && single) return fail("Give either tasks: [...] or a single agent/resume with task, not both.");
			const jobs: Job[] = p.tasks?.length ? p.tasks : single ? [{ agent: p.agent, resume: p.resume, task: p.task ?? "", cwd: p.cwd }] : [];
			if (jobs.length === 0) return fail("Nothing to run: give {agent, task}, {resume, task} or {tasks: [...]}.");
			if (jobs.length > MAX_TASKS) return fail(`At most ${MAX_TASKS} tasks per call.`);

			statusCtx = ctx;
			refreshCatalog();
			const trusted = ctx.isProjectTrusted();
			const { agents } = discover(ctx.cwd, trusted);
			const available = () => [...agents.keys()].sort().join(", ") || "none";
			const views: RunView[] = [];
			const answers = new Map<RunView, string>();
			const starts: (() => Promise<void>)[] = [];
			const takenIds = new Set([...usedIds, ...records.keys(), ...claimed]);
			const changed = () => onUpdate?.({ content: [{ type: "text", text: progressLine(views) }], details: { runs: views.map(slim) } });

			for (const job of jobs) {
				const view: RunView = {
					id: job.resume ?? job.agent ?? "?",
					agent: job.agent ?? "?",
					task: job.task ?? "",
					resumed: !!job.resume,
					status: "queued",
					activity: [],
					output: "",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
				};
				views.push(view);
				const reject = (error: string) => {
					view.status = "failed";
					view.error = error;
				};
				if (!view.task.trim()) {
					reject("empty task");
					continue;
				}
				if (job.agent && job.resume) {
					reject("give agent or resume, not both");
					continue;
				}
				let agent: AgentDef | undefined;
				let cwd: string;
				let resumeFile: string | undefined;
				if (job.resume) {
					const rec = records.get(job.resume);
					if (!rec) {
						reject(`no finished run "${job.resume}" in this session (known: ${[...records.keys()].join(", ") || "none"})`);
						continue;
					}
					if (claimed.has(rec.id)) {
						reject(`run "${rec.id}" is busy; wait for it to finish`);
						continue;
					}
					if (!sessionExists(rec.sessionFile)) {
						reject(`the session of "${rec.id}" is gone (${rec.sessionFile})`);
						continue;
					}
					view.agent = rec.agent;
					agent = agents.get(rec.agent);
					if (!agent) {
						reject(`agent "${rec.agent}" of run "${rec.id}" is no longer defined`);
						continue;
					}
					cwd = rec.cwd;
					resumeFile = rec.sessionFile;
				} else {
					agent = job.agent ? agents.get(job.agent) : undefined;
					if (!agent) {
						reject(job.agent ? `unknown agent "${job.agent}" (available: ${available()})` : "give agent or resume");
						continue;
					}
					view.id = nextRunId(agent.name, takenIds);
					takenIds.add(view.id);
					cwd = resolve(ctx.cwd, job.cwd ?? ".");
					if (!existsSync(cwd)) {
						reject(`working directory ${cwd} does not exist`);
						continue;
					}
				}
				const missing = agent.skills.filter((s) => !skillFiles.has(s));
				if (missing.length > 0) {
					reject(`agent "${agent.name}" needs skills that are not installed: ${missing.join(", ")}`);
					continue;
				}
				const a = agent;
				const rf = resumeFile;
				claimed.add(view.id);
				starts.push(async () => {
					answers.set(view, await runOne(view, a, cwd, rf, ctx, signal, changed));
				});
			}

			changed();
			await Promise.all(starts.map((s) => s()));

			const per = Math.min(OUTPUT_MAX_PER_RUN, Math.max(OUTPUT_MIN_PER_RUN, Math.floor(OUTPUT_BUDGET / views.length)));
			const text = views.map((v) => runText(v, answers.get(v) ?? v.output, per)).join("\n\n");
			const resumable = views.filter((v) => v.sessionFile && v.startedAt);
			const hint = resumable.length
				? `\n\n(Continue a run with its context: subagent {resume: "${resumable[0].id}", task: "..."}.)`
				: "";
			return {
				content: [{ type: "text", text: text + hint }],
				details: { runs: views.map(slim), failed: views.every((v) => isFailed(v.status)) },
			};
		},

		renderCall(args, theme) {
			const a = args as { agent?: string; resume?: string; task?: string; tasks?: Job[] };
			const preview = (t: string | undefined, n: number) => {
				const s = (t ?? "").replace(/\s+/g, " ").trim();
				return s.length > n ? `${s.slice(0, n - 1)}…` : s;
			};
			const who = (j: Job) => (j.resume ? `↻ ${j.resume}` : (j.agent ?? "?"));
			if (a.tasks?.length) {
				let text = theme.fg("toolTitle", theme.bold("subagent ")) + theme.fg("accent", `${a.tasks.length} in parallel`);
				for (const j of a.tasks.slice(0, 6)) text += `\n  ${theme.fg("accent", who(j))} ${theme.fg("dim", preview(j.task, 70))}`;
				if (a.tasks.length > 6) text += `\n  ${theme.fg("muted", `… +${a.tasks.length - 6} more`)}`;
				return new Text(text, 0, 0);
			}
			return new Text(
				`${theme.fg("toolTitle", theme.bold("subagent "))}${theme.fg("accent", who(a as Job))}\n  ${theme.fg("dim", preview(a.task, 100))}`,
				0,
				0,
			);
		},

		renderResult(result, { expanded }, theme) {
			const details = result.details as Details | undefined;
			if (!details?.runs?.length) {
				const t = result.content[0];
				return new Text(t?.type === "text" ? t.text : "", 0, 0);
			}
			const icon = (s: RunStatus) =>
				s === "completed" ? theme.fg("success", "✓") : isFailed(s) ? theme.fg("error", "✗") : theme.fg("warning", "⏳");
			const head = (r: RunView) => {
				const time = r.startedAt && r.endedAt ? formatDuration(r.endedAt - r.startedAt) : "";
				const bits = [r.status === "completed" ? "" : r.status, time, formatUsage(r.usage)].filter(Boolean).join(" · ");
				return `${icon(r.status)} ${theme.fg("toolTitle", theme.bold(r.agent))} ${theme.fg("muted", r.resumed ? `↻ ${r.id}` : r.id)}${bits ? ` ${theme.fg("dim", bits)}` : ""}`;
			};
			if (!expanded) {
				let text = "";
				for (const r of details.runs) {
					if (text) text += "\n";
					text += head(r);
					if (r.error) text += `\n  ${theme.fg("error", r.error.split("\n")[0])}`;
					else if (isDone(r.status)) {
						const first = plainLine(r.output) || "(no answer)";
						text += `\n  ${theme.fg("toolOutput", first)}`;
					} else for (const l of r.activity.slice(-3)) text += `\n  ${theme.fg("muted", "→ ")}${theme.fg("dim", l)}`;
				}
				text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
				return new Text(text, 0, 0);
			}
			const box = new Container();
			const md = getMarkdownTheme();
			for (const r of details.runs) {
				box.addChild(new Text(head(r), 0, 0));
				box.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));
				if (r.error) box.addChild(new Text(theme.fg("error", r.error), 0, 0));
				// The last line is the answer itself when it is shown below.
				const acts = r.output.trim() && r.activity.at(-1)?.startsWith("» ") ? r.activity.slice(0, -1) : r.activity;
				for (const l of acts) box.addChild(new Text(theme.fg("muted", "→ ") + theme.fg("dim", l), 0, 0));
				if (r.output.trim()) {
					box.addChild(new Spacer(1));
					box.addChild(new Markdown(r.output.trim(), 0, 0, md));
				}
				if (r.sessionFile) box.addChild(new Text(theme.fg("dim", `session: ${r.sessionFile}`), 0, 0));
				box.addChild(new Spacer(1));
			}
			return box;
		},
	});

	// ------------------------------------------------------------ /subagents

	pi.registerCommand("subagents", {
		description: "List the agents the subagent tool can run, and this session's runs (/subagents trust: load this folder's .pi/agents)",
		handler: async (args, ctx) => {
			refreshCatalog();
			if (args.trim() === "trust") {
				if (!ctx.isProjectTrusted()) {
					ctx.ui.notify("This session does not trust the folder (--no-approve, or No to pi's question); nothing was changed.", "warning");
					return;
				}
				new ProjectTrustStore(getAgentDir()).set(ctx.cwd, true);
				loadout = { cwd: ctx.cwd, trusted: true };
				const n = discover(ctx.cwd, true).agents.size;
				ctx.ui.notify(
					`Trusted ${ctx.cwd}, saved in pi's trust.json as a Yes to pi's own question: pi now also loads this folder's .pi settings, skills and extensions without asking. ${n} agents can be dispatched.`,
					"info",
				);
				return;
			}
			const { agents, problems, withheldProjectAgents } = discover(ctx.cwd, ctx.isProjectTrusted());
			const lines: string[] = [`Agents (${agents.size}):`];
			for (const a of [...agents.values()].sort((x, y) => x.name.localeCompare(y.name))) {
				const extra = [a.source, a.model, a.allowNested ? "nests" : "", a.skills.length ? `skills: ${a.skills.join(", ")}` : ""]
					.filter(Boolean)
					.join(", ");
				lines.push(`  ${a.name} (${extra})`);
				const missing = a.skills.filter((s) => !skillFiles.has(s));
				if (missing.length) lines.push(`    missing skills: ${missing.join(", ")}`);
			}
			if (agents.size === 0) lines.push(`  none: looked in installed packages, ${join(getAgentDir(), "agents")} and .pi/agents`);
			if (problems.length) lines.push("Skipped:", ...problems.map((x) => `  ${x}`));
			if (withheldProjectAgents)
				lines.push(
					ctx.isProjectTrusted()
						? `Not loaded: the agents in ${withheldProjectAgents}, until you trust this folder (/subagents trust)`
						: `Not loaded: the agents in ${withheldProjectAgents}, because this session does not trust the folder`,
				);
			lines.push(`Runs in this session (${records.size}):`);
			for (const r of records.values())
				lines.push(`  ${r.id}${runningIds.has(r.id) ? " (running)" : ""}  ${r.sessionFile.split(/[\\/]/).pop()}`);
			for (const id of runningIds) if (!records.has(id)) lines.push(`  ${id} (running)`);
			if (records.size > 0) lines.push(`Their sessions are in ${dirname([...records.values()][0].sessionFile)}`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}

// ---------------------------------------------------------------- text helpers

/** A copy for details; its output is already capped (the whole answer lives in the child session). */
function slim(v: RunView): RunView {
	return { ...v, activity: [...v.activity] };
}

/** First non-empty line of markdown, without its heading, list and emphasis marks. */
function plainLine(md: string): string {
	const line = md.split("\n").map((l) => l.trim()).find((l) => l && !/^(```|---+$)/.test(l)) ?? "";
	const t = line.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "").replace(/\*\*|__|`/g, "");
	return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}

function progressLine(views: RunView[]): string {
	const count = (f: (s: RunStatus) => boolean) => views.filter((v) => f(v.status)).length;
	return `subagents: ${count(isDone)}/${views.length} done, ${count((s) => s === "running")} running, ${count((s) => s === "queued")} queued`;
}

function runText(v: RunView, full: string, maxBytes: number): string {
	const time = v.startedAt ? ` in ${formatDuration((v.endedAt ?? Date.now()) - v.startedAt)}` : "";
	const turns = v.usage.turns ? `, ${v.usage.turns} turn${v.usage.turns > 1 ? "s" : ""}` : "";
	const head = `## ${v.id} (${v.agent}) ${v.status}${time}${turns}`;
	const parts = [head];
	if (v.error) parts.push(`Error: ${v.error}`);
	if (full.trim()) {
		const { text, cut } = capText(full.trim(), maxBytes);
		parts.push(text);
		if (cut) parts.push(`[answer cut at ${Math.round(maxBytes / 1024)} KB; the whole run is in ${v.sessionFile ?? "its session"}]`);
	} else if (!v.error) parts.push("(no answer)");
	return parts.join("\n\n");
}
