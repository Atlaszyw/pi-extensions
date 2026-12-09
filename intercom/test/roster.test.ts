/** Unit tests of the roster file and takeover resolution (plain node, no pi): node --test test/roster.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { Peer, PeerState } from "../extensions/intercom/peers.ts";
import {
	EMPTY_ROSTER,
	ROSTER_FILE,
	RosterCache,
	foldIfNeeded,
	foldRoster,
	membershipOf,
	readRoster,
	replacedBy,
	resolveRoster,
	saveRoster,
	validateRoster,
	type Roster,
} from "../extensions/intercom/roster.ts";
import type { Registration } from "../extensions/intercom/store.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-roster-"));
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
		status: state === "exited" ? "exited" : "idle",
		startedAt: "2026-12-09T00:00:00.000Z",
		beat: 1,
		owner: "o",
		tcp: null,
		...patch,
	};
	return { reg, state, lastChangeMs: 0 };
}

const m = (id: string, since = 1) => ({ id, since });

function roster(groups: Roster["groups"], rev = 1): Roster {
	return { v: 1, rev, groups };
}

test("validateRoster drops groups that break the rules", () => {
	const out = validateRoster({
		v: 1,
		rev: 2,
		groups: {
			alpha: { leader: "a", members: [m("a"), m("b")] },
			solo: { leader: "c", members: [m("c")] },
			headless: { leader: "z", members: [m("d"), m("e")] },
			"Bad Name": { leader: "f", members: [m("f"), m("g")] },
			badsince: { leader: "h", members: [m("h"), { id: "i", since: -1 }] },
		},
	});
	assert.ok(out);
	assert.deepEqual(Object.keys(out.groups), ["alpha"]);
	assert.equal(out.rev, 2);
	assert.equal(validateRoster({ v: 2, rev: 1, groups: {} }), undefined);
	assert.equal(validateRoster({ v: 1, rev: 1 }), undefined);
});

test("validateRoster keeps an id in the first group only", () => {
	const out = validateRoster(
		roster({
			beta: { leader: "b", members: [m("b"), m("x"), m("y")] },
			alpha: { leader: "a", members: [m("a"), m("x")] },
		}),
	);
	assert.ok(out);
	assert.deepEqual(out.groups.alpha?.members.map((e) => e.id), ["a", "x"]);
	assert.deepEqual(out.groups.beta?.members.map((e) => e.id), ["b", "y"]);
});

test("saveRoster refuses when the rev on disk moved", async () => {
	const root = tmp();
	const r = roster({ alpha: { leader: "a", members: [m("a"), m("b")] } }, 0);
	const first = await saveRoster(root, r, 0);
	assert.ok(first.ok);
	assert.equal(first.roster.rev, 1);
	const read = await readRoster(root);
	assert.ok(read !== "missing" && read !== "invalid");
	assert.equal(read.rev, 1);
	const second = await saveRoster(root, r, 0);
	assert.equal(second.ok, false);
	if (!second.ok) assert.equal(second.current.rev, 1);
});

test("RosterCache keeps the last good roster when the file turns invalid", async () => {
	const root = tmp();
	const cache = new RosterCache(root);
	assert.equal(await cache.refresh(), "missing");
	assert.deepEqual(cache.current(), EMPTY_ROSTER);
	await saveRoster(root, roster({ alpha: { leader: "a", members: [m("a"), m("b")] } }, 0), 0);
	assert.equal(await cache.refresh(), "ok");
	assert.equal(cache.current().rev, 1);
	writeFileSync(join(root, ROSTER_FILE), "{");
	assert.equal(await cache.refresh(), "invalid");
	assert.equal(cache.current().rev, 1);
	assert.ok(cache.current().groups.alpha);
});

test("resolveRoster follows successor and predecessor links", () => {
	const r = roster({ alpha: { leader: "lead", members: [m("lead"), m("a1")] } });
	const peers = [
		peer("lead"),
		peer("a1", { successor: { id: "a2", rev: 2 } }, "exited"),
		peer("a2", {}, "exited"),
		peer("a3", { predecessor: { id: "a2", rev: 3 } }),
	];
	const out = resolveRoster(r, peers);
	assert.deepEqual(out.groups, [{ name: "alpha", leader: "lead", members: ["lead", "a3"] }]);
	assert.equal(out.redirects.get("a1"), "a3");
	assert.equal(out.redirects.get("a2"), "a3");
	assert.equal(out.redirects.has("a3"), false);
});

test("a member added after the takeover is not redirected", () => {
	const r = roster({ alpha: { leader: "lead", members: [m("lead"), m("a1", 5)] } }, 5);
	const peers = [peer("lead"), peer("a1", { successor: { id: "a2", rev: 2 } }), peer("a2", { predecessor: { id: "a1", rev: 2 } })];
	const out = resolveRoster(r, peers);
	assert.deepEqual(out.groups[0]?.members, ["lead", "a1"]);
	assert.equal(out.redirects.size, 0);
});

test("among several successors a working one wins", () => {
	const r = roster({ alpha: { leader: "lead", members: [m("lead"), m("b1")] } });
	const peers = [
		peer("lead"),
		peer("b1", {}, "exited"),
		peer("b3", { predecessor: { id: "b1", rev: 1 } }),
		peer("b2", { predecessor: { id: "b1", rev: 1 } }, "exited"),
	];
	assert.deepEqual(resolveRoster(r, peers).groups[0]?.members, ["lead", "b3"]);
	// With both exited, the greater id (the newer UUIDv7) wins.
	const both = [peer("lead"), peer("b1", {}, "exited"), peer("b3", { predecessor: { id: "b1", rev: 1 } }, "exited"), peer("b2", { predecessor: { id: "b1", rev: 1 } }, "exited")];
	assert.deepEqual(resolveRoster(r, both).groups[0]?.members, ["lead", "b3"]);
});

test("an id reached from two groups stays where it is named directly", () => {
	const r = roster(
		{
			alpha: { leader: "a", members: [m("a"), m("x1")] },
			beta: { leader: "b", members: [m("b"), m("x2", 4)] },
		},
		4,
	);
	const peers = [peer("a"), peer("b"), peer("x1", { successor: { id: "x2", rev: 2 } }, "exited"), peer("x2", { predecessor: { id: "x1", rev: 2 } })];
	const out = resolveRoster(r, peers);
	assert.deepEqual(
		out.groups.map((g) => [g.name, g.members]),
		[
			["alpha", ["a"]],
			["beta", ["b", "x2"]],
		],
	);
});

test("a leader seat that loses a conflict leaves the group without a leader", () => {
	const r = roster(
		{
			alpha: { leader: "x1", members: [m("x1"), m("a")] },
			beta: { leader: "b", members: [m("b"), m("x2", 4)] },
		},
		4,
	);
	const peers = [peer("a"), peer("b"), peer("x2", { predecessor: { id: "x1", rev: 2 } })];
	const alpha = resolveRoster(r, peers).groups.find((g) => g.name === "alpha");
	assert.equal(alpha?.leader, undefined);
	assert.deepEqual(alpha?.members, ["a"]);
});

test("membershipOf reports leader and member roles", () => {
	const r = roster({ alpha: { leader: "lead", members: [m("lead"), m("a"), m("b")] } });
	const out = resolveRoster(r, [peer("lead"), peer("a"), peer("b")]);
	assert.deepEqual(membershipOf(out, "lead"), { group: "alpha", role: "leader", leaderId: "lead", members: ["lead", "a", "b"] });
	assert.deepEqual(membershipOf(out, "a"), { group: "alpha", role: "member", leaderId: "lead", members: ["lead", "a", "b"] });
	assert.equal(membershipOf(out, "z"), undefined);
});

test("foldRoster rewrites resolved ids with the next rev", () => {
	const r = roster({ alpha: { leader: "a1", members: [m("a1", 2), m("b", 2)] } }, 4);
	const peers = [peer("a1", { successor: { id: "a3", rev: 3 } }, "exited"), peer("a3", { predecessor: { id: "a1", rev: 3 } }), peer("b")];
	const folded = foldRoster(r, resolveRoster(r, peers));
	assert.ok(folded);
	assert.equal(folded.rev, 4);
	assert.deepEqual(folded.groups.alpha, { leader: "a3", members: [m("a3", 5), m("b", 2)] });
	assert.equal(foldRoster(folded, resolveRoster(folded, peers)), undefined);
});

test("replacedBy names any successor, whatever its rev", () => {
	const peers = [peer("a1", { successor: { id: "a2", rev: 0 } }, "exited"), peer("a2"), peer("c")];
	assert.equal(replacedBy(peers, "a1"), "a2");
	assert.equal(replacedBy([peer("a1", {}, "exited"), peer("a2", { predecessor: { id: "a1", rev: 9 } })], "a1"), "a2");
	assert.equal(replacedBy(peers, "c"), undefined);
});

test("a roster file with a group that breaks the rules counts as unreadable", async () => {
	const root = tmp();
	const cache = new RosterCache(root);
	await saveRoster(root, roster({ alpha: { leader: "a", members: [m("a"), m("b")] } }, 0), 0);
	assert.equal(await cache.refresh(), "ok");
	// A hand edit: beta's leader is not one of its members. alpha must not vanish with it.
	writeFileSync(
		join(root, ROSTER_FILE),
		JSON.stringify(roster({ alpha: { leader: "a", members: [m("a"), m("b")] }, beta: { leader: "z", members: [m("c"), m("d")] } }, 2)),
	);
	assert.equal(await readRoster(root), "invalid");
	assert.equal(await cache.refresh(), "invalid");
	assert.equal(cache.current().rev, 1);
	// An id named twice is a broken file as well.
	writeFileSync(join(root, ROSTER_FILE), JSON.stringify(roster({ alpha: { leader: "a", members: [m("a"), m("b"), m("a")] } }, 3)));
	assert.equal(await readRoster(root), "invalid");
});

test("foldIfNeeded leaves an unreadable roster alone", async () => {
	const root = tmp();
	await saveRoster(root, roster({ alpha: { leader: "a1", members: [m("a1"), m("b")] } }, 0), 0);
	const cache = new RosterCache(root);
	await cache.refresh();
	writeFileSync(join(root, ROSTER_FILE), "{ broken");
	const peers = [peer("a1", { successor: { id: "a2", rev: 1 } }, "exited"), peer("a2"), peer("b")];
	assert.equal(await foldIfNeeded(root, cache, peers), false);
	assert.equal(readFileSync(join(root, ROSTER_FILE), "utf8"), "{ broken");
});
