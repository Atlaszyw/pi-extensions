/** Unit tests of the chat window's feed: files on disk → tabs (plain node, no pi): node --test test/feed.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { Feed } from "../extensions/intercom/feed.ts";
import { ensureGroup, writeGroupMessage } from "../extensions/intercom/groups.ts";
import { writeLogCopy } from "../extensions/intercom/log.ts";
import { PeerTracker, timing } from "../extensions/intercom/peers.ts";
import { saveRoster } from "../extensions/intercom/roster.ts";
import type { Roster } from "../extensions/intercom/roster.ts";
import { ALL } from "../extensions/intercom/tabs.ts";
import type { TabKey } from "../extensions/intercom/tabs.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-feed-"));
	temps.push(dir);
	return dir;
}

const NOW = Date.parse("2026-12-09T10:00:00.000Z");
const A = "0193aaaa-bbbb-7ccc-8ddd-00000000000a";
const B = "0193aaaa-bbbb-7ccc-8ddd-00000000000b";
const C = "0193aaaa-bbbb-7ccc-8ddd-00000000000c";
const D = "0193aaaa-bbbb-7ccc-8ddd-00000000000d";
let seq = 0;

const at = (ms: number) => new Date(ms).toISOString();

async function post(root: string, group: string, text: string, ms: number): Promise<void> {
	await ensureGroup(root, group);
	await writeGroupMessage(root, { v: 1, id: `p${seq++}`, kind: "group", group, from: { id: A, host: "h" }, text, sentAt: at(ms) });
}

async function copy(root: string, from: string, to: string, text: string, ms: number): Promise<void> {
	await writeLogCopy(root, { v: 1, id: `m${seq++}`, kind: "send", from: { id: from, host: "h" }, to, text, sentAt: at(ms) });
}

let rev = 0;
async function setGroups(root: string, groups: Record<string, string[]>): Promise<void> {
	const out: Roster["groups"] = {};
	for (const [name, ids] of Object.entries(groups)) out[name] = { leader: ids[0], members: ids.map((id) => ({ id, since: rev + 1 })) };
	const saved = await saveRoster(root, { v: 1, rev: 0, groups: out }, rev);
	assert.ok(saved.ok);
	rev = saved.roster.rev;
}

function feedOf(root: string): Feed {
	return new Feed(root, new PeerTracker(timing({})));
}

const texts = (feed: Feed, tab: TabKey) => feed.tabs.timeline(tab).entries().map((e) => e.text);

test("refresh puts everything on All, and each group's posts and its members' copies on the group's tab", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B], beta: [C, D] });
	await post(root, "alpha", "ALPHA-POST", NOW - 5000);
	await post(root, "beta", "BETA-POST", NOW - 4000);
	await copy(root, A, B, "A-TO-B", NOW - 3000);
	await copy(root, "user", "*", "TO-ALL", NOW - 2000);
	await copy(root, A, C, "CROSS", NOW - 1000);
	const feed = feedOf(root);
	await feed.refresh(NOW);
	assert.deepEqual(feed.tabs.tabs(), [ALL, "#alpha", "#beta"]);
	assert.deepEqual(texts(feed, "#alpha"), ["ALPHA-POST", "A-TO-B"]);
	assert.deepEqual(texts(feed, "#beta"), ["BETA-POST"]);
	assert.deepEqual(texts(feed, ALL), ["ALPHA-POST", "BETA-POST", "A-TO-B", "TO-ALL", "CROSS"]);
});

test("only entries that arrive after the first refresh count as unread", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B], beta: [C, D] });
	await post(root, "beta", "OLD", NOW - 5000);
	const feed = feedOf(root);
	await feed.refresh(NOW);
	assert.equal(feed.tabs.unread("#beta"), 0);
	feed.tabs.show("#alpha");
	await post(root, "beta", "NEW", NOW - 1000);
	await feed.refresh(NOW);
	assert.equal(feed.tabs.unread("#beta"), 1);
	assert.equal(feed.tabs.unread(ALL), 1);
	assert.equal(feed.tabs.unread("#alpha"), 0);
});

test("a group that leaves the roster takes its posts along; its members' copies stay on All", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B] });
	await post(root, "alpha", "ALPHA-POST", NOW - 5000);
	await copy(root, A, B, "A-TO-B", NOW - 3000);
	const feed = feedOf(root);
	await feed.refresh(NOW);
	assert.deepEqual(texts(feed, "#alpha"), ["ALPHA-POST", "A-TO-B"]);

	await setGroups(root, {});
	await feed.refresh(NOW);
	assert.deepEqual(feed.tabs.tabs(), [ALL]);
	assert.deepEqual(texts(feed, ALL), ["A-TO-B"]);

	// The window forgot what it had read of alpha: a group of that name back in the roster shows
	// the posts still on disk.
	await setGroups(root, { alpha: [A, B] });
	await feed.refresh(NOW);
	assert.deepEqual(texts(feed, "#alpha"), ["ALPHA-POST", "A-TO-B"]);
	// Old history read for the first time is not news.
	assert.equal(feed.tabs.unread("#alpha"), 0);
});

test("loadOlder on a group tab reads that group's older posts, and on All every group's", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B], beta: [C, D] });
	for (let i = 0; i < 305; i++) await post(root, "alpha", `P${i}`, NOW - 400_000 + i * 1000);
	for (let i = 0; i < 303; i++) await post(root, "beta", `Q${i}`, NOW - 400_000 + i * 1000 + 500);
	const feed = feedOf(root);
	await feed.refresh(NOW);
	assert.equal(texts(feed, "#alpha").length, 300);
	assert.equal(texts(feed, "#beta").length, 300);

	assert.deepEqual(await feed.loadOlder("#alpha"), { read: 5, here: 5 });
	assert.equal(texts(feed, "#alpha")[0], "P0");
	assert.equal(texts(feed, "#beta").length, 300, "#alpha's page does not read beta's posts");
	assert.deepEqual(await feed.loadOlder("#alpha"), { read: 0, here: 0 });

	assert.deepEqual(await feed.loadOlder(ALL), { read: 3, here: 3 });
	assert.equal(texts(feed, "#beta")[0], "Q0");
	assert.deepEqual(texts(feed, ALL).slice(0, 3), ["P0", "Q0", "P1"]);
	assert.deepEqual(await feed.loadOlder(ALL), { read: 0, here: 0 });
});

test("loadOlder reports a batch with nothing for this tab apart from no more files", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B] });
	await post(root, "alpha", "ALPHA-POST", NOW - 5000);
	// Three days back: older than what the first refresh reads, and none of it alpha's.
	await copy(root, C, D, "OLD-C-TO-D", NOW - 3 * 86_400_000);
	await copy(root, "user", "*", "OLD-TO-ALL", NOW - 3 * 86_400_000 + 1000);
	const feed = feedOf(root);
	await feed.refresh(NOW);
	assert.deepEqual(texts(feed, ALL), ["ALPHA-POST"]);

	assert.deepEqual(await feed.loadOlder("#alpha"), { read: 2, here: 0 });
	assert.deepEqual(texts(feed, ALL), ["OLD-C-TO-D", "OLD-TO-ALL", "ALPHA-POST"]);
	assert.deepEqual(await feed.loadOlder("#alpha"), { read: 0, here: 0 });
});

test("loadOlder says full when the tab holds all it can", async () => {
	const root = tmp();
	rev = 0;
	await setGroups(root, { alpha: [A, B] });
	await post(root, "alpha", "ALPHA-POST", NOW - 5000);
	const feed = new Feed(root, new PeerTracker(timing({})), { max: 1 });
	await feed.refresh(NOW);
	assert.equal(await feed.loadOlder("#alpha"), "full");
	assert.equal(await feed.loadOlder(ALL), "full");
});
