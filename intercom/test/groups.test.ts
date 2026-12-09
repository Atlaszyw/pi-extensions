/** Unit tests of the group storage layer (plain node, no pi): node --test test/groups.test.ts */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
	cleanupGroup,
	ensureGroup,
	groupKey,
	listGroupKeys,
	listGroups,
	normalizeGroupName,
	postKey,
	validateGroupMessage,
	readGroupMessage,
	removeGroupDir,
	writeGroupMessage,
	type GroupMessage,
} from "../extensions/intercom/groups.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-groups-"));
	temps.push(dir);
	return dir;
}

function gmsg(id: string, patch: Partial<GroupMessage> = {}): GroupMessage {
	return {
		v: 1,
		id,
		kind: "group",
		group: "design",
		from: { id: "sender", name: "a", host: "n1", job: "1" },
		text: "hello",
		sentAt: "2026-12-06T10:15:30.123Z",
		...patch,
	};
}

const mode = (path: string) => statSync(path).mode & 0o777;

test("normalizeGroupName strips #, trims, lowercases, and rejects bad names", () => {
	assert.deepEqual(normalizeGroupName("#Design"), { ok: true, name: "design" });
	assert.deepEqual(normalizeGroupName(" team-x "), { ok: true, name: "team-x" });
	for (const bad of ["", "#", "-x", "_x", "a/b", "..", "a b", "a".repeat(33)]) {
		assert.equal(normalizeGroupName(bad).ok, false, bad);
	}
	assert.equal(normalizeGroupName("a".repeat(32)).ok, true);
});

test("writeGroupMessage writes one 0600 file in a 0700 group directory and reads it back", async () => {
	const root = tmp();
	const m = gmsg("id-1");
	const key = await writeGroupMessage(root, m);
	assert.ok(key.startsWith("20261206T101530123Z-"), key);
	assert.equal(key, groupKey(m));
	assert.equal(mode(join(root, "groups", "design")), 0o700);
	assert.equal(mode(join(root, "groups", "design", `${key}.json`)), 0o600);
	assert.deepEqual(readdirSync(join(root, "groups", "design")), [`${key}.json`]);
	assert.deepEqual(await readGroupMessage(root, "design", key), m);
});

test("writeGroupMessage rejects text over 16384 bytes and says to post a file path", async () => {
	const root = tmp();
	await assert.rejects(writeGroupMessage(root, gmsg("big", { text: "é".repeat(8193) })), (e: Error) => {
		assert.match(e.message, /16384 bytes/);
		assert.match(e.message, /file/);
		return true;
	});
	await writeGroupMessage(root, gmsg("ok", { text: "é".repeat(8192) }));
});

test("two posts in the same millisecond get distinct keys", async () => {
	const root = tmp();
	await writeGroupMessage(root, gmsg("a"));
	await writeGroupMessage(root, gmsg("b"));
	assert.equal((await listGroupKeys(root, "design")).length, 2);
});

test("listGroupKeys ignores dot files and returns keys sorted", async () => {
	const root = tmp();
	await ensureGroup(root, "design");
	const dir = join(root, "groups", "design");
	for (const n of [".tmp-x", ".foo", "b.json", "a.json"]) writeFileSync(join(dir, n), "{}");
	assert.deepEqual(await listGroupKeys(root, "design"), ["a", "b"]);
	assert.deepEqual(await listGroupKeys(root, "nothing"), []);
});

test("readGroupMessage: a missing file is missing, garbage is bad, a wrong group is bad", async () => {
	const root = tmp();
	await ensureGroup(root, "design");
	const dir = join(root, "groups", "design");
	assert.equal(await readGroupMessage(root, "design", "nope"), "missing");
	writeFileSync(join(dir, "g.json"), "{");
	assert.equal(await readGroupMessage(root, "design", "g"), "bad");
	writeFileSync(join(dir, "w.json"), JSON.stringify(gmsg("w", { group: "other" })));
	assert.equal(await readGroupMessage(root, "design", "w"), "bad");
});

test("readGroupMessage throws on a read error instead of calling it bad", async () => {
	const root = tmp();
	await ensureGroup(root, "design");
	mkdirSync(join(root, "groups", "design", "k.json"));
	await assert.rejects(readGroupMessage(root, "design", "k"));
});

test("listGroups lists only directories with valid group names", async () => {
	const root = tmp();
	assert.deepEqual(await listGroups(root), []);
	mkdirSync(join(root, "groups", "design"), { recursive: true });
	mkdirSync(join(root, "groups", "Bad Name"));
	writeFileSync(join(root, "groups", "a-file.json"), "{}");
	assert.deepEqual(await listGroups(root), ["design"]);
});

test("writeGroupMessage recreates a group directory removed by cleanup", async () => {
	const root = tmp();
	await ensureGroup(root, "design");
	await cleanupGroup(root, "design", Date.now(), { keepDir: false });
	assert.equal(existsSync(join(root, "groups", "design")), false);
	const key = await writeGroupMessage(root, gmsg("again"));
	assert.deepEqual(await listGroupKeys(root, "design"), [key]);
});

test("cleanupGroup drops week-old messages and 10-minute-old tmp files, and removes an empty directory unless keepDir", async () => {
	const root = tmp();
	const dir = join(root, "groups", "design");
	const now = Date.now();
	const oldKey = await writeGroupMessage(root, gmsg("old", { sentAt: "2026-12-01T00:00:00.000Z" }));
	const freshKey = await writeGroupMessage(root, gmsg("fresh", { sentAt: "2026-12-06T00:00:00.000Z" }));
	writeFileSync(join(dir, ".tmp-dead"), "{");
	const ago = (ms: number) => new Date(now - ms);
	utimesSync(join(dir, `${oldKey}.json`), ago(604800000 + 1000), ago(604800000 + 1000));
	utimesSync(join(dir, ".tmp-dead"), ago(11 * 60000), ago(11 * 60000));
	await cleanupGroup(root, "design", now, { keepDir: false });
	assert.deepEqual(readdirSync(dir), [`${freshKey}.json`]);

	utimesSync(join(dir, `${freshKey}.json`), ago(604800000 + 1000), ago(604800000 + 1000));
	await cleanupGroup(root, "design", now, { keepDir: true });
	assert.deepEqual(readdirSync(dir), []);
	await cleanupGroup(root, "design", now, { keepDir: false });
	assert.equal(existsSync(dir), false);
});

const basePost = { v: 1, id: "p1", kind: "group", group: "design", from: { id: "a", host: "h" }, text: "t", sentAt: "2026-12-06T10:00:00.000Z" };

test("validateGroupMessage keeps origin user and mentions, drops malformed ones", () => {
	const good = { ...basePost, origin: "user", mentions: ["bob"] };
	assert.deepEqual(validateGroupMessage(good), good);
	assert.deepEqual(validateGroupMessage({ ...basePost, origin: "admin", mentions: ["a", 2] }), basePost);
});

test("postKey matches groupKey for the same sentAt and id", () => {
	const msg = basePost as GroupMessage;
	assert.equal(postKey(msg.sentAt, msg.id), groupKey(msg));
	assert.equal(postKey("2026-12-06T10:00:00.000Z", "a/b"), groupKey({ ...msg, id: "a/b" }));
});

test("removeGroupDir removes a group directory and ignores a missing one", async () => {
	const root = mkdtempSync(join(tmpdir(), "intercom-groups-rm-"));
	try {
		await writeGroupMessage(root, {
			v: 1,
			id: "p1",
			kind: "group",
			group: "alpha",
			from: { id: "a", host: "h" },
			text: "old",
			sentAt: "2026-12-09T10:00:00.000Z",
		});
		assert.deepEqual(await listGroups(root), ["alpha"]);
		await removeGroupDir(root, "alpha");
		assert.deepEqual(await listGroups(root), []);
		await removeGroupDir(root, "alpha");
		await removeGroupDir(root, "never");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
