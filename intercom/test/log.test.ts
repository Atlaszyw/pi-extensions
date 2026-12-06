/** Unit tests of the direct-message copies (plain node, no pi): node --test test/log.test.ts */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { postKey } from "../extensions/intercom/groups.ts";
import {
	cleanupLog,
	listLogDays,
	listLogKeys,
	logDay,
	readLogMessage,
	writeLogCopy,
	writeLogCopyBounded,
} from "../extensions/intercom/log.ts";
import type { Message } from "../extensions/intercom/store.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-log-"));
	temps.push(dir);
	return dir;
}

function msg(id: string, sentAt = "2026-12-06T10:00:00.000Z"): Message {
	return { v: 1, id, kind: "send", from: { id: "a", name: "a", host: "n1" }, to: "b", text: "hi", sentAt };
}

test("writeLogCopy writes the message once under its UTC day, 0700/0600", async () => {
	const root = tmp();
	const m = msg("m1", "2026-12-06T23:59:59.999Z");
	const key = await writeLogCopy(root, m);
	assert.equal(key, postKey(m.sentAt, m.id));
	assert.equal(logDay(m.sentAt), "2026-12-06");
	const dir = join(root, "log", "2026-12-06");
	assert.deepEqual(readdirSync(dir), [`${key}.json`]);
	assert.equal(statSync(dir).mode & 0o777, 0o700);
	assert.equal(statSync(join(dir, `${key}.json`)).mode & 0o777, 0o600);
	assert.deepEqual(await readLogMessage(root, "2026-12-06", key), m);
});

test("listLogDays and listLogKeys ignore dot files and foreign names, sorted", async () => {
	const root = tmp();
	await writeLogCopy(root, msg("b", "2026-12-06T10:00:00.002Z"));
	await writeLogCopy(root, msg("a", "2026-12-06T10:00:00.001Z"));
	await writeLogCopy(root, msg("c", "2026-12-05T10:00:00.000Z"));
	mkdirSync(join(root, "log", "notes"));
	mkdirSync(join(root, "log", ".2026-12-01"));
	writeFileSync(join(root, "log", "2026-12-09"), "x");
	writeFileSync(join(root, "log", "2026-12-06", ".tmp-x"), "x");
	writeFileSync(join(root, "log", "2026-12-06", "readme.txt"), "x");
	assert.deepEqual(await listLogDays(root), ["2026-12-05", "2026-12-06"]);
	const keys = await listLogKeys(root, "2026-12-06");
	assert.deepEqual(keys, [postKey("2026-12-06T10:00:00.001Z", "a"), postKey("2026-12-06T10:00:00.002Z", "b")]);
	assert.deepEqual(await listLogKeys(root, "2026-01-01"), []);
	assert.deepEqual(await listLogDays(tmp()), []);
});

test("readLogMessage: missing, garbage is bad, a read error throws", async () => {
	const root = tmp();
	const dir = join(root, "log", "2026-12-06");
	mkdirSync(dir, { recursive: true });
	assert.equal(await readLogMessage(root, "2026-12-06", "nope"), "missing");
	writeFileSync(join(dir, "g.json"), "{not json");
	assert.equal(await readLogMessage(root, "2026-12-06", "g"), "bad");
	writeFileSync(join(dir, "s.json"), JSON.stringify({ v: 1 }));
	assert.equal(await readLogMessage(root, "2026-12-06", "s"), "bad");
	mkdirSync(join(dir, "k.json"));
	await assert.rejects(readLogMessage(root, "2026-12-06", "k"));
});

test("writeLogCopyBounded never throws and gives up after the limit", async () => {
	const root = tmp();
	const file = join(root, "plain");
	writeFileSync(file, "x");
	const bad = await writeLogCopyBounded(file, msg("m1"));
	assert.equal(bad.ok, false);
	const good = await writeLogCopyBounded(root, msg("m2"));
	assert.equal(good.ok, true);
});

test("cleanupLog removes day directories older than 7 days and stale tmp files", async () => {
	const root = tmp();
	await writeLogCopy(root, msg("old", "2026-12-06T10:00:00.000Z"));
	await writeLogCopy(root, msg("keep", "2026-12-07T10:00:00.000Z"));
	const now = Date.parse("2026-12-14T00:00:00.000Z");
	const stale = join(root, "log", "2026-12-07", ".tmp-stale");
	const fresh = join(root, "log", "2026-12-07", ".tmp-fresh");
	writeFileSync(stale, "x");
	writeFileSync(fresh, "x");
	const old = new Date(now - 10 * 60_000 - 1000);
	utimesSync(stale, old, old);
	utimesSync(fresh, new Date(now), new Date(now));
	await cleanupLog(root, now);
	assert.equal(existsSync(join(root, "log", "2026-12-06")), false);
	assert.equal(existsSync(join(root, "log", "2026-12-07")), true);
	assert.equal(existsSync(stale), false);
	assert.equal(existsSync(fresh), true);
	await cleanupLog(tmp(), now);
});
