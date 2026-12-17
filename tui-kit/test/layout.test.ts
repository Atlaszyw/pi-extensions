/** Unit tests of the layout layer (plain node, no pi): node --test test/layout.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { button, flow, floatRows, hitAt, label, place, radio, tab } from "../layout.ts";

/** Display width as a terminal counts it: CJK characters take two columns. */
const measure = (t: string) =>
	[...t].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);

const row = [
	{ text: "[编辑]", click: "edit" },
	{ text: " " },
	{ text: "[解散]", click: "dissolve" },
	{ text: "  " },
	{ text: "中文名", click: "name" },
];

test("place: regions follow display width and stop at the limit", () => {
	assert.deepEqual(place(row, 3, 2, 80, measure), [
		{ row: 3, start: 2, end: 8, action: "edit" },
		{ row: 3, start: 9, end: 15, action: "dissolve" },
		{ row: 3, start: 17, end: 23, action: "name" },
	]);
	// A narrow window cuts the line: what is cut off cannot be clicked.
	assert.deepEqual(place(row, 3, 2, 12, measure), [
		{ row: 3, start: 2, end: 8, action: "edit" },
		{ row: 3, start: 9, end: 12, action: "dissolve" },
	]);
});

test("hitAt: gaps, past the end, other rows and the indent are nothing", () => {
	const hits = place(row, 3, 2, 80, measure);
	assert.equal(hitAt(hits, 8, 3), undefined, "the space between two buttons");
	assert.equal(hitAt(hits, 40, 3), undefined, "past the end of the line");
	assert.equal(hitAt(hits, 2, 4), undefined, "another row");
	assert.equal(hitAt(hits, 0, 3), undefined, "the indent");
	assert.equal(hitAt(hits, 14, 3), "dissolve");
	assert.equal(hitAt(hits, 17, 3), "name");
});

test("flow wraps between segments and never cuts one", () => {
	const segs = ["[全部]", "[#alpha]", "[#beta 3]"].map((text) => ({ text }));
	const rows = (w: number) => flow(segs, w, measure).map((r) => r.filter((s) => s.text.trim()).map((s) => s.text));
	assert.deepEqual(rows(20), [["[全部]", "[#alpha]"], ["[#beta 3]"]]);
	assert.deepEqual(rows(16), [["[全部]", "[#alpha]"], ["[#beta 3]"]]);
	assert.deepEqual(rows(15), [["[全部]"], ["[#alpha]"], ["[#beta 3]"]]);
	assert.deepEqual(rows(3), [["[全部]"], ["[#alpha]"], ["[#beta 3]"]]);
	assert.equal(flow(segs, 20, measure)[0][1].text, "  ");
	assert.equal(flow(segs, 20, measure, 1)[0][1].text, " ");
	assert.deepEqual(flow([], 20, measure), []);
});

test("button, radio, tab and label carry the shared styles", () => {
	assert.deepEqual(button("Close", "c"), { text: "[Close]", style: "button", click: "c" });
	assert.equal(button("Stop p1", "k", true).style, "buttonWarn");
	assert.deepEqual(radio("on", true, 1), { text: "(•) on", style: "strong", click: 1 });
	assert.deepEqual(radio("off", false, 0), { text: "( ) off", style: "muted", click: 0 });
	assert.deepEqual(
		[tab("[All]", "current", 0).style, tab("[#a 3]", "unread", 1).style, tab("[#b]", "other", 2).style],
		["strong", "alert", "muted"],
	);
	assert.deepEqual(label("Monitor"), { text: "Monitor", style: "dim" });
	assert.equal(label("paused", "warning").style, "warning");
});

test("floatRows takes 85% and leaves a row above and below", () => {
	assert.equal(floatRows(24), 20);
	assert.equal(floatRows(30), 25);
	assert.equal(floatRows(8), 6);
	assert.equal(floatRows(3), 1);
	assert.equal(floatRows(0), 1);
});
