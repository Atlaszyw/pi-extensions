import assert from "node:assert/strict";
import { test } from "node:test";

import { WAKE, WakeLimiter } from "../extensions/intercom/wake.ts";

function clock(start = 0) {
	let t = start;
	return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("allows max wakes in a window, then holds", () => {
	const c = clock();
	const limiter = new WakeLimiter({ now: c.now });
	for (let i = 0; i < WAKE.max; i += 1) {
		assert.deepEqual(limiter.check("peer-a"), { wake: true });
	}

	const first = limiter.check("peer-a");
	assert.equal(first.wake, false);
	assert.equal(first.wake ? 0 : first.count, WAKE.max);
	assert.equal(first.wake ? false : first.tripped, true);

	const second = limiter.check("peer-a");
	assert.equal(second.wake, false);
	assert.equal(second.wake ? 0 : second.count, WAKE.max);
	assert.equal(second.wake ? true : second.tripped, false);
});

test("peers do not share a budget", () => {
	const c = clock();
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, now: c.now });
	assert.deepEqual(limiter.check("a"), { wake: true });
	assert.deepEqual(limiter.check("a"), { wake: true });
	assert.equal(limiter.check("a").wake, false);
	// a is tripped; b is untouched.
	assert.deepEqual(limiter.check("b"), { wake: true });
	assert.deepEqual(limiter.check("b"), { wake: true });
	assert.equal(limiter.check("b").wake, false);
});

test("the window slides", () => {
	const c = clock();
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, now: c.now });
	limiter.check("a");
	c.advance(600);
	limiter.check("a");
	assert.equal(limiter.check("a").wake, false);

	c.advance(401); // the first wake is now older than the window
	const after = limiter.check("a");
	assert.deepEqual(after, { wake: true });
});

test("tripped comes back in the next window", () => {
	const c = clock();
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, now: c.now });
	limiter.check("a");
	limiter.check("a");
	const tripped = limiter.check("a");
	assert.equal(tripped.wake ? false : tripped.tripped, true);
	const again = limiter.check("a");
	assert.equal(again.wake ? true : again.tripped, false);

	c.advance(2000); // whole window gone
	assert.deepEqual(limiter.check("a"), { wake: true });
	limiter.check("a");
	const nextWindow = limiter.check("a");
	assert.equal(nextWindow.wake, false);
	assert.equal(nextWindow.wake ? false : nextWindow.tripped, true);
});
