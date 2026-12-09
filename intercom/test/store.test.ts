/** Unit tests of the mailbox file layer (plain node, no pi): node --test test/store.test.ts */
import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
	adoptInbox,
	claimMessage,
	cleanupInbox,
	deleteMessage,
	detectLocalFs,
	finishMessage,
	LIMITS,
	listInbox,
	listRegistrationIds,
	loadSecret,
	newOwner,
	openRoot,
	readRegistration,
	removeRegistration,
	removeStaleSession,
	rootDir,
	safeId,
	unclaimMessage,
	validateMessage,
	validateRegistration,
	withTimeout,
	writeMessage,
	writeRegistration,
	type Message,
	type Registration,
} from "../extensions/intercom/store.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-store-"));
	temps.push(dir);
	return dir;
}

function reg(id: string, patch: Partial<Registration> = {}): Registration {
	return {
		v: 1,
		id,
		name: id,
		cwd: "/proj",
		host: "n1",
		pid: 10,
		mode: "interactive",
		status: "idle",
		startedAt: "2026-12-06T00:00:00.000Z",
		beat: 1,
		owner: "0123456789abcdef",
		tcp: null,
		...patch,
	};
}

function msg(id: string, text = "hello", sentAt = "2026-12-06T00:00:00.000Z", kind: Message["kind"] = "send"): Message {
	return {
		v: 1,
		id,
		kind,
		from: { id: "sender", name: "a", host: "n1", job: "1" },
		to: "target",
		text,
		sentAt,
	};
}

test("openRoot creates the layout with owner-only modes", async () => {
	const cwd = tmp();
	const res = await openRoot(cwd, {});
	assert.equal(res.ok, true);
	if (!res.ok) return;
	assert.equal(res.root, join(cwd, ".pi", "intercom"));
	for (const sub of ["sessions", "inbox"]) {
		assert.ok(statSync(join(res.root, sub)).isDirectory(), `${sub} exists`);
	}
	assert.equal(statSync(res.root).mode & 0o777, 0o700);
	assert.equal(readFileSync(join(res.root, ".gitignore"), "utf8"), "*\n");
});

test("openRoot refuses a group-writable root", async () => {
	const cwd = tmp();
	const first = await openRoot(cwd, {});
	assert.equal(first.ok, true);
	if (!first.ok) return;
	chmodSync(first.root, 0o770);
	const res = await openRoot(cwd, {});
	assert.equal(res.ok, false);
	if (res.ok) return;
	assert.match(res.reason, /writable/);
});

test("openRoot does not recreate a missing project dir", async () => {
	const missing = join(tmp(), "gone");
	const res = await openRoot(missing, {});
	assert.equal(res.ok, false);
	assert.equal(existsSync(missing), false);
});

test("PI_INTERCOM_DIR overrides the root", async () => {
	const cwd = tmp();
	const shared = join(tmp(), "shared");
	const res = await openRoot(cwd, { PI_INTERCOM_DIR: shared });
	assert.equal(res.ok, true);
	if (!res.ok) return;
	assert.equal(res.root, shared);
	assert.equal(rootDir(cwd, { PI_INTERCOM_DIR: shared }), shared);
	assert.equal(rootDir(cwd, {}), join(cwd, ".pi", "intercom"));
});

test("detectLocalFs uses the longest mount prefix and only local types", () => {
	const mounts = [
		"/dev/sda1 / ext4 rw 0 0",
		"srv:/proj /proj nfs4 rw 0 0",
		"fs0 /proj/lus lustre rw 0 0",
		"/dev/sdb /mnt/my\\040disk xfs rw 0 0",
	].join("\n");
	assert.equal(detectLocalFs("/proj/a", mounts), undefined);
	assert.equal(detectLocalFs("/proj/lus/x", mounts), undefined);
	assert.deepEqual(detectLocalFs("/home/u", mounts), { fsType: "ext4", mount: "/" });
	assert.deepEqual(detectLocalFs("/mnt/my disk/x", mounts), { fsType: "xfs", mount: "/mnt/my disk" });
});

test("loadSecret: concurrent first calls agree on one secret", async () => {
	const root = tmp();
	const secrets = await Promise.all(Array.from({ length: 10 }, () => loadSecret(root)));
	for (const secret of secrets) {
		assert.ok(Buffer.isBuffer(secret));
		assert.equal(secret.length, 32);
		assert.deepEqual(secret, secrets[0]);
	}
	assert.equal(statSync(join(root, "secret")).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(root).filter((n) => n.startsWith(".secret-")), []);
});

test("registration round-trips and a rewrite is atomic", async () => {
	const root = tmp();
	const one = reg("s1");
	await writeRegistration(root, one);
	const read = await readRegistration(root, "s1");
	assert.notEqual(read, "missing");
	assert.notEqual(read, "invalid");
	if (read === "missing" || read === "invalid") return;
	assert.deepEqual(read.reg, one);
	assert.ok(read.mtimeMs > 0);

	await writeRegistration(root, { ...one, beat: 2 });
	const again = await readRegistration(root, "s1");
	assert.notEqual(again, "missing");
	if (again === "missing" || again === "invalid") return;
	assert.equal(again.reg.beat, 2);

	assert.equal(await readRegistration(root, "nope"), "missing");
	writeFileSync(join(root, "sessions", "broken.json"), "{");
	assert.equal(await readRegistration(root, "broken"), "invalid");
});

test("listRegistrationIds ignores dot files", async () => {
	const root = tmp();
	await openRoot(root, {});
	await writeRegistration(root, reg("a"));
	await writeRegistration(root, reg("b"));
	writeFileSync(join(root, "sessions", ".tmp-a-1234"), "{}");
	const ids = (await listRegistrationIds(root)).sort();
	assert.deepEqual(ids, ["a", "b"]);
});

test("writeMessage rejects text over 64 KiB", async () => {
	const root = tmp();
	await assert.rejects(() => writeMessage(root, msg("big", "é".repeat(32769))), /64 KiB/);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("claim moves the file so a second claim sees gone", async () => {
	const root = tmp();
	const one = msg("m1");
	await writeMessage(root, one);
	const owner1 = newOwner();
	const owner2 = newOwner();

	const listed = await listInbox(root, "target");
	assert.deepEqual(listed.ready, ["m1"]);
	assert.deepEqual(listed.claimed, []);

	assert.deepEqual(await claimMessage(root, "target", "m1", owner1), one);
	assert.equal(await claimMessage(root, "target", "m1", owner2), "gone");
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [{ owner: owner1, msgId: "m1" }] });

	await finishMessage(root, "target", "m1", owner1);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("claimMessage marks garbage as bad once", async () => {
	const root = tmp();
	mkdirSync(join(root, "inbox", "target"), { recursive: true });
	writeFileSync(join(root, "inbox", "target", "x.json"), "not json");
	const owner = newOwner();
	assert.equal(await claimMessage(root, "target", "x", owner), "bad");
	assert.deepEqual(readdirSync(join(root, "inbox", "target")).sort(), [".bad-x"]);
	assert.deepEqual((await listInbox(root, "target")).ready, []);
});

test("unclaimMessage puts a claimed message back", async () => {
	const root = tmp();
	await writeMessage(root, msg("m1"));
	const owner = newOwner();
	assert.notEqual(await claimMessage(root, "target", "m1", owner), "gone");
	await unclaimMessage(root, "target", "m1", owner);
	assert.deepEqual(await listInbox(root, "target"), { ready: ["m1"], claimed: [] });
	assert.equal(await deleteMessage(root, "target", "m1"), true);
	assert.equal(await deleteMessage(root, "target", "m1"), false);
});

test("cleanupInbox removes old .tmp files only", async () => {
	const root = tmp();
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".tmp-a"), "{}");
	writeFileSync(join(dir, ".tmp-b"), "{}");
	await writeMessage(root, msg("keep"));
	const now = Date.now();
	const old = new Date(now - 11 * 60_000);
	utimesSync(join(dir, ".tmp-a"), old, old);
	const young = new Date(now - 60_000);
	utimesSync(join(dir, ".tmp-b"), young, young);

	await cleanupInbox(root, "target", now);
	assert.deepEqual(readdirSync(dir).sort(), [".tmp-b", "keep.json"]);
});

test("removeStaleSession keeps young messages", async () => {
	const root = tmp();
	await writeRegistration(root, reg("s1"));
	await writeMessage(root, msg("old"));
	await writeMessage(root, msg("young"));
	const dir = join(root, "inbox", "target");
	const now = Date.now();
	const old = new Date(now - 8 * 24 * 3600_000);
	utimesSync(join(dir, "old.json"), old, old);
	const young = new Date(now - 24 * 3600_000);
	utimesSync(join(dir, "young.json"), young, young);

	await removeStaleSession(root, "target", now);
	assert.equal(await readRegistration(root, "target"), "missing");
	assert.ok(statSync(dir).isDirectory());
	assert.deepEqual(readdirSync(dir), ["young.json"]);
	assert.ok(LIMITS.inboxKeepMs > LIMITS.tmpMaxAgeMs);
});

test("removeStaleSession drops an empty inbox dir", async () => {
	const root = tmp();
	await writeRegistration(root, reg("s1"));
	await writeMessage(root, msg("m1"));
	await deleteMessage(root, "s1", "m1");
	await removeStaleSession(root, "s1", Date.now());
	assert.equal(existsSync(join(root, "inbox", "s1")), false);
});

test("withTimeout bounds a hung write and swallows its late rejection", async () => {
	let unhandled = 0;
	const onUnhandled = () => {
		unhandled += 1;
	};
	process.on("unhandledRejection", onUnhandled);
	try {
		const p = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("late")), 50));
		assert.equal(await withTimeout(p, 10), "timeout");
		await new Promise((r) => setTimeout(r, 100));
		assert.equal(unhandled, 0);
		assert.equal(await withTimeout(Promise.resolve("v"), 1000), "v");
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

test("safeId keeps safe names and neutralizes the rest", () => {
	assert.equal(safeId("0f3a-bc_1.x"), "0f3a-bc_1.x");
	assert.equal(safeId("a/b c"), "a_b_c");
	assert.equal(safeId("."), "_");
	assert.equal(safeId(".."), "_");
	assert.match(newOwner(), /^[0-9a-f]{16}$/);
});

test("removeRegistration is idempotent", async () => {
	const root = tmp();
	await writeRegistration(root, reg("s1"));
	await removeRegistration(root, "s1");
	await removeRegistration(root, "s1");
	assert.equal(await readRegistration(root, "s1"), "missing");
});

test("cleanupInbox drops old .bad files too", async () => {
	const root = tmp();
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".bad-old"), "{}");
	writeFileSync(join(dir, ".bad-young"), "{}");
	const now = Date.now();
	const old = new Date(now - 8 * 24 * 3600_000);
	utimesSync(join(dir, ".bad-old"), old, old);
	await cleanupInbox(root, "target", now);
	assert.deepEqual(readdirSync(dir).sort(), [".bad-young"]);
});

test("removeStaleSession clears .bad files so the inbox dir can go", async () => {
	const root = tmp();
	await writeRegistration(root, reg("s1"));
	const dir = join(root, "inbox", "s1");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".bad-x"), "{}");
	await removeStaleSession(root, "s1", Date.now());
	assert.equal(existsSync(dir), false);
});

test("claimMessage puts the file back when reading the claim fails", async () => {
	const root = tmp();
	const dir = join(root, "inbox", "target");
	// A directory where the message file should be: rename succeeds, readFile fails (EISDIR).
	mkdirSync(join(dir, "m1.json"), { recursive: true });
	await assert.rejects(() => claimMessage(root, "target", "m1", newOwner()));
	assert.deepEqual(readdirSync(dir), ["m1.json"], "the message is back where it was");
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);
});

test("validateRegistration keeps a string-array groups field and drops a malformed one", () => {
	assert.deepEqual(validateRegistration(reg("a", { groups: ["design"] }))?.groups, ["design"]);
	const bad = validateRegistration({ ...reg("b"), groups: "design" });
	assert.ok(bad, "the registration itself is still valid");
	assert.equal(bad.groups, undefined);
	assert.equal(validateRegistration({ ...reg("c"), groups: ["ok", 3] })?.groups, undefined);
});

const baseMsg = { v: 1, id: "m1", kind: "send", from: { id: "a", host: "h" }, to: "b", text: "t", sentAt: "2026-12-06T10:00:00.000Z" };

test("validateMessage keeps valid user-message fields and drops malformed ones", () => {
	const good = { ...baseMsg, origin: "user", audience: "group", group: "design", groupKey: "k", mentions: ["bob"] };
	assert.deepEqual(validateMessage(good), good);
	const bad = validateMessage({ ...baseMsg, origin: "admin", audience: 3, group: 1, groupKey: 2, mentions: ["ok", 1] });
	assert.deepEqual(bad, baseMsg);
	assert.equal(validateMessage({ ...baseMsg, audience: "direct" })?.audience, "direct");
	assert.equal(validateMessage({ ...baseMsg, audience: "everyone" })?.audience, undefined);
});

test("validateRegistration keeps a string-array caps field and drops a malformed one", () => {
	const reg = {
		v: 1, id: "a", cwd: "/x", host: "h", pid: 1, mode: "interactive", status: "idle",
		startedAt: "s", beat: 1, owner: "o", tcp: null,
	};
	assert.deepEqual(validateRegistration({ ...reg, caps: ["user-chat"] })?.caps, ["user-chat"]);
	assert.deepEqual(validateRegistration({ ...reg, caps: ["a", 1] }), reg);
	assert.deepEqual(validateRegistration({ ...reg, caps: "a", groups: [1] }), reg);
});

test("validateRegistration keeps a well-formed predecessor and successor", () => {
	const r = reg("a", { predecessor: { id: "old", rev: 3 }, successor: { id: "new", rev: 0 } });
	const out = validateRegistration(r);
	assert.deepEqual(out?.predecessor, { id: "old", rev: 3 });
	assert.deepEqual(out?.successor, { id: "new", rev: 0 });
});

test("validateRegistration drops a malformed link but keeps the registration", () => {
	for (const bad of [
		{ successor: { id: "", rev: 1 } },
		{ predecessor: { id: "x", rev: -1 } },
		{ successor: "x" },
		{ predecessor: { id: "x", rev: 1.5 } },
	]) {
		const out = validateRegistration({ ...reg("a"), ...bad });
		assert.ok(out, `still a registration with ${JSON.stringify(bad)}`);
		assert.equal(out.successor, undefined);
		assert.equal(out.predecessor, undefined);
	}
});

test("validateMessage accepts a control rename with a name and a control new with empty text", () => {
	const rename = { ...baseMsg, kind: "control", op: "rename", name: "tester", text: "" };
	assert.deepEqual(validateMessage(rename), rename);
	const fresh = { ...baseMsg, kind: "control", op: "new", text: "" };
	assert.deepEqual(validateMessage(fresh), fresh);
});

test("validateMessage rejects a control message without a valid op or a rename without a name", () => {
	assert.equal(validateMessage({ ...baseMsg, kind: "control" }), undefined);
	assert.equal(validateMessage({ ...baseMsg, kind: "control", op: "fork" }), undefined);
	assert.equal(validateMessage({ ...baseMsg, kind: "control", op: "rename" }), undefined);
	assert.equal(validateMessage({ ...baseMsg, kind: "control", op: "rename", name: "" }), undefined);
});

test("validateMessage drops op and name from a send", () => {
	assert.deepEqual(validateMessage({ ...baseMsg, op: "rename", name: "x" }), baseMsg);
});

test("adoptInbox moves pending messages and leaves claimed and temp files", async () => {
	const root = tmp();
	await writeMessage(root, { ...msg("m1"), to: "old" });
	await writeMessage(root, { ...msg("m2"), to: "old" });
	await writeMessage(root, { ...msg("m3"), to: "old" });
	const owner = newOwner();
	assert.equal(typeof (await claimMessage(root, "old", "m3", owner)), "object");
	const oldDir = join(root, "inbox", "old");
	writeFileSync(join(oldDir, ".tmp-m4-abcd"), "{");
	assert.equal(await adoptInbox(root, "old", "new"), 2);
	assert.deepEqual((await listInbox(root, "new")).ready, ["m1", "m2"]);
	const left = (await listInbox(root, "old"));
	assert.deepEqual(left.ready, []);
	assert.equal(left.claimed.length, 1);
	assert.ok(readdirSync(oldDir).includes(".tmp-m4-abcd"));
});

test("adoptInbox of a missing inbox moves nothing", async () => {
	const root = tmp();
	assert.equal(await adoptInbox(root, "nobody", "new"), 0);
});
