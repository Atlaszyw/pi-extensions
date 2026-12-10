import assert from "node:assert/strict";
import { test } from "node:test";

import {
	applyDigestDetails,
	applyRecord,
	DigestScheduler,
	GROUP_DIGEST,
	GroupBook,
} from "../extensions/intercom/digest.ts";
import type { GroupMessage } from "../extensions/intercom/groups.ts";

function clock(start = 0) {
	let t = start;
	return { now: () => t, set: (ms: number) => (t = ms) };
}

function post(id: string, sentAt: string, fromId = "other", group = "design"): GroupMessage {
	return { v: 1, id, kind: "group", group, from: { id: fromId, host: "h" }, text: `text ${id}`, sentAt };
}

test("join marks existing posts seen; later posts are unread", () => {
	const book = new GroupBook("me");
	book.join("design", ["k1"]);
	assert.deepEqual(book.toRead("design", ["k1", "k2"]), ["k2"]);
	assert.equal(book.isJoined("design"), true);
	assert.deepEqual(book.joined(), ["design"]);
});

test("a post with an older sentAt that shows up later is still unread", () => {
	const book = new GroupBook("me");
	book.join("design", ["20261206T100000000Z-b"]);
	const late = "20261206T090000000Z-a";
	assert.deepEqual(book.toRead("design", ["20261206T100000000Z-b", late]), [late]);
	book.addMessage("design", late, post("a", "2026-12-06T09:00:00.000Z"), 5);
	assert.equal(book.unread().length, 1);
});

test("own posts never become unread", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	book.addMessage("design", "k1", post("a", "2026-12-06T09:00:00.000Z", "me"), 1);
	assert.equal(book.unread().length, 0);
	assert.deepEqual(book.toRead("design", ["k1"]), []);
	assert.equal(book.counts().size, 0);
});

test("a bad file is reported once and never read again", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	assert.equal(book.markBad("design", "k1"), true);
	assert.equal(book.markBad("design", "k1"), false);
	assert.deepEqual(book.toRead("design", ["k1"]), []);
});

test("leave drops unread; joining again snapshots again", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	book.addMessage("design", "k1", post("a", "2026-12-06T09:00:00.000Z"), 1);
	assert.equal(book.counts().get("design"), 1);
	book.leave("design");
	assert.equal(book.isJoined("design"), false);
	assert.equal(book.unread().length, 0);
	book.join("design", ["k1", "k2"]);
	assert.deepEqual(book.toRead("design", ["k1", "k2", "k3"]), ["k3"]);
});

test("markSeen removes unread and ignores groups not joined", () => {
	const book = new GroupBook("me");
	book.markSeen("nope", ["k1"]);
	assert.equal(book.isJoined("nope"), false);
	book.join("design", []);
	book.addMessage("design", "k1", post("a", "2026-12-06T09:00:00.000Z"), 1);
	book.markSeen("design", ["k1"]);
	assert.equal(book.unread().length, 0);
	assert.deepEqual(book.toRead("design", ["k1"]), []);
});

test("addMessage does not duplicate an already unread key", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	book.addMessage("design", "k1", post("a", "2026-12-06T09:00:00.000Z"), 1);
	assert.deepEqual(book.toRead("design", ["k1"]), []);
	assert.equal(book.unread()[0]?.arrivedAt, 1);
});

test("unread is sorted by sentAt then id across groups", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	book.join("ops", []);
	book.addMessage("ops", "k3", post("z", "2026-12-06T09:00:00.000Z", "other", "ops"), 1);
	book.addMessage("design", "k1", post("b", "2026-12-06T09:00:00.000Z"), 2);
	book.addMessage("design", "k2", post("a", "2026-12-06T10:00:00.000Z"), 3);
	assert.deepEqual(
		book.unread().map((u) => u.msg.id),
		["b", "z", "a"],
	);
	assert.deepEqual(
		book.unread("design").map((u) => u.msg.id),
		["b", "a"],
	);
	assert.deepEqual([...book.counts()], [
		["design", 2],
		["ops", 1],
	]);
});

test("prune forgets keys whose files are gone", () => {
	const book = new GroupBook("me");
	book.join("design", ["k1", "k2"]);
	book.prune("design", ["k2"]);
	assert.deepEqual(book.toRead("design", ["k1", "k2"]), ["k1"]);
});

test("records written by another session id are ignored", () => {
	const book = new GroupBook("child");
	applyRecord(book, { v: 1, sid: "parent", op: "join", group: "design", seen: [] }, "child");
	assert.deepEqual(book.joined(), []);
	applyDigestDetails(book, { v: 1, sid: "parent", seen: { design: ["k"] }, summary: "" }, "child");
	assert.deepEqual(book.joined(), []);
});

test("malformed records are ignored", () => {
	const book = new GroupBook("me");
	for (const bad of [null, 3, "x", {}, { v: 2, sid: "me", op: "join", group: "g", seen: [] }, { v: 1, sid: "me", op: "join", group: "g" }, { v: 1, sid: "me", op: "boom", group: "g" }]) {
		applyRecord(book, bad, "me");
	}
	applyDigestDetails(book, { v: 1, sid: "me", seen: "no", summary: "" }, "me");
	assert.deepEqual(book.joined(), []);
});

test("replaying join, digest, leave, join rebuilds the same state", () => {
	const live = new GroupBook("me");
	live.join("design", ["k1"]);
	live.addMessage("design", "k2", post("a", "2026-12-06T09:00:00.000Z"), 1);
	live.markSeen("design", ["k2"]);
	live.leave("design");
	live.join("design", ["k1", "k2", "k3"]);
	live.join("ops", []);
	live.addMessage("ops", "o1", post("o", "2026-12-06T09:00:00.000Z", "other", "ops"), 1);
	live.markSeen("ops", ["o1"]);

	const replay = new GroupBook("me");
	applyRecord(replay, { v: 1, sid: "me", op: "join", group: "design", seen: ["k1"] }, "me");
	applyRecord(replay, { v: 1, sid: "me", op: "seen", group: "design", keys: ["k2"] }, "me");
	applyRecord(replay, { v: 1, sid: "me", op: "leave", group: "design" }, "me");
	applyRecord(replay, { v: 1, sid: "me", op: "join", group: "design", seen: ["k1", "k2", "k3"] }, "me");
	applyRecord(replay, { v: 1, sid: "me", op: "join", group: "ops", seen: [] }, "me");
	applyDigestDetails(replay, { v: 1, sid: "me", seen: { ops: ["o1"], gone: ["x"] }, summary: "s" }, "me");

	assert.deepEqual(replay.joined(), live.joined());
	for (const g of ["design", "ops"]) {
		const listed = ["k1", "k2", "k3", "o1", "k4"];
		assert.deepEqual(replay.toRead(g, listed), live.toRead(g, listed));
	}
	assert.equal(replay.isJoined("gone"), false);
});

test("nothing unread is never due", () => {
	const c = clock(1e9);
	assert.deepEqual(new DigestScheduler(GROUP_DIGEST, c.now).decide([]), { due: false, reason: "empty" });
});

test("waits for 30 s of quiet after the newest post", () => {
	const c = clock();
	const s = new DigestScheduler(GROUP_DIGEST, c.now);
	c.set(29999);
	assert.deepEqual(s.decide([0]), { due: false, reason: "waiting", at: 30000 });
	c.set(30000);
	assert.deepEqual(s.decide([0]), { due: true });
});

test("a chatty group is delivered after 2 min at most", () => {
	const c = clock(119999);
	const s = new DigestScheduler(GROUP_DIGEST, c.now);
	const arrivals = [0, 25000, 50000, 75000, 100000, 119000];
	assert.equal(s.decide(arrivals).due, false);
	c.set(120000);
	assert.deepEqual(s.decide(arrivals), { due: true });
});

test("two group wakes are at least 5 min apart", () => {
	const c = clock(30000);
	const s = new DigestScheduler(GROUP_DIGEST, c.now);
	s.wakeSent();
	c.set(100000);
	assert.deepEqual(s.decide([40000]), { due: false, reason: "waiting", at: 330000 });
	c.set(330000);
	assert.deepEqual(s.decide([40000]), { due: true });
});

test("pauses after 12 wakes without user input; typing resumes and resets the count", () => {
	const c = clock();
	const s = new DigestScheduler({ ...GROUP_DIGEST, wakeGapMs: 0 }, c.now);
	for (let i = 0; i < 11; i += 1) assert.equal(s.wakeSent().justPaused, false);
	assert.equal(s.isPaused(), false);
	assert.equal(s.wakeSent().justPaused, true);
	assert.equal(s.isPaused(), true);
	assert.deepEqual(s.decide([0]), { due: false, reason: "paused" });
	s.userTyped();
	assert.equal(s.isPaused(), false);
	c.set(1e6);
	assert.deepEqual(s.decide([0]), { due: true });
	for (let i = 0; i < 11; i += 1) assert.equal(s.wakeSent().justPaused, false);
	assert.equal(s.wakeSent().justPaused, true);
});

test("a post with origin user never becomes unread", () => {
	const book = new GroupBook("me");
	book.join("design", []);
	book.addMessage("design", "k1", { ...post("u1", "20261206T100000000Z"), origin: "user" }, 0);
	assert.deepEqual(book.unread(), []);
	assert.deepEqual(book.toRead("design", ["k1"]), []);
});

test("a post unread for forceMs is overdue; an Esc moves that to forceMs after the Esc", () => {
	const c = clock(0);
	const s = new DigestScheduler(GROUP_DIGEST, c.now);
	assert.equal(s.overdue([]), false);
	c.set(GROUP_DIGEST.forceMs + 999);
	assert.equal(s.overdue([1000, 5000]), false, "the oldest post sets the time");
	c.set(GROUP_DIGEST.forceMs + 1000);
	assert.equal(s.overdue([1000, 5000]), true);
	assert.equal(s.overdue([1000], 60_000), false, "an Esc after the post");
	c.set(GROUP_DIGEST.forceMs + 60_000);
	assert.equal(s.overdue([1000], 60_000), true);
});

test("a forced wake is no wake for the pause count, but the next digest waits the wake gap", () => {
	const c = clock(0);
	const s = new DigestScheduler({ ...GROUP_DIGEST, maxWakes: 2 }, c.now);
	s.forcedSent();
	s.forcedSent();
	assert.equal(s.isPaused(), false);
	c.set(GROUP_DIGEST.wakeGapMs - 1);
	assert.equal(s.decide([0]).due, false);
	c.set(GROUP_DIGEST.wakeGapMs);
	assert.deepEqual(s.decide([0]), { due: true });
});
