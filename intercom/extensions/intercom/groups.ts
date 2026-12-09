/**
 * Group storage for the intercom extension: `<root>/groups/<group>/<key>.json`, one file
 * per post, written once by its author and never modified.
 *
 * Plain node (fs/promises, crypto, path) so `node --test` runs it without pi. Writes use
 * the same tmp + fsync + rename path as the inbox, so a reader never sees a half-written
 * post; readers open files by exact name.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, rmdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

import { safeId, writeFileAtomic } from "./store.ts";
import type { Message } from "./store.ts";

export const GROUP_LIMITS = {
	/** Post body ceiling; longer text must go into a project file plus a path. */
	textBytes: 16384,
	/** Posts older than this are dropped. */
	keepMs: 604800000,
	/** A `.tmp-*` file older than this is an author that was killed mid-write. */
	tmpMaxAgeMs: 600000,
} as const;

export interface GroupMessage {
	v: 1;
	id: string;
	kind: "group";
	group: string;
	from: Message["from"];
	text: string;
	sentAt: string;
	/** "user" marks a post the human typed in the chat window. */
	origin?: "user";
	mentions?: string[];
}

const DIR_MODE = 0o700;
const MSG_SUFFIX = ".json";
const TMP_PREFIX = ".tmp-";
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function errno(error: unknown): string | undefined {
	return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
	return value === undefined || typeof value === "string";
}

const groupsRoot = (root: string) => join(root, "groups");
const groupDir = (root: string, group: string) => join(groupsRoot(root), group);

export function normalizeGroupName(input: string): { ok: true; name: string } | { ok: false; error: string } {
	const name = input.trim().replace(/^#/, "").trim().toLowerCase();
	if (NAME_RE.test(name)) return { ok: true, name };
	return {
		ok: false,
		error: `group name "${input}" is not valid: use 1-32 lowercase letters, digits, "-" or "_", starting with a letter or digit`,
	};
}

export function validateGroupMessage(x: unknown): GroupMessage | undefined {
	if (!isRecord(x)) return undefined;
	if (x.v !== 1 || x.kind !== "group") return undefined;
	if (typeof x.id !== "string" || x.id.length === 0) return undefined;
	if (typeof x.group !== "string" || !NAME_RE.test(x.group)) return undefined;
	if (!isRecord(x.from)) return undefined;
	if (typeof x.from.id !== "string" || typeof x.from.host !== "string") return undefined;
	if (!optionalString(x.from.name) || !optionalString(x.from.job)) return undefined;
	if (typeof x.text !== "string" || typeof x.sentAt !== "string") return undefined;
	const out: Record<string, unknown> = { ...x };
	if (x.origin !== undefined && x.origin !== "user") delete out.origin;
	if (x.mentions !== undefined && !(Array.isArray(x.mentions) && x.mentions.every((m) => typeof m === "string"))) {
		delete out.mentions;
	}
	return out as unknown as GroupMessage;
}

/** Sorts by time first; the id keeps two posts of the same millisecond apart. */
export function postKey(sentAt: string, id: string): string {
	return `${sentAt.replace(/[-:.]/g, "")}-${safeId(id)}`;
}

export function groupKey(msg: GroupMessage): string {
	return postKey(msg.sentAt, msg.id);
}

export async function ensureGroup(root: string, group: string): Promise<void> {
	await mkdir(groupDir(root, group), { recursive: true, mode: DIR_MODE });
}

export async function writeGroupMessage(root: string, msg: GroupMessage): Promise<string> {
	if (!validateGroupMessage(msg)) throw new Error("cannot write an invalid intercom group message");
	const bytes = Buffer.byteLength(msg.text, "utf8");
	if (bytes > GROUP_LIMITS.textBytes) {
		throw new Error(
			`group message is ${bytes} bytes; the limit is ${GROUP_LIMITS.textBytes} bytes (16 KiB). Write long text into a file in the project and post its path.`,
		);
	}
	const key = groupKey(msg);
	const write = () =>
		writeFileAtomic(
			groupDir(root, msg.group),
			`${TMP_PREFIX}${key}-${randomBytes(4).toString("hex")}`,
			`${key}${MSG_SUFFIX}`,
			`${JSON.stringify(msg)}\n`,
		);
	// Every time: cleanup may have removed the directory since the last post.
	await ensureGroup(root, msg.group);
	try {
		await write();
	} catch (error) {
		// Cleanup can remove the directory between ensureGroup and the open: retry once.
		if (errno(error) !== "ENOENT") throw error;
		await ensureGroup(root, msg.group);
		await write();
	}
	return key;
}

export async function listGroups(root: string): Promise<string[]> {
	const entries = await readdir(groupsRoot(root), { withFileTypes: true }).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [];
		throw error;
	});
	return entries
		.filter((e) => e.isDirectory() && NAME_RE.test(e.name))
		.map((e) => e.name)
		.sort();
}

export async function listGroupKeys(root: string, group: string): Promise<string[]> {
	const names = await readdir(groupDir(root, group)).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [] as string[];
		throw error;
	});
	return names
		.filter((n) => !n.startsWith(".") && n.endsWith(MSG_SUFFIX))
		.map((n) => n.slice(0, -MSG_SUFFIX.length))
		.sort();
}

export async function readGroupMessage(root: string, group: string, key: string): Promise<GroupMessage | "missing" | "bad"> {
	let raw: string;
	try {
		raw = await readFile(join(groupDir(root, group), `${key}${MSG_SUFFIX}`), "utf8");
	} catch (error) {
		if (errno(error) === "ENOENT") return "missing";
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return "bad";
	}
	const msg = validateGroupMessage(parsed);
	return msg && msg.group === group ? msg : "bad";
}

export async function cleanupGroup(root: string, group: string, nowMs: number, opts: { keepDir: boolean }): Promise<void> {
	const dir = groupDir(root, group);
	const names = await readdir(dir).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return undefined;
		throw error;
	});
	if (!names) return;
	let left = names.length;
	for (const name of names) {
		const maxAge = name.startsWith(TMP_PREFIX)
			? GROUP_LIMITS.tmpMaxAgeMs
			: !name.startsWith(".") && name.endsWith(MSG_SUFFIX)
				? GROUP_LIMITS.keepMs
				: undefined;
		if (maxAge === undefined) continue;
		const st = await stat(join(dir, name)).catch(() => undefined);
		if (!st) {
			left--;
			continue;
		}
		if (nowMs - st.mtimeMs <= maxAge) continue;
		if (await unlink(join(dir, name)).then(() => true, () => false)) left--;
	}
	if (left === 0 && !opts.keepDir) await rmdir(dir).catch(() => {});
}

/**
 * Remove a group's directory and every post in it: the chat window does this when the user
 * dissolves a group, and before it creates one whose name an older group left behind. A name
 * that is not exactly a normalized group name is refused, so no path outside groups/ is touched.
 */
export async function removeGroupDir(root: string, group: string): Promise<void> {
	const norm = normalizeGroupName(group);
	if (!norm.ok || norm.name !== group) throw new Error(`not a group name: ${group}`);
	await rm(groupDir(root, group), { recursive: true, force: true });
}
