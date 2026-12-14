/** Unit tests of the chat window's tabs (plain node, no pi): node --test test/tabs.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { GroupMessage } from "../extensions/intercom/groups.ts";
import type { Peer, PeerState } from "../extensions/intercom/peers.ts";
import type { ResolvedRoster } from "../extensions/intercom/roster.ts";
import type { Message, Registration } from "../extensions/intercom/store.ts";
import { LOBBY, TabbedTimeline, groupTab, layoutTabs, seatNow, seatsFrom, seatsKey, tabLabel, tabOf, uuidV7Ms } from "../extensions/intercom/tabs.ts";
import { entryFromLog, entryFromPost } from "../extensions/intercom/timeline.ts";

/** A UUIDv7-shaped id created at `ms`. */
function v7(ms: number, tail: string): string {
	const h = ms.toString(16).padStart(12, "0");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-7ccc-8ddd-${tail.padStart(12, "0")}`;
}

const T0 = Date.parse("2026-12-09T10:00:00.000Z");
const A = v7(T0, "a");
const B = v7(T0, "b");
const C = v7(T0, "c");
const D = v7(T0, "d");
const X = v7(T0, "e");

function peer(id: string, patch: Partial<Registration> = {}, state: PeerState = "online"): Peer {
	return { reg: { id, ...patch } as Registration, state, lastChangeMs: 0 };
}

function resolved(groups: Record<string, string[]>): ResolvedRoster {
	return {
		groups: Object.entries(groups).map(([name, members]) => ({ name, leader: members[0], members })),
		redirects: new Map(),
	};
}

const names = new Map<string, string>();

function copy(from: string, to: string, sentAtMs: number = T0 + 1000, over: Partial<Message> = {}) {
	const msg: Message = { v: 1, id: "m", kind: "send", from: { id: from, host: "h" }, to, text: "hi", sentAt: new Date(sentAtMs).toISOString(), ...over };
	return entryFromLog(`k-${from}-${to}-${sentAtMs}`, msg, names);
}

function post(group: string, key = "k1", ms = T0) {
	const msg: GroupMessage = { v: 1, id: "p", kind: "group", group, from: { id: A, host: "h" }, text: "hi", sentAt: new Date(ms).toISOString() };
	return entryFromPost(group, key, msg, names);
}

test("uuidV7Ms reads the time of a v7 id and nothing else", () => {
	assert.equal(uuidV7Ms("0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001"), 0x0193aaaabbbb);
	assert.equal(uuidV7Ms(v7(T0, "1")), T0);
	assert.equal(uuidV7Ms("0193aaaa-bbbb-4ccc-8ddd-eeeeffff0001"), undefined);
	assert.equal(uuidV7Ms("user"), undefined);
	assert.equal(uuidV7Ms(""), undefined);
});

test("entries carry where they came from", () => {
	assert.deepEqual(post("alpha").source, { kind: "post", group: "alpha" });
	assert.deepEqual(copy(A, B).source, { kind: "log", from: A, to: B });
	assert.deepEqual(copy("user", "*").source, { kind: "log", to: "*" });
});

test("a post goes to its group's tab, and nowhere when the group is not in the roster", () => {
	const seats = seatsFrom(resolved({ alpha: [A, B] }), []);
	assert.equal(tabOf(post("alpha"), seats), "#alpha");
	assert.equal(tabOf(post("beta"), seats), undefined);
});

test("a copy between two members of one group is on that group's tab", () => {
	const seats = seatsFrom(resolved({ alpha: [A, B] }), [peer(A), peer(B)]);
	assert.equal(tabOf(copy(A, B), seats), "#alpha");
	assert.equal(tabOf(copy("user", A), seats), "#alpha");
	assert.equal(tabOf(copy(A, B, T0 + 1000, { kind: "control", op: "rename", name: "x" }), seats), "#alpha");
	assert.equal(groupTab("alpha"), "#alpha");
});

test("broadcasts, cross-group copies and sessions in no group are in the lobby", () => {
	const seats = seatsFrom(resolved({ alpha: [A, B], beta: [C, D] }), []);
	assert.equal(tabOf(copy("user", "*"), seats), LOBBY);
	assert.equal(tabOf(copy(A, "*"), seats), LOBBY);
	assert.equal(tabOf(copy(A, C), seats), LOBBY);
	assert.equal(tabOf(copy(A, X), seats), LOBBY);
	assert.equal(tabOf(copy("user", X), seats), LOBBY);
});

test("a copy from before a takeover follows the seat; one from after stays with the old session", () => {
	// X was a member of alpha; Y took it over at T1, and the window has since folded the roster
	// to name Y only (no redirect from X left).
	const T1 = T0 + 60_000;
	const Y = v7(T1, "f");
	const before = copy(X, A, T1 - 1000);
	const after = copy("user", X, T1 + 1000);
	for (const peers of [
		[peer(A), peer(X, {}, "exited"), peer(Y, { predecessor: { id: X, rev: 1 } })],
		// Only the old registration says who took it over.
		[peer(A), peer(X, { successor: { id: Y, rev: 1 } })],
	]) {
		const seats = seatsFrom(resolved({ alpha: [A, Y] }), peers);
		assert.equal(tabOf(before, seats), "#alpha");
		assert.equal(tabOf(after, seats), LOBBY);
	}
});

test("takeover chains are followed and an id without a time is always followed", () => {
	const T1 = T0 + 60_000;
	const T2 = T0 + 120_000;
	const Y = v7(T1, "f");
	const Z = v7(T2, "1f");
	const chain = seatsFrom(resolved({ alpha: [A, Z] }), [peer(Y, { predecessor: { id: X, rev: 1 } }), peer(Z, { predecessor: { id: Y, rev: 2 } })]);
	assert.equal(tabOf(copy(X, A, T1 - 1000), chain), "#alpha");
	assert.equal(tabOf(copy(Y, A, T2 - 1000), chain), "#alpha");
	assert.equal(tabOf(copy(Y, A, T2 + 1000), chain), LOBBY);

	const legacy = "not-a-v7-id";
	const timeless = seatsFrom(resolved({ alpha: [A, legacy] }), [peer(legacy, { predecessor: { id: X, rev: 1 } })]);
	assert.equal(tabOf(copy(X, A, T0 + 10 * 86_400_000), timeless), "#alpha");
});

test("a takeover loop does not hang", () => {
	const Y = v7(T0 + 60_000, "f");
	const seats = seatsFrom(resolved({ alpha: [A, B] }), [peer(X, { successor: { id: Y, rev: 1 } }), peer(Y, { successor: { id: X, rev: 2 } })]);
	assert.equal(tabOf(copy(X, A, T0), seats), LOBBY);
});

test("seatsKey changes exactly when routing could change", () => {
	const Y = v7(T0 + 60_000, "f");
	const base = seatsKey(seatsFrom(resolved({ alpha: [A, B], beta: [C, D] }), []));
	assert.equal(seatsKey(seatsFrom(resolved({ beta: [D, C], alpha: [B, A] }), [])), base);
	assert.notEqual(seatsKey(seatsFrom(resolved({ alpha: [A, B], beta: [C] }), [])), base);
	assert.notEqual(seatsKey(seatsFrom(resolved({ alpha: [A, B] }), [])), base);
	assert.notEqual(seatsKey(seatsFrom(resolved({ alpha: [A, B], beta: [C, D] }), [peer(Y, { predecessor: { id: X, rev: 1 } })])), base);
	assert.notEqual(seatsKey(seatsFrom(resolved({ alpha: [A, B], gamma: [] }), [])), seatsKey(seatsFrom(resolved({ alpha: [A, B] }), [])));
});

// ------------------------------------------------------------------ TabbedTimeline

const keys = (tt: TabbedTimeline, tab: Parameters<TabbedTimeline["timeline"]>[0]) => tt.timeline(tab).entries().map((e) => e.key);

test("entries land on their tabs and only news on other tabs counts as unread", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B], beta: [C, D] }), []));
	assert.deepEqual(tt.tabs(), [LOBBY, "#alpha", "#beta"]);
	assert.equal(tt.current(), LOBBY);
	const first = tt.add([post("alpha"), copy("user", "*"), copy(A, B)], { unread: false });
	assert.equal(first.get("#alpha"), 2);
	assert.equal(first.get(LOBBY), 1);
	assert.equal(tt.unread("#alpha"), 0);

	tt.add([copy(A, B, T0 + 5000), copy("user", A, T0 + 6000), copy(X, "*", T0 + 7000), post("beta", "k2", T0 + 8000)], { unread: true });
	// The user's own message is not news; the lobby is on screen.
	assert.equal(tt.unread("#alpha"), 1);
	assert.equal(tt.unread(LOBBY), 0);
	assert.equal(tt.unread("#beta"), 1);
	assert.equal(keys(tt, "#alpha").length, 4);
	// A post of a group the roster does not have is nowhere.
	tt.add([post("gamma", "k3")], { unread: true });
	assert.equal(tt.has("#gamma"), false);
	assert.deepEqual(keys(tt, "#gamma"), []);
});

test("show switches the tab and clears its unread", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	tt.add([copy(A, B)], { unread: true });
	assert.equal(tt.unread("#alpha"), 1);
	tt.show("#alpha");
	assert.equal(tt.current(), "#alpha");
	assert.equal(tt.unread("#alpha"), 0);
	tt.add([copy(A, B, T0 + 5000), copy(X, "*", T0 + 6000)], { unread: true });
	assert.equal(tt.unread("#alpha"), 0);
	assert.equal(tt.unread(LOBBY), 1);
});

test("new seats move entries between tabs without unread", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({}), []));
	tt.add([copy(A, B)], { unread: false });
	assert.equal(keys(tt, LOBBY).length, 1);

	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	assert.deepEqual(keys(tt, LOBBY), []);
	assert.equal(keys(tt, "#alpha").length, 1);
	assert.equal(tt.unread("#alpha"), 0);
	tt.add([post("alpha", "k9", T0 + 9000)], { unread: true });
	assert.equal(tt.unread("#alpha"), 1);

	// Dissolved: the copy is back in the lobby, the post is gone, and so is the tab's unread.
	tt.setSeats(seatsFrom(resolved({}), []));
	assert.equal(keys(tt, LOBBY).length, 1);
	assert.equal(tt.unread("#alpha"), 0);
	assert.deepEqual(tt.tabs(), [LOBBY]);
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	assert.equal(keys(tt, "#alpha").length, 1, "the post is not back: only the copy");
});

test("the tab on screen closing falls back to the lobby", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	tt.show("#alpha");
	tt.setSeats(seatsFrom(resolved({}), []));
	assert.equal(tt.current(), LOBBY);
	assert.equal(tt.has("#alpha"), false);
});

test("each tab keeps at most max entries", () => {
	const tt = new TabbedTimeline({ max: 2 });
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	tt.add([copy(X, "*", T0 + 1), copy(X, "*", T0 + 2), copy(X, "*", T0 + 3), copy(A, B, T0 + 4)], { unread: false });
	assert.equal(keys(tt, LOBBY).length, 2);
	assert.equal(keys(tt, "#alpha").length, 1);
	tt.setSeats(seatsFrom(resolved({}), []));
	assert.equal(keys(tt, LOBBY).length, 2);
});

// ------------------------------------------------------------------ the tab row

test("tab labels show unread counts up to 99+", () => {
	assert.equal(tabLabel(LOBBY, 0), "[Lobby]");
	assert.equal(tabLabel(LOBBY, 2), "[Lobby 2]");
	assert.equal(tabLabel("#alpha", 0), "[#alpha]");
	assert.equal(tabLabel("#alpha", 3), "[#alpha 3]");
	assert.equal(tabLabel("#alpha", 99), "[#alpha 99]");
	assert.equal(tabLabel("#alpha", 100), "[#alpha 99+]");
});

test("tabs wrap and a label wider than the screen gets a row of its own", () => {
	// Display width: CJK characters take two columns.
	const measure = (s: string) => [...s].reduce((n, ch) => n + (/[\u4e00-\u9fff]/.test(ch) ? 2 : 1), 0);
	// "[大厅]" is 6 wide, "[#alpha]" 8: 6 + 2 + 8 = 16 fits in 20; "[#beta 3]" (9) does not.
	assert.deepEqual(layoutTabs(["[大厅]", "[#alpha]", "[#beta 3]"], 20, measure), [[0, 1], [2]]);
	assert.deepEqual(layoutTabs(["[大厅]", "[#alpha]", "[#beta 3]"], 16, measure), [[0, 1], [2]]);
	assert.deepEqual(layoutTabs(["[大厅]", "[#alpha]", "[#beta 3]"], 15, measure), [[0], [1], [2]]);
	assert.deepEqual(layoutTabs(["[大厅]", "[#a-very-long-group-name]", "[#b]"], 12, measure), [[0], [1], [2]]);
	assert.deepEqual(layoutTabs(["[大厅]"], 100, measure), [[0]]);
});

test("seatNow follows every takeover, whenever it happened", () => {
	const Y = v7(T0 + 60_000, "f");
	const Z = v7(T0 + 120_000, "1f");
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ alpha: [A, Z] }), [peer(Y, { predecessor: { id: X, rev: 1 } }), peer(Z, { predecessor: { id: Y, rev: 2 } })]));
	assert.equal(seatNow(X, tt.seats()), Z);
	assert.equal(seatNow(A, tt.seats()), A);
});

test("unread counts move with their entries when the seats change", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ beta: [C, D] }), []));
	tt.show("#beta");
	tt.add([copy(A, B, T0 + 1000), copy(A, B, T0 + 2000)], { unread: true });
	assert.equal(tt.unread(LOBBY), 2);
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B], beta: [C, D] }), []));
	assert.equal(tt.unread(LOBBY), 0);
	assert.equal(tt.unread("#alpha"), 2);
	// Moved onto the tab on screen: seen, not unread.
	tt.setSeats(seatsFrom(resolved({ beta: [C, D, A, B] }), []));
	assert.equal(tt.unread("#alpha"), 0);
	assert.equal(tt.unread("#beta"), 0);
});

test("falling back to the lobby clears its unread", () => {
	const tt = new TabbedTimeline();
	tt.setSeats(seatsFrom(resolved({ alpha: [A, B] }), []));
	tt.show("#alpha");
	tt.add([copy(X, "*", T0 + 1000), copy(X, "*", T0 + 2000), copy(X, "*", T0 + 3000)], { unread: true });
	assert.equal(tt.unread(LOBBY), 3);
	tt.setSeats(seatsFrom(resolved({}), []));
	assert.equal(tt.current(), LOBBY);
	assert.equal(tt.unread(LOBBY), 0);
});
