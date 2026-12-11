import assert from "node:assert/strict";
import { test } from "node:test";

import { type Frame, OscScanner, type ScanEvent, sameCommand, ShellTracker, unquote } from "../extensions/zellij-shell/shell.ts";

const ST = "\x1b\\";
const A = `\x1b]133;A;click_events=1${ST}`;
const B = `\x1b]133;B${ST}`;
const C = (cmd: string) => `\x1b]133;C;cmdline_url=${encodeURIComponent(cmd)}${ST}`;
const D = (n: number) => `\x1b]133;D;${n}${ST}`;
const HOST = (h: string, p = "/home/u") => `\x1b]7;file://${h}${p}${ST}`;
/** One prompt the way fish draws it: cwd report, title, A, the prompt text, B. */
const PROMPT = (h = "local") => `${HOST(h)}\x1b]0;~${ST}${A}\x1b[38;2;1;2;3m❯ \x1b[0m${B}`;

function scanAll(text: string, cut?: number[]): ScanEvent[] {
	const bytes = Buffer.from(text);
	const s = new OscScanner();
	const out: ScanEvent[] = [];
	let from = 0;
	for (const at of [...(cut ?? []), bytes.length]) {
		out.push(...s.feed(bytes.subarray(from, at)));
		from = at;
	}
	return out;
}

/** Events with adjacent data merged (as bytes, then text): comparable however the input was cut. */
function normal(events: ScanEvent[]) {
	const out: unknown[] = [];
	let data: Buffer[] = [];
	const flush = () => {
		if (data.length) out.push({ kind: "data", text: Buffer.concat(data).toString("utf8") });
		data = [];
	};
	for (const e of events) {
		if (e.kind === "data") data.push(e.bytes);
		else {
			flush();
			out.push(e);
		}
	}
	flush();
	return out;
}

test("scanner: marks with ESC \\ and BEL terminators, cmdline decoded, status parsed", () => {
	const ev = normal(scanAll(`${A}x${B}${C("echo a; b")}out\r\n\x1b]133;D;3\x07${HOST("pillar", "/tmp/a%20b")}`));
	assert.deepEqual(ev, [
		{ kind: "prompt", mark: "A" },
		{ kind: "data", text: "x" },
		{ kind: "prompt", mark: "B" },
		{ kind: "start", cmdline: "echo a; b" },
		{ kind: "data", text: "out\r\n" },
		{ kind: "end", status: 3 },
		{ kind: "host", host: "pillar", path: "/tmp/a b" },
	]);
});

test("scanner: a sequence cut at any byte gives the same events", () => {
	const text = `${PROMPT()}${C("make sim")}\x1b[31mred\x1b[0m line\r\n\x1b[?1049hTUI\x1b[?1049l${D(0)}${PROMPT()}`;
	const whole = normal(scanAll(text));
	const len = Buffer.byteLength(text);
	for (let cut = 1; cut < len; cut++) assert.deepEqual(normal(scanAll(text, [cut])), whole, `cut at ${cut}`);
	assert.ok(whole.some((e) => (e as { kind: string }).kind === "alt"));
});

test("scanner: other OSC and CSI sequences, and 133 marks we do not use, stay in the data", () => {
	const text = `a\x1b]0;title${ST}b\x1b[2Kc\x1b]133;P;k=i${ST}d`;
	assert.deepEqual(normal(scanAll(text)), [{ kind: "data", text }]);
	// D without a number, with err=
	assert.deepEqual(normal(scanAll(`\x1b]133;D;err=CANCEL${ST}`)), [{ kind: "end", status: null, err: "CANCEL" }]);
	// cmdline= (printf %q) form
	assert.deepEqual(normal(scanAll(`\x1b]133;C;cmdline=$'echo \\'hi\\''${ST}`)), [{ kind: "start", cmdline: "echo 'hi'" }]);
});

test("unquote and sameCommand", () => {
	assert.equal(unquote("'a b'"), "a b");
	assert.equal(unquote("a\\ b"), "a b");
	assert.ok(sameCommand("make  sim ", "make sim"));
	assert.ok(!sameCommand("make sim", "make"));
	assert.ok(!sameCommand("x", undefined));
});

function track(chunks: string[], now?: () => number) {
	const log: string[] = [];
	const out = new Map<Frame, string>();
	const t = new ShellTracker(
		{
			onStart: (f) => log.push(`start ${f.cmdline}`),
			onOutput: (f, b) => out.set(f, (out.get(f) ?? "") + b.toString("utf8")),
			onEnd: (f, s) => log.push(`end ${f.cmdline} ${s}`),
			onLogin: (f) => log.push(`login ${f.cmdline} @${f.innerHost}`),
			onPrompt: (d, h) => log.push(`prompt ${d} ${h}`),
			onTyping: () => log.push("typing"),
		},
		now,
	);
	for (const c of chunks) t.feed(Buffer.from(c));
	return { t, log, out };
}

test("tracker: a command's output goes to its frame; prompts and the transient repaint are not output", () => {
	const { t, log, out } = track([PROMPT(), PROMPT(), C("ls"), "a\r\nb\r\n", D(0), PROMPT()]);
	assert.deepEqual(log, ["prompt 0 local", "prompt 0 local", "start ls", "end ls 0", "prompt 0 local"]);
	assert.equal([...out.values()].join(""), "a\r\nb\r\n");
	assert.ok(t.idle);
});

test("tracker: text at the prompt that we did not type means someone is typing; a new prompt clears it", () => {
	let now = 1000;
	const { t, log } = track([PROMPT()], () => now);
	t.feed(Buffer.from("\x1b[2K")); // a repaint without text
	assert.ok(t.idle);
	t.own(); // our own echo
	t.feed(Buffer.from("make sim"));
	assert.ok(t.idle);
	now += 5000;
	t.feed(Buffer.from("x")); // the user
	assert.ok(!t.idle);
	assert.ok(log.includes("typing"));
	t.feed(Buffer.from(PROMPT())); // Ctrl-C at the prompt draws a new one
	assert.ok(t.idle);
});

test("tracker: ssh becomes a login; remote commands stack on it; logout ends it", () => {
	const { t, log, out } = track([
		PROMPT("local"),
		C("ssh THU"),
		"Last login: …\r\n",
		PROMPT("pillar"),
		C("make sim"),
		"UVM_INFO\r\n",
		D(1),
		PROMPT("pillar"),
	]);
	assert.deepEqual(log, [
		"prompt 0 local",
		"start ssh THU",
		"login ssh THU @pillar",
		"prompt 1 pillar",
		"start make sim",
		"end make sim 1",
		"prompt 1 pillar",
	]);
	assert.ok(t.idle, "at the remote prompt the shell takes commands");
	assert.equal(t.stack.length, 1);
	const sim = [...out.keys()].find((f) => f.cmdline === "make sim");
	assert.equal(out.get(sim as Frame), "UVM_INFO\r\n");
	t.feed(Buffer.from(`${C("exit")}${D(0)}`)); // the remote shell's own exit command
	t.feed(Buffer.from(`logout\r\n${D(0)}${PROMPT("local")}`)); // ssh itself ends
	assert.equal(t.stack.length, 0);
	assert.ok(log.includes("end ssh THU 0"));
});

test("tracker: a dropped connection ends the remote command and the login with unknown status", () => {
	const { t, log } = track([PROMPT("local"), C("ssh THU"), PROMPT("pillar"), C("make sim"), "running\r\n"]);
	// ssh dies: local fish reports ssh's end (D) and draws its prompt
	t.feed(Buffer.from(`Connection closed.\r\n${D(255)}${PROMPT("local")}`));
	assert.equal(t.stack.length, 0);
	assert.ok(t.idle);
	assert.deepEqual(log.filter((l) => l.startsWith("end")), ["end make sim null", "end ssh THU 255"]);
});

test("tracker: a full-screen program's output is held back until it leaves the alternate screen", () => {
	const { out } = track([PROMPT(), C("vim f"), "\x1b[?1049h", "SCREEN DRAWING", "\x1b[?1049l", "after\r\n", D(0)]);
	assert.equal([...out.values()].join(""), "after\r\n");
});

test("tracker: an end with no prompt after it ends the top command when the next command starts, or on close", () => {
	const { t, log } = track([PROMPT(), C("a"), D(2), C("b"), "x"]);
	assert.deepEqual(log.slice(1), ["start a", "end a 2", "start b"]);
	t.close();
	assert.ok(log.includes("end b null"));
});

test("tracker: a D with nothing running is ignored", () => {
	const { t, log } = track([D(0), PROMPT()]);
	assert.deepEqual(log, ["prompt 0 local"]);
	assert.equal(t.stack.length, 0);
});

test("tracker: a snapshot taken mid-run restores into a tracker that ends the same command", () => {
	const { t } = track([PROMPT("local"), C("ssh THU"), PROMPT("pillar"), C("make sim"), "run\r\n"]);
	const saved = JSON.parse(JSON.stringify(t.snapshot()));
	const log: string[] = [];
	const r = ShellTracker.restore(saved, { onEnd: (f, s) => log.push(`end ${f.cmdline} ${s}`), onOutput: (f, b) => log.push(`out ${f.cmdline} ${b}`) });
	assert.equal(r.stack.length, 2);
	assert.ok(r.stack[0].login);
	r.feed(Buffer.from(`more\r\n${D(0)}${PROMPT("pillar")}`));
	assert.deepEqual(log, ["out make sim more\r\n", "end make sim 0"]);
	assert.ok(r.idle);
});

test("tracker: our own-echo window closes when our command starts; typing right after it is the user's", () => {
	let now = 1000;
	const { t } = track([PROMPT()], () => now);
	t.own(3000);
	t.feed(Buffer.from(`true${C("true")}${D(0)}${PROMPT()}`));
	now += 500; // still inside the 3 s window we opened, past the prompt drawing
	t.feed(Buffer.from("ech"));
	assert.ok(t.typing);
});

test("tracker: a right prompt drawn with the prompt is not typing; text that comes later is", () => {
	let now = 1000;
	const { t } = track([], () => now);
	t.feed(Buffer.from(`${PROMPT()}\x1b[60C\x1b[90m12:00 (12/10)\x1b[0m\r\x1b[2C`)); // fish_right_prompt, same burst
	now += 50;
	t.feed(Buffer.from("\x1b[90m~/proj\x1b[0m")); // still part of the prompt's drawing
	assert.ok(!t.typing, "the right prompt is not typing");
	now += 2000;
	t.feed(Buffer.from("ls"));
	assert.ok(t.typing);
});

test("tracker: a snapshot between a D and the next prompt keeps the pending end", () => {
	const { t } = track([PROMPT("local"), C("make"), "out\r\n", D(2)]);
	const log: string[] = [];
	const r = ShellTracker.restore(JSON.parse(JSON.stringify(t.snapshot())), {
		onEnd: (f, s) => log.push(`end ${f.cmdline} ${s}`),
		onLogin: (f) => log.push(`login ${f.cmdline}`),
	});
	r.feed(Buffer.from(PROMPT("local")));
	assert.deepEqual(log, ["end make 2"]);
	assert.ok(r.idle);
});
