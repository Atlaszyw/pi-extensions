/**
 * End-to-end: a real pi (RPC mode with PI_ZELLIJ_SHELL=on, and once interactive) with this
 * extension, a local mock model, and a real zellij in a private socket dir. Its state dir
 * (XDG_STATE_HOME) is private too, so nothing here sees the user's own sessions.
 *
 * Run: node --test test/zellij.integration.mjs      (needs pi, zellij and fish on PATH; no network)
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(ROOT, "extensions", "zellij-shell", "index.ts");

const SCRIPT = {
	ZSTART: ["shell", { action: "start", name: "zjob", command: "sleep 1; echo zj-done; false" }],
	ZLONG: ["shell", { action: "start", name: "zlong", command: "sleep 5; echo zl-done" }],
	ZLIST: ["shell", { action: "list" }],
	ZKILLP2: ["shell", { action: "kill", id: "p2" }],
};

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
		requests.push({
			role: last.role,
			last: lastText,
			all: (body.messages ?? []).map((m) => textOf(m.content)).join("\n"),
			tools: (body.tools ?? []).map((t) => t.function?.name),
		});
		const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
		const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
		const reply = (text) =>
			sse(res, [
				{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
				"[DONE]",
			]);
		const keywords = Object.keys(SCRIPT).sort((a, b) => b.length - a.length);
		const keyword = last.role === "user" && body.tools?.length ? keywords.find((k) => lastText.includes(k)) : undefined;
		if (keyword && !lastText.includes("[zellij-shell]")) {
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
		return reply(lastText.includes("[zellij-shell]") ? "ACK-NOTICE" : "ACK");
	});
});

let agentDir;
let workDir;
let zsock;
let xdg;
const env = () => ({ ZELLIJ_SOCKET_DIR: zsock, XDG_STATE_HOME: xdg, PI_ZELLIJ_SHELL_PATH: "/usr/bin/fish" });
const zj = (args, quiet = true) => {
	try {
		return execFileSync("zellij", args, { env: { ...process.env, ...env(), ZELLIJ_PANE_ID: "" }, encoding: "utf8", timeout: 10_000 });
	} catch (e) {
		if (quiet) return "";
		throw e;
	}
};
/** Names of the running zellij sessions in our socket dir. */
const sessions = () =>
	zj(["list-sessions", "-n"])
		.split("\n")
		.filter((l) => l.trim() && !/EXITED/.test(l))
		.map((l) => l.trim().split(/\s+/)[0]);

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	const port = server.address().port;
	agentDir = mkdtempSync(join(tmpdir(), "zsi-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "zsi-work-"));
	zsock = mkdtempSync(join(tmpdir(), "zsi-zsock-"));
	xdg = mkdtempSync(join(tmpdir(), "zsi-xdg-"));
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
	for (const s of sessions()) zj(["kill-session", s]);
	for (const d of [agentDir, workDir, zsock, xdg]) rmSync(d, { recursive: true, force: true });
});

let sessionSeq = 0;
function startPi(extraEnv = {}, sessionId = `0000000${++sessionSeq}-aaaa-bbbb-cccc-dddddddddddd`) {
	const child = spawn(
		"pi",
		["--mode", "rpc", "--offline", "--no-mcp", "--agent-dir", agentDir, "--session-dir", join(agentDir, "sessions"), "--session-id", sessionId, "-e", EXTENSION, "--model", "mock/main"],
		{ cwd: workDir, env: { ...process.env, ...env(), PI_ZELLIJ_SHELL: "on", ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] },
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
		await waitFor(() => settledCount() > before);
		return res;
	};
	const toolResults = () =>
		events
			.filter((m) => m.type === "tool_execution_end")
			.map((m) => ({ name: m.toolName, isError: m.isError, text: textOf(m.result?.content), details: m.result?.details }));
	const stop = () =>
		new Promise((ok) => {
			if (child.exitCode !== null) return ok();
			child.on("exit", ok);
			child.stdin.end();
			setTimeout(() => child.kill("SIGTERM"), 8000).unref();
		});
	return { sessionId, prompt, waitFor, events, toolResults, settledCount, stop, stderr: () => stderr };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function eventually(cond, ms = 15000, what = "condition") {
	const end = Date.now() + ms;
	while (!(await cond())) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(100);
	}
}

test("process start runs in a zellij shell of the session; its exit reaches the agent", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("ZSTART");
		const start = pi.toolResults().find((r) => r.name === "shell");
		assert.match(start.text, /in zellij session pi-zsi-work-\w+-[0-9a-f]{8}, shell s1/);
		await eventually(() => requests.some((r) => r.role === "user" && /\[zellij-shell\] p1 "zjob" failed \(exit 1\)/.test(r.last)), 15000, "the exit notice");
		const notice = requests.find((r) => /\[zellij-shell\] p1 "zjob"/.test(r.last));
		assert.match(notice.last, /zj-done/);
		assert.equal(sessions().length, 1);
	} finally {
		await pi.stop();
	}
	await eventually(() => sessions().length === 0, 10000, "the idle session to be removed when pi ends");
});

test("a long command the user types arrives with the next turn; killing it needs userAsked", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("ZSTART"); // makes the session and s1
		await eventually(() => requests.some((r) => /p1 "zjob" failed/.test(r.last)), 15000, "p1's end");
		await sleep(500);
		const [name] = sessions();
		zj(["-s", name, "action", "write-chars", "-p", "terminal_0", "--", "sleep 3; echo user-done\r"], false);
		await sleep(2600); // it becomes p2 after 2 s
		await pi.prompt("ZKILLP2");
		const kill = pi.toolResults().filter((r) => r.name === "shell").at(-1);
		assert.equal(kill.isError, true);
		assert.match(kill.text, /p2 is a command the user started in zellij shell s1/);
		const turns = pi.settledCount();
		await sleep(3000); // p2 ends: no turn of its own
		assert.equal(pi.settledCount(), turns, "a user command's end does not start a turn");
		await pi.prompt("ZLIST");
		assert.ok(
			requests.some((r) => /\[zellij-shell\] p2 "sleep 3" exited/.test(r.all) && /user-done/.test(r.all)),
			"the user's command came with the next turn",
		);
	} finally {
		await pi.stop();
	}
});

test("pi ends while a command runs: the session stays; the next pi of the session takes it up and reports the end", async () => {
	requests = [];
	const id = "12345678-aaaa-bbbb-cccc-000000000001";
	const first = startPi({}, id);
	try {
		await first.prompt("ZLONG");
	} finally {
		await first.stop();
	}
	assert.equal(sessions().length, 1, "the session is kept while zlong runs");
	await sleep(5500); // zlong ends while no pi listens
	requests = [];
	const second = startPi({}, id);
	try {
		await eventually(() => requests.some((r) => /\[zellij-shell\] p1 "zlong" exited/.test(r.last)), 20000, "the end reported after taking the session up");
		assert.ok(requests.some((r) => /zl-done/.test(r.last)));
	} finally {
		await second.stop();
	}
	await eventually(() => sessions().length === 0, 10000, "the session removed once nothing runs");
});

test("without zellij mode (RPC, one-shot) the shell tool is not offered to the model", async () => {
	requests = [];
	const pi = startPi({ PI_ZELLIJ_SHELL: "auto" }); // RPC: not interactive
	try {
		await pi.prompt("hello");
		const tools = requests.at(-1)?.tools ?? [];
		assert.ok(tools.length > 0, "some tools are offered");
		assert.ok(!tools.includes("shell"), `shell is hidden: ${tools.join(", ")}`);
	} finally {
		await pi.stop();
	}
	assert.equal(sessions().length, 0, "no zellij session made");
});

test("interactive pi (auto) runs process start in zellij too", async () => {
	requests = [];
	const dir = mkdtempSync(join(tmpdir(), "zsi-tui-"));
	const args = ["--offline", "--no-mcp", "--agent-dir", agentDir, "--session-dir", join(agentDir, "sessions"), "-e", EXTENSION, "--model", "mock/main"];
	const quoted = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
	const child = spawn("script", ["-qfec", `stty rows 30 cols 110; exec pi ${quoted}`, join(dir, "screen.out")], {
		cwd: workDir,
		env: { ...process.env, ...env(), TERM: "xterm-256color" },
		stdio: ["pipe", "ignore", "ignore"],
	});
	const exited = new Promise((ok) => child.on("exit", ok));
	try {
		await sleep(4000);
		child.stdin.write("ZSTART");
		await sleep(300);
		child.stdin.write("\r");
		await eventually(() => sessions().length === 1, 20000, "a zellij session made by interactive pi");
		await eventually(() => requests.some((r) => /p1 "zjob" failed/.test(r.last)), 20000, "the exit notice");
	} finally {
		child.stdin.write("\x03");
		await sleep(700);
		child.stdin.write("\x04");
		await Promise.race([exited, sleep(8000).then(() => child.kill("SIGTERM"))]);
		rmSync(dir, { recursive: true, force: true });
	}
});
