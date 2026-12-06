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

test("trips schedule a catch-up wake, and the third trip pauses them", () => {
	let t = 0;
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, maxTrips: 3, now: () => t });
	const hold = () => {
		limiter.check("a");
		limiter.check("a");
		return limiter.check("a");
	};

	const first = hold();
	assert.equal(first.wake ? false : first.tripped, true);
	assert.equal(first.wake ? 0 : first.paused, false);
	assert.equal(first.wake ? 0 : first.catchUpAt, 1000, "the oldest wake of the window frees a slot");

	t = 1000;
	const second = hold();
	assert.equal(second.wake ? true : second.justPaused, false);
	assert.equal(second.wake ? 0 : second.catchUpAt, 2000);

	t = 2000;
	const third = hold();
	assert.equal(third.wake, false);
	assert.equal(third.wake ? false : third.justPaused, true, "the third trip pauses this peer");
	assert.equal(third.wake ? true : third.paused, true);
	assert.equal(third.wake ? 0 : third.catchUpAt, undefined, "no catch-up while paused");
	assert.equal(limiter.catchUp("a"), false, "catch-up is refused while paused");
});

test("a trip more than two windows after the last one starts the count over", () => {
	let t = 0;
	const limiter = new WakeLimiter({ max: 1, windowMs: 1000, maxTrips: 3, now: () => t });
	const hold = () => {
		limiter.check("a");
		return limiter.check("a");
	};

	hold();
	t = 1000;
	hold();
	t = 4001; // more than two windows after the last trip
	const third = hold();
	assert.equal(third.wake, false);
	assert.equal(third.wake ? true : third.justPaused, false, "the count restarted");
	assert.equal(third.wake ? true : third.paused, false);
});

test("resetForUser clears the pause and the counts", () => {
	let t = 0;
	const limiter = new WakeLimiter({ max: 1, windowMs: 1000, maxTrips: 1, now: () => t });
	limiter.check("a");
	const paused = limiter.check("a");
	assert.equal(paused.wake ? true : paused.justPaused, true);
	assert.equal(limiter.catchUp("a"), false);

	limiter.resetForUser();
	assert.deepEqual(limiter.check("a"), { wake: true });
});

test("catchUp counts as a wake and only works when a slot is free", () => {
	let t = 0;
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, maxTrips: 9, now: () => t });
	assert.equal(limiter.catchUp("a"), true, "an empty window has a free slot");
	assert.equal(limiter.nextFreeAt("a"), 1000);
	assert.equal(limiter.catchUp("a"), true);
	assert.equal(limiter.catchUp("a"), false, "the window is full");
	assert.equal(limiter.check("a").wake, false, "the catches counted as wakes");

	t = 1000;
	assert.equal(limiter.catchUp("a"), true, "the window slid");
});

test("only one trip per window counts towards the pause", () => {
	let t = 0;
	const limiter = new WakeLimiter({ max: 2, windowMs: 1000, maxTrips: 3, now: () => t });

	assert.deepEqual(limiter.check("a"), { wake: true });
	t = 900;
	assert.deepEqual(limiter.check("a"), { wake: true });
	t = 950;
	const first = limiter.check("a");
	assert.equal(first.wake ? false : first.tripped, true);

	// A slot frees 50 ms later: the catch-up lets the peer wake, and the next hold trips again
	// inside the same window. That second trip must not count, or steady traffic would pause
	// the peer within one window.
	t = 1000;
	assert.equal(limiter.catchUp("a"), true);
	const second = limiter.check("a");
	assert.equal(second.wake ? false : second.tripped, true);
	assert.equal(second.wake ? true : second.justPaused, false, "still one trip counted");

	// Three windows in a row that each trip: that is what pauses it.
	t = 2000;
	assert.equal(limiter.check("a").wake, true);
	assert.equal(limiter.check("a").wake, true);
	const third = limiter.check("a");
	assert.equal(third.wake ? true : third.justPaused, false, "second window: two trips");
	t = 3000;
	assert.equal(limiter.catchUp("a"), true);
	assert.equal(limiter.check("a").wake, true);
	const fourth = limiter.check("a");
	assert.equal(fourth.wake ? false : fourth.justPaused, true, "third window: paused");
});
