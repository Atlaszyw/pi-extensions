/** Unit tests of sending as the user (plain node, no pi): node --test test/usermsg.test.ts */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { listGroupKeys, readGroupMessage } from "../extensions/intercom/groups.ts";
import { listLogDays, listLogKeys, readLogMessage } from "../extensions/intercom/log.ts";
import type { Peer, PeerState } from "../extensions/intercom/peers.ts";
import { claimMessage, listInbox } from "../extensions/intercom/store.ts";
import type { Message, Registration } from "../extensions/intercom/store.ts";
import { followTakeover, isStale, outcomeText, parseMentions, recipientsFor, roster, sendAsUser } from "../extensions/intercom/usermsg.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-usermsg-"));
	temps.push(dir);
	return dir;
}

function peer(id: string, patch: Partial<Registration> = {}, state: PeerState = "online"): Peer {
	const reg: Registration = {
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
		caps: ["user-msg", "log"],
		tcp: null,
		...patch,
	};
	return { reg, state, lastChangeMs: 0 };
}

async function inboxOf(root: string, id: string): Promise<Message[]> {
	const out: Message[] = [];
	for (const msgId of (await listInbox(root, id)).ready) {
		const m = await claimMessage(root, id, msgId, "0123456789abcdef");
		assert.ok(typeof m === "object");
		out.push(m);
	}
	return out;
}

async function logCopies(root: string): Promise<Message[]> {
	const out: Message[] = [];
	for (const day of await listLogDays(root)) {
		for (const key of await listLogKeys(root, day)) {
			const m = await readLogMessage(root, day, key);
			assert.ok(typeof m === "object");
			out.push(m);
		}
	}
	return out;
}

const base = { host: "n1", now: () => new Date("2026-12-06T10:00:00.000Z"), members: new Map<string, string[]>() };
/** The roster's resolved members of each group, as the window passes them. */
const design = (...ids: string[]) => new Map([["design", ids]]);
const NONE = new Map<string, string[]>();

test("recipientsFor keeps sessions without caps and marks them legacy", () => {
	const r = recipientsFor({ kind: "all" }, [peer("a"), peer("b", { caps: undefined }), peer("c", { caps: ["log"] })], NONE);
	assert.deepEqual(r.map((x) => [x.id, x.legacy]), [["a", false], ["b", true], ["c", true]]);
});

test("roster lists only the sessions running now for the top bar", () => {
	// The top bar shows who is at work: an exited session, or one whose heartbeat stopped (a job
	// killed with bkill never writes "exited"), is not listed. Delivery is filtered separately.
	const peers = [
		peer("alice"),
		peer("bob", {}, "exited"),
		peer("carol", { caps: undefined }, "silent"),
		peer("dave", { caps: undefined }),
	];
	assert.deepEqual(
		roster(peers).map((x) => [x.label, x.state, x.legacy]),
		[
			["alice", "online", false],
			["dave", "online", true],
		],
	);
	// A send to everyone still reaches a silent session: a stuck node is not a dead one.
	assert.deepEqual(recipientsFor({ kind: "all" }, peers, NONE).map((x) => x.id), ["alice", "carol", "dave"]);
});

test("recipientsFor: all is every session, group is its members, direct is one id", () => {
	const peers = [peer("a"), peer("b"), peer("c", {}, "silent")];
	assert.deepEqual(recipientsFor({ kind: "all" }, peers, NONE).map((x) => x.id), ["a", "b", "c"]);
	assert.deepEqual(recipientsFor({ kind: "group", group: "design" }, peers, design("a", "c")).map((x) => x.id), ["a", "c"]);
	assert.deepEqual(recipientsFor({ kind: "direct", id: "b" }, peers, NONE).map((x) => x.id), ["b"]);
	assert.deepEqual(recipientsFor({ kind: "direct", id: "zz" }, peers, NONE), []);
});

test("recipientsFor leaves exited sessions out of all and group sends, but not out of a direct one", () => {
	const peers = [
		peer("alice"),
		peer("bob", {}, "exited"),
		peer("carol", {}, "silent"),
		peer("dave", {}, "exited"),
	];
	// "everyone" means the sessions that are currently working: silent stays (a stuck node or NFS lag
	// may explain it), exited does not.
	assert.deepEqual(recipientsFor({ kind: "all" }, peers, NONE).map((x) => x.id), ["alice", "carol"]);
	assert.deepEqual(recipientsFor({ kind: "group", group: "design" }, peers, design("carol", "dave")).map((x) => x.id), ["carol"]);
	// Picking one with Tab still works: it gets the message when it resumes.
	assert.deepEqual(recipientsFor({ kind: "direct", id: "bob" }, peers, NONE).map((x) => x.id), ["bob"]);
});

test("parseMentions matches names literally, including CJK and regex characters", () => {
	const names = ["bob", "a.b", "测试员"];
	assert.deepEqual(parseMentions("@Bob 看下", names), ["bob"]);
	assert.deepEqual(parseMentions("@a.b", names), ["a.b"]);
	assert.deepEqual(parseMentions("@axb", names), []);
	assert.deepEqual(parseMentions("@测试员 跑一下", names), ["测试员"]);
	assert.deepEqual(parseMentions("mail@bob", names), []);
	assert.deepEqual(parseMentions("@所有人", names), ["*"]);
	assert.deepEqual(parseMentions("@all", names), ["*"]);
	assert.deepEqual(parseMentions("@everyone", names), ["*"]);
	assert.deepEqual(parseMentions("@nobody", names), []);
	assert.deepEqual(parseMentions("no mention", names), []);
});

test("isStale treats future timestamps as fresh", () => {
	const now = Date.parse("2026-12-06T10:00:00.000Z");
	assert.equal(isStale("2026-12-06T10:10:00.000Z", now), false);
	assert.equal(isStale("2026-12-06T08:59:00.000Z", now), true);
	assert.equal(isStale("2026-12-06T09:30:00.000Z", now), false);
});

test("sendAsUser with no recipients writes nothing", async () => {
	const root = tmp();
	const out = await sendAsUser({ ...base, root, peers: [peer("a")], target: { kind: "group", group: "design" }, text: "hi" });
	assert.equal(out.none, true);
	for (const d of ["inbox", "groups", "log"]) assert.equal(existsSync(join(root, d)), false);
	assert.equal(outcomeText(out, { kind: "group", group: "design" }), "#design has no members");
	assert.equal(outcomeText(out, { kind: "all" }), "No sessions");
});

test("sendAsUser to a group writes one post and one inbox message per member, no log copy", async () => {
	const root = tmp();
	const peers = [peer("alice"), peer("bob", {}, "silent"), peer("carol")];
	const out = await sendAsUser({ ...base, root, peers, members: design("alice", "bob"), target: { kind: "group", group: "design" }, text: "@alice look", ring: async () => true });
	assert.equal(out.none, false);
	const keys = await listGroupKeys(root, "design");
	assert.deepEqual(keys, [out.groupKey]);
	const post = await readGroupMessage(root, "design", keys[0]!);
	assert.ok(typeof post === "object");
	assert.equal(post.origin, "user");
	assert.deepEqual(post.mentions, ["alice"]);
	for (const id of ["alice", "bob"]) {
		const [m] = await inboxOf(root, id);
		assert.equal(m?.audience, "group");
		assert.equal(m?.group, "design");
		assert.equal(m?.groupKey, out.groupKey);
		assert.equal(m?.to, id);
		assert.equal(m?.origin, "user");
		assert.deepEqual(m?.mentions, ["alice"]);
	}
	assert.deepEqual(await inboxOf(root, "carol"), []);
	assert.equal(existsSync(join(root, "log")), false);
	assert.deepEqual(out.offline, ["bob"]);
});

test("sendAsUser to all writes one inbox message per session and a single log copy", async () => {
	const root = tmp();
	const peers = [peer("alice"), peer("bob", {}, "silent")];
	const out = await sendAsUser({ ...base, root, peers, target: { kind: "all" }, text: "hello" });
	const a = await inboxOf(root, "alice");
	const b = await inboxOf(root, "bob");
	assert.equal(a.length, 1);
	assert.equal(b.length, 1);
	assert.notEqual(a[0]!.id, b[0]!.id);
	assert.equal(a[0]!.audience, "all");
	assert.equal("mentions" in a[0]!, false);
	const copies = await logCopies(root);
	assert.equal(copies.length, 1);
	assert.equal(copies[0]!.to, "*");
	assert.equal(copies[0]!.audience, "all");
	assert.notEqual(copies[0]!.id, a[0]!.id);
	assert.deepEqual(out.mailbox, ["alice"]);
	assert.deepEqual(out.offline, ["bob"]);
});

test("sendAsUser to all skips an exited session, names it, and still leaves the copy", async () => {
	const root = tmp();
	const peers = [peer("alice"), peer("bob", {}, "exited")];
	const out = await sendAsUser({ ...base, root, peers, target: { kind: "all" }, text: "hello" });

	assert.equal(out.none, false);
	assert.deepEqual(out.mailbox, ["alice"]);
	assert.deepEqual(out.skipped, ["bob"]);
	assert.equal((await inboxOf(root, "alice")).length, 1);
	assert.deepEqual(await inboxOf(root, "bob"), []);
	assert.equal(existsSync(join(root, "inbox", "bob")), false, "no inbox is created for it");
	// The timeline still shows what went out.
	assert.equal((await logCopies(root)).length, 1);
	assert.equal(
		outcomeText(out, { kind: "all" }),
		"left in the inbox of alice, read within seconds to a minute; skipped bob, which exited",
	);
});

test("only exited sessions: nothing is written, and the text says who was skipped", async () => {
	const root = tmp();
	const peers = [peer("carol", {}, "exited")];
	const all = await sendAsUser({ ...base, root, peers, target: { kind: "all" }, text: "hello" });
	assert.equal(all.none, true);
	assert.deepEqual(all.skipped, ["carol"]);
	for (const d of ["inbox", "groups", "log"]) assert.equal(existsSync(join(root, d)), false);
	assert.equal(
		outcomeText(all, { kind: "all" }),
		"No running sessions; skipped carol, which exited",
	);

	const groupRoot = tmp();
	const members = [peer("carol", {}, "exited"), peer("dave")];
	const group = await sendAsUser({ ...base, root: groupRoot, peers: members, members: design("carol"), target: { kind: "group", group: "design" }, text: "hello" });
	assert.equal(group.none, true);
	assert.deepEqual(group.skipped, ["carol"]);
	assert.equal(existsSync(join(groupRoot, "groups")), false, "no group post for nobody");
	assert.equal(
		outcomeText(group, { kind: "group", group: "design" }),
		"#design has no running members; skipped carol, which exited",
	);
});

test("sendAsUser direct writes the inbox message and its log copy, without mentions", async () => {
	const root = tmp();
	const peers = [peer("alice", { tcp: { port: 1, addrs: ["127.0.0.1"] } }), peer("bob")];
	const rung: string[] = [];
	const out = await sendAsUser({
		...base,
		root,
		peers,
		target: { kind: "direct", id: "alice" },
		text: "@bob hi",
		ring: async (id) => {
			rung.push(id);
			return true;
		},
	});
	const [m] = await inboxOf(root, "alice");
	assert.equal(m?.audience, "direct");
	assert.equal("mentions" in m!, false);
	assert.deepEqual(await inboxOf(root, "bob"), []);
	const copies = await logCopies(root);
	assert.equal(copies.length, 1);
	assert.equal(copies[0]!.to, "alice");
	assert.equal(copies[0]!.id, m!.id);
	assert.deepEqual(rung, ["alice"]);
	assert.deepEqual(out.delivered, ["alice"]);
});

test("sendAsUser rejects a group text over 16384 bytes and writes nothing", async () => {
	const root = tmp();
	const peers = [peer("alice")];
	await assert.rejects(
		sendAsUser({ ...base, root, peers, members: design("alice"), target: { kind: "group", group: "design" }, text: "x".repeat(16385) }),
		/16384/,
	);
	assert.equal(existsSync(join(root, "inbox")), false);
	assert.equal(existsSync(join(root, "groups")), false);
	// the same text is fine for a direct message
	const out = await sendAsUser({ ...base, root, peers, target: { kind: "direct", id: "alice" }, text: "x".repeat(16385) });
	assert.equal(out.none, false);
});

test("outcomeText names delivered, mailbox and offline sessions", () => {
	const t = { kind: "all" } as const;
	assert.equal(
		outcomeText({ none: false, delivered: ["alice", "bob"], mailbox: [], offline: ["carol"], failed: [], skipped: [] }, t),
		"delivered to alice, bob; carol offline, gets it when back",
	);
	assert.equal(
		outcomeText({ none: false, delivered: [], mailbox: ["dave"], offline: [], failed: [], skipped: [] }, t),
		"left in the inbox of dave, read within seconds to a minute",
	);
	assert.equal(
		outcomeText(
			{ none: false, delivered: [], mailbox: [], offline: [], failed: [{ label: "erin", error: "ENOSPC: no space left" }], skipped: [] },
			t,
		),
		"sending to erin failed (ENOSPC: no space left)",
	);
});

test("sendAsUser keeps going when one recipient's inbox cannot be written", async () => {
	const root = tmp();
	const peers = [peer("alice"), peer("bob")];
	// A regular file where bob's inbox directory belongs: that one write can only fail.
	mkdirSync(join(root, "inbox"), { recursive: true, mode: 0o700 });
	writeFileSync(join(root, "inbox", "bob"), "not a directory\n");

	const out = await sendAsUser({ ...base, root, peers, target: { kind: "all" }, text: "hello" });
	assert.equal(out.none, false);
	assert.deepEqual(out.mailbox, ["alice"], "the other recipient still got it");
	assert.equal((await inboxOf(root, "alice")).length, 1);
	assert.equal(out.failed.length, 1, JSON.stringify(out.failed));
	assert.equal(out.failed[0]!.label, "bob");
	assert.match(out.failed[0]!.error, /EEXIST|ENOTDIR|not a directory/);
	const copies = await logCopies(root);
	assert.equal(copies.length, 1, "the timeline still gets its copy");
	assert.equal(copies[0]!.to, "*");
	assert.match(outcomeText(out, { kind: "all" }), /^left in the inbox of alice, read within seconds to a minute; sending to bob failed \(/);

	// Nobody got it: no copy either, so the timeline does not show a send that never happened.
	const alone = await sendAsUser({ ...base, root, peers: [peer("bob")], target: { kind: "all" }, text: "nobody" });
	assert.deepEqual(alone.mailbox, []);
	assert.equal(alone.failed.length, 1);
	assert.equal((await logCopies(root)).length, 1, "no second copy");
});

test("group mentions only match the group's members", async () => {
	const root = tmp();
	const peers = [peer("alice"), peer("carol")];
	await sendAsUser({ ...base, root, peers, members: design("alice"), target: { kind: "group", group: "design" }, text: "@carol hi" });
	const [m1] = await inboxOf(root, "alice");
	assert.equal("mentions" in m1!, false);
	const key = (await listGroupKeys(root, "design"))[0]!;
	const post = await readGroupMessage(root, "design", key);
	assert.ok(typeof post === "object");
	assert.equal("mentions" in post, false);
	await sendAsUser({ ...base, root, peers, members: design("alice"), target: { kind: "group", group: "design" }, text: "@alice hi", now: () => new Date("2026-12-06T10:01:00.000Z") });
	const [m2] = await inboxOf(root, "alice");
	assert.deepEqual(m2?.mentions, ["alice"]);
});

test("a group target reaches the roster's members, not registrations that list the group", () => {
	// An older version wrote the groups a session joined into its registration; that is not membership.
	const peers = [peer("a", { groups: ["design"] }), peer("b")];
	assert.deepEqual(recipientsFor({ kind: "group", group: "design" }, peers, design("b")).map((x) => x.id), ["b"]);
	assert.deepEqual(recipientsFor({ kind: "group", group: "design" }, peers, NONE), []);
});

test("a direct target follows a takeover; other targets stay as they are", () => {
	const redirects = new Map([["old-b", "new-b"]]);
	assert.deepEqual(followTakeover({ kind: "direct", id: "old-b" }, redirects), { kind: "direct", id: "new-b" });
	assert.deepEqual(followTakeover({ kind: "direct", id: "c" }, redirects), { kind: "direct", id: "c" });
	assert.deepEqual(followTakeover({ kind: "all" }, redirects), { kind: "all" });
	assert.deepEqual(followTakeover({ kind: "group", group: "alpha" }, redirects), { kind: "group", group: "alpha" });
});
