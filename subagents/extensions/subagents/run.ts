/** Running a child pi: spawn, progress events, abort and kill, the ephemeral session root. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { applyEvent, capText, emptyProgress, LineSplitter, type Progress } from "./core.ts";

/** How to start pi again: the same runtime and script, or the same single binary. */
export function piInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	const bunVirtual = !!script && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
	if (script && !bunVirtual && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
	if (!/^(node|bun)(\.exe)?$/i.test(process.execPath.split(/[\\/]/).pop() ?? "")) return { command: process.execPath, args };
	return { command: "pi", args };
}

export function killGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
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

export function processState(): ProcessState {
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

export function ephemeralRootFor(base: string): string {
	const st = processState();
	st.ephemeralRoot ??= mkdtempSync(join(tmpdir(), "pi-subagents-"));
	return join(st.ephemeralRoot, base);
}

/** Resolves once every process has exited; what is left after graceMs gets SIGKILL. */
export function waitOrKill(procs: ChildProcess[], graceMs: number): Promise<void> {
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

export interface ProgressPump {
	push(chunk: Buffer): void;
	end(): void;
}

export function progressPump(progress: Progress, onUpdate?: (p: Progress) => void): ProgressPump {
	const lines = new LineSplitter((line) => {
		if (applyEvent(progress, line)) onUpdate?.(progress);
	});
	const decoder = new StringDecoder("utf8");
	return {
		push(chunk) {
			lines.push(decoder.write(chunk));
		},
		end() {
			lines.push(decoder.end());
			lines.end();
		},
	};
}

export interface ChildRunOptions {
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	graceMs: number;
	stderrKeep: number;
	signal?: AbortSignal;
	live: Set<ChildProcess>;
	onProgress?: (progress: Progress) => void;
}

export interface ChildRunOutcome {
	progress: Progress;
	finalText: string;
	stderr: string;
	aborted: boolean;
	outcome: { code: number | null; signal: NodeJS.Signals | null; error?: Error };
}

export async function spawnChild(o: ChildRunOptions): Promise<ChildRunOutcome> {
	const progress = emptyProgress();
	let stderr = "";
	let aborted = false;
	const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((done) => {
		const inv = piInvocation(o.args);
		let proc: ChildProcess;
		try {
			proc = spawn(inv.command, inv.args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
		} catch (e) {
			done({ code: null, signal: null, error: e instanceof Error ? e : new Error(String(e)) });
			return;
		}
		o.live.add(proc);
		const pid = proc.pid;
		if (pid !== undefined) processState().livePids.add(pid);
		let killTimer: NodeJS.Timeout | undefined;
		const onAbort = () => {
			aborted = true;
			killGroup(proc, "SIGTERM");
			killTimer = setTimeout(() => killGroup(proc, "SIGKILL"), o.graceMs);
			killTimer.unref?.();
		};
		const lines = new LineSplitter((line) => {
			if (applyEvent(progress, line)) o.onProgress?.(progress);
		});
		proc.stdout?.setEncoding("utf8");
		proc.stdout?.on("data", (d: string) => lines.push(d));
		proc.stderr?.setEncoding("utf8");
		proc.stderr?.on("data", (d: string) => {
			stderr = (stderr + d).slice(-o.stderrKeep);
		});
		let settled = false;
		const finish = (r: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => {
			if (settled) return;
			settled = true;
			lines.end();
			o.live.delete(proc);
			if (pid !== undefined) processState().livePids.delete(pid);
			if (killTimer) clearTimeout(killTimer);
			o.signal?.removeEventListener("abort", onAbort);
			done(r);
		};
		proc.on("error", (error) => finish({ code: null, signal: null, error }));
		proc.on("close", (code, sig) => finish({ code, signal: sig }));
		if (o.signal?.aborted) onAbort();
		else o.signal?.addEventListener("abort", onAbort, { once: true });
	});
	return { progress, finalText: progress.finalText, stderr, aborted, outcome };
}
