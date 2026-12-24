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
	capText,
	childArgs,
	childTrust,
	discoverAgents,
	emptyProgress,
	findSessionFile,
	formatDuration,
	formatUsage,
	hasBinary,
	nextRunId,
	type ParseFrontmatter,
	parseIntEnv,
	type Progress,
	type RunStatus,
	safeName,
	Semaphore,
	sessionExists,
	sessionNameFor,
	shellCommand,
	shortDescription,
} from "./core.ts";
import { ephemeralRootFor, killGroup, piInvocation, progressPump, spawnChild, waitOrKill } from "./run.ts";
import type { ProcessManager } from "../../../bg-process/extensions/bg-process/manager.ts";
import {
	type Details,
	formatRunText,
	isDone,
	isFailed,
	type Job,
	plainLine,
	progressLine,
	type RunRecord,
	type RunView,
	slim,
} from "./text.ts";

const TOOL = "subagent";
const ENTRY = "subagent-run";
const MESSAGE_TYPE = "subagent-result";
const BRIDGE_KEY = Symbol.for("pi-bg-process.bridge");

interface BgBridge {
	manager(): ProcessManager;
}

const bgBridge = (): BgBridge | undefined => {
	const b = (globalThis as Record<symbol, unknown>)[BRIDGE_KEY] as Partial<BgBridge> | undefined;
	return b && typeof b.manager === "function" ? (b as BgBridge) : undefined;
};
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
	const bgPromptDirs = new Set<string>();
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
		return ephemeralRootFor(sessionKey);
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
		for (const dir of bgPromptDirs) rmSync(dir, { recursive: true, force: true });
		bgPromptDirs.clear();
		const procs = [...live];
		for (const proc of procs) killGroup(proc, "SIGTERM");
		runningIds.clear();
		claimed.clear();
		updateStatus();
		statusCtx = undefined;
		await waitOrKill(procs, KILL_GRACE_MS);
	});

	// ------------------------------------------------------------ one run

	function prepareChild(
		view: RunView,
		agent: AgentDef,
		cwd: string,
		resumeFile: string | undefined,
		ctx: ExtensionContext,
	): { args: string[]; envExtra: Record<string, string>; sessionDir: string; promptDir?: string } {
		let promptDir: string | undefined;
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
		const envExtra = {
			PI_SUBAGENT_DEPTH: String(DEPTH + 1),
			PI_SUBAGENT_SKILLS: JSON.stringify(Object.fromEntries(skillFiles)),
			PI_SUBAGENT_RUN_ID: view.id,
		};
		return { args, envExtra, sessionDir, promptDir };
	}

	function settleRun(
		view: RunView,
		progress: Progress,
		o: { aborted?: boolean; code?: number | null; signal?: string | null; error?: string; stderr?: string },
	): void {
		const stderrTail = o.stderr?.trim() ? o.stderr.trim().split("\n").slice(-20).join("\n") : "";
		if (o.aborted) {
			view.status = "aborted";
			view.error = "aborted";
		} else if (o.error) {
			view.status = "failed";
			view.error = `could not start pi: ${o.error}`;
		} else if (o.signal) {
			view.status = "failed";
			view.error = `pi was killed by ${o.signal}${stderrTail ? `\n${stderrTail}` : ""}`;
		} else if (o.code !== 0) {
			view.status = "failed";
			view.error = `pi exited with code ${o.code}${progress.errorMessage ? `: ${progress.errorMessage}` : ""}${stderrTail ? `\n${stderrTail}` : ""}`;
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
	}

	function finishRun(view: RunView, cwd: string, promptDir?: string): void {
		if (promptDir) {
			bgPromptDirs.delete(promptDir);
			rmSync(promptDir, { recursive: true, force: true });
		}
		view.endedAt = Date.now();
		// Recorded before the id is released, so no other call can take the id in between.
		if (view.sessionFile && view.startedAt) {
			const rec: RunRecord = { id: view.id, agent: view.agent, cwd, sessionFile: view.sessionFile };
			records.set(rec.id, rec);
			usedIds.add(rec.id);
			if (!closed) pi.appendEntry(ENTRY, rec);
		}
		runningIds.delete(view.id);
		claimed.delete(view.id);
		updateStatus();
	}

	function notifyDone(view: RunView, fullText: string): void {
		if (closed) return;
		const text = formatRunText(view, fullText, OUTPUT_MAX_PER_RUN);
		const hint = view.sessionFile ? `\n\n(Continue this run with its context: subagent {resume: "${view.id}", task: "..."}.)` : "";
		pi.sendMessage(
			{
				customType: MESSAGE_TYPE,
				content: text + hint,
				display: true,
				details: { runs: [slim(view)], hint },
			},
			{ triggerTurn: true, deliverAs: "steer" },
		);
	}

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

			const prep = prepareChild(view, agent, cwd, resumeFile, ctx);
			promptDir = prep.promptDir;
			const { progress, finalText, stderr, aborted, outcome } = await spawnChild({
				args: prep.args,
				cwd,
				env: { ...process.env, ...prep.envExtra },
				graceMs: KILL_GRACE_MS,
				signal,
				live,
				stderrKeep: STDERR_KEEP,
				onProgress: (p) => {
					view.activity = [...p.activity];
					view.output = capText(p.finalText, DETAILS_OUTPUT_MAX).text;
					view.usage = { ...p.usage };
					view.model = p.model;
					changed();
				},
			});

			// A resumed run is a fork with an id of its own; the run it continued is left as it was.
			view.sessionFile = progress.sessionId ? findSessionFile(prep.sessionDir, progress.sessionId) : undefined;
			settleRun(view, progress, {
				aborted,
				error: outcome.error?.message,
				code: outcome.code,
				signal: outcome.signal,
				stderr,
			});
			return finalText;
		} catch (e) {
			view.status = "failed";
			view.error = `could not start the run: ${e instanceof Error ? e.message : String(e)}`;
			return "";
		} finally {
			release?.();
			finishRun(view, cwd, promptDir);
			changed();
		}
	}

	function startInBackground(
		view: RunView,
		agent: AgentDef,
		cwd: string,
		resumeFile: string | undefined,
		ctx: ExtensionContext,
	): void {
		const bridge = bgBridge();
		if (!bridge) {
			view.status = "failed";
			view.error = "background runs need the bg-process extension, which is not loaded";
			runningIds.delete(view.id);
			claimed.delete(view.id);
			return;
		}
		let promptDir: string | undefined;
		const progress = emptyProgress();
		try {
			if (closed) {
				view.status = "aborted";
				view.error = "aborted before it started";
				runningIds.delete(view.id);
				claimed.delete(view.id);
				return;
			}
			view.status = "running";
			view.startedAt = Date.now();
			runningIds.add(view.id);
			updateStatus();
			const prep = prepareChild(view, agent, cwd, resumeFile, ctx);
			promptDir = prep.promptDir;
			if (promptDir) bgPromptDirs.add(promptDir);
			const pump = progressPump(progress, (p) => {
				view.activity = [...p.activity];
				view.output = capText(p.finalText, DETAILS_OUTPUT_MAX).text;
				view.usage = { ...p.usage };
				view.model = p.model;
			});
			let stderr = "";
			const inv = piInvocation(prep.args);
			const proc = bridge.manager().start({
				command: shellCommand(inv.command, inv.args),
				displayCommand: `subagent ${agent.name} (${view.id})`,
				name: view.id,
				cwd,
				env: prep.envExtra,
				notify: "none",
				stdin: "ignore",
				onRaw: (chunk, stream) => {
					if (stream === "stdout") pump.push(chunk);
					else stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEEP);
				},
			});
			view.processId = proc.id;
			void proc.finished.then(() => {
				pump.end();
				view.sessionFile = progress.sessionId ? findSessionFile(prep.sessionDir, progress.sessionId) : undefined;
				settleRun(view, progress, {
					aborted: proc.status === "killed",
					error: proc.error,
					code: proc.exitCode,
					signal: proc.signal,
					stderr,
				});
				finishRun(view, cwd, promptDir);
				notifyDone(view, progress.finalText);
			});
		} catch (e) {
			settleRun(view, progress, { error: e instanceof Error ? e.message : String(e) });
			finishRun(view, cwd, promptDir);
		}
	}

	// ------------------------------------------------------------ the tool

	// A tool result cannot mark itself as an error; this hook does it from the details.
	pi.on("tool_result", (event) => {
		if (event.toolName === TOOL && (event.details as Details | undefined)?.failed) return { isError: true };
	});

	pi.registerMessageRenderer(MESSAGE_TYPE, (message, options, theme) => {
		const details = message.details as { runs?: RunView[]; hint?: string } | undefined;
		const r = details?.runs?.[0];
		const body = typeof message.content === "string" ? message.content : "";
		const shown = details?.hint && body.endsWith(details.hint) ? body.slice(0, -details.hint.length).trimEnd() : body;
		if (!r) return new Text(shown, options.outputPad, 0);
		const icon = (s: RunStatus) =>
			s === "completed" ? theme.fg("success", "✓") : isFailed(s) ? theme.fg("error", "✗") : theme.fg("warning", "⏳");
		const time = r.startedAt && r.endedAt ? formatDuration(r.endedAt - r.startedAt) : "";
		const bits = [r.status === "completed" ? "" : r.status, time, formatUsage(r.usage)].filter(Boolean).join(" · ");
		const proc = r.processId ? theme.fg("dim", ` · ${r.processId}`) : "";
		const head = `${icon(r.status)} ${theme.fg("toolTitle", theme.bold(r.agent))} ${theme.fg("muted", r.resumed ? `↻ ${r.id}` : r.id)}${proc}${bits ? ` ${theme.fg("dim", bits)}` : ""}`;
		if (!options.expanded) {
			const line = r.error ? r.error.split("\n")[0] : plainLine(r.output) || "(no answer)";
			return new Text(
				`${head}\n  ${theme.fg(r.error ? "error" : "toolOutput", line)}\n${theme.fg("muted", "(Ctrl+O to expand)")}`,
				options.outputPad,
				0,
			);
		}
		const box = new Container();
		box.addChild(new Text(head, 0, 0));
		box.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));
		if (r.error) box.addChild(new Text(theme.fg("error", r.error), 0, 0));
		if (r.output.trim()) {
			box.addChild(new Spacer(1));
			box.addChild(new Markdown(r.output.trim(), 0, 0, getMarkdownTheme()));
		}
		if (r.sessionFile) box.addChild(new Text(theme.fg("dim", `session: ${r.sessionFile}`), 0, 0));
		return box;
	});

	const JobSchema = Type.Object({
		agent: Type.Optional(Type.String({ description: "Agent name (for a new run)" })),
		resume: Type.Optional(Type.String({ description: "Id of a finished run to continue with its context" })),
		task: Type.String({ description: "What the subagent should do; for resume, the follow-up message" }),
		cwd: Type.Optional(Type.String({ description: "Working directory (default: this session's)" })),
		background: Type.Optional(Type.Boolean({ description: "Start it in the background instead of waiting for its answer" })),
	});

	const params = Type.Object({
		agent: Type.Optional(Type.String({ description: "Agent name, for one new run" })),
		resume: Type.Optional(
			Type.String({ description: "Id of a finished run (e.g. traceability-audit-1) to continue it with its context" }),
		),
		task: Type.Optional(Type.String({ description: "The task (with agent) or the follow-up message (with resume)" })),
		cwd: Type.Optional(Type.String({ description: "Working directory for a new run (default: this session's)" })),
		background: Type.Optional(
			Type.Boolean({ description: "Start every run in the background: the call returns at once and the answer arrives in a message" }),
		),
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
			"- background: true (on the call or a job) starts the run as a background process (the process tool lists it by the run id): the call returns at once with a process id, and a message with its answer arrives when it finishes. Background runs do not wait for the concurrency queue.",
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
			const jobs: Job[] = p.tasks?.length
				? p.tasks
				: single
					? [{ agent: p.agent, resume: p.resume, task: p.task ?? "", cwd: p.cwd, background: p.background }]
					: [];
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
			const bgJobs: { view: RunView; agent: AgentDef; cwd: string; resumeFile?: string }[] = [];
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
				if (job.background ?? p.background) {
					bgJobs.push({ view, agent: a, cwd, resumeFile: rf });
					continue;
				}
				starts.push(async () => {
					answers.set(view, await runOne(view, a, cwd, rf, ctx, signal, changed));
				});
			}

			const bgViews = new Set(bgJobs.map((j) => j.view));
			for (const j of bgJobs) startInBackground(j.view, j.agent, j.cwd, j.resumeFile, ctx);
			changed();
			await Promise.all(starts.map((s) => s()));

			const per = Math.min(OUTPUT_MAX_PER_RUN, Math.max(OUTPUT_MIN_PER_RUN, Math.floor(OUTPUT_BUDGET / views.length)));
			const startedText = (v: RunView) =>
				v.processId
					? `## ${v.id} (${v.agent}) running in the background as process ${v.processId}\n\nThe call returned at once; a message with its answer arrives when it finishes. Check on it with process output ${v.processId}, stop it with process kill ${v.processId}.`
					: `## ${v.id} (${v.agent}) running in the background\n\nA message with its answer arrives when it finishes.`;
			const text = views
				.map((v) => (bgViews.has(v) && !isFailed(v.status) ? startedText(v) : formatRunText(v, answers.get(v) ?? v.output, per)))
				.join("\n\n");
			const resumable = views.filter((v) => !bgViews.has(v) && v.sessionFile && v.startedAt);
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
