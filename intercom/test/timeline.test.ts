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
	return { key: `l:${n}`, sentAt, from: "a", to: "b", text: `m${n}`, fromUser: false, source: { kind: "log", from: "a", to: "b" }, ...over };
}

function peer(id: string, name: string | undefined, state: Peer["state"] = "online"): Peer {
	return { reg: { id, name } as Registration, state, lastChangeMs: 0 };
}

test("entries from posts and log copies show who to whom, the user as you", () => {
	const post: GroupMessage = {
		v: 1, id: "p1", kind: "group", group: "design", from: { id: "aaaaaaaa-1111", host: "h" },
		text: "FYI", sentAt: "2026-12-06T10:15:00.000Z",
	};
	const p = entryFromPost("design", "k1", post, names);
	assert.deepEqual(p, {
		key: "g:design:k1", sentAt: post.sentAt, from: "alice", to: "#design", text: "FYI", fromUser: false,
		source: { kind: "post", group: "design" },
	});

	const toAll = entryFromLog("k2", logMsg({ from: { id: "user", host: "h" }, to: "*", origin: "user" }), names);
	assert.equal(toAll.key, "l:k2");
	assert.equal(toAll.from, "you");
	assert.equal(toAll.to, "everyone");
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

test("Timeline follows the bottom and a long entry can be read from its first line", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2)]);
	const m = (i: number) => (i === 1 ? 20 : 3); // entry 2 is 20 lines tall
	assert.ok(t.atBottom());
	assert.deepEqual(t.window(6, m), { first: 1, skip: 14 });
	assert.equal(t.scrollBy(-14, 6, m), false);
	assert.deepEqual(t.window(6, m), { first: 1, skip: 0 });
	assert.equal(t.scrollBy(-3, 6, m), false);
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
	assert.equal(t.scrollBy(-1, 6, m), true);
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
	assert.ok(!t.atBottom());
});

test("a scrolled view stays put when entries arrive above or below", () => {
	const t = new Timeline();
	t.add([entry(10), entry(11), entry(12), entry(13)]);
	const m = () => 3;
	t.add([entry(14)]);
	assert.equal(t.unseenBelow(), 0, "nothing is unseen while following");
	assert.equal(t.scrollBy(-1, 6, m), false);
	assert.deepEqual(t.window(6, m), { first: 2, skip: 2 });
	t.add([entry(15), entry(16)]);
	t.add([entry(1)]); // older, lands at index 0
	const w = t.window(6, m);
	assert.equal(t.entries()[w.first].key, "l:12");
	assert.equal(w.skip, 2);
	assert.equal(t.unseenBelow(), 2);
	assert.equal(t.atBottom(), false);
});

test("scrolling down to the last line follows the bottom again and clears unseen", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2), entry(3), entry(4)]);
	const m = () => 3;
	t.scrollBy(-4, 6, m);
	t.add([entry(5)]);
	assert.equal(t.unseenBelow(), 1);
	assert.equal(t.scrollBy(3, 6, m), false);
	assert.equal(t.atBottom(), false, "still lines below");
	t.scrollBy(100, 6, m);
	assert.ok(t.atBottom());
	assert.equal(t.unseenBelow(), 0);
	assert.deepEqual(t.window(6, m), { first: 3, skip: 0 });
	assert.equal(t.scrollBy(5, 6, m), false, "down while following does nothing");
	assert.ok(t.atBottom());

	t.scrollBy(-2, 6, m);
	t.add([entry(6)]);
	t.toBottom();
	assert.ok(t.atBottom());
	assert.equal(t.unseenBelow(), 0);
});

test("toTop shows the oldest loaded line and stops following", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2), entry(3), entry(4)]);
	const m = () => 3;
	t.toTop();
	assert.ok(!t.atBottom());
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
	t.add([entry(5)]);
	assert.equal(t.unseenBelow(), 1, "news below is counted while stopped at the top");
	const short = new Timeline();
	short.add([entry(1)]);
	short.toTop();
	short.window(6, m);
	assert.ok(short.atBottom(), "a timeline that fits goes on following the bottom");
});

test("a timeline shorter than the viewport reports the top without leaving the bottom", () => {
	const t = new Timeline();
	t.add([entry(1)]);
	const m = () => 2;
	assert.equal(t.scrollBy(-1, 6, m), true);
	assert.ok(t.atBottom());
	assert.equal(t.unseenBelow(), 0);
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
	assert.equal(new Timeline().scrollBy(-1, 6, m), true, "an empty timeline is at its top too");
});

test("the anchor line is clamped when its entry gets shorter", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2), entry(3)]);
	const tall = () => 10;
	t.scrollBy(-100, 6, tall);
	t.scrollBy(5, 6, tall);
	assert.deepEqual(t.window(6, tall), { first: 0, skip: 5 });
	assert.deepEqual(t.window(4, () => 3), { first: 0, skip: 2 });
});

test("a stopped view whose entry fell off the timeline restarts at the oldest entry", () => {
	const t = new Timeline({ max: 3 });
	t.add([entry(1), entry(2), entry(3)]);
	const m = () => 5;
	assert.deepEqual(t.window(4, m), { first: 2, skip: 1 });
	assert.equal(t.scrollBy(-100, 4, m), true);
	assert.deepEqual(t.window(4, m), { first: 0, skip: 0 });
	t.add([entry(4), entry(5)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:3", "l:4", "l:5"]);
	assert.deepEqual(t.window(4, m), { first: 0, skip: 0 });
	assert.equal(t.atBottom(), false);
	assert.equal(t.unseenBelow(), 2);
});

test("a stopped view switches to following when what is left below fits", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2), entry(3)]);
	t.scrollBy(-12, 6, () => 10);
	assert.equal(t.atBottom(), false);
	t.add([entry(4)]);
	assert.equal(t.unseenBelow(), 1);
	assert.deepEqual(t.window(6, () => 1), { first: 0, skip: 0 });
	assert.ok(t.atBottom());
	assert.equal(t.unseenBelow(), 0);
});

test("Timeline drops the oldest entries past its limit", () => {
	const t = new Timeline({ max: 3 });
	t.add([entry(1), entry(2), entry(3), entry(4), entry(5)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:3", "l:4", "l:5"]);
	t.add([entry(6)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:4", "l:5", "l:6"]);
});

test("All offers everyone and every running session, its leaders starred", () => {
	const members = new Map([["design", ["id-d", "id-e"]]]);
	const out = targetsFor("all", members, [
		peer("id-c", "carol"),
		peer("id-a", "alice"),
		peer("bbbbbbbb-1", undefined),
		peer("id-d", "dave"),
		peer("id-e", "erin"),
		peer("id-x", "xavier", "exited"),
		peer("id-s", "silas", "silent"),
	], new Set(), new Set(["id-d"]));
	assert.deepEqual(out, [
		{ label: "everyone", target: { kind: "all" } },
		{ label: "alice", target: { kind: "direct", id: "id-a" } },
		{ label: "bbbbbbb1", target: { kind: "direct", id: "bbbbbbbb-1" } },
		{ label: "carol", target: { kind: "direct", id: "id-c" } },
		{ label: "dave", target: { kind: "direct", id: "id-d" }, leader: true },
		{ label: "erin", target: { kind: "direct", id: "id-e" } },
	]);
});

test("a group tab offers the group and its running members", () => {
	const members = new Map([["design", ["id-e", "id-d", "id-s", "id-old"]], ["ops", ["id-o"]]]);
	const out = targetsFor("#design", members, [
		peer("id-a", "alice"),
		peer("id-d", "dave"),
		peer("id-e", "erin"),
		peer("id-s", "silas", "silent"),
		peer("id-o", "olga"),
		peer("id-old", "dave"),
	], new Set(["id-old"]));
	assert.deepEqual(out, [
		{ label: "#design", target: { kind: "group", group: "design" } },
		{ label: "dave", target: { kind: "direct", id: "id-d" } },
		{ label: "erin", target: { kind: "direct", id: "id-e" } },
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

test("a control copy shows its op as the kind", () => {
	const from = { id: "aaaaaaaa-1111", host: "h" };
	const rename = entryFromLog("k9", logMsg({ kind: "control", op: "rename", name: "tester", text: "", from, to: "bbbbbbbb-2222" }), names);
	assert.equal(rename.kind, "rename");
	assert.equal(rename.text, "tester");
	assert.equal(rename.from, "alice");
	const fresh = entryFromLog("k10", logMsg({ kind: "control", op: "new", text: "start on the tests", from, to: "bbbbbbbb-2222" }), names);
	assert.equal(fresh.kind, "new");
	assert.equal(fresh.text, "start on the tests");
});

test("targetsFor leaves out sessions that were taken over", () => {
	// Taken over and yet running again (the user resumed it): still not a target of its own.
	const peers = [peer("aaaaaaaa-1111", "b"), peer("bbbbbbbb-2222", "b"), peer("cccccccc-3333", "c")];
	const labels = targetsFor("all", new Map(), peers, new Set(["aaaaaaaa-1111"])).map((t) => t.label);
	assert.deepEqual(labels, ["everyone", "b", "c"]);
});

/** Ten entries, two lines each, viewed 4 rows tall and stopped on line 1 of l:5. */
function stoppedOnFive(): { t: Timeline; m: (i: number) => number } {
	const t = new Timeline();
	t.add(Array.from({ length: 10 }, (_, i) => entry(i + 1)));
	const m = () => 2;
	t.window(4, m);
	t.scrollBy(-7, 4, m);
	assert.deepEqual(t.window(4, m), { first: 4, skip: 1 });
	return { t, m };
}

test("replace keeps the reader's place and counts nothing new", () => {
	const { t, m } = stoppedOnFive();
	t.add([entry(11)]);
	assert.equal(t.unseenBelow(), 1);
	t.replace([entry(0), ...t.entries(), entry(12)]);
	assert.equal(t.entries()[5].key, "l:5");
	assert.deepEqual(t.window(4, m), { first: 5, skip: 1 });
	assert.equal(t.unseenBelow(), 1);
	assert.equal(t.atBottom(), false);
});

test("replace moves a reader whose entry left to the next entry still there", () => {
	const { t, m } = stoppedOnFive();
	t.replace(t.entries().filter((e) => e.key !== "l:5"));
	assert.equal(t.entries()[t.window(4, m).first].key, "l:6");
	assert.equal(t.window(4, m).skip, 0);

	const other = stoppedOnFive();
	other.t.replace(other.t.entries().filter((e) => e.key < "l:5" && e.key !== "l:10"));
	assert.equal(other.t.atBottom(), true);
});

test("replace keeps at most max entries, the newest", () => {
	const t = new Timeline({ max: 3 });
	t.replace([entry(4), entry(1), entry(3), entry(2), entry(3)]);
	assert.deepEqual(t.entries().map((e) => e.key), ["l:2", "l:3", "l:4"]);
});
