import assert from "node:assert/strict";
import { test } from "node:test";

import { holdsRegistration } from "../extensions/intercom/ownership.ts";

test("the same owner always keeps its registration", () => {
	assert.equal(holdsRegistration({ owner: "aaaaaaaaaaaaaaaa", gen: 1 }, { owner: "aaaaaaaaaaaaaaaa", gen: 9 }), true);
});

test("a newer takeover generation wins", () => {
	assert.equal(holdsRegistration({ owner: "aaaa", gen: 3 }, { owner: "bbbb", gen: 2 }), true);
	assert.equal(holdsRegistration({ owner: "bbbb", gen: 2 }, { owner: "aaaa", gen: 3 }), false);
});

test("equal generations are decided by the owner string, so both sides agree", () => {
	// A deterministic tie-break: the process with the larger owner keeps the registration, and
	// the other one yields. Comparing only "who read first" would let both overwrite each other.
	assert.equal(holdsRegistration({ owner: "bbbb", gen: 2 }, { owner: "aaaa", gen: 2 }), true);
	assert.equal(holdsRegistration({ owner: "aaaa", gen: 2 }, { owner: "bbbb", gen: 2 }), false);
});
