import assert from "node:assert/strict";
import { test } from "node:test";

import {
	inboundContent,
	listText,
	peerLine,
	pendingText,
	sendResult,
	statusText,
} from "../extensions/intercom/format.ts";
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
