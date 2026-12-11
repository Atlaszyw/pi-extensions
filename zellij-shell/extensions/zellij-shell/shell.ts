/**
 * Reading what a shell in a zellij pane does, from the raw bytes `script` records of it.
 *
 * OscScanner cuts the byte stream into shell-integration marks (OSC 133 A/B/C/D, OSC 7 with
 * the host and folder of each prompt), alternate-screen switches and the bytes in between.
 * ShellTracker turns those into commands: which command runs, its output, its exit status,
 * and whether the shell sits at a prompt (local, or remote after ssh) with nothing typed.
 *
 * Node built-ins only, nothing from pi or zellij: unit-tested with plain node.
 */

export type ScanEvent =
	| { kind: "data"; bytes: Buffer }
	| { kind: "prompt"; mark: "A" | "B" }
	| { kind: "start"; cmdline?: string }
	| { kind: "end"; status: number | null; err?: string }
	| { kind: "host"; host: string; path: string }
	| { kind: "alt"; on: boolean };

const ESC = 0x1b;
const BEL = 0x07;
/** An escape sequence longer than this is not one we care about: pass it on as data. */
const MAX_SEQ = 8192;

/** CSI ? 1049/1047/47 h|l: full-screen programs switching the alternate screen on and off. */
const ALT = /^\x1b\[\?(?:1049|1047|47)([hl])$/;

/**
 * Streaming scanner: feed it chunks as they come; a sequence cut between two chunks is held
 * back until its end arrives. Bytes that are not marks come out as data, in order.
 */
export class OscScanner {
	private held = Buffer.alloc(0);

	feed(chunk: Buffer): ScanEvent[] {
		const buf = this.held.length ? Buffer.concat([this.held, chunk]) : chunk;
		this.held = Buffer.alloc(0);
		const out: ScanEvent[] = [];
		let plain = 0; // start of the data not yet emitted
		let i = 0;
		const flushData = (end: number) => {
			if (end > plain) out.push({ kind: "data", bytes: buf.subarray(plain, end) });
		};
		while (i < buf.length) {
			const at = buf.indexOf(ESC, i);
			if (at === -1) break;
			if (at + 1 >= buf.length) {
				// a lone ESC at the end: wait for the next byte
				flushData(at);
				this.held = Buffer.from(buf.subarray(at));
				return out;
			}
			const next = buf[at + 1];
			if (next === 0x5d /* ] */) {
				const end = findOscEnd(buf, at + 2);
				if (end === -1) {
					if (buf.length - at > MAX_SEQ) {
						i = at + 2; // not a real OSC we can use; leave it in the data
						continue;
					}
					flushData(at);
					this.held = Buffer.from(buf.subarray(at));
					return out;
				}
				const body = buf.subarray(at + 2, end.bodyEnd).toString("utf8");
				const ev = parseOsc(body);
				if (ev) {
					flushData(at);
					out.push(ev);
					plain = end.next;
				}
				i = end.next;
				continue;
			}
			if (next === 0x5b /* [ */) {
				// CSI: parameters and intermediates, then a final byte in @-~
				let j = at + 2;
				while (j < buf.length && buf[j] >= 0x20 && buf[j] <= 0x3f) j++;
				if (j >= buf.length) {
					if (buf.length - at > MAX_SEQ) {
						i = at + 2;
						continue;
					}
					flushData(at);
					this.held = Buffer.from(buf.subarray(at));
					return out;
				}
				const seq = buf.subarray(at, j + 1).toString("latin1");
				const m = ALT.exec(seq);
				if (m) {
					flushData(at);
					out.push({ kind: "alt", on: m[1] === "h" });
					plain = j + 1;
				}
				i = j + 1;
				continue;
			}
			i = at + 1;
		}
		flushData(buf.length);
		return out;
	}
}

function findOscEnd(buf: Buffer, from: number): { bodyEnd: number; next: number } | -1 {
	for (let k = from; k < buf.length; k++) {
		if (buf[k] === BEL) return { bodyEnd: k, next: k + 1 };
		if (buf[k] === ESC) {
			if (k + 1 >= buf.length) return -1;
			if (buf[k + 1] === 0x5c /* \ */) return { bodyEnd: k, next: k + 2 };
		}
	}
	return -1;
}

function parseOsc(body: string): ScanEvent | undefined {
	if (body.startsWith("133;")) {
		const [mark, ...params] = body.slice(4).split(";");
		const kv = new Map<string, string>();
		let first: string | undefined;
		for (const p of params) {
			const eq = p.indexOf("=");
			if (eq === -1) first ??= p;
			else kv.set(p.slice(0, eq), p.slice(eq + 1));
		}
		switch (mark) {
			case "A":
			case "B":
				return { kind: "prompt", mark };
			case "C": {
				const url = kv.get("cmdline_url");
				const plain = kv.get("cmdline");
				return { kind: "start", cmdline: url !== undefined ? decodeUrl(url) : plain !== undefined ? unquote(plain) : undefined };
			}
			case "D": {
				const n = first !== undefined && /^-?\d+$/.test(first) ? Number(first) : null;
				const err = kv.get("err");
				return { kind: "end", status: n, ...(err !== undefined ? { err } : {}) };
			}
			default:
				return undefined; // N, P, L, I…: nothing we need
		}
	}
	if (body.startsWith("7;")) {
		const m = /^7;file:\/\/([^/]*)(\/.*)?$/.exec(body);
		if (m) return { kind: "host", host: m[1], path: decodeUrl(m[2] ?? "/") };
	}
	return undefined;
}

function decodeUrl(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/** Undo printf %q quoting as far as needed to compare a command line ($'…', '…', \x). */
export function unquote(text: string): string {
	if (text.startsWith("$'") && text.endsWith("'")) {
		return text
			.slice(2, -1)
			.replace(/\\n/g, "\n")
			.replace(/\\t/g, "\t")
			.replace(/\\'/g, "'")
			.replace(/\\\\/g, "\\");
	}
	if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
	return text.replace(/\\(.)/g, "$1");
}

/** Compare what was typed with what the shell reports it ran. */
export function sameCommand(typed: string, reported: string | undefined): boolean {
	if (reported === undefined) return false;
	const norm = (s: string) => s.replace(/\s+/g, " ").trim();
	return norm(typed) === norm(reported);
}

// ---------------------------------------------------------------- tracker

/** A command the shell started (a C mark), until its D mark. */
export interface Frame {
	cmdline?: string;
	/** Host of the prompt it was typed at. */
	host?: string;
	/** A nested shell came up inside it (ssh, a sub-shell): its prompts are "at a prompt" too. */
	login: boolean;
	/** Host of the nested shell's prompt, once seen. */
	innerHost?: string;
	/** Inside a full-screen program (alternate screen). */
	alt: boolean;
	/** Free slot for the owner (the process this frame feeds). */
	tag?: unknown;
}

/** What a tracker needs to carry on after a restart (frames without their tags). */
export interface TrackerState {
	stack: Omit<Frame, "tag">[];
	atPrompt: boolean;
	host?: string;
	baseHost?: string;
	/** Folder of the latest prompt (OSC 7). */
	path?: string;
	typing?: boolean;
	input?: boolean;
	pendingEnd?: { status: number | null; err?: string };
}

/** Text at a prompt this soon after its B mark is the prompt's own drawing (a right prompt), not typing. */
const PROMPT_SETTLE_MS = 300;

export interface TrackerHooks {
	/** A command started (not a login yet; that is only known when a nested prompt shows). */
	onStart?(frame: Frame): void;
	/** Output of a running command (not inside a full-screen program). */
	onOutput?(frame: Frame, bytes: Buffer): void;
	/** A command ended; status null when unknown (its shell went away without telling). */
	onEnd?(frame: Frame, status: number | null, err?: string): void;
	/** A running command turned out to be a shell of its own (ssh, fish…): a nested prompt showed. */
	onLogin?(frame: Frame): void;
	/** The shell is at a prompt (after A), local or nested. */
	onPrompt?(depth: number, host: string | undefined): void;
	/** Bytes at a prompt that nobody announced: someone is typing there. */
	onTyping?(): void;
}

/**
 * Follows one shell: a stack of running commands (with logins: ssh and nested shells, whose own
 * commands stack on top), whether it sits at a prompt, and whether someone typed at that prompt.
 */
export class ShellTracker {
	readonly stack: Frame[] = [];
	/** At a prompt (local or nested) with no command running above it. */
	atPrompt = false;
	/** Something was typed at the current prompt that we did not type ourselves. */
	typing = false;
	/** Past the B mark: the prompt is drawn, what follows is the command line being edited. */
	private input = false;
	/** When the B mark came. */
	private inputAt = 0;
	/**
	 * A D mark waits for the next prompt to say whose it is: back at the remote prompt it ends the
	 * remote command; back at the local prompt it was ssh's own end (the connection dropped).
	 */
	private pendingEnd?: { status: number | null; err?: string };
	/** Host of the latest prompt (OSC 7). */
	host?: string;
	/** Folder of the latest prompt (OSC 7). */
	path?: string;
	/** Host of the first prompt: the shell's own machine. */
	baseHost?: string;
	/** Inside a full-screen program at the top of the stack. */
	get alt(): boolean {
		return this.stack.at(-1)?.alt ?? false;
	}
	/** Bytes at the prompt within this window after own() are ours (the echo of what we typed). */
	private ownUntil = 0;
	private readonly scanner = new OscScanner();
	private readonly hooks: TrackerHooks;
	private readonly now: () => number;

	constructor(hooks: TrackerHooks = {}, now: () => number = Date.now) {
		this.hooks = hooks;
		this.now = now;
	}

	snapshot(): TrackerState {
		return {
			stack: this.stack.map(({ tag: _tag, ...f }) => ({ ...f })),
			atPrompt: this.atPrompt,
			host: this.host,
			baseHost: this.baseHost,
			path: this.path,
			typing: this.typing,
			input: this.input,
			...(this.pendingEnd ? { pendingEnd: { ...this.pendingEnd } } : {}),
		};
	}

	/** A tracker that carries on from a snapshot (feed it the bytes recorded since). */
	static restore(state: TrackerState, hooks: TrackerHooks = {}, now?: () => number): ShellTracker {
		const t = new ShellTracker(hooks, now);
		t.stack.push(...state.stack.map((f) => ({ ...f })));
		t.atPrompt = state.atPrompt;
		t.host = state.host;
		t.baseHost = state.baseHost;
		t.path = state.path;
		t.typing = !!state.typing;
		t.input = !!state.input;
		if (state.pendingEnd) t.pendingEnd = { ...state.pendingEnd };
		return t;
	}

	/** We are about to type into the shell: the echo that follows is not the user typing. */
	own(ms = 1500): void {
		this.ownUntil = this.now() + ms;
	}

	/** Ready for a command from us: at a prompt, nothing typed there, not in a full-screen program. */
	get idle(): boolean {
		return this.atPrompt && !this.typing;
	}

	/** Commands running (not counting logins that sit at their prompt). */
	get busy(): boolean {
		return !this.atPrompt;
	}

	feed(chunk: Buffer): void {
		for (const ev of this.scanner.feed(chunk)) this.handle(ev);
	}

	private handle(ev: ScanEvent): void {
		switch (ev.kind) {
			case "host":
				this.host = ev.host;
				this.path = ev.path;
				this.baseHost ??= ev.host;
				return;
			case "prompt":
				if (ev.mark === "A") this.prompt();
				else if (this.atPrompt) {
					this.input = true; // B: the prompt is drawn, input starts here
					this.inputAt = this.now();
				}
				return;
			case "start": {
				this.settle();
				this.ownUntil = 0; // what we typed has been taken; later text at a prompt is someone else's
				this.atPrompt = false;
				this.typing = false;
				this.input = false;
				const frame: Frame = { cmdline: ev.cmdline, host: this.host, login: false, alt: false };
				this.stack.push(frame);
				this.hooks.onStart?.(frame);
				return;
			}
			case "end": {
				this.settle();
				if (this.stack.length) this.pendingEnd = { status: ev.status, ...(ev.err !== undefined ? { err: ev.err } : {}) };
				return;
			}
			case "alt": {
				const top = this.stack.at(-1);
				if (top && !this.atPrompt) top.alt = ev.on;
				return;
			}
			case "data": {
				if (this.atPrompt) {
					const now = this.now();
					if (this.input && now > this.ownUntil && now - this.inputAt > PROMPT_SETTLE_MS && hasText(ev.bytes)) {
						if (!this.typing) {
							this.typing = true;
							this.hooks.onTyping?.();
						}
					}
					return;
				}
				if (this.pendingEnd) return; // after a D, before the next prompt: the shell's own drawing
				const top = this.stack.at(-1);
				if (top && !top.alt) this.hooks.onOutput?.(top, ev.bytes);
				return;
			}
		}
	}

	/** The shell went away (its pane closed): every command still on the stack ends, status unknown. */
	close(): void {
		this.settle();
		while (this.stack.length) this.hooks.onEnd?.(this.stack.pop() as Frame, null);
		this.atPrompt = false;
	}

	/** A D mark with no prompt after it (another C, or the end): it ends the top command. */
	private settle(): void {
		const end = this.pendingEnd;
		if (!end) return;
		this.pendingEnd = undefined;
		const frame = this.stack.pop();
		if (frame) this.hooks.onEnd?.(frame, end.status, end.err);
	}

	/**
	 * The level a prompt on `host` belongs to: the index of the topmost login whose nested shell
	 * runs there, -1 for the shell's own level, or undefined when the host says nothing.
	 */
	private levelOf(host: string | undefined): number | undefined {
		if (host === undefined) return undefined;
		for (let k = this.stack.length - 1; k >= 0; k--) {
			const f = this.stack[k];
			if (f.login && (f.innerHost ?? host) === host) return k;
		}
		return host === this.baseHost || this.baseHost === undefined ? -1 : undefined;
	}

	/** An A mark: decide which shell this prompt belongs to. */
	private prompt(): void {
		const host = this.host;
		const end = this.pendingEnd;
		this.pendingEnd = undefined;
		const top = this.stack.at(-1);
		if (end) {
			// Ends what ran above the prompt's level; the D belongs to the lowest of those.
			const level = this.levelOf(host);
			const keep = level === undefined ? this.stack.length - 1 : level + 1;
			const gone = this.stack.splice(Math.max(0, keep));
			for (let k = gone.length - 1; k >= 0; k--) {
				this.hooks.onEnd?.(gone[k], k === 0 ? end.status : null, k === 0 ? end.err : undefined);
			}
		} else if (top && !this.atPrompt && !top.login) {
			// A prompt while a command runs and no D came: the command is a shell of its own.
			top.login = true;
			top.innerHost = host;
			top.alt = false;
			this.hooks.onLogin?.(top);
		} else if (top) {
			// Back at a prompt with no D (a dropped connection without one): drop what ended.
			const level = this.levelOf(host);
			if (level !== undefined) {
				const gone = this.stack.splice(level + 1);
				for (let k = gone.length - 1; k >= 0; k--) this.hooks.onEnd?.(gone[k], null);
			}
		}
		this.atPrompt = true;
		this.typing = false;
		this.input = false;
		this.hooks.onPrompt?.(this.stack.length, host);
	}
}

/** Printable text, not just control bytes and escape sequences (a prompt repaint is not typing). */
function hasText(bytes: Buffer): boolean {
	const s = bytes.toString("utf8").replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g, "");
	return /[^\s\x00-\x1f\x7f]/.test(s);
}
