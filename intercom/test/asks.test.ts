import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";

import { AskWaiter, DeadPeerGrace, PendingAsks } from "../extensions/intercom/asks.ts";
import type { Message } from "../extensions/intercom/store.ts";

function msg(patch: Partial<Message> = {}): Message {
	return {
		v: 1,
		id: "m1",
		kind: "reply",
		from: { id: "peer-b", name: "b", host: "node1", job: "42" },
		to: "self",
		text: "PONG",
		sentAt: "2026-12-06T00:00:00.000Z",
		...patch,
	};
}

test("offer resolves only the matching reply from the target", async () => {
	const waiter = new AskWaiter();
	const wait = waiter.start("ask-1", "peer-b", 10_000);
	assert.deepEqual(waiter.waiting(), { askId: "ask-1", targetId: "peer-b" });

	assert.equal(waiter.offer(msg({ replyTo: "other-ask" })), false);
	assert.equal(waiter.offer(msg({ replyTo: "ask-1", from: { id: "peer-c", host: "node2" } })), false);
	assert.equal(waiter.offer(msg({ replyTo: "ask-1", kind: "send" })), false);
	assert.deepEqual(waiter.waiting(), { askId: "ask-1", targetId: "peer-b" });

	const reply = msg({ id: "m2", replyTo: "ask-1", text: "PONG" });
	assert.equal(waiter.offer(reply), true);
	assert.equal(await wait.promise, reply);
	assert.equal(waiter.waiting(), undefined);
});

test("a second start while waiting throws", () => {
	const waiter = new AskWaiter();
	const wait = waiter.start("ask-1", "peer-b", 10_000);
	assert.throws(() => waiter.start("ask-2", "peer-c", 10_000), /already waiting/);
	waiter.fail("test over");
	void wait.promise.catch(() => undefined);
});

test("timeout rejects with the ask id in the message", async () => {
	const waiter = new AskWaiter();
	const wait = waiter.start("ask-42", "peer-b", 20);
	await assert.rejects(wait.promise, (error: Error) => {
		assert.match(error.message, /timed out/);
		assert.match(error.message, /ask-42/);
		return true;
	});
	assert.equal(waiter.waiting(), undefined);
});

test("abort rejects and frees the waiter", async () => {
	const waiter = new AskWaiter();
	const controller = new AbortController();
	const wait = waiter.start("ask-1", "peer-b", 10_000, controller.signal);
	controller.abort();
	await assert.rejects(wait.promise, /cancel/);
	assert.equal(waiter.waiting(), undefined);
	assert.equal(waiter.offer(msg({ replyTo: "ask-1" })), false);
});

test("fail() rejects the current wait", async () => {
	const waiter = new AskWaiter();
	const wait = waiter.start("ask-1", "peer-b", 10_000);
	waiter.fail("session b is not running");
	await assert.rejects(wait.promise, /not running/);
	assert.equal(waiter.waiting(), undefined);
});

test("pick: current, then the single pending one, else to disambiguates", () => {
	const pending = new PendingAsks();
	const none = pending.pick(undefined, undefined);
	assert.equal(none.ok, false);
	assert.match(none.ok ? "" : none.error, /no pending/);

	const first = msg({ id: "ask-1", kind: "ask", text: "first question" });
	pending.add(first, 1_000);
	assert.equal(pending.list()[0].preview.length > 0, true);
	assert.equal(pending.pick(undefined, undefined).ok, true);
	assert.equal(pending.pick(undefined, "ask-1").ok, true);
	assert.equal(pending.pick("b", undefined).ok, true);
	assert.equal(pending.pick("peer-b", undefined).ok, true);

	const second = msg({
		id: "ask-2",
		kind: "ask",
		text: "second question",
		from: { id: "peer-c", name: "c", host: "node2" },
	});
	pending.add(second, 2_000);
	assert.equal(pending.list().length, 2);

	const ambiguous = pending.pick(undefined, undefined);
	assert.equal(ambiguous.ok, false);
	assert.match(ambiguous.ok ? "" : ambiguous.error, /b/);
	assert.match(ambiguous.ok ? "" : ambiguous.error, /c/);

	const chosen = pending.pick("c", undefined);
	assert.equal(chosen.ok, true);
	assert.equal(chosen.ok ? chosen.ask.id : "", "ask-2");

	const byCurrent = pending.pick(undefined, "ask-1");
	assert.equal(byCurrent.ok, true);
	assert.equal(byCurrent.ok ? byCurrent.ask.id : "", "ask-1");

	const unknown = pending.pick("nobody", undefined);
	assert.equal(unknown.ok, false);
	assert.match(unknown.ok ? "" : unknown.error, /no pending/);

	pending.answered("ask-1");
	assert.equal(pending.list().length, 1);
	assert.equal(pending.pick(undefined, undefined).ok, true);
	pending.answered("ask-2");
	assert.equal(pending.list().length, 0);
});

test("pending asks are listed oldest first", () => {
	const pending = new PendingAsks();
	pending.add(msg({ id: "late", kind: "ask", text: "later" }), 5_000);
	pending.add(msg({ id: "early", kind: "ask", text: "earlier" }), 1_000);
	assert.deepEqual(pending.list().map((ask) => ask.id), ["early", "late"]);
});

test("waiting for a timeout keeps the process alive", async () => {
	// A batch run that ends while an ask still waits must not exit: an unref'd timer would
	// drop the wait and the run would finish with exit code 0 and no answer.
	const asks = new URL("../extensions/intercom/asks.ts", import.meta.url).href;
	const script = [
		`import { AskWaiter } from ${JSON.stringify(asks)};`,
		"const w = new AskWaiter();",
		"const t0 = Date.now();",
		'w.start("ask-1", "peer-b", 300).promise.catch((error) => {',
		'  console.log("rejected", Date.now() - t0, /timed out/.test(error.message));',
		"});",
	].join("\n");
	const child = execFile(process.execPath, ["--input-type=module", "-e", script], { timeout: 10_000 });
	const stdout = await new Promise<string>((resolve, reject) => {
		let text = "";
		child.stdout?.on("data", (chunk) => (text += chunk));
		child.on("error", reject);
		child.on("exit", () => resolve(text));
	});
	const match = /rejected (\d+) (true|false)/.exec(stdout);
	assert.ok(match, `the wait produced a rejection before exit, got: ${JSON.stringify(stdout)}`);
	assert.ok(Number(match[1]) >= 280, `it waited about 300 ms, not ${match[1]} ms`);
	assert.equal(match[2], "true", "the rejection is the timeout");
});

test("a dead target only fails the ask after the grace period", () => {
	let t = 0;
	const grace = new DeadPeerGrace(1500, () => t);
	assert.equal(grace.expired("peer-b"), false, "first sighting only starts the clock");
	t = 1499;
	assert.equal(grace.expired("peer-b"), false);
	t = 1500;
	assert.equal(grace.expired("peer-b"), true, "the whole grace period passed");

	// Seeing it alive again re-arms the grace period.
	assert.equal(grace.expired("peer-c"), false);
	grace.clear("peer-c");
	t = 2900;
	assert.equal(grace.expired("peer-c"), false, "cleared means the clock restarted");
	t = 4400;
	assert.equal(grace.expired("peer-c"), true);
});

test("a new ask starts a fresh grace period", () => {
	// The grace map keeps the peer's first sighting, so an ask that ended while the peer was
	// silent would otherwise hand the next ask a grace period that has already expired.
	let t = 0;
	const grace = new DeadPeerGrace(1500, () => t);
	assert.equal(grace.expired("peer-b"), false);
	t = 2000;
	assert.equal(grace.expired("peer-b"), true);

	grace.clear("peer-b"); // a new ask begins
	assert.equal(grace.expired("peer-b"), false, "the clock restarts with the new ask");
	t = 3400;
	assert.equal(grace.expired("peer-b"), false);
	t = 3500;
	assert.equal(grace.expired("peer-b"), true);
});
