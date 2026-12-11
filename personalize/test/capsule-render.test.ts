import assert from "node:assert/strict";
import { test } from "node:test";

import { type CapsuleOptions, CapsuleRenderer, capsulizeLine, parseFg } from "../extensions/personalize/capsule-render.ts";

const OPTS: CapsuleOptions = { style: "round", accent: "38;2;180;140;250", muted: "38;2;140;140;150" };
const L = "\u{e0b6}";
const R = "\u{e0b4}";

const fg = (p: string, s: string) => `\x1b[${p}m${s}\x1b[39m`;
const VIOLET = "38;2;180;140;250";

/** Visible text: escapes removed. */
const plain = (s: string) =>
	s
		.replace(/\x1b\[[\d;:?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b[\]_P^X][\s\S]*?(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b./g, "");

const width = (s: string) =>
	[...plain(s)].reduce((w, ch) => {
		const cp = ch.codePointAt(0) ?? 0;
		return w + ((cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xff00 && cp <= 0xff60) ? 2 : 1);
	}, 0);

const same = (line: string, opts = OPTS) => assert.equal(capsulizeLine(line, opts), line);

test("a colored button becomes a capsule of its color, columns unchanged", () => {
	const line = ` ${fg(VIOLET, "[群聊]")} 其余`;
	const out = capsulizeLine(line, OPTS);
	assert.equal(plain(out), ` ${L}群聊${R} 其余`);
	assert.equal(width(out), width(line));
	assert.ok(out.includes("48;2;180;140;250"), "label sits on the button color");
	assert.ok(out.includes(`\x1b[0;38;2;180;140;250;49m${L}`), "left cap in the button color");
});

test("dark text on a light capsule, light text on a dark one", () => {
	assert.ok(capsulizeLine(fg("38;2;230;220;120", "[ok]"), OPTS).includes("38;2;24;24;27"));
	assert.ok(capsulizeLine(fg("38;2;30;30;120", "[ok]"), OPTS).includes("38;2;250;250;250"));
	assert.ok(capsulizeLine(fg("33", "[ok]"), OPTS).includes(";30m"), "16-color capsule gets 16-color text");
});

test("a notice tag at the start of a faint line: muted capsule, the rest stays faint", () => {
	const line = `\x1b[2m[compaction-model] 使用 deepseek 生成压缩摘要\x1b[22m`;
	const out = capsulizeLine(line, OPTS);
	assert.equal(plain(out), `${L}compaction-model${R} 使用 deepseek 生成压缩摘要`);
	assert.ok(out.includes("48;2;140;140;150"), "faint labels without a color use the muted color");
	assert.ok(out.includes(`${R}\x1b[0m\x1b[2m 使用`), "faint restored after the capsule");
});

test("pi's Error: / Warning: prefixes may come before the tag", () => {
	const err = capsulizeLine(fg("31", "Error: [capsule] 不认识 square"), OPTS);
	assert.equal(plain(err), `Error: ${L}capsule${R} 不认识 square`);
	const warn = capsulizeLine(fg("33", "Warning: [compaction-model] 找不到模型"), OPTS);
	assert.equal(plain(warn), `Warning: ${L}compaction-model${R} 找不到模型`);
	same(fg("32", "see the [foo] here"));
	same(fg("32", "a.b: [foo]"));
});

test("bold labels keep bold inside the capsule", () => {
	const out = capsulizeLine(fg("38;5;141", "\x1b[1m[skill]\x1b[22m") + " name", OPTS);
	assert.equal(plain(out), `${L}skill${R} name`);
	assert.match(out, /\x1b\[0;48;5;141;38;5;\d+;1mskill/);
});

test("the background around the label is kept around the caps", () => {
	const line = `\x1b[48;5;236m  ${fg("35", "[custom]")} text\x1b[49m`;
	const out = capsulizeLine(line, OPTS);
	assert.ok(out.includes(`\x1b[0;35;48;5;236m${L}`), out);
	assert.ok(out.includes(`${R}\x1b[0m\x1b[35;48;5;236m\x1b[39m text`), "color and background restored after");
	assert.equal(width(out), width(line));
});

test("several buttons on one line", () => {
	const line = `${fg(VIOLET, "[后台进程]")}  2 个在跑  ${fg("33", "[转到后台]")}`;
	const out = capsulizeLine(line, OPTS);
	assert.equal(plain(out), `${L}后台进程${R}  2 个在跑  ${L}转到后台${R}`);
	assert.equal(width(out), width(line));
});

test("a label after a tree gutter, starting its own run", () => {
	const line = `${fg("90", "├─ ")}${fg("2", "[bash]: ls -la")}`;
	assert.equal(plain(capsulizeLine(line, OPTS)), `├─ ${L}bash${R}: ls -la`);
});

test("half and block styles keep columns too", () => {
	for (const style of ["half", "block"] as const) {
		const line = `x ${fg(VIOLET, "[发送]")}`;
		const out = capsulizeLine(line, { ...OPTS, style });
		assert.equal(width(out), width(line), style);
		assert.ok(!plain(out).includes("["), style);
	}
	assert.equal(plain(capsulizeLine(fg(VIOLET, "[发送]"), { ...OPTS, style: "half" })), "▐发送▌");
});

test("brackets in uncolored text are left alone", () => {
	same("[群聊] 按钮");
	same("logic [7:0] data;");
	same("\x1b[39m[foo]\x1b[0m");
});

test("brackets inside a running colored run are left alone", () => {
	same(fg("32", "see [foo] here"));
	same(fg("32", "arr[i] = 1"));
});

test("code-like, numeric, checkbox and link brackets are left alone", () => {
	for (const s of ["[7:0]", "[1]", "[x]", "[ ]", '["a"]', "[a=b]", "[ -f x ]", "[]", "[[x]]"]) same(fg("32", s));
	same(fg("34", "[text](https://example.com)"));
	same(fg("34", "[a][b]"));
	same(`${fg("32", "foo")}${fg("33", "[bar]")}`); // glued to a word
});

test("reverse-video and hidden text is never rewritten", () => {
	same(`\x1b[7m${fg("32", "[sel]")}\x1b[27m`);
	same(`\x1b[8m${fg("32", "[x1]")}\x1b[28m`);
});

test("labels longer than maxWidth are left alone", () => {
	const long = `[${"a".repeat(40)}]`;
	same(fg("32", long));
	assert.notEqual(capsulizeLine(fg("32", long), { ...OPTS, maxWidth: 50 }), fg("32", long));
});

test("hyperlinks and other non-SGR escapes inside a label survive", () => {
	const link = "\x1b]8;;https://x\x07";
	const end = "\x1b]8;;\x07";
	const out = capsulizeLine(fg("32", `[${link}doc${end}]`), OPTS);
	assert.ok(out.includes(`${link}doc${end}`));
	const marker = "\x1b_pi:c\x07";
	assert.equal(plain(capsulizeLine(`${fg("32", "[ok]")}${marker}`, OPTS)), `${L}ok${R}`);
});

test("lines without brackets come back identical", () => {
	const line = fg("32", "nothing here") + "\x1b]8;;https://x\x07link\x1b]8;;\x07";
	assert.equal(capsulizeLine(line, OPTS), line);
});

test("image lines are not touched", () => {
	same(`\x1b_Ga=T,f=100;AAAA\x1b\\${fg("32", "[x1]")}`);
});

test("parseFg understands 16, 256 and truecolor forms", () => {
	assert.deepEqual(parseFg("35"), { kind: "ansi", n: 5 });
	assert.deepEqual(parseFg("95"), { kind: "ansi", n: 13 });
	assert.deepEqual(parseFg("38;5;141"), { kind: "256", n: 141 });
	assert.deepEqual(parseFg("38;2;1;2;3"), { kind: "rgb", r: 1, g: 2, b: 3 });
	assert.deepEqual(parseFg("38:2::1:2:3"), { kind: "rgb", r: 1, g: 2, b: 3 });
	assert.equal(parseFg("39"), undefined);
});

test("CapsuleRenderer caches and drops the cache when the options change", () => {
	const r = new CapsuleRenderer(OPTS);
	const line = fg("32", "[ok]");
	const a = r.line(line);
	assert.equal(r.line(line), a);
	r.setOptions({ ...OPTS, style: "block" });
	assert.notEqual(r.line(line), a);
});

// ---------------------------------------------------------------- review findings (2026-12-11)

test("prose: brackets after inline styling stay brackets", () => {
	const think = "38;2;150;150;170";
	const code = "38;2;190;150;250";
	same(`\x1b[3m\x1b[${think}mI should run \x1b[${code}mnpm test\x1b[${think}m [bar] first\x1b[39m\x1b[23m`);
	same(fg("32", "look at \x1b[1mthis\x1b[22m [WIP] change"));
});

test("a selection ending before a label does not turn it into a capsule", () => {
	same("\x1b[32msee \x1b[7mthe\x1b[27m [foo] here\x1b[39m");
	same("\x1b[32msee \x1b[7mthe \x1b[27m[foo] here\x1b[39m");
});

test("deep indentation does not open the line-start rule to running text", () => {
	same(`\x1b[32m${" ".repeat(25)}see the [foo] here\x1b[39m`);
	same(`\x1b[32m${" ".repeat(24)}see the [foo] here\x1b[39m`);
	// A tag at the start of an indented line still counts.
	assert.equal(plain(capsulizeLine(`\x1b[2m${" ".repeat(30)}[tag] text\x1b[22m`, OPTS)), `${" ".repeat(30)}${L}tag${R} text`);
});

test("styling inside a label (search match, selection, cursor, hidden) keeps the brackets", () => {
	same(fg("35", "[sk\x1b[1;7mill\x1b[22;27m]"));
	same(fg("35", "[sk\x1b[7mill]\x1b[27m"));
	same(fg("35", "[a\x1b[8mb\x1b[28m]"));
});

test("underlined labels (search matches, links) keep the brackets", () => {
	same(`\x1b[4m\x1b[48;5;94m\x1b[38;5;231m[skill]\x1b[39m\x1b[49m\x1b[24m`);
});

test("an overlay composited into a label keeps the brackets and its own colors", () => {
	const reset = "\x1b[0m\x1b]8;;\x07";
	same(`\x1b[2m[comp${reset}\x1b[1;33mCopied!${reset}\x1b[2mmodel] 你好\x1b[22m`);
});

test("CapsuleRenderer: lines drawn every frame stay cached, lines no longer drawn are dropped", () => {
	const r = new CapsuleRenderer(OPTS);
	const lines = Array.from({ length: 300 }, (_, i) => fg("32", `[n${i}]`));
	const gone = fg("32", "[gone]");
	r.line(gone);
	for (let frame = 0; frame < 3 * CapsuleRenderer.ROTATE_FRAMES; frame++) {
		r.nextFrame();
		for (const l of lines) r.line(l);
		assert.ok(lines.every((l) => r.cached(l)), `frame ${frame}`);
	}
	assert.equal(r.cached(gone), false);
});

test("CapsuleRenderer: the size cap turns the cache over without nextFrame", () => {
	const r = new CapsuleRenderer(OPTS, 100);
	const lines = Array.from({ length: 250 }, (_, i) => fg("32", `[n${i}]`));
	for (const l of lines) r.line(l);
	assert.equal(r.cached(lines[0]!), false);
	assert.equal(r.cached(lines[249]!), true);
});

test("CapsuleRenderer: lines without brackets are not cached", () => {
	const r = new CapsuleRenderer(OPTS);
	const line = fg("32", "plain");
	assert.equal(r.line(line), line);
	assert.equal(r.cached(line), false);
});
