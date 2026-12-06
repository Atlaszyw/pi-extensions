/**
 * Read-only copies of every direct message: `<root>/log/<UTC day>/<key>.json`, written once
 * by the sender right after the inbox write, never modified. The chat window reads these;
 * the inbox stays the only delivery path. Plain node so `node --test` runs it without pi.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rmdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

import { postKey } from "./groups.ts";
import { validateMessage, withTimeout, writeFileAtomic } from "./store.ts";
import type { Message } from "./store.ts";

export const LOG_LIMITS = {
	/** Day directories older than this many days are dropped. */
	keepDays: 7,
	/** A `.tmp-*` file older than this is a writer that was killed mid-write. */
	tmpMaxAgeMs: 600000,
	/** The sender never waits longer than this for the copy. */
	writeMs: 1000,
} as const;

const DIR_MODE = 0o700;
const MSG_SUFFIX = ".json";
const TMP_PREFIX = ".tmp-";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

function errno(error: unknown): string | undefined {
	return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

const logRoot = (root: string) => join(root, "log");
const dayDir = (root: string, day: string) => join(logRoot(root), day);

/** The UTC day a message belongs to, "2026-12-06". */
export function logDay(sentAt: string): string {
	return new Date(sentAt).toISOString().slice(0, 10);
}

export async function writeLogCopy(root: string, msg: Message): Promise<string> {
	if (!validateMessage(msg)) throw new Error("cannot write an invalid intercom message copy");
	const key = postKey(msg.sentAt, msg.id);
	const dir = dayDir(root, logDay(msg.sentAt));
	const write = () =>
		writeFileAtomic(dir, `${TMP_PREFIX}${key}-${randomBytes(4).toString("hex")}`, `${key}${MSG_SUFFIX}`, `${JSON.stringify(msg)}\n`);
	await mkdir(dir, { recursive: true, mode: DIR_MODE });
	try {
		await write();
	} catch (error) {
		// Cleanup can remove the directory between mkdir and the open: retry once.
		if (errno(error) !== "ENOENT") throw error;
		await mkdir(dir, { recursive: true, mode: DIR_MODE });
		await write();
	}
	return key;
}

export async function writeLogCopyBounded(
	root: string,
	msg: Message,
	ms: number = LOG_LIMITS.writeMs,
): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
	try {
		const result = await withTimeout(writeLogCopy(root, msg), ms);
		if (result === "timeout") return { ok: false, error: "timeout" };
		return { ok: true, key: result };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function listLogDays(root: string): Promise<string[]> {
	const entries = await readdir(logRoot(root), { withFileTypes: true }).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [];
		throw error;
	});
	return entries
		.filter((e) => e.isDirectory() && DAY_RE.test(e.name))
		.map((e) => e.name)
		.sort();
}

export async function listLogKeys(root: string, day: string): Promise<string[]> {
	const names = await readdir(dayDir(root, day)).catch((error: unknown) => {
		if (errno(error) === "ENOENT") return [] as string[];
		throw error;
	});
	return names
		.filter((n) => !n.startsWith(".") && n.endsWith(MSG_SUFFIX))
		.map((n) => n.slice(0, -MSG_SUFFIX.length))
		.sort();
}

export async function readLogMessage(root: string, day: string, key: string): Promise<Message | "missing" | "bad"> {
	let raw: string;
	try {
		raw = await readFile(join(dayDir(root, day), `${key}${MSG_SUFFIX}`), "utf8");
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
	return validateMessage(parsed) ?? "bad";
}

export async function cleanupLog(root: string, nowMs: number): Promise<void> {
	const oldest = logDay(new Date(nowMs - LOG_LIMITS.keepDays * DAY_MS).toISOString());
	for (const day of await listLogDays(root)) {
		const dir = dayDir(root, day);
		const names = await readdir(dir).catch(() => [] as string[]);
		if (day < oldest) {
			for (const name of names) await unlink(join(dir, name)).catch(() => {});
			await rmdir(dir).catch(() => {});
			continue;
		}
		for (const name of names) {
			if (!name.startsWith(TMP_PREFIX)) continue;
			const st = await stat(join(dir, name)).catch(() => undefined);
			if (st && nowMs - st.mtimeMs > LOG_LIMITS.tmpMaxAgeMs) await unlink(join(dir, name)).catch(() => {});
		}
	}
}
