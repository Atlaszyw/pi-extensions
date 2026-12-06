/**
 * End-to-end tests: two real pi processes (RPC mode) sharing one project folder, each with
 * only this extension loaded, talking to a local mock OpenAI server. The mock answers a few
 * keyword prompts with scripted `intercom` tool calls and acknowledges tool results.
 *
 * Run: node --test test/integration.mjs      (needs pi on PATH; no network)
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// INTERCOM_TEST_EXTENSION runs the suite against a copy of the extension (a committed
// revision, for checking that a test really fails without a fix).
const EXTENSION = process.env.INTERCOM_TEST_EXTENSION ?? join(ROOT, "extensions", "intercom", "index.ts");

const HEARTBEAT = "500";
const FAST_POLL = "200";

// ---------------------------------------------------------------- mock model

const SCRIPT = {
	SLEEP3: ["bash", { command: "sleep 3" }],
	SEND_AFTER_RESUME: ["intercom", { action: "send", to: "b", message: "hello-after-resume" }],
	PING_B: ["intercom", { action: "send", to: "b", message: "PING again" }],
	ASK_B: ["intercom", { action: "ask", to: "b", message: "PLEASE_REPLY" }],
	LIST_PEERS: ["intercom", { action: "list" }],
};

/** The `address: <x>` in an injected message head is the way back to its sender. */
const ADDRESS = /address: ([^\s]+)/;

/** "SEND_TO <target>" sends the fixed test message; the target is a name, id or prefix. */
const SEND_TO = /SEND_TO ([^\s]+)/;

const textOf = (content) =>
	typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c.text ?? "").join("") : "";

/** Requests the mock model has served, for asserting what a session was told. */
let requests = [];
let callSeq = 0;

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
		requests.push({ role: last.role, last: lastText, tools: body.tools?.length ?? 0 });
		const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
		const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
		const reply = (text) =>
			sse(res, [
				{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
				"[DONE]",
			]);
		const call = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
		const tool = (name, args) =>
			sse(res, [
				call({ id: `call_${++callSeq}`, type: "function", function: { name, arguments: "" } }),
				call({ function: { arguments: JSON.stringify(args) } }),
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
				"[DONE]",
			]);

		if (last.role === "user" && lastText.includes("SLOWLLM")) {
			const timer = setTimeout(() => reply("ACK-SLOW"), 2500);
			res.on("close", () => clearTimeout(timer));
			return;
		}
		if (last.role === "user" && !body.tools?.length) {
			// A summarisation request (compaction): slow, so the compacting window is wide.
			const timer = setTimeout(() => reply("SUMMARY"), 1500);
			res.on("close", () => clearTimeout(timer));
			return;
		}
		if (last.role === "tool") {
			// The reply to an ask arrives as the ask tool's result. Echo it so a print-mode run
			// prints the answer on stdout.
			return reply(lastText.includes("PONG") ? "REPLY WAS PONG" : "ACK-TOOL");
		}
		// An injected message from the other session: answer its ask.
		if (lastText.includes("PLEASE_REPLY") && lastText.includes("another pi agent session")) {
			return tool("intercom", { action: "reply", message: "PONG" });
		}
		// A model that answers every message with a message: the wake loop the breaker is for.
		const address = ADDRESS.exec(lastText);
		if (lastText.includes("another pi agent session") && lastText.includes("PING") && address) {
			return tool("intercom", { action: "send", to: address[1], message: "PING again" });
		}
		if (last.role === "user" && body.tools?.length) {
			const sendMatch = SEND_TO.exec(lastText);
			if (sendMatch) return tool("intercom", { action: "send", to: sendMatch[1], message: "hello-b" });
			const keyword = Object.keys(SCRIPT)
				.sort((a, b) => b.length - a.length)
				.find((k) => lastText.includes(k));
			if (keyword) {
				const [name, args] = SCRIPT[keyword];
				return tool(name, args);
			}
		}
		// A delayed text reply: the print session's turn then ends right as the process exits.
		if (lastText.includes("PRINT_DELAYED")) {
			setTimeout(() => reply("ACK"), 800);
			return;
		}
		return reply("ACK");
	});
});

// ---------------------------------------------------------------- pi harness

let agentDir;
const extraTemps = [];
const live = new Set();

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	const port = server.address().port;
	agentDir = mkdtempSync(join(tmpdir(), "intercom-agent-"));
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
	for (const child of live) child.kill("SIGKILL");
	rmSync(agentDir, { recursive: true, force: true });
	for (const dir of extraTemps) rmSync(dir, { recursive: true, force: true });
});

function workdir() {
	const dir = mkdtempSync(join(tmpdir(), "intercom-work-"));
	extraTemps.push(dir);
	return dir;
}

const intercomRoot = (cwd) => join(cwd, ".pi", "intercom");

function registrations(cwd) {
	const dir = join(intercomRoot(cwd), "sessions");
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json") && !n.startsWith("."))
		.flatMap((n) => {
			try {
				const reg = JSON.parse(readFileSync(join(dir, n), "utf8"));
				return reg && reg.v === 1 ? [reg] : [];
			} catch {
				return [];
			}
		});
}

const registrationOf = (cwd, pid) => registrations(cwd).find((r) => r.pid === pid);

/** A message file sitting in a session's inbox, by the message text it carries. */
function inboxTexts(cwd, id) {
	const dir = join(intercomRoot(cwd), "inbox", id);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => !n.startsWith(".") && n.endsWith(".json"))
		.flatMap((n) => {
			try {
				return [JSON.parse(readFileSync(join(dir, n), "utf8")).text];
			} catch {
				return [];
			}
		});
}

/** Parsed mailbox files of one session, by message kind. */
function inboxMessages(cwd, id) {
	const dir = join(intercomRoot(cwd), "inbox", id);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => !n.startsWith(".") && n.endsWith(".json"))
		.flatMap((n) => {
			try {
				return [JSON.parse(readFileSync(join(dir, n), "utf8"))];
			} catch {
				return [];
			}
		});
}

function startPi(opts) {
	const { cwd, sessionDir, env = {}, extraArgs = [], preArgs = [], print = undefined } = opts;
	const args = [
		...(print === undefined ? ["--mode", "rpc"] : []),
		...(print === undefined ? [] : ["-p", print]),
		...preArgs,
		"--offline",
		"--no-mcp",
		"--agent-dir",
		agentDir,
		"--session-dir",
		sessionDir,
		"-e",
		EXTENSION,
		"--model",
		"mock/main",
		...extraArgs,
	];
	const child = spawn("pi", args, {
		cwd,
		env: { ...process.env, ...env },
		stdio: ["pipe", "pipe", "pipe"],
	});
	live.add(child);
	const events = [];
	const waiters = [];
	let stderr = "";
	child.stderr.on("data", (d) => (stderr += d));
	child.on("exit", () => live.delete(child));
	createInterface({ input: child.stdout }).on("line", async (line) => {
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
	const toolResults = () =>
		events
			.filter((m) => m.type === "tool_execution_end")
			.map((m) => ({ name: m.toolName, isError: m.isError, text: textOf(m.result?.content), details: m.result?.details }));
	/** Injected messages this session was shown, as { customType, text }. */
	const injected = () =>
		events.flatMap((m) => {
			const message = m.type === "message_end" ? m.message : undefined;
			if (!message) return [];
			const custom = message.role === "custom" || message.role === "user";
			if (!custom) return [];
			return [{ role: message.role, customType: message.customType, text: textOf(message.content) }];
		});
	const stop = () =>
		new Promise((ok) => {
			if (child.exitCode !== null) return ok();
			child.on("exit", ok);
			child.stdin.end();
			setTimeout(() => child.kill("SIGKILL"), 5000).unref();
		});
	return {
		child,
		pid: child.pid,
		cwd,
		send,
		prompt,
		waitFor,
		events,
		injected,
		toolResults,
		settledCount,
		stop,
		stderr: () => stderr,
	};
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function eventually(cond, ms = 15000, what = "condition") {
	const end = Date.now() + ms;
	for (;;) {
		if (await cond()) return;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(50);
	}
}

/**
 * Wait until `pi` itself lists `name` as online. A session resolves targets from its own
 * scan, not from the files on disk, so a test that addresses a peer by name must wait for
 * that view, not for the registration file.
 */
async function waitUntilListed(pi, name, ms = 20000) {
	await eventually(
		async () => {
			await pi.prompt("LIST_PEERS now");
			const text = pi.toolResults().at(-1)?.text ?? "";
			return new RegExp(`\\b${name}\\b`).test(text) && text.includes("[online]");
		},
		ms,
		`${name} to be listed online`,
	);
}

/** Start an interactive session, name it, and wait until its registration is on disk. */
async function session(cwd, name, env = {}) {
	const pi = startPi({ cwd, sessionDir: join(cwd, `.sessions-${name}`), env });
	await pi.prompt(`/intercom name ${name}`);
	await eventually(() => registrationOf(cwd, pi.pid), 15000, `the registration of ${name}`);
	return pi;
}

const baseEnv = () => ({
	PI_INTERCOM_HEARTBEAT_MS: HEARTBEAT,
	PI_INTERCOM_POLL_MS: FAST_POLL,
});

const sentToB = (pi) => pi.injected().find((m) => m.text.includes("hello-b"));

// ---------------------------------------------------------------- tests

test("mailbox only: send wakes the idle receiver", async () => {
	requests = [];
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, a.pid) && registrationOf(cwd, b.pid), 15000, "both registrations");
		await waitUntilListed(a, "b");

		const settledBefore = b.settledCount();
		await a.prompt("SEND_TO b now");
		const result = a.toolResults().at(-1);
		assert.equal(result.name, "intercom");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /inbox/);

		await eventually(() => sentToB(b), 8000, "b to receive hello-b");
		const got = sentToB(b);
		assert.match(got.text, /hello-b/);
		await eventually(() => b.settledCount() > settledBefore, 8000, "b to start a turn");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("ask/reply round trip returns the reply as a's tool result", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0", PI_INTERCOM_ASK_TIMEOUT_MS: "8000" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, a.pid) && registrationOf(cwd, b.pid), 15000, "both registrations");
		await waitUntilListed(a, "b");

		await a.prompt("ASK_B now");
		const asks = a.toolResults().filter((r) => r.name === "intercom" && /PONG|timed out|not running/.test(r.text));
		assert.equal(asks.length, 1, JSON.stringify(a.toolResults()));
		assert.equal(asks[0].isError, false, asks[0].text);
		assert.match(asks[0].text, /PONG/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("doorbell delivers without polling", async () => {
	const cwd = workdir();
	const env = { PI_INTERCOM_HEARTBEAT_MS: "20000", PI_INTERCOM_POLL_MS: "60000" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.tcp, 15000, "b's doorbell port");
		await waitUntilListed(a, "b");

		await a.prompt("SEND_TO b now");
		const result = a.toolResults().at(-1);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /doorbell/);
		await eventually(() => sentToB(b), 2000, "the doorbell delivery");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("a dead doorbell falls back to the mailbox", async () => {
	const cwd = workdir();
	// Long enough that a still believes b is alive while its port has already stopped answering.
	const env = { PI_INTERCOM_HEARTBEAT_MS: "2000", PI_INTERCOM_POLL_MS: FAST_POLL };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");
		const bId = registrationOf(cwd, b.pid).id;
		assert.ok(registrationOf(cwd, b.pid).tcp, "b registered a doorbell port");

		// SIGKILL takes the listener away but leaves the registration (and its port) behind.
		b.child.kill("SIGKILL");
		await new Promise((ok) => b.child.on("exit", ok));

		await a.prompt("SEND_TO b now");
		const result = a.toolResults().at(-1);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /inbox/);
		assert.doesNotMatch(result.text, /doorbell/);

		await eventually(() => inboxTexts(cwd, bId).includes("hello-b"), 8000, "the message in b's inbox");
	} finally {
		await a.stop();
	}
});

test("a message to a stopped session arrives after resume", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	let resumed;
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.name === "b", 15000, "b's registration");
		await waitUntilListed(a, "b");
		const sessionId = registrationOf(cwd, b.pid).id;

		// A session with no model turn yet has nothing on disk: give it one, so the resume
		// below really opens the same session instead of creating a new one under the same id.
		await b.prompt("LIST_PEERS now");
		assert.ok(readdirSync(join(cwd, ".sessions-b")).some((n) => n.endsWith(".jsonl")), "the session file exists");

		await b.stop();
		await eventually(() => registrationOf(cwd, b.pid)?.status === "exited", 15000, "b to exit");

		await a.prompt("SEND_TO b now");
		assert.match(a.toolResults().at(-1).text, /not running|resume/);

		resumed = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env, extraArgs: ["--session-id", sessionId] });
		await eventually(
			() => {
				const reg = registrationOf(cwd, resumed.pid);
				return reg !== undefined && reg.status !== "exited";
			},
			15000,
			"the resumed registration",
		);

		// The name and the id are the session's, not the process's: a resume keeps both.
		const afterResume = registrationOf(cwd, resumed.pid);
		assert.equal(afterResume.id, sessionId, "the same session id");
		assert.equal(afterResume.name, "b", "the name set before the stop");

		await eventually(() => sentToB(resumed), 8000, "the resumed session to receive hello-b");
		await sleep(1000);
		assert.equal(resumed.injected().filter((m) => m.text.includes("hello-b")).length, 1, "only once");

		// And it is still reachable by that name.
		await a.prompt("SEND_AFTER_RESUME now");
		const sent = a.toolResults().at(-1);
		assert.equal(sent.isError, false, sent.text);
		await eventually(
			() => resumed.injected().some((m) => m.text.includes("hello-after-resume")),
			8000,
			"the resumed session to receive a message addressed by name",
		);
	} finally {
		await a.stop();
		await b.stop();
		if (resumed) await resumed.stop();
	}
});

test("a SIGKILLed session turns silent for the others", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.name === "b", 15000, "b's registration");

		b.child.kill("SIGKILL");
		await new Promise((ok) => b.child.on("exit", ok));

		await eventually(
			async () => {
				if (a.toolResults().filter((r) => /silent/.test(r.text)).length > 0) return true;
				const asked = a.events.filter((m) => m.type === "tool_execution_end").length;
				await a.prompt("LIST_PEERS now");
				return a.toolResults().length > asked && /silent/.test(a.toolResults().at(-1).text);
			},
			8000,
			"b to show as silent",
		);

		await a.prompt("ASK_B now");
		const failed = a.toolResults().at(-1);
		assert.equal(failed.isError, true, failed.text);
		assert.match(failed.text, /not running|silent/);
	} finally {
		await a.stop();
	}
});

test("reload keeps the registration owner and does not mark it exited", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.name === "b", 15000, "b's registration");
		const before = registrationOf(cwd, b.pid);

		await b.send({ type: "prompt", message: "/reload" });
		await sleep(2500);
		assert.ok(b.child.exitCode === null, "the process is still running");
		const after = registrationOf(cwd, b.pid);
		assert.ok(after, "the registration is still there");
		assert.equal(after.owner, before.owner);
		assert.notEqual(after.status, "exited");
	} finally {
		await b.stop();
	}
});

test("an idle print-mode session leaves mail in its inbox", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0", PI_INTERCOM_POLL_MS: "60000" };
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	const print = spawn(
		"pi",
		[
			"-p",
			"PRINT_ONLY",
			"--offline",
			"--no-mcp",
			"--agent-dir",
			agentDir,
			"--session-dir",
			join(cwd, ".sessions-print"),
			"-e",
			EXTENSION,
			"--model",
			"mock/main",
		],
		{ cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
	);
	live.add(print);
	print.on("exit", () => live.delete(print));
	const printExit = new Promise((ok) => print.on("exit", ok));

	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	try {
		await a.prompt("/intercom name a");
		await eventually(() => registrationOf(cwd, print.pid)?.mode === "print", 15000, "the print registration");
		const printId = registrationOf(cwd, print.pid).id;
		await sleep(1500);

		await printExit;
		await eventually(() => registrationOf(cwd, print.pid)?.status === "exited", 15000, "the print session to exit");

		await a.prompt(`SEND_TO ${printId.slice(0, 8)} now`);
		await eventually(() => inboxTexts(cwd, printId).includes("hello-b"), 8000, "the message to stay in the inbox");
		assert.equal(registrationOf(cwd, print.pid).status, "exited");
	} finally {
		await a.stop();
		if (print.exitCode === null) print.kill("SIGKILL");
	}
});

test("a print session that exits deliberately still records exited", async () => {
	// A status write is fire-and-forget: before registration writes were serialised, the
	// "idle" write started by agent_settled could land after the "exited" write of the exit
	// path and undo it, leaving a registration that says idle forever.
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0", PI_INTERCOM_POLL_MS: "60000" };
	for (let attempt = 0; attempt < 6; attempt += 1) {
		const cwd = workdir();
		const print = spawn(
			"pi",
			[
				"-p",
				"PRINT_DELAYED",
				"--offline",
				"--no-mcp",
				"--agent-dir",
				agentDir,
				"--session-dir",
				join(cwd, ".sessions-print"),
				"-e",
				EXTENSION,
				"--model",
				"mock/main",
			],
			{ cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
		);
		live.add(print);
		print.on("exit", () => live.delete(print));
		const printExit = new Promise((ok) => print.on("exit", ok));
		try {
			await eventually(() => registrationOf(cwd, print.pid)?.mode === "print", 15000, "the print registration");
			await printExit;
			await eventually(
				() => registrationOf(cwd, print.pid)?.status === "exited",
				5000,
				`attempt ${attempt + 1}: the print registration to say exited`,
			);
		} finally {
			if (print.exitCode === null) print.kill("SIGKILL");
		}
	}
});

test("a late-starting asker still gets its reply", async () => {
	const cwd = workdir();
	// b rescans only every 60 s, so its roster never contains a: a starts after b's only scan.
	const bEnv = { PI_INTERCOM_HEARTBEAT_MS: "60000", PI_INTERCOM_POLL_MS: FAST_POLL, PI_INTERCOM_TCP: "0" };
	// a scans often enough to find b, and keeps b online long enough to send the ask.
	const aEnv = {
		PI_INTERCOM_HEARTBEAT_MS: "5000",
		PI_INTERCOM_POLL_MS: FAST_POLL,
		PI_INTERCOM_TCP: "0",
		PI_INTERCOM_ASK_TIMEOUT_MS: "8000",
	};
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env: bEnv });
	let a;
	try {
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.name === "b", 15000, "b's registration");

		a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env: aEnv });
		await a.prompt("/intercom name a");
		await waitUntilListed(a, "b");

		await a.prompt("ASK_B now");
		const result = a.toolResults().filter((r) => r.name === "intercom").at(-1);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /PONG/);
	} finally {
		if (a) await a.stop();
		await b.stop();
	}
});

test("a reply reaches an asker that has no registration", async () => {
	const cwd = workdir();
	// No GHOST registration is ever written: its id exists only in the ask it sends, so no
	// scan can ever put it in b's roster. Answering must not depend on that.
	const GHOST = "99999999-9999-4999-8999-999999999999";
	const ASK_ID = "ask-ghost-1";
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env: { PI_INTERCOM_POLL_MS: FAST_POLL } });
	try {
		await eventually(() => registrationOf(cwd, b.pid), 15000, "b's registration");
		const bId = registrationOf(cwd, b.pid).id;

		const inbox = join(intercomRoot(cwd), "inbox", bId);
		mkdirSync(inbox, { recursive: true });
		const ask = {
			v: 1,
			id: ASK_ID,
			kind: "ask",
			from: { id: GHOST, name: "ghost", host: "elsewhere", job: "77" },
			to: bId,
			text: "PLEASE_REPLY with PONG",
			sentAt: new Date().toISOString(),
		};
		writeFileSync(join(inbox, `.tmp-${ASK_ID}`), JSON.stringify(ask));
		renameSync(join(inbox, `.tmp-${ASK_ID}`), join(inbox, `${ASK_ID}.json`));

		await eventually(() => inboxMessages(cwd, GHOST).length > 0, 15000, "the reply in the ghost inbox");
		const replies = inboxMessages(cwd, GHOST).filter((m) => m.kind === "reply");
		assert.equal(replies.length, 1);
		assert.equal(replies[0].replyTo, ASK_ID);
		assert.equal(replies[0].to, GHOST);
		assert.equal(replies[0].text, "PONG");

		// The mailbox file is written before the tool returns; wait for the tool to finish so
		// the result below is never read while it is still in flight.
		await eventually(
			() => b.toolResults().some((r) => r.name === "intercom" && /is not running/.test(r.text)),
			15000,
			"b's reply tool result",
		);

		// The asker is not online, and the answer is still a success: it waits in the mailbox.
		const replyResult = b.toolResults().filter((r) => r.name === "intercom").at(-1);
		assert.equal(replyResult.isError, false, replyResult.text);
		assert.match(replyResult.text, /is not running/);
		assert.doesNotMatch(replyResult.text, /Still waiting/);
	} finally {
		await b.stop();
	}
});

/** Intercom entries recorded in a session dir whose text contains `needle`. */
function recordedIntercom(sessionDir, needle) {
	if (!existsSync(sessionDir)) return [];
	return readdirSync(sessionDir)
		.filter((n) => n.endsWith(".jsonl"))
		.flatMap((n) =>
			readFileSync(join(sessionDir, n), "utf8")
				.split("\n")
				.filter((line) => line.includes(needle))
				.flatMap((line) => {
					try {
						const entry = JSON.parse(line);
						if (entry.type !== "custom_message" || entry.customType !== "intercom") return [];
						return [entry];
					} catch {
						return [];
					}
				}),
		);
}

/** All JSONL session records of one session dir, as one string (held messages are in there). */
function sessionRecordText(sessionDir) {
	if (!existsSync(sessionDir)) return "";
	return readdirSync(sessionDir)
		.filter((n) => n.endsWith(".jsonl"))
		.map((n) => readFileSync(join(sessionDir, n), "utf8"))
		.join("\n");
}

/** Resolve once neither session has settled a turn for `quietMs`, or throw at `totalMs`. */
async function loopStops(pis, quietMs = 3000, totalMs = 20000) {
	const started = Date.now();
	let last = pis.map((pi) => pi.settledCount());
	let stableSince = Date.now();
	while (Date.now() - started < totalMs) {
		await sleep(200);
		const now = pis.map((pi) => pi.settledCount());
		if (now.some((n, i) => n !== last[i])) {
			last = now;
			stableSince = Date.now();
		} else if (Date.now() - stableSince >= quietMs) {
			return;
		}
	}
	throw new Error("the two sessions kept waking each other for 20 s");
}

test("two peers that always answer stop waking each other after the limit", async (t) => {
	const cwd = workdir();
	const env = { PI_INTERCOM_HEARTBEAT_MS: "5000", PI_INTERCOM_POLL_MS: FAST_POLL, PI_INTERCOM_TCP: "0" };
	const dirA = join(cwd, ".sessions-a");
	const dirB = join(cwd, ".sessions-b");
	const a = startPi({ cwd, sessionDir: dirA, env });
	const b = startPi({ cwd, sessionDir: dirB, env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");

		// Baselines after all the setup turns: every later settle is a wake from the peer.
		const bBase = b.settledCount();
		const aBase = a.settledCount();

		// One message starts it: both models answer every message with another message.
		await a.prompt("PING_B now");
		await loopStops([a, b]);

		const aWakes = a.settledCount() - aBase - 1; // minus the prompt turn itself
		const bWakes = b.settledCount() - bBase;
		t.diagnostic(`woken turns: a ${aWakes}, b ${bWakes} (limit 5 per sender per 2 min)`);
		assert.ok(aWakes >= 1 && aWakes <= 5, `a was woken ${aWakes} times (limit 5)`);
		assert.ok(bWakes >= 1 && bWakes <= 5, `b was woken ${bWakes} times (limit 5)`);

		const notes = [a, b].flatMap((pi) =>
			pi.events.filter(
				(m) => m.type === "extension_ui_request" && m.method === "notify" && /woke this session/.test(m.message ?? ""),
			),
		);
		assert.ok(notes.length >= 1, "the user was told the loop was cut");

		// The message that was not allowed to wake the session is still in it, marked as such.
		const held = [a, b].flatMap((pi) => pi.injected()).filter((m) => m.text.includes("waits for your next turn"));
		const heldInRecord = held.length > 0 || [dirA, dirB].some((dir) => sessionRecordText(dir).includes("waits for your next turn"));
		assert.ok(heldInRecord, "the held message reached the conversation");
	} finally {
		await a.stop();
		await b.stop();
	}
});

const commandNames = (response) => (response?.data?.commands ?? []).map((c) => c.name);

test("/new keeps the intercom tool and command", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");

		const before = await a.send({ type: "get_commands" });
		assert.ok(commandNames(before).includes("intercom"), JSON.stringify(before.data).slice(0, 400));

		const created = await a.send({ type: "new_session" });
		assert.equal(created.success, true, JSON.stringify(created));

		const after = await a.send({ type: "get_commands" });
		assert.ok(commandNames(after).includes("intercom"), JSON.stringify(after.data).slice(0, 400));

		// The fresh session's tool still reaches the other session.
		await a.prompt("SEND_TO b now");
		const result = a.toolResults().at(-1);
		assert.equal(result.isError, false, result.text);
		await eventually(() => sentToB(b), 8000, "the message from the new session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("a print-mode ask waits for the reply", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid)?.name === "b", 15000, "b's registration");
		// b must be visible to a's first scan; a print-mode process does not wait for it.
		await sleep(1200);

		const args = [
			"-p",
			"ASK_B now",
			"--offline",
			"--no-mcp",
			"--agent-dir",
			agentDir,
			"--session-dir",
			join(cwd, ".sessions-a"),
			"-e",
			EXTENSION,
			"--model",
			"mock/main",
		];
		const child = spawn("pi", args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
		live.add(child);
		child.on("exit", () => live.delete(child));
		let stdout = "";
		child.stdout.on("data", (d) => (stdout += d));
		const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c)));

		assert.equal(code, 0, `exit code ${code}; stdout:\n${stdout}`);
		assert.match(stdout, /PONG/, `stdout was empty or had no reply:\n${stdout}`);
	} finally {
		await b.stop();
	}
});

test("a steered message dropped by clear_queue comes back", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");
		const bReg = registrationOf(cwd, b.pid);
		const bDir = join(cwd, ".sessions-b");
		const inboxB = join(intercomRoot(cwd), "inbox", bReg.id);
		const settledBefore = b.settledCount();

		// b is inside a tool call, so a steered message can only be taken at turn_end — the
		// window where clear_queue really drops it (pi takes it at turn_start otherwise).
		const busy = b.prompt("SLEEP3 now");
		await eventually(
			() => b.events.some((m) => m.type === "tool_execution_start" && m.toolName === "bash"),
			15000,
			"b to start its long command",
		);

		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);

		// The receiver kept the file under a claim name: the delivery is deferred until pi
		// writes the message into the session.
		// b has taken the message: either it is deferred under a claim name, or the receiver was
		// told "done" and dropped the file. Either way pi holds it and the record does not.
		await eventually(
			() => !existsSync(inboxB) || !readdirSync(inboxB).some((n) => n.endsWith(".json")),
			10000,
			"b to take the message",
		);

		// The user drops the steering queue, taking the message with it.
		const cleared = await b.send({ type: "clear_queue" });
		assert.equal(cleared.success, true, JSON.stringify(cleared));

		await busy.catch(() => {});
		await eventually(() => b.settledCount() > settledBefore, 15000, "the turn to settle");
		assert.equal(recordedIntercom(bDir, "hello-b").length, 0, "the message should have been dropped");

		// It comes back, exactly once, without starting a turn of b's own.
		await eventually(() => recordedIntercom(bDir, "hello-b").length > 0, 20000, "the dropped message to come back into the record");
		assert.equal(recordedIntercom(bDir, "hello-b").length, 1, "exactly once");
		assert.equal(b.settledCount() - settledBefore, 1, "exactly one turn: the one it was steered into");
		await eventually(() => !existsSync(inboxB) || readdirSync(inboxB).length === 0, 10000, "b's inbox to be empty");
	} finally {
		await a.stop();
		await b.stop();
	}
});

/** b's inbox directory for the running process. */
const inboxOf = (cwd, pi) => join(intercomRoot(cwd), "inbox", registrationOf(cwd, pi.pid).id);

const injectedHello = (pi) => pi.injected().filter((m) => m.text.includes("hello-b")).length;

test("a slow agent_settled in another extension does not cause a double delivery", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	// The other extension is loaded first and holds agent_settled open for 4 s.
	const b = startPi({
		cwd,
		sessionDir: join(cwd, ".sessions-b"),
		env,
		preArgs: ["-e", join(ROOT, "test", "fixtures", "slow-settle.ts")],
	});
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");
		const bDir = join(cwd, ".sessions-b");

		const settled = b.prompt("a plain turn for b");
		// b's turn has ended and the other extension is still inside agent_settled.
		await sleep(700);
		await a.prompt("SEND_TO b now");
		await settled;

		await eventually(() => recordedIntercom(bDir, "hello-b").length >= 1, 15000, "the message to reach the record");
		await sleep(3000);
		assert.equal(recordedIntercom(bDir, "hello-b").length, 1, "recorded exactly once");
		assert.equal(injectedHello(b), 1, "injected exactly once");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("mail waits in the inbox while pi compacts", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");
		const bDir = join(cwd, ".sessions-b");
		const inboxB = inboxOf(cwd, b);

		// Compaction keeps the last 20000 tokens, so the session needs more history than that
		// before there is anything to summarize. Three large prompts are enough, and the mock
		// answers them instantly.
		const filler = "x".repeat(35000);
		for (const n of ["one", "two", "three", "four", "five"]) await b.prompt(`LIST_PEERS ${filler} ${n}`);

		const compacting = b.send({ type: "compact" });
		await eventually(() => b.events.some((m) => m.type === "compaction_start"), 15000, "compaction to start");

		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await sleep(300);
		// Still compacting: the message must still be in the inbox, untouched.
		const stillCompacting = !b.events.some((m) => m.type === "compaction_end");
		assert.ok(stillCompacting, "the compaction window closed too early to test this");
		assert.ok(
			existsSync(inboxB) && readdirSync(inboxB).some((n) => n.endsWith(".json")),
			`the message should wait in the inbox, found ${existsSync(inboxB) ? JSON.stringify(readdirSync(inboxB)) : "no inbox"}`,
		);

		await compacting;
		await eventually(() => recordedIntercom(bDir, "hello-b").length === 1, 15000, "delivery after compaction");
	} finally {
		await a.stop();
		await b.stop();
	}
});
test("an old process cannot push out the one that took over", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");
		const held = registrationOf(cwd, b.pid);
		const regPath = join(intercomRoot(cwd), "sessions", `${held.id}.json`);
		const overwrite = (patch) => writeFileSync(regPath, JSON.stringify({ ...registrationOf(cwd, b.pid), ...patch }));

		// A stale write from an older process: its own owner, one generation behind.
		overwrite({ owner: "0000000000000000", gen: (held.gen ?? 0) - 1, status: "busy" });
		await eventually(() => {
			const reg = registrationOf(cwd, b.pid);
			return reg !== undefined && reg.owner === held.owner && (reg.gen ?? 0) >= (held.gen ?? 0);
		}, 15000, "the holder to take the registration back");

		// The holder still owns the session, and still receives mail.
		await a.prompt("SEND_TO b now");
		await eventually(() => injectedHello(b) === 1, 10000, "the holder to keep receiving");

		// A write that claims to be five generations newer: the holder yields instead of flapping.
		overwrite({ owner: "ffffffffffffffff", gen: (held.gen ?? 0) + 5 });
		await eventually(
			() =>
				b.events.some(
					(m) => m.type === "extension_ui_request" && m.method === "notify" && /now open on/.test(m.message ?? ""),
				),
			15000,
			"the holder to yield",
		);
		await a.prompt("SEND_TO b now");
		await sleep(2000);
		assert.equal(injectedHello(b), 1, "a session that yielded receives nothing more");
	} finally {
		await a.stop();
		await b.stop();
	}
});
