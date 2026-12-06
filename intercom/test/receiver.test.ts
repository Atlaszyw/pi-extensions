/** Unit tests of the inbox receiver (plain node, no pi): node --test test/receiver.test.ts */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { Receiver, SeenSet, type ReceiverOptions } from "../extensions/intercom/receiver.ts";
import { claimMessage } from "../extensions/intercom/store.ts";
import { listInbox, newOwner, writeMessage, type Message } from "../extensions/intercom/store.ts";

const temps: string[] = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "intercom-receiver-"));
	temps.push(dir);
	return dir;
}

function msg(id: string, sentAt: string, text = "hello", kind: Message["kind"] = "send"): Message {
	return {
		v: 1,
		id,
		kind,
		from: { id: "sender", name: "a", host: "n1" },
		to: "target",
		text,
		sentAt,
	};
}

interface Harness {
	receiver: Receiver;
	delivered: string[];
	bad: string[];
	errors: unknown[];
	setAccept(v: boolean): void;
	failures: number;
}

function harness(root: string, patch: Partial<ReceiverOptions> = {}): Harness {
	const delivered: string[] = [];
	const bad: string[] = [];
	const errors: unknown[] = [];
	let accept = true;
	const state: Harness = {
		receiver: undefined as unknown as Receiver,
		delivered,
		bad,
		errors,
		failures: 0,
		setAccept(v: boolean) {
			accept = v;
		},
	};
	state.receiver = new Receiver({
		root,
		selfId: "target",
		owner: newOwner(),
		pollMs: 10,
		reclaimMs: 120_000,
		seen: new SeenSet(),
		accept: () => accept,
		deliver: async (m) => {
			if (state.failures > 0) {
				state.failures -= 1;
				throw new Error("deliver failed");
			}
			delivered.push(m.id);
			return "done";
		},
		onBad: (id) => bad.push(id),
		onError: (e) => errors.push(e),
		...patch,
	});
	return state;
}

test("pollOnce delivers in sentAt order and empties the inbox", async () => {
	const root = tmp();
	await writeMessage(root, msg("b", "2026-12-06T00:00:02.000Z"));
	await writeMessage(root, msg("a", "2026-12-06T00:00:01.000Z"));
	await writeMessage(root, msg("c", "2026-12-06T00:00:03.000Z"));
	const h = harness(root);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["a", "b", "c"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("a message already seen is deleted without delivery", async () => {
	const root = tmp();
	const seen = new SeenSet();
	seen.add("m1");
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	const h = harness(root, { seen });
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, []);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("accept() false leaves messages unclaimed", async () => {
	const root = tmp();
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	const h = harness(root);
	h.setAccept(false);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, []);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);
});

test("doorbell delivers once and a later poll only deletes the file", async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);
	const h = harness(root);
	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: true, id: "m1" });
	assert.deepEqual(h.delivered, ["m1"]);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["m1"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("doorbell on a message the poll already delivered does not deliver twice", async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);
	const h = harness(root);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["m1"]);
	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: true, id: "m1" });
	assert.deepEqual(h.delivered, ["m1"]);
});

test("doorbell when accept() is false answers idle-print and delivers nothing", async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);
	const h = harness(root);
	h.setAccept(false);
	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: false, error: "idle-print" });
	assert.deepEqual(h.delivered, []);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);
});

test("a deliver() failure keeps the message for the next poll", async () => {
	const root = tmp();
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	const h = harness(root);
	h.failures = 1;
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, []);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["m1"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("a bad file does not stop the batch", async () => {
	const root = tmp();
	const dir = join(root, "inbox", "target");
	await writeMessage(root, msg("a", "2026-12-06T00:00:01.000Z"));
	writeFileSync(join(dir, "b.json"), "not json");
	await writeMessage(root, msg("c", "2026-12-06T00:00:03.000Z"));
	const h = harness(root);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["a", "c"]);
	assert.deepEqual(h.bad, ["b"]);
	await h.receiver.pollOnce();
	assert.deepEqual(h.bad, ["b"]);
});

test("another owner's claim is reclaimed only after reclaimMs of local observation", async () => {
	const root = tmp();
	let t = 0;
	const h = harness(root, { now: () => t });
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	const other = "ffffffffffffffff";
	writeFileSync(
		join(dir, `.claimed-${other}-m1`),
		JSON.stringify(msg("m1", "2026-12-06T00:00:01.000Z")),
	);

	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), [`.claimed-${other}-m1`]);
	t = 119_999;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), [`.claimed-${other}-m1`]);

	t = 120_000;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), ["m1.json"]);
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["m1"]);
});

test("our own leftover claim is taken back after reclaimMs unless it is in use", async () => {
	const root = tmp();
	let t = 0;
	const owner = newOwner();
	const h = harness(root, { now: () => t, owner });
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	const claim = join(dir, `.claimed-${owner}-m1`);
	writeFileSync(claim, JSON.stringify(msg("m1", "2026-12-06T00:00:01.000Z")));

	// Leftover of a poll that died between claim and finish.
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), [`.claimed-${owner}-m1`]);
	t = 119_999;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), [`.claimed-${owner}-m1`]);
	t = 120_000;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), ["m1.json"], "a dead claim goes back to the inbox");
});

test("our own claim is kept while it is being delivered or is deferred", async () => {
	const root = tmp();
	let t = 0;
	const owner = newOwner();
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "m1.json"), JSON.stringify(msg("m1", "2026-12-06T00:00:01.000Z")));
	writeFileSync(join(dir, "m2.json"), JSON.stringify(msg("m2", "2026-12-06T00:00:02.000Z")));
	// A third claim of our own that nothing is handling: the control for the two above.
	writeFileSync(join(dir, `.claimed-${owner}-m3`), JSON.stringify(msg("m3", "2026-12-06T00:00:03.000Z")));

	let release;
	const h = harness(root, {
		now: () => t,
		owner,
		deliver: async (m) => {
			if (m.id === "m1") {
				await new Promise<void>((resolve) => {
					release = resolve;
				});
				return "done";
			}
			return "deferred";
		},
	});
	const polling = h.receiver.pollOnce();
	await new Promise((r) => setTimeout(r, 50));
	// First look only records when each claim was first seen; by itself it never takes one back,
	// so the reclaim below is what has to respect processing and deferred.
	await h.receiver.reclaimStale();

	t = 500_000;
	await h.receiver.reclaimStale();
	const claimed = readdirSync(dir).filter((n) => n.startsWith(".claimed-"));
	assert.deepEqual(claimed.sort(), [`.claimed-${owner}-m1`, `.claimed-${owner}-m2`], JSON.stringify(readdirSync(dir)));
	assert.deepEqual((await listInbox(root, "target")).ready, ["m3"], "the idle claim is taken back");

	release?.();
	await polling;
});
test("a claim that disappeared stops being tracked", async () => {
	const root = tmp();
	let t = 0;
	const h = harness(root, { now: () => t });
	const dir = join(root, "inbox", "target");
	mkdirSync(dir, { recursive: true });
	const other = "eeeeeeeeeeeeeeee";
	writeFileSync(join(dir, `.claimed-${other}-m1`), JSON.stringify(msg("m1", "2026-12-06T00:00:01.000Z")));
	await h.receiver.reclaimStale();
	rmSync(join(dir, `.claimed-${other}-m1`));
	t = 60_000;
	await h.receiver.reclaimStale();
	// The same claim comes back: the countdown starts over instead of firing at once.
	writeFileSync(join(dir, `.claimed-${other}-m1`), JSON.stringify(msg("m1", "2026-12-06T00:00:01.000Z")));
	t = 119_000;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), [`.claimed-${other}-m1`]);
	t = 239_000;
	await h.receiver.reclaimStale();
	assert.deepEqual(readdirSync(dir), ["m1.json"]);
});

test("two owners polling one inbox deliver each message once", async () => {
	const root = tmp();
	const ids: string[] = [];
	for (let i = 0; i < 20; i += 1) {
		const id = `m${String(i).padStart(2, "0")}`;
		ids.push(id);
		await writeMessage(root, msg(id, `2026-12-06T00:00:${String(i).padStart(2, "0")}.000Z`));
	}
	const one = harness(root);
	const two = harness(root);
	await Promise.all([
		(async () => {
			for (let i = 0; i < 3; i += 1) await one.receiver.pollOnce();
		})(),
		(async () => {
			for (let i = 0; i < 3; i += 1) await two.receiver.pollOnce();
		})(),
	]);
	const union = [...one.delivered, ...two.delivered].sort();
	assert.deepEqual(union, ids);
	assert.deepEqual(one.delivered.filter((id) => two.delivered.includes(id)), []);
});

test("an unreadable inbox is reported and the next round still works", async () => {
	const root = tmp();
	const h = harness(root);
	// A plain file where the inbox directory belongs: readdir fails with ENOTDIR.
	mkdirSync(join(root, "inbox"), { recursive: true });
	writeFileSync(join(root, "inbox", "target"), "in the way");
	await h.receiver.pollOnce();
	await h.receiver.reclaimStale();
	assert.equal(h.errors.length, 2);

	rmSync(join(root, "inbox", "target"));
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	await h.receiver.pollOnce();
	assert.deepEqual(h.delivered, ["m1"]);
});

test("start() keeps polling and stop() ends it", async () => {
	const root = tmp();
	const h = harness(root, { pollMs: 10 });
	h.receiver.start();
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	await new Promise((r) => setTimeout(r, 100));
	h.receiver.stop();
	assert.deepEqual(h.delivered, ["m1"]);
});

test("SeenSet evicts the oldest beyond max", () => {
	const seen = new SeenSet(2);
	seen.add("a");
	seen.add("b");
	seen.add("c");
	assert.equal(seen.has("a"), false);
	assert.equal(seen.has("b"), true);
	assert.equal(seen.has("c"), true);
	seen.add("c");
	assert.equal(seen.has("c"), true);
});

test("a doorbell for another session is refused", async () => {
	const root = tmp();
	// A reused port delivers another session's message into this inbox directory.
	const stray = msg("m1", "2026-12-06T00:00:01.000Z");
	stray.to = "someone-else";
	mkdirSync(join(root, "inbox", "target"), { recursive: true });
	writeFileSync(join(root, "inbox", "target", "m1.json"), JSON.stringify(stray));
	const h = harness(root);
	assert.deepEqual(await h.receiver.handleDoorbell(stray), { ok: false, error: "wrong recipient" });
	assert.deepEqual(h.delivered, []);
	// The file belongs to the other session's inbox; this receiver leaves it alone.
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);
});

test("a doorbell during a pending poll delivery delivers once", { timeout: 5000 }, async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);

	let release: (() => void) | undefined;
	const calls: string[] = [];
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			// A second, wrongly started delivery returns at once: the assertion below catches
			// it instead of the test hanging on a promise nobody will release.
			if (calls.length > 1) return;
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		},
	});

	const polling = h.receiver.pollOnce();
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(calls.length, 1, "the poll is inside deliver");

	const bell = h.receiver.handleDoorbell(one);
	assert.deepEqual(await bell, { ok: true, id: "m1" });
	assert.equal(calls.length, 1, "the doorbell did not start a second delivery");

	release?.();
	await polling;
	assert.equal(calls.length, 1);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("a poll during a pending doorbell delivery delivers once", { timeout: 5000 }, async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);

	let release: (() => void) | undefined;
	const calls: string[] = [];
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			if (calls.length > 1) return;
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		},
	});

	const bell = h.receiver.handleDoorbell(one);
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(calls.length, 1, "the doorbell is inside deliver");

	await h.receiver.pollOnce();
	assert.equal(calls.length, 1, "the poll did not start a second delivery");

	release?.();
	assert.deepEqual(await bell, { ok: true, id: "m1" });
	assert.equal(calls.length, 1);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("a failed doorbell delivery gives the message back to the poll", { timeout: 5000 }, async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);

	let release: (() => void) | undefined;
	let hang = true;
	let fail = false;
	const delivered: string[] = [];
	const h = harness(root, {
		deliver: async (m) => {
			if (hang) {
				await new Promise<void>((resolve) => {
					release = resolve;
				});
			}
			if (fail) throw new Error("session is closing");
			delivered.push(m.id);
		},
	});

	const bell = h.receiver.handleDoorbell(one);
	await new Promise((r) => setTimeout(r, 50));

	// The poll finds the doorbell mid-delivery and must leave the message in the inbox.
	await h.receiver.pollOnce();
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);

	// The doorbell delivery now fails; the message is not lost.
	hang = false;
	fail = true;
	release?.();
	assert.deepEqual(await bell, { ok: false, error: "session is closing" });
	assert.deepEqual(delivered, []);

	fail = false;
	await h.receiver.pollOnce();
	assert.deepEqual(delivered, ["m1"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("poll path: a deferred message is held until settle", async () => {
	const root = tmp();
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	const calls: string[] = [];
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			return "deferred";
		},
	});

	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1"]);
	assert.deepEqual(h.receiver.deferredIds(), ["m1"]);
	// The claim is kept, so the next poll does not find it again.
	assert.equal((await listInbox(root, "target")).claimed.length, 1);
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1"]);

	await h.receiver.settle("m1");
	assert.deepEqual(h.receiver.deferredIds(), []);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1"], "a settled message never comes back");
});

test("poll path: a released message is delivered again by the next poll", async () => {
	const root = tmp();
	await writeMessage(root, msg("m1", "2026-12-06T00:00:01.000Z"));
	const calls: string[] = [];
	let outcome = "deferred";
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			return outcome;
		},
	});

	await h.receiver.pollOnce();
	assert.deepEqual(h.receiver.deferredIds(), ["m1"]);
	await h.receiver.release("m1");
	assert.deepEqual(h.receiver.deferredIds(), []);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"], "back in the inbox");

	outcome = "done";
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1", "m1"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});

test("doorbell path: a deferred message keeps its file until settle", async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);
	const calls: string[] = [];
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			return "deferred";
		},
	});

	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: true, id: "m1" });
	assert.deepEqual(h.receiver.deferredIds(), ["m1"]);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"], "the file is kept");

	// Neither path delivers it a second time while it is deferred.
	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: true, id: "m1" });
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1"]);

	await h.receiver.settle("m1");
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1"]);
});

test("doorbell path: a released message is delivered again by the next poll", async () => {
	const root = tmp();
	const one = msg("m1", "2026-12-06T00:00:01.000Z");
	await writeMessage(root, one);
	const calls: string[] = [];
	let outcome = "deferred";
	const h = harness(root, {
		deliver: async (m) => {
			calls.push(m.id);
			return outcome;
		},
	});

	assert.deepEqual(await h.receiver.handleDoorbell(one), { ok: true, id: "m1" });
	await h.receiver.release("m1");
	assert.deepEqual(h.receiver.deferredIds(), []);
	assert.deepEqual((await listInbox(root, "target")).ready, ["m1"]);

	outcome = "done";
	await h.receiver.pollOnce();
	assert.deepEqual(calls, ["m1", "m1"]);
	assert.deepEqual(await listInbox(root, "target"), { ready: [], claimed: [] });
});
