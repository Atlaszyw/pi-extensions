/**
 * zellij from the outside: its command line (always aimed at one session, by name), the launcher
 * scripts that start a shell in a pane under script(1), and OSC 7501 program-status reports.
 *
 * Node built-ins only, nothing from pi: unit-tested with plain node.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export type ShellKind = "fish" | "bash" | "zsh";

/** fish and zsh by name; any other shell is driven as bash. */
export function shellKind(path: string): ShellKind {
	const name = basename(path);
	if (name === "fish") return "fish";
	if (name === "zsh") return "zsh";
	return "bash";
}

/**
 * pi-<folder>-<8 hex of a hash of the session id>: only [A-Za-z0-9_-], at most 48 characters.
 * A hash, not the id's start: pi's ids are UUIDv7, whose start is the time (shared for hours).
 */
export function sessionName(cwd: string, sessionId: string): string {
	const id = createHash("sha256").update(sessionId).digest("hex").slice(0, 8);
	let folder = basename(cwd).replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "root";
	const room = 48 - "pi-".length - 1 - id.length;
	if (folder.length > room) folder = folder.slice(0, room);
	return `pi-${folder}-${id}`;
}

/** `zellij action list-clients`: the pane each attached client is focused on. */
export function parseClients(text: string): { client: string; pane: string }[] {
	const out: { client: string; pane: string }[] = [];
	for (const line of text.split("\n").slice(1)) {
		const [client, pane] = line.trim().split(/\s+/);
		if (client && pane) out.push({ client, pane });
	}
	return out;
}

export type ProgramState = "idle" | "working" | "done" | "error" | "blocked";

/** OSC 7501 program status (zellij 0.46 shows it in its attention inbox; older versions ignore it). */
export function osc7501(state: ProgramState, opts: { kind?: "permission" | "question" | "auth"; progress?: number; msg?: string } = {}): string {
	let body = `state=${state}:app=pi`;
	if (opts.kind) body += `:kind=${opts.kind}`;
	if (opts.progress !== undefined) body += `:progress=${Math.max(0, Math.min(100, Math.round(opts.progress)))}`;
	if (opts.msg) body += `:msg=${Buffer.from(opts.msg).toString("base64")}`;
	return `\x1b]7501;${body}\x1b\\`;
}

export const OSC7501_CLEAR = "\x1b]7501;state=clear\x1b\\";

/** A shell-quoted word for /bin/sh. */
function shq(text: string): string {
	return `'${text.replace(/'/g, `'\\''`)}'`;
}

export interface Launcher {
	/** Run this (with /bin/sh) as the pane's command. */
	outer: string;
	/** Everything the shell's terminal shows, as script(1) records it. */
	raw: string;
	/** pid of the shell. */
	pidFile: string;
	/** pid of script(1), the pane's process: gone means the pane closed. */
	spidFile: string;
	/** The pane's terminal (for OSC 7501 reports). */
	ttyFile: string;
}

/** bash: OSC 133 A/B/C/D and OSC 7 around the user's own ~/.bashrc (PS0 from 4.4, a DEBUG trap before). */
function bashRc(init?: string): string {
	return `# zellij-shell: shell integration for a bash in a zellij pane
[ -f ~/.bashrc ] && . ~/.bashrc
${init ? `[ -f ${shq(init)} ] && . ${shq(init)}` : ""}
__pi_osc() { printf '\\033]%s\\033\\\\' "$1"; }
__pi_url() {
	local s=$1 o= c i
	for ((i = 0; i < \${#s}; i++)); do
		c=\${s:i:1}
		case $c in [A-Za-z0-9._~/-]) o+=$c ;; *) printf -v c '%%%02X' "'$c"; o+=$c ;; esac
	done
	printf '%s' "$o"
}
__pi_cmd() {
	local c
	c=$(HISTTIMEFORMAT= builtin history 1)
	c=\${c#*[0-9]  }
	__pi_osc "133;C;cmdline_url=$(__pi_url "$c")"
}
__pi_prompt() {
	local s=$?
	__pi_at_prompt=
	__pi_osc "133;D;$s"
	__pi_osc "7;file://\${HOSTNAME}\${PWD}"
	__pi_osc "133;A"
}
# armed last, after the user's own PROMPT_COMMAND: the DEBUG trap must not take those for a command
__pi_arm() { __pi_at_prompt=1; }
PROMPT_COMMAND="__pi_prompt\${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __pi_arm"
PS1="\${PS1}\\[\\e]133;B\\e\\\\\\]"
if [ -z "$PI_BG_BASH_DEBUG_TRAP" ] && (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
	PS0='$(__pi_cmd)'
else
	trap '[ -n "$__pi_at_prompt" ] && [ "$BASH_COMMAND" != __pi_prompt ] && { __pi_at_prompt=; __pi_cmd; }' DEBUG
fi
`;
}

/** zsh: the same marks from precmd/preexec, after the user's own ~/.zshrc. */
function zshRc(init?: string): string {
	return `# zellij-shell: shell integration for a zsh in a zellij pane
ZDOTDIR=$HOME
[ -f ~/.zshrc ] && . ~/.zshrc
${init ? `[ -f ${shq(init)} ] && . ${shq(init)}` : ""}
__pi_osc() { printf '\\033]%s\\033\\\\' "$1" }
__pi_precmd() { local s=$?; __pi_osc "133;D;$s"; __pi_osc "7;file://\${HOST}\${PWD}"; __pi_osc "133;A" }
__pi_preexec() { __pi_osc "133;C;cmdline=\${(q)1}" }
precmd_functions+=(__pi_precmd)
preexec_functions+=(__pi_preexec)
PS1="\${PS1}%{$(printf '\\033]133;B\\033\\\\')%}"
`;
}

/**
 * Write the scripts that start shell `name` in a pane: the outer one (the pane's command) notes
 * the pane's tty and its own pid, then runs script(1), which records everything into the raw
 * log; inside, the inner one notes the shell's pid and starts the shell (fish: login shell, the
 * init file sourced; bash and zsh: with an rc file that adds the OSC 133 marks fish has built in).
 */
export function writeLauncher(dir: string, name: string, kind: ShellKind, shellPath: string, init?: string): Launcher {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const at = (ext: string) => join(dir, `${name}.${ext}`);
	const l: Launcher = { outer: at("sh"), raw: at("raw"), pidFile: at("pid"), spidFile: at("spid"), ttyFile: at("tty") };
	const inner = at("inner.sh");
	let exec: string;
	if (kind === "fish") {
		exec = init ? `exec ${shq(shellPath)} -l -C ${shq(`source ${shq(init)}`)}` : `exec ${shq(shellPath)} -l`;
	} else if (kind === "bash") {
		const rc = at("bashrc");
		writeFileSync(rc, bashRc(init), { mode: 0o600 });
		exec = `exec ${shq(shellPath)} --rcfile ${shq(rc)} -i`;
	} else {
		const zdot = at("zdot");
		mkdirSync(zdot, { recursive: true, mode: 0o700 });
		writeFileSync(join(zdot, ".zshrc"), zshRc(init), { mode: 0o600 });
		exec = `ZDOTDIR=${shq(zdot)} exec ${shq(shellPath)} -i`;
	}
	// The inner script notes script(1)'s pid and the pane's terminal (script's stdin) itself: when zellij
	// resurrects a pane it may run script directly, without the outer script.
	writeFileSync(
		inner,
		`#!/bin/sh\nexport SHELL=${shq(shellPath)}\necho $PPID > ${shq(l.spidFile)}\nreadlink /proc/$PPID/fd/0 > ${shq(l.ttyFile)} 2>/dev/null\necho $$ > ${shq(l.pidFile)}\n${exec}\n`,
		{ mode: 0o700 },
	);
	writeFileSync(l.outer, `#!/bin/sh\nSHELL=/bin/sh exec script -qfa -c ${shq(inner)} ${shq(l.raw)}\n`, { mode: 0o700 });
	chmodSync(inner, 0o700);
	return l;
}

export interface RunResult {
	code: number;
	out: string;
	err: string;
}

/** The zellij command line, aimed at one session. */
export class Zellij {
	readonly session: string;
	readonly env: NodeJS.ProcessEnv;
	private readonly bin: string;
	private readonly timeoutMs: number;

	constructor(session: string, opts: { bin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) {
		this.session = session;
		this.bin = opts.bin ?? "zellij";
		this.timeoutMs = opts.timeoutMs ?? 10_000;
		// --no-focus places a pane next to the one the call came from: ours is in another session.
		const env = { ...(opts.env ?? process.env) };
		delete env.ZELLIJ_PANE_ID;
		this.env = env;
	}

	args(rest: string[]): string[] {
		return ["-s", this.session, ...rest];
	}

	/** Run zellij with these arguments (no -s: for list-sessions, attach, kill-session). */
	raw(args: string[], timeoutMs = this.timeoutMs, env: NodeJS.ProcessEnv = this.env): Promise<RunResult> {
		return new Promise((ok) => {
			execFile(this.bin, args, { env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, out, err) => {
				const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0;
				ok({ code, out: String(out), err: String(err || (error && !out ? error.message : "")) });
			});
		});
	}

	run(rest: string[], timeoutMs?: number): Promise<RunResult> {
		return this.raw(this.args(rest), timeoutMs);
	}

	/** An action; throws with zellij's message when it fails. */
	async action(...rest: string[]): Promise<string> {
		const r = await this.run(["action", ...rest]);
		if (r.code !== 0) throw new Error(`zellij action ${rest[0]} failed: ${(r.err || r.out).trim()}`);
		return r.out;
	}

	/** Is the session there: running, exited (can be resurrected), or none. */
	async state(): Promise<"running" | "exited" | "none"> {
		const r = await this.raw(["list-sessions", "-n"]);
		for (const line of r.out.split("\n")) {
			const name = line.trim().split(/\s+/)[0];
			if (name !== this.session) continue;
			return /EXITED/.test(line) ? "exited" : "running";
		}
		return "none";
	}

	/** Create the session in the background with `initial` as its first pane. */
	async createBackground(initial: string[], env: NodeJS.ProcessEnv): Promise<void> {
		const r = await this.raw(["attach", "-b", this.session, "--close-on-exit", "--", ...initial], this.timeoutMs, {
			...this.env,
			...env,
		});
		if (r.code !== 0) throw new Error(`zellij could not create session ${this.session}: ${(r.err || r.out).trim()}`);
	}

	/** Write the session's layout to disk now (what a resurrection brings back); zellij 0.46. */
	async save(): Promise<void> {
		await this.run(["action", "save-session"]);
	}

	/** Bring back a session zellij keeps for resurrection (after a reboot). */
	async resurrect(): Promise<void> {
		const r = await this.raw(["attach", "-b", this.session, "--force-run-commands"]);
		if (r.code !== 0) throw new Error(`zellij could not resurrect ${this.session}: ${(r.err || r.out).trim()}`);
	}

	async kill(): Promise<void> {
		await this.raw(["kill-session", this.session]);
		await this.raw(["delete-session", this.session, "--force"]);
	}

	/** A new pane running cmd, without moving anyone's focus; returns its id (terminal_N). */
	async newPane(name: string, cmd: string[]): Promise<string> {
		const r = await this.run(["run", "--no-focus", "--close-on-exit", "-n", name, "--", ...cmd]);
		const id = r.out.trim().split("\n").at(-1)?.trim() ?? "";
		if (r.code !== 0 || !/^terminal_\d+$/.test(id)) throw new Error(`zellij could not open a pane: ${(r.err || r.out).trim()}`);
		return id;
	}

	paste(pane: string, text: string): Promise<string> {
		return this.action("paste", "-p", pane, "--", text);
	}

	writeChars(pane: string, text: string): Promise<string> {
		return this.action("write-chars", "-p", pane, "--", text);
	}

	keys(pane: string, ...keys: string[]): Promise<string> {
		return this.action("send-keys", "-p", pane, ...keys);
	}

	rename(pane: string, name: string): Promise<string> {
		return this.action("rename-pane", "-p", pane, name);
	}

	/** zellij 0.46: clear the pane's attention. */
	markSeen(pane: string): Promise<string> {
		return this.action("mark-pane-seen", "-p", pane);
	}

	close(pane: string): Promise<string> {
		return this.action("close-pane", "-p", pane);
	}

	dump(pane: string, full = false): Promise<string> {
		return this.action("dump-screen", "-p", pane, ...(full ? ["-f"] : []));
	}

	async clients(): Promise<{ client: string; pane: string }[]> {
		const r = await this.run(["action", "list-clients"]);
		return r.code === 0 ? parseClients(r.out) : [];
	}

	async panes(): Promise<{ pid: string; title: string; exited: boolean; tab_id?: number }[]> {
		const r = await this.run(["action", "list-panes", "-j", "-a"]);
		if (r.code !== 0) return [];
		try {
			const list = JSON.parse(r.out) as { id: number; is_plugin: boolean; title: string; exited: boolean; tab_id?: number }[];
			return list.filter((p) => !p.is_plugin).map((p) => ({ pid: `terminal_${p.id}`, title: p.title, exited: p.exited, tab_id: p.tab_id }));
		} catch {
			return [];
		}
	}

	/** What a resurrected session runs in this pane. */
	setResurrect(pane: string, cmd: string[]): Promise<string> {
		return this.action("set-resurrect-command", "-p", pane, "--", ...cmd);
	}
}
