/** Unit tests of liveness and target resolution (plain node, no pi): node --test test/peers.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
	checkName,
	displayName,
	NAME_MAX,
	PeerTracker,
	type Peer,
	type PeerState,
	resolveTarget,
	scanPeers,
	shortId,
	timing,
} from "../extensions/intercom/peers.ts";
import {
	readRegistration,
	removeRegistration,
	writeRegistration,
	type Registration,
} from "../extensions/intercom/store.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-peers-"));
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

function peer(id: string, patch: Partial<Registration> = {}, state: PeerState = "online"): Peer {
	return { reg: reg(id, patch), state, lastChangeMs: 0 };
}

test("a beat seen to change keeps a peer online; silence makes it silent", () => {
	let t = 0;
	const tracker = new PeerTracker(timing({}), () => t);
	tracker.observe(reg("a", { beat: 1 }), 0);
	assert.equal(tracker.get("a")?.state, "online");

	t = 89_000;
	assert.equal(tracker.get("a")?.state, "online");
	t = 91_000;
	assert.equal(tracker.get("a")?.state, "silent");

	tracker.observe(reg("a", { beat: 2 }), 91_000);
	assert.equal(tracker.get("a")?.state, "online");

	t = 200_000;
	tracker.observe(reg("a", { beat: 2 }), 200_000);
	assert.equal(tracker.get("a")?.state, "silent");
});

test("first sight trusts mtime within 120 s regardless of beat", () => {
	let t = 1_000_000;
	const tracker = new PeerTracker(timing({}), () => t);
	tracker.observe(reg("fresh"), t - 119_000);
	tracker.observe(reg("stale"), t - 121_000);
	assert.equal(tracker.get("fresh")?.state, "online");
	assert.equal(tracker.get("stale")?.state, "silent");
});

test("exited status wins over a fresh beat", () => {
	const t = 5_000;
	const tracker = new PeerTracker(timing({}), () => t);
	tracker.observe(reg("a", { status: "exited" }), t);
	assert.equal(tracker.get("a")?.state, "exited");
});

test("staleIds after 24 h without change", () => {
	let t = 0;
	const tracker = new PeerTracker(timing({}), () => t);
	tracker.observe(reg("a"), 0);
	t = 86_399_000;
	assert.deepEqual(tracker.staleIds(), []);
	t = 86_401_000;
	assert.deepEqual(tracker.staleIds(), ["a"]);
	assert.deepEqual(tracker.ids(), ["a"]);
	tracker.forget("a");
	assert.deepEqual(tracker.ids(), []);
});

test("timing scales with PI_INTERCOM_HEARTBEAT_MS", () => {
	const small = timing({ PI_INTERCOM_HEARTBEAT_MS: "1000" });
	assert.equal(small.heartbeatMs, 1000);
	assert.equal(small.aliveMs, 4500);
	assert.equal(small.firstSeenMs, 6000);
	assert.equal(small.reclaimMs, 6000);
	assert.equal(small.staleMs, 86_400_000);
	assert.equal(timing({}).aliveMs, 90_000);
	assert.equal(timing({ PI_INTERCOM_HEARTBEAT_MS: "nope" }).heartbeatMs, 20_000);
});

test("scanPeers discovers by listing, re-reads known ids by name, forgets missing ones", async () => {
	const root = tmp();
	await writeRegistration(root, reg("a"));
	await writeRegistration(root, reg("b"));
	const tracker = new PeerTracker(timing({}));
	await scanPeers(root, tracker);
	assert.deepEqual(tracker.ids(), ["a", "b"]);

	await removeRegistration(root, "b");
	await scanPeers(root, tracker);
	assert.deepEqual(tracker.ids(), ["a"]);
});

test("scanPeers skips foreign and broken registrations", async () => {
	const root = tmp();
	await writeRegistration(root, reg("a"));
	writeFileSync(join(root, "sessions", "v2.json"), JSON.stringify({ v: 2, id: "v2" }));
	writeFileSync(join(root, "sessions", "broken.json"), "{");
	const tracker = new PeerTracker(timing({}));
	await scanPeers(root, tracker);
	assert.deepEqual(tracker.ids(), ["a"]);
});

test("scanPeers picks up a beat change", async () => {
	const root = tmp();
	let t = 0;
	const tracker = new PeerTracker(timing({}), () => t);
	await writeRegistration(root, reg("a", { beat: 1 }));
	await scanPeers(root, tracker);
	t = 80_000;
	assert.equal(tracker.get("a")?.state, "online");
	t = 95_000;
	assert.equal(tracker.get("a")?.state, "silent");
	t = 100_000;
	await writeRegistration(root, reg("a", { beat: 2 }));
	await scanPeers(root, tracker);
	assert.equal(tracker.get("a")?.state, "online");
});

test("shortId is the random end of the id, which sessions started together do not share", () => {
	// UUIDv7: the first 8 hex digits are a millisecond timestamp, so sessions started in the same
	// minute look identical there. The tail is what tells them apart.
	const early = "01a24b88-9c1d-7e3f-8a4b-0d1e2f3a4b5c";
	const late = "01a24b88-51aa-7e3f-8a4b-9c7d6e5f4a3b";
	assert.equal(early.slice(0, 8), late.slice(0, 8), "same timestamp prefix, as pi gives them");
	assert.equal(shortId(early), "2f3a4b5c");
	assert.equal(shortId(late), "6e5f4a3b");
	assert.notEqual(shortId(early), shortId(late));

	const earlyPeer = peer(early, { name: undefined });
	const latePeer = peer(late, { name: undefined });
	assert.equal(displayName(earlyPeer.reg), "2f3a4b5c");
	assert.equal(displayName(latePeer.reg), "6e5f4a3b");
	// Both stay reachable by the name a list shows them under, and by id.
	for (const p of [earlyPeer, latePeer]) {
		const byShown = resolveTarget([earlyPeer, latePeer], displayName(p.reg), "self");
		assert.equal(byShown.ok, true, `resolve ${displayName(p.reg)}`);
		if (byShown.ok) assert.equal(byShown.peer.reg.id, p.reg.id);
	}
});

test("resolveTarget takes the end of an id as well as its start", () => {
	const alpha = peer("01a24b88-9c1d-7e3f-8a4b-0d1e2f3a4b5c", { name: undefined });
	const beta = peer("01a24b88-51aa-7e3f-8a4b-9c7d6e5f4a3b", { name: undefined });

	const bySuffix = resolveTarget([alpha, beta], "6e5f4a3b", "self");
	assert.equal(bySuffix.ok, true);
	if (bySuffix.ok) assert.equal(bySuffix.peer.reg.id, beta.reg.id);

	// Four characters are enough, from either end (`a3b` is too short: the usual rule).
	const byShortSuffix = resolveTarget([alpha, beta], "4a3b", "self");
	assert.equal(byShortSuffix.ok, true);
	if (byShortSuffix.ok) assert.equal(byShortSuffix.peer.reg.id, beta.reg.id);

	const byPrefix = resolveTarget([alpha, beta], "01a2", "self");
	assert.equal(byPrefix.ok, false, "both ids start the same way, so that prefix is ambiguous");
	if (!byPrefix.ok) assert.match(byPrefix.error, /matches 2 sessions/);

	const tooShort = resolveTarget([alpha, beta], "a3b", "self");
	assert.equal(tooShort.ok, false);
	if (!tooShort.ok) assert.match(tooShort.error, /prefix or suffix/);

	// Addressing yourself by either end is still refused.
	const self = resolveTarget([alpha, beta], "4b5c", alpha.reg.id);
	assert.equal(self.ok, false);
	if (!self.ok) assert.match(self.error, /yourself/);
});

test("resolveTarget: a needle matching one session's start and another's end is ambiguous", () => {
	const starts = peer("7e3f1111-0000-4000-8000-000000000001", { name: undefined }, "exited");
	const ends = peer("01a24b88-1111-4000-8000-000000007e3f", { name: undefined }, "exited");
	const both = resolveTarget([starts, ends], "7e3f", "self");
	assert.equal(both.ok, false);
	if (!both.ok) {
		assert.match(both.error, /matches 2 sessions/);
		assert.match(both.error, /00000001/);
		assert.match(both.error, /00007e3f/);
	}

	// The same two, with the online one taking the needle: online first, as for names.
	const onlineEnds = { ...ends, state: "online" as PeerState };
	const picked = resolveTarget([starts, onlineEnds], "7e3f", "self");
	assert.equal(picked.ok, true);
	if (picked.ok) assert.equal(picked.peer.reg.id, ends.reg.id);
});

test("resolveTarget: name, id, prefix, ambiguity, self", () => {
	const alpha = peer("aaaa1111-0000-4000-8000-000000000001", { name: "Alpha" });
	const beta = peer("bbbb2222-0000-4000-8000-000000000002", { name: "beta" });

	const byName = resolveTarget([alpha, beta], "ALPHA", "self");
	assert.equal(byName.ok, true);
	if (byName.ok) assert.equal(byName.peer.reg.id, alpha.reg.id);

	const byId = resolveTarget([alpha, beta], beta.reg.id, "self");
	assert.equal(byId.ok, true);
	if (byId.ok) assert.equal(byId.peer.reg.id, beta.reg.id);

	const byPrefix = resolveTarget([alpha, beta], "bbbb", "self");
	assert.equal(byPrefix.ok, true);
	if (byPrefix.ok) assert.equal(byPrefix.peer.reg.id, beta.reg.id);

	const short = resolveTarget([alpha, beta], "bbb", "self");
	assert.equal(short.ok, false);
	if (!short.ok) assert.match(short.error, /at least 4/);

	const self = resolveTarget([alpha, beta], alpha.reg.id, alpha.reg.id);
	assert.equal(self.ok, false);
	if (!self.ok) assert.match(self.error, /yourself/);

	const none = resolveTarget([alpha, beta], "nobody", "self");
	assert.equal(none.ok, false);
});

test("resolveTarget: duplicated names prefer the online session, otherwise it is ambiguous", () => {
	const online = peer("aaaa1111-0000-4000-8000-000000000001", { name: "dup" }, "online");
	const exited = peer("bbbb2222-0000-4000-8000-000000000002", { name: "dup" }, "exited");
	const picked = resolveTarget([online, exited], "dup", "self");
	assert.equal(picked.ok, true);
	if (picked.ok) assert.equal(picked.peer.reg.id, online.reg.id);

	const second = peer("cccc3333-0000-4000-8000-000000000003", { name: "dup" }, "online");
	const ambiguous = resolveTarget([online, second, exited], "dup", "self");
	assert.equal(ambiguous.ok, false);
	if (!ambiguous.ok) {
		assert.match(ambiguous.error, /00000001/);
		assert.match(ambiguous.error, /00000003/);
	}
});

test("an unnamed session shows the random end of its id, which survives a resume on another node", () => {
	// The same session resumed on another node has a different host, but the same id: the
	// display name must not change with it, and must stay usable as an address.
	const first = peer("abcdef12-0000-4000-8000-000000000009", { name: undefined, host: "n1" });
	const moved = peer("abcdef12-0000-4000-8000-000000000009", { name: undefined, host: "n7" });
	assert.equal(displayName(first.reg), "00000009");
	assert.equal(displayName(moved.reg), "00000009");
	assert.equal(displayName(first.reg), displayName(moved.reg));

	const res = resolveTarget([moved], displayName(first.reg), "self");
	assert.equal(res.ok, true);
	if (res.ok) assert.equal(res.peer.reg.id, moved.reg.id);

	const named = peer("11112222-0000-4000-8000-00000000000a", { name: "worker" });
	assert.equal(displayName(named.reg), "worker");
});

test("a registration that was already old when first seen is immediately stale", () => {
	const hour = 3600_000;
	let t = 1_000_000_000;
	const tracker = new PeerTracker(timing({}), () => t);
	tracker.observe(reg("old"), t - 25 * hour);
	assert.deepEqual(tracker.staleIds(), ["old"]);
	assert.equal(tracker.get("old")?.state, "silent");

	tracker.observe(reg("recent"), t - 2 * hour);
	assert.equal(tracker.get("recent")?.state, "silent");
	assert.deepEqual(tracker.staleIds(), ["old"]);

	t += 60_000;
	tracker.observe(reg("fresh"), t - 1000);
	assert.equal(tracker.get("fresh")?.state, "online");
});

test("scanPeers keeps a peer whose registration read fails this round", async () => {
	const root = tmp();
	let t = 0;
	const tracker = new PeerTracker(timing({}), () => t);
	await writeRegistration(root, reg("a", { beat: 1 }));
	await writeRegistration(root, reg("b", { beat: 1 }));
	await scanPeers(root, tracker);
	assert.deepEqual(tracker.ids(), ["a", "b"]);

	t = 100_000;
	await writeRegistration(root, reg("a", { beat: 2 }));
	await writeRegistration(root, reg("b", { beat: 2 }));

	const flaky = async (r: string, id: string) => {
		if (id === "b") {
			const error = new Error("stale file handle") as NodeJS.ErrnoException;
			error.code = "ESTALE";
			throw error;
		}
		return readRegistration(r, id);
	};
	await scanPeers(root, tracker, flaky);
	assert.deepEqual(tracker.ids(), ["a", "b"]);
	assert.equal(tracker.get("a")?.state, "online");
	// b's read failed: its last observed beat is still the one from t = 0, so it is silent,
	// and it was neither forgotten nor updated from the failed read.
	assert.equal(tracker.get("b")?.state, "silent");
	assert.equal(tracker.get("b")?.reg.beat, 1);
});

test("resolveTarget never resolves to this session", () => {
	const self = peer("aaaa1111-0000-4000-8000-000000000001", { name: "me" });
	const other = peer("bbbb2222-0000-4000-8000-000000000002", { name: "other" });

	const byName = resolveTarget([self, other], "me", self.reg.id);
	assert.equal(byName.ok, false);
	if (!byName.ok) assert.match(byName.error, /yourself/);

	const byPrefix = resolveTarget([self, other], "aaaa", self.reg.id);
	assert.equal(byPrefix.ok, false);
	if (!byPrefix.ok) assert.match(byPrefix.error, /yourself/);

	// A peer that shares this session's name is still reachable.
	const twin = peer("cccc3333-0000-4000-8000-000000000003", { name: "me" });
	const twinResult = resolveTarget([self, twin], "me", self.reg.id);
	assert.equal(twinResult.ok, true);
	if (twinResult.ok) assert.equal(twinResult.peer.reg.id, twin.reg.id);
});

test("checkName trims and accepts a short role name", () => {
	assert.deepEqual(checkName("  reviewer ", [], "me"), { ok: true, name: "reviewer" });
	assert.equal(NAME_MAX, 32);
	assert.deepEqual(checkName("小明".repeat(16), [], "me"), { ok: true, name: "小明".repeat(16) });
	assert.deepEqual(checkName("sim-runner_2", [], "me"), { ok: true, name: "sim-runner_2" });
});

test("checkName refuses empty, spaced, control, overlong, #/@ and reserved names", () => {
	const bad = ["", "   ", "two words", "a\tb", "x\u0007", "a".repeat(33), "#design", "@bob", "全体", "ALL", "Everyone", "所有人", "user", "你", "You"];
	for (const name of bad) assert.equal(checkName(name, [], "me").ok, false, JSON.stringify(name));
	const long = checkName("a".repeat(33), [], "me");
	assert.ok(!long.ok && /32/.test(long.error), "the limit is named");
	const reserved = checkName("Everyone", [], "me");
	assert.ok(!reserved.ok && /reserved/.test(reserved.error));
});

test("checkName refuses another running session's name, but not an exited one's", () => {
	const id = "bbbbbbbb-0000-4000-8000-00000000000b";
	for (const state of ["online", "silent"] as const) {
		const r = checkName("Bob", [peer(id, { name: "bob" }, state)], "me");
		assert.equal(r.ok, false, state);
		if (!r.ok) {
			assert.match(r.error, /already/);
			assert.ok(r.error.includes(shortId(id)), "the error names the other session's short id");
		}
	}
	assert.deepEqual(checkName("Bob", [peer(id, { name: "bob" }, "exited")], "me"), { ok: true, name: "Bob" });
});

test("checkName accepts the session's own name in another case", () => {
	assert.deepEqual(checkName("reviewer", [peer("me", { name: "Reviewer" })], "me"), { ok: true, name: "reviewer" });
});

test("checkName refuses a name that addresses another session by id", () => {
	const other = peer("0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001", { name: "carol" }, "exited");
	// Names match case-insensitively, so an upper-case copy of an id would take its messages too.
	for (const name of ["ffff0001", "0193", "0193aaaa", "FFFF0001"]) {
		const r = checkName(name, [other], "me");
		assert.equal(r.ok, false, name);
		if (!r.ok) assert.match(r.error, /\bid\b/);
	}
	assert.deepEqual(checkName("abc", [other], "me"), { ok: true, name: "abc" });
});

test("scanPeers reads a successor that the listing does not show yet", async () => {
	const root = tmp();
	const tracker = new PeerTracker(timing({}), () => 0);
	await writeRegistration(root, reg("old", { status: "exited", successor: { id: "new", rev: 3 } }));
	// "new" is not in the sessions directory: only the reader knows it, as when NFS has not
	// listed the file yet but opening it by name works.
	const reader = async (r: string, id: string) => (id === "new" ? { reg: reg("new"), mtimeMs: 0 } : readRegistration(r, id));
	await scanPeers(root, tracker, reader);
	assert.ok(tracker.get("new"), "the successor was read by name");
	assert.ok(tracker.get("old"));
});

test("scanPeers stops following a successor loop", async () => {
	const root = tmp();
	const tracker = new PeerTracker(timing({}), () => 0);
	await writeRegistration(root, reg("a", { successor: { id: "b", rev: 1 } }));
	const reader = async (r: string, id: string) =>
		id === "b" ? { reg: reg("b", { successor: { id: "a", rev: 1 } }), mtimeMs: 0 } : readRegistration(r, id);
	await scanPeers(root, tracker, reader);
	assert.deepEqual(tracker.ids(), ["a", "b"]);
});
