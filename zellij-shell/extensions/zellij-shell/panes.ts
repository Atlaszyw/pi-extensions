/**
 * The shells of one pi session, in a zellij session of its own.
 *
 * Each shell runs in a pane under script(1) (zellij.ts writes its launcher); its raw output is
 * read from the file script writes and fed to a ShellTracker (shell.ts), which says when a
 * command starts and ends and what it printed. Commands the agent starts become processes of
 * the ProcessManager (adopt), driven through the pane; long commands the user types become
 * processes too, marked as theirs. The pane's name and its OSC 7501 status show what runs.
 *
 * The zellij session outlives pi while something runs in it (detach); a later pi takes it up
 * again from the saved state (restore), reading what the shells printed meanwhile.
 *
 * Node built-ins only, nothing from pi: tested against a real zellij in panes.test.ts.
 */
import { spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { formatDuration, type KillSignal, type NotifyMode, type Proc, type ProcessManager, type WatchSpec } from "./manager.ts";
import { type Frame, ShellTracker, type TrackerHooks, type TrackerState } from "./shell.ts";
import { type Launcher, OSC7501_CLEAR, osc7501, type ShellKind, shellKind, writeLauncher, Zellij } from "./zellij.ts";

const POLL_MS = 100;
/** After we press Enter, the shell has this long to start the command (a C mark). */
const ACCEPT_MS = 3000;
/** A new shell has this long to show its first prompt. */
const READY_MS = 20_000;
/** A command the user types becomes a process once it has run this long. */
const USER_MIN_MS = 2000;
const USER_BUF_MAX = 4 * 1024 * 1024;
const MAX_SHELLS = 8;
/** An idle shell's raw recording is cut back past this size (it grows for as long as the session lives). */
const RAW_CAP = 64 * 1024 * 1024;
/** Read at most this much of a recording per poll: a long backlog after a restore does not freeze pi. */
const READ_SLICE = 8 * 1024 * 1024;
/** A shell whose launcher never reported its pid this long is gone (e.g. resurrected without its scripts). */
const SPID_GRACE_MS = 30_000;
/** State of a session no pi has come back for in this long may go, unreported ends and all. */
const ORPHAN_MAX_AGE_MS = 7 * 24 * 3600_000;
/** The last, unfinished line of a command that waits for a password. */
const AUTH_PROMPT = /(password|passphrase|密码)[^\n]{0,40}[:：]\s*$/i;

/**
 * Where the state of every pi's zellij session is kept: in persistent storage (the launchers must
 * outlive a reboot, for zellij to resurrect the shells; the recordings must not fill a RAM tmpfs).
 */
export function defaultStateRoot(): string {
	return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pi-zellij-shell");
}

/** Make dir (0700) or accept it only when it is ours and nobody else can write to it. */
function privateDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const st = lstatSync(dir);
	const uid = process.getuid?.();
	if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) {
		throw new Error(`zellij-shell state dir ${dir} is not a private dir of yours (others can write to it, or it is not yours)`);
	}
}

export interface PoolOptions {
	manager: ProcessManager;
	session: string;
	/** pi's folder: where new shells start. */
	cwd: string;
	stateRoot?: string;
	/** The shell to run (default: PI_ZELLIJ_SHELL_PATH, else $SHELL, else /bin/bash). */
	shell?: string;
	/** A file every new shell sources first (PI_ZELLIJ_SHELL_INIT). */
	init?: string;
	/** Cut an idle shell's recording back past this many bytes (default 64 MiB). */
	rawCap?: number;
	/** Who is attached and focused where (default: zellij list-clients). */
	clients?: () => Promise<{ client: string; pane: string }[]>;
	/** Environment of the zellij calls and of the session it creates. */
	env?: NodeJS.ProcessEnv;
	/** How a long command the user typed is notified (default context). */
	userNotify?: NotifyMode;
	onUserCommand?(proc: Proc): void;
	/** Shells came or went, or someone started typing. */
	onChange?(): void;
}

export interface StartRequest {
	command: string;
	name?: string;
	cwd?: string;
	env?: Record<string, string>;
	/** A shell by name (s1) or pane (terminal_3); otherwise an idle local one, or a new one. */
	shell?: string;
	watches?: WatchSpec[];
	notify?: NotifyMode;
}

export type ShellState = "starting" | "idle" | "typing" | "running" | "remote" | "focused";

export interface ShellView {
	name: string;
	pane: string;
	kind: ShellKind;
	/** Host of its current prompt. */
	host?: string;
	state: ShellState;
}

interface UserRun {
	startedAt: number;
	chunks: Buffer[];
	size: number;
	timer?: NodeJS.Timeout;
}

/** What a tracker frame carries: the process it feeds, or a user's command not yet one. */
interface FrameTag {
	proc?: Proc;
	user?: UserRun;
	/** Ran while pi was away and ended before it came back: nothing to report. */
	ignored?: boolean;
	login?: boolean;
}

interface Expect {
	make: () => Proc;
	resolve: (p: Proc) => void;
	reject: (e: Error) => void;
}

class Shell {
	offset = 0;
	/** The recording up to here was written while pi was away: commands started there are not the user's news. */
	replayUntil = 0;
	/** Reading a chunk from before replayUntil. */
	replaying = false;
	readonly createdAt = Date.now();
	pid?: number;
	spid?: number;
	tty?: string;
	gone = false;
	expect?: Expect;
	/** The pane's name shows a command's state (set back to the shell's name once seen). */
	renamed = false;
	authShown = false;
	/** The pane name wanted, the one sent last, and whether a rename is on its way (renames go one at a time). */
	wantName?: string;
	shownName?: string;
	naming = false;
	tracker!: ShellTracker;
	readonly name: string;
	pane: string;
	readonly kind: ShellKind;
	readonly launcher: Launcher;
	constructor(name: string, pane: string, kind: ShellKind, launcher: Launcher) {
		this.name = name;
		this.pane = pane;
		this.kind = kind;
		this.launcher = launcher;
	}

	/** Index of the innermost login on the stack, or -1. */
	get loginAt(): number {
		for (let k = this.tracker.stack.length - 1; k >= 0; k--) if (this.tracker.stack[k].login) return k;
		return -1;
	}
}

export interface SavedProc {
	id: string;
	name: string;
	command: string;
	startedBy: "agent" | "user";
	logPath: string;
	lineCount: number;
	startedAt: number;
	notify: NotifyMode;
	watches: WatchSpec[];
	checkEveryMs: number;
	checkBy: "user" | "agent";
	shell?: string;
	host?: string;
}

export interface PoolState {
	version: 1;
	session: string;
	/** The highest process id used so far (pN): a later pi goes on after it. */
	seq?: number;
	shellPath: string;
	init?: string;
	nextShell: number;
	shells: {
		name: string;
		pane: string;
		kind: ShellKind;
		launcher: Launcher;
		offset: number;
		tracker: TrackerState;
		/** The process id each stack frame feeds (null: none). */
		frames: (string | null)[];
	}[];
	procs: SavedProc[];
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

function pidAlive(pid: number | undefined): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

function readPid(path: string): number | undefined {
	try {
		const n = Number.parseInt(readFileSync(path, "utf8"), 10);
		return Number.isFinite(n) && n > 0 ? n : undefined;
	} catch {
		return undefined;
	}
}

/** Fields of /proc/<pid>/stat after the command name: [state, ppid, pgrp, session, tty_nr, tpgid, …]. */
function statFields(pid: number): string[] | undefined {
	try {
		const s = readFileSync(`/proc/${pid}/stat`, "utf8");
		return s.slice(s.lastIndexOf(")") + 2).split(" ");
	} catch {
		return undefined;
	}
}

/** fish's syntax check of what is about to be typed; the reason when it fails. */
function fishSyntaxError(text: string): string | undefined {
	const r = spawnSync("fish", ["--no-config", "-n", "-c", text], { encoding: "utf8", timeout: 5000 });
	if (r.error || r.status === 0) return undefined; // no fish here to ask: let the shell decide
	return (r.stderr || r.stdout || `exit ${r.status}`).trim();
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const fishq = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export class PanePool {
	readonly session: string;
	readonly dir: string;
	readonly zellij: Zellij;
	private readonly manager: ProcessManager;
	private readonly opts: PoolOptions;
	private readonly shellPath: string;
	private readonly kind: ShellKind;
	private list: Shell[] = [];
	private nextShell = 1;
	private timer?: NodeJS.Timeout;
	private ticks = 0;
	private replaying = false;
	private closed = false;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(opts: PoolOptions & { nextShell?: number }) {
		this.opts = opts;
		this.manager = opts.manager;
		this.session = opts.session;
		this.shellPath = opts.shell || process.env.PI_ZELLIJ_SHELL_PATH || process.env.SHELL || "/bin/bash";
		this.kind = shellKind(this.shellPath);
		this.nextShell = opts.nextShell ?? 1;
		const root = opts.stateRoot ?? defaultStateRoot();
		privateDir(root);
		this.dir = join(root, this.session);
		privateDir(this.dir);
		privateDir(join(this.dir, "logs"));
		this.manager.keepFrom(this.logsDir);
		this.zellij = new Zellij(this.session, { env: opts.env });
		this.writeOwner(process.pid);
	}

	private get logsDir(): string {
		return join(this.dir, "logs");
	}

	private writeOwner(pid: number): void {
		writeFileSync(join(this.dir, "owner.json"), JSON.stringify({ pid, session: this.session }), { mode: 0o600 });
	}

	// ------------------------------------------------------------ shells

	shells(): ShellView[] {
		return this.list
			.filter((s) => !s.gone)
			.map((s) => {
				const t = s.tracker;
				const state: ShellState = !t.atPrompt && t.stack.length === 0
					? "starting"
					: !t.atPrompt
						? "running"
						: t.typing
							? "typing"
							: s.loginAt >= 0
								? "remote"
								: "idle";
				return { name: s.name, pane: s.pane, kind: s.kind, host: t.host, state };
			});
	}

	/** Make sure the session exists (with one shell); true when it was made now. */
	async ensureSession(): Promise<boolean> {
		return this.serial(async () => {
			if (this.list.some((s) => !s.gone) && (await this.zellij.state()) === "running") return false;
			await this.newShell();
			return true;
		});
	}

	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => {});
		return run;
	}

	private async newShell(): Promise<Shell> {
		if (this.list.filter((s) => !s.gone).length >= MAX_SHELLS) {
			throw new Error(`all ${MAX_SHELLS} shells of zellij session ${this.session} are busy; wait for one, or kill a process`);
		}
		let name = `s${this.nextShell++}`;
		// a name whose files are there already belongs to an earlier pool of this session: never reuse it
		while (existsSync(join(this.dir, "shells", `${name}.sh`)) || this.list.some((x) => x.name === name)) name = `s${this.nextShell++}`;
		const launcher = writeLauncher(join(this.dir, "shells"), name, this.kind, this.shellPath, this.opts.init);
		const cmd = ["/bin/sh", launcher.outer];
		const state = await this.zellij.state();
		let pane: string;
		if (state === "running") {
			pane = await this.zellij.newPane(name, cmd);
		} else {
			if (state === "exited") await this.zellij.kill(); // an old one under our name
			await this.zellij.createBackground(cmd, { SHELL: this.shellPath });
			pane = (await this.zellij.panes())[0]?.pid ?? "terminal_0";
			await this.zellij.rename(pane, name).catch(() => {});
		}
		await this.zellij.setResurrect(pane, cmd).catch(() => {});
		const shell = new Shell(name, pane, this.kind, launcher);
		shell.tracker = new ShellTracker(this.hooks(shell));
		this.list.push(shell);
		this.persist();
		this.ensurePolling();
		const end = Date.now() + READY_MS;
		while (!shell.tracker.atPrompt) {
			if (shell.gone) throw new Error(`shell ${name} exited at once (see ${launcher.raw})`);
			if (Date.now() > end) throw new Error(`shell ${name} showed no prompt within ${READY_MS / 1000} s (see ${launcher.raw})`);
			await sleep(50);
		}
		this.opts.onChange?.();
		return shell;
	}

	private byName(ref: string): Shell {
		const s = this.list.find((x) => !x.gone && (x.name === ref || x.pane === ref || x.pane === `terminal_${ref}`));
		if (!s) {
			const known = this.shells().map((v) => `${v.name} (${v.state})`).join(", ");
			throw new Error(`no shell ${JSON.stringify(ref)} in zellij session ${this.session}${known ? `; shells: ${known}` : ""}`);
		}
		return s;
	}

	private clients(): Promise<{ client: string; pane: string }[]> {
		return this.opts.clients ? this.opts.clients() : this.zellij.clients();
	}

	private async pickIdle(): Promise<Shell> {
		const focused = new Set((await this.clients()).map((c) => c.pane));
		const idle = this.list.find(
			(s) => !s.gone && !s.expect && s.tracker.idle && s.tracker.stack.length === 0 && !focused.has(s.pane),
		);
		return idle ?? this.newShell();
	}

	// ------------------------------------------------------------ commands

	/**
	 * Type a command into a shell and wait until the shell starts it (its C mark); the process is
	 * returned then. Checked and refused before anything is typed when it cannot run there.
	 */
	start(req: StartRequest): Promise<Proc> {
		return this.serial(() => this.startNow(req));
	}

	private async startNow(req: StartRequest): Promise<Proc> {
		if (this.closed) throw new Error("the zellij shells of this session are closed");
		if (!req.command.trim()) throw new Error("command must not be empty");
		let shell: Shell;
		if (req.shell) {
			shell = this.byName(req.shell);
			if (shell.expect || !shell.tracker.idle) {
				const v = this.shells().find((x) => x.name === shell.name);
				throw new Error(`shell ${shell.name} is ${v?.state ?? "busy"}: it takes a command only at an empty prompt`);
			}
			if ((await this.clients()).some((c) => c.pane === shell.pane)) {
				throw new Error(`the user is focused on shell ${shell.name} (they may be about to type there); ask them, or leave it to them`);
			}
		} else {
			shell = await this.pickIdle();
		}
		const remote = shell.loginAt >= 0;
		let text = req.command;
		const env = Object.entries(req.env ?? {});
		if (env.length) {
			if (remote) throw new Error(`env is not supported in shell ${shell.name}, which is in a nested (remote) shell; set the variables in the command`);
			text =
				shell.kind === "fish"
					? `begin; ${env.map(([k, v]) => `set -lx ${k} ${fishq(v)}`).join("; ")}; ${text}\nend`
					: `(${env.map(([k, v]) => `export ${k}=${shq(v)}`).join("; ")}; ${text}\n)`;
		}
		if (req.cwd) text = `cd ${shq(req.cwd)} && ${text}`;
		if (!remote && shell.kind === "fish") {
			const why = fishSyntaxError(text);
			if (why) {
				throw new Error(
					`fish's syntax check failed, nothing was typed into ${shell.name}:\n${why}\n` +
						"The shell is fish: use fish syntax (for …; end, if …; end, $status), or wrap bash in bash -c '…'.",
				);
			}
		}
		const make = () => {
			const ref: { proc?: Proc } = {};
			const cwd = req.cwd ?? shell.tracker.path ?? this.opts.cwd;
			const proc = this.manager.adopt(
				{ command: req.command, name: req.name, cwd, watches: req.watches, notify: req.notify, logDir: this.logsDir },
				this.driver(shell, ref),
			);
			ref.proc = proc;
			proc.shell = shell.name;
			proc.host = shell.tracker.host;
			return proc;
		};
		const accepted = new Promise<Proc>((resolve, reject) => {
			shell.expect = { make, resolve, reject };
		});
		shell.tracker.own(1500);
		try {
			if (shell.kind === "fish" || remote || text.includes("\n")) {
				// paste, and a space after it: fish expands an abbreviation on a typed space or Enter
				await this.zellij.paste(shell.pane, text.endsWith(" ") ? text : `${text} `);
			} else {
				await this.zellij.writeChars(shell.pane, text);
			}
			await this.zellij.keys(shell.pane, "Enter");
		} catch (e) {
			shell.expect = undefined;
			throw e;
		}
		const timeout = sleep(ACCEPT_MS + 500).then(() => undefined);
		const proc = await Promise.race([accepted, timeout]);
		if (!proc) {
			let cleared = false;
			if (shell.expect) {
				shell.expect = undefined;
				// Clear the line only when it ends with what we pasted: anything after it is someone's typing.
				const screen = await this.zellij.dump(shell.pane).catch(() => "");
				const last = screen.split("\n").map((l) => l.trimEnd()).filter(Boolean).at(-1) ?? "";
				const tail = text.trim().split("\n").at(-1)?.trim().slice(-24) ?? "";
				if (tail && last.endsWith(tail)) {
					await this.zellij.keys(shell.pane, "Ctrl c").catch(() => {});
					cleared = true;
				}
			}
			throw new Error(
				`shell ${shell.name} did not start the command within ${ACCEPT_MS / 1000} s ` +
					`(incomplete or wrong syntax for the ${remote ? "remote" : shell.kind} shell there?); ` +
					(cleared ? "the line was cleared with Ctrl-C" : "its line was left as it is (it may hold the user's typing)"),
			);
		}
		this.persist();
		return proc;
	}

	/** Is proc the command running at the top of its shell (what keys and input reach)? */
	private isTop(shell: Shell, proc: Proc | undefined): boolean {
		const top = shell.tracker.stack.at(-1);
		return !!proc && !!top && !top.login && (top.tag as FrameTag | undefined)?.proc === proc && !shell.tracker.atPrompt;
	}

	private driver(shell: Shell, ref: { proc?: Proc }) {
		return {
			signal: (sig: KillSignal) => {
				if (this.isTop(shell, ref.proc)) void this.signal(shell, sig);
			},
			write: (input: string | undefined, end: boolean) => {
				if (!this.isTop(shell, ref.proc)) throw new Error(`${ref.proc?.id ?? "it"} is not what runs in shell ${shell.name} now`);
				void this.write(shell, input, end);
			},
		};
	}

	/** Ctrl-C first; SIGKILL of a local command goes to the foreground group of the shell's terminal. */
	private async signal(shell: Shell, sig: KillSignal): Promise<void> {
		if (sig === "SIGKILL" && shell.loginAt < 0) {
			const pid = shell.pid ?? readPid(shell.launcher.pidFile);
			const f = pid ? statFields(pid) : undefined;
			const pgrp = f ? Number(f[2]) : 0;
			const tpgid = f ? Number(f[5]) : 0;
			if (tpgid > 0 && tpgid !== pgrp) {
				try {
					process.kill(-tpgid, "SIGKILL");
					return;
				} catch {
					// gone already
				}
			}
		}
		// Remote commands only ever get Ctrl-C: a signal here would hit ssh and drop the connection.
		await this.zellij.keys(shell.pane, "Ctrl c").catch(() => {});
	}

	private async write(shell: Shell, input: string | undefined, end: boolean): Promise<void> {
		if (input) await this.zellij.writeChars(shell.pane, input).catch(() => {});
		if (end) await this.zellij.keys(shell.pane, "Ctrl d").catch(() => {});
	}

	private shellOf(proc: Proc): Shell | undefined {
		return this.list.find((s) => s.name === proc.shell && !s.gone);
	}

	/** The pane a process runs in, as it shows now. */
	async screen(proc: Proc, full = false): Promise<string> {
		const s = this.shellOf(proc);
		if (!s) throw new Error(`${proc.id} has no pane any more`);
		return this.zellij.dump(s.pane, full);
	}

	async keys(proc: Proc, keys: string[]): Promise<void> {
		const s = this.shellOf(proc);
		if (!s) throw new Error(`${proc.id} has no pane any more`);
		if (!proc.running || !this.isTop(s, proc)) {
			throw new Error(`${proc.id} is not running in shell ${s.name} now: keys would reach whatever runs there instead`);
		}
		await this.zellij.keys(s.pane, ...keys);
	}

	/** The agent has seen how proc ended: clear the pane's attention and its name. */
	markSeen(proc: Proc): void {
		const s = this.shellOf(proc);
		if (!s || proc.running) return;
		void this.zellij.markSeen(s.pane).catch(() => {});
		if (s.renamed && s.tracker.idle && s.tracker.stack.length === 0) {
			s.renamed = false;
			this.setName(s, s.name);
			this.status(s, OSC7501_CLEAR);
		}
	}

	/** A read-only pane that follows the log of a bash command moved to the background. */
	async readonlyPane(proc: Proc): Promise<void> {
		await this.ensureSession();
		const pane = await this.zellij.newPane(`bash-${proc.id} (read-only)`, ["tail", "-n", "+1", "-F", proc.logPath]);
		void proc.finished.then(async () => {
			await sleep(10_000);
			await this.zellij.close(pane).catch(() => {});
		});
	}

	// ------------------------------------------------------------ tracking

	private hooks(shell: Shell): TrackerHooks {
		return {
			onStart: (f) => this.onStart(shell, f),
			onOutput: (f, bytes) => {
				const tag = f.tag as FrameTag | undefined;
				if (tag?.proc) {
					tag.proc.feed(bytes);
					if (shell.authShown) {
						shell.authShown = false;
						this.status(shell, osc7501("working", { msg: tag.proc.name }));
					}
				} else if (tag?.user && tag.user.size < USER_BUF_MAX) {
					tag.user.chunks.push(Buffer.from(bytes));
					tag.user.size += bytes.length;
				}
			},
			onEnd: (f, status) => {
				const tag = f.tag as FrameTag | undefined;
				if (tag?.user?.timer) clearTimeout(tag.user.timer);
				if (!tag?.proc) return;
				const p = tag.proc;
				if (!shell.gone) p.end(status);
				else if (/(^|[;&|\n]|\band\b|\bor\b)\s*exit\b/.test(p.command)) {
					// its own exit took the shell (and its pane) with it
					p.end(status, { note: "its exit ended the shell it ran in (shells are shared: use false, or bash -c '…; exit N')" });
				} else p.end(status, { userStop: true, note: "its pane was closed" });
				this.showEnded(shell, p);
				this.persist();
			},
			onLogin: (f) => {
				const tag = (f.tag ??= {}) as FrameTag;
				if (tag.user?.timer) clearTimeout(tag.user.timer);
				tag.user = undefined;
				tag.login = true;
				if (tag.proc) {
					tag.proc.end(0, {
						note: `opened a shell on ${f.innerHost ?? "another host"} in ${shell.name}; run commands there with shell "${shell.name}"`,
					});
					tag.proc = undefined;
				}
				shell.renamed = true;
				this.setName(shell, `${shell.name} @${f.innerHost ?? "nested"}`);
				this.opts.onChange?.();
			},
			onPrompt: (depth) => {
				if (depth === 0 && shell.renamed && !shell.tracker.stack.length) this.opts.onChange?.();
			},
			onTyping: () => this.opts.onChange?.(),
		};
	}

	private onStart(shell: Shell, f: Frame): void {
		const tag: FrameTag = {};
		f.tag = tag;
		const want = shell.expect;
		if (want) {
			shell.expect = undefined;
			try {
				tag.proc = want.make();
			} catch (e) {
				want.reject(e as Error);
				return;
			}
			want.resolve(tag.proc);
			this.showRunning(shell, tag.proc);
			return;
		}
		if (this.replaying || shell.replaying) {
			tag.ignored = true; // started while pi was away: how long it ran, nobody knows
			return;
		}
		const run: UserRun = { startedAt: Date.now(), chunks: [], size: 0 };
		tag.user = run;
		run.timer = setTimeout(() => this.promoteUser(shell, f), USER_MIN_MS);
		run.timer.unref?.();
	}

	/** A command the user typed has run long enough to be a process of its own. */
	private promoteUser(shell: Shell, f: Frame): void {
		const tag = f.tag as FrameTag | undefined;
		if (!tag?.user || this.closed || !shell.tracker.stack.includes(f)) return;
		const run = tag.user;
		tag.user = undefined;
		const ref: { proc?: Proc } = {};
		const proc = this.manager.adopt(
			{
				command: f.cmdline?.trim() || "(a command typed in the shell)",
				cwd: shell.tracker.path ?? this.opts.cwd,
				startedBy: "user",
				notify: this.opts.userNotify ?? "context",
				logDir: this.logsDir,
			},
			this.driver(shell, ref),
		);
		ref.proc = proc;
		proc.shell = shell.name;
		proc.host = f.host;
		for (const c of run.chunks) proc.feed(c);
		tag.proc = proc;
		this.showRunning(shell, proc);
		this.persist();
		this.opts.onUserCommand?.(proc);
	}

	/**
	 * Name the pane. One rename at a time, the latest wins: two zellij calls in flight can land in
	 * either order, and a running mark must never cover the end that came after it.
	 */
	private setName(s: Shell, name: string): void {
		s.wantName = name;
		if (s.naming) return;
		s.naming = true;
		void (async () => {
			while (s.wantName !== undefined && s.wantName !== s.shownName && !s.gone) {
				const next = s.wantName;
				await this.zellij.rename(s.pane, next).catch(() => {});
				s.shownName = next;
			}
			s.naming = false;
		})();
	}

	private status(shell: Shell, seq: string): void {
		const tty = shell.tty ?? (shell.tty = this.readTty(shell));
		if (!tty) return;
		try {
			writeFileSync(tty, seq);
		} catch {
			// the terminal is gone
		}
	}

	private readTty(shell: Shell): string | undefined {
		try {
			const t = readFileSync(shell.launcher.ttyFile, "utf8").trim();
			return t.startsWith("/dev/") ? t : undefined;
		} catch {
			return undefined;
		}
	}

	private showRunning(shell: Shell, p: Proc): void {
		shell.renamed = true;
		this.setName(shell, `${p.name} ▶`);
		this.status(shell, osc7501("working", { msg: p.name }));
	}

	private showEnded(shell: Shell, p: Proc): void {
		if (shell.gone) return;
		const ok = p.status === "exited";
		const how = ok ? formatDuration(p.snapshot().runtimeMs) : p.killedBy ? "stopped" : `exit ${p.exitCode ?? "?"}`;
		shell.renamed = true;
		this.setName(shell, `${p.name} ${ok ? "✓" : "✗"} ${how}`);
		const errors = p.keys.lines.error;
		const first = errors ? p.keys.groups.error.values().next().value?.first.text : undefined;
		this.status(shell, osc7501(ok ? "done" : "error", { msg: first ? `${p.name}: ${first.slice(0, 120)}` : `${p.name}: ${how}` }));
	}

	private ensurePolling(): void {
		if (this.timer || this.closed) return;
		this.timer = setInterval(() => this.poll(), POLL_MS);
		this.timer.unref?.();
	}

	private poll(): void {
		this.ticks++;
		for (const s of this.list) {
			if (s.gone) continue;
			this.read(s);
			if (this.ticks % 10 === 0) this.checkAlive(s);
			if (this.ticks % 20 === 0) this.checkAuthAndCounts(s);
		}
	}

	/** Feed the tracker what the shell printed since the last read (at most READ_SLICE per call). */
	private read(s: Shell, slice = READ_SLICE): void {
		let size: number;
		try {
			size = statSync(s.launcher.raw).size;
		} catch {
			return;
		}
		if (size < s.offset) s.offset = 0; // cut back, or a new recording (resurrected pane)
		if (size > s.offset) {
			const fd = openSync(s.launcher.raw, "r");
			try {
				const end = Math.min(size, s.offset + slice);
				const buf = Buffer.alloc(Math.min(end - s.offset, 1024 * 1024));
				while (s.offset < end) {
					const at = s.offset;
					const n = readSync(fd, buf, 0, Math.min(buf.length, end - s.offset), s.offset);
					if (n <= 0) break;
					s.offset += n;
					s.replaying = at < s.replayUntil;
					s.tracker.feed(Buffer.from(buf.subarray(0, n)));
				}
				s.replaying = false;
			} finally {
				closeSync(fd);
			}
		}
		this.trim(s);
	}

	/**
	 * Cut the recording back once it passes the cap, while the shell sits at a prompt with all of
	 * it read: script appends (-a), so it carries on at the new end. Nothing that is still to be
	 * read is lost; at worst a prompt redraw written in between.
	 */
	private trim(s: Shell): void {
		if (!s.tracker.atPrompt || s.expect || s.offset < (this.opts.rawCap ?? RAW_CAP)) return;
		try {
			if (statSync(s.launcher.raw).size !== s.offset) return;
			truncateSync(s.launcher.raw, 0);
			s.offset = 0;
			s.replayUntil = 0;
			this.persist();
		} catch {
			// leave it as it is
		}
	}

	private checkAlive(s: Shell): void {
		s.spid ??= readPid(s.launcher.spidFile);
		s.pid ??= readPid(s.launcher.pidFile);
		if (!s.spid && Date.now() - s.createdAt < SPID_GRACE_MS) return;
		if (s.spid && pidAlive(s.spid)) return;
		// The pane's process is gone: closed by the user (or the session ended).
		this.read(s);
		s.gone = true;
		s.tracker.close();
		this.list = this.list.filter((x) => x !== s);
		this.persist();
		this.opts.onChange?.();
	}

	private checkAuthAndCounts(s: Shell): void {
		const top = s.tracker.stack.at(-1)?.tag as FrameTag | undefined;
		const p = top?.proc;
		if (!p?.running) return;
		const last = p.partialLines().at(-1)?.text ?? "";
		if (!s.authShown && AUTH_PROMPT.test(last)) {
			s.authShown = true;
			this.status(s, osc7501("blocked", { kind: "auth", msg: `${p.name}: ${last.trim().slice(0, 80)}` }));
		}
	}

	// ------------------------------------------------------------ lifetime

	/** Nothing runs in any shell (a remote login counts as running) and nobody is attached. */
	private async idle(): Promise<boolean> {
		for (const s of this.list) this.read(s);
		if (this.list.some((s) => !s.gone && (s.tracker.stack.length > 0 || s.expect))) return false;
		return (await this.zellij.clients()).length === 0;
	}

	/**
	 * pi's session ends: keep the zellij session while something runs in it (its state goes to
	 * state.json, and to the caller through state()), else remove it.
	 */
	async detach(): Promise<"kept" | "deleted"> {
		const keep = !(await this.idle()) && (await this.zellij.state()) === "running";
		this.stopPolling();
		if (keep) {
			writeFileSync(join(this.dir, "state.json"), JSON.stringify(this.state()), { mode: 0o600 });
			await this.zellij.save().catch(() => {}); // so a reboot can bring these shells back
			return "kept";
		}
		for (const p of this.manager.list()) if (p.external && p.running && this.list.some((s) => s.name === p.shell)) p.end(null, { note: "its zellij session was closed" });
		await this.zellij.kill();
		rmSync(this.dir, { recursive: true, force: true });
		return "deleted";
	}

	/** /reload: only stop reading; the next runtime takes the session up again. */
	dispose(): void {
		writeFileSync(join(this.dir, "state.json"), JSON.stringify(this.state()), { mode: 0o600 });
		this.stopPolling();
	}

	/** Leave everything as a pi that died would (tests: owner set to a pid that is gone). */
	abandon(ownerPid: number): void {
		this.stopPolling();
		writeFileSync(join(this.dir, "state.json"), JSON.stringify(this.state()), { mode: 0o600 });
		this.writeOwner(ownerPid);
	}

	private stopPolling(): void {
		this.closed = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		for (const s of this.list) {
			for (const f of s.tracker.stack) {
				const tag = f.tag as FrameTag | undefined;
				if (tag?.user?.timer) clearTimeout(tag.user.timer);
			}
		}
	}

	/** Keep state.json current, so a pi that crashes leaves a session the next one can take up. */
	private persist(): void {
		if (this.closed) return;
		try {
			writeFileSync(join(this.dir, "state.json"), JSON.stringify(this.state()), { mode: 0o600 });
		} catch {
			// the next change tries again
		}
	}

	state(): PoolState {
		const procs: SavedProc[] = [];
		const shells = this.list
			.filter((s) => !s.gone)
			.map((s) => ({
				name: s.name,
				pane: s.pane,
				kind: s.kind,
				launcher: s.launcher,
				offset: s.offset,
				tracker: s.tracker.snapshot(),
				frames: s.tracker.stack.map((f) => {
					const p = (f.tag as FrameTag | undefined)?.proc;
					if (!p?.running) return null;
					procs.push({
						id: p.id,
						name: p.name,
						command: p.command,
						startedBy: p.startedBy,
						logPath: p.logPath,
						lineCount: p.lineCount,
						startedAt: p.startedAt,
						notify: p.notify,
						watches: p.watches
							.filter((w) => w.armed)
							.map(({ pattern, regex, ignoreCase, stream, repeat }) => ({ pattern, regex, ignoreCase, stream, repeat })),
						checkEveryMs: p.checkEveryMs,
						checkBy: p.checkBy,
						shell: p.shell,
						host: p.host,
					});
					return p.id;
				}),
			}));
		return {
			version: 1,
			session: this.session,
			seq: this.manager.lastId,
			shellPath: this.shellPath,
			init: this.opts.init,
			nextShell: this.nextShell,
			shells,
			procs,
		};
	}

	/**
	 * Take a kept session up again: the processes that ran get their old ids back and what the
	 * shells printed meanwhile is read (ends that happened become exit events). undefined when the
	 * session is gone. A session zellij only has for resurrection (after a reboot) is brought back;
	 * what ran in it then ended with the machine.
	 */
	static async restore(
		state: PoolState,
		opts: Omit<PoolOptions, "session" | "shell" | "init"> & { shell?: string; init?: string },
	): Promise<PanePool | undefined> {
		const zellij = new Zellij(state.session, { env: opts.env });
		const there = await zellij.state();
		if (there === "none") return undefined;
		const pool = new PanePool({
			...opts,
			session: state.session,
			shell: opts.shell ?? state.shellPath,
			init: opts.init ?? state.init,
			nextShell: state.nextShell,
		});
		opts.manager.reserveIds(state.seq ?? 0);
		const saved = new Map(state.procs.map((p) => [p.id, p]));
		const adoptSaved = (sp: SavedProc, shell: Shell) => {
			const ref: { proc?: Proc } = {};
			const proc = opts.manager.adopt(
				{
					id: sp.id,
					command: sp.command,
					name: sp.name,
					cwd: opts.cwd,
					startedBy: sp.startedBy,
					notify: sp.notify,
					watches: sp.watches,
					logPath: sp.logPath,
					lineBase: sp.lineCount,
				},
				pool.driver(shell, ref),
			);
			ref.proc = proc;
			proc.shell = sp.shell;
			proc.host = sp.host;
			proc.checkEveryMs = sp.checkEveryMs;
			proc.checkBy = sp.checkBy;
			return proc;
		};
		if (there === "exited") {
			// The shells start afresh: their old pids and terminals are gone, and what they printed
			// before (commands whose end never came) is not read again.
			const before = new Map<string, number>();
			for (const sh of state.shells) {
				for (const f of [sh.launcher.pidFile, sh.launcher.spidFile, sh.launcher.ttyFile]) rmSync(f, { force: true });
				try {
					before.set(sh.name, statSync(sh.launcher.raw).size); // before the shells write again
				} catch {
					before.set(sh.name, 0);
				}
			}
			await zellij.resurrect();
			for (const sh of state.shells) {
				const shell = new Shell(sh.name, sh.pane, sh.kind, sh.launcher);
				shell.offset = before.get(sh.name) ?? 0;
				shell.tracker = new ShellTracker(pool.hooks(shell));
				pool.list.push(shell);
				pool.setName(shell, sh.name);
				for (const id of sh.frames) {
					const sp = id ? saved.get(id) : undefined;
					if (sp) adoptSaved(sp, shell).end(null, { note: "its zellij session was restarted (the machine rebooted?); the result is unknown" });
				}
			}
			pool.ensurePolling();
			return pool;
		}
		for (const sh of state.shells) {
			const shell = new Shell(sh.name, sh.pane, sh.kind, sh.launcher);
			shell.offset = sh.offset;
			try {
				shell.replayUntil = statSync(sh.launcher.raw).size; // written while pi was away
			} catch {
				shell.replayUntil = 0;
			}
			shell.tracker = ShellTracker.restore(sh.tracker, pool.hooks(shell));
			sh.frames.forEach((id, k) => {
				const sp = id ? saved.get(id) : undefined;
				const frame = shell.tracker.stack[k];
				if (frame) frame.tag = sp ? ({ proc: adoptSaved(sp, shell) } satisfies FrameTag) : frame.login ? { login: true } : { ignored: true };
			});
			pool.list.push(shell);
			pool.read(shell); // what it printed while pi was away (the rest, if long, in the next polls)
			pool.checkAlive(shell);
		}
		pool.persist();
		pool.ensurePolling();
		return pool;
	}

	/**
	 * Remove the sessions whose pi is gone and in which nothing runs (no command, no remote login,
	 * no client attached); returns their names. Sessions pi never made are not looked at.
	 */
	static async cleanOrphans(stateRoot: string = defaultStateRoot(), env?: NodeJS.ProcessEnv): Promise<string[]> {
		const removed: string[] = [];
		let names: string[];
		try {
			names = readdirSync(stateRoot);
		} catch {
			return removed;
		}
		for (const name of names) {
			const dir = join(stateRoot, name);
			let owner: { pid?: number; session?: string };
			try {
				owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8"));
			} catch {
				continue;
			}
			if (owner.session !== name || pidAlive(owner.pid)) continue;
			const zellij = new Zellij(name, { env });
			const there = await zellij.state();
			if (there === "none") {
				rmSync(dir, { recursive: true, force: true });
				removed.push(name);
				continue;
			}
			if (there !== "running") continue;
			let state: PoolState | undefined;
			let age = 0;
			try {
				state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
				age = Date.now() - statSync(join(dir, "state.json")).mtimeMs;
			} catch {
				continue; // no record of what runs: leave it
			}
			// Commands its pi has not heard the end of: kept for that pi to come back (for a while).
			if ((state?.procs.length ?? 0) > 0 && age < ORPHAN_MAX_AGE_MS) continue;
			let busy = false;
			for (const sh of state?.shells ?? []) {
				const t = ShellTracker.restore(sh.tracker);
				try {
					const fd = openSync(sh.launcher.raw, "r");
					try {
						const buf = Buffer.alloc(1024 * 1024);
						let at = sh.offset;
						for (;;) {
							const n = readSync(fd, buf, 0, buf.length, at);
							if (n <= 0) break;
							at += n;
							t.feed(Buffer.from(buf.subarray(0, n)));
						}
					} finally {
						closeSync(fd);
					}
				} catch {
					// no recording: judge by the saved state
				}
				if (t.stack.length > 0 || !t.atPrompt) busy = true;
			}
			if (busy || (await zellij.clients()).length > 0) continue;
			await zellij.kill();
			rmSync(dir, { recursive: true, force: true });
			removed.push(name);
		}
		return removed;
	}
}

