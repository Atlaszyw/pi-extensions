/** Unit tests of drawing (needs pi's pi-tui, see pi-modules.mjs): npm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Hit } from "../layout.ts";

const skip = process.env.TUI_KIT_PI ? false : "pi not found (set PI_NODE_MODULES)";
const load = async () => ({ ...(await import("../draw.ts")), tui: await import("@earendil-works/pi-tui") });
/** A theme that draws no colours, so lines compare as text. */
const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never;
/** Lines as the terminal shows them: no escape sequences. */
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("frame: title on the top edge, [Close] at its right end, bottom text in the bottom edge", { skip }, async () => {
	const { frame } = await load();
	const f = frame(theme, 40, 8, { title: "Background processes", body: ["a", { rule: "p1 log" }, "b"], bottom: "Esc close" });
	assert.deepEqual(f.lines.map(plain), [
		`╭─ Background processes ${"─".repeat(5)} [Close] ─╮`,
		`│${"a".padEnd(38)}│`,
		`├─ p1 log ${"─".repeat(29)}┤`,
		`│${"b".padEnd(38)}│`,
		`│${" ".repeat(38)}│`,
		`│${" ".repeat(38)}│`,
		`│${" ".repeat(38)}│`,
		`╰─ Esc close ${"─".repeat(26)}╯`,
	]);
	assert.equal(f.inset, 1);
	assert.deepEqual(f.close, { row: 0, start: 30, end: 37, action: "close" });
});

test("frame: an empty bottom is a plain edge, and rows past the height are dropped", { skip }, async () => {
	const { frame } = await load();
	const f = frame(theme, 30, 8, { title: "t", body: ["1", "2", "3", "4", "5", "6", "7", "8"], bottom: "" });
	assert.equal(f.lines.length, 8);
	assert.equal(plain(f.lines[6]), `│${"6".padEnd(28)}│`);
	assert.equal(plain(f.lines[7]), `╰${"─".repeat(28)}╯`);
});

test("frame: below FRAME_MIN only [Close]", { skip }, async () => {
	const { frame } = await load();
	for (const [w, h] of [
		[29, 20],
		[80, 7],
	]) {
		const f = frame(theme, w, h, { title: "t", body: ["x"], bottom: "" });
		assert.deepEqual(f.lines.map(plain), ["[Close]"]);
		assert.equal(f.inset, 0);
		assert.deepEqual(f.close, { row: 0, start: 0, end: 7, action: "close" });
	}
	const tiny = frame(theme, 4, 3, { title: "t", body: [], bottom: "" });
	assert.equal(tiny.close.end, 4, "only what is drawn is clickable");
});

test("frame: wide-character title keeps [Close] where it is drawn", { skip }, async () => {
	const { frame, tui } = await load();
	const f = frame(theme, 40, 8, { title: "intercom · 中文文件夹名字很长很长很长很长很长", body: [], bottom: "" });
	assert.equal(tui.visibleWidth(f.lines[0]), 40);
	assert.ok(plain(f.lines[0]).endsWith("[Close] ─╮"));
	assert.deepEqual(f.close, { row: 0, start: 30, end: 37, action: "close" });
});

test("frame: long body lines and a long bottom are cut with …", { skip }, async () => {
	const { frame, tui } = await load();
	const f = frame(theme, 30, 8, { title: "t", body: ["x".repeat(50), { rule: "r".repeat(50) }], bottom: "b".repeat(50) });
	for (const line of f.lines) assert.equal(tui.visibleWidth(line), 30);
	assert.ok(plain(f.lines[1]).endsWith("…│"));
	assert.ok(plain(f.lines[2]).includes("…"));
	assert.ok(plain(f.lines[7]).includes("…"));
});

test("paint maps each style to the theme", { skip }, async () => {
	const { paint } = await load();
	const t = { fg: (c: string, s: string) => `<${c}>${s}`, bold: (s: string) => `*${s}`, bg: (_c: string, s: string) => s } as never;
	assert.equal(paint(t, undefined, "x"), "x");
	assert.equal(paint(t, "plain", "x"), "x");
	assert.equal(paint(t, "dim", "x"), "<dim>x");
	assert.equal(paint(t, "button", "x"), "<accent>x");
	assert.equal(paint(t, "buttonWarn", "x"), "<warning>x");
	assert.equal(paint(t, "strong", "x"), "*<accent>x");
	assert.equal(paint(t, "alert", "x"), "*<warning>x");
	assert.equal(paint(t, (s) => `[${s}]`, "x"), "[x]");
});

test("drawRow paints segments and records their regions", { skip }, async () => {
	const { drawRow } = await load();
	const hits: Hit<string>[] = [];
	const line = drawRow(theme, [{ text: "[A]", click: "a" }, { text: "  " }, { text: "[B]", style: "button", click: "b" }], 4, 2, 80, hits);
	assert.equal(line, "[A]  [B]");
	assert.deepEqual(hits, [
		{ row: 4, start: 2, end: 5, action: "a" },
		{ row: 4, start: 7, end: 10, action: "b" },
	]);
});

test("clickOf claims the press over a region and acts on the click only", { skip }, async () => {
	const { clickOf } = await load();
	const hits = [{ row: 1, start: 2, end: 5, action: "a" }];
	const done: string[] = [];
	const act = (a: string) => done.push(a);
	const ev = (type: string, x: number, y = 1, button = "left") => ({ type, x, y, button }) as never;
	assert.deepEqual(clickOf(hits, ev("press", 3), act), { handled: true, render: false });
	assert.deepEqual(clickOf(hits, ev("click", 3), act), { handled: true });
	assert.equal(clickOf(hits, ev("click", 6), act), undefined);
	assert.equal(clickOf(hits, ev("press", 3, 2), act), undefined);
	assert.equal(clickOf(hits, ev("click", 3, 1, "right"), act), undefined);
	assert.equal(clickOf(hits, ev("release", 3), act), undefined);
	assert.deepEqual(done, ["a"]);
});

test("noticeText: info in the accent colour, problems as warnings", { skip }, async () => {
	const { noticeText } = await load();
	const t = { fg: (c: string, s: string) => `<${c}>${s}` } as never;
	assert.equal(noticeText(t, { text: "Saved", tone: "info" }), "<accent>Saved");
	assert.equal(noticeText(t, { text: "Not sent", tone: "problem" }), "<warning>Not sent");
});

test("clean strips escape sequences and control characters", { skip }, async () => {
	const { clean, cleanLabel } = await load();
	// Escape sequences go; a control character shows as a space (pi-tui's replaceControlCharacters).
	assert.equal(clean("a\x1b[31mb\x07c\r\nd"), "ab c\nd");
	assert.equal(cleanLabel("x\x1b]0;title\x07y"), "xy");
});
