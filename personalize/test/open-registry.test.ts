import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	CLEANUP_MS,
	describeWhere,
	entryFileName,
	findRunning,
	freshMs,
	heartbeatMs,
	judge,
	type OpenEntry,
	parseEntry,
	probeName,
	procStartOf,
	removeEntry,
	scanRunning,
	sessionKey,
	withTimeout,
	writeEntry,
} from "../extensions/personalize/open-registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "open-registry-"));

function entry(over: Partial<OpenEntry> = {}): OpenEntry {
	return {
		v: 1,
		host: "b",
		pid: 42,
		sessionFile: "/s/a.jsonl",
		cwd: "/w",
		startedAt: "2026-12-13T00:00:00.000Z",
		beat: 0,
		...over,
	};
}

// ---------------------------------------------------------------- judge

const self = { host: "a", pid: 1 };
const fresh = 90_000;
const now = 1e9;
const alive = () => true;
const dead = () => false;

test("judge: this process's own entry never counts, fresh or not", () => {
	assert.equal(judge(entry({ host: "a", pid: 1 }), now - 1000, now, self, fresh, alive), "idle");
});

test("judge: same host, process gone → remove", () => {
	assert.equal(judge(entry({ host: "a", pid: 2 }), now - 1000, now, self, fresh, dead), "remove");
});

test("judge: same host, process alive and heartbeat fresh → running", () => {
	assert.equal(judge(entry({ host: "a", pid: 2 }), now - 10_000, now, self, fresh, alive), "running");
});

test("judge: same host, pid alive but heartbeat stale (pid reused) → idle, not removed", () => {
	assert.equal(judge(entry({ host: "a", pid: 2 }), now - 200_000, now, self, fresh, alive), "idle");
});

test("judge: same host, a stopped pi (heartbeat stale) whose start time still matches → running", () => {
	const e = entry({ host: "a", pid: 2, procStart: "123" });
	assert.equal(judge(e, now - 200_000, now, self, fresh, alive, () => "123"), "running");
});

test("judge: same host, the pid's start time differs → the pid was reused → remove", () => {
	const e = entry({ host: "a", pid: 2, procStart: "123" });
	assert.equal(judge(e, now - 1000, now, self, fresh, alive, () => "999"), "remove");
});

test("judge: same host without a readable start time falls back to the heartbeat", () => {
	const e = entry({ host: "a", pid: 2, procStart: "123" });
	assert.equal(judge(e, now - 200_000, now, self, fresh, alive, () => undefined), "idle");
	assert.equal(judge(e, now - 1000, now, self, fresh, alive, () => undefined), "running");
});

test("procStartOf: this process has a fixed start time; a pid that cannot exist has none", { skip: !existsSync("/proc/self/stat") }, () => {
	const start = procStartOf(process.pid);
	assert.match(start ?? "", /^\d+$/);
	assert.equal(procStartOf(process.pid), start);
	assert.equal(procStartOf(2 ** 22 + 12345), undefined);
});

test("judge: another host is judged by the heartbeat alone; a clock ahead of ours still counts", () => {
	assert.equal(judge(entry(), now + 300_000, now, self, fresh, dead), "running");
	assert.equal(judge(entry(), now - 100_000, now, self, fresh, dead), "idle");
	assert.equal(judge(entry(), now - CLEANUP_MS - 1, now, self, fresh, dead), "remove");
});

test("judge: an unreadable entry is left alone for a day, then removed", () => {
	assert.equal(judge(undefined, now - 1000, now, self, fresh, alive), "idle");
	assert.equal(judge(undefined, now - CLEANUP_MS - 1, now, self, fresh, alive), "remove");
});

// ---------------------------------------------------------------- small helpers

test("heartbeatMs: PI_OPEN_SESSIONS_HEARTBEAT_MS when it is a positive integer, else 20 s", () => {
	assert.equal(heartbeatMs({}), 20_000);
	assert.equal(heartbeatMs({ PI_OPEN_SESSIONS_HEARTBEAT_MS: "500" }), 500);
	assert.equal(heartbeatMs({ PI_OPEN_SESSIONS_HEARTBEAT_MS: "-1" }), 20_000);
	assert.equal(heartbeatMs({ PI_OPEN_SESSIONS_HEARTBEAT_MS: "abc" }), 20_000);
	assert.equal(freshMs(20_000), 90_000);
});

test("entryFileName: host characters outside [A-Za-z0-9._-] become _", () => {
	assert.equal(entryFileName({ host: "n 7/x", pid: 3 }), "n_7_x-3.json");
});

test("parseEntry: a valid entry comes back, anything else is undefined", () => {
	const e = entry({ zellij: { session: "main", pane: "3" }, procStart: "4711" });
	assert.deepEqual(parseEntry(JSON.stringify(e)), e);
	assert.equal(parseEntry("{"), undefined);
	assert.equal(parseEntry(JSON.stringify({ ...e, v: 2 })), undefined);
	assert.equal(parseEntry(JSON.stringify({ ...e, pid: "1" })), undefined);
	assert.equal(parseEntry(JSON.stringify({ ...e, sessionFile: 5 })), undefined);
	assert.equal(parseEntry("null"), undefined);
});

test("sessionKey: follows a symlinked directory, whether the file exists yet or not", () => {
	const dir = tmp();
	mkdirSync(join(dir, "real"));
	symlinkSync(join(dir, "real"), join(dir, "link"));
	const want = join(realpathSync(join(dir, "real")), "x.jsonl");
	assert.equal(sessionKey(join(dir, "link", "x.jsonl")), want);
	writeFileSync(join(dir, "real", "x.jsonl"), "");
	assert.equal(sessionKey(join(dir, "link", "x.jsonl")), want);
});

test("describeWhere: pid, the host when it is another one, zellij, the folder", () => {
	assert.equal(describeWhere(entry({ host: "a" }), "a"), "pid 42, in /w");
	assert.equal(
		describeWhere(entry({ host: "node07", zellij: { session: "main", pane: "3" } }), "a"),
		"pid 42 on node07 (zellij session main, pane 3), in /w",
	);
});

test("findRunning: matches a session through a symlinked path", () => {
	const dir = tmp();
	mkdirSync(join(dir, "real"));
	symlinkSync(join(dir, "real"), join(dir, "link"));
	writeFileSync(join(dir, "real", "s.jsonl"), "");
	const e = entry({ sessionFile: join(dir, "link", "s.jsonl") });
	assert.equal(findRunning([e], join(dir, "real", "s.jsonl")), e);
	assert.equal(findRunning([e], join(dir, "real", "other.jsonl")), undefined);
});

test("withTimeout: undefined after the time, the value before it", async () => {
	assert.equal(await withTimeout(new Promise(() => {}), 20), undefined);
	assert.equal(await withTimeout(Promise.resolve(5), 1000), 5);
});

// ---------------------------------------------------------------- the directory

test("writeEntry then scanRunning finds another host's entry and leaves no probe or temp file", async () => {
	const dir = join(tmp(), "open-sessions");
	const e = entry({ host: "b", pid: 7 });
	await writeEntry(dir, e);
	assert.deepEqual(await scanRunning(dir, self, fresh), [e]);
	assert.deepEqual(readdirSync(dir), ["b-7.json"]);
});

test("scanRunning removes entries of dead local processes and entries a day old", async () => {
	const dir = join(tmp(), "open-sessions");
	await writeEntry(dir, entry({ host: "a", pid: 2 }));
	await writeEntry(dir, entry({ host: "b", pid: 9 }));
	const twoDaysAgo = (Date.now() - 2 * 86_400_000) / 1000;
	utimesSync(join(dir, "b-9.json"), twoDaysAgo, twoDaysAgo);
	assert.deepEqual(await scanRunning(dir, self, fresh, dead), []);
	assert.equal(existsSync(join(dir, "a-2.json")), false);
	assert.equal(existsSync(join(dir, "b-9.json")), false);
});

test("scanRunning skips files it cannot read and ignores other files", async () => {
	const dir = join(tmp(), "open-sessions");
	await writeEntry(dir, entry({ host: "b", pid: 7 }));
	writeFileSync(join(dir, "b-8.json"), "{ broken");
	writeFileSync(join(dir, "notes.txt"), "x");
	assert.deepEqual(await scanRunning(dir, self, fresh), [entry({ host: "b", pid: 7 })]);
	assert.equal(existsSync(join(dir, "b-8.json")), true, "a broken entry stays until it is a day old");
});

test("probeName: every scan of one process gets its own probe file", () => {
	const a = probeName(self);
	const b = probeName(self);
	assert.notEqual(a, b);
	assert.ok(a.startsWith(".probe-a-1.json."), a);
});

test("scanRunning: overlapping scans by one process do not trip over each other's probe", async () => {
	// Timing-dependent smoke test: with one shared probe name about 1 in 100 staggered pairs failed.
	const dir = join(tmp(), "open-sessions");
	await writeEntry(dir, entry({ host: "b", pid: 7 }));
	let rejected = 0;
	for (let i = 0; i < 150; i++) {
		const first = scanRunning(dir, self, fresh);
		await new Promise((ok) => setTimeout(ok, 1));
		const results = await Promise.allSettled([first, scanRunning(dir, self, fresh)]);
		rejected += results.filter((r) => r.status === "rejected").length;
	}
	assert.equal(rejected, 0);
	assert.deepEqual(readdirSync(dir), ["b-7.json"]);
});

test("scanRunning removes a probe left behind a day ago, keeps a recent one", async () => {
	const dir = join(tmp(), "open-sessions");
	await writeEntry(dir, entry({ host: "b", pid: 7 }));
	writeFileSync(join(dir, ".probe-c-5.json.1"), "0");
	writeFileSync(join(dir, ".probe-c-6.json.1"), "0");
	const twoDaysAgo = (Date.now() - 2 * 86_400_000) / 1000;
	utimesSync(join(dir, ".probe-c-5.json.1"), twoDaysAgo, twoDaysAgo);
	await scanRunning(dir, self, fresh);
	assert.deepEqual(readdirSync(dir).sort(), [".probe-c-6.json.1", "b-7.json"]);
});

test("scanRunning: no directory, no entries; removeEntry of a missing file does not throw", async () => {
	const dir = join(tmp(), "nope");
	assert.deepEqual(await scanRunning(dir, self, fresh), []);
	await removeEntry(dir, self);
});

test("removeEntry removes this process's entry", async () => {
	const dir = join(tmp(), "open-sessions");
	await writeEntry(dir, entry({ host: "a", pid: 1 }));
	await removeEntry(dir, self);
	assert.deepEqual(readdirSync(dir), []);
});
