/**
 * Process manager for the zellij-shell extension (copied from bg-process): spawns shell commands in their own
 * process group, captures stdout/stderr into a ring buffer and a log file, matches
 * watch patterns line by line, and reports exits and matches through one callback.
 *
 * Node built-ins only, nothing from pi, so it can be unit-tested with plain node.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
	closeSync,
	copyFileSync,
	existsSync,
	constants as fsConstants,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { KeyIndex } from "./digest.ts";

export type Stream = "stdout" | "stderr";
export type StreamFilter = Stream | "both";
export type Status = "running" | "exited" | "failed" | "killed";
/** How a process exit reaches the agent: start a turn, wait for the next turn, or not at all. */
export type NotifyMode = "turn" | "context" | "none";
export type KillSignal = "SIGTERM" | "SIGINT" | "SIGHUP" | "SIGKILL";

export interface WatchSpec {
	pattern: string;
	regex?: boolean;
	ignoreCase?: boolean;
	stream?: StreamFilter;
	/** Fire on every match (throttled) instead of once. */
	repeat?: boolean;
}

export interface Watch extends WatchSpec {
	re: RegExp;
	fired: number;
	armed: boolean;
	lastFiredAt: number;
	/** Matches held back by the repeat throttle, reported with the next event. */
	suppressed: number;
	timer?: NodeJS.Timeout;
	pendingLine?: Line;
}

export interface Line {
	stream: Stream;
	text: string;
	at: number;
	/** Line number in the log file (set by recent(); none for an unfinished line). */
	n?: number;
}

export type ProcEvent =
	| { kind: "exit"; proc: Proc }
	| { kind: "match"; proc: Proc; watch: Watch; line: Line; count: number };

/**
 * What runs a process the manager does not spawn itself: a command typed into a shell in a
 * zellij pane. Its output comes in through Proc.feed, its end through Proc.end.
 */
export interface ProcDriver {
	signal(sig: KillSignal): void;
	write(input: string | undefined, end: boolean): void;
}

export interface StartOptions {
	command: string;
	name?: string;
	cwd: string;
	/** Added to pi's environment, or the whole environment with replaceEnv. */
	env?: Record<string, string | undefined>;
	replaceEnv?: boolean;
	watches?: WatchSpec[];
	notify?: NotifyMode;
	/** Shell and its arguments before the command (default: bash -c). */
	shell?: { shell: string; args: string[] };
	/** "ignore" connects stdin to /dev/null, as pi's bash tool does (default "pipe"). */
	stdin?: "pipe" | "ignore";
	/**
	 * A foreground run of the bash tool: not listed, not notified, until reveal() hands
	 * it over to the background.
	 */
	hidden?: boolean;
	/** Raw output chunks, before line splitting (both streams). */
	onRaw?: (chunk: Buffer) => void;
	/** Command shown in lists, notices and the default name, when it differs from what runs. */
	displayCommand?: string;
	/** Who started it: the agent (default), or the user, typing in a shared shell. */
	startedBy?: "agent" | "user";
}

/** A process run by a driver (adopt): its id may be given (resumed sessions), its log path is. */
export interface AdoptOptions extends StartOptions {
	id?: string;
	/** The log file; or logDir, where it is named <id>.log. */
	logPath?: string;
	logDir?: string;
	/** Lines the log has already (a resumed session): numbering carries on after them. */
	lineBase?: number;
}

export interface WaitOptions {
	timeoutMs: number;
	/** Resolve early when a new line matches. */
	until?: RegExp;
	stream?: StreamFilter;
	signal?: AbortSignal;
	/** Called about once a second while waiting. */
	onTick?: (elapsedMs: number) => void;
}

export interface WaitResult {
	reason: "exit" | "match" | "timeout" | "aborted";
	line?: Line;
	/** Events that happened while waiting; they are not notified separately. */
	events: ProcEvent[];
}

export interface Snapshot {
	id: string;
	name: string;
	command: string;
	cwd: string;
	pid: number | undefined;
	status: Status;
	exitCode: number | null;
	signal: string | null;
	error?: string;
	startedAt: number;
	endedAt?: number;
	runtimeMs: number;
	logPath: string;
	lines: number;
	notify: NotifyMode;
	/** The leader ended but processes it started still run in its process group. */
	lingering: boolean;
	/** When a timeout stops it (epoch ms), while it runs. */
	deadlineAt?: number;
	/** Seconds between periodic checks by the agent, while it runs. */
	checkEvery?: number;
	/** Why the extension stopped it, e.g. a timeout. */
	note?: string;
	startedBy: "agent" | "user";
	/** The shell (pane) it runs in, for processes run in zellij. */
	shell?: string;
	/** The host of that shell's prompt when it started. */
	host?: string;
	watches: { pattern: string; regex: boolean; stream: StreamFilter; repeat: boolean; fired: number; armed: boolean }[];
}

export const LIMITS = {
	/** Lines kept in memory per process; the log file has everything. */
	bufferLines: 5000,
	/** Characters kept per line in memory and in the log file. */
	lineChars: 4000,
	/** An unterminated line longer than this is cut into a line of its own. */
	partialChars: 64 * 1024,
	/** The log file stops growing past this size. */
	logBytes: 50 * 1024 * 1024,
	/** Minimum gap between two notifications of one repeat watch. */
	repeatGapMs: 5000,
	/** After the leader exits, how long to wait for the pipes to drain. */
	drainMs: 300,
	/** How often a group whose leader ended is checked for remaining members. */
	lingerPollMs: 1000,
};

/** Signals that mean "asked to stop"; any other signal is a crash (SIGKILL may be the OOM killer). */
const STOP_SIGNALS = new Set(["SIGTERM", "SIGINT", "SIGHUP"]);

/** What .pi/log/.gitignore holds: keep every log out of git. */
const GITIGNORE = "*\n";

/** Pending log text is written once it reaches this size, and after every chunk of output. */
const LOG_FLUSH_CHARS = 64 * 1024;

// CSI / OSC / two-byte escapes, then any C0 control except tab.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f]/g;

export function stripAnsi(text: string): string {
	return text.replace(ANSI, "");
}

/** One raw line (no \n) as a terminal shows it: the last carriage-return segment wins. */
export function cleanLine(raw: string): string {
	let text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
	if (text.includes("\r")) {
		const parts = text.split("\r");
		text = parts.filter((p) => p.length > 0).at(-1) ?? "";
	}
	text = stripAnsi(text);
	return text.length > LIMITS.lineChars ? `${text.slice(0, LIMITS.lineChars)} …[line cut]` : text;
}

function escapeRegex(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build the matcher for a literal or regex pattern; throws on an empty or bad pattern. */
export function compilePattern(pattern: string, regex = false, ignoreCase = false): RegExp {
	if (!pattern) throw new Error("pattern must not be empty");
	try {
		return new RegExp(regex ? pattern : escapeRegex(pattern), ignoreCase ? "i" : "");
	} catch (e) {
		throw new Error(`bad regex ${JSON.stringify(pattern)}: ${(e as Error).message}`);
	}
}

export function compileWatch(spec: WatchSpec): Watch {
	return {
		pattern: spec.pattern,
		regex: !!spec.regex,
		ignoreCase: !!spec.ignoreCase,
		stream: spec.stream ?? "both",
		repeat: !!spec.repeat,
		re: compilePattern(spec.pattern, spec.regex, spec.ignoreCase),
		fired: 0,
		armed: true,
		lastFiredAt: 0,
		suppressed: 0,
	};
}

function streamMatches(filter: StreamFilter | undefined, stream: Stream): boolean {
	return !filter || filter === "both" || filter === stream;
}

function defaultShell(): string {
	const forced = process.env.PI_ZELLIJ_SHELL_PIPE_SHELL;
	if (forced) return forced;
	return existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
}

/** Short default name: the first two words of the command. */
/** A short name from the command: its first real step (cd, export, echo… skipped), two words, no quotes. */
export function defaultName(command: string): string {
	const steps = command
		.split(/;|&&|\|\||\||\n/)
		.map((s) => s.replace(/["'`]/g, "").trim().split(/\s+/).filter((w) => w && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)))
		.filter((w) => w.length > 0);
	const step = steps.find((w) => !/^(cd|pushd|export|set|source|\.|echo|printf|true|:)$/.test(w[0])) ?? steps[0] ?? [];
	const words = step.slice(0, 2).join(" ");
	return words.length > 32 ? `${words.slice(0, 31)}…` : words || "process";
}

interface Waiter {
	until?: RegExp;
	stream?: StreamFilter;
	finish: (reason: WaitResult["reason"], line?: Line) => void;
}

export class Proc {
	id: string;
	name: string;
	readonly command: string;
	readonly cwd: string;
	logPath: string;
	/** A foreground bash run not handed over yet: not listed, events dropped. */
	hidden: boolean;
	/** Why the process was stopped, when the extension stopped it on its own. */
	note?: string;
	/** When a timeout stops it (epoch ms). */
	deadlineAt?: number;
	/**
	 * Periodic checks (kept here, run by the extension): every checkEveryMs (0 = off) the agent
	 * gets the output after line checkedLine; checkedAt is when it last saw the output.
	 */
	checkEveryMs = 0;
	/** Who set the interval: the user (the panel, the default) or the agent (checkEvery). */
	checkBy: "user" | "agent" = "user";
	checkedAt = Date.now();
	checkedLine = 0;
	/** The unfinished last line when the agent last saw the output (a progress bar moving is progress). */
	checkedPartial = "";
	/** Periodic checks in a row that found nothing new, and the longer interval that follows. */
	checkQuiet = 0;
	checkBackoffMs = 0;
	private readonly onRaw?: (chunk: Buffer) => void;
	private readonly stdinMode: "pipe" | "ignore";
	/** What the shell runs (command is what is shown). */
	private readonly script: string;
	readonly startedAt = Date.now();
	notify: NotifyMode;
	watches: Watch[];
	status: Status = "running";
	exitCode: number | null = null;
	signal: string | null = null;
	error?: string;
	endedAt?: number;
	/** Set when the agent or the user asked for the kill (not an outside signal). */
	killedBy?: "agent" | "user";
	/** Number of in-flight waits; events meanwhile go to `held`, not to the agent. */
	private holds = 0;
	private held: { e: ProcEvent; seq: number; taken: boolean }[] = [];
	private eventSeq = 0;
	/** The leader ended but its process group still has members. */
	private lingering = false;
	private lingerTimer?: NodeJS.Timeout;

	child?: ChildProcess;
	/** Run by a driver (a shell in a zellij pane), not spawned here. */
	external = false;
	private driver?: ProcDriver;
	readonly startedBy: "agent" | "user";
	shell?: string;
	host?: string;
	lines: Line[] = [];
	lineCount = 0;
	/** Error, warning and summary lines of the whole run (see digest.ts). */
	readonly keys = new KeyIndex();
	private partial: Record<Stream, string> = { stdout: "", stderr: "" };
	private decoders: Record<Stream, StringDecoder> = {
		stdout: new StringDecoder("utf8"),
		stderr: new StringDecoder("utf8"),
	};
	/** The log file, written synchronously (so it can be moved the moment the process ends). */
	private logFd?: number;
	private logBuf = "";
	private logBytes = 0;
	private logDone = false;
	/** Called once, when the log file is closed for good. */
	onLogClosed?: () => void;
	/** The log was moved to where finished logs are kept. */
	logKept = false;
	private waiters = new Set<Waiter>();
	private exitDone = false;
	/** Resolves once the exit is final (pipes drained or drain timeout). */
	readonly finished: Promise<void>;
	private resolveFinished!: () => void;

	private readonly emit: (e: ProcEvent) => void;
	private readonly changed: () => void;
	private readonly output: () => void;

	constructor(
		id: string,
		opts: StartOptions,
		logPath: string,
		emit: (e: ProcEvent) => void,
		changed: () => void = () => {},
		output: () => void = () => {},
	) {
		this.emit = emit;
		this.changed = changed;
		this.output = output;
		this.id = id;
		this.command = opts.displayCommand ?? opts.command;
		this.script = opts.command;
		this.cwd = opts.cwd;
		this.name = opts.name?.trim() || defaultName(this.command);
		this.notify = opts.notify ?? "turn";
		this.watches = (opts.watches ?? []).map(compileWatch);
		this.logPath = logPath;
		this.hidden = !!opts.hidden;
		this.onRaw = opts.onRaw;
		this.stdinMode = opts.stdin ?? "pipe";
		this.startedBy = opts.startedBy ?? "agent";
		this.finished = new Promise((ok) => (this.resolveFinished = ok));
	}

	/** Run by a driver instead of a child process: output arrives through feed(), the end through end(). */
	attach(driver: ProcDriver): void {
		this.external = true;
		this.driver = driver;
		try {
			this.logFd = openSync(this.logPath, "a", 0o600);
		} catch {
			this.logFd = undefined; // output stays in memory only
		}
	}

	/** Output of a driven process (a pty mixes stdout and stderr: all of it counts as stdout). */
	feed(chunk: Buffer): void {
		if (this.exitDone || this.endedAt) return;
		this.onData("stdout", chunk);
	}

	/**
	 * A driven process ended. code null: unknown (its shell went away). An exit with 130 (Ctrl-C)
	 * nobody here asked for, or userStop, is a stop by the user.
	 */
	end(code: number | null, opts: { note?: string; userStop?: boolean } = {}): void {
		if (this.exitDone || this.endedAt) return;
		if (opts.note) this.note = opts.note;
		if (!this.killedBy && (opts.userStop || code === 130)) this.killedBy = "user";
		this.onExit(code, null);
	}

	get pid(): number | undefined {
		return this.child?.pid;
	}

	get running(): boolean {
		return this.status === "running";
	}

	/** Spawn the command; spawn errors end the process as failed instead of throwing. */
	launch(shell: { shell: string; args: string[] }, env: NodeJS.ProcessEnv): void {
		try {
			this.logFd = openSync(this.logPath, "a", 0o600);
		} catch {
			this.logFd = undefined; // output stays in memory only
		}
		let child: ChildProcess;
		try {
			child = spawn(shell.shell, [...shell.args, this.script], {
				cwd: this.cwd,
				env,
				detached: true, // own process group, so kill reaches the whole tree
				stdio: [this.stdinMode, "pipe", "pipe"],
			});
		} catch (e) {
			this.fail((e as Error).message);
			return;
		}
		this.child = child;
		child.stdout?.on("data", (b: Buffer) => this.onData("stdout", b));
		child.stderr?.on("data", (b: Buffer) => this.onData("stderr", b));
		child.stdin?.on("error", () => {}); // EPIPE when the process stops reading
		child.on("error", (e) => this.fail(e.message));
		child.on("exit", (code, signal) => this.onExit(code, signal));
		// Children left in the group may keep writing after the leader is gone.
		child.on("close", () => {
			if (!this.exitDone) return;
			this.flushPartials();
			this.closeLog();
		});
	}

	/** True once the log file is closed for good (the process has ended, or it was disposed). */
	get logClosed(): boolean {
		return this.logDone;
	}

	private flushLog(): void {
		if (this.logFd === undefined || !this.logBuf) return;
		try {
			writeSync(this.logFd, this.logBuf);
		} catch {
			this.dropLogFd();
		}
		this.logBuf = "";
	}

	private dropLogFd(): void {
		if (this.logFd === undefined) return;
		try {
			closeSync(this.logFd);
		} catch {
			// closed anyway
		}
		this.logFd = undefined;
	}

	private closeLog(): void {
		this.flushLog();
		this.dropLogFd();
		if (this.logDone) return;
		this.logDone = true;
		this.onLogClosed?.();
	}

	private fail(message: string): void {
		if (this.exitDone || this.endedAt) return;
		this.error = message;
		this.appendLine("stderr", `[zellij-shell] ${message}`);
		this.onExit(127, null);
	}

	private onData(stream: Stream, chunk: Buffer): void {
		this.onRaw?.(chunk);
		let text = this.partial[stream] + this.decoders[stream].write(chunk);
		let nl = text.indexOf("\n");
		while (nl !== -1) {
			this.appendLine(stream, cleanLine(text.slice(0, nl)));
			text = text.slice(nl + 1);
			nl = text.indexOf("\n");
		}
		if (text.length > LIMITS.partialChars) {
			this.appendLine(stream, cleanLine(text));
			text = "";
		}
		this.partial[stream] = text;
		this.flushLog();
		this.output();
	}

	private flushPartials(): void {
		for (const stream of ["stdout", "stderr"] as const) {
			const rest = this.partial[stream] + this.decoders[stream].end();
			this.partial[stream] = "";
			if (rest.length > 0) this.appendLine(stream, cleanLine(rest));
		}
	}

	/** The unterminated last line of each stream, as shown so far. */
	partialLines(): Line[] {
		const out: Line[] = [];
		for (const stream of ["stdout", "stderr"] as const) {
			if (this.partial[stream]) out.push({ stream, text: cleanLine(this.partial[stream]), at: Date.now() });
		}
		return out;
	}

	private appendLine(stream: Stream, text: string): void {
		const line: Line = { stream, text, at: Date.now() };
		this.lines.push(line);
		this.lineCount++;
		this.keys.add(this.lineCount, line);
		if (this.lines.length > LIMITS.bufferLines * 1.2) this.lines.splice(0, this.lines.length - LIMITS.bufferLines);
		this.writeLog(text);
		// Watches first: a match on the line that also ends a wait goes to that waiter.
		for (const watch of this.watches) this.checkWatch(watch, line);
		for (const w of [...this.waiters]) {
			if (w.until && streamMatches(w.stream, stream) && w.until.test(text)) w.finish("match", line);
		}
	}

	private writeLog(text: string): void {
		if (this.logFd === undefined) return;
		const bytes = Buffer.byteLength(text) + 1;
		if (this.logBytes + bytes > LIMITS.logBytes) {
			this.logBuf += `[zellij-shell] log stopped at ${LIMITS.logBytes} bytes; newer lines are only in memory\n`;
			this.flushLog();
			this.dropLogFd();
			return;
		}
		this.logBytes += bytes;
		this.logBuf += `${text}\n`;
		if (this.logBuf.length >= LOG_FLUSH_CHARS) this.flushLog();
	}

	private checkWatch(watch: Watch, line: Line): void {
		if (!watch.armed || !streamMatches(watch.stream, line.stream) || !watch.re.test(line.text)) return;
		if (!watch.repeat) {
			watch.armed = false;
			watch.fired++;
			this.emitEvent({ kind: "match", proc: this, watch, line, count: 1 });
			return;
		}
		const now = Date.now();
		const gap = now - watch.lastFiredAt;
		if (gap >= LIMITS.repeatGapMs && !watch.timer) {
			this.fireRepeat(watch, line, 1);
			return;
		}
		// Throttled: remember the latest line and report the batch when the gap is over.
		watch.suppressed++;
		watch.pendingLine = line;
		if (!watch.timer) {
			watch.timer = setTimeout(() => this.flushRepeat(watch), Math.max(0, LIMITS.repeatGapMs - gap));
			watch.timer.unref?.();
		}
	}

	private fireRepeat(watch: Watch, line: Line, count: number): void {
		watch.fired += count;
		watch.lastFiredAt = Date.now();
		this.emitEvent({ kind: "match", proc: this, watch, line, count });
	}

	private flushRepeat(watch: Watch): void {
		if (watch.timer) clearTimeout(watch.timer);
		watch.timer = undefined;
		const count = watch.suppressed;
		const line = watch.pendingLine;
		watch.suppressed = 0;
		watch.pendingLine = undefined;
		if (count > 0 && line && watch.armed) this.fireRepeat(watch, line, count);
	}

	private emitEvent(e: ProcEvent): void {
		if (this.hidden) return; // the bash tool reports a foreground run itself
		const seq = ++this.eventSeq;
		if (this.holds > 0) this.held.push({ e, seq, taken: false });
		else this.emit(e);
	}

	private onExit(code: number | null, signal: NodeJS.Signals | null): void {
		if (this.endedAt) return;
		this.endedAt = Date.now();
		this.exitCode = code;
		this.signal = signal;
		if (this.killedBy || (signal && STOP_SIGNALS.has(signal))) this.status = "killed";
		else this.status = code === 0 && !signal ? "exited" : "failed";
		// Let the pipes drain (they close after the last writer is gone) before the
		// final report, but do not wait for grandchildren that keep them open.
		const done = () => this.finishExit();
		const child = this.child;
		if (!child || (child.stdout?.readableEnded !== false && child.stderr?.readableEnded !== false)) {
			setImmediate(done);
			return;
		}
		const timer = setTimeout(done, LIMITS.drainMs);
		child.once("close", () => {
			clearTimeout(timer);
			done();
		});
	}

	private finishExit(): void {
		if (this.exitDone) return;
		this.exitDone = true;
		this.flushPartials();
		for (const watch of this.watches) {
			this.flushRepeat(watch);
			watch.armed = false;
		}
		const child = this.child;
		if (!child || (child.stdout?.readableEnded !== false && child.stderr?.readableEnded !== false)) this.closeLog();
		if (this.probeGroup()) {
			this.lingering = true;
			this.lingerTimer = setInterval(() => void this.alive, LIMITS.lingerPollMs);
			this.lingerTimer.unref?.();
		}
		this.changed();
		this.emitEvent({ kind: "exit", proc: this });
		for (const w of [...this.waiters]) w.finish("exit");
		this.resolveFinished();
	}

	/** True once the leader's exit is final; children may still linger (see `alive`). */
	get exited(): boolean {
		return this.exitDone;
	}

	/** Leader still running, or members of its process group still exist. */
	get alive(): boolean {
		if (!this.exitDone) return true;
		if (this.lingering && !this.probeGroup()) {
			this.lingering = false;
			if (this.lingerTimer) clearInterval(this.lingerTimer);
			this.lingerTimer = undefined;
			this.changed();
		}
		return this.lingering;
	}

	/** Does the process group still have members? (EPERM: yes, but not ours to signal.) */
	private probeGroup(): boolean {
		const pid = this.child?.pid;
		if (!pid) return false;
		try {
			process.kill(-pid, 0);
			return true;
		} catch (e) {
			return (e as NodeJS.ErrnoException).code === "EPERM";
		}
	}

	/**
	 * Wait for exit, a matching line or the timeout. Exit and watch events that happen
	 * meanwhile are returned instead of notified, so the agent does not hear twice.
	 */
	wait(opts: WaitOptions): Promise<WaitResult> {
		this.holds++;
		const firstSeq = this.eventSeq + 1;
		return new Promise((ok) => {
			const started = Date.now();
			let settled = false;
			const finish = (reason: WaitResult["reason"], line?: Line) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				clearInterval(ticker);
				opts.signal?.removeEventListener("abort", onAbort);
				this.waiters.delete(waiter);
				this.holds--;
				// Each held event goes to exactly one waiter: one that was already waiting when it happened.
				const events: ProcEvent[] = [];
				for (const h of this.held) {
					if (h.taken || h.seq < firstSeq) continue;
					h.taken = true;
					events.push(h.e);
				}
				if (this.holds === 0) this.held = [];
				ok({ reason, line, events });
			};
			const waiter: Waiter = { until: opts.until, stream: opts.stream, finish };
			const onAbort = () => finish("aborted");
			const timer = setTimeout(() => finish("timeout"), Math.max(0, opts.timeoutMs));
			const ticker = setInterval(() => opts.onTick?.(Date.now() - started), 1000);
			if (this.exitDone) {
				finish("exit");
				return;
			}
			if (opts.signal?.aborted) {
				finish("aborted");
				return;
			}
			this.waiters.add(waiter);
			opts.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	/** Signal the whole process group; falls back to the leader alone. */
	sendSignal(sig: KillSignal): void {
		if (this.driver) {
			if (this.running) this.driver.signal(sig);
			return;
		}
		const pid = this.child?.pid;
		if (!pid || !this.alive) return;
		try {
			process.kill(-pid, sig);
		} catch {
			if (this.exitDone) return;
			try {
				this.child?.kill(sig);
			} catch {
				// already gone
			}
		}
	}

	/** Write to stdin; `end` closes it. */
	write(input: string | undefined, end: boolean): void {
		if (!this.running) throw new Error(`${this.id} is not running`);
		if (this.driver) {
			this.driver.write(input, end);
			return;
		}
		const stdin = this.child?.stdin;
		if (!stdin) throw new Error(`${this.id} has no stdin (it was started by the bash tool, whose stdin is /dev/null)`);
		if (stdin.destroyed || stdin.writableEnded) throw new Error(`stdin of ${this.id} is closed`);
		if (input) stdin.write(input);
		if (end) stdin.end();
	}

	/** Last `count` lines (after optional stream and pattern filters), oldest first. */
	tail(count: number, stream: StreamFilter = "both", filter?: RegExp): Line[] {
		const out: Line[] = [];
		const take = (line: Line) => {
			if (streamMatches(stream, line.stream) && (!filter || filter.test(line.text))) out.push(line);
		};
		// From the end, without copying the buffer: the monitor calls this several times a second.
		const partial = this.exitDone ? [] : this.partialLines();
		for (let i = partial.length - 1; i >= 0 && out.length < count; i--) take(partial[i]);
		for (let i = this.lines.length - 1; i >= 0 && out.length < count; i--) take(this.lines[i]);
		return out.reverse();
	}

	/**
	 * The last `count` lines in memory (all of them by default), oldest first, numbered as
	 * in the log file; while running, an unfinished last line (no number) comes at the end.
	 */
	recent(count = Number.POSITIVE_INFINITY): Line[] {
		const base = this.lineCount - this.lines.length;
		const from = Math.max(0, this.lines.length - count);
		const out: Line[] = [];
		for (let i = from; i < this.lines.length; i++) out.push({ ...this.lines[i], n: base + i + 1 });
		if (!this.exitDone) out.push(...this.partialLines());
		return out.length > count ? out.slice(-count) : out;
	}

	/** Replace, extend or clear the watches of a running process. */
	setWatches(mode: "replace" | "append" | "clear", specs: WatchSpec[] = []): void {
		const compiled = specs.map(compileWatch); // compile first: a bad pattern changes nothing
		for (const w of mode === "append" ? [] : this.watches) if (w.timer) clearTimeout(w.timer);
		if (mode === "append") this.watches.push(...compiled);
		else this.watches = mode === "clear" ? [] : compiled;
	}

	snapshot(): Snapshot {
		return {
			id: this.id,
			name: this.name,
			command: this.command,
			cwd: this.cwd,
			pid: this.pid,
			status: this.status,
			exitCode: this.exitCode,
			signal: this.signal,
			error: this.error,
			startedAt: this.startedAt,
			endedAt: this.endedAt,
			runtimeMs: (this.endedAt ?? Date.now()) - this.startedAt,
			logPath: this.logPath,
			lines: this.lineCount,
			notify: this.notify,
			lingering: this.exitDone && this.lingering,
			deadlineAt: this.running ? this.deadlineAt : undefined,
			checkEvery: this.running && this.checkEveryMs > 0 ? this.checkEveryMs / 1000 : undefined,
			note: this.note,
			startedBy: this.startedBy,
			shell: this.shell,
			host: this.host,
			watches: this.watches.map((w) => ({
				pattern: w.pattern,
				regex: !!w.regex,
				stream: w.stream ?? "both",
				repeat: !!w.repeat,
				fired: w.fired,
				armed: w.armed,
			})),
		};
	}

	dispose(): void {
		for (const w of this.watches) if (w.timer) clearTimeout(w.timer);
		if (this.lingerTimer) clearInterval(this.lingerTimer);
		this.lingerTimer = undefined;
		this.closeLog();
	}
}

export interface ManagerOptions {
	/**
	 * The session's folder. A process logs to the session's private dir under logParent while it
	 * runs (nothing in the project reads a log that is still growing); when it ends, its log moves
	 * to <projectDir>/.pi/log/<that dir's name>/<id>.log and is kept after the session, with a
	 * symlink left at the old path. Without projectDir, or when .pi/log cannot be used, logs stay
	 * where they were written.
	 */
	projectDir?: string;
	/** Where the session's private (0700) dir of running logs is made; default the OS temp dir. */
	logParent?: string;
	onEvent: (e: ProcEvent) => void;
	/** Called after any change of the process table (start, exit, clear). */
	onChange?: () => void;
	/** New output of a listed (not hidden) process; called for every chunk, so throttle. */
	onOutput?: (proc: Proc) => void;
	shell?: { shell: string; args: string[] };
}

export class ProcessManager {
	private procs = new Map<string, Proc>();
	private seq = 0;
	private closed = false;
	private exitHook?: () => void;
	private readonly opts: ManagerOptions;
	private dir?: string;
	private hiddenSeq = 0;
	/** Other dirs whose logs move to .pi/log at the end too (logs of processes run in zellij). */
	private readonly keepDirs = new Set<string>();

	constructor(opts: ManagerOptions) {
		this.opts = opts;
	}

	start(opts: StartOptions): Proc {
		if (this.closed) throw new Error("the process manager is shut down");
		if (!opts.command?.trim()) throw new Error("command must not be empty");
		const cwd = resolve(opts.cwd);
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
		const id = opts.hidden ? `bash-${++this.hiddenSeq}` : `p${++this.seq}`;
		const proc = new Proc(
			id,
			{ ...opts, cwd },
			join(this.logDir, `${id}.log`),
			(e) => {
				if (!this.closed) this.opts.onEvent(e);
			},
			() => {
				if (!this.closed) this.opts.onChange?.();
			},
			() => {
				if (!this.closed && !proc.hidden) this.opts.onOutput?.(proc);
			},
		);
		proc.onLogClosed = () => this.keep(proc);
		this.procs.set(id, proc);
		this.installExitHook();
		const env = opts.replaceEnv ? { ...(opts.env ?? {}) } : { ...process.env, ...(opts.env ?? {}) };
		proc.launch(opts.shell ?? this.opts.shell ?? { shell: defaultShell(), args: ["-c"] }, env);
		this.opts.onChange?.();
		return proc;
	}

	/**
	 * Track a process that a driver runs (a command in a shell in a zellij pane). Its cwd may be on
	 * another machine, so it is not checked. A given id is kept, and later ids come after it.
	 */
	adopt(opts: AdoptOptions, driver: ProcDriver): Proc {
		if (this.closed) throw new Error("the process manager is shut down");
		if (!opts.command?.trim()) throw new Error("command must not be empty");
		const n = /^p(\d+)$/.exec(opts.id ?? "");
		if (opts.id && this.procs.has(opts.id)) throw new Error(`process ${opts.id} exists already`);
		const id = opts.id ?? `p${++this.seq}`;
		if (n) this.seq = Math.max(this.seq, Number(n[1]));
		const logPath = opts.logPath ?? join(opts.logDir ?? this.logDir, `${id}.log`);
		const proc = new Proc(
			id,
			opts,
			logPath,
			(e) => {
				if (!this.closed) this.opts.onEvent(e);
			},
			() => {
				if (!this.closed) this.opts.onChange?.();
			},
			() => {
				if (!this.closed) this.opts.onOutput?.(proc);
			},
		);
		proc.onLogClosed = () => this.keep(proc);
		this.procs.set(id, proc);
		if (opts.lineBase) proc.lineCount = opts.lineBase;
		proc.attach(driver);
		this.opts.onChange?.();
		return proc;
	}

	/** The highest pN handed out so far. */
	get lastId(): number {
		return this.seq;
	}

	/** Ids up to pN were used before (an earlier pi of this session): the next one is above. */
	reserveIds(n: number): void {
		this.seq = Math.max(this.seq, n);
	}

	/** Logs in dir move to .pi/log when their process ends, as the session's own logs do. */
	keepFrom(dir: string): void {
		this.keepDirs.add(dir);
	}

	/** The session's private dir of running logs (mkdtemp: mode 0700, unpredictable name), made on first use. */
	get logDir(): string {
		this.dir ??= mkdtempSync(join(this.opts.logParent ?? tmpdir(), "pi-zellij-shell-"));
		return this.dir;
	}

	/**
	 * <projectDir>/.pi/log/<logDir's name>, made (again) when needed, or undefined when finished logs
	 * cannot be kept there: no projectDir, a project dir that is gone (not made again), or a .pi/log
	 * that someone else owns or others can write to (they could swap our dir for a link).
	 */
	private keptDir(): string | undefined {
		if (!this.opts.projectDir) return undefined;
		if (!this.dir) this.logDir; // the kept dir is named after it
		const pi = join(this.opts.projectDir, ".pi");
		const parent = join(pi, "log");
		const dir = join(parent, basename(this.dir));
		try {
			mkdirIfMissing(pi, 0o755);
			mkdirIfMissing(parent, 0o755);
			if (!ownedSafe(statSync(parent))) return undefined;
			try {
				writeFileSync(join(parent, ".gitignore"), GITIGNORE, { flag: "wx" });
			} catch {
				// there already
			}
			mkdirIfMissing(dir, 0o700);
			const st = lstatSync(dir);
			return st.isDirectory() && ownedSafe(st) ? dir : undefined;
		} catch {
			return undefined;
		}
	}

	/** A finished process's log goes to keptDir; a symlink at the old path leads there for the rest of the session. */
	private keep(proc: Proc): void {
		if (proc.hidden || proc.logKept || (proc.external && proc.running)) return; // a shell in zellij still writes it
		const from = dirname(proc.logPath);
		if (from !== this.dir && !this.keepDirs.has(from)) return;
		const dir = this.keptDir();
		if (!dir) return;
		const old = proc.logPath;
		const to = join(dir, basename(old));
		try {
			try {
				linkSync(old, to);
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
				copyFileSync(old, to, fsConstants.COPYFILE_EXCL);
			}
		} catch {
			return; // stays where it is
		}
		proc.logPath = to;
		proc.logKept = true;
		try {
			unlinkSync(old);
			symlinkSync(to, old);
		} catch {
			// the old path is only a convenience
		}
	}

	/** Find by id, else by name (the newest one with that name). */
	get(ref: string): Proc | undefined {
		const key = ref.trim();
		const byId = this.procs.get(key);
		if (byId && !byId.hidden) return byId;
		const named = this.list().filter((p) => p.name === key);
		return named.find((p) => p.running) ?? named.at(-1);
	}

	/** Processes in the background (foreground bash runs are not listed). */
	list(): Proc[] {
		return [...this.procs.values()].filter((p) => !p.hidden);
	}

	/** Every process, including foreground bash runs: for cleanup. */
	private all(): Proc[] {
		return [...this.procs.values()];
	}

	/** Hand a foreground bash run over to the background: it gets an id, a log name and notifications. */
	reveal(proc: Proc, notify: NotifyMode): void {
		if (!proc.hidden) return;
		this.procs.delete(proc.id);
		proc.id = `p${++this.seq}`;
		const logPath = join(this.logDir, `${proc.id}.log`);
		try {
			renameSync(proc.logPath, logPath); // the open log stream follows the file
			proc.logPath = logPath;
		} catch {
			// keep the old name
		}
		proc.notify = notify;
		proc.hidden = false;
		if (proc.logClosed) this.keep(proc);
		this.procs.set(proc.id, proc);
		this.opts.onChange?.();
	}

	/**
	 * Stop the process if it is still running after ms; note says why, in its exit notice.
	 * The deadline is shown in list and status (deadlineAt).
	 */
	setDeadline(proc: Proc, ms: number, note: string, signal: KillSignal = "SIGTERM"): void {
		proc.deadlineAt = Date.now() + ms;
		const t = setTimeout(() => {
			if (!proc.running) return;
			proc.note = note;
			void this.kill(proc, "agent", signal);
		}, ms);
		t.unref?.();
		void proc.finished.then(() => clearTimeout(t));
	}

	/** Forget a finished foreground bash run and its log. */
	discard(proc: Proc): void {
		if (!proc.hidden) return;
		proc.dispose();
		this.procs.delete(proc.id);
		rmSync(proc.logPath, { force: true });
	}

	running(): Proc[] {
		return this.list().filter((p) => p.running);
	}

	/**
	 * Stop a process group: `signal` (default SIGTERM), then SIGKILL after `graceMs`.
	 * Resolves once the process has exited (or could not be killed in time).
	 */
	async kill(proc: Proc, by: "agent" | "user", signal: KillSignal = "SIGTERM", graceMs = 3000): Promise<void> {
		if (!proc.alive) return;
		if (proc.running) proc.killedBy = by;
		proc.sendSignal(signal);
		// Done when the leader's exit is final and no member of its group is left.
		const gone = (ms: number) => waitFor(() => proc.exited && !proc.alive, ms);
		if (signal !== "SIGKILL" && (await gone(graceMs))) return;
		proc.sendSignal("SIGKILL");
		await gone(2000);
	}

	/** Forget finished processes (their log files stay); running ones stay. */
	clear(ref?: string): Proc[] {
		const gone = this.list().filter((p) => p.exited && !p.alive && (!ref || p === this.get(ref)));
		for (const p of gone) {
			p.dispose();
			this.procs.delete(p.id);
		}
		if (gone.length) this.opts.onChange?.();
		return gone;
	}

	/** Kill everything (TERM, then KILL), stop notifying; the logs stay (see tidyLogs). */
	async shutdown(graceMs = 1500): Promise<void> {
		this.closed = true;
		// Processes run in zellij keep running after the session: their shells outlive pi.
		const live = this.all().filter((p) => p.alive && !p.external);
		for (const p of live) {
			if (p.running) p.killedBy = "user";
			p.sendSignal("SIGTERM");
		}
		if (live.length && !(await waitFor(() => live.every((p) => p.exited && !p.alive), graceMs))) {
			for (const p of live) p.sendSignal("SIGKILL");
			await waitFor(() => live.every((p) => !p.alive), 1000);
		}
		this.removeExitHook();
		this.tidyLogs();
	}

	/**
	 * End of the session, synchronously: close every log; finished logs are kept (see keep), those
	 * of foreground bash runs that never went to the background are deleted (their output was in
	 * the bash result), and the private dir goes once only the symlinks to kept logs are left in it.
	 */
	private tidyLogs(): void {
		for (const p of this.all()) {
			p.dispose();
			if (p.hidden) rmSync(p.logPath, { force: true });
		}
		if (!this.dir) return;
		try {
			for (const f of readdirSync(this.dir)) {
				const path = join(this.dir, f);
				if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
			}
			rmdirSync(this.dir);
		} catch {
			// logs that could not be kept elsewhere stay here
		}
	}

	/**
	 * Last resort when pi exits before session_shutdown has finished (or without it):
	 * SIGKILL every live group and tidy the logs, synchronously.
	 */
	private installExitHook(): void {
		if (this.exitHook) return;
		this.exitHook = () => {
			for (const p of this.all()) if (!p.external) p.sendSignal("SIGKILL"); // no-op for groups already gone
			try {
				this.tidyLogs();
			} catch {
				// exiting anyway
			}
		};
		process.once("exit", this.exitHook);
	}

	private removeExitHook(): void {
		if (this.exitHook) process.removeListener("exit", this.exitHook);
		this.exitHook = undefined;
	}
}

/** mkdir that leaves an existing entry alone (and never makes parents). */
function mkdirIfMissing(path: string, mode: number): void {
	try {
		mkdirSync(path, { mode });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
	}
}

/** Ours, and nobody else can add or swap entries (group/other write only with the sticky bit). */
function ownedSafe(st: { uid: number; mode: number }): boolean {
	const uid = process.getuid?.();
	return (uid === undefined || st.uid === uid) && ((st.mode & 0o022) === 0 || (st.mode & 0o1000) !== 0);
}

/** Poll `cond` every 25 ms; true if it held within `ms`. */
function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
	return new Promise((ok) => {
		const end = Date.now() + ms;
		const tick = () => {
			if (cond()) return ok(true);
			if (Date.now() >= end) return ok(false);
			setTimeout(tick, 25).unref?.();
		};
		tick();
	});
}

/**
 * Seconds from "600", "90s", "10m", "1.5h"; 0 for "0" or "off"; undefined when not an interval.
 */
export function parseInterval(value: string | undefined): number | undefined {
	const text = value?.trim().toLowerCase();
	if (!text) return undefined;
	if (text === "off" || text === "no" || text === "false") return 0;
	const m = /^(\d+(?:\.\d+)?|\.\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs)?$/.exec(text);
	if (!m) return undefined;
	const n = Number(m[1]);
	const unit = m[2]?.[0] ?? "s";
	return unit === "h" ? n * 3600 : unit === "m" ? n * 60 : n;
}

/** "45s", "10m", "1h", "1h30m". */
export function formatInterval(seconds: number): string {
	if (seconds % 3600 === 0) return `${seconds / 3600}h`;
	if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h${Math.round((seconds % 3600) / 60)}m`;
	if (seconds % 60 === 0) return `${seconds / 60}m`;
	return `${Math.round(seconds * 10) / 10}s`;
}

/** "1h02m", "3m05s", "12s", "850ms". */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	const s = Math.floor(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

/** "exited 0", "failed (exit 2)", "killed (SIGTERM)", "running". */
export function describeStatus(s: Snapshot): string {
	const base = statusWord(s);
	return s.lingering ? `${base}, but processes it started still run in its group` : base;
}

function statusWord(s: Snapshot): string {
	switch (s.status) {
		case "running":
			return "running";
		case "exited":
			return "exited 0";
		case "failed":
			return s.error ? `failed (${s.error})` : s.signal ? `failed (${s.signal})` : `failed (exit ${s.exitCode})`;
		case "killed":
			return `killed${s.signal ? ` (${s.signal})` : s.exitCode !== null ? ` (exit ${s.exitCode})` : ""}`;
	}
}

// ---------------------------------------------------------------- shell background detection

/** Words after which the next word is again in command position. */
const PREFIX_WORDS = new Set([
	"sudo", "exec", "time", "command", "env", "nice", "!",
	"if", "elif", "then", "else", "while", "until", "do",
]);

/**
 * Why a bash command would leave something running in the background, or undefined.
 * Detects an unquoted control operator `&` (not `&&`, `>&`, `&>`, `|&`), also inside an
 * unquoted `$( )`, and the words nohup / setsid / disown in command position. A command
 * that also runs `wait` or uses `$!` manages its jobs itself and is allowed. Quotes
 * (with `$( )` nested in double quotes), comments, heredoc bodies, `${ }`, `$(( ))` and
 * `(( ))` are skipped.
 */
export function detectShellBackground(command: string): string | undefined {
	const { found } = scanShell(command);
	if (found.has("wait") || found.has("$!")) return undefined;
	for (const w of ["nohup", "setsid", "disown"]) if (found.has(w)) return `\`${w}\``;
	if (found.has("&")) return "a trailing `&`";
	return undefined;
}

/**
 * Files a bash command sends its stdout to by redirection, as written (quotes kept), each
 * once, in order: `>`, `>>`, `>|`, `1>`, `1>>`, `&>`, `&>>` outside quotes, `$( )`, heredoc
 * bodies, comments and arithmetic (a `( )` subshell counts). `/dev/null`, fd duplications
 * (`>&2`, `2>&1`) and other fds (`2>`, `3>`) are left out.
 */
export function detectOutputRedirect(command: string): string[] {
	return scanShell(command).redirects;
}

/**
 * One pass over a bash command: `found` holds the background markers detectShellBackground
 * judges (`&`, nohup, setsid, disown, wait, `$!`), `redirects` the stdout redirect targets.
 */
function scanShell(command: string): { found: Set<string>; redirects: string[] } {
	const s = command;
	const n = s.length;
	const found = new Set<string>();
	const redirects: string[] = [];

	const skipSingle = (i: number) => {
		const end = s.indexOf("'", i + 1);
		return end === -1 ? n : end + 1;
	};
	const skipBacktick = (i: number) => {
		let j = i + 1;
		while (j < n && s[j] !== "`") j += s[j] === "\\" ? 2 : 1;
		return j + 1;
	};
	/** From the first of two opening parens (`((` or the `(` of `$((`) to after `))`. */
	const skipArith = (i: number) => {
		let depth = 0;
		for (let j = i; j < n; j++) {
			if (s[j] === "(") depth++;
			else if (s[j] === ")" && --depth === 0) return j + 1;
		}
		return n;
	};
	/** From the `{` of `${` to after its `}`. */
	const skipBrace = (i: number): number => {
		let depth = 0;
		let j = i;
		while (j < n) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === "'") j = skipSingle(j);
			else if (c === '"') j = skipDouble(j);
			else {
				if (c === "{") depth++;
				else if (c === "}" && --depth === 0) return j + 1;
				j++;
			}
		}
		return n;
	};
	/** A double-quoted string; `$( )`, `${ }` and backticks inside it are skipped, not analyzed. */
	const skipDouble = (i: number): number => {
		let j = i + 1;
		while (j < n) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === '"') return j + 1;
			else if (c === "`") j = skipBacktick(j);
			else if (c === "$" && s.startsWith("$((", j)) j = skipArith(j + 1);
			else if (c === "$" && s[j + 1] === "(") j = scan(j + 2, true, false);
			else if (c === "$" && s[j + 1] === "{") j = skipBrace(j + 1);
			else {
				if (c === "$" && s[j + 1] === "!") found.add("$!");
				j++;
			}
		}
		return n;
	};
	/** `<<DELIM`, `<<-'END-OF-FILE'`, `<<\EOF`, … at i: the delimiter and where it ends. */
	const readHeredoc = (i: number) => {
		let j = i + 2;
		const strip = s[j] === "-";
		if (strip) j++;
		while (s[j] === " " || s[j] === "\t") j++;
		let delim = "";
		while (j < n && !/[\s;&|<>()]/.test(s[j])) {
			const c = s[j];
			if (c === "'" || c === '"') {
				const end = s.indexOf(c, j + 1);
				delim += s.slice(j + 1, end === -1 ? n : end);
				j = end === -1 ? n : end + 1;
			} else if (c === "\\") {
				delim += s[j + 1] ?? "";
				j += 2;
			} else {
				delim += c;
				j++;
			}
		}
		return { delim, strip, end: j };
	};

	/** The word a redirect writes to, from i (blanks first): where it ends and its text as written. */
	const readTarget = (i: number) => {
		let j = i;
		while (s[j] === " " || s[j] === "\t") j++;
		const from = j;
		while (j < n && !/[\s;&|<>()]/.test(s[j])) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === "'") j = skipSingle(j);
			else if (c === '"') j = skipDouble(j);
			else if (c === "`") j = skipBacktick(j);
			else if (c === "$" && s[j + 1] === "(") j = scan(j + 2, true, false);
			else if (c === "$" && s[j + 1] === "{") j = skipBrace(j + 1);
			else j++;
		}
		return { end: Math.min(j, n), target: s.slice(from, Math.min(j, n)) };
	};

	/**
	 * Shell words and operators from i; inside `$( )` (inParen) it returns after the
	 * closing paren. With record false nothing found counts (quoted substitutions).
	 * Redirects count only outside `$( )`, whose output is captured.
	 */
	function scan(start: number, inParen: boolean, record: boolean): number {
		let i = start;
		let word = "";
		let commandPos = true;
		let parens = 0;
		/** Inside [[ ]], where > compares strings. */
		let inTest = false;
		const heredocs: { delim: string; strip: boolean }[] = [];
		const note = (what: string) => {
			if (record || what === "$!" || what === "wait") found.add(what);
		};
		const pushWord = () => {
			if (word) {
				if (commandPos && word === "[[") inTest = true;
				else if (word === "]]") inTest = false;
				if (commandPos && ["nohup", "setsid", "disown", "wait"].includes(word)) note(word);
				commandPos = PREFIX_WORDS.has(word) || (commandPos && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
			}
			word = "";
		};
		/** An output redirect whose operator ends before i; stdout says whether it is stdout's. */
		const redirect = (i: number, stdout: boolean): number => {
			let from = i;
			if (s[i] === "&") {
				// fd duplication (>&2, 2>&1, >&-): no file; `>& file` sends stdout and stderr to a file
				const dup = /^[ \t]*(?:\d+|-)(?=[\s;&|<>()]|$)/.exec(s.slice(i + 1));
				if (dup) return i + 1 + dup[0].length;
				from = i + 1;
			}
			const { end, target } = readTarget(from);
			// Devices (/dev/null, /dev/stderr, /dev/tty …) are not files the output is lost in.
			const device = /^["']?\/dev\//.test(target);
			if (stdout && !inParen && !inTest && target && !device && !redirects.includes(target)) {
				redirects.push(target);
			}
			return end;
		};
		while (i < n) {
			const c = s[i];
			if (c === "\\") {
				word += s.slice(i, i + 2);
				i += 2;
			} else if (c === "'") {
				i = skipSingle(i);
				word += "''";
			} else if (c === '"') {
				i = skipDouble(i);
				word += '""';
			} else if (c === "`") {
				i = skipBacktick(i);
				word += "``";
			} else if (c === "#" && !word) {
				const end = s.indexOf("\n", i);
				i = end === -1 ? n : end;
			} else if (c === "$" && s.startsWith("$((", i)) {
				i = skipArith(i + 1);
				word += "$(())";
			} else if (c === "$" && s[i + 1] === "(") {
				i = scan(i + 2, true, record);
				word += "$()";
			} else if (c === "$" && s[i + 1] === "{") {
				i = skipBrace(i + 1);
				word += "${}";
			} else if (c === "$" && s[i + 1] === "!") {
				note("$!");
				word += "$!";
				i += 2;
			} else if (c === "(" && s[i + 1] === "(" && !word && commandPos) {
				i = skipArith(i); // (( arithmetic ))
				word = "(())";
			} else if (c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
				const h = readHeredoc(i);
				if (h.delim) heredocs.push({ delim: h.delim, strip: h.strip });
				word += s.slice(i, h.end);
				i = h.end;
			} else if (c === "\n") {
				pushWord();
				commandPos = true;
				i++;
				// Skip pending heredoc bodies, each up to its terminator line.
				for (const h of heredocs.splice(0)) {
					while (i < n) {
						const nl = s.indexOf("\n", i);
						let line = s.slice(i, nl === -1 ? n : nl).replace(/\r$/, "");
						if (h.strip) line = line.replace(/^\t+/, "");
						i = nl === -1 ? n : nl + 1;
						if (line === h.delim) break;
					}
				}
			} else if (c === ">" && s[i + 1] !== "(" && !word.endsWith("<") && !inTest) {
				// > >> >| with an optional fd before it (a word of digits only: 2>, 1>>, or {name}>)
				const fd = /^\d+$/.test(word) ? word : /\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(s.slice(0, i)) ? "{}" : undefined;
				if (fd) word = "";
				else pushWord();
				let j = i + 1;
				if (s[j] === ">" || s[j] === "|") j++;
				i = redirect(j, fd === undefined || fd === "1");
			} else if (c === "&" && s[i + 1] === ">") {
				// &> &>>: stdout and stderr
				pushWord();
				let j = i + 2;
				if (s[j] === ">") j++;
				i = redirect(j, true);
			} else if (c === "&") {
				const prev = s[i - 1];
				const next = s[i + 1];
				if (next === "&") {
					pushWord();
					commandPos = true;
					i += 2;
				} else if (next === ">" || prev === ">" || prev === "<" || prev === "|") {
					word += c;
					i++;
				} else {
					pushWord();
					note("&");
					commandPos = true;
					i++;
				}
			} else if (c === "(") {
				pushWord();
				parens++;
				commandPos = true;
				i++;
			} else if (c === ")") {
				pushWord();
				i++;
				if (inParen && parens === 0) return i;
				parens = Math.max(0, parens - 1);
				commandPos = true;
			} else if (c === ";" || c === "|" || c === "{" || c === "}") {
				pushWord();
				commandPos = true;
				i++;
			} else if (c === " " || c === "\t") {
				pushWord();
				i++;
			} else {
				word += c;
				i++;
			}
		}
		pushWord();
		return n;
	}

	scan(0, false, true);
	return { found, redirects };
}
