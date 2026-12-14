/**
 * Which sessions are open in which pi, kept in a directory shared by every pi that uses the same
 * agent dir: one file per process, `<host>-<pid>.json`, holding the session file it has open.
 * Pure: no pi imports, so it can be unit-tested with plain `node --test`.
 *
 * A process rewrites its file every heartbeat. Whether another one is still running is judged
 * from that file's mtime against the mtime of a probe file written into the same directory just
 * before: both come from the same clock (the file server's, on NFS), so a node whose own clock
 * is off cannot fool it. PIDs are only compared on the host that issued them, since cluster
 * nodes reuse each other's PIDs. On the same host a record also names its process's start time
 * (Linux /proc); while that process exists with that start time it is running, beating or not,
 * so a pi stopped with Ctrl+Z or a machine waking from sleep keeps its sessions protected.
 */
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export interface OpenEntry {
	v: 1;
	host: string;
	pid: number;
	/** The session file the process has open, as pi names it. */
	sessionFile: string;
	cwd: string;
	/** When the process started, ISO 8601. */
	startedAt: string;
	/** Heartbeat counter; each rewrite adds one. */
	beat: number;
	zellij?: { session: string; pane?: string };
	/** The process's start time in clock ticks since boot (field 22 of /proc/<pid>/stat), where there is one. */
	procStart?: string;
}

export interface Self {
	host: string;
	pid: number;
}

export type Verdict = "running" | "idle" | "remove";

export const DEFAULT_HEARTBEAT_MS = 20_000;
/** An entry (or a leftover temp file) unchanged for this long is removed by whoever sees it. */
export const CLEANUP_MS = 86_400_000;

export function heartbeatMs(env: NodeJS.ProcessEnv): number {
	const n = Number(env.PI_OPEN_SESSIONS_HEARTBEAT_MS);
	return Number.isSafeInteger(n) && n > 0 ? n : DEFAULT_HEARTBEAT_MS;
}

/** How old a heartbeat may be and still count as running. */
export function freshMs(heartbeat: number): number {
	return Math.round(heartbeat * 4.5);
}

export function entryFileName(self: Self): string {
	return `${self.host.replace(/[^A-Za-z0-9._-]/g, "_")}-${self.pid}.json`;
}

export function parseEntry(text: string): OpenEntry | undefined {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
	const d = data as Record<string, unknown>;
	if (d.v !== 1) return undefined;
	for (const key of ["host", "sessionFile", "cwd", "startedAt"]) if (typeof d[key] !== "string") return undefined;
	if (!Number.isSafeInteger(d.pid) || (d.pid as number) <= 0 || !Number.isSafeInteger(d.beat)) return undefined;
	const out: OpenEntry = {
		v: 1,
		host: d.host as string,
		pid: d.pid as number,
		sessionFile: d.sessionFile as string,
		cwd: d.cwd as string,
		startedAt: d.startedAt as string,
		beat: d.beat as number,
	};
	if (typeof d.procStart === "string") out.procStart = d.procStart;
	const z = d.zellij as Record<string, unknown> | undefined;
	if (z && typeof z === "object" && typeof z.session === "string") {
		out.zellij = { session: z.session, ...(typeof z.pane === "string" ? { pane: z.pane } : {}) };
	}
	return out;
}

/**
 * What to make of one entry. `mtimeMs` is the entry file's mtime, `nowMs` the probe's; their
 * difference may be negative when the entry's writer runs ahead. `startOf` gives a local
 * process's start time, undefined where it cannot be read.
 */
export function judge(
	entry: OpenEntry | undefined,
	mtimeMs: number,
	nowMs: number,
	self: Self,
	fresh: number,
	isAlive: (pid: number) => boolean,
	startOf: (pid: number) => string | undefined = () => undefined,
): Verdict {
	const age = nowMs - mtimeMs;
	if (!entry) return age > CLEANUP_MS ? "remove" : "idle";
	const sameHost = entry.host === self.host;
	if (sameHost && entry.pid === self.pid) return "idle";
	if (sameHost && !isAlive(entry.pid)) return "remove";
	if (sameHost && entry.procStart !== undefined) {
		const start = startOf(entry.pid);
		if (start !== undefined) return start === entry.procStart ? "running" : "remove";
	}
	if (age > CLEANUP_MS) return "remove";
	return age <= fresh ? "running" : "idle";
}

export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** A local process's start time (field 22 of /proc/<pid>/stat); undefined without /proc or such a process. */
export function procStartOf(pid: number): string | undefined {
	let stat: string;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	} catch {
		return undefined;
	}
	// The command name (field 2) is in parentheses and may hold spaces and parentheses itself.
	const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	const start = fields[19]; // field 22; fields[0] is field 3
	return start && /^\d+$/.test(start) ? start : undefined;
}

/** A session file's path for comparison: symlinks resolved, also for a file not written yet. */
export function sessionKey(path: string): string {
	try {
		return realpathSync(path);
	} catch {}
	try {
		return join(realpathSync(dirname(path)), basename(path));
	} catch {}
	return resolve(path);
}

export function findRunning(running: readonly OpenEntry[], sessionFile: string): OpenEntry | undefined {
	const key = sessionKey(sessionFile);
	return running.find((e) => sessionKey(e.sessionFile) === key);
}

/** Where an entry's process runs, for the user: "pid 42 on node07 (zellij session main, pane 3), in /w". */
export function describeWhere(entry: OpenEntry, selfHost: string): string {
	const host = entry.host !== selfHost ? ` on ${entry.host}` : "";
	const z = entry.zellij;
	const zellij = z ? ` (zellij session ${z.session}${z.pane ? `, pane ${z.pane}` : ""})` : "";
	return `pid ${entry.pid}${host}${zellij}, in ${entry.cwd}`;
}

let tmpSeq = 0;
let probeSeq = 0;

/** A probe file name of its own for each scan, so overlapping scans of one process cannot remove each other's. */
export function probeName(self: Self): string {
	return `.probe-${entryFileName(self)}.${++probeSeq}`;
}

/** Write an entry under its own name: a temp file first, then a rename, so readers never see half of it. */
export async function writeEntry(dir: string, entry: OpenEntry): Promise<void> {
	await mkdir(dir, { recursive: true });
	const name = entryFileName(entry);
	const tmp = join(dir, `.${name}.${process.pid}.${++tmpSeq}.tmp`);
	try {
		await writeFile(tmp, `${JSON.stringify(entry)}\n`);
		await rename(tmp, join(dir, name));
	} catch (err) {
		await rm(tmp, { force: true }).catch(() => {});
		throw err;
	}
}

export async function removeEntry(dir: string, self: Self): Promise<void> {
	await rm(join(dir, entryFileName(self)), { force: true });
}

/** The entries of other processes that are running now. Removes entries that are clearly dead. */
export async function scanRunning(
	dir: string,
	self: Self,
	fresh: number,
	isAlive: (pid: number) => boolean = pidAlive,
	startOf: (pid: number) => string | undefined = procStartOf,
): Promise<OpenEntry[]> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const probe = join(dir, probeName(self));
	await writeFile(probe, String(Date.now()));
	let nowMs: number;
	try {
		nowMs = (await stat(probe)).mtimeMs;
	} finally {
		await rm(probe, { force: true }).catch(() => {});
	}

	const verdicts = await Promise.all(
		names.map(async (name): Promise<OpenEntry | undefined> => {
			const file = join(dir, name);
			// Temp files and probes left behind by a process that died halfway are removed a day later.
			const isLeftover = name.startsWith(".") && (name.endsWith(".tmp") || name.startsWith(".probe-"));
			if (!isLeftover && (name.startsWith(".") || !name.endsWith(".json"))) return undefined;
			try {
				const { mtimeMs } = await stat(file);
				if (isLeftover) {
					if (nowMs - mtimeMs > CLEANUP_MS) await rm(file, { force: true });
					return undefined;
				}
				const entry = parseEntry(await readFile(file, "utf8"));
				const verdict = judge(entry, mtimeMs, nowMs, self, fresh, isAlive, startOf);
				if (verdict === "remove") await rm(file, { force: true });
				return verdict === "running" ? entry : undefined;
			} catch {
				return undefined; // gone in the meantime, or unreadable: next scan
			}
		}),
	);
	return verdicts.filter((e): e is OpenEntry => e !== undefined);
}

/** `p`'s value, or undefined when it takes longer than `ms`. A rejection passes through. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
	return new Promise((ok, fail) => {
		const timer = setTimeout(() => ok(undefined), ms);
		p.then(
			(v) => {
				clearTimeout(timer);
				ok(v);
			},
			(err) => {
				clearTimeout(timer);
				fail(err);
			},
		);
	});
}
