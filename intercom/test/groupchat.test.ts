/** Unit test of the group chat runtime against a temp folder (plain node, no pi): node --test test/groupchat.test.ts */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { GroupChat, GROUP_MESSAGE_TYPE, GROUP_STATE_ENTRY, type GroupHost } from "../extensions/intercom/groupchat.ts";
import { writeGroupMessage, type GroupMessage } from "../extensions/intercom/groups.ts";

test("restore ignores group names that are not valid", () => {
	const root = mkdtempSync(join(tmpdir(), "intercom-groupchat-"));
	try {
		const selfId = "self-1";
		const host = {
			root,
			selfId,
			print: false,
			idle: () => false,
			busy: () => false,
			noteWake: () => {},
			stopped: () => false,
			peers: () => [],
			refreshRoster: async () => "ok",
			membership: () => undefined,
			rosterGroups: () => [],
			refreshStatus: () => {},
			notify: () => {},
			reportError: () => {},
		} as unknown as GroupHost;
		const chat = new GroupChat(host, {
			pollMs: 1000,
			timing: { quietMs: 300, maxWaitMs: 1500, wakeGapMs: 2000, maxWakes: 3, forceMs: 10000 },
		});
		const join = (group: string) => ({
			type: "custom",
			customType: GROUP_STATE_ENTRY,
			data: { v: 1, sid: selfId, op: "join", group, seen: [] },
		});
		chat.restore([
			join("../sessions"),
			join("Design"),
			join("#ops"),
			join(" team"),
			join("design"),
			{
				type: "custom_message",
				customType: GROUP_MESSAGE_TYPE,
				details: { v: 1, sid: selfId, seen: { "../sessions": ["x"] }, summary: "" },
			},
		]);
		assert.equal(chat.current(), "design");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

/**
 * A GroupChat on a temp folder with a recording host. `idle` and `busy` are false unless the
 * test says otherwise, so nothing is delivered; `now` replaces the chat's clock.
 */
function fixture(
	opts: {
		idle?: () => boolean;
		busy?: () => boolean;
		now?: () => number;
		refreshRoster?: () => Promise<"ok" | "missing" | "invalid">;
	} = {},
) {
	const root = mkdtempSync(join(tmpdir(), "intercom-groupchat-"));
	const selfId = "self-1";
	const records: { customType: string; data: any }[] = [];
	const sent: { content: string; details: any; options: unknown }[] = [];
	const notices: { text: string; level?: string }[] = [];
	const errors: unknown[] = [];
	let refreshes = 0;
	let wakes = 0;
	/** The group the roster puts this session in; `enter` changes it and syncs. */
	let group: string | undefined;
	const host = {
		pi: {
			appendEntry: (customType: string, data: unknown) => records.push({ customType, data }),
			sendMessage: (message: { content: string; details?: unknown }, options: unknown) =>
				sent.push({ content: message.content, details: message.details, options }),
		},
		root,
		selfId,
		print: false,
		idle: opts.idle ?? (() => false),
		busy: opts.busy ?? (() => false),
		noteWake: () => {
			wakes++;
		},
		stopped: () => false,
		from: () => ({ id: selfId, name: "me", host: "node1" }),
		peers: () => [],
		refreshRoster: opts.refreshRoster ?? (async () => "ok"),
		membership: () => (group === undefined ? undefined : { group, role: "member", leaderId: "lead-1", members: ["lead-1", selfId] }),
		rosterGroups: () => (group === undefined ? [] : [group]),
		refreshStatus: () => {
			refreshes++;
		},
		notify: (text: string, level?: string) => notices.push({ text, level }),
		reportError: (error: unknown) => errors.push(error),
	} as unknown as GroupHost;
	const timing = { quietMs: 300, maxWaitMs: 1500, wakeGapMs: 2000, maxWakes: 3, forceMs: 10000 };
	const chat = new GroupChat(host, { pollMs: 1000, timing, ...(opts.now ? { now: opts.now } : {}) });
	let n = 0;
	/** A post from another session, each one a second after the last so keys sort in write order. */
	const post = async (group: string, text: string): Promise<string> => {
		const msg: GroupMessage = {
			v: 1,
			id: `post-${String(n).padStart(3, "0")}`,
			kind: "group",
			group,
			from: { id: "peer-1", name: "peer", host: "node2" },
			text,
			sentAt: new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + n * 1000).toISOString(),
		};
		n++;
		return await writeGroupMessage(root, msg);
	};
	/** The user puts this session in `name` (or in no group): the roster changes, then the chat follows it. */
	const enter = async (name: string | undefined) => {
		group = name;
		await chat.sync(name);
	};
	const seenRecords = () => records.filter((r) => r.data.op === "seen").map((r) => ({ group: r.data.group, keys: r.data.keys }));
	return {
		root,
		host,
		timing,
		chat,
		enter,
		post,
		records,
		seenRecords,
		sent,
		notices,
		errors,
		refreshes: () => refreshes,
		wakes: () => wakes,
		done: () => rmSync(root, { recursive: true, force: true }),
	};
}

test("read without history returns the oldest unread that fit the budget and marks only those seen", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const keys: string[] = [];
		for (let i = 0; i < 10; i++) keys.push(await f.post("design", `${i} ${"u".repeat(10000)}`));

		const first = await f.chat.read();
		assert.equal(first.isError, undefined);
		assert.ok(first.text.length <= 32768, String(first.text.length));
		assert.ok(first.text.startsWith("#design [10:00 peer] 0 uuu"));
		assert.ok(first.text.endsWith("\n(7 more unread in #design; call intercom_group read again)"), first.text.slice(-300));
		assert.equal(first.details.count, 3);
		assert.equal(first.details.more, 7);
		assert.deepEqual(f.seenRecords(), [{ group: "design", keys: keys.slice(0, 3) }]);
		assert.equal(f.chat.statusSuffix(), " · #design 7");

		const second = await f.chat.read();
		assert.ok(second.text.startsWith("#design [10:00 peer] 3 uuu"));
		assert.ok(second.text.endsWith("\n(4 more unread in #design; call intercom_group read again)"));
		assert.deepEqual(f.seenRecords().at(-1), { group: "design", keys: keys.slice(3, 6) });

		const third = await f.chat.read();
		assert.ok(third.text.startsWith("#design [10:00 peer] 6 uuu"));
		assert.equal(third.details.more, 1);
		const last = await f.chat.read();
		assert.ok(last.text.startsWith("#design [10:00 peer] 9 uuu"));
		assert.equal(last.details.more, 0);
		assert.deepEqual(f.seenRecords().at(-1), { group: "design", keys: [keys[9]] });
		assert.equal((await f.chat.read()).text, "no new posts.");
		assert.equal(f.chat.statusSuffix(), "");
	} finally {
		f.done();
	}
});

test("read with history pages back with before, and stays within the budget", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const keys: string[] = [];
		for (let i = 0; i < 30; i++) keys.push(await f.post("design", `post-${String(i).padStart(2, "0")}`));

		const page1 = await f.chat.read(10);
		const lines1 = page1.text.split("\n");
		assert.equal(lines1.length, 11);
		assert.equal(lines1[0], "#design [10:00 peer] post-20");
		assert.equal(lines1[9], "#design [10:00 peer] post-29");
		assert.equal(lines1[10], `(20 older posts not shown; read again with before: "${keys[20]}")`);
		assert.equal(page1.details.more, 20);
		assert.equal(page1.details.oldest, keys[20]);

		const page2 = await f.chat.read(10, keys[20]);
		const lines2 = page2.text.split("\n");
		assert.equal(lines2[0], "#design [10:00 peer] post-10");
		assert.equal(lines2[9], "#design [10:00 peer] post-19");
		assert.equal(lines2[10], `(10 older posts not shown; read again with before: "${keys[10]}")`);

		const page3 = await f.chat.read(50, keys[10]);
		const lines3 = page3.text.split("\n");
		assert.equal(lines3.length, 10);
		assert.equal(lines3[0], "#design [10:00 peer] post-00");
		assert.equal(page3.details.more, 0);

		// A key that sorts before everything: nothing older.
		assert.equal((await f.chat.read(5, "0")).text, "no new posts.");
	} finally {
		f.done();
	}
});

test("read with history keeps the newest posts that fit and marks only those seen", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const keys: string[] = [];
		for (let i = 0; i < 10; i++) keys.push(await f.post("design", `${i} ${"h".repeat(10000)}`));
		const r = await f.chat.read(10);
		assert.ok(r.text.length <= 32768, String(r.text.length));
		assert.ok(r.text.startsWith("#design [10:00 peer] 7 hhh"));
		assert.ok(r.text.endsWith(`\n(7 older posts not shown; read again with before: "${keys[7]}")`));
		assert.equal(r.details.count, 3);
		assert.deepEqual(f.seenRecords(), [{ group: "design", keys: keys.slice(7) }]);
	} finally {
		f.done();
	}
});

test("read: before needs history", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const noHistory = await f.chat.read(undefined, "20261206T100000000Z-x");
		assert.equal(noHistory.isError, true);
		assert.equal(noHistory.text, "before needs history");
		assert.equal(f.records.filter((r) => r.data.op === "seen").length, 0);
	} finally {
		f.done();
	}
});

test("a group entry that cannot be read three polls in a row is skipped with one warning", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		// A directory where a post file should be: reading it throws every time.
		const stuck = join(f.root, "groups", "design", "20261206T100000000Z-stuck.json");
		mkdirSync(stuck);
		await f.chat.poll();
		await f.chat.poll();
		assert.equal(f.errors.length, 2);
		assert.equal(f.notices.length, 0);
		await f.chat.poll();
		assert.equal(f.errors.length, 2);
		assert.deepEqual(
			f.notices.map((n) => n.text),
			["intercom skipped an unreadable group post in #design (20261206T100000000Z-stuck)"],
		);
		for (let i = 0; i < 5; i++) await f.chat.poll();
		assert.equal(f.errors.length, 2, "no more retries");
		assert.equal(f.notices.length, 1, "warned once");
	} finally {
		f.done();
	}
});

test("a failure count starts over when the entry goes missing", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const stuck = join(f.root, "groups", "design", "20261206T100000000Z-flaky.json");
		mkdirSync(stuck);
		await f.chat.poll();
		await f.chat.poll();
		rmSync(stuck, { recursive: true });
		await f.chat.poll();
		mkdirSync(stuck);
		await f.chat.poll();
		await f.chat.poll();
		assert.equal(f.errors.length, 4);
		assert.equal(f.notices.length, 0, "two failures after the reset are not three in a row");
		await f.chat.poll();
		assert.equal(f.notices.length, 1);
	} finally {
		f.done();
	}
});

test("the status suffix says held while an Esc hold keeps digests back", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		await f.post("design", "hello");
		await f.chat.poll();
		assert.equal(f.chat.statusSuffix(), " · #design 1");
		const before = f.refreshes();
		f.chat.settled(true);
		assert.equal(f.chat.statusSuffix(), " · #design 1 held");
		assert.ok(f.refreshes() > before, "the status line is redrawn");
		const held = f.refreshes();
		f.chat.userTyped();
		assert.equal(f.chat.statusSuffix(), " · #design 1");
		assert.ok(f.refreshes() > held, "and redrawn again when the hold ends");
		f.chat.settled(true);
		f.chat.settled(false);
		assert.equal(f.chat.statusSuffix(), " · #design 1");
	} finally {
		f.done();
	}
});

test("markSeen records a seen entry only for a joined group", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		const key = await f.post("design", "the user's words, also delivered to the inbox");
		f.chat.markSeen("design", key);
		f.chat.markSeen("ops", "20261206T100000000Z-x");
		assert.deepEqual(f.seenRecords(), [{ group: "design", keys: [key] }]);
		await f.chat.poll();
		assert.equal(f.chat.statusSuffix(), "", "never counted as unread");

		// The record alone keeps it seen in a session restored from the record.
		const again = new GroupChat(f.host, { pollMs: 1000, timing: f.timing });
		again.restore(f.records.map((r) => ({ type: "custom", customType: r.customType, data: r.data })));
		await again.poll();
		assert.equal(again.statusSuffix(), "");
	} finally {
		f.done();
	}
});

test("takeUnread returns the digest text, marks everything seen, and is not a wake", async () => {
	let now = Date.UTC(2026, 11, 6, 12, 0, 0);
	let idle = false;
	const f = fixture({ idle: () => idle, now: () => now });
	try {
		assert.equal(f.chat.takeUnread(), undefined, "in no group");
		await f.enter("design");
		assert.equal(f.chat.takeUnread(), undefined, "nothing unread");
		const d1 = await f.post("design", "first");
		const d2 = await f.post("design", "second");
		await f.chat.poll();
		assert.equal(f.chat.statusSuffix(), " · #design 2");

		const text = f.chat.takeUnread();
		assert.ok(text?.startsWith("Group chat: 2 new in #design."), text);
		assert.ok(text?.includes("\n#design\n[10:00 peer] first\n[10:00 peer] second"), text);
		assert.deepEqual(f.seenRecords(), [{ group: "design", keys: [d1, d2] }]);
		assert.equal(f.chat.statusSuffix(), "");
		assert.equal(f.chat.takeUnread(), undefined);
		assert.equal(f.seenRecords().length, 1);

		// Not a wake: nothing sent, no wake noted, and the next digest does not wait out a wake gap.
		assert.equal(f.sent.length, 0);
		assert.equal(f.wakes(), 0);
		await f.post("design", "fourth");
		await f.chat.poll();
		idle = true;
		now += f.timing.quietMs;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 1);
		assert.ok(f.sent[0].content.includes("[10:00 peer] fourth"));
		assert.ok(f.timing.quietMs < f.timing.wakeGapMs);
	} finally {
		f.done();
	}
});

test("sync moves the session from one group to another", async () => {
	const f = fixture();
	try {
		await f.enter("alpha");
		await f.enter("design");
		const ops = f.records.map((r) => `${r.data.op} ${r.data.group}`);
		assert.deepEqual(ops, ["join alpha", "leave alpha", "join design"]);
		assert.equal(f.chat.current(), "design");
		await f.enter(undefined);
		assert.equal(f.chat.current(), undefined);
		assert.equal(f.records.at(-1)?.data.op, "leave");
	} finally {
		f.done();
	}
});

test("sync into a group counts its existing posts as seen", async () => {
	const f = fixture();
	try {
		await f.post("design", "before the user added this session");
		await f.post("design", "also before");
		await f.enter("design");
		await f.chat.poll();
		assert.equal(f.chat.statusSuffix(), "");
		const joined = f.records.find((r) => r.data.op === "join");
		assert.equal(joined?.data.seen.length, 2);
	} finally {
		f.done();
	}
});

test("a poll follows the roster into and out of a group", async () => {
	const f = fixture();
	try {
		await f.enter("design");
		await f.post("design", "hello");
		await f.chat.poll();
		assert.equal(f.chat.statusSuffix(), " · #design 1");
		// The roster no longer has this session: the next poll leaves the group.
		f.host.membership = () => undefined;
		await f.chat.poll();
		assert.equal(f.chat.current(), undefined);
		assert.equal(f.chat.statusSuffix(), "");
	} finally {
		f.done();
	}
});

test("post and read outside a group say the user forms groups", async () => {
	const f = fixture();
	try {
		const posted = await f.chat.post("x");
		const read = await f.chat.read();
		const members = await f.chat.members();
		for (const r of [posted, read, members]) {
			assert.equal(r.isError, true);
			assert.equal(r.text, "This session is not in a group; your user forms groups in the intercom chat window.");
		}
	} finally {
		f.done();
	}
});

test("a broken roster file keeps the group and warns once", async () => {
	const results: ("ok" | "invalid")[] = ["ok", "invalid", "invalid", "ok", "invalid"];
	const f = fixture({ refreshRoster: async () => results.shift() ?? "ok" });
	try {
		await f.enter("design");
		for (let i = 0; i < 3; i++) await f.chat.poll();
		assert.equal(f.chat.current(), "design");
		const warned = () => f.notices.filter((n) => n.text.includes("could not read roster.json")).length;
		assert.equal(warned(), 1);
		await f.chat.poll();
		await f.chat.poll();
		assert.equal(warned(), 2, "broken again after it was fixed: one more warning");
	} finally {
		f.done();
	}
});

// ---------------------------------------------------------------- forced pushes

test("a paused session still gets a post that waited forceMs, and that wake does not count", async () => {
	let now = Date.UTC(2026, 11, 6, 12, 0, 0);
	const f = fixture({ idle: () => true, now: () => now });
	try {
		await f.enter("design");
		// Three ordinary wakes (maxWakes) pause group wakes.
		for (let i = 0; i < f.timing.maxWakes; i++) {
			await f.post("design", `chatter ${i}`);
			await f.chat.poll();
			now += f.timing.wakeGapMs;
			f.chat.deliverIfDue();
		}
		assert.equal(f.sent.length, 3);
		assert.equal(f.notices.filter((n) => n.text.includes("paused")).length, 1);

		await f.post("design", "the one that matters");
		await f.chat.poll();
		now += f.timing.wakeGapMs;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 3, "paused: nothing yet");
		assert.equal(f.chat.statusSuffix(), " · #design 1 paused");

		now += f.timing.forceMs - f.timing.wakeGapMs - 1;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 3, "one ms short of forceMs");
		now += 1;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 4, "pushed at forceMs");
		assert.deepEqual(f.sent[3].options, { triggerTurn: true });
		assert.ok(f.sent[3].content.includes("[10:00 peer] the one that matters"));
		assert.doesNotMatch(f.sent[3].content, /while you worked/);
		assert.equal(f.wakes(), 4);
		assert.equal(f.notices.filter((n) => n.text.includes("paused")).length, 1, "no second pause notice");

		// Still paused for ordinary digests: the next post waits for forceMs again.
		await f.post("design", "later");
		await f.chat.poll();
		now += f.timing.wakeGapMs + f.timing.quietMs;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 4);
		assert.equal(f.chat.statusSuffix(), " · #design 1 paused");
	} finally {
		f.done();
	}
});

test("after Esc, a forced push waits forceMs from the Esc, not from the post", async () => {
	let now = Date.UTC(2026, 11, 6, 12, 0, 0);
	let idle = false;
	const f = fixture({ idle: () => idle, now: () => now });
	try {
		await f.enter("design");
		await f.post("design", "posted while the turn ran");
		await f.chat.poll();
		// The turn ran past forceMs (busy() is false here, so nothing was pushed into it) and the
		// user stopped it with Esc.
		now += f.timing.forceMs + 5000;
		idle = true;
		f.chat.settled(true);
		assert.equal(f.sent.length, 0, "not woken right after the Esc");
		assert.equal(f.chat.statusSuffix(), " · #design 1 held");

		now += f.timing.forceMs - 1;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 0);
		now += 1;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 1, "forceMs after the Esc");
		assert.deepEqual(f.sent[0].options, { triggerTurn: true });
		assert.equal(f.chat.statusSuffix(), "", "nothing unread is left to mark held");
	} finally {
		f.done();
	}
});

test("a busy session gets an overdue digest in its running turn, without a wake", async () => {
	let now = Date.UTC(2026, 11, 6, 12, 0, 0);
	let busy = true;
	const f = fixture({ busy: () => busy, now: () => now });
	try {
		await f.enter("design");
		await f.post("design", "stop, the interface changed");
		await f.chat.poll();
		now += f.timing.forceMs - 1;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 0, "busy and not overdue: nothing");
		assert.equal(f.chat.statusSuffix(), " · #design 1");

		now += 1;
		await f.chat.poll();
		assert.equal(f.sent.length, 1, "the poll pushes it");
		assert.deepEqual(f.sent[0].options, { triggerTurn: false });
		assert.equal(f.wakes(), 0, "no wake noted");
		assert.ok(f.sent[0].content.includes("[10:00 peer] stop, the interface changed"));
		assert.match(f.sent[0].content, /They waited over 10s while you worked/);
		assert.equal(f.chat.statusSuffix(), "");
		const id = f.sent[0].details.id;
		assert.equal(typeof id, "string");
		assert.deepEqual(f.sent[0].details.seen, { design: [f.sent[0].details.seen.design[0]] });

		// Not in the record at the settle boundary: one more round, once.
		assert.equal(f.chat.needsRound(() => new Set()), true);
		assert.equal(f.chat.needsRound(() => new Set()), false);
		// Already in the record: none.
		await f.post("design", "another");
		await f.chat.poll();
		now += f.timing.forceMs;
		f.chat.deliverIfDue();
		const second = f.sent[1].details.id;
		assert.equal(f.chat.needsRound(() => new Set([second])), false);

		busy = false;
		f.chat.settled(false);
		assert.equal(f.chat.needsRound(() => new Set()), false, "a settled run owes no round");
		assert.equal(f.sent.length, 2, "nothing left to digest");
	} finally {
		f.done();
	}
});

test("neither idle nor busy (compacting): nothing is pushed, however old", async () => {
	let now = Date.UTC(2026, 11, 6, 12, 0, 0);
	const f = fixture({ now: () => now });
	try {
		await f.enter("design");
		await f.post("design", "hello");
		await f.chat.poll();
		now += f.timing.forceMs * 3;
		f.chat.deliverIfDue();
		assert.equal(f.sent.length, 0);
	} finally {
		f.done();
	}
});
