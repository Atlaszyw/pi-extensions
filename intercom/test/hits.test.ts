/** Unit tests of click regions (plain node, no pi): node --test test/hits.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { hitAt, lineHits } from "../extensions/intercom/hits.ts";

/** Display width as a terminal counts it: CJK characters take two columns. */
const measure = (t: string) =>
	[...t].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);

const row = [
	{ text: "[编辑]", click: "edit" },
	{ text: " " },
	{ text: "[解散]", click: "dissolve" },
	{ text: "  " },
	{ text: "中文名", click: "name" },
];

test("regions follow display width", () => {
	const hits = lineHits(3, 2, row, 80, measure);
	assert.deepEqual(hits, [
		{ row: 3, start: 2, end: 8, action: "edit" },
		{ row: 3, start: 9, end: 15, action: "dissolve" },
		{ row: 3, start: 17, end: 23, action: "name" },
	]);
	// A narrow window cuts the line: what is cut off cannot be clicked.
	assert.deepEqual(lineHits(3, 2, row, 12, measure), [
		{ row: 3, start: 2, end: 8, action: "edit" },
		{ row: 3, start: 9, end: 12, action: "dissolve" },
	]);
});

test("a click outside every region does nothing", () => {
	const hits = lineHits(3, 2, row, 80, measure);
	assert.equal(hitAt(hits, 8, 3), undefined, "the space between two buttons");
	assert.equal(hitAt(hits, 40, 3), undefined, "past the end of the line");
	assert.equal(hitAt(hits, 2, 4), undefined, "another row");
	assert.equal(hitAt(hits, 0, 3), undefined, "the indent");
	assert.equal(hitAt(hits, 14, 3), "dissolve");
	assert.equal(hitAt(hits, 17, 3), "name");
});

test("regions follow the panel's scroll", () => {
	// The caller draws panel line i at screen row 1 + i - scroll: line 2 scrolled by 2 is on row 1.
	const lines = [[{ text: "[a]", click: "a" }], [{ text: "[b]", click: "b" }], [{ text: "[c]", click: "c" }]];
	const scroll = 2;
	const hits = lines.slice(scroll).flatMap((segments, i) => lineHits(1 + i, 2, segments, 80, measure));
	assert.equal(hitAt(hits, 3, 1), "c");
	assert.equal(hitAt(hits, 3, 2), undefined);
});
