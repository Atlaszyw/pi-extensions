/**
 * The mailbox file layer for the intercom extension: the shared root directory, the
 * per-folder secret, session registrations, and inbox message files.
 *
 * Plain node (fs/promises, crypto, os) so `node --test` runs it without pi.
 *
 * Two rules keep this safe on NFS:
 *   - every file is written under a temporary name in the same directory, fsynced,
 *     closed, then renamed into place, so a reader never sees a half-written file;
 *   - readers open files by exact name (close-to-open consistency) and never trust a
 *     cached directory listing for content.
 */

import { randomBytes } from "node:crypto";
import {
	link,
	open,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rmdir,
	stat,
	unlink,
} from "node:fs/promises";
import { join } from "node:path";

export interface Registration {
	v: 1;
	id: string;
	name?: string;
	cwd: string;
	host: string;
	pid: number;
	job?: string;
	queue?: string;
	mode: "interactive" | "print";
	status: "idle" | "busy" | "exited";
	model?: string;
	startedAt: string;
	beat: number;
	owner: string;
	/** Takeover generation: a session start that takes the registration over bumps it. */
	gen?: number;
	/** Groups this session has joined (normalized names). */
	groups?: string[];
	/** Capabilities this session advertises (for example that it answers the user chat window). */
	caps?: string[];
	/** This session took over that one after a /new (written by this session). */
	predecessor?: Link;
	/** That session took this one over after a /new (written by the same pi process). */
	successor?: Link;
	tcp: { port: number; addrs: string[] } | null;
}

/** A takeover: the other session's id and the roster rev seen when it happened. */
export interface Link {
	id: string;
	rev: number;
}

export interface Message {
	v: 1;
	id: string;
	kind: "send" | "ask" | "reply" | "control";
	from: { id: string; name?: string; host: string; job?: string };
	to: string;
	text: string;
	replyTo?: string;
	sentAt: string;
	/** "user" marks a message the human typed in the chat window. */
	origin?: "user";
	audience?: "all" | "group" | "direct";
	group?: string;
	groupKey?: string;
	mentions?: string[];
	/** control only: what the group leader asks of this session. */
	op?: "rename" | "new";
	/** control "rename" only: the new name. */
	name?: string;
}

export const LIMITS = {
	/** Message body ceiling; longer text must go into a project file plus a path. */
	textBytes: 65536,
	/** A `.tmp-*` file older than this is a sender that was killed mid-write. */
	tmpMaxAgeMs: 600000,
	/** Messages in the inbox of a session that is gone are kept this long. */
	inboxKeepMs: 604800000,
} as const;

/**
 * Filesystem types that cannot be shared between nodes. Anything else (nfs, nfs4,
 * lustre, gpfs, beegfs, cifs, fuse.sshfs, …) is treated as possibly shared, so a cluster
 * with a non-NFS project filesystem does not get a false "other nodes cannot see this".
 */
export const LOCAL_FS_TYPES: ReadonlySet<string> = new Set([
	"ext2",
	"ext3",
	"ext4",
	"xfs",
	"btrfs",
	"tmpfs",
	"ramfs",
	"overlay",
	"zfs",
	"f2fs",
]);

export type RootResult =
	| { ok: true; root: string; localFs?: { fsType: string; mount: string } }
	| { ok: false; reason: string };

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MSG_SUFFIX = ".json";
const CLAIMED_PREFIX = ".claimed-";
const BAD_PREFIX = ".bad-";
const TMP_PREFIX = ".tmp-";

// ------------------------------------------------------------------ paths

export function rootDir(cwd: string, env: NodeJS.ProcessEnv): string {
	const configured = env.PI_INTERCOM_DIR?.trim();
	if (configured) {
		return configured.startsWith("/") ? configured : join(cwd, configured);
	}
	return join(cwd, ".pi", "intercom");
}

export function safeId(id: string): string {
	const cleaned = id.replace(/[^A-Za-z0-9._-]/g, "_");
	return cleaned === "." || cleaned === ".." || cleaned === "" ? "_" : cleaned;
}

const sessionsDir = (root: string) => join(root, "sessions");
const inboxRoot = (root: string) => join(root, "inbox");
const inboxDir = (root: string, id: string) => join(inboxRoot(root), safeId(id));
const registrationPath = (root: string, id: string) => join(sessionsDir(root), `${safeId(id)}${MSG_SUFFIX}`);
const messagePath = (root: string, id: string, msgId: string) => join(inboxDir(root, id), `${safeId(msgId)}${MSG_SUFFIX}`);
const claimedPath = (root: string, id: string, msgId: string, owner: string) =>
	join(inboxDir(root, id), `${CLAIMED_PREFIX}${owner}-${safeId(msgId)}`);
const badPath = (root: string, id: string, msgId: string) => join(inboxDir(root, id), `${BAD_PREFIX}${safeId(msgId)}`);

function errno(error: unknown): string | undefined {
	return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

// ------------------------------------------------------------------ root

/** Mount table lookup: longest matching mount point, decoded, local filesystems only. */
export function detectLocalFs(realPath: string, mountsText: string): { fsType: string; mount: string } | undefined {
	let best: { fsType: string; mount: string } | undefined;
	for (const line of mountsText.split("\n")) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 3) continue;
		const mount = parts[1]!.replace(/\\([0-7]{3})/g, (_: string, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
		const fsType = parts[2]!;
		const inside = realPath === mount || realPath.startsWith(mount.endsWith("/") ? mount : `${mount}/`);
		if (!inside) continue;
		// The last entry for the same mount point wins: a later overmount hides the earlier one.
		if (best === undefined || mount.length >= best.mount.length) best = { fsType, mount };
	}
	return best && LOCAL_FS_TYPES.has(best.fsType) ? best : undefined;
}

export async function openRoot(cwd: string, env: NodeJS.ProcessEnv): Promise<RootResult> {
	const root = rootDir(cwd, env);
	const custom = Boolean(env.PI_INTERCOM_DIR?.trim());

	const cwdStat = await stat(cwd).catch(() => undefined);
	if (!cwdStat?.isDirectory()) return { ok: false, reason: `the project folder ${cwd} does not exist` };

	try {
		if (custom) {
			await mkdir(root, { recursive: true, mode: DIR_MODE });
		} else {
			// Only `.pi` is ours to create; the project folder itself must already exist.
			await mkdir(join(cwd, ".pi"), { mode: DIR_MODE }).catch((error: unknown) => {
				if (errno(error) !== "EEXIST") throw error;
			});
			await mkdir(root, { mode: DIR_MODE }).catch((error: unknown) => {
				if (errno(error) !== "EEXIST") throw error;
			});
		}
	} catch (error) {
		return { ok: false, reason: `cannot create ${root}: ${String(error)}` };
	}

	const st = await stat(root).catch(() => undefined);
	if (!st?.isDirectory()) return { ok: false, reason: `${root} is not a directory` };
	const uid = typeof process.getuid === "function" ? process.getuid() : st.uid;
	if (st.uid !== uid) return { ok: false, reason: `${root} belongs to another user` };
	if ((st.mode & 0o022) !== 0) {
		return { ok: false, reason: `${root} is writable by other users (mode ${(st.mode & 0o777).toString(8)})` };
	}

	for (const dir of [sessionsDir(root), inboxRoot(root)]) {
		await mkdir(dir, { mode: DIR_MODE }).catch((error: unknown) => {
			if (errno(error) !== "EEXIST") throw error;
		});
	}

	const gitignore = join(root, ".gitignore");
	const hasGitignore = await stat(gitignore).then(() => true, () => false);
	if (!hasGitignore) await writeFileAtomic(root, `${TMP_PREFIX}gitignore-${randomBytes(4).toString("hex")}`, ".gitignore", "*\n");

	let localFs: { fsType: string; mount: string } | undefined;
	try {
		const real = await realpath(root);
		const mountsText = await readFile("/proc/mounts", "utf8");
		localFs = detectLocalFs(real, mountsText);
	} catch {
		localFs = undefined;
	}

	return { ok: true, root, ...(localFs ? { localFs } : {}) };
}

// ------------------------------------------------------------------ writes

export async function writeFileAtomic(dir: string, tmpName: string, finalName: string, data: string): Promise<void> {
	const tmp = join(dir, tmpName);
	const fh = await open(tmp, "w", FILE_MODE);
	try {
		await fh.writeFile(data, "utf8");
		await fh.sync();
	} finally {
		await fh.close();
	}
	try {
		await rename(tmp, join(dir, finalName));
	} catch (error) {
		await unlink(tmp).catch(() => {});
		throw error;
	}
}

async function ensureDir(dir: string): Promise<void> {
	await mkdir(dir, { recursive: true, mode: DIR_MODE });
}

// ------------------------------------------------------------------ secret

async function readSecretFile(path: string): Promise<Buffer | undefined> {
	try {
		const hex = (await readFile(path, "utf8")).trim();
		if (!/^[0-9a-fA-F]{64}$/.test(hex)) return undefined;
		return Buffer.from(hex, "hex");
	} catch {
		return undefined;
	}
}

/**
 * The folder secret shared by every session, created atomically with link() so two
 * nodes racing on first use agree on one value (design §1).
 */
export async function loadSecret(root: string): Promise<Buffer> {
	const path = join(root, "secret");
	const existing = await readSecretFile(path);
	if (existing) return existing;

	const tmp = join(root, `.secret-${randomBytes(8).toString("hex")}`);
	const fh = await open(tmp, "w", FILE_MODE);
	try {
		await fh.writeFile(`${randomBytes(32).toString("hex")}\n`, "utf8");
		await fh.sync();
	} finally {
		await fh.close();
	}
	try {
		await link(tmp, path);
	} catch (error) {
		if (errno(error) !== "EEXIST") {
			await unlink(tmp).catch(() => {});
			throw error;
		}
	} finally {
		await unlink(tmp).catch(() => {});
	}

	const created = await readSecretFile(path);
	if (!created) throw new Error(`the intercom secret in ${root} is unreadable or corrupt`);
	return created;
}

// ------------------------------------------------------------------ registration

export function newOwner(): string {
	return randomBytes(8).toString("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
	return value === undefined || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function isLink(value: unknown): value is Link {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		value.id.length > 0 &&
		typeof value.rev === "number" &&
		Number.isSafeInteger(value.rev) &&
		value.rev >= 0
	);
}

export function validateRegistration(x: unknown): Registration | undefined {
	if (!isRecord(x)) return undefined;
	if (x.v !== 1) return undefined;
	if (typeof x.id !== "string" || x.id.length === 0) return undefined;
	if (typeof x.cwd !== "string" || typeof x.host !== "string") return undefined;
	if (typeof x.pid !== "number" || typeof x.beat !== "number") return undefined;
	if (typeof x.startedAt !== "string" || typeof x.owner !== "string") return undefined;
	if (x.mode !== "interactive" && x.mode !== "print") return undefined;
	if (x.status !== "idle" && x.status !== "busy" && x.status !== "exited") return undefined;
	if (!optionalString(x.name) || !optionalString(x.job) || !optionalString(x.queue) || !optionalString(x.model)) return undefined;
	if (x.tcp !== null) {
		if (!isRecord(x.tcp)) return undefined;
		if (typeof x.tcp.port !== "number") return undefined;
		if (!Array.isArray(x.tcp.addrs) || !x.tcp.addrs.every((a) => typeof a === "string")) return undefined;
	}
	const out: Record<string, unknown> = { ...x };
	if (x.groups !== undefined && !isStringArray(x.groups)) delete out.groups;
	if (x.caps !== undefined && !isStringArray(x.caps)) delete out.caps;
	if (x.predecessor !== undefined && !isLink(x.predecessor)) delete out.predecessor;
	if (x.successor !== undefined && !isLink(x.successor)) delete out.successor;
	return out as unknown as Registration;
}

export function validateMessage(x: unknown): Message | undefined {
	if (!isRecord(x)) return undefined;
	if (x.v !== 1) return undefined;
	if (typeof x.id !== "string" || x.id.length === 0) return undefined;
	if (x.kind !== "send" && x.kind !== "ask" && x.kind !== "reply" && x.kind !== "control") return undefined;
	if (x.kind === "control") {
		if (x.op !== "rename" && x.op !== "new") return undefined;
		if (x.op === "rename" && (typeof x.name !== "string" || x.name.length === 0)) return undefined;
	}
	if (!isRecord(x.from)) return undefined;
	if (typeof x.from.id !== "string" || typeof x.from.host !== "string") return undefined;
	if (!optionalString(x.from.name) || !optionalString(x.from.job)) return undefined;
	if (typeof x.to !== "string" || typeof x.text !== "string") return undefined;
	if (!optionalString(x.replyTo) || typeof x.sentAt !== "string") return undefined;
	const out: Record<string, unknown> = { ...x };
	if (x.origin !== undefined && x.origin !== "user") delete out.origin;
	if (x.audience !== undefined && x.audience !== "all" && x.audience !== "group" && x.audience !== "direct") delete out.audience;
	if (!optionalString(x.group)) delete out.group;
	if (!optionalString(x.groupKey)) delete out.groupKey;
	if (x.mentions !== undefined && !isStringArray(x.mentions)) delete out.mentions;
	if (x.kind !== "control") {
		delete out.op;
		delete out.name;
	} else if (x.op !== "rename") {
		delete out.name;
	}
	return out as unknown as Message;
}

export async function writeRegistration(root: string, reg: Registration): Promise<void> {
	await ensureDir(sessionsDir(root));
	const id = safeId(reg.id);
	await writeFileAtomic(sessionsDir(root), `${TMP_PREFIX}${id}-${randomBytes(4).toString("hex")}`, `${id}${MSG_SUFFIX}`, `${JSON.stringify(reg, null, 2)}\n`);
}

export async function readRegistration(
	root: string,
	id: string,
): Promise<{ reg: Registration; mtimeMs: number } | "missing" | "invalid"> {
	let fh;
	try {
		fh = await open(registrationPath(root, id), "r");
	} catch (error) {
		if (errno(error) === "ENOENT") return "missing";
		throw error;
	}
	try {
		const st = await fh.stat();
		const raw = await fh.readFile("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return "invalid";
		}
		const reg = validateRegistration(parsed);
		return reg ? { reg, mtimeMs: st.mtimeMs } : "invalid";
	} finally {
		await fh.close();
	}
}

export async function listRegistrationIds(root: string): Promise<string[]> {
	const names = await readdir(sessionsDir(root)).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [] as string[];
		throw error;
	});
	return names
		.filter((n) => !n.startsWith(".") && n.endsWith(MSG_SUFFIX))
		.map((n) => n.slice(0, -MSG_SUFFIX.length));
}

export async function removeRegistration(root: string, id: string): Promise<void> {
	await unlink(registrationPath(root, id)).catch((error: unknown) => {
		if (errno(error) !== "ENOENT") throw error;
	});
}

// ------------------------------------------------------------------ messages

export async function writeMessage(root: string, msg: Message): Promise<void> {
	if (!validateMessage(msg)) throw new Error("cannot write an invalid intercom message");
	const bytes = Buffer.byteLength(msg.text, "utf8");
	if (bytes > LIMITS.textBytes) {
		throw new Error(
			`message text is ${bytes} bytes; the limit is ${LIMITS.textBytes} bytes (64 KiB). Write long text into a file in the project and send its path.`,
		);
	}
	const dir = inboxDir(root, msg.to);
	await ensureDir(dir);
	const msgId = safeId(msg.id);
	await writeFileAtomic(dir, `${TMP_PREFIX}${msgId}-${randomBytes(4).toString("hex")}`, `${msgId}${MSG_SUFFIX}`, `${JSON.stringify(msg)}\n`);
}

export async function listInbox(
	root: string,
	id: string,
): Promise<{ ready: string[]; claimed: { owner: string; msgId: string }[] }> {
	const names = await readdir(inboxDir(root, id)).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [] as string[];
		throw error;
	});
	const ready: string[] = [];
	const claimed: { owner: string; msgId: string }[] = [];
	for (const name of names.sort()) {
		if (name.startsWith(".")) {
			const match = /^\.claimed-([0-9a-f]{16})-(.+)$/.exec(name);
			if (match) claimed.push({ owner: match[1]!, msgId: match[2]! });
			continue;
		}
		if (name.endsWith(MSG_SUFFIX)) ready.push(name.slice(0, -MSG_SUFFIX.length));
	}
	return { ready, claimed };
}

/**
 * Take a ready message out of the inbox by renaming it to the owner's claim name, then
 * read it by exact name. Two readers racing for the same message cannot both win: the
 * loser's rename fails with ENOENT. A message that does not parse is parked as `.bad-*`
 * so it is reported once and never retried.
 */
export async function claimMessage(root: string, id: string, msgId: string, owner: string): Promise<Message | "gone" | "bad"> {
	const target = claimedPath(root, id, msgId, owner);
	try {
		await rename(messagePath(root, id, msgId), target);
	} catch (error) {
		if (errno(error) === "ENOENT") return "gone";
		throw error;
	}

	let raw: string;
	try {
		raw = await readFile(target, "utf8");
	} catch (error) {
		if (errno(error) === "ENOENT") return "gone";
		// A transient read error (ESTALE, EIO) must not strand the message under a claim name:
		// give it back its own name and let the caller retry on a later poll.
		await rename(target, messagePath(root, id, msgId)).catch(() => {});
		throw error;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		parsed = undefined;
	}
	const msg = validateMessage(parsed);
	if (msg) return msg;

	await rename(target, badPath(root, id, msgId)).catch(() => {});
	return "bad";
}

/**
 * Move every pending message (what listInbox lists as ready) from one session's inbox into
 * another's, by rename within the inbox root. Claimed and temporary files stay where they are.
 * Returns how many moved.
 */
export async function adoptInbox(root: string, fromId: string, toId: string): Promise<number> {
	const { ready } = await listInbox(root, fromId);
	if (ready.length === 0) return 0;
	await ensureDir(inboxDir(root, toId));
	let moved = 0;
	for (const msgId of ready) {
		try {
			await rename(messagePath(root, fromId, msgId), messagePath(root, toId, msgId));
			moved++;
		} catch (error) {
			// Claimed or cleaned up meanwhile.
			if (errno(error) !== "ENOENT") throw error;
		}
	}
	return moved;
}

export async function finishMessage(root: string, id: string, msgId: string, owner: string): Promise<void> {
	await unlink(claimedPath(root, id, msgId, owner)).catch((error: unknown) => {
		if (errno(error) !== "ENOENT") throw error;
	});
}

export async function unclaimMessage(root: string, id: string, msgId: string, claimOwner: string): Promise<void> {
	await rename(claimedPath(root, id, msgId, claimOwner), messagePath(root, id, msgId)).catch((error: unknown) => {
		if (errno(error) !== "ENOENT") throw error;
	});
}

export async function deleteMessage(root: string, id: string, msgId: string): Promise<boolean> {
	try {
		await unlink(messagePath(root, id, msgId));
		return true;
	} catch (error) {
		if (errno(error) === "ENOENT") return false;
		throw error;
	}
}

// ------------------------------------------------------------------ cleanup

export async function cleanupInbox(root: string, id: string, nowMs: number): Promise<void> {
	const dir = inboxDir(root, id);
	const names = await readdir(dir).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [] as string[];
		throw error;
	});
	for (const name of names) {
		// Half-written files are a killed sender's leftovers; undeliverable files are kept for
		// a while so a person can still read what arrived, then dropped with the session's mail.
		const maxAge = name.startsWith(TMP_PREFIX)
			? LIMITS.tmpMaxAgeMs
			: name.startsWith(BAD_PREFIX)
				? LIMITS.inboxKeepMs
				: undefined;
		if (maxAge === undefined) continue;
		const st = await stat(join(dir, name)).catch(() => undefined);
		if (!st) continue;
		if (nowMs - st.mtimeMs <= maxAge) continue;
		await unlink(join(dir, name)).catch(() => {});
	}
}

/** Drop a session that has not changed in 24 h; keep its unanswered mail for a week. */
export async function removeStaleSession(root: string, id: string, nowMs: number): Promise<void> {
	await removeRegistration(root, id);
	const dir = inboxDir(root, id);
	const names = await readdir(dir).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return undefined;
		throw error;
	});
	if (!names) return;

	// Undeliverable files would keep the directory from ever being removed.
	for (const name of names) {
		if (name.startsWith(BAD_PREFIX)) await unlink(join(dir, name)).catch(() => {});
	}

	const live = async () =>
		(await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith(".") && n.endsWith(MSG_SUFFIX));
	if ((await live()).length === 0) {
		await rmdir(dir).catch(() => {});
		return;
	}
	for (const name of await live()) {
		const st = await stat(join(dir, name)).catch(() => undefined);
		if (!st) continue;
		if (nowMs - st.mtimeMs <= LIMITS.inboxKeepMs) continue;
		await unlink(join(dir, name)).catch(() => {});
	}
	if ((await live()).length === 0) await rmdir(dir).catch(() => {});
}

// ------------------------------------------------------------------ misc

/**
 * Bound a write that may hang on a stuck NFS mount. The losing promise keeps its own
 * catch attached from the start, so a rejection that lands after the timeout is not an
 * unhandled rejection.
 */
export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
	p.catch(() => {});
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), ms);
	});
	try {
		return await Promise.race([p, timeout]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
