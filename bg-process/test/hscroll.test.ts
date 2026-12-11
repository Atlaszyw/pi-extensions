/** Unit tests of the process panel's horizontal scrolling (plain node, no pi): node --test test/hscroll.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { type Columns, hMarker, hStep, hWindow, maxOffset } from "../extensions/bg-process/hscroll.ts";

const ascii: Columns = { width: (s) => s.length, slice: (s, a, n) => s.slice(a, a + n) };
const abc = "abcdefghijklmnopqrstuvwxyz";

test("hStep moves a third of the view, at least 8 columns", () => {
	assert.equal(hStep(90), 30);
	assert.equal(hStep(12), 8);
});

test("hWindow: no marker at 0, a ←+N marker after it", () => {
	assert.equal(hMarker(0), "");
	assert.equal(hWindow(abc, 0, 4, ascii), "abcd");
	assert.equal(hWindow(abc, 5, 10, ascii), "←+5 fghijk");
	assert.equal(hWindow("short", 3, 10, ascii), "←+3 rt");
});

test("maxOffset brings the end of the longest line into view, marker included", () => {
	assert.equal(maxOffset(8, 10, ascii), 0);
	assert.equal(maxOffset(26, 10, ascii), 21);
	assert.ok(hWindow(abc, 21, 10, ascii).endsWith("z"));
	assert.ok(!hWindow(abc, 20, 10, ascii).endsWith("z"));
});
