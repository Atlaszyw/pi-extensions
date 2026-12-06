/** Unit tests of the chat timeline (plain node, no pi): node --test test/timeline.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { GroupMessage } from "../extensions/intercom/groups.ts";
import type { Peer } from "../extensions/intercom/peers.ts";
import type { Message, Registration } from "../extensions/intercom/store.ts";
import { completeMention, entryFromLog, entryFromPost, Timeline, targetsFor } from "../extensions/intercom/timeline.ts";
import type { Entry } from "../extensions/intercom/timeline.ts";

const names = new Map([["aaaaaaaa-1111", "alice"]]);

function logMsg(over: Partial<Message> & { from: Message["from"]; to: string }): Message {
	return { v: 1, id: "m1", kind: "send", text: "hi", sentAt: "2026-12-06T10:00:00.000Z", ...over };
}

function entry(n: number, over: Partial<Entry> = {}): Entry {
	const sentAt = `2026-12-06T10:00:${String(n).padStart(2, "0")}.000Z`;
	return { key: `l:${n}`, sentAt, from: "a", to: "b", text: `m${n}`, fromUser: false, ...over };
}

function peer(id: string, name: string | undefined, state: Peer["state"] = "online"): Peer {
	return { reg: { id, name } as Registration, state, lastChangeMs: 0 };
}

test("entries from posts and log copies show who to whom, the user as 你", () => {
	const post: GroupMessage = {
		v: 1, id: "p1", kind: "group", group: "design", from: { id: "aaaaaaaa-1111", host: "h" },
		text: "FYI", sentAt: "2026-12-06T10:15:00.000Z",
	};
	const p = entryFromPost("design", "k1", post, names);
	assert.deepEqual(p, { key: "g:design:k1", sentAt: post.sentAt, from: "alice", to: "#design", text: "FYI", fromUser: false });

	const toAll = entryFromLog("k2", logMsg({ from: { id: "user", host: "h" }, to: "*", origin: "user" }), names);
	assert.equal(toAll.key, "l:k2");
	assert.equal(toAll.from, "你");
	assert.equal(toAll.to, "全体");
	assert.equal(toAll.fromUser, true);

	const ask = entryFromLog("k3", logMsg({ kind: "ask", from: { id: "zzzzzzzz-9999", host: "h" }, to: "aaaaaaaa-1111" }), names);
	assert.equal(ask.from, "zzzz9999");
	assert.equal(ask.to, "alice");
	assert.equal(ask.kind, "ask");

	const reply = entryFromLog("k4", logMsg({ kind: "reply", from: { id: "x", name: "bob", host: "h" }, to: "yyyyyyyy-2222" }), names);
	assert.equal(reply.from, "bob");
	assert.equal(reply.to, "yyyy2222");
	assert.equal(reply.kind, "reply");
	assert.ok(!("kind" in entryFromLog("k5", logMsg({ from: { id: "x", host: "h" }, to: "*" }), names)));
});

test("Timeline merges, dedupes and orders by sentAt then key", () => {
	const t = new Timeline();
	assert.equal(t.add([entry(3), entry(1)]), 2);
	assert.equal(t.add([entry(2), entry(1), entry(2, { key: "a:first" })]), 2);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:1", "a:first", "l:2", "l:3"]);
});

test("Timeline counts new entries below while scrolled up and clears at the bottom", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2), entry(3), entry(4)]);
	assert.ok(t.atBottom());
	t.add([entry(5)]);
	assert.equal(t.unseenBelow(), 0);

	t.scrollUp(2);
	assert.equal(t.offset(), 2);
	assert.ok(!t.atBottom());
	t.add([entry(6), entry(7)]);
	assert.equal(t.unseenBelow(), 2);
	assert.equal(t.offset(), 4);
	// A late arrival that sorts before the visible end changes nothing.
	t.add([entry(0)]);
	assert.equal(t.unseenBelow(), 2);
	assert.equal(t.offset(), 4);
	t.scrollDown(1);
	assert.equal(t.unseenBelow(), 2);
	t.scrollDown(10);
	assert.ok(t.atBottom());
	assert.equal(t.unseenBelow(), 0);

	t.scrollUp(100);
	assert.equal(t.offset(), t.entries().length - 1);
	t.add([entry(8)]);
	assert.equal(t.unseenBelow(), 1);
	t.toBottom();
	assert.equal(t.offset(), 0);
	assert.equal(t.unseenBelow(), 0);
});

test("Timeline drops the oldest entries past its limit", () => {
	const t = new Timeline({ max: 3 });
	t.add([entry(1), entry(2), entry(3), entry(4), entry(5)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:3", "l:4", "l:5"]);
	t.scrollUp(1);
	t.add([entry(6)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:4", "l:5", "l:6"]);
	assert.equal(t.offset(), 2);
});

test("targetsFor lists 全体, groups, then sessions, each sorted", () => {
	const out = targetsFor(["zeta", "design"], [peer("id-c", "carol"), peer("id-a", "alice", "exited"), peer("bbbbbbbb-1", undefined)]);
	assert.deepEqual(out, [
		{ label: "全体", target: { kind: "all" } },
		{ label: "#design", target: { kind: "group", group: "design" } },
		{ label: "#zeta", target: { kind: "group", group: "zeta" } },
		{ label: "alice", target: { kind: "direct", id: "id-a" } },
		{ label: "bbbbbbb1", target: { kind: "direct", id: "bbbbbbbb-1" } },
		{ label: "carol", target: { kind: "direct", id: "id-c" } },
	]);
});

test("completeMention completes the @word at the cursor from the candidates", () => {
	const n = ["bob", "bobby", "carol"];
	assert.deepEqual(completeMention("跑一下 @c", 6, n), { input: "跑一下 @carol ", cursor: 11 });
	assert.deepEqual(completeMention("@bo", 3, n), { input: "@bob", cursor: 4 });
	assert.equal(completeMention("@bob", 4, n), undefined);
	assert.deepEqual(completeMention("@C", 2, n), { input: "@carol ", cursor: 7 });
	assert.deepEqual(completeMention("@Bo", 3, n), { input: "@bob", cursor: 4 });
	assert.equal(completeMention("@x", 2, n), undefined);
	assert.equal(completeMention("hello", 5, n), undefined);
	assert.equal(completeMention("@c ok", 5, n), undefined);
	assert.deepEqual(completeMention("@c ok", 2, n), { input: "@carol  ok", cursor: 7 });
	assert.equal(completeMention("a@c", 3, n), undefined);
	assert.equal(completeMention("@小", 2, ["小明", "小红", "bob"]), undefined);
	assert.deepEqual(completeMention("@小", 2, ["小明", "小明明"]), { input: "@小明", cursor: 3 });
	assert.deepEqual(completeMention("@小明", 3, ["小明", "bob"]), { input: "@小明 ", cursor: 4 });
});
