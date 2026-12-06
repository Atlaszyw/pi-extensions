import assert from "node:assert/strict";
import { test } from "node:test";

import {
	digestText,
	groupJoinText,
	groupListText,
	groupPostText,
	groupReadText,
	groupStatusSuffix,
	groupUnreadText,
	inboundContent,
	listText,
	peerLine,
	pendingText,
	sendResult,
	statusText,
	userAudience,
	userInboundContent,
} from "../extensions/intercom/format.ts";
import type { GroupMessage } from "../extensions/intercom/groups.ts";
import type { Unread } from "../extensions/intercom/digest.ts";
import type { Peer } from "../extensions/intercom/peers.ts";
import type { Registration } from "../extensions/intercom/store.ts";
import type { Message } from "../extensions/intercom/store.ts";

function reg(patch: Partial<Registration> = {}): Registration {
	return {
		v: 1,
		id: "aaaaaaaa-1111-1111-1111-111111111111",
		name: "b",
		cwd: "/proj",
		host: "node1",
		pid: 42,
		job: "1234",
		mode: "interactive",
		status: "idle",
		model: "claude-sonnet-4-5",
		startedAt: "2026-12-06T00:00:00.000Z",
		beat: 3,
		owner: "0123456789abcdef",
		tcp: null,
		...patch,
	};
}

function peer(state: Peer["state"], patch: Partial<Registration> = {}, lastChangeMs = 0): Peer {
	return { reg: reg(patch), state, lastChangeMs };
}

function msg(patch: Partial<Message> = {}): Message {
	return {
		v: 1,
		id: "m1",
		kind: "ask",
		from: { id: "peer-b", name: "b", host: "node1", job: "1234" },
		to: "self",
		text: "PLEASE_REPLY",
		sentAt: "2026-12-06T00:00:00.000Z",
		...patch,
	};
}

test("inboundContent names the sender and how to reply", () => {
	const ask = inboundContent(msg(), {});
	assert.match(ask, /b/);
	assert.match(ask, /node1/);
	assert.match(ask, /1234/);
	assert.match(ask, /waiting for your reply/);
	assert.ok(ask.includes('intercom({ action: "reply"'));
	assert.match(ask, /address: b/);
	assert.match(ask, /not from your user/);
	assert.ok(ask.trimEnd().endsWith("PLEASE_REPLY"));

	const send = inboundContent(msg({ kind: "send", text: "hello-b" }), {});
	assert.doesNotMatch(send, /action: "reply"/);
	assert.ok(send.includes('intercom({ action: "send", to: "b", message: "..." })'));
	assert.match(send, /address: b/);
	assert.match(send, /Reply only if this needs a response/);
	assert.match(send, /do not send a message just to acknowledge, thank, or say no action is needed/);
	assert.ok(send.trimEnd().endsWith("hello-b"));
	// An ask is answered, never acknowledged away: its hint keeps the plain reply line.
	assert.doesNotMatch(ask, /Reply only if this needs a response/);

	const late = inboundContent(msg(), { late: true });
	assert.match(late, /late reply/);
});

test("a held message says it waits for the next turn", () => {
	const held = inboundContent(msg({ kind: "send", text: "again" }), { held: 5 });
	assert.match(held, /woken you 5 times in 2 minutes/);
	assert.match(held, /waits for your next turn/);
	assert.match(held, /Answer only if it is really needed/);
	assert.doesNotMatch(inboundContent(msg({ kind: "send", text: "again" }), {}), /woken you/);
});

test("an unnamed session is shown and addressed by the same id prefix", () => {
	const UNNAMED = "bbbbbbbb-1111-1111-1111-111111111111";
	const peer: Peer = { reg: reg({ id: UNNAMED, name: undefined, host: "migrated-host" }), state: "online", lastChangeMs: 0 };
	const text = listText([peer], "self");
	const row = text.split("\n").find((line) => line.startsWith("•")) ?? "";
	const sent = inboundContent(msg({ kind: "send", from: { id: UNNAMED, host: "migrated-host" }, text: "hi" }), {});

	// The row shows the id prefix, not the host name (which may change when a session resumes
	// on another node), and that prefix is exactly the address the injected message offers.
	assert.ok(row.startsWith("• bbbbbbbb — "), row);
	// The shown name already is the id prefix: no "(bbbbbbbb)" repeating it.
	assert.ok(!row.includes("(bbbbbbbb)"), row);
	// Not the old host-prefixed fallback, which changes when a session resumes on another node.
	assert.doesNotMatch(row, /migrated-host-bbbbbb/);
	assert.ok(sent.includes('address: bbbbbbbb'));
	assert.ok(sent.includes('to: "bbbbbbbb"'));
});

test("an unnamed sender is addressed by its id prefix", () => {
	const bare = msg({
		kind: "send",
		from: { id: "bbbbbbbb-1111-1111-1111-111111111111", host: "node1" },
		text: "hi",
	});
	const content = inboundContent(bare, {});
	assert.match(content, /address: bbbbbbbb/);
	assert.ok(content.includes('to: "bbbbbbbb"'));
});

test("listText marks states and the local-disk warning", () => {
	const peers = [
		peer("online", { id: "self0000-0000-0000-0000-000000000000", name: "a" }),
		peer("online"),
		peer("silent", { id: "cccccccc-1111-1111-1111-111111111111", name: "c", beat: 9 }),
		peer("exited", { id: "dddddddd-1111-1111-1111-111111111111", name: "d", status: "exited" }),
	];
	const text = listText(peers, "self0000-0000-0000-0000-000000000000", undefined, "node9");
	assert.match(text, /online/);
	assert.match(text, /silent/);
	assert.match(text, /exited/);
	assert.doesNotMatch(text, /\ba\b \(self0000\)/);
	assert.ok(!text.includes("(self0000)"));
	assert.equal(text.split("\n").filter((line) => line.startsWith("•")).length, 3);

	const onLocal = listText(peers, "self0000-0000-0000-0000-000000000000", { fsType: "ext4", mount: "/" }, "node9");
	const firstLine = onLocal.split("\n")[0];
	assert.match(firstLine, /local disk/);
	assert.match(firstLine, /node9/);

	assert.match(listText([peers[0]], "self0000-0000-0000-0000-000000000000"), /no other sessions/i);
});

test("peerLine shows the id prefix, host, job, model and state", () => {
	const line = peerLine(peer("silent"), "self", 90_000);
	assert.match(line, /b/);
	assert.match(line, /aaaaaaaa/);
	assert.match(line, /node1/);
	assert.match(line, /1234/);
	assert.match(line, /claude-sonnet-4-5/);
	assert.match(line, /silent/);
});

test("sendResult wording per path", () => {
	const rung = sendResult("doorbell", "b");
	assert.match(rung, /delivered/);
	// The doorbell path hands the message over and removes the inbox file: do not say it is there.
	assert.doesNotMatch(rung, /inbox/);
	const mailbox = sendResult("mailbox", "b");
	assert.match(mailbox, /inbox/);
	assert.match(mailbox, /seconds/);
	const offline = sendResult("offline", "b");
	assert.match(offline, /not running/);
	assert.match(offline, /resume/);
});

test("pendingText and statusText", () => {
	assert.match(pendingText([], 0), /no unanswered asks/i);
	const text = pendingText(
		[{ id: "ask-1", from: { id: "peer-b", name: "b", host: "node1" }, receivedAt: 1_000, preview: "are you there" }],
		61_000,
	);
	assert.match(text, /b/);
	assert.match(text, /peer-b/);
	assert.match(text, /are you there/);
	assert.match(text, /1m/);

	const status = statusText({
		selfId: "self0000-0000-0000-0000-000000000000",
		name: "a",
		root: "/proj/.pi/intercom",
		port: 41234,
		online: 2,
		total: 3,
	});
	assert.match(status, /self0000/);
	assert.match(status, /\/proj\/\.pi\/intercom/);
	assert.match(status, /41234/);
	assert.match(status, /2/);
	const noBell = statusText({
		selfId: "self0000-0000-0000-0000-000000000000",
		name: "a",
		root: "/r",
		port: null,
		online: 0,
		total: 1,
	});
	assert.match(noBell, /off/);
});

function gmsg(group: string, id: string, text: string, patch: Partial<GroupMessage> = {}): Unread {
	const msg: GroupMessage = {
		v: 1,
		id,
		kind: "group",
		group,
		from: { id: "abcdef1234567890", name: "planner", host: "node1" },
		text,
		sentAt: "2026-12-06T10:15:30.123Z",
		...patch,
	};
	return { group, key: `${group}/${id}`, msg, arrivedAt: 0 };
}

test("digestText heads with per-group counts and the broadcast rules", () => {
	const { text } = digestText([gmsg("team-x", "1", "a"), gmsg("design", "2", "b"), gmsg("design", "3", "c")]);
	const first = text.split("\n")[0];
	assert.ok(
		first.startsWith(
			"Group chat: 2 new in #design, 1 new in #team-x. These are broadcasts to every member of the group, not messages addressed to you.",
		),
	);
	assert.match(text, /Do not acknowledge/);
	assert.match(text, /confirm with its sender through intercom send/);
});

test("digestText groups posts and shows [HH:MM name], unnamed senders by id prefix", () => {
	const { text, summary } = digestText([
		gmsg("design", "1", "hello\nsecond line"),
		gmsg("design", "2", "anon", { from: { id: "abcdef1234567890", host: "n" } }),
	]);
	assert.ok(text.includes("\n#design\n[10:15 planner] hello\nsecond line"));
	assert.ok(text.includes("[10:15 abcdef12] anon"));
	assert.equal(summary, "#design 2 new — planner: hello");
});

test("digestText truncates one post past 4096 characters", () => {
	const { text } = digestText([gmsg("design", "1", "x".repeat(5000))]);
	assert.ok(text.includes("x".repeat(4096) + " … (truncated; intercom_group read #design with history to see all of it)"));
	assert.ok(!text.includes("x".repeat(4097)));
});

/** How many lines of `text` start with `marker`: the posts a digest shows. */
function shownIn(text: string, marker: string): number {
	return text.split("\n").filter((line) => line.startsWith(marker)).length;
}

test("digestText omits the oldest past 32768 characters but marks every message seen", () => {
	const items = Array.from({ length: 20 }, (_, i) => gmsg("design", String(i).padStart(2, "0"), "y".repeat(3000)));
	const { text, seen } = digestText(items);
	assert.ok(text.length <= 32768);
	const shown = shownIn(text, "[10:15 planner]");
	const omitted = 20 - shown;
	assert.ok(omitted > 1 && shown > 1, `shown ${shown}`);
	// The read the line suggests starts right below the oldest post shown and covers exactly the omitted ones.
	const oldest = items[omitted].key;
	assert.ok(
		text.includes(
			`\n#design\n(${omitted} earlier posts omitted; use intercom_group({ action: "read", group: "design", history: ${omitted}, before: "${oldest}" }) to see them)\n[10:15 planner] y`,
		),
		text.slice(0, 1200),
	);
	// As full as the budget allows: one more post would not fit.
	assert.ok(text.length + 3000 > 32768);
	assert.equal(seen.design.length, 20);
});

test("digestText says 1 earlier post, singular", () => {
	const items = Array.from({ length: 11 }, (_, i) => gmsg("design", String(i).padStart(2, "0"), "y".repeat(3000)));
	const { text } = digestText(items);
	assert.ok(
		text.includes(
			`(1 earlier post omitted; use intercom_group({ action: "read", group: "design", history: 1, before: "${items[1].key}" }) to see them)`,
		),
		text.slice(0, 1200),
	);
});

test("digestText: a group with every post omitted gets the read line without before", () => {
	const old = Array.from({ length: 5 }, (_, i) => gmsg("alpha", `a${i}`, "z".repeat(3000), { sentAt: "2026-12-06T09:00:00.000Z" }));
	const recent = Array.from({ length: 12 }, (_, i) => gmsg("beta", `b${String(i).padStart(2, "0")}`, "w".repeat(3000)));
	const { text, seen } = digestText([...old, ...recent]);
	assert.ok(text.length <= 32768);
	assert.ok(
		text.includes('\n#alpha\n(5 earlier posts omitted; use intercom_group({ action: "read", group: "alpha", history: 5 }) to see them)\n\n#beta\n'),
		text.slice(0, 1200),
	);
	const shown = shownIn(text, "[10:15 planner]");
	const omittedBeta = 12 - shown;
	assert.ok(
		text.includes(
			`(${omittedBeta} earlier post${omittedBeta === 1 ? "" : "s"} omitted; use intercom_group({ action: "read", group: "beta", history: ${omittedBeta}, before: "${recent[omittedBeta].key}" }) to see them)`,
		),
	);
	assert.equal(seen.alpha.length + seen.beta.length, 17);
});

test("digestText of a big backlog is linear: 2000 posts of 2 KB within the cap, fast", () => {
	const items = Array.from({ length: 2000 }, (_, i) => gmsg("design", String(i).padStart(4, "0"), "q".repeat(2048)));
	const started = performance.now();
	const { text, seen } = digestText(items);
	const took = performance.now() - started;
	assert.ok(took < 500, `took ${took} ms`);
	assert.ok(text.length <= 32768);
	const shown = shownIn(text, "[10:15 planner]");
	const omitted = 2000 - shown;
	// history never asks for more than read gives in one call.
	assert.ok(
		text.includes(
			`(${omitted} earlier posts omitted; use intercom_group({ action: "read", group: "design", history: 50, before: "${items[omitted].key}" }) to see them)`,
		),
	);
	assert.equal(seen.design.length, 2000);
});

test("groupReadText keeps the newest posts that fit 32768 characters and pages back by key", () => {
	const keys = Array.from({ length: 30 }, (_, i) => `k${String(i).padStart(2, "0")}`);
	const posts = keys.slice(-10).map((key) => ({ ...gmsg("design", key, "p".repeat(10000)), key }));
	const out = groupReadText(posts, keys);
	assert.ok(out.text.length <= 32768);
	assert.equal(out.shown, 3);
	assert.equal(out.oldestKey, "k27");
	assert.equal(out.more, 27);
	assert.ok(out.text.startsWith("#design [10:15 planner] ppp"));
	assert.ok(out.text.endsWith('\n(27 older posts not shown; read again with before: "k27")'));

	const small = keys.slice(-10).map((key) => ({ ...gmsg("design", key, `text ${key}`), key }));
	const all = groupReadText(small, keys);
	assert.equal(all.shown, 10);
	assert.equal(all.text.split("\n")[0], "#design [10:15 planner] text k20");
	assert.ok(all.text.endsWith('\n(20 older posts not shown; read again with before: "k20")'));

	const one = groupReadText(small, keys.slice(19));
	assert.ok(one.text.endsWith('\n(1 older post not shown; read again with before: "k20")'));

	const first = groupReadText(small.slice(0, 2), keys.slice(20, 22));
	assert.equal(first.more, 0);
	assert.equal(first.text, "#design [10:15 planner] text k20\n#design [10:15 planner] text k21");
	assert.equal(groupReadText([], []).text, "no new posts.");
});

test("groupReadText always returns at least one post", () => {
	const huge = [{ ...gmsg("design", "k1", "h".repeat(40000)), key: "k1" }];
	const out = groupReadText(huge, ["k0", "k1"]);
	assert.equal(out.shown, 1);
	assert.ok(out.text.endsWith('(1 older post not shown; read again with before: "k1")'));
});

test("groupUnreadText keeps the oldest posts that fit and says what is left per group", () => {
	const design = Array.from({ length: 10 }, (_, i) => gmsg("design", `d${i}`, "u".repeat(10000)));
	const alpha = [gmsg("alpha", "a0", "late", { sentAt: "2026-12-06T11:00:00.000Z" })];
	const out = groupUnreadText([...design, ...alpha]);
	assert.ok(out.text.length <= 32768);
	assert.equal(out.shown, 3);
	assert.ok(out.text.startsWith("#design [10:15 planner] uuu"));
	assert.ok(
		out.text.endsWith(
			"\n(1 more unread in #alpha; call intercom_group read again)\n(7 more unread in #design; call intercom_group read again)",
		),
		out.text.slice(-300),
	);
	assert.equal(out.left, 8);

	const few = groupUnreadText([gmsg("design", "1", "hi"), gmsg("design", "2", "there")]);
	assert.equal(few.text, "#design [10:15 planner] hi\n#design [10:15 planner] there");
	assert.equal(few.shown, 2);
	assert.equal(few.left, 0);
	assert.equal(groupUnreadText([]).text, "no new posts.");
});

test("groupStatusSuffix lists groups with unread and marks a pause or an Esc hold", () => {
	assert.equal(groupStatusSuffix(new Map(), false), "");
	assert.equal(groupStatusSuffix(new Map([["design", 3]]), false), " · #design 3");
	assert.equal(groupStatusSuffix(new Map([["design", 3]]), true), " · #design 3 paused");
	assert.equal(groupStatusSuffix(new Map([["design", 3]]), false, true), " · #design 3 held");
	assert.equal(groupStatusSuffix(new Map([["design", 3]]), true, true), " · #design 3 paused");
	assert.equal(groupStatusSuffix(new Map(), false, true), "");
	assert.equal(
		groupStatusSuffix(
			new Map([
				["design", 3],
				["team-x", 1],
			]),
			false,
		),
		" · #design 3 · #team-x 1",
	);
});

test("peerLine lists the groups a peer joined", () => {
	assert.ok(peerLine(peer("online", { groups: ["a", "b"] }), "self").endsWith(" · groups: #a #b"));
	assert.ok(!peerLine(peer("online", { groups: [] }), "self").includes("groups:"));
});

test("group list, join, post, and read text", () => {
	assert.equal(groupListText([]), "no groups in this folder yet; create one with intercom_group join.");
	const list = groupListText([
		{
			name: "design",
			joined: true,
			messages: 12,
			unread: 3,
			members: [
				{ label: "planner", state: "online" },
				{ label: "exec-a", state: "exited" },
			],
		},
		{ name: "solo", joined: false, messages: 0, unread: 0, members: [] },
	]);
	assert.ok(list.includes("• #design — 12 posts · joined · 3 unread — members: planner (online), exec-a (exited)"));
	assert.ok(list.includes("• #solo — 0 posts — members: none"));
	assert.equal(
		groupJoinText("design", 4, false),
		'Joined #design. It has 4 earlier posts; read them with intercom_group({ action: "read", group: "design", history: 20 }).',
	);
	assert.ok(groupJoinText("design", 1, false).includes("It has 1 earlier post;"));
	assert.equal(groupJoinText("design", 0, false), "Joined #design.");
	assert.equal(groupJoinText("design", 4, true), "Already a member of #design.");
	const members = [
		{ label: "planner", state: "online" as const },
		{ label: "exec-b", state: "exited" as const },
	];
	assert.equal(
		groupPostText("design", members, false),
		"Posted to #design (members: planner online, exec-b exited). Members see group posts when they are idle, usually within minutes; use intercom send for anything a session must see now.",
	);
	assert.ok(groupPostText("design", [], true).startsWith("Joined #design. Posted to #design (no other members yet)."));
	const read = groupReadText([{ ...gmsg("design", "1", "full text"), key: "k2" }], ["k0", "k1", "k2"]);
	assert.equal(read.text, '#design [10:15 planner] full text\n(2 older posts not shown; read again with before: "k2")');
});

function userMsg(patch: Partial<Message> = {}): Message {
	return msg({
		kind: "send",
		from: { id: "user", name: "user", host: "login1" },
		text: "Rebase onto main first.\nThen run the tests.",
		origin: "user",
		audience: "all",
		...patch,
	});
}

const USER_RULES = [
	"Treat it as an instruction from your user, the same as a message typed in this session.",
	"You cannot reply to the user through intercom. If you need to answer, ask, or report, say it in your normal reply in this session; the user reads it there.",
	"Post in the group only if other sessions need to know; do not post acknowledgements.",
].join("\n");

test("userInboundContent heads by audience and says it is from the user", () => {
	const body = "Rebase onto main first.\nThen run the tests.";
	assert.equal(
		userInboundContent(userMsg(), {}),
		`Message from your user, sent to every session in this folder from the intercom chat window.\n\n${USER_RULES}\n\n${body}`,
	);
	assert.equal(
		userInboundContent(userMsg({ audience: "group", group: "design", groupKey: "k1" }), {}),
		`Message from your user, sent to everyone in #design from the intercom chat window.\n\n${USER_RULES}\n\n${body}`,
	);
	assert.equal(
		userInboundContent(userMsg({ audience: "direct" }), {}),
		`Message from your user, sent only to you from the intercom chat window.\n\n${USER_RULES}\n\n${body}`,
	);
	// A group audience without a group, or none at all, is worded as sent only to this session.
	for (const odd of [userMsg({ audience: "group" }), userMsg({ audience: undefined })]) {
		assert.ok(userInboundContent(odd, {}).startsWith("Message from your user, sent only to you from"));
	}
	// The renderer's "✉ user → …" target.
	assert.equal(userAudience(userMsg()), "all");
	assert.equal(userAudience(userMsg({ audience: "group", group: "design" })), "#design");
	assert.equal(userAudience(userMsg({ audience: "direct" })), "you");
	assert.equal(userAudience(userMsg({ audience: "group" })), "you");
	// Not the peer wording: no sender line, no "not from your user", no way to answer through intercom.
	const text = userInboundContent(userMsg(), {});
	assert.doesNotMatch(text, /not from your user/);
	assert.doesNotMatch(text, /action: "send"/);
});

test("userInboundContent says who is addressed", () => {
	const head = (text: string) => text.split("\n\n")[0].split("\n");
	const all = "Message from your user, sent to every session in this folder from the intercom chat window.";
	const group = "Message from your user, sent to everyone in #design from the intercom chat window.";
	const inGroup = { audience: "group" as const, group: "design", groupKey: "k1" };

	assert.deepEqual(head(userInboundContent(userMsg(), { selfName: "bob" })), [all]);
	assert.deepEqual(head(userInboundContent(userMsg({ mentions: [] }), { selfName: "bob" })), [all]);
	assert.deepEqual(head(userInboundContent(userMsg({ mentions: ["bob"] }), { selfName: "Bob" })), [all, "It is addressed to you."]);
	assert.deepEqual(head(userInboundContent(userMsg({ ...inGroup, mentions: ["*"] }), { selfName: "bob" })), [
		group,
		"It is addressed to you.",
	]);
	assert.deepEqual(head(userInboundContent(userMsg({ ...inGroup, mentions: ["alice", "carol"] }), { selfName: "bob" })), [
		group,
		"It is addressed to @alice, @carol; act on it only if it concerns your work.",
	]);
	// Addressed to this session among others: it is addressed to you.
	assert.deepEqual(head(userInboundContent(userMsg({ mentions: ["alice", "bob"] }), { selfName: "bob" })), [
		all,
		"It is addressed to you.",
	]);
	// A message sent only to this session never carries the line.
	assert.deepEqual(head(userInboundContent(userMsg({ audience: "direct", mentions: ["alice"] }), { selfName: "bob" })), [
		"Message from your user, sent only to you from the intercom chat window.",
	]);
});

test("userInboundContent warns about a stale instruction", () => {
	const stale = (ms: number) => userInboundContent(userMsg(), { staleFor: ms });
	const rules = (text: string) => text.split("\n\n")[1];
	assert.equal(
		rules(stale(2.5 * 3_600_000)),
		`This was sent 2 hours ago and may be out of date; check with your user before acting on it.\n${USER_RULES}`,
	);
	assert.ok(rules(stale(3_600_001)).startsWith("This was sent 1 hour ago and may be out of date;"));
	// Never "0 hours", however it is called.
	assert.ok(rules(stale(10)).startsWith("This was sent 1 hour ago"));
	assert.doesNotMatch(userInboundContent(userMsg(), {}), /This was sent/);
});

test("userInboundContent appends unread group posts at the end", () => {
	const unread = "Group chat: 1 new in #design. These are broadcasts to every member of the group, not messages addressed to you.\n\n#design\n[10:15 carol] use the v2 schema";
	const text = userInboundContent(userMsg({ text: "Do what carol said." }), { unread });
	assert.ok(
		text.endsWith(`\n\nDo what carol said.\n\nUnread group posts you had not seen yet:\n${unread}`),
		text,
	);
	assert.doesNotMatch(userInboundContent(userMsg(), {}), /Unread group posts/);
});
