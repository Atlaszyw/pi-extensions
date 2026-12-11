/** Unit tests of the key-output digest (plain node, no pi): node --test test/digest.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
	capLines,
	classifyLine,
	digest,
	GROUP_CAP,
	KeyIndex,
	lineShape,
	type OutLine,
} from "../extensions/zellij-shell/digest.ts";
import { LIMITS, ProcessManager } from "../extensions/zellij-shell/manager.ts";

const root = mkdtempSync(join(tmpdir(), "zs-digest-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** Numbered lines and their key index, as a process would have them. */
function run(texts: string[], stream: OutLine["stream"] = "stdout") {
	const keys = new KeyIndex();
	const lines = texts.map((text, i) => ({ stream, text, n: i + 1 }));
	for (const l of lines) keys.add(l.n, l);
	return { keys, lines, total: lines.length };
}

const filler = (from: number, count: number) => Array.from({ length: count }, (_, i) => `compiling unit ${from + i}`);

// ---------------------------------------------------------------- classification

test("classifyLine: errors of compilers, runtimes, make, npm and EDA tools", () => {
	for (const line of [
		"src/main.c:12:5: error: 'x' undeclared (first use in this function)",
		"make: *** [Makefile:12: all] Error 2",
		"Traceback (most recent call last):",
		"TypeError: Cannot read properties of undefined",
		"npm ERR! code ELIFECYCLE",
		"thread 'main' panicked at src/main.rs:2:5",
		"UVM_ERROR @ 1200ns: uvm_test_top.env.sb [SB] data mismatch",
		"UVM_FATAL tb.sv(40) @ 0: reporter [CFG] no vif",
		"Error-[SE] Syntax error",
		"*E,UNDIDN (top.sv,3|5): 'foo': undeclared identifier.",
		"%Error: top.v:3:1: syntax error",
		"FAILED tests/test_a.py::test_x - assert 1 == 2",
		"\tOffending '(a == b)'",
		"/usr/bin/ld: main.o: undefined reference to `foo'",
		"Segmentation fault (core dumped)",
	]) {
		assert.equal(classifyLine(line), "error", line);
	}
});

test("classifyLine: warnings, including failure words inside a warning", () => {
	for (const line of [
		"src/a.c:3:1: warning: unused variable 'y'",
		"Warning-[TFIPC] Too few instance port connections",
		"*W,IMPLICIT: implicit wire",
		"UVM_WARNING @ 10: reporter [X] odd",
		"npm WARN deprecated left-pad@1.0.0",
		"warning: could not find config, using defaults",
	]) {
		assert.equal(classifyLine(line), "warning", line);
	}
});

test("classifyLine: summaries and results, also those with error words in them", () => {
	for (const line of [
		"===== 3 failed, 10 passed in 1.23s =====",
		"Tests: 1 failed, 4 passed, 5 total",
		"Errors: 0, Warnings: 2",
		"UVM_ERROR :    0",
		"--- UVM Report Summary ---",
		"BUILD SUCCESS",
		"1 error generated.",
		"Done in 1.52s.",
		"  ➜  Local:   http://localhost:5173/",
		"$finish called from file \"tb.sv\", line 40.",
		"           V C S   S i m u l a t i o n   R e p o r t",
	]) {
		assert.equal(classifyLine(line), "summary", line);
	}
});

test("classifyLine: ordinary lines are not key lines", () => {
	for (const line of [
		"compiling foo.c",
		"gcc -Wall -Werror -c foo.c",
		"no errors found",
		"error_count updated",
		"terror and mirror",
		"UVM_INFO @ 0: reporter [RNTST] Running test base_test...",
		"",
		"ok",
	]) {
		assert.equal(classifyLine(line), undefined, line);
	}
});

test("lineShape: lines that differ only in numbers and hex values have one shape", () => {
	assert.equal(
		lineShape("UVM_ERROR @ 1200ns: [SB] mismatch addr=0x1f exp=12 got=13"),
		lineShape("UVM_ERROR @ 98000ns: [SB] mismatch addr=0xabc0 exp=7 got=8"),
	);
	assert.notEqual(lineShape("a.c:1: error: x undeclared"), lineShape("b.c:1: error: y undeclared"));
});

// ---------------------------------------------------------------- the index

test("KeyIndex groups by shape, counts lines, keeps the first errors and the latest summaries", () => {
	const keys = new KeyIndex();
	keys.add(5, { stream: "stderr", text: "UVM_ERROR @ 10: mismatch exp=1 got=2" });
	keys.add(9, { stream: "stderr", text: "UVM_ERROR @ 90: mismatch exp=3 got=4" });
	keys.add(12, { stream: "stdout", text: "hello" });
	assert.equal(keys.lines.error, 2);
	const [g] = keys.groups.error.values();
	assert.equal(g.count, 2);
	assert.equal(g.first.n, 5);
	assert.equal(g.last.n, 9);

	const capped = new KeyIndex();
	// Distinct shapes need distinct letters (numbers are evened out).
	const word = (i: number) => i.toString(26).replace(/[0-9]/g, (d) => "qrstuvwxyz"[Number(d)]);
	for (let i = 0; i < GROUP_CAP.error + 5; i++) capped.add(i + 1, { stream: "stdout", text: `error: problem ${word(i)}` });
	assert.equal(capped.groups.error.size, GROUP_CAP.error);
	assert.equal(capped.unindexed.error, 5);
	assert.ok([...capped.groups.error.values()].some((x) => x.first.n === 1), "the first error kind stays");

	for (let i = 0; i < GROUP_CAP.summary + 5; i++) capped.add(1000 + i, { stream: "stdout", text: `BUILD SUCCESS ${word(i)}` });
	assert.equal(capped.groups.summary.size, GROUP_CAP.summary);
	const latest = Math.max(...[...capped.groups.summary.values()].map((x) => x.last.n));
	assert.equal(latest, 1000 + GROUP_CAP.summary + 4, "the latest summary stays");
});

// ---------------------------------------------------------------- digest

const VIEW = { budget: 2500, tail: 10, whole: 20 };

test("digest: short output is shown whole, with stderr marked", () => {
	const { keys, lines, total } = run(["compiling", "error: boom"], "stderr");
	const d = digest({ total, recent: lines, keys }, VIEW);
	assert.equal(d.whole, true);
	assert.equal(d.text, "[err] compiling\n[err] error: boom");
});

test("digest: long output keeps an early error with its log line, the summary and the end", () => {
	const texts = [
		...filler(0, 100),
		"src/a.c:3:1: warning: unused variable 'y'",
		...filler(100, 400),
		"src/main.c:12:5: error: 'x' undeclared",
		...filler(500, 3000),
		...Array.from({ length: 57 }, (_, i) => `UVM_ERROR @ ${i * 10}ns: [SB] mismatch exp=${i} got=${i + 1}`),
		...filler(4000, 2000),
		"UVM_ERROR :   58",
		...filler(9000, 30),
	];
	const { keys, lines, total } = run(texts);
	const d = digest({ total, recent: lines.slice(-30), keys }, VIEW);
	assert.equal(d.whole, false);
	assert.ok(d.text.length <= VIEW.budget, `${d.text.length} chars`);
	assert.match(d.text, new RegExp(`^\\[digest of ${total} lines: 58 error lines, 1 warning line;`));
	assert.match(d.text, /\nerrors \(2 kinds\):\nL502 src\/main\.c:12:5: error: 'x' undeclared\nL3503 UVM_ERROR @ 0ns: \[SB\] mismatch exp=0 got=1 {2}\[×57, last L3559\]/);
	assert.match(d.text, /\nwarnings \(1 kind\):\nL101 src\/a\.c:3:1: warning/);
	assert.match(d.text, /\nsummary lines:\nL5560 UVM_ERROR : {3}58/);
	assert.match(d.text, /\nlast 10 lines \(L5581-5590\):\ncompiling unit 9020\n/);
	assert.ok(d.text.endsWith("compiling unit 9029"));
	assert.ok(!d.text.includes("compiling unit 9019"), "no more than the tail");
});

test("digest: no key lines, and key lines inside the tail are not repeated above it", () => {
	const plain = run(filler(0, 200));
	const d = digest({ total: plain.total, recent: plain.lines.slice(-30), keys: plain.keys }, VIEW);
	assert.match(d.text, /^\[digest of 200 lines: no error or warning lines;/);
	assert.match(d.text, /\nlast 10 lines \(L191-200\):/);

	const late = run([...filler(0, 100), "error: at the end", "compiling done"]);
	const e = digest({ total: late.total, recent: late.lines.slice(-30), keys: late.keys }, VIEW);
	assert.ok(!e.text.includes("errors ("), e.text);
	assert.equal(e.text.split("error: at the end").length, 2, "shown once, in the tail");
});

test("digest: many error kinds stay within budget and say how many were left out", () => {
	const texts: string[] = [];
	for (let i = 0; i < 200; i++) texts.push(`src/f${i}.c:1:1: error: ${"thing".repeat(i % 7)} broken in a different way ${"z".repeat(i)}`, ...filler(i * 10, 9));
	const { keys, lines, total } = run(texts);
	const d = digest({ total, recent: lines.slice(-30), keys }, { budget: 2000, tail: 8, whole: 15 });
	assert.ok(d.text.length <= 2000, `${d.text.length} chars`);
	assert.match(d.text, /\nL1 src\/f0\.c:1:1: error/, "the first error is kept");
	assert.match(d.text, /… \d+ more kinds not shown \(use output with grep, or read the log\)/);
});

test("digest: very long lines are cut", () => {
	const { keys, lines, total } = run([`error: ${"x".repeat(5000)}`, ...filler(0, 100)]);
	const d = digest({ total, recent: lines.slice(-30), keys }, VIEW);
	assert.ok(d.text.length <= VIEW.budget);
	assert.match(d.text, /L1 error: x{293} …/);
});

test("capLines keeps the newest lines that fit and counts the rest", () => {
	const lines: OutLine[] = Array.from({ length: 100 }, (_, i) => ({ stream: i % 2 ? "stderr" : "stdout", text: `line ${i}` }));
	const { text, cut } = capLines(lines, 100, 500);
	assert.ok(text.length <= 100);
	assert.ok(text.endsWith("[err] line 99"));
	assert.equal(cut, 100 - text.split("\n").length);
	assert.equal(capLines(lines, 100, 500, false).text.includes("[err]"), false);
	assert.deepEqual(capLines([{ stream: "stdout", text: "x".repeat(300) }], 10, 500).cut, 0, "one line is always shown");
});

// ---------------------------------------------------------------- with a real process

test("a process numbers its lines as in its log and indexes key lines beyond the memory buffer", async () => {
	const m = new ProcessManager({ logParent: root, onEvent: () => {} });
	try {
		const total = LIMITS.bufferLines * 2;
		const proc = m.start({
			command: `echo 'error: early failure' >&2; sleep 0.2; seq 2 ${total}`,
			cwd: root,
		});
		await proc.finished;
		await new Promise((ok) => setTimeout(ok, 100)); // log stream flush
		assert.equal(proc.lineCount, total);
		assert.ok(proc.lines.length < total, "the first lines left the memory buffer");
		const [g] = proc.keys.groups.error.values();
		assert.equal(g.first.n, 1);
		assert.equal(g.first.stream, "stderr");

		const recent = proc.recent(3);
		assert.deepEqual(
			recent.map((l) => [l.n, l.text]),
			[
				[total - 2, String(total - 2)],
				[total - 1, String(total - 1)],
				[total, String(total)],
			],
		);
		const log = readFileSync(proc.logPath, "utf8").split("\n");
		assert.equal(log[0], "error: early failure");
		for (const l of recent) assert.equal(log[(l.n ?? 0) - 1], l.text, "L<n> is line n of the log");

		const d = digest({ total: proc.lineCount, recent: proc.recent(30), keys: proc.keys }, VIEW);
		assert.match(d.text, /\nL1 \[err\] error: early failure\n/);
	} finally {
		await m.shutdown();
	}
});

test("onOutput reports output of listed processes only", async () => {
	const seen: string[] = [];
	const m = new ProcessManager({ logParent: root, onEvent: () => {}, onOutput: (p) => seen.push(p.id) });
	try {
		const hidden = m.start({ command: "echo hidden", cwd: root, hidden: true });
		const shown = m.start({ command: "echo shown", cwd: root });
		await Promise.all([hidden.finished, shown.finished]);
		assert.ok(seen.includes(shown.id));
		assert.ok(!seen.includes(hidden.id));
	} finally {
		await m.shutdown();
	}
});

test("digest from a line: only the new lines, whole when few, numbered as in the log", () => {
	const texts = [...filler(0, 500), "error: old failure", ...filler(500, 100), "error: new failure", ...filler(600, 20)];
	const all = run(texts);
	const from = 550;
	const fresh = all.lines.filter((l) => l.n > from);
	const keys = new KeyIndex();
	for (const l of fresh) keys.add(l.n, l);
	const d = digest({ total: all.total, from, recent: fresh.slice(-30), keys }, VIEW);
	assert.equal(d.whole, false);
	assert.match(d.text, /^\[digest of 72 new lines \(L551-622\): 1 error line;/);
	assert.match(d.text, /\nL602 error: new failure\n/);
	assert.ok(!d.text.includes("old failure"));

	const few = all.lines.filter((l) => l.n > 610);
	const fewKeys = new KeyIndex();
	for (const l of few) fewKeys.add(l.n, l);
	const w = digest({ total: all.total, from: 610, recent: few, keys: fewKeys }, VIEW);
	assert.equal(w.whole, true);
	assert.ok(w.text.startsWith("compiling unit 608\ncompiling unit 609"), w.text);
	assert.equal(w.text.split("\n").length, 12);
});
