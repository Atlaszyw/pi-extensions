/** Unit tests of liveness and target resolution (plain node, no pi): node --test test/peers.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
	displayName,
	PeerTracker,
	type Peer,
	type PeerState,
	resolveTarget,
	scanPeers,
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
		assert.match(ambiguous.error, /aaaa1111/);
		assert.match(ambiguous.error, /cccc3333/);
	}
});

test("an unnamed session shows its id prefix, which survives a resume on another node", () => {
	// The same session resumed on another node has a different host, but the same id: the
	// display name must not change with it, and must stay usable as an address.
	const first = peer("abcdef12-0000-4000-8000-000000000009", { name: undefined, host: "n1" });
	const moved = peer("abcdef12-0000-4000-8000-000000000009", { name: undefined, host: "n7" });
	assert.equal(displayName(first.reg), "abcdef12");
	assert.equal(displayName(moved.reg), "abcdef12");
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
