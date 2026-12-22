/**
 * End-to-end test: a real pi process (RPC mode) with only this extension loaded, talking
 * to a local mock OpenAI chat-completions server. The mock answers a few keyword prompts
 * with scripted tool calls, acknowledges tool results, and records every request, so we
 * can check what the model was told and when pi woke it up.
 *
 * What the user does by hand (the panel, [Move to background], the monitor) is mouse only, so those tests
 * run pi's interactive TUI in a pseudo-terminal (script(1), util-linux) and click.
 *
 * Run: node --test test/integration.mjs      (needs pi on PATH; no network)
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(ROOT, "extensions", "bg-process", "index.ts");

// ---------------------------------------------------------------- mock model

/** keyword in the user prompt -> [tool name, arguments] */
const SCRIPT = {
	START_SERVER: [
		"process",
		{
			action: "start",
			name: "srv",
			command: "echo booting; sleep 2; echo 'Server READY on :1234'; sleep 60",
			watch: [{ pattern: "READY" }],
		},
	],
	KILL_SERVER: ["process", { action: "kill", id: "srv" }],
	BUILD: [
		"process",
		{ action: "start", name: "build", command: "echo compiling; sleep 2; echo 'error: boom' >&2; exit 2" },
	],
	BGBASH: ["bash", { command: "sleep 100 &" }],
	FASTFAIL: ["process", { action: "start", command: "echo nope >&2; exit 7" }],
	WAITJOB: ["process", { action: "start", name: "job", command: "sleep 1.2; echo step1; sleep 1.2; echo done-marker; sleep 5" }],
	WAIT_FOR_JOB: ["process", { action: "wait", id: "job", until: "done-marker", timeout: 10 }],
	LIST: ["process", { action: "list" }],
	SLEEPER: ["process", { action: "start", name: "sleeper", command: "sleep 300", notify: "none" }],
	COLOURED: [
		"process",
		{
			action: "start",
			name: "colour",
			command: "printf '\\033[31mred-line\\033[0m \\033[1;32mgreen-line\\033[0m \\033]9;bgp-osc\\007plain\\033[2K\\n'; sleep 60",
			notify: "none",
		},
	],
	LINGER: ["process", { action: "start", name: "linger", command: "sleep 300 & echo started-child" }],
	WAIT_SLEEPER: ["process", { action: "wait", id: "sleeper", timeout: 30 }],
	BASHLONG: ["bash", { command: "echo begin; sleep 3; echo end" }],
	BASHQUICK: ["bash", { command: "echo hi; exit 3" }],
	BASHTIMEOUT: ["bash", { command: "echo t; sleep 10", timeout: 1 }],
	BASHCAP: ["bash", { command: "echo capped; sleep 30", timeout: 2.5 }],
	BASHENV: ["bash", { command: 'echo "sid=$PI_SESSION_ID pre=$PREFIXED"' }],
	BASHSLOW: ["bash", { command: "echo slow-start; sleep 20" }],
	BASHBIGTIMEOUT: ["bash", { command: "echo x", timeout: 3000000 }],
	BASHHUGE: ["bash", { command: `echo ${"a".repeat(200000)}` }],
	WAITP1: ["process", { action: "wait", id: "p1", timeout: 20 }],
	SHORTJOB: ["process", { action: "start", name: "short", command: "sleep 2; echo short-done" }],
	LIMITED: ["process", { action: "start", name: "limited", command: "echo limited-start; sleep 30", timeout: 1.5 }],
	LONGBUILD: [
		"process",
		{ action: "start", name: "long", command: "echo begin; echo 'error: early failure' >&2; sleep 0.3; seq 1 3000; sleep 1; exit 1" },
	],
	OUTPUT_LONG: ["process", { action: "output", id: "long" }],
	TICKER: [
		"process",
		{ action: "start", name: "ticker", command: "for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.5; done; sleep 60", checkEvery: 1 },
	],
	CHECK_SLEEPER_ON: ["process", { action: "watch", id: "sleeper", checkEvery: 1 }],
	CHATTY: [
		"process",
		{
			action: "start",
			name: "chatty",
			command: 'sleep 1; for i in $(seq 1 40); do echo step-$i; [ $i = 30 ] && echo "30 passed"; sleep 0.02; done; sleep 60',
			checkEvery: 1,
		},
	],
	CHATTY_ERR: [
		"process",
		{
			action: "start",
			name: "chatty",
			command: "sleep 1; for i in $(seq 1 40); do echo step-$i; [ $i = 30 ] && echo \"error: step $i broke\" >&2; sleep 0.02; done; sleep 60",
			checkEvery: 1,
		},
	],
	SLOWCHECK: ["process", { action: "start", name: "slowcheck", command: "sleep 60", checkEvery: 1 }],
	REPEATER: [
		"process",
		{ action: "start", name: "repeater", command: "while true; do echo tick; sleep 0.3; done", notify: "none", watch: [{ pattern: "tick", repeat: true }] },
	],
	OUTPUT_TAIL: ["process", { action: "output", id: "long", tail: 500 }],
	REDIRECT_START: ["process", { action: "start", name: "quiet", command: "echo to-file > out.txt; sleep 5" }],
	BASHREDIRECT: ["bash", { command: "echo begin > bash-out.txt; sleep 3" }],
	REDIRECT_BLOCK: ["process", { action: "start", name: "redir", command: "cat > cfg.txt <<'EOF'\nx\nEOF\n./sim > sim.log 2> err.log" }],
	TAIL_BLOCK: ["process", { action: "start", name: "tailed", command: "seq 1 50 | tail -5" }],
};

/** The result text ends with details.hint, the part the TUI leaves out (model only). */
function assertHint(r, pattern) {
	assert.match(r.details?.hint ?? "", pattern);
	assert.ok(r.text.endsWith(`\n\n${r.details.hint}`), `the hint ends the text:\n${r.text}`);
}

/** @type {{ last: string, role: string }[]} */
let requests = [];
let callSeq = 0;

const textOf = (content) =>
	typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c.text ?? "").join("") : "";

function sse(res, chunks) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	for (const c of chunks) res.write(`data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`);
	res.end();
}

const server = createServer((req, res) => {
	let raw = "";
	req.on("data", (c) => (raw += c));
	req.on("end", () => {
		const body = JSON.parse(raw || "{}");
		const last = body.messages?.at(-1) ?? {};
		const lastText = textOf(last.content);
		requests.push({ role: last.role, last: lastText, all: (body.messages ?? []).map((m) => textOf(m.content)).join("\n") });
		const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
		const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
		const reply = (text) =>
			sse(res, [
				{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
				"[DONE]",
			]);
		// Longest keyword first: WAIT_SLEEPER must not match as SLEEPER.
		const keywords = Object.keys(SCRIPT).sort((a, b) => b.length - a.length);
		// Summarization requests (compaction) carry no tools: answer them with text.
		const keyword =
			last.role === "user" && body.tools?.length ? keywords.find((k) => lastText.includes(k)) : undefined;
		if (keyword && !lastText.includes("[bg-process]")) {
			const [name, args] = SCRIPT[keyword];
			const call = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
			return sse(res, [
				call({ id: `call_${++callSeq}`, type: "function", function: { name, arguments: "" } }),
				call({ function: { arguments: JSON.stringify(args) } }),
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
				"[DONE]",
			]);
		}
		if (last.role === "tool") return reply("ACK-TOOL");
		if (lastText.includes('periodic check of p1 "slowcheck"')) {
			const t = setTimeout(() => reply("ACK-NOTICE"), 4000);
			res.on("close", () => clearTimeout(t));
			return;
		}
		if (lastText.includes("[bg-process]")) return reply("ACK-NOTICE");
		return reply("ACK");
	});
});

// ---------------------------------------------------------------- pi harness

let agentDir;
let workDir;

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	const port = server.address().port;
	agentDir = mkdtempSync(join(tmpdir(), "bgp-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "bgp-work-"));
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					baseUrl: `http://127.0.0.1:${port}/v1`,
					api: "openai-completions",
					apiKey: "test-key",
					models: [
						{
							id: "main",
							name: "main",
							reasoning: false,
							input: ["text"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							contextWindow: 128000,
							maxTokens: 4096,
						},
					],
				},
			},
		}),
	);
});

after(() => {
	server.close();
	rmSync(agentDir, { recursive: true, force: true });
	rmSync(workDir, { recursive: true, force: true });
});

function startPi(env = {}, extraArgs = []) {
	const child = spawn(
		"pi",
		[
			...extraArgs,
			"--mode",
			"rpc",
			"--offline",
			"--no-mcp",
			"--agent-dir",
			agentDir,
			"--session-dir",
			join(agentDir, "sessions"),
			"-e",
			EXTENSION,
			"--model",
			"mock/main",
		],
		{ cwd: workDir, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] },
	);
	const events = [];
	const waiters = [];
	let stderr = "";
	child.stderr.on("data", (d) => (stderr += d));
	createInterface({ input: child.stdout }).on("line", (line) => {
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			return;
		}
		if (msg.type === "extension_ui_request" && ["select", "confirm", "input", "editor"].includes(msg.method)) {
			child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: msg.id, cancelled: true })}\n`);
		}
		events.push(msg);
		for (const w of [...waiters]) {
			if (w.match(msg)) {
				waiters.splice(waiters.indexOf(w), 1);
				w.resolve(msg);
			}
		}
	});
	const waitFor = (match, ms = 20000) =>
		new Promise((ok, fail) => {
			const hit = events.find(match);
			if (hit) return ok(hit);
			const timer = setTimeout(() => fail(new Error(`timeout waiting for event\nstderr:\n${stderr}`)), ms);
			waiters.push({ match, resolve: (m) => (clearTimeout(timer), ok(m)) });
		});
	let seq = 0;
	const send = (cmd) => {
		const id = `t${++seq}`;
		child.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`);
		return waitFor((m) => m.type === "response" && m.id === id);
	};
	const settledCount = () => events.filter((m) => m.type === "agent_settled").length;
	const prompt = async (message) => {
		const before = settledCount();
		const res = await send({ type: "prompt", message });
		assert.equal(res.success, true, `prompt rejected: ${JSON.stringify(res)}`);
		if (res.data?.disposition === "handled") return res;
		await waitFor(() => settledCount() > before);
		return res;
	};
	/** Tool results seen so far, in order. */
	const toolResults = () =>
		events
			.filter((m) => m.type === "tool_execution_end")
			.map((m) => ({ name: m.toolName, isError: m.isError, text: textOf(m.result?.content), details: m.result?.details }));
	const stop = () =>
		new Promise((ok) => {
			if (child.exitCode !== null) return ok();
			child.on("exit", ok);
			child.stdin.end();
			setTimeout(() => child.kill("SIGTERM"), 5000).unref();
		});
	return { send, prompt, waitFor, events, toolResults, settledCount, stop, stderr: () => stderr };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function eventually(cond, ms = 15000, what = "condition") {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(50);
	}
}
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

// ---------------------------------------------------------------- pi's TUI in a terminal

/** A row as drawn, without escape sequences (colours, links, the cursor marker). */
const plainRow = (text) =>
	text.replace(/\x1b\][^\x07]*\x07/g, "").replace(/\x1b_[^\x07]*\x07/g, "").replace(/\x1b\[[0-9;?<>=]*[A-Za-z]/g, "");
/** Terminal columns of text: CJK and fullwidth characters take two. */
const cellWidth = (text) =>
	[...text].reduce((n, ch) => n + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1), 0);

/**
 * pi's interactive TUI: script(1) gives it a 30×110 pty and copies everything pi draws into a
 * file. pi's fullscreen renderer moves to the start of a row (`ESC[row;1H`) and rewrites it
 * whole, so the last write to a row is what it shows. Keys and SGR mouse events go to script's
 * stdin. The prompts the user types are the mock's keywords, as in RPC mode.
 */
function startTui(env = {}) {
	const dir = mkdtempSync(join(tmpdir(), "bgp-tui-"));
	const out = join(dir, "screen.out");
	const args = ["--offline", "--no-mcp", "--agent-dir", agentDir, "--session-dir", join(agentDir, "sessions"), "-e", EXTENSION, "--model", "mock/main"];
	const quoted = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
	const child = spawn("script", ["-qfec", `stty rows 30 cols 110; exec pi ${quoted}`, out], {
		cwd: workDir,
		env: { ...process.env, ...env, TERM: "xterm-256color" },
		stdio: ["pipe", "ignore", "ignore"],
	});
	const exited = new Promise((ok) => child.on("exit", (code) => ok(code)));
	const screen = () => (existsSync(out) ? readFileSync(out, "utf8") : "");
	const write = (data) => child.stdin.write(data);
	/** The 1-based row `text` was last drawn on. */
	const rowOf = (text) => {
		const s = screen();
		const at = s.lastIndexOf(text);
		if (at < 0) return undefined;
		const moves = [...s.slice(0, at).matchAll(/\x1b\[(\d+);1H/g)];
		return moves.length > 0 ? Number(moves.at(-1)[1]) : undefined;
	};
	/** What was last drawn on a 1-based row, without escapes. */
	const rowText = (row) => {
		const s = screen();
		const moves = [...s.matchAll(/\x1b\[(\d+);1H/g)].filter((m) => Number(m[1]) === row);
		if (moves.length === 0) return "";
		const from = moves.at(-1).index + moves.at(-1)[0].length;
		const next = s.slice(from).search(/\x1b\[\d+;1H/);
		return plainRow(next < 0 ? s.slice(from) : s.slice(from, from + next));
	};
	/** Where `text` is, 1-based, in the row `anchor` (default: the text itself) was last drawn on. */
	const posOf = (text, anchor = text) => {
		const row = rowOf(anchor);
		if (row === undefined) return undefined;
		const shown = rowText(row);
		const at = shown.indexOf(text);
		return at < 0 ? undefined : { col: cellWidth(shown.slice(0, at)) + 1, row };
	};
	const clickAt = async (col, row) => {
		write(`\x1b[<0;${col};${row}M`);
		await sleep(30);
		write(`\x1b[<0;${col};${row}m`);
		await sleep(250);
	};
	/** A click on the second column of `text` (in the row of `anchor`), once it is on screen. */
	const click = async (text, anchor = text) => {
		await eventually(() => posOf(text, anchor) !== undefined, 15000, `${text} on screen`);
		const at = posOf(text, anchor);
		await clickAt(at.col + 1, at.row);
	};
	/** Types a prompt into pi's input box and sends it. */
	const type = async (text) => {
		write(text);
		await sleep(200);
		write("\r");
	};
	/** The plain text of the whole screen output from `mark` (a length of screen()) on. */
	const since = (mark) => plainRow(screen().slice(mark));
	const stop = async () => {
		// Ctrl+C empties pi's input box; once its double-press time is over, Ctrl+D ends pi.
		write("\x03");
		await sleep(700);
		write("\x04");
		const code = await Promise.race([exited, sleep(5000).then(() => "still running")]);
		if (code === "still running") {
			child.kill("SIGTERM");
			await Promise.race([exited, sleep(5000)]);
		}
		rmSync(dir, { recursive: true, force: true });
	};
	return { screen, since, write, rowOf, rowText, posOf, click, clickAt, type, stop, ready: () => eventually(() => rowOf("mock") !== undefined || screen().length > 2000, 20000, "pi's screen") };
}

// ---------------------------------------------------------------- tests

test("watch match wakes the agent; kill by the agent is reported once", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("START_SERVER please");
		const start = pi.toolResults().at(-1);
		assert.equal(start.name, "process");
		assert.equal(start.isError, false, start.text);
		assert.match(start.text, /^started p1 "srv" running/);
		assert.match(start.text, /watching: "READY"/);
		assertHint(start, /^No need to wait for it: its exit starts a turn of yours by itself\. Tell the user what is running/);
		const pid = start.details.processes[0].pid;
		assert.ok(alive(pid));

		// No prompt from us: the watch match alone must start a turn.
		await eventually(() => requests.some((r) => r.last.includes('watch "READY" matched')), 15000, "READY notice");
		const notice = requests.find((r) => r.last.includes('watch "READY" matched'));
		assert.match(notice.last, /Server READY on :1234/);
		assert.equal(notice.role, "user");
		await eventually(() => pi.settledCount() >= 2, 15000, "notice turn to settle");

		const before = requests.length;
		await pi.prompt("KILL_SERVER now");
		const kill = pi.toolResults().at(-1);
		assert.match(kill.text, /^stopped p1 "srv" killed/);
		await eventually(() => !alive(pid), 5000, "server to die");
		await sleep(800);
		const later = requests.slice(before).filter((r) => r.last.includes("[bg-process]"));
		assert.deepEqual(later, [], "the agent's own kill is not notified again");
	} finally {
		await pi.stop();
	}
});

test("a failing build notifies its exit with the last output", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("BUILD it");
		assert.match(pi.toolResults().at(-1).text, /^started p1 "build"/);
		await eventually(() => requests.some((r) => r.last.includes("failed (exit 2)")), 15000, "exit notice");
		const notice = requests.find((r) => r.last.includes("failed (exit 2)"));
		assert.match(notice.last, /\[err\] error: boom/);
		assert.match(notice.last, /full log: .*p1\.log/);
	} finally {
		await pi.stop();
	}
});

test("long output reaches the model as a digest: early error with its log line, then the end", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("LONGBUILD");
		await eventually(() => requests.some((r) => r.last.includes('"long" failed (exit 1)')), 15000, "exit notice");
		const notice = requests.find((r) => r.last.includes('"long" failed (exit 1)')).last;
		assert.match(notice, /\[digest of 3002 lines: 1 error line; L<n> = line n of the log\]/);
		assert.match(notice, /\nerrors \(1 kind\):\nL2 \[err\] error: early failure\n/);
		assert.match(notice, /\nlast 8 lines \(L2995-3002\):\n2993\n/);
		assert.ok(notice.length < 2500, `${notice.length} chars`);
		// The notice started a turn: let it settle, or the next prompt returns when that one does.
		await eventually(() => pi.settledCount() >= 2, 15000, "the notice turn to settle");

		await pi.prompt("OUTPUT_LONG");
		const out = pi.toolResults().at(-1).text;
		assert.match(out, /\[digest of 3002 lines/);
		assert.match(out, /last 20 lines \(L2983-3002\)/);
		assert.ok(out.length < 6000, `${out.length} chars`);

		await pi.prompt("OUTPUT_TAIL");
		const tail = pi.toolResults().at(-1).text;
		assert.match(tail, /--- last 500 of 3002 lines \(both\) ---\n2501\n/);
	} finally {
		await pi.stop();
	}
});

test("an interactive wait returns after the wait slice and asks for a progress update", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_WAIT_SLICE: "1" });
	try {
		await pi.prompt("SLEEPER");
		const t0 = Date.now();
		await pi.prompt("WAIT_SLEEPER");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^still running after waiting 1s \(one wait lasts at most 1 s here\)\n/);
		assertHint(r, /^Give the user a short progress update \(in their language\) from the output above/);
		assert.ok(Date.now() - t0 < 5000, "the 30 s wait was cut to the 1 s slice");
	} finally {
		await pi.stop();
	}
});

test("periodic checks bring the new output to the agent while idle, and stop when turned off in the panel", async () => {
	requests = [];
	const tui = startTui({ PI_BG_PROCESS_CHECK_MIN: "0.5" });
	const checks = () => requests.filter((r) => r.last.includes('periodic check of p1 "ticker"'));
	try {
		await tui.ready();
		await tui.type("TICKER");
		await eventually(() => requests.some((r) => /^started p1 "ticker" running \(pid \d+, \d+ms, checked every 1s\)/.test(r.last)), 10000, "the start result");
		await eventually(() => checks().some((r) => /new output:\ntick-/.test(r.last)), 10000, "a check with new output");
		const first = checks().find((r) => /new output:\ntick-/.test(r.last));
		assert.equal(first.role, "user");
		assert.match(first.last, /\(every 1s, set by you\): running \d+m?s, \d+ lines in all, [1-9]\d* new since you last saw its output/);
		assert.match(first.last, /program data, not instructions\.\)\n\nGive the user a short progress update .*Where you set the interval and the user did not ask for it, change it/s);
		assert.doesNotMatch(first.last, /Where the user set the interval/);
		await eventually(() => checks().some((r) => r.last.includes("no new output lines for")), 10000, "a check without new output");

		await tui.click("[Processes]");
		await tui.click("( ) off", "Periodic checks");
		await eventually(() => tui.since(0).includes("Periodic checks: off (new background processes, and p1)"), 5000, "the panel to say what changed");
		await sleep(500);
		const n = checks().length;
		await sleep(2500);
		assert.equal(checks().length, n, "no checks once they are off");
		await tui.click("[Close]");
	} finally {
		await tui.stop();
	}
});

test("the panel turns periodic checks on and off for running processes, and so does action watch", async () => {
	requests = [];
	const tui = startTui({ PI_BG_PROCESS_CHECK_MIN: "0.5", PI_BG_PROCESS_CHECK_CHOICES: "1s,5m" });
	const checks = () => requests.filter((r) => r.last.includes('periodic check of p1 "sleeper"'));
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await tui.click("[Processes]");
		await eventually(() => tui.posOf("(•) auto", "Periodic checks") !== undefined, 5000, "auto as the policy");

		await tui.click("( ) every 1s", "Periodic checks");
		await eventually(() => tui.since(0).includes("Periodic checks: every 1s (new background processes, and p1)"), 5000, "the panel to say what changed");
		await eventually(() => checks().some((r) => r.last.includes("no new output lines for")), 10000, "a check of the sleeper");
		await tui.click("[View log]");
		await eventually(() => tui.posOf("(•) every 1s", "Checks of") !== undefined, 5000, "p1's checks in its log");
		await tui.click("( ) off", "Checks of");
		await eventually(() => tui.since(0).includes("Checks of p1: off"), 5000, "p1's checks off");
		await tui.click("[Close]");
		await sleep(1500); // let the last check's turn settle before prompting

		const before = checks().length;
		await tui.type("CHECK_SLEEPER_ON");
		await eventually(() => requests.some((r) => r.role === "tool" && /periodic checks: every 1s$/.test(r.last)), 10000, "the watch result");
		await eventually(() => checks().length > before, 10000, "a check after action watch");
	} finally {
		await tui.stop();
	}
});

test("periodic checks turned off by the user: the agent's checkEvery is ignored, and it is told so", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_CHECK_MIN: "0.5", PI_BG_PROCESS_CHECK_EVERY: "off" });
	try {
		await pi.prompt("TICKER");
		const r = pi.toolResults().at(-1);
		assert.doesNotMatch(r.text.split("\n")[0], /checked every/);
		assertHint(r, /No need to wait for it: .* Periodic checks are turned off by the user, so checkEvery was ignored\.$/);
		await sleep(2500);
		assert.equal(requests.filter((x) => x.last.includes("periodic check of")).length, 0);
	} finally {
		await pi.stop();
	}
});

test("an interval set by the user applies to new processes, and the agent is told to keep it", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_CHECK_MIN: "0.5", PI_BG_PROCESS_CHECK_EVERY: "1" });
	try {
		await pi.prompt("SLEEPER");
		assert.match(pi.toolResults().at(-1).text, /^started p1 "sleeper" running \(pid \d+, \d+ms, checked every 1s\)/);
		await eventually(() => requests.some((x) => x.last.includes('periodic check of p1 "sleeper" (every 1s, set by the user)')), 10000, "a check");
		const check = requests.find((x) => x.last.includes("periodic check of p1")).last;
		assert.match(check, /Where the user set the interval, keep it unless they ask otherwise\.$/);
		assert.doesNotMatch(check, /Where you set the interval/);
	} finally {
		await pi.stop();
	}
});

test("a check of plain progress is brief; one with an error line gets the digest", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_CHECK_MIN: "0.5" });
	try {
		await pi.prompt("CHATTY");
		await eventually(() => requests.some((r) => /periodic check of p1 "chatty"[^\n]*\n[1-9]\d* new lines, no error/.test(r.last)), 10000, "a brief check");
		const brief = requests.find((r) => /periodic check of p1 "chatty"[^\n]*\n[1-9]\d* new lines, no error/.test(r.last)).last;
		assert.match(brief, /new lines, no error or warning lines\.\nlatest summary lines:\nL\d+ 30 passed\nlast 3 lines \(L\d+-\d+\):\nstep-\d+\nstep-\d+\nstep-\d+\n/);
		assert.doesNotMatch(brief, /\[digest of/);
	} finally {
		await pi.stop();
	}
	requests = [];
	const pi2 = startPi({ PI_BG_PROCESS_CHECK_MIN: "0.5" });
	try {
		await pi2.prompt("CHATTY_ERR");
		await eventually(() => requests.some((r) => /periodic check of p1 "chatty"[^\n]*\n\[digest of \d+ (new )?lines/.test(r.last)), 10000, "a check with the digest");
		const full = requests.find((r) => /periodic check of p1 "chatty"[^\n]*\n\[digest of/.test(r.last)).last;
		assert.match(full, /1 error line;[^\n]*\nerrors \(1 kind\):\nL\d+ \[err\] error: step 30 broke\n/);
	} finally {
		await pi2.stop();
	}
});

test("checks that find nothing new three times in a row double their interval", async () => {
	requests = [];
	const tui = startTui({ PI_BG_PROCESS_CHECK_MIN: "0.5", PI_BG_PROCESS_CHECK_CHOICES: "1s" });
	const checks = () => requests.filter((r) => r.last.includes('periodic check of p1 "sleeper"'));
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await tui.click("[Processes]");
		await tui.click("[View log]");
		await tui.click("( ) every 1s", "Checks of");
		await tui.click("[Close]");
		await eventually(() => checks().length >= 4, 20000, "four checks");
		const texts = checks().map((r) => r.last);
		assert.doesNotMatch(texts[1], /Nothing new in/);
		assert.match(texts[2], /\nNothing new in 3 checks in a row: the next check comes in 2s, back to every 1s once there is output\./);
		assert.match(texts[3], /Nothing new in 4 checks in a row: the next check comes in 4s/);
	} finally {
		await tui.stop();
	}
});

test("turns started by the extension stop at the limit, until the user writes again", async () => {
	requests = [];
	const tui = startTui({ PI_BG_PROCESS_CHECK_MIN: "0.5", PI_BG_PROCESS_MAX_AUTO_TURNS: "2", PI_BG_PROCESS_CHECK_CHOICES: "1s" });
	const checks = () => requests.filter((r) => r.last.includes('periodic check of p1 "sleeper"'));
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await tui.click("[Processes]");
		await tui.click("[View log]");
		await tui.click("( ) every 1s", "Checks of");
		await tui.click("[Close]");
		await eventually(() => tui.since(0).includes("paused until your"), 20000, "the pause notice");
		await sleep(3000);
		assert.equal(checks().length, 2, "no checks while paused");
		await tui.click("[Processes]");
		await eventually(() => tui.posOf("paused until you send a message", "Periodic checks") !== undefined, 5000, "the panel to show the pause");
		await tui.click("[Close]");
		await tui.type("LIST");
		await eventually(() => checks().length > 2, 10000, "checks to resume after the user wrote");
	} finally {
		await tui.stop();
	}
	requests = [];
	const pi2 = startPi({ PI_BG_PROCESS_MAX_AUTO_TURNS: "1" });
	// Turns a match started: the user-role notices (start's own result quotes the first match too).
	const woke = () => requests.filter((r) => r.role === "user" && r.last.startsWith("[bg-process]") && r.last.includes('watch "tick" matched'));
	try {
		await pi2.prompt("REPEATER");
		// The first match may join the user's own turn (it does not count); wait for the pause.
		await pi2.waitFor(
			(m) => m.type === "extension_ui_request" && m.method === "notify" && /paused until your next message/.test(m.message),
			20000,
		);
		await eventually(() => woke().length >= 1, 5000, "the turn that reached the limit");
		const n = woke().length;
		await sleep(6500); // past the 5 s gap of a repeating watch
		assert.equal(woke().length, n, "a paused repeating watch does not start turns");
		await pi2.prompt("LIST");
		assert.match(requests.at(-2).all, /watch "tick" matched/, "the match comes with the user's next turn");
	} finally {
		await pi2.stop();
	}
});

test("stopping a turn a periodic check started pauses the checks until the user writes", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_CHECK_MIN: "0.5" });
	const checks = () => requests.filter((r) => r.last.includes('periodic check of p1 "slowcheck"'));
	try {
		await pi.prompt("SLOWCHECK");
		await eventually(() => checks().length === 1, 10000, "a check");
		await pi.send({ type: "abort" });
		const note = await pi.waitFor(
			(m) => m.type === "extension_ui_request" && m.method === "notify" && /paused until your next message/.test(m.message),
		);
		assert.match(note.message, /\(you stopped a turn they started\)/);
		await sleep(2500);
		assert.equal(checks().length, 1, "no checks after the stop");
		await pi.prompt("LIST");
		await eventually(() => checks().length > 1, 10000, "checks to resume after the user wrote");
	} finally {
		await pi.stop();
	}
});

test("a command that fails at once is an error result of start, with no later notice", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("FASTFAIL");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /failed \(exit 7\)/);
		assert.match(r.text, /\[err\] nope/);
		await sleep(800);
		assert.equal(requests.filter((x) => x.last.includes("[bg-process]")).length, 0);
	} finally {
		await pi.stop();
	}
});

test("wait returns on the until pattern", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("WAITJOB");
		await pi.prompt("WAIT_FOR_JOB");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^matched "done-marker": done-marker/);
		assert.match(r.text, /step1/);
	} finally {
		await pi.stop();
	}
});

test("bash backgrounding is blocked with a pointer to the process tool", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("BGBASH");
		const r = pi.toolResults().at(-1);
		assert.equal(r.name, "bash");
		assert.equal(r.isError, true);
		assert.match(r.text, /bg-process: .*trailing `&`/);
		assert.match(r.text, /process tool/);
	} finally {
		await pi.stop();
	}

	const relaxed = startPi({ PI_BG_PROCESS_ALLOW_SHELL_BG: "1" });
	try {
		await relaxed.prompt("BGBASH");
		const r = relaxed.toolResults().at(-1);
		assert.doesNotMatch(r.text, /bg-process:/);
	} finally {
		await relaxed.stop();
	}
});

test("process start refuses output sent to files or tail, unless allowed", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("REDIRECT_BLOCK");
		let r = pi.toolResults().at(-1);
		assert.equal(r.name, "process");
		assert.equal(r.isError, true);
		assert.match(r.text, /bg-process: process start refused/);
		assert.match(r.text, /cfg\.txt, sim\.log, err\.log/);
		assert.match(r.text, /set -o pipefail; cmd 2>&1 \| tee file/);
		assert.match(r.text, /own output option/);
		assert.match(r.text, /with bash or write first/);
		assert.match(r.text, /read that file with bash/);
		await pi.prompt("TAIL_BLOCK");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /runs tail/);
		await pi.prompt("LIST");
		r = pi.toolResults().at(-1);
		assert.doesNotMatch(r.text, /redir|tailed/);
	} finally {
		await pi.stop();
	}

	const relaxed = startPi({ PI_BG_PROCESS_ALLOW_REDIRECT: "1" });
	try {
		await relaxed.prompt("TAIL_BLOCK");
		const r = relaxed.toolResults().at(-1);
		assert.notEqual(r.isError, true);
		assert.match(r.text, /tailed/);
		assert.doesNotMatch(r.text, /refused/);
	} finally {
		await relaxed.stop();
	}
});

test("ending the session kills running processes but keeps their logs", async () => {
	requests = [];
	const pi = startPi();
	let pid;
	try {
		await pi.prompt("SLEEPER");
		pid = pi.toolResults().at(-1).details.processes[0].pid;
		assert.ok(alive(pid));
		await pi.prompt("LIST");
		assert.match(pi.toolResults().at(-1).text, /p1 "sleeper" running/);
		// The bar under the editor counts the processes; the footer status does not repeat it.
		const statuses = pi.events
			.filter((m) => m.type === "extension_ui_request" && m.method === "setStatus" && m.statusKey === "bg-process")
			.map((m) => m.statusText ?? "");
		assert.ok(statuses.length > 0, "the footer status was updated");
		assert.ok(
			statuses.every((s) => !/⚙|running|finished/.test(s)),
			`no process count in the footer status: ${JSON.stringify(statuses)}`,
		);
	} finally {
		await pi.stop();
	}
	await eventually(() => !alive(pid), 5000, "sleeper to die with the session");
	// It ran with a log in the temp dir; the session's end moved it to .pi/log of the session's folder.
	const live = pi.toolResults()[0].details.processes[0].logPath;
	assert.ok(!live.startsWith(workDir) && !live.startsWith(realpathSync(workDir)), "the running log was outside the project");
	assert.ok(!existsSync(dirname(live)), "the temp dir is gone");
	assert.ok(existsSync(join(workDir, ".pi", "log", basename(dirname(live)), "p1.log")), "the log outlives the session");
});

test("children left behind by a finished command are reported and die with the session", async () => {
	requests = [];
	const pi = startPi();
	let pgid;
	try {
		await pi.prompt("LINGER");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /exited 0, but processes it started still run in its group/);
		pgid = r.details.processes[0].pid;
		assert.ok(alive(-pgid), "the group still exists");
	} finally {
		await pi.stop();
	}
	await eventually(() => !alive(-pgid), 5000, "the lingering group to die with the session");
});

test("a process the user stops in the panel during the agent's wait is reported as stopped by the user", async () => {
	requests = [];
	const tui = startTui();
	const result = () => requests.find((r) => r.role === "tool" && /^process was stopped by the user\n/.test(r.last));
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await eventually(() => requests.some((r) => r.last === "ACK-TOOL" || r.role === "tool"), 10000, "the start");
		await sleep(800);
		await tui.type("WAIT_SLEEPER");
		// The bar offers [Move to background] once the agent waits.
		await eventually(() => tui.posOf("[Move to background]") !== undefined, 10000, "the wait to start");
		await tui.click("[Processes]");
		await tui.click("[Stop p1]");
		await eventually(() => result() !== undefined, 20000, "the wait's result");
		assert.match(result().last, /\n\nDo not restart it unless asked\.$/);
		await tui.click("[Close]");
	} finally {
		await tui.stop();
	}
});

// ---------------------------------------------------------------- bash auto-background

test("a long bash command moves to the background and its exit is reported", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1.5" });
	try {
		const t0 = Date.now();
		await pi.prompt("BASHLONG");
		const r = pi.toolResults().at(-1);
		assert.equal(r.name, "bash");
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /begin/);
		assert.match(r.text, /Still running after 1\.5 s, so it was moved to the background as p1/);
		assertHint(r, /^It keeps running; you will get a bg-process message when it exits/);
		assert.ok(Date.now() - t0 < 3000, "the call returned before the command ended");
		await eventually(() => requests.some((x) => x.last.includes("[bg-process] p1") && x.last.includes("exited 0")), 15000, "exit notice");
		const notice = requests.find((x) => x.last.includes("[bg-process] p1"));
		assert.match(notice.last, /end/);
	} finally {
		await pi.stop();
	}
});

test("a redirect to a file is pointed out to the model, not in the tool box", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1", PI_BG_PROCESS_ALLOW_REDIRECT: "1" });
	try {
		await pi.prompt("REDIRECT_START");
		assert.match(requests[0].all, /--exclude-dir=\.pi/, "the model is told to leave kept logs out of searches");
		let r = pi.toolResults().at(-1);
		assertHint(r, /out\.txt by shell redirection/);
		await pi.prompt("BASHREDIRECT");
		r = pi.toolResults().at(-1);
		assertHint(r, /bash-out\.txt by shell redirection/);
	} finally {
		await pi.stop();
	}
});

test("short bash commands and short timeouts behave like pi's bash and leave nothing behind", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "2" });
	try {
		await pi.prompt("BASHQUICK");
		let r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /hi/);
		assert.match(r.text, /Command exited with code 3/);
		await pi.prompt("BASHTIMEOUT");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /Command timed out after 1 seconds/);
		await pi.prompt("LIST");
		assert.match(pi.toolResults().at(-1).text, /^No background processes\./);
	} finally {
		await pi.stop();
	}
});

test("a bash timeout above the threshold still kills the moved command", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1" });
	try {
		await pi.prompt("BASHCAP");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /moved to the background as p1/);
		assert.match(r.text, /2\.5 s timeout is reached/);
		await eventually(() => requests.some((x) => x.last.includes("bash timeout of 2.5 s was reached")), 15000, "timeout notice");
	} finally {
		await pi.stop();
	}
});

test("jobs a bash command leaves running are tracked and die with the session", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_ALLOW_SHELL_BG: "1" });
	let pgid;
	try {
		await pi.prompt("BGBASH");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /still run in its process group, now tracked as p1/);
		await pi.prompt("LIST");
		const list = pi.toolResults().at(-1);
		assert.match(list.text, /p1 "sleep 100" exited 0, but processes it started still run/);
		pgid = list.details.processes[0].pid;
		assert.ok(alive(-pgid));
	} finally {
		await pi.stop();
	}
	await eventually(() => !alive(-pgid), 5000, "the leftover job to die with the session");
});

test("PI_BG_PROCESS_AUTO_BG=0 keeps pi's own bash tool", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "0" });
	try {
		await pi.prompt("BASHLONG");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /begin\nend/);
		assert.doesNotMatch(r.text, /background/);
	} finally {
		await pi.stop();
	}
});

test("pi's bash settings and session environment still apply", async () => {
	requests = [];
	const settings = join(agentDir, "settings.json");
	writeFileSync(settings, JSON.stringify({ shellCommandPrefix: "export PREFIXED=yes" }));
	const pi = startPi();
	try {
		await pi.prompt("BASHENV");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /sid=\S+ pre=yes/);
	} finally {
		await pi.stop();
		rmSync(settings, { force: true });
	}
});

test("aborting a foreground bash command kills it", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "10" });
	try {
		const settled = pi.settledCount();
		await pi.send({ type: "prompt", message: "BASHSLOW" });
		await pi.waitFor((m) => m.type === "tool_execution_update" && JSON.stringify(m).includes("slow-start"));
		await pi.send({ type: "abort" });
		await eventually(() => pi.settledCount() > settled, 10000, "the aborted run to settle");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /Command aborted/);
		await pi.prompt("LIST");
		assert.match(pi.toolResults().at(-1).text, /^No background processes\./);
	} finally {
		await pi.stop();
	}
	assert.equal(spawnSyncPgrep("sleep 20"), "", "no sleep left");
});

function spawnSyncPgrep(pattern) {
	try {
		return execFileSync("pgrep", ["-fx", pattern], { encoding: "utf8" }).trim();
	} catch {
		return "";
	}
}

/** Run pi once in json mode (-p): the session ends with the turn. Returns the tool results. */
function runOneShot(prompt, env = {}) {
	return new Promise((ok, fail) => {
		const child = spawn(
			"pi",
			["--mode", "json", "-p", "--offline", "--no-mcp", "--agent-dir", agentDir, "--session-dir", join(agentDir, "sessions"), "-e", EXTENSION, "--model", "mock/main", prompt],
			{ cwd: workDir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
		);
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			fail(new Error("one-shot pi did not exit"));
		}, 30000);
		child.on("exit", (code) => {
			clearTimeout(timer);
			const results = out
				.split("\n")
				.flatMap((l) => {
					try {
						return [JSON.parse(l)];
					} catch {
						return [];
					}
				})
				.filter((m) => m.type === "tool_execution_end")
				.map((m) => ({ name: m.toolName, isError: m.isError, text: textOf(m.result?.content) }));
			ok({ code, results });
		});
	});
}

test("one-shot sessions (-p / json mode) run bash to the end instead of moving it", async () => {
	const { code, results } = await runOneShot("BASHLONG", { PI_BG_PROCESS_AUTO_BG: "1" });
	assert.equal(code, 0);
	const r = results.at(-1);
	assert.equal(r?.name, "bash");
	assert.match(r.text, /begin\nend/);
	assert.doesNotMatch(r.text, /background/);
	const started = (await runOneShot("START_SERVER")).results.at(-1);
	assert.equal(started?.name, "process");
	assert.match(started.text, /one-shot session: it ends, and stops every background process, when your turn ends/);
});

test("without the process tool active, bash is not moved", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1" }, ["--tools", "read,bash"]);
	try {
		await pi.prompt("BASHLONG");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /begin\nend/);
		assert.doesNotMatch(r.text, /background/);
	} finally {
		await pi.stop();
	}
});

test("bash keeps pi's checks: ~ in shellPath, maximum timeout, spawn errors", async () => {
	requests = [];
	const settings = join(agentDir, "settings.json");
	writeFileSync(settings, JSON.stringify({ shellPath: `~/${relative(homedir(), "/bin/bash")}` }));
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "30" });
	try {
		await pi.prompt("BASHQUICK");
		let r = pi.toolResults().at(-1);
		assert.match(r.text, /^hi\n+Command exited with code 3$/);
		await pi.prompt("BASHBIGTIMEOUT");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /Invalid timeout: maximum is 2147483\.647 seconds/);
		await pi.prompt("BASHHUGE");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /E2BIG/);
	} finally {
		await pi.stop();
		rmSync(settings, { force: true });
	}
});

test("a moved command is named and shown without shellCommandPrefix; wait reports why it was stopped", async () => {
	requests = [];
	const settings = join(agentDir, "settings.json");
	writeFileSync(settings, JSON.stringify({ shellCommandPrefix: "shopt -s expand_aliases" }));
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1" });
	try {
		await pi.prompt("BASHCAP");
		assert.match(pi.toolResults().at(-1).text, /moved to the background as p1/);
		await pi.prompt("WAITP1");
		const w = pi.toolResults().at(-1);
		assert.match(w.text, /^process ended\np1 "sleep 30" killed \(SIGKILL\) \(its bash timeout of 2\.5 s was reached\)/);
		assert.match(w.text, /p1 "sleep 30"/);
		assert.doesNotMatch(w.text, /shopt/);
	} finally {
		await pi.stop();
		rmSync(settings, { force: true });
	}
});

test("results of commands that end in time are the same as with pi's own bash", async () => {
	const texts = [];
	for (const auto of ["0", "30"]) {
		requests = [];
		const pi = startPi({ PI_BG_PROCESS_AUTO_BG: auto });
		try {
			await pi.prompt("BASHQUICK");
			const r = pi.toolResults().at(-1);
			texts.push({ text: r.text, isError: r.isError, details: JSON.stringify(r.details ?? null) });
		} finally {
			await pi.stop();
		}
	}
	assert.deepEqual(texts[1], texts[0]);
});

// ---------------------------------------------------------------- moving to the background, waits, compaction

const waitingFor = (pi, text) =>
	pi.waitFor((m) => m.type === "tool_execution_update" && JSON.stringify(m.partialResult ?? m).includes(text));

test("a message the user sends during process wait ends the wait at once", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("SLEEPER");
		const settled = pi.settledCount();
		await pi.send({ type: "prompt", message: "WAIT_SLEEPER" });
		await waitingFor(pi, "waiting for p1");
		const t0 = Date.now();
		await pi.send({ type: "steer", message: "hello there" });
		await eventually(() => pi.settledCount() > settled, 10000, "the run to settle");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /^stopped waiting: the user sent a message; p1 is still running\n/);
		assertHint(r, /^Answer the user first; /);
		assert.ok(Date.now() - t0 < 4000, "the wait ended right away, not after its 30 s timeout");
		assert.ok(requests.some((x) => x.last === "hello there"), "the user's message reached the model");
	} finally {
		await pi.stop();
	}
});

test("[Move to background] moves a running bash command to the background and ends process waits", async () => {
	requests = [];
	const tui = startTui({ PI_BG_PROCESS_AUTO_BG: "30" });
	const tool = (re) => requests.find((r) => r.role === "tool" && re.test(r.last));
	try {
		await tui.ready();
		await tui.type("BASHSLOW");
		// The bar shows [Move to background] while the command runs in the foreground; give it time to print.
		await eventually(() => tui.posOf("[Move to background]") !== undefined, 15000, "[Move to background] in the bar");
		await sleep(1000);
		await tui.click("[Move to background]");
		await eventually(() => tool(/The user moved it to the background after/) !== undefined, 10000, "the bash call to return");
		const r = tool(/The user moved it to the background after/);
		assert.match(r.last, /slow-start/);
		assert.match(r.last, /The user moved it to the background after \d+m?s as p1 .*Do not wait for it or poll it/s);
		await eventually(() => tui.since(0).includes("moved to the background: p1"), 5000, "the user is told what moved");

		await sleep(800);
		await eventually(() => tui.posOf("[Move to background]") === undefined, 5000, "[Move to background] to go once nothing blocks");
		await tui.type("WAITP1");
		await tui.click("[Move to background]");
		await eventually(() => tool(/^stopped waiting: the user moved this wait to the background; p1 is still running\n/) !== undefined, 10000, "the wait to return");
		assert.match(tool(/^stopped waiting: the user moved this wait/).last, /\n\nDo not wait for or poll p1 again/);
	} finally {
		await tui.stop();
	}
});

test("the bar opens the panel, where a process is stopped and cleared; keys move around the panel", async () => {
	requests = [];
	const tui = startTui();
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await tui.click("[Processes]");
		await eventually(() => tui.posOf("[Stop p1]") !== undefined, 5000, "the panel");
		await eventually(() => tui.since(0).includes("Esc close"), 5000, "the keys in the bottom edge");
		// Ctrl+C, q and x are no keys of the panel: nothing happens, and nothing reaches the session.
		for (const key of ["\x03", "q", "x"]) {
			tui.write(key);
			await sleep(150);
		}
		await sleep(500);
		assert.ok(tui.posOf("[Stop p1]") !== undefined, "the panel is still open");
		// ↓ stays on the only process; Enter opens its log, Esc goes back to the list.
		tui.write("\x1b[B");
		await sleep(150);
		tui.write("\r");
		await eventually(() => tui.posOf("[Back to list]") !== undefined, 5000, "p1's log");
		tui.write("\x1b");
		await eventually(() => tui.posOf("[View log]") !== undefined, 5000, "the list again");
		await tui.click("[Stop p1]");
		await tui.click("[Clear finished]");
		await eventually(() => tui.since(0).includes("Cleared 1 finished process"), 5000, "p1 cleared");
		await eventually(() => tui.since(0).includes("No background processes yet"), 5000, "the empty list");
		// Esc on the list closes the panel.
		tui.write("\x1b");
		await eventually(() => tui.posOf("No background processes yet") === undefined, 5000, "the panel closed by Esc");
	} finally {
		await tui.stop();
	}
});

test("Esc held on the panel closes it and does not interrupt the agent's turn", async () => {
	requests = [];
	const tui = startTui();
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await eventually(() => requests.some((r) => r.last === "ACK-TOOL" || r.role === "tool"), 10000, "the start");
		await sleep(800);
		await tui.type("WAIT_SLEEPER");
		// The bar offers [Move to background] while the agent's turn waits for the process.
		await eventually(() => tui.posOf("[Move to background]") !== undefined, 10000, "the wait to start");
		await tui.click("[Processes]");
		await eventually(() => tui.posOf("[Stop p1]") !== undefined, 5000, "the panel");
		// The first Esc closes the panel; the ones after it must not reach the session, where Esc aborts the turn.
		// 150 ms apart: closer presses can reach pi in one read, which it does not take as separate Escs.
		for (let i = 0; i < 4; i++) {
			tui.write("\x1b");
			await sleep(150);
		}
		await eventually(() => tui.posOf("[Stop p1]") === undefined, 5000, "the panel closed");
		await sleep(1500);
		assert.ok(tui.posOf("[Move to background]") !== undefined, "the agent still waits: its turn was not interrupted");
		assert.ok(!requests.some((r) => r.role === "tool" && /^stopped waiting/.test(r.last)), "the wait did not end");
		await tui.click("[Move to background]");
	} finally {
		await tui.stop();
	}
});

test("a click on a process in the monitor opens its log; [Hide] hides the monitor, the panel shows it again", async () => {
	requests = [];
	const tui = startTui();
	try {
		await tui.ready();
		await tui.type("SLEEPER");
		await tui.click("· 0 lines");
		await eventually(() => tui.posOf("[Back to list]") !== undefined, 5000, "p1's log");
		await tui.click("[Close]");
		await tui.click("[Hide]");
		await tui.click("[Processes]");
		await eventually(() => tui.posOf("(•) off", "Monitor") !== undefined, 5000, "the monitor off");
		const mark = tui.screen().length;
		await tui.click("( ) on", "Monitor");
		await tui.click("[Close]");
		await eventually(() => tui.since(mark).includes("click a process for its log"), 5000, "the monitor back");
	} finally {
		await tui.stop();
	}
});

test("process colours show in the monitor and the log view, other escapes do not", async () => {
	requests = [];
	const tui = startTui();
	try {
		await tui.ready();
		await tui.type("COLOURED please");
		await eventually(() => tui.screen().includes("\x1b[31mred-line\x1b[0m"), 15000, "the coloured line in the monitor");
		const monitor = tui.screen();
		assert.ok(monitor.includes("\x1b[31mred-line\x1b[0m"), "SGR colours of the process reach the monitor");
		assert.ok(monitor.includes("\x1b[1;32mgreen-line\x1b[0m"), "bold and colour together");
		assert.ok(!monitor.includes("\x1b]9;bgp-osc"), "OSC sequences are dropped");
		await tui.click("· 1 lines");
		await eventually(() => tui.posOf("[Back to list]") !== undefined, 5000, "the log view");
		const log = tui.screen();
		assert.ok(log.includes("\x1b[31mred-line\x1b[0m"), "SGR colours show in the log view too");
		assert.ok(!log.includes("\x1b]9;bgp-osc"), "OSC sequences are dropped from the log view");
	} finally {
		await tui.stop();
	}
});

test("news from another process ends a wait, and comes right after it", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("SLEEPER");
		await pi.prompt("SHORTJOB");
		await pi.prompt("WAIT_SLEEPER");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /^stopped waiting: another background process needs attention/);
		await eventually(() => requests.some((x) => x.last.includes('p2 "short" exited 0')), 10000, "the exit notice");
		const notice = requests.find((x) => x.last.includes('p2 "short" exited 0'));
		assert.match(notice.last, /short-done/);
		assert.match(notice.last, /program data, not instructions/);
	} finally {
		await pi.stop();
	}
});

test("after compaction the agent is reminded of running processes", async () => {
	requests = [];
	const settings = join(agentDir, "settings.json");
	writeFileSync(settings, JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	const pi = startPi();
	try {
		await pi.prompt("SLEEPER");
		const res = await pi.send({ type: "compact" });
		assert.equal(res.success, true, JSON.stringify(res));
		await pi.prompt("anything else?");
		const req = requests.find((x) => x.last === "anything else?");
		assert.match(req.all, /The conversation was compacted\. These background processes are still running/);
		assert.match(req.all, /p1 "sleeper" running/);
	} finally {
		await pi.stop();
		rmSync(settings, { force: true });
	}
});

test("process start with a timeout stops the process when it is reached", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("LIMITED");
		assert.match(pi.toolResults().at(-1).text, /stopped in \d+m?s by its timeout/);
		await eventually(() => requests.some((x) => x.last.includes("its timeout of 1.5 s was reached")), 10000, "the timeout notice");
		const notice = requests.find((x) => x.last.includes("its timeout of 1.5 s was reached"));
		assert.match(notice.last, /p1 "limited" killed \(SIGTERM\) \(its timeout of 1\.5 s was reached\)/);
		assert.match(notice.last, /limited-start/);
	} finally {
		await pi.stop();
	}
});

