/** Unit tests of the chat window's send guard and name stash (plain node, no pi): node --test test/draft.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { NameStash, SendGuard } from "../extensions/intercom/draft.ts";

const alpha = { kind: "group", group: "alpha" } as const;

test("the first send after a tab change is held, the second goes", () => {
	const g = new SendGuard();
	g.noteTab("all", "#alpha", "hello");
	assert.deepEqual(g.check(alpha, "#alpha"), {
		ok: false,
		notice: "Not sent: the tab changed, so the target is now [#alpha]. Check it, then send again",
	});
	assert.deepEqual(g.check(alpha, "#alpha"), { ok: true });
});

test("a tab change with an empty box holds nothing", () => {
	const g = new SendGuard();
	g.noteTab("all", "#alpha", "  \n ");
	assert.deepEqual(g.check(alpha, "#alpha"), { ok: true });
});

test("staying on the same tab holds nothing", () => {
	const g = new SendGuard();
	g.noteTab("#alpha", "#alpha", "hello");
	assert.deepEqual(g.check(alpha, "#alpha"), { ok: true });
});

test("clear drops a held send, as when the box was sent or emptied", () => {
	const g = new SendGuard();
	g.noteTab("all", "#alpha", "hello");
	g.clear();
	assert.deepEqual(g.check(alpha, "#alpha"), { ok: true });
});

test("the name stash gives the draft back whatever ends the naming", () => {
	const s = new NameStash();
	assert.equal(s.active(), false);
	assert.equal(s.saved(), undefined);
	s.begin("half a message");
	assert.equal(s.active(), true);
	assert.equal(s.saved(), "half a message");
	assert.equal(s.end(), "half a message");
	assert.equal(s.active(), false);
	assert.equal(s.end(), "", "ending twice gives nothing back the second time");
});

test("a held send can be read and set again, for a draft kept across closing", () => {
	const g = new SendGuard();
	assert.equal(g.isHeld(), false);
	g.noteTab("all", "#alpha", "hello");
	assert.equal(g.isHeld(), true);
	const restored = new SendGuard();
	restored.hold();
	assert.equal(restored.isHeld(), true);
	assert.equal(restored.check(alpha, "#alpha").ok, false);
	assert.equal(restored.isHeld(), false);
});
