/**
 * End-to-end tests: two real pi processes (RPC mode) sharing one project folder, each with
 * only this extension loaded, talking to a local mock OpenAI server. The mock answers a few
 * keyword prompts with scripted `intercom` tool calls and acknowledges tool results.
 *
 * Run: node --test test/integration.mjs      (needs pi on PATH; no network)
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

// Plain-node modules (no pi imports), so a test can be the chat window itself.
import { writeGroupMessage } from "../extensions/intercom/groups.ts";
import { listLogDays, listLogKeys, readLogMessage } from "../extensions/intercom/log.ts";
import { PeerTracker, scanPeers, timing } from "../extensions/intercom/peers.ts";
import { ROSTER_FILE, RosterCache, foldIfNeeded, resolveRoster } from "../extensions/intercom/roster.ts";
import { rootDir } from "../extensions/intercom/store.ts";
import { sendAsUser } from "../extensions/intercom/usermsg.ts";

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
	START_STEPS: ["intercom", { action: "send", to: "b", message: "STEP 1" }],
	PING_B: ["intercom", { action: "send", to: "b", message: "PING again" }],
	ASK_B: ["intercom", { action: "ask", to: "b", message: "PLEASE_REPLY" }],
	LIST_PEERS: ["intercom", { action: "list" }],
	POST_ONE: ["intercom_group", { action: "post", message: "GROUP-ONE" }],
	POST_TWO: ["intercom_group", { action: "post", message: "GROUP-TWO" }],
	POST_THREE: ["intercom_group", { action: "post", message: "GROUP-THREE" }],
	READ_HISTORY: ["intercom_group", { action: "read", history: 10 }],
	MEMBERS: ["intercom_group", { action: "members" }],
	RENAME_MEMBER_B: ["intercom_group", { action: "rename_member", member: "b", name: "tester" }],
	RENAME_MEMBER_A: ["intercom_group", { action: "rename_member", member: "a", name: "x" }],
	NEW_MEMBER_B: ["intercom_group", { action: "new_member", member: "b", message: "KICKOFF-1" }],
	NEW_MEMBER_BARE: ["intercom_group", { action: "new_member", member: "b" }],
	RENAME_REVIEWER: ["intercom", { action: "rename", name: "reviewer" }],
	RENAME_TO_B: ["intercom", { action: "rename", name: "B" }],
};

/** The `address: <x>` in an injected message head is the way back to its sender. */
const ADDRESS = /address: ([^\s]+)/;

/** "SEND_TO <target>" sends the fixed test message; the target is a name, id or prefix. */
const SEND_TO = /SEND_TO ([^\s]+)/;

/** "NEW_MEMBER_TO <target>" starts that member over, without a kickoff. */
const NEW_MEMBER_TO = /NEW_MEMBER_TO ([^\s]+)/;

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
		const allText = (body.messages ?? []).map((m) => textOf(m.content)).join("\n");
		requests.push({ role: last.role, last: lastText, all: allText, tools: body.tools?.length ?? 0 });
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

		if (last.role === "user" && lastText.includes("Message from your user")) {
			// A message the user typed in the chat window: acknowledged, no tool call.
			return reply("ACK-USER");
		}
		if (lastText.includes("the leader of your group")) {
			// An instruction from the group leader: taken, nothing to call.
			return reply("ACK-LEADER");
		}
		if (last.role === "user" && lastText.includes("Group chat:")) {
			// A group digest: looked at, nothing in it concerns this session.
			return reply("ACK-GROUP");
		}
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
		let address = ADDRESS.exec(lastText);
		const injected = lastText.includes("another pi agent session");
		if (last.role === "user" && lastText.includes("are waiting above") && allText.includes("PING")) {
			// The catch-up wake: the held message is already in context, so answer its sender.
			const senders = [...allText.matchAll(/address: (\S+)/g)];
			const back = senders.at(-1)?.[1];
			if (back) return tool("intercom", { action: "send", to: back, message: "PING again" });
		}
		// A coordinator that answers every "STEP k" with "DONE k" and asks for the next step.
		// It paces itself like a real one: a step every 250 ms. Six steps fit in one window, so
		// the wake budget runs out mid-way and the rest has to arrive through the catch-up wake.
		const later = (fn) => {
			const timer = setTimeout(fn, 250);
			res.on("close", () => clearTimeout(timer));
		};
		const step = /STEP (\d+)/.exec(lastText);
		if (injected && address && step) {
			const to = address[1];
			later(() => tool("intercom", { action: "send", to, message: `DONE ${step[1]}` }));
			return;
		}
		const done = /DONE (\d+)/.exec(lastText);
		if (injected && address && done && Number(done[1]) < 6) {
			const to = address[1];
			later(() => tool("intercom", { action: "send", to, message: `STEP ${Number(done[1]) + 1}` }));
			return;
		}
		// A model that answers every message with a message: the wake loop the breaker is for.
		if (lastText.includes("another pi agent session") && lastText.includes("PING") && address) {
			return tool("intercom", { action: "send", to: address[1], message: "PING again" });
		}
		if (last.role === "user" && body.tools?.length) {
			const sendMatch = SEND_TO.exec(lastText);
			if (sendMatch) return tool("intercom", { action: "send", to: sendMatch[1], message: "hello-b" });
			const newMatch = NEW_MEMBER_TO.exec(lastText);
			if (newMatch) return tool("intercom_group", { action: "new_member", member: newMatch[1] });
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

/**
 * A private agent dir per scenario: the shared one carries settings and session lookups that
 * have nothing to do with the scenario under test and could leak state between them.
 */
function agentDirFor(cwd) {
	const dir = join(cwd, "agent");
	if (!existsSync(join(dir, "models.json"))) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "models.json"), readFileSync(join(agentDir, "models.json"), "utf8"));
	}
	return dir;
}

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

/** Every registration a process has written: after a /new, the old session's and the new one's. */
const registrationsOfPid = (cwd, pid) => registrations(cwd).filter((r) => r.pid === pid);
/** A process's registration; after a /new, the session it runs now (not the exited one it left). */
const registrationOf = (cwd, pid) => {
	const mine = registrationsOfPid(cwd, pid);
	return mine.find((r) => r.status !== "exited") ?? mine[0];
};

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
	const agent = agentDirFor(cwd);
	const args = [
		...(print === undefined ? ["--mode", "rpc"] : []),
		...(print === undefined ? [] : ["-p", print]),
		...preArgs,
		"--offline",
		"--no-mcp",
		"--agent-dir",
		agent,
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

const digests = (pi) => pi.injected().filter((m) => m.customType === "intercom-group");

const groupEnv = (patch = {}) => ({
	...baseEnv(),
	PI_INTERCOM_GROUP_QUIET_MS: "300",
	PI_INTERCOM_GROUP_MAX_WAIT_MS: "1500",
	PI_INTERCOM_GROUP_WAKE_MS: "2000",
	...patch,
});

const sentToB = (pi) => pi.injected().find((m) => m.text.includes("hello-b"));

/**
 * Messages from another session or from the user that this session was shown, with the
 * message itself in `details` (the extension injects every one as an `intercom` custom message).
 */
const intercomMessages = (pi) =>
	pi.events.flatMap((m) => {
		const message = m.type === "message_end" ? m.message : undefined;
		if (!message || message.customType !== "intercom") return [];
		return [{ text: textOf(message.content), details: message.details }];
	});

/** The ones the user sent from the chat window. */
const userMessages = (pi) => intercomMessages(pi).filter((m) => m.details?.origin === "user");

const userMessageWith = (pi, needle) => userMessages(pi).find((m) => m.text.includes(needle));

/** Copies under `log/<day>/<key>.json` whose body text is exactly `text`. */
async function logCopiesWithText(cwd, text) {
	const root = rootDir(cwd, {});
	const found = [];
	for (const day of await listLogDays(root)) {
		for (const key of await listLogKeys(root, day)) {
			const msg = await readLogMessage(root, day, key);
			if (msg !== "missing" && msg !== "bad" && msg.text === text) found.push(msg);
		}
	}
	return found;
}

/** Index in the event stream of the `n`th (1-based) event of a type, or -1. */
function nthEventAt(pi, type, n) {
	let seen = 0;
	return pi.events.findIndex((m) => m.type === type && ++seen === n);
}

/**
 * Be the chat window: read the peers from disk the way the window does, then send as the user.
 * `opts` goes to `sendAsUser` (for example `now`, to send a message that is already old).
 */
async function sendAsChat(cwd, target, text, opts = {}) {
	const root = rootDir(cwd, {});
	const tracker = new PeerTracker(timing({ PI_INTERCOM_HEARTBEAT_MS: HEARTBEAT }));
	await scanPeers(root, tracker);
	const cache = new RosterCache(root);
	await cache.refresh();
	const members = new Map(resolveRoster(cache.current(), tracker.peers()).groups.map((g) => [g.name, g.members]));
	return sendAsUser({ root, peers: tracker.peers(), target, text, host: "chat-window", members, ...opts });
}

/**
 * Write roster.json the way the chat window's panel does. `groups`: { name: { leader, members } },
 * each a pi handle (its registration's id is used) or a plain id string; every entry gets since = rev.
 */
function writeRosterFor(cwd, groups, rev = 1) {
	const idOf = (x) => (typeof x === "string" ? x : registrationOf(cwd, x.pid).id);
	const out = { v: 1, rev, groups: {} };
	for (const [name, g] of Object.entries(groups)) {
		out.groups[name] = { leader: idOf(g.leader), members: g.members.map((m) => ({ id: idOf(m), since: rev })) };
	}
	const root = intercomRoot(cwd);
	mkdirSync(root, { recursive: true });
	const tmp = join(root, `.tmp-roster-${randomUUID()}`);
	writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, join(root, ROSTER_FILE));
}

/** The user puts a and b in #design with a leading, and both have followed the roster into it. */
async function inDesign(cwd, a, b) {
	writeRosterFor(cwd, { design: { leader: a, members: [a, b] } });
	await waitForGroupLine(a, /group #design/);
	await waitForGroupLine(b, /group #design/);
}

/** Run /intercom until its notice has a group line matching `re`: no model turn, not user input. */
async function waitForGroupLine(pi, re, ms = 15000) {
	let last = "";
	await eventually(
		async () => {
			const before = pi.events.length;
			await pi.prompt("/intercom");
			const notice = pi.events
				.slice(before)
				.filter((m) => m.type === "extension_ui_request" && m.method === "notify")
				.at(-1);
			last = notice?.message ?? "";
			return re.test(last);
		},
		ms,
		`a group line matching ${re} (last: ${last.split("\n").at(-1)})`,
	);
}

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

test("the footer status does not count the sessions online", async () => {
	requests = [];
	const cwd = workdir();
	const a = await session(cwd, "a", baseEnv());
	const b = await session(cwd, "b", baseEnv());
	try {
		await waitUntilListed(a, "b");
		const statuses = () =>
			a.events
				.filter((m) => m.type === "extension_ui_request" && m.method === "setStatus" && m.statusKey === "intercom")
				.map((m) => m.statusText ?? "");
		await eventually(() => statuses().length > 0, 8000, "a's footer status to be updated");
		assert.ok(statuses().every((s) => !s.includes("✉")), `no online count: ${JSON.stringify(statuses())}`);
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
		assert.equal(result.details?.delivery, "doorbell", JSON.stringify(result.details));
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
			agentDirFor(cwd),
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
				agentDirFor(cwd),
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

/** Intercom messages recorded in one session's own file (`<time>_<id>.jsonl`) that contain `needle`. */
function recordedIn(sessionDir, id, needle) {
	if (!existsSync(sessionDir)) return [];
	return readdirSync(sessionDir)
		.filter((n) => n.endsWith(`_${id}.jsonl`))
		.flatMap((n) =>
			readFileSync(join(sessionDir, n), "utf8")
				.split("\n")
				.filter((line) => line.includes(needle) && line.includes('"customType":"intercom"')),
		);
}

/** The inbox directory of a running session. */
const inboxOf = (cwd, pi) => join(intercomRoot(cwd), "inbox", registrationOf(cwd, pi.pid).id);

/** How many times this session was shown the fixed test message. */
const injectedHello = (pi) => pi.injected().filter((m) => m.text.includes("hello-b")).length;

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
	const env = {
		...baseEnv(),
		PI_INTERCOM_TCP: "0",
		PI_INTERCOM_WAKE_WINDOW_MS: "3000",
		PI_INTERCOM_WAKE_MAX: "2",
	};
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");

		// Baselines after all the setup turns: every later settle is a wake from the peer.
		const bBase = b.settledCount();
		const aBase = a.settledCount();

		// One message starts it: both models answer every message with another message.
		await a.prompt("PING_B now");
		// A catch-up wake can arrive a whole window (3 s) after the last turn, so the quiet
		// window has to be wider than that or the test declares a stop that has not happened.
		await loopStops([a, b], 5000, 40000);

		const aWakes = a.settledCount() - aBase - 1; // minus the prompt turn itself
		const bWakes = b.settledCount() - bBase;
		t.diagnostic(`woken turns: a ${aWakes}, b ${bWakes} (WINDOW 3000 ms, MAX 2)`);
		assert.ok(aWakes >= 1 && aWakes <= 10, `a was woken ${aWakes} times`);
		assert.ok(bWakes >= 1 && bWakes <= 10, `b was woken ${bWakes} times`);

		const notes = [a, b].flatMap((pi) =>
			pi.events.filter(
				(m) => m.type === "extension_ui_request" && m.method === "notify" && /automatic wakes from it are paused/.test(m.message ?? ""),
			),
		);
		assert.ok(notes.length >= 1, "the user was told the automatic wakes are paused");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("messages from a peer whose wakes are paused still wake the session after PI_INTERCOM_FORCE_MS", async (t) => {
	const cwd = workdir();
	const env = {
		...baseEnv(),
		PI_INTERCOM_TCP: "0",
		PI_INTERCOM_WAKE_WINDOW_MS: "3000",
		PI_INTERCOM_WAKE_MAX: "2",
		PI_INTERCOM_FORCE_MS: "8000",
	};
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	const forced = (pi) => pi.injected().filter((m) => m.text.includes("without a turn; handle them now"));
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await waitUntilListed(a, "b");

		// The same endless PING loop as above, until the breaker pauses one side's wakes.
		await a.prompt("PING_B now");
		const paused = () =>
			[a, b].some((pi) =>
				pi.events.some(
					(m) => m.type === "extension_ui_request" && m.method === "notify" && /automatic wakes from it are paused/.test(m.message ?? ""),
				),
			);
		await eventually(paused, 40000, "a pause");
		const pausedAt = Date.now();
		assert.equal(forced(a).length + forced(b).length, 0, "nothing forced before the pause");

		// The paused side holds the last PING without a turn; after FORCE_MS it is woken anyway.
		await eventually(() => forced(a).length + forced(b).length >= 1, 20000, "a forced wake");
		const waited = Date.now() - pausedAt;
		t.diagnostic(`forced wake ${waited} ms after the pause notice`);
		assert.ok(waited >= 7000, `forced only ${waited} ms after the pause`);
		const wake = [...forced(a), ...forced(b)][0];
		assert.match(wake.text, /^Intercom messages above have waited \d+s without a turn/);

		// The forced turn answers with plain text, so the two go quiet; a forced wake is no loop.
		await loopStops([a, b], 10000, 60000);
		assert.ok(forced(a).length + forced(b).length <= 4, `forced wakes: a ${forced(a).length}, b ${forced(b).length}`);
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
			agentDirFor(cwd),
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

test("an abort that keeps the queue does not inject a steer twice", async () => {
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

		// b is mid-turn with a slow model, so a message for it can only be queued as a steer.
		const n0 = requests.length;
		const busy = b.prompt("SLOWLLM now").catch(() => {});
		await eventually(() => requests.slice(n0).some((r) => r.last.includes("SLOWLLM")), 15000, "b's slow request");
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(
			() => !existsSync(inboxB) || !readdirSync(inboxB).some((n) => n.endsWith(".json")),
			10000,
			"b to take the message",
		);

		// abort keeps the queue (unlike clear_queue + abort): the message is still pi's.
		const aborted = await b.send({ type: "abort" });
		assert.equal(aborted.success, true, JSON.stringify(aborted));
		await busy;

		await eventually(() => recordedIntercom(bDir, "hello-b").length >= 1, 15000, "the message to reach the record");
		await b.prompt("another turn please");
		await sleep(1000);
		assert.equal(recordedIntercom(bDir, "hello-b").length, 1, "recorded exactly once");
		assert.equal(injectedHello(b), 1, "injected exactly once");
	} finally {
		await a.stop();
		await b.stop();
	}
});


test("clear_queue does not drop a message delivered during a busy turn", async () => {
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
		const settledBefore = b.settledCount();

		// b is inside a tool call, so the message can only be handed over at the end of the turn.
		const busy = b.prompt("SLEEP3 now").catch(() => {});
		await eventually(
			() => b.events.some((m) => m.type === "tool_execution_start" && m.toolName === "bash"),
			15000,
			"b to start its long command",
		);

		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(
			() => !existsSync(inboxB) || !readdirSync(inboxB).some((n) => n.endsWith(".json")),
			10000,
			"b to take the message",
		);

		// clear_queue only drops what pi queued as user input; the message is not in that queue.
		const cleared = await b.send({ type: "clear_queue" });
		assert.equal(cleared.success, true, JSON.stringify(cleared));
		await busy;

		await eventually(() => recordedIntercom(bDir, "hello-b").length >= 1, 15000, "the message to reach the record");
		await sleep(500);
		assert.equal(recordedIntercom(bDir, "hello-b").length, 1, "recorded exactly once");
		assert.equal(b.settledCount() - settledBefore, 1, "one turn: the one it was delivered into");
		assert.ok(
			!existsSync(inboxB) || readdirSync(inboxB).length === 0,
			`the inbox should be empty, found ${existsSync(inboxB) ? JSON.stringify(readdirSync(inboxB)) : "no inbox"}`,
		);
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

/** Put a message from a peer that is not running into a session's inbox, the way a sender does. */
/** A control message as a leader would write it, straight into a session's inbox. */
function dropControl(cwd, toId, from, op, extra = {}) {
	const dir = join(intercomRoot(cwd), "inbox", toId);
	mkdirSync(dir, { recursive: true });
	const id = randomUUID();
	const msg = { v: 1, id, kind: "control", op, from, to: toId, text: "", sentAt: new Date().toISOString(), ...extra };
	writeFileSync(join(dir, `.tmp-${id}`), JSON.stringify(msg));
	renameSync(join(dir, `.tmp-${id}`), join(dir, `${id}.json`));
}

/** The pane notices (`notify`) a session has shown, as text. */
const notices = (pi) => pi.events.filter((m) => m.type === "extension_ui_request" && m.method === "notify").map((m) => m.message ?? "");

function dropInto(cwd, toId, text) {
	const dir = join(intercomRoot(cwd), "inbox", toId);
	mkdirSync(dir, { recursive: true });
	const id = randomUUID();
	const msg = {
		v: 1,
		id,
		kind: "send",
		from: { id: "aaaaaaaa-0000-4000-8000-000000000000", name: "feeder", host: "elsewhere" },
		to: toId,
		text,
		sentAt: new Date().toISOString(),
	};
	writeFileSync(join(dir, `.tmp-${id}`), JSON.stringify(msg));
	renameSync(join(dir, `.tmp-${id}`), join(dir, `${id}.json`));
}

const TASKS = [1, 2, 3, 4, 5, 6].map((k) => `TASK ${k}`);

test("a burst to a busy session lands in its turn once each, and is not held", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0", PI_INTERCOM_WAKE_MAX: "3", PI_INTERCOM_WAKE_WINDOW_MS: "3000" };
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await b.prompt("first turn, so the session is saved");
		const bDir = join(cwd, ".sessions-b");
		const id = registrationOf(cwd, b.pid).id;
		const n0 = requests.length;
		const busy = b.prompt("SLOWLLM now").catch(() => {});
		await eventually(() => requests.slice(n0).some((r) => r.last.includes("SLOWLLM")), 15000, "b's slow request");
		for (const task of TASKS) {
			dropInto(cwd, id, task);
			await sleep(100);
		}
		await busy;
		await eventually(() => TASKS.every((t) => recordedIntercom(bDir, t).length >= 1), 15000, "every task in b's record");
		await sleep(500);
		for (const t of TASKS) assert.equal(recordedIntercom(bDir, t).length, 1, `${t} recorded exactly once`);
		assert.equal(b.injected().filter((m) => m.text.includes("This session has woken you")).length, 0, "nothing held while busy");
		// The tasks reached the record at the end of the slow turn; one more round shows them to the model.
		assert.ok(requests.slice(n0).some((r) => !r.last.includes("SLOWLLM") && r.all.includes("TASK 6")), "the model saw the tasks");
		assert.deepEqual(readdirSync(join(intercomRoot(cwd), "inbox", id)), [], "the inbox is empty");
	} finally {
		await b.stop();
	}
});

test("a peer that wakes an idle session too often is caught up, not stalled", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0", PI_INTERCOM_WAKE_MAX: "3", PI_INTERCOM_WAKE_WINDOW_MS: "3000" };
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await b.prompt("first turn, so the session is saved");
		const bDir = join(cwd, ".sessions-b");
		const id = registrationOf(cwd, b.pid).id;
		const n0 = requests.length;
		// One task every 400 ms: b answers each in well under that, so every one finds b idle and
		// would wake it. The fourth to sixth exceed the budget of three per window and are held.
		// The burst (6 × 400 ms) has to stay clearly shorter than the 3000 ms window: the catch-up is
		// scheduled one window after the first wake, so a burst as long as the window would put its
		// last task a few milliseconds after the catch-up wake — inside the catch-up turn, where the
		// message correctly takes the busy path and is appended for the next round instead of being
		// shown to the model by the catch-up itself. That is exactly how this test used to fail: 6 ×
		// 600 ms equalled the 3000 ms window, and 600 ms is a multiple of the 200 ms poll, so the
		// last drop stayed locked a few milliseconds behind the catch-up wake.
		for (const task of TASKS) {
			await eventually(() => registrationOf(cwd, b.pid)?.status === "idle", 5000, `b to be idle before ${task}`);
			dropInto(cwd, id, task);
			await sleep(400);
		}
		await eventually(() => TASKS.every((t) => recordedIntercom(bDir, t).length >= 1), 15000, "every task in b's record");
		await eventually(
			() => requests.slice(n0).some((r) => r.last.includes("are waiting above") && r.all.includes("TASK 6")),
			15000,
			"a catch-up round that shows the model the last task",
		);
		// The outcome that matters, independent of which round carries it: after the catch-up wake,
		// the model has been given every task.
		await eventually(
			() => {
				const after = requests.slice(n0);
				const wakeAt = after.findIndex((r) => r.last.includes("are waiting above"));
				return wakeAt >= 0 && after.slice(wakeAt).some((r) => TASKS.every((t) => r.all.includes(t)));
			},
			15000,
			"a round after the catch-up that shows the model every task",
		);
		await sleep(500);
		for (const t of TASKS) assert.equal(recordedIntercom(bDir, t).length, 1, `${t} recorded exactly once`);
		assert.ok(b.injected().some((m) => m.text.includes("This session has woken you")), "some tasks were held");
		assert.ok(b.injected().some((m) => m.customType === "intercom-wake"), "a catch-up wake happened");
		const notices = b.events.filter((m) => m.type === "extension_ui_request" && m.method === "notify").map((m) => m.message ?? "");
		assert.ok(!notices.some((t) => t.includes("paused")), `not paused: ${JSON.stringify(notices)}`);
	} finally {
		await b.stop();
	}
});

// ---------------------------------------------------------------- group chat

test("group: a busy member sees nothing mid-turn, then one digest when idle", async () => {
	const cwd = workdir();
	const env = groupEnv();
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);

		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("POST_ONE");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await busy;

		// Nothing from the group reached b before its slow turn settled.
		const settledAt = b.events.findIndex((m, i) => m.type === "agent_settled" && b.events.slice(0, i).filter((e) => e.type === "agent_settled").length === settledBefore);
		assert.ok(settledAt >= 0, "b's slow turn settled");
		const digestAt = b.events.findIndex((m) => m.type === "message_end" && m.message?.customType === "intercom-group");
		assert.ok(digestAt < 0 || digestAt > settledAt, "no group message during the busy turn");

		await eventually(() => digests(b).length === 1, 10000, "b's digest");
		assert.match(digests(b)[0].text, /\[\d\d:\d\d a\] GROUP-ONE/);
		await eventually(() => b.settledCount() > settledBefore + 1, 10000, "b to run a turn for the digest");
		await sleep(1000);
		assert.equal(digests(b).length, 1, "one digest only");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: posts in a row make one digest, and the next batch waits for the wake gap", async () => {
	const cwd = workdir();
	const env = groupEnv({
		// A quiet time long enough that a's two posts, one turn each, always land in one batch.
		PI_INTERCOM_GROUP_QUIET_MS: "3000",
		PI_INTERCOM_GROUP_MAX_WAIT_MS: "6000",
		PI_INTERCOM_GROUP_WAKE_MS: "4000",
	});
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);
		await a.prompt("POST_ONE");
		await a.prompt("POST_TWO");
		await eventually(() => digests(b).length >= 1, 15000, "b's first digest");
		const first = Date.now();
		await a.prompt("POST_THREE");
		assert.equal(digests(b).length, 1, "one digest for the two posts in a row");
		assert.match(digests(b)[0].text, /GROUP-ONE/);
		assert.match(digests(b)[0].text, /GROUP-TWO/);
		assert.doesNotMatch(digests(b)[0].text, /GROUP-THREE/);

		await eventually(() => digests(b).length >= 2, 15000, "b's second digest");
		const gap = Date.now() - first;
		assert.ok(gap >= 3800, `the second digest came ${gap} ms after the first`);
		assert.match(digests(b)[1].text, /GROUP-THREE/);
		assert.doesNotMatch(digests(b)[1].text, /GROUP-ONE|GROUP-TWO/);
		assert.equal(digests(b).length, 2);
	} finally {
		await a.stop();
		await b.stop();
	}
});

/** Index of the `n`th (1-based) agent_settled event, or -1. */
const settledAt = (pi, n) => nthEventAt(pi, "agent_settled", n);
const digestEventAt = (pi) => pi.events.findIndex((m) => m.type === "message_end" && m.message?.customType === "intercom-group");
const assistantAt = (pi, from, text) =>
	pi.events.findIndex((m, i) => i > from && m.type === "message_end" && m.message?.role === "assistant" && textOf(m.message.content).includes(text));

test("group: a post unread for PI_INTERCOM_FORCE_MS reaches a busy member inside its turn", async () => {
	const cwd = workdir();
	const env = groupEnv({ PI_INTERCOM_FORCE_MS: "1000" });
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);

		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("POST_ONE");
		await busy;

		// Pushed into the slow turn after its bash step, and read by the model in the same run.
		const end = settledAt(b, settledBefore + 1);
		const digest = digestEventAt(b);
		assert.ok(digest >= 0 && digest < end, `digest at ${digest}, the turn settled at ${end}`);
		assert.match(digests(b)[0].text, /GROUP-ONE/);
		assert.match(digests(b)[0].text, /while you worked/);
		const ack = assistantAt(b, digest, "ACK-GROUP");
		assert.ok(ack > digest && ack < end, "the model answered the digest before the turn settled");

		await sleep(1500);
		assert.equal(b.settledCount(), settledBefore + 1, "no turn of its own for the digest");
		assert.equal(digests(b).length, 1, "and no second digest");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: a digest pushed during the turn's last step gets one more round", async () => {
	const cwd = workdir();
	const env = groupEnv({ PI_INTERCOM_FORCE_MS: "1000" });
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);

		const settledBefore = b.settledCount();
		// One step only: a 2.5 s text reply, no tool call. The digest is pushed while it streams.
		const slow = b.prompt("SLOWLLM").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("POST_ONE");
		await slow;

		const end = settledAt(b, settledBefore + 1);
		const digest = digestEventAt(b);
		assert.ok(digest >= 0 && digest < end, `digest at ${digest}, the turn settled at ${end}`);
		assert.ok(assistantAt(b, -1, "ACK-SLOW") < digest, "the digest came after the step's reply");
		const ack = assistantAt(b, digest, "ACK-GROUP");
		assert.ok(ack > digest && ack < end, "one more round in the same run read it");
		await sleep(1500);
		assert.equal(b.settledCount(), settledBefore + 1);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: a digest pushed into a run the user aborts is read after PI_INTERCOM_FORCE_MS, counted from the Esc", async () => {
	const cwd = workdir();
	const env = groupEnv({ PI_INTERCOM_FORCE_MS: "1500" });
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const forced = () => b.injected().filter((m) => m.text.includes("without a turn; handle them now"));
	try {
		await inDesign(cwd, a, b);
		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("POST_ONE");
		// Overdue (1.5 s) and pushed into the bash step, which still has a second or so to run.
		await sleep(1800);
		const aborted = await b.send({ type: "abort" });
		assert.equal(aborted.success, true, JSON.stringify(aborted));
		const abortedAt = Date.now();
		await busy;
		await eventually(() => b.settledCount() > settledBefore, 10000, "the aborted run to settle");

		// pi wrote the digest into the record when the run stopped, after the model's last word.
		const digest = digestEventAt(b);
		assert.ok(digest >= 0 && digest < settledAt(b, settledBefore + 1), "the digest is in the aborted run");
		assert.equal(assistantAt(b, digest, "ACK-GROUP"), -1, "unread so far");
		assert.equal(forced().length, 0, "not woken right after the Esc");

		await eventually(() => forced().length === 1, 10000, "the forced wake");
		const waited = Date.now() - abortedAt;
		assert.ok(waited >= 1300, `woken ${waited} ms after the Esc`);
		await eventually(() => b.settledCount() > settledBefore + 1, 10000, "the forced turn");
		await sleep(2000);
		assert.equal(forced().length, 1, "once");
		assert.equal(digests(b).length, 1, "the digest is not sent again");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: history is not pushed when the roster adds a session; read with history shows it", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	const b = await session(cwd, "b", groupEnv());
	try {
		// Two members are the least a group has: a and someone not running.
		writeRosterFor(cwd, { design: { leader: a, members: [a, "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0009"] } }, 1);
		await waitForGroupLine(a, /group #design/);
		await a.prompt("POST_ONE");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);

		writeRosterFor(cwd, { design: { leader: a, members: [a, "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0009", b] } }, 2);
		await waitForGroupLine(b, /group #design/);
		await sleep(1500);
		assert.equal(digests(b).length, 0, "no digest of what was said before b was added");

		await b.prompt("READ_HISTORY");
		const read = b.toolResults().at(-1);
		assert.equal(read.isError, false, read.text);
		assert.match(read.text, /GROUP-ONE/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: resume keeps the group and does not repeat delivered posts", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	const b = await session(cwd, "b", groupEnv());
	let resumed;
	try {
		const sessionId = registrationOf(cwd, b.pid).id;
		await inDesign(cwd, a, b);
		// This turn writes the session file (with b's join in it), so the resume below opens the same session.
		await b.prompt("LIST_PEERS now");
		assert.ok(readdirSync(join(cwd, ".sessions-b")).some((n) => n.endsWith(".jsonl")), "the session file exists");

		await a.prompt("POST_ONE");
		await eventually(() => digests(b).some((m) => m.text.includes("GROUP-ONE")), 10000, "b's digest of the first post");
		await eventually(() => registrationOf(cwd, b.pid)?.status === "idle", 10000, "b to settle");
		await b.stop();
		await eventually(() => registrationOf(cwd, b.pid)?.status === "exited", 15000, "b to exit");

		await a.prompt("POST_TWO");
		resumed = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env: groupEnv(), extraArgs: ["--session-id", sessionId] });
		await eventually(() => registrationOf(cwd, resumed.pid) !== undefined, 15000, "the resumed registration");
		assert.equal(registrationOf(cwd, resumed.pid).id, sessionId, "the same session");
		await waitForGroupLine(resumed, /group #design/);

		await eventually(() => digests(resumed).length >= 1, 10000, "the resumed session's digest");
		await sleep(2500);
		assert.equal(digests(resumed).length, 1, "one digest after the resume");
		assert.match(digests(resumed)[0].text, /GROUP-TWO/);
		assert.doesNotMatch(digests(resumed)[0].text, /GROUP-ONE/);
	} finally {
		await a.stop();
		await b.stop();
		if (resumed) await resumed.stop();
	}
});

test("group: a session not in the roster cannot post", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	try {
		await a.prompt("POST_ONE");
		const r = a.toolResults().at(-1);
		assert.equal(r.name, "intercom_group");
		assert.equal(r.isError, true);
		assert.match(r.text, /your user forms groups/);
	} finally {
		await a.stop();
	}
});

test("group: members lists the group with its leader", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	const b = await session(cwd, "b", groupEnv());
	try {
		await inDesign(cwd, a, b);
		await b.prompt("MEMBERS now");
		const r = b.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^#design/);
		assert.match(r.text, /★ a \(/);
		assert.match(r.text, /\n {2}b \([0-9a-f]{8}\) online \(you\)/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: a direct send still wakes at once, and that turn carries no digest", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	const b = await session(
		cwd,
		"b",
		groupEnv({ PI_INTERCOM_GROUP_QUIET_MS: "4000", PI_INTERCOM_GROUP_MAX_WAIT_MS: "8000" }),
	);
	try {
		await waitUntilListed(a, "b");
		await inDesign(cwd, a, b);
		const n0 = requests.length;
		const settledBefore = b.settledCount();
		// Before the post: the quiet time counts from when b reads it, which is later still.
		const postedAt = Date.now();
		await a.prompt("POST_ONE");
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);

		await eventually(() => sentToB(b), 8000, "b to receive hello-b");
		await eventually(() => b.settledCount() > settledBefore, 8000, "b to start a turn");

		await eventually(() => digests(b).some((m) => m.text.includes("GROUP-ONE")), 15000, "b's digest after the quiet time");
		assert.ok(Date.now() - postedAt >= 3500, "the digest waited for its quiet time");
		// Order, not a clock: the direct message started its own turn, and that turn ended
		// before the digest came in.
		const directAt = b.events.findIndex((m) => m.type === "message_end" && textOf(m.message?.content).includes("hello-b"));
		const directEnd = b.events.findIndex((m, i) => i > directAt && m.type === "agent_settled");
		const digestAt = b.events.findIndex((m) => m.type === "message_end" && m.message?.customType === "intercom-group");
		assert.ok(directAt >= 0 && directEnd > directAt, "the direct message ran a turn");
		assert.ok(digestAt > directEnd, `the digest came after that turn (${directAt}, ${directEnd}, ${digestAt})`);
		// The model requests of that turn, up to the digest's own, never saw the group post.
		const digestRequest = requests.findIndex((r, i) => i >= n0 && r.last.includes("Group chat:"));
		const turn = requests
			.slice(n0, digestRequest === -1 ? requests.length : digestRequest)
			// a leads #design here, so its message comes with the leader's wording.
			.filter((r) => r.all.includes("hello-b") && r.all.includes("the leader of your group") && !r.all.includes("SEND_TO"));
		assert.ok(turn.length >= 1, "b's turn reached the model");
		for (const r of turn) assert.ok(!r.all.includes("GROUP-ONE"), "that turn carries no group post");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("group: a run the user aborts is not followed by a digest", async () => {
	const cwd = workdir();
	const a = await session(cwd, "a", groupEnv());
	const b = await session(cwd, "b", groupEnv());
	try {
		await inDesign(cwd, a, b);
		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("POST_ONE");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);

		const aborted = await b.send({ type: "abort" });
		assert.equal(aborted.success, true, JSON.stringify(aborted));
		await busy;
		await eventually(() => b.settledCount() > settledBefore, 10000, "the aborted run to settle");
		const settled = b.settledCount();

		// Far longer than the quiet time plus a few polls: still no digest, no new run.
		await sleep(2500);
		assert.equal(digests(b).length, 0, "no digest after an abort");
		assert.equal(b.settledCount(), settled, "no new run after an abort");

		// The user types: that run settles normally, and the digest follows it.
		await b.prompt("a plain prompt");
		await eventually(() => digests(b).length === 1, 10000, "the digest after the user typed");
		assert.match(digests(b)[0].text, /GROUP-ONE/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

// ---------------------------------------------------------------- messages from the user

test("chat: a busy session sees a message to everyone at its next step", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await b.prompt("first turn, so the session is saved");
		const settledBefore = b.settledCount();
		const n0 = requests.length;

		const busy = b.prompt("SLEEP3 now").catch(() => {});
		await eventually(
			() => b.events.some((m) => m.type === "tool_execution_start" && m.toolName === "bash"),
			15000,
			"b's long command",
		);
		const outcome = await sendAsChat(cwd, { kind: "all" }, "USER-ALL-1 stop after this");
		assert.equal(outcome.none, false, "someone was there to receive it");

		await eventually(() => userMessages(b).length >= 1, 10000, "b to be shown the message from the user");
		await busy;

		// Order, not a clock: it was in the conversation before that run settled.
		const shownAt = b.events.findIndex(
			(m) => m.type === "message_end" && m.message?.customType === "intercom" && textOf(m.message.content).includes("USER-ALL-1"),
		);
		const settledAt = nthEventAt(b, "agent_settled", settledBefore + 1);
		assert.ok(shownAt >= 0, "b was shown the message");
		assert.ok(settledAt > shownAt, `shown at ${shownAt}, but its run settled at ${settledAt}`);

		const shown = userMessageWith(b, "USER-ALL-1");
		assert.match(shown.text, /^Message from your user, sent to every session in this folder/);
		assert.equal(shown.details.audience, "all");
		assert.equal(shown.details.text, "USER-ALL-1 stop after this");
		// The model was told about it in a request that came after the tool result.
		assert.ok(
			requests.slice(n0).some((r) => r.all.includes("USER-ALL-1") && !r.last.includes("SLEEP3")),
			"the model saw the message in a later request",
		);
	} finally {
		await b.stop();
	}
});

test("chat: a group message wakes an idle member at once and never reappears in a digest", async () => {
	const cwd = workdir();
	// b's group quiet time is long: a digest would take 3 s, a user message may not wait for it.
	const env = groupEnv({ PI_INTERCOM_GROUP_QUIET_MS: "3000", PI_INTERCOM_GROUP_MAX_WAIT_MS: "6000" });
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);
		const settledBefore = b.settledCount();

		const sentAt = Date.now();
		const outcome = await sendAsChat(cwd, { kind: "group", group: "design" }, "USER-GROUP-2 everyone please");
		assert.equal(outcome.groupKey !== undefined, true, "a group post was written");

		await eventually(() => userMessageWith(b, "USER-GROUP-2"), 8000, "b to be shown the group message");
		const elapsed = Date.now() - sentAt;
		assert.ok(elapsed < 3000, `b was woken ${elapsed} ms after the send, so before the group quiet time`);
		const shown = userMessageWith(b, "USER-GROUP-2");
		assert.match(shown.text, /^Message from your user, sent to everyone in #design/);
		assert.equal(shown.details.group, "design");
		// The post the same send wrote is marked seen, so it is not also carried along.
		assert.doesNotMatch(shown.text, /Unread group posts you had not seen yet/);
		await eventually(() => b.settledCount() > settledBefore, 8000, "b to run a turn for it");

		// Past the quiet time and the maximum wait: the user's own post is never digested.
		await sleep(4000);
		assert.deepEqual(digests(b), [], "no digest of the user's own post");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: unread group posts ride along with a message to the user's target", async () => {
	const cwd = workdir();
	const env = groupEnv({
		PI_INTERCOM_GROUP_QUIET_MS: "4000",
		PI_INTERCOM_GROUP_MAX_WAIT_MS: "8000",
	});
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);
		await a.prompt("POST_ONE");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);

		// Long enough for b to read the post, far short of its quiet time: nothing shown yet.
		await sleep(800);
		assert.deepEqual(digests(b), [], "the post has not been digested yet");

		const bId = registrationOf(cwd, b.pid).id;
		await sendAsChat(cwd, { kind: "direct", id: bId }, "USER-DIRECT-3 look at this");
		await eventually(() => userMessageWith(b, "USER-DIRECT-3"), 8000, "b to be shown the message from the user");

		const shown = userMessageWith(b, "USER-DIRECT-3");
		assert.match(shown.text, /^Message from your user, sent only to you/);
		assert.match(shown.text, /Unread group posts you had not seen yet:\n/);
		assert.match(shown.text, /\[\d\d:\d\d a\] GROUP-ONE/);

		// Carried along once: the post is not pushed again as a digest later.
		await sleep(4500);
		assert.ok(
			!digests(b).some((m) => m.text.includes("GROUP-ONE")),
			`the post came again as a digest: ${JSON.stringify(digests(b).map((m) => m.text))}`,
		);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: @bob reaches everyone, and a is told it is for bob", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	// Named bob, so the mention in the text matches a name of more than one character.
	const b = await session(cwd, "bob", env);
	try {
		const aSettled = a.settledCount();
		const bSettled = b.settledCount();
		const outcome = await sendAsChat(cwd, { kind: "all" }, "@bob USER-MENTION-4 please look");
		assert.deepEqual(outcome.delivered.concat(outcome.mailbox).length, 2, JSON.stringify(outcome));

		// It goes to every session, not only the one it names.
		await eventually(() => userMessageWith(a, "USER-MENTION-4"), 10000, "a to be shown it");
		await eventually(() => userMessageWith(b, "USER-MENTION-4"), 10000, "b to be shown it");

		const toB = userMessageWith(b, "USER-MENTION-4");
		const toA = userMessageWith(a, "USER-MENTION-4");
		assert.match(toB.text, /It is addressed to you\./);
		assert.match(toA.text, /It is addressed to @bob; act on it only if it concerns your work\./);
		assert.deepEqual(toA.details.mentions, ["bob"]);

		await eventually(() => a.settledCount() > aSettled, 8000, "a to run a turn");
		await eventually(() => b.settledCount() > bSettled, 8000, "b to run a turn");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: a direct message reaches only its target", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		const aId = registrationOf(cwd, a.pid).id;
		const bId = registrationOf(cwd, b.pid).id;
		const aSettled = a.settledCount();

		await sendAsChat(cwd, { kind: "direct", id: bId }, "USER-ONLY-B-5 for b alone");
		await eventually(() => userMessageWith(b, "USER-ONLY-B-5"), 10000, "b to be shown it");
		const shown = userMessageWith(b, "USER-ONLY-B-5");
		assert.equal(shown.details.audience, "direct");
		assert.equal(shown.details.to, bId);
		assert.match(shown.text, /^Message from your user, sent only to you/);

		// a is not on the way: nothing in its mailbox, nothing in its conversation, no turn.
		await sleep(1500);
		assert.deepEqual(
			inboxTexts(cwd, aId).filter((t) => t.includes("USER-ONLY-B-5")),
			[],
			"nothing in a's inbox",
		);
		assert.equal(userMessageWith(a, "USER-ONLY-B-5"), undefined, "a was not shown it");
		assert.equal(a.settledCount(), aSettled, "a was not woken");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: a direct user message leaves one copy under log/ equal to the inbox message", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const b = await session(cwd, "b", env);
	try {
		const bId = registrationOf(cwd, b.pid).id;
		await sendAsChat(cwd, { kind: "direct", id: bId }, "USER-COPY-6 with a log copy");

		const inbox = inboxMessages(cwd, bId).find((m) => m.text === "USER-COPY-6 with a log copy");
		assert.ok(inbox, `the message is in b's inbox: ${JSON.stringify(inboxTexts(cwd, bId))}`);

		await eventually(
			async () => (await logCopiesWithText(cwd, "USER-COPY-6 with a log copy")).length === 1,
			5000,
			"the copy under log/",
		);
		const copies = await logCopiesWithText(cwd, "USER-COPY-6 with a log copy");
		assert.equal(copies.length, 1, `exactly one copy under log/ (found ${copies.length})`);
		assert.deepEqual(copies[0], inbox, "the copy is the same message");
		assert.equal(copies[0].origin, "user");
	} finally {
		await b.stop();
	}
});

test("chat: an agent send leaves a copy under log/ equal to the delivered message", async () => {
	// The window reads agent-to-agent traffic from `log/` too, and the copy is written by the
	// sender's own send path (index.ts), not by the user's: nothing else covers that wiring.
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env });
	try {
		await a.prompt("/intercom name a");
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, a.pid) && registrationOf(cwd, b.pid), 15000, "both registrations");
		await waitUntilListed(a, "b");

		await a.prompt("SEND_TO b now");
		const sent = a.toolResults().at(-1);
		assert.equal(sent.isError, false, sent.text);
		await eventually(() => sentToB(b), 8000, "b to receive hello-b");

		await eventually(
			async () => (await logCopiesWithText(cwd, "hello-b")).length === 1,
			5000,
			"the copy of a's send under log/",
		);
		const copies = await logCopiesWithText(cwd, "hello-b");
		assert.equal(copies.length, 1, `exactly one copy under log/ (found ${copies.length})`);
		const copy = copies[0];
		assert.equal(copy.kind, "send");
		assert.equal(copy.from.id, registrationOf(cwd, a.pid).id, "the copy is from a");
		assert.equal(copy.to, registrationOf(cwd, b.pid).id, "the copy is addressed to b");
		assert.equal("origin" in copy, false, "a message between agents carries no origin field");

		// b's inbox file is gone once the message is in its record, so compare the copy with
		// what b was actually shown: they are the same message.
		const shown = intercomMessages(b).find((m) => m.text.includes("hello-b"));
		assert.ok(shown, "b was shown the message");
		assert.deepEqual(copy, shown.details, "the copy is the delivered message");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: a stale user message does not wake the session", async () => {
	const cwd = workdir();
	// A quiet time long enough that the group post below is still unread when the stale message
	// arrives, short enough that its digest still comes inside this test.
	const env = groupEnv({ PI_INTERCOM_GROUP_QUIET_MS: "4000", PI_INTERCOM_GROUP_MAX_WAIT_MS: "8000" });
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await inDesign(cwd, a, b);
		await a.prompt("POST_ONE");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		// b has read the post but not been shown it: it is waiting for its quiet time.
		await sleep(800);
		assert.deepEqual(digests(b), [], "the post is unread, not digested yet");

		const settled = b.settledCount();
		// Two hours old: a session that was down while the user typed, resumed later.
		await sendAsChat(cwd, { kind: "all" }, "USER-STALE-7 old instruction", {
			now: () => new Date(Date.now() - 2 * 60 * 60 * 1000),
		});
		await eventually(() => userMessageWith(b, "USER-STALE-7"), 10000, "b to be shown the stale message");

		const shown = userMessageWith(b, "USER-STALE-7");
		assert.match(shown.text, /sent 2 hours ago and may be out of date/);
		// An old message is not the user being present: it carries no unread post along, so the
		// session cannot lose a group conversation to an instruction that starts no turn.
		assert.doesNotMatch(shown.text, /Unread group posts you had not seen yet/);
		assert.doesNotMatch(shown.text, /GROUP-ONE/);
		// Shown, but no turn: several polls' worth of time, and b still has not run one.
		await sleep(2000);
		assert.equal(b.settledCount(), settled, "no turn was started");
		// And the post it did not take is delivered the normal way, after the quiet time.
		await eventually(() => digests(b).some((m) => m.text.includes("GROUP-ONE")), 15000, "the post as an ordinary digest");
	} finally {
		await a.stop();
		await b.stop();
	}
});

// ---------------------------------------------------------------- chat window in a terminal

/**
 * The chat window in a real terminal: script(1) gives an interactive pi session a 24×100 pty and
 * copies everything pi draws into a file, and the window is opened with a click on the [Group chat]
 * button under the session's input box. pi's fullscreen renderer moves to the start of a row
 * (`ESC[row;1H`) and rewrites it whole, so a line that comes into view shows up in that file in
 * one piece. Keys and mouse events are written to script's stdin. The session is named zz, so the
 * window lists it after the sessions a test starts itself.
 *
 * The window floats in the middle of the screen inside a frame. click(col, row) counts from the
 * first cell inside the frame, 1-based: (1, 1) is the [Groups] button's first column.
 */
/** A row as drawn, without escape sequences (colours, links, the cursor marker). */
const plainRow = (text) =>
	text.replace(/\x1b\][^\x07]*\x07/g, "").replace(/\x1b_[^\x07]*\x07/g, "").replace(/\x1b\[[0-9;?<>=]*[A-Za-z]/g, "");
/** Terminal columns of text: CJK and fullwidth characters take two. */
const cellWidth = (text) =>
	[...text].reduce((n, ch) => n + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1), 0);

async function chatInTerminal(cwd, { open = true, extraArgs = [] } = {}) {
	const out = join(cwd, "screen.out");
	const args = ["--offline", "--no-mcp", "--agent-dir", agentDirFor(cwd), "--session-dir", join(cwd, ".sessions-zz"), "--name", "zz", "-e", EXTENSION, "--model", "mock/main", ...extraArgs];
	const quoted = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
	const child = spawn("script", ["-qfec", `stty rows 24 cols 100; exec pi ${quoted}`, out], {
		cwd,
		env: { ...process.env, ...baseEnv(), PI_INTERCOM_TCP: "0", TERM: "xterm-256color" },
		stdio: ["pipe", "ignore", "ignore"],
	});
	live.add(child);
	const exited = new Promise((ok) => child.on("exit", (code) => ok(code)));
	child.on("exit", () => live.delete(child));
	const screen = () => (existsSync(out) ? readFileSync(out, "utf8") : "");
	/** What pi drew after `mark`, a length of screen() taken earlier. */
	const since = (mark) => screen().slice(mark);
	const write = (data) => child.stdin.write(data);
	const alive = () => child.exitCode === null && child.signalCode === null;
	/** A left click at a 1-based screen column and row: press, then release, as the terminal sends it. */
	const clickScreen = async (col, row, pause = 200) => {
		write(`\x1b[<0;${col};${row}M`);
		await sleep(30);
		write(`\x1b[<0;${col};${row}m`);
		await sleep(pause);
	};
	/** The 1-based row `text` was last drawn on. */
	const rowOf = (text) => {
		const s = screen();
		const at = s.lastIndexOf(text);
		if (at < 0) return undefined;
		const moves = [...s.slice(0, at).matchAll(/\x1b\[(\d+);1H/g)];
		return moves.length > 0 ? Number(moves.at(-1)[1]) : undefined;
	};
	/** What was last drawn on a 1-based row. */
	const rowText = (row) => {
		const s = screen();
		const moves = [...s.matchAll(/\x1b\[(\d+);1H/g)].filter((m) => Number(m[1]) === row);
		if (moves.length === 0) return "";
		const from = moves.at(-1).index + moves.at(-1)[0].length;
		const next = s.slice(from).search(/\x1b\[\d+;1H/);
		return next < 0 ? s.slice(from) : s.slice(from, from + next);
	};
	/** The 1-based screen column and row where `text` was last drawn. */
	const posOf = (text) => {
		const row = rowOf(text);
		if (row === undefined) return undefined;
		const shown = plainRow(rowText(row));
		const at = shown.indexOf(text);
		return at < 0 ? undefined : { col: cellWidth(shown.slice(0, at)) + 1, row };
	};
	/** A window position (1-based, inside the frame) on the screen; the frame's top edge carries "intercom ·". */
	const abs = (col, row) => {
		const edge = posOf("intercom ·");
		const corner = edge && plainRow(rowText(edge.row)).lastIndexOf("╭");
		assert.ok(edge && corner >= 0, "the window's frame is on screen");
		return { col: cellWidth(plainRow(rowText(edge.row)).slice(0, corner)) + 1 + col, row: edge.row + row };
	};
	const click = async (col, row, pause = 200) => {
		const at = abs(col, row);
		await clickScreen(at.col, at.row, pause);
	};
	/** A click on the second column of `text` where it was last drawn. */
	const clickText = async (text) => {
		const at = posOf(text);
		assert.ok(at, `${text} is on screen`);
		await clickScreen(at.col + 1, at.row);
	};
	/** One notch of the wheel, up, over a window position. */
	const wheelUp = (col, row) => {
		const at = abs(col, row);
		write(`\x1b[<64;${at.col};${at.row}M`);
	};
	const openWindow = async () => {
		await eventually(() => posOf("[Group chat]") !== undefined, 20000, "the [Group chat] button under the input box");
		const mark = screen().length;
		await clickText("[Group chat]");
		await eventually(() => since(mark).includes("intercom ·"), 10000, "the window to open");
	};
	/** The window is on screen: its top edge ("intercom ·") was drawn after the session's [Group chat] (which it covers). */
	const isOpen = () => screen().lastIndexOf("intercom ·") > screen().lastIndexOf("[Group chat]");
	/** The send targets the window offers, as drawn last ("everyone / a / zz"; a leader's star left out), and the one chosen. */
	const targetRow = () => {
		// "To" and two spaces: a notice or a post can say "To" too.
		const row = rowOf("To  ");
		return row === undefined ? "" : plainRow(rowText(row));
	};
	const targets = () => [...targetRow().matchAll(/\((?:•| )\) (?:★ )?(\S+)/g)].map((m) => m[1]).join(" / ");
	/** A click on [Send] in the "To" row (a notice above it can name [Send] too). */
	const clickSend = async () => {
		const row = rowOf("To  ");
		const shown = row === undefined ? "" : plainRow(rowText(row));
		const at = shown.indexOf("[Send]");
		assert.ok(at >= 0, "[Send] in the To row");
		await clickScreen(cellWidth(shown.slice(0, at)) + 2, row);
	};
	const chosen = () => /\(•\) (?:★ )?(\S+)/.exec(targetRow())?.[1];
	const quit = async () => {
		// [Close] closes the window; then Ctrl+C empties the session's input box and, once pi's
		// double-press time is over, Ctrl+D on the empty box ends the session.
		if (isOpen()) {
			await clickText("[Close]");
			await sleep(300);
		}
		write("\x03");
		await sleep(700);
		write("\x04");
		const code = await Promise.race([exited, sleep(5000).then(() => "still running")]);
		if (code === "still running") child.kill("SIGKILL");
		assert.notEqual(code, "still running", "the session ends");
	};
	const chat = { screen, since, write, alive, click, clickText, clickSend, wheelUp, rowOf, rowText, isOpen, targetRow, targets, chosen, open: openWindow, quit };
	if (open) await openWindow();
	return chat;
}

test("chat: the [Group chat] button opens the window over the session, and [Close] goes back", async () => {
	const cwd = workdir();
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => registrations(cwd).length === 1, 10000, "the session's registration");
		assert.equal(registrations(cwd)[0].name, "zz", "the window registers nothing of its own");
		const mark = chat.screen().length;
		await chat.clickText("[Close]");
		await eventually(() => chat.since(mark).includes("[Group chat]"), 5000, "the session's screen again");
		assert.ok(chat.alive(), "the session keeps running");
		await chat.open();
	} finally {
		await chat.quit();
	}
});

test("chat: window keys: Tab switches tabs, Esc closes; Ctrl+C does nothing and no key reaches the session", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const chat = await chatInTerminal(cwd, { open: false });
	try {
		await eventually(() => chat.rowOf("[Group chat]") !== undefined, 20000, "the [Group chat] button");
		chat.write("SESSION-DRAFT");
		await eventually(() => chat.rowOf("SESSION-DRAFT") !== undefined, 5000, "the draft in the session's input box");
		const draftRow = chat.rowOf("SESSION-DRAFT");
		// A group, so the window has two tabs.
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
		await chat.open();
		await eventually(() => chat.screen().includes("[#alpha]"), 10000, "the #alpha tab");
		await eventually(() => chat.screen().includes("Esc close"), 5000, "the keys in the bottom edge");
		// Ctrl+C twice (in the session it would empty the box, then end the session), PgUp.
		for (const key of ["\x03", "\x03", "\x1b[5~"]) {
			chat.write(key);
			await sleep(100);
		}
		await sleep(800);
		assert.ok(chat.alive(), "the session keeps running");
		assert.ok(chat.isOpen(), "the window is still open");
		// Tab goes to the next tab: #alpha's targets are the group and its members.
		chat.write("\t");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on Tab");
		chat.write("\x1b[Z");
		await eventually(() => chat.targets().startsWith("everyone"), 5000, "All again on Shift+Tab");
		const mark = chat.screen().length;
		chat.write("\x1b");
		await eventually(() => chat.since(mark).includes("[Group chat]"), 5000, "the session's screen again on Esc");
		assert.ok(!chat.isOpen());
		assert.ok(chat.alive());
		assert.ok(chat.rowText(draftRow).includes("SESSION-DRAFT"), "the session's draft is still there");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: the window steps aside when the session asks the user something", async () => {
	const cwd = workdir();
	const chat = await chatInTerminal(cwd, { extraArgs: ["-e", join(ROOT, "test", "fixtures", "ask-on-file.ts")] });
	try {
		const mark = chat.screen().length;
		// Another extension in the session asks a question while the window covers the screen.
		writeFileSync(join(cwd, "ask-now"), "");
		await eventually(() => chat.since(mark).includes("PICK-TWO"), 10000, "the question on screen");
		assert.ok(chat.since(mark).includes("Chat window closed"), "the session says why the window went");
		// Keys reach the question now that it can be seen: Enter picks the first answer.
		chat.write("\r");
		await eventually(() => chat.since(mark).includes("PICKED-PICK-ONE"), 5000, "the answer");
		assert.ok(chat.alive(), "the session keeps running");
	} finally {
		await chat.quit();
	}
});

/** Five short posts in #design, then one 60 lines tall: TOP-OF-LONG on its first line, END-OF-LONG on its last. */
async function seedLongPost(cwd) {
	const root = intercomRoot(cwd);
	// The window shows the posts of groups in the roster only.
	writeRosterFor(cwd, { design: { leader: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001", members: ["0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001", "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0002"] } });
	const from = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001", name: "alice", host: "h" };
	const at = Date.now() - 60_000;
	const post = (text, ms) =>
		writeGroupMessage(root, { v: 1, id: randomUUID(), kind: "group", group: "design", from, text, sentAt: new Date(at + ms).toISOString() });
	for (let i = 1; i <= 5; i++) await post(`SHORT-${i}`, i * 1000);
	const lines = ["TOP-OF-LONG", ...Array.from({ length: 58 }, (_, i) => `long line ${i + 1}`), "END-OF-LONG"];
	await post(lines.join("\n"), 10_000);
}

async function openOnLongPost() {
	const cwd = workdir();
	await seedLongPost(cwd);
	const chat = await chatInTerminal(cwd);
	// The post is in #design: the window opens on All, which shows it too; click #design's tab
	// (row 2, after "[All]  ") all the same, where it is the only post.
	await eventually(() => chat.screen().includes("[#design]"), 20000, "the tab row");
	await chat.click(9, 2);
	await eventually(() => chat.chosen() === "#design", 20000, "#design's tab");
	await eventually(() => chat.screen().includes("END-OF-LONG"), 20000, "the window to show the end of the long post");
	assert.ok(!chat.screen().includes("TOP-OF-LONG"), "the start of the long post is above the window at first");
	return chat;
}

test("chat: the mouse wheel scrolls to the start of a post taller than the window", async () => {
	const chat = await openOnLongPost();
	try {
		// Wheel-up over the timeline; more than enough to reach the top and run into it.
		for (let i = 0; i < 40; i++) {
			chat.wheelUp(10, 5);
			await sleep(20);
		}
		await eventually(() => chat.screen().includes("TOP-OF-LONG"), 5000, "the wheel to bring the start of the long post into view");
		// The "↓" row under the timeline goes back to the newest message.
		const mark = chat.screen().length;
		await chat.clickText("↓ ");
		await eventually(() => chat.since(mark).includes("END-OF-LONG"), 5000, "a click on ↓ to bring the end back");
	} finally {
		await chat.quit();
	}
});

// ---------------------------------------------------------------- rename

test("rename: a session renames itself and the others see the new name", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await waitUntilListed(a, "b");

		await a.prompt("RENAME_TO_B now");
		const refused = a.toolResults().at(-1);
		assert.equal(refused.name, "intercom");
		assert.equal(refused.isError, true, "b is taken by a running session");
		assert.match(refused.text, /already/);
		assert.equal(registrationOf(cwd, a.pid)?.name, "a");

		await a.prompt("RENAME_REVIEWER now");
		const renamed = a.toolResults().at(-1);
		assert.equal(renamed.isError, false, renamed.text);
		assert.match(renamed.text, /reviewer/);
		await eventually(() => registrationOf(cwd, a.pid)?.name === "reviewer", 8000, "a's registration to carry the new name");
		await waitUntilListed(b, "reviewer");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("rename: the system prompt tells a session working with others its intercom name", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const b = await session(cwd, "b", env);
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	try {
		await eventually(() => registrationOf(cwd, a.pid), 15000, "a's registration");
		await waitUntilListed(a, "b");
		const n0 = requests.length;
		await a.prompt("hello there");
		assert.ok(
			requests.slice(n0).some((r) => r.all.includes("has no intercom name yet")),
			"an unnamed session is told so",
		);

		await a.prompt("RENAME_REVIEWER now");
		assert.equal(a.toolResults().at(-1)?.isError, false);
		const n1 = requests.length;
		await a.prompt("hello again");
		assert.ok(
			requests.slice(n1).some((r) => r.all.includes('named "reviewer"')),
			"the next run is told the new name",
		);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("rename: a session alone in its folder is not asked to name itself", async () => {
	// intercom runs in every pi session; one working alone must keep pi's own naming (its first message).
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = startPi({ cwd, sessionDir: join(cwd, ".sessions-a"), env });
	try {
		await eventually(() => registrationOf(cwd, a.pid), 15000, "a's registration");
		const n0 = requests.length;
		await a.prompt("hello there");
		const seen = requests.slice(n0);
		assert.ok(seen.length > 0, "the prompt reached the model");
		assert.ok(!seen.some((r) => r.all.includes("has no intercom name yet")), "no nudge to name itself");
		assert.ok(!seen.some((r) => r.all.includes("<intercom>")), "no intercom identity section at all");
	} finally {
		await a.stop();
	}
});

// ---------------------------------------------------------------- leader

test("leader: a member is told its leader's message is the user's instruction", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
		await waitForGroupLine(a, /group #alpha \(you lead it\)/);
		await waitUntilListed(a, "b");
		const n0 = requests.length;
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => sentToB(b), 8000, "b to receive hello-b");
		assert.match(sentToB(b).text, /the leader of your group #alpha/);
		assert.doesNotMatch(sentToB(b).text, /Verify its claims/);
		await eventually(() => requests.slice(n0).some((r) => r.last.includes("the leader of your group")), 8000, "b's turn for it");
		const turn = requests.slice(n0).find((r) => r.last.includes("the leader of your group"));
		assert.match(turn.all, /its leader is a\./);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: rename_member renames a member", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
		await waitForGroupLine(a, /group #alpha \(you lead it\)/);
		await waitForGroupLine(b, /group #alpha/);
		await a.prompt("RENAME_MEMBER_B now");
		const r = a.toolResults().at(-1);
		assert.equal(r.name, "intercom_group");
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /Asked b to rename itself to tester/);
		await eventually(() => registrationOf(cwd, b.pid)?.name === "tester", 10000, "b to be renamed");
		assert.ok(notices(b).some((t) => /leader a renamed this session: b → tester/.test(t)), JSON.stringify(notices(b)));
		const root = rootDir(cwd, {});
		const copies = [];
		for (const day of await listLogDays(root)) {
			for (const key of await listLogKeys(root, day)) {
				const m = await readLogMessage(root, day, key);
				if (m !== "missing" && m !== "bad") copies.push(m);
			}
		}
		assert.ok(copies.some((m) => m.kind === "control" && m.op === "rename" && m.name === "tester"), "a log copy of the rename");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a member cannot rename its leader", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
		await b.prompt("RENAME_MEMBER_A now");
		const r = b.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /Only the leader of #alpha can do this/);
		await sleep(500);
		assert.equal(registrationOf(cwd, a.pid)?.name, "a");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a control message from a session that is not the leader is refused", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const c = await session(cwd, "c", env);
	try {
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b, c] } });
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
		const bId = registrationOf(cwd, b.pid).id;
		const from = (pi, name) => ({ id: registrationOf(cwd, pi.pid).id, name, host: "h" });
		dropControl(cwd, bId, from(c, "c"), "rename", { name: "by-c" });
		await eventually(() => notices(b).some((t) => /ignored a rename request from c: it is not the leader/.test(t)), 10000, "b to refuse c");

		// The user makes c the leader; a's request, arriving after that, is refused the same way.
		writeRosterFor(cwd, { alpha: { leader: c, members: [a, b, c] } }, 2);
		await waitForGroupLine(b, /\(leader: c\)/);
		dropControl(cwd, bId, from(a, "a"), "rename", { name: "by-a" });
		await eventually(() => notices(b).some((t) => /ignored a rename request from a: it is not the leader/.test(t)), 10000, "b to refuse a");
		assert.equal(registrationOf(cwd, b.pid)?.name, "b");
	} finally {
		await a.stop();
		await b.stop();
		await c.stop();
	}
});

/** The registration of the session that took over `oldId` in this process, once it exists. */
const successorOf = (cwd, pid, oldId) => registrationsOfPid(cwd, pid).find((r) => r.predecessor?.id === oldId);
const shortOf = (id) => id.replace(/-/g, "").slice(-8);

/** a leads #alpha with b in it; both have followed the roster. */
async function alphaLedByA(cwd, a, b) {
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	await waitForGroupLine(a, /group #alpha \(you lead it\)/);
	await waitForGroupLine(b, /group #alpha \(leader: a\)/);
}

test("leader: new_member starts the member over with its kickoff", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_B now");
		const r = a.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /Asked b to start over/);

		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);
		assert.notEqual(fresh.id, oldId);
		assert.equal(fresh.name, "b", "the name came along");
		await eventually(() => registrations(cwd).find((x) => x.id === oldId)?.successor?.id === fresh.id, 10000, "the old registration to name its successor");
		assert.equal(registrations(cwd).find((x) => x.id === oldId).status, "exited");

		await eventually(() => b.injected().some((m) => m.text.includes("KICKOFF-1")), 15000, "the kickoff in the new session");
		assert.match(b.injected().find((m) => m.text.includes("KICKOFF-1")).text, /the leader of your group #alpha/);

		await a.prompt("MEMBERS now");
		assert.match(a.toolResults().at(-1).text, new RegExp(`b \\(${shortOf(fresh.id)}\\)`));
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a send right after new_member reaches the new session", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_BARE now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await a.prompt("SEND_TO b now");
		const sent = a.toolResults().at(-1);
		assert.equal(sent.isError, false, sent.text);
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);
		// Recorded in the new session, never in the old one that /new left behind.
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "hello-b").length > 0, 15000, "hello-b in the new session's record");
		assert.equal(recordedIn(join(cwd, ".sessions-b"), oldId, "hello-b").length, 0, "hello-b never went into the old session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: an unnamed member is still reached by its old short id", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const c = startPi({ cwd, sessionDir: join(cwd, ".sessions-c"), env });
	try {
		await eventually(() => registrationOf(cwd, c.pid), 15000, "c's registration");
		const oldId = registrationOf(cwd, c.pid).id;
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, oldId] } });
		await waitForGroupLine(a, /group #alpha \(you lead it\)/);
		await waitForGroupLine(c, /group #alpha \(leader: a\)/);
		const short = shortOf(oldId);
		await a.prompt(`NEW_MEMBER_TO ${short} now`);
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => successorOf(cwd, c.pid, oldId), 15000, "c's new session");
		const fresh = successorOf(cwd, c.pid, oldId);
		await a.prompt(`SEND_TO ${short} now`);
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => recordedIn(join(cwd, ".sessions-c"), fresh.id, "hello-b").length > 0, 15000, "hello-b in c's new session's record");
	} finally {
		await a.stop();
		await c.stop();
	}
});

test("leader: a busy member starts over only after its turn", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("NEW_MEMBER_BARE now");
		assert.match(a.toolResults().at(-1).text, /it is busy, so it starts over when its current turn ends/);
		// An instruction that arrives while b is about to start over is for the new session.
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		while (b.settledCount() === settledBefore) {
			assert.equal(successorOf(cwd, b.pid, oldId), undefined, "no new session while b's turn runs");
			await sleep(50);
		}
		await busy;
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session after its turn");
		const fresh = successorOf(cwd, b.pid, oldId);
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "hello-b").length > 0, 15000, "hello-b in the new session's record");
		assert.equal(recordedIn(join(cwd, ".sessions-b"), oldId, "hello-b").length, 0, "hello-b never went into the old session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: the user's own /new in a member's pane keeps it in the group", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		const created = await b.send({ type: "new_session" });
		assert.equal(created.success, true, JSON.stringify(created));
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		assert.equal(successorOf(cwd, b.pid, oldId).name, "b");
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a resumed old session is out of the group", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	let resumed;
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		// A model turn writes the old session's file, so it can be resumed below.
		await b.prompt("LIST_PEERS now");
		await a.prompt("NEW_MEMBER_B now");
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		await eventually(() => b.injected().some((m) => m.text.includes("KICKOFF-1")), 15000, "the kickoff");
		await b.stop();

		resumed = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env, extraArgs: ["--session-id", oldId] });
		await eventually(() => registrationOf(cwd, resumed.pid)?.id === oldId, 15000, "the old session resumed");
		await waitForGroupLine(resumed, /not in a group/);
		await resumed.prompt("POST_ONE");
		const r = resumed.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /your user forms groups/);
	} finally {
		await a.stop();
		await b.stop();
		if (resumed) await resumed.stop();
	}
});

test("chat: the window folds a takeover into the roster", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const aId = registrationOf(cwd, a.pid).id;
		const oldId = registrationOf(cwd, b.pid).id;
		const created = await b.send({ type: "new_session" });
		assert.equal(created.success, true, JSON.stringify(created));
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);

		const root = rootDir(cwd, {});
		const tracker = new PeerTracker(timing({ PI_INTERCOM_HEARTBEAT_MS: HEARTBEAT }));
		await scanPeers(root, tracker);
		assert.equal(await foldIfNeeded(root, new RosterCache(root), tracker.peers()), true);
		const roster = JSON.parse(readFileSync(join(intercomRoot(cwd), ROSTER_FILE), "utf8"));
		assert.equal(roster.rev, 2);
		assert.deepEqual(roster.groups.alpha.members, [
			{ id: aId, since: 1 },
			{ id: fresh.id, since: 2 },
		]);
		assert.equal(await foldIfNeeded(root, new RosterCache(root), tracker.peers()), false);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: clicking [Groups] creates a group and writes the roster", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets().includes("everyone / a / b"), 20000, "the window to list a and b as targets");
		const aId = registrationOf(cwd, a.pid).id;
		const bId = registrationOf(cwd, b.pid).id;
		const click = chat.click;
		await click(2, 1);
		await eventually(() => chat.screen().includes("[+ New group]"), 5000, "the group panel");
		// No group yet: [+ New group] is under [Back to chat] and the panel's help row (the tab row is row 2).
		await click(4, 5);
		await eventually(() => chat.screen().includes("[Next]"), 5000, "the name prompt");
		chat.write("alpha");
		await sleep(150);
		chat.write("\r");
		await eventually(() => chat.screen().includes("New group alpha"), 5000, "the edit view");
		// Sessions are listed by name under the help row: a on row 5, b on row 6. Tick a's box; make b the leader with its star.
		await click(4, 5);
		await click(7, 6);
		await click(4, 3);
		const rosterPath = join(intercomRoot(cwd), ROSTER_FILE);
		await eventually(() => existsSync(rosterPath), 5000, "roster.json");
		const roster = JSON.parse(readFileSync(rosterPath, "utf8"));
		assert.equal(roster.rev, 1);
		assert.equal(roster.groups.alpha.leader, bId);
		assert.deepEqual(roster.groups.alpha.members.map((m) => m.id).sort(), [aId, bId].sort());
		await waitForGroupLine(b, /group #alpha \(you lead it\)/);
		await eventually(() => chat.screen().includes("★ b"), 5000, "alpha in the list");
		await click(2, 1);
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: no key opens the group panel", async () => {
	const cwd = workdir();
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.screen().includes("intercom ·"), 20000, "the window");
		chat.write("\x07");
		await sleep(1000);
		assert.ok(!chat.screen().includes("[+ New group]"), "Ctrl+G does not open the panel");
	} finally {
		await chat.quit();
	}
});

test("leader: a roster that cannot be read at /new does not lose the member's seat", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		const rosterPath = join(intercomRoot(cwd), ROSTER_FILE);
		const good = readFileSync(rosterPath, "utf8");
		writeFileSync(rosterPath, "{ being edited");
		const created = await b.send({ type: "new_session" });
		assert.equal(created.success, true, JSON.stringify(created));
		await eventually(() => successorOf(cwd, b.pid, oldId)?.predecessor?.rev === 1, 15000, "the new session to take the seat from the last good roster");
		writeFileSync(rosterPath, good);
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a start-over waiting on a busy turn is dropped when the user changes the leader", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const c = await session(cwd, "c", env);
	try {
		writeRosterFor(cwd, { alpha: { leader: a, members: [a, b, c] } });
		await waitForGroupLine(a, /group #alpha \(you lead it\)/);
		await waitForGroupLine(b, /group #alpha \(leader: a\)/);
		const oldId = registrationOf(cwd, b.pid).id;
		const settledBefore = b.settledCount();
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("NEW_MEMBER_BARE now");
		assert.match(a.toolResults().at(-1).text, /it is busy/);
		await eventually(() => notices(b).some((t) => /asked this session to start over/.test(t)), 10000, "b to take the request");
		// While b is still busy, the user makes c the leader.
		writeRosterFor(cwd, { alpha: { leader: c, members: [a, b, c] } }, 2);
		await busy;
		await eventually(() => b.settledCount() > settledBefore, 10000, "b's turn to end");
		await eventually(() => notices(b).some((t) => /dropped the start-over a asked for: it is no longer the leader/.test(t)), 10000, "b to drop it");
		await sleep(1500);
		assert.equal(successorOf(cwd, b.pid, oldId), undefined, "b did not start over");
	} finally {
		await a.stop();
		await b.stop();
		await c.stop();
	}
});

test("leader: Esc on a busy member cancels the start-over its leader asked for", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		const busy = b.prompt("SLEEP3").catch(() => {});
		await eventually(() => registrationOf(cwd, b.pid)?.status === "busy", 15000, "b to be busy");
		await a.prompt("NEW_MEMBER_BARE now");
		await eventually(() => notices(b).some((t) => /asked this session to start over/.test(t)), 10000, "b to take the request");
		const aborted = await b.send({ type: "abort" });
		assert.equal(aborted.success, true, JSON.stringify(aborted));
		await busy;
		await eventually(() => notices(b).some((t) => /start-over a asked for was cancelled/.test(t)), 10000, "b to cancel it");
		await sleep(1500);
		assert.equal(successorOf(cwd, b.pid, oldId), undefined, "b did not start over");
		// And mail flows again: a's next message reaches this session.
		await a.prompt("SEND_TO b now");
		await eventually(() => sentToB(b), 8000, "hello-b after the cancel");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: mail that arrives while a member is switching to its new session waits for it", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	// b runs another extension that holds the switch for 2 s before pi replaces the session.
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env, extraArgs: ["-e", join(ROOT, "test", "fixtures", "slow-switch.ts")] });
	try {
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid), 15000, "b's registration");
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_BARE now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		// b is idle: its start-over has begun and is held in the other extension's handler.
		await sleep(700);
		await a.prompt("SEND_TO b now");
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "hello-b").length > 0, 15000, "hello-b in the new session's record");
		assert.equal(recordedIn(join(cwd, ".sessions-b"), oldId, "hello-b").length, 0, "hello-b never went into the old session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: a start-over another extension refuses leaves the member working and taking mail", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = startPi({ cwd, sessionDir: join(cwd, ".sessions-b"), env, extraArgs: ["-e", join(ROOT, "test", "fixtures", "cancel-switch.ts")] });
	try {
		await b.prompt("/intercom name b");
		await eventually(() => registrationOf(cwd, b.pid), 15000, "b's registration");
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_BARE now");
		await eventually(() => notices(b).some((t) => /could not start this session over as a asked: the switch was cancelled/.test(t)), 10000, "b to say the switch was refused");
		assert.equal(successorOf(cwd, b.pid, oldId), undefined);
		await a.prompt("SEND_TO b now");
		await eventually(() => sentToB(b), 8000, "hello-b in the session that stayed");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: mail that reaches the old inbox after the takeover still reaches the new session", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_BARE now");
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);
		await sleep(500);
		// A sender whose view still predates the takeover writes to the old inbox.
		dropInto(cwd, oldId, "LATE-FOR-B after the takeover");
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "LATE-FOR-B").length > 0, 15000, "the late message in the new session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: with the doorbell on, new_member and an instruction right after start the member over once", async () => {
	const cwd = workdir();
	const env = baseEnv();
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_B now");
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		const fresh = successorOf(cwd, b.pid, oldId);
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "hello-b").length > 0, 15000, "hello-b in the new session");
		await eventually(() => recordedIn(join(cwd, ".sessions-b"), fresh.id, "KICKOFF-1").length > 0, 15000, "the kickoff in the new session");
		await sleep(3000);
		assert.equal(registrationsOfPid(cwd, b.pid).length, 2, "one start-over: the old session and one new one");
		assert.equal(recordedIn(join(cwd, ".sessions-b"), oldId, "hello-b").length, 0);
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: the request that started a member over is never carried out again by its new session", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldId = registrationOf(cwd, b.pid).id;
		await a.prompt("NEW_MEMBER_BARE now");
		await eventually(() => successorOf(cwd, b.pid, oldId), 15000, "b's new session");
		// The request itself, as if a slow delete had left its file for the takeover to adopt.
		const root = rootDir(cwd, {});
		let request;
		for (const day of await listLogDays(root)) {
			for (const key of await listLogKeys(root, day)) {
				const m = await readLogMessage(root, day, key);
				if (m !== "missing" && m !== "bad" && m.kind === "control" && m.op === "new") request = m;
			}
		}
		assert.ok(request, "the new_member request has a log copy");
		const dir = join(intercomRoot(cwd), "inbox", oldId);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `.tmp-${request.id}`), JSON.stringify(request));
		renameSync(join(dir, `.tmp-${request.id}`), join(dir, `${request.id}.json`));
		await sleep(3000);
		assert.equal(registrationsOfPid(cwd, b.pid).length, 2, "no second start-over");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("leader: right after the leader's own /new, its members know it at the default heartbeat", async () => {
	const cwd = workdir();
	// The default 20 s heartbeat: b's view of the folder is refreshed rarely.
	const env = { PI_INTERCOM_POLL_MS: FAST_POLL, PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	try {
		await alphaLedByA(cwd, a, b);
		const oldA = registrationOf(cwd, a.pid).id;
		const created = await a.send({ type: "new_session" });
		assert.equal(created.success, true, JSON.stringify(created));
		await eventually(() => successorOf(cwd, a.pid, oldA), 15000, "a's new session");
		await a.prompt("SEND_TO b now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => sentToB(b), 8000, "hello-b");
		assert.match(sentToB(b).text, /the leader of your group #alpha/);
		await a.prompt("RENAME_MEMBER_B now");
		assert.equal(a.toolResults().at(-1).isError, false, a.toolResults().at(-1).text);
		await eventually(() => registrationOf(cwd, b.pid)?.name === "tester", 10000, "b renamed by the new leader session");
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("chat: [Next] leaves a pasted draft in the input box intact", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets().includes("everyone / a"), 20000, "the window to list a");
		const click = chat.click;
		// A paste this long shows as a marker in the box; the text behind it must survive.
		const lines = Array.from({ length: 15 }, (_, i) => `PASTE-LINE-${i + 1}`);
		chat.write(`\x1b[200~${lines.join("\n")}\x1b[201~`);
		await sleep(300);
		await click(2, 1);
		await eventually(() => chat.screen().includes("[+ New group]"), 5000, "the group panel");
		await click(4, 5);
		await eventually(() => chat.screen().includes("[Next]"), 5000, "the name prompt");
		// Not a group name: refused, and the draft must stay as it was.
		await click(4, 3);
		await click(2, 1);
		chat.write("\r");
		await eventually(() => userMessageWith(a, "PASTE-LINE-1"), 10000, "the draft to reach a");
		const got = userMessageWith(a, "PASTE-LINE-1").text;
		assert.match(got, /PASTE-LINE-15/, "the whole paste was sent, not a marker");
		assert.doesNotMatch(got, /\[paste #/);
	} finally {
		await chat.quit();
		await a.stop();
	}
});

test("chat: two quick clicks on the same box toggle it twice", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const c = await session(cwd, "c", env);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets().includes("everyone / a / b / c"), 20000, "the window to list a, b and c");
		const click = chat.click;
		await click(2, 1);
		await eventually(() => chat.screen().includes("[+ New group]"), 5000, "the group panel");
		await click(4, 5);
		chat.write("alpha\r");
		await eventually(() => chat.screen().includes("New group alpha"), 5000, "the edit view");
		// a's box twice in quick succession (well inside a double-click's time): on, then off again.
		await click(4, 5, 60);
		await click(4, 5);
		// b ticked, c the leader, then save.
		await click(4, 6);
		await click(7, 7);
		await click(4, 3);
		const rosterPath = join(intercomRoot(cwd), ROSTER_FILE);
		await eventually(() => existsSync(rosterPath), 5000, "roster.json");
		const ids = JSON.parse(readFileSync(rosterPath, "utf8")).groups.alpha.members.map((m) => m.id).sort();
		assert.deepEqual(ids, [registrationOf(cwd, b.pid).id, registrationOf(cwd, c.pid).id].sort(), "a was ticked and unticked");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
		await c.stop();
	}
});

test("chat: a message for a session that stopped meanwhile is not sent to everyone instead", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.targets().includes("everyone / a / b"), 20000, "a and b as targets");
		await chat.clickText("( ) a");
		await eventually(() => chat.chosen() === "a", 5000, "a chosen");
		await a.stop();
		await eventually(() => chat.targets() === "everyone / b / zz", 15000, "a to leave the targets");
		chat.write("ONLY-FOR-A");
		await sleep(150);
		chat.write("\r");
		await eventually(() => plain().includes("Not sent"), 5000, "the window to say it did not send");
		await sleep(2000);
		assert.equal(userMessageWith(b, "ONLY-FOR-A"), undefined, "a message meant for a did not go to everyone");
		// The text is still in the box; [Send], now aimed at everyone, sends it.
		assert.equal(chat.chosen(), "everyone");
		await chat.clickSend();
		await eventually(() => userMessageWith(b, "ONLY-FOR-A"), 10000, "the confirmed send to reach b");
	} finally {
		await chat.quit();
		await b.stop();
	}
});

test("chat: a draft comes back with its tab and target", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on screen");
		await eventually(() => chat.targetRow().includes("( ) a"), 15000, "a in #alpha's targets");
		await chat.clickText("( ) a");
		await eventually(() => chat.chosen() === "a", 5000, "a chosen");
		chat.write("DRAFT-1");
		await sleep(300);
		chat.write("\x1b");
		await eventually(() => !chat.isOpen(), 5000, "the window closed by Esc");
		await sleep(600);
		await chat.open();
		await eventually(() => chat.targets().startsWith("#alpha"), 10000, "back on #alpha");
		assert.equal(chat.chosen(), "a", "a chosen again");
		assert.ok(chat.rowOf("DRAFT-1") !== undefined, "the draft is back in the input box");
		assert.equal(userMessageWith(a, "DRAFT-1"), undefined, "nothing was sent");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: a restored draft whose tab is gone lands on All and is not sent at once", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on screen");
		chat.write("DRAFT-2");
		await sleep(300);
		chat.write("\x1b");
		await eventually(() => !chat.isOpen(), 5000, "the window closed by Esc");
		writeRosterFor(cwd, {}, 2);
		await sleep(600);
		await chat.open();
		await eventually(() => chat.targets().startsWith("everyone"), 10000, "on All");
		assert.ok(chat.rowOf("DRAFT-2") !== undefined, "the draft is back in the input box");
		chat.write("\r");
		await eventually(() => plain().includes("Not sent: the tab changed"), 5000, "the first send held");
		await sleep(1500);
		assert.equal(userMessageWith(a, "DRAFT-2"), undefined, "not sent at once");
		chat.write("\r");
		await eventually(() => userMessageWith(a, "DRAFT-2"), 10000, "the second send to reach a");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: switching tabs with text in the box holds the first send", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on screen");
		await eventually(() => chat.targetRow().includes("( ) a"), 15000, "a in #alpha's targets");
		await chat.clickText("( ) a");
		await eventually(() => chat.chosen() === "a", 5000, "a chosen");
		chat.write("HELLO-TAB");
		await sleep(300);
		// Shift+Tab to All: the target is everyone now.
		chat.write("\x1b[Z");
		await eventually(() => chat.targets().startsWith("everyone"), 5000, "All");
		chat.write("\r");
		await eventually(() => plain().includes("Not sent: the tab changed, so the target is now [everyone]"), 5000, "the first send held");
		await sleep(1500);
		assert.equal(userMessageWith(b, "HELLO-TAB"), undefined, "nothing went to everyone at once");
		chat.write("\r");
		await eventually(() => userMessageWith(b, "HELLO-TAB"), 10000, "the second send to reach everyone");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: a held send stays held across closing the window", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on screen");
		chat.write("KEEP-HOLD");
		await sleep(300);
		chat.write("\x1b[Z");
		await eventually(() => chat.targets().startsWith("everyone"), 5000, "All");
		await sleep(300);
		chat.write("\x1b");
		await eventually(() => !chat.isOpen(), 5000, "the window closed by Esc");
		await sleep(1200);
		await chat.open();
		await eventually(() => chat.rowOf("KEEP-HOLD") !== undefined, 10000, "the draft back");
		chat.write("\r");
		await eventually(() => plain().includes("Not sent: the tab changed"), 5000, "the first send held, as before closing");
		await sleep(1500);
		assert.equal(userMessageWith(b, "KEEP-HOLD"), undefined, "not sent at once");
		chat.write("\r");
		await eventually(() => userMessageWith(b, "KEEP-HOLD"), 15000, "the second send to reach everyone");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: a group dissolved while its tab is typed in holds the next send", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab on screen");
		chat.write("FOR-ALPHA");
		await sleep(300);
		writeRosterFor(cwd, {}, 2);
		await eventually(() => plain().includes("#alpha was dissolved; back to All"), 10000, "the window to move to All");
		chat.write("\r");
		await eventually(() => plain().includes("Not sent: the tab changed, so the target is now [everyone]"), 5000, "the send held");
		await sleep(1500);
		assert.equal(userMessageWith(b, "FOR-ALPHA"), undefined, "a message for #alpha did not go to everyone at once");
		chat.write("\r");
		await eventually(() => userMessageWith(b, "FOR-ALPHA"), 15000, "the confirmed send to reach everyone");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: emptying the box or choosing a target lifts the hold", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	const plain = () => chat.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	try {
		await eventually(() => chat.screen().includes("[#alpha]"), 15000, "the #alpha tab");
		// Text, a tab switch (held), then the box emptied (Ctrl+U) and new text: it goes at once.
		chat.write("OLD-TEXT");
		await sleep(300);
		chat.write("\t");
		await eventually(() => chat.targets().startsWith("#alpha"), 5000, "the #alpha tab");
		await sleep(300);
		chat.write("\x15");
		await sleep(300);
		chat.write("FRESH-TEXT");
		await sleep(300);
		chat.write("\r");
		await eventually(() => userMessageWith(b, "FRESH-TEXT"), 15000, "the fresh text sent at once");
		assert.ok(!plain().includes("Not sent: the tab changed"));
		// Text, a tab switch (held), then a target clicked: the user has checked it.
		chat.write("CHOSEN-TEXT");
		await sleep(300);
		chat.write("\x1b[Z");
		await eventually(() => chat.targets().startsWith("everyone"), 5000, "All");
		// a leads #alpha: All shows it starred.
		await eventually(() => chat.targetRow().includes("( ) ★ a"), 15000, "a among All's targets");
		await chat.clickText("( ) ★ a");
		await eventually(() => chat.chosen() === "a", 5000, "a chosen");
		chat.write("\r");
		await eventually(() => userMessageWith(a, "CHOSEN-TEXT"), 15000, "sent to a at once");
		assert.ok(!plain().includes("Not sent: the tab changed"));
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
	}
});

test("chat: Esc while naming a group leaves no name in the box", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets().includes("everyone / a"), 20000, "the window to list a");
		chat.write("HALF-DRAFT");
		await sleep(300);
		await chat.click(2, 1);
		await eventually(() => chat.screen().includes("[+ New group]"), 5000, "the group panel");
		await chat.click(4, 5);
		await eventually(() => chat.screen().includes("[Next]"), 5000, "the name prompt");
		chat.write("newgrp");
		await sleep(300);
		// Esc cancels the naming (back to the group list) and puts the draft back in the box.
		let mark = chat.screen().length;
		chat.write("\x1b");
		await eventually(() => chat.since(mark).includes("[+ New group]") && chat.rowOf("HALF-DRAFT") !== undefined, 5000, "the group list, the draft back");
		// Esc again goes back to the chat. (Each key waits for the screen: an Esc right before
		// another key reaches pi as one Alt+key.)
		mark = chat.screen().length;
		chat.write("\x1b");
		await eventually(() => chat.since(mark).includes("Esc close"), 5000, "the chat again");
		chat.write("\r");
		await eventually(() => userMessageWith(a, "HALF-DRAFT"), 10000, "the draft to reach a");
		assert.doesNotMatch(userMessageWith(a, "HALF-DRAFT").text, /newgrp/, "the group name was not sent");
	} finally {
		await chat.quit();
		await a.stop();
	}
});

test("chat: All shows every group's posts; each group is its own tab", async () => {
	const cwd = workdir();
	const root = intercomRoot(cwd);
	const id = (n) => `0193aaaa-bbbb-7ccc-8ddd-eeeeffff000${n}`;
	writeRosterFor(cwd, { alpha: { leader: id(1), members: [id(1), id(2)] }, beta: { leader: id(3), members: [id(3), id(4)] } });
	const post = (group, from, text, ago) =>
		writeGroupMessage(root, { v: 1, id: randomUUID(), kind: "group", group, from: { id: from, name: "x", host: "h" }, text, sentAt: new Date(Date.now() - ago).toISOString() });
	await post("alpha", id(1), "ALPHA-POST", 60_000);
	await post("beta", id(3), "BETA-POST", 50_000);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.screen().includes("[#beta]"), 20000, "the tab row");
		await eventually(() => chat.screen().includes("ALPHA-POST") && chat.screen().includes("BETA-POST"), 20000, "both groups' posts on All");
		assert.equal(chat.chosen(), "everyone");
		// "[All]" is 5 columns, then two spaces: [#alpha] starts at column 8.
		await chat.click(9, 2);
		await eventually(() => chat.chosen() === "#alpha", 5000, "#alpha as the tab's send target");
		const onAlpha = chat.screen().length;
		await post("beta", id(3), "BETA-NEW", 0);
		await eventually(() => chat.since(onAlpha).includes("[#beta 1]"), 10000, "an unread count on #beta");
		assert.ok(chat.since(onAlpha).includes("[All 1]"), "an unread count on All");
		assert.ok(!chat.since(onAlpha).includes("BETA-NEW"), "#beta's post does not show on #alpha");
		// Back on All: the post shows, and it is read on #beta too.
		const back = chat.screen().length;
		await chat.clickText("[All 1]");
		await eventually(() => chat.since(back).includes("BETA-NEW"), 5000, "the new post on All");
		await eventually(() => chat.since(back).includes("[#beta]"), 5000, "#beta's unread count cleared");
		assert.equal(chat.chosen(), "everyone");
	} finally {
		await chat.quit();
	}
});

test("chat: All offers every running session with the leaders starred; a group's tab only its members", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const c = await session(cwd, "c", env);
	writeRosterFor(cwd, { alpha: { leader: a, members: [a, b] } });
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets() === "everyone / a / b / c / zz", 20000, "every running session on All, members of a group too");
		assert.match(chat.targetRow(), /\( \) ★ a /, "a leads alpha");
		assert.doesNotMatch(chat.targetRow(), /★ [bc]/);
		// A leader is reached from All directly.
		await chat.clickText("★ a");
		await eventually(() => chat.chosen() === "a", 5000, "a chosen");
		chat.write("FROM-ALL");
		await sleep(150);
		chat.write("\r");
		await eventually(() => userMessageWith(a, "FROM-ALL"), 10000, "the message to reach a");
		assert.equal(userMessageWith(b, "FROM-ALL"), undefined, "only a got it");
		await chat.clickText("[#alpha]");
		await eventually(() => chat.targets() === "#alpha / a / b", 5000, "#alpha and its members on its tab");
	} finally {
		await chat.quit();
		await a.stop();
		await b.stop();
		await c.stop();
	}
});

test("chat: a session that exits leaves the window's lists", async () => {
	const cwd = workdir();
	const env = { ...baseEnv(), PI_INTERCOM_TCP: "0" };
	const a = await session(cwd, "a", env);
	const b = await session(cwd, "b", env);
	const chat = await chatInTerminal(cwd);
	try {
		await eventually(() => chat.targets().includes("everyone / a / b"), 20000, "a and b as targets");
		await b.stop();
		// The targets are drawn again without b (zz is the window's own session).
		await eventually(() => chat.targets() === "everyone / a / zz", 15000, "b to leave the targets");
	} finally {
		await chat.quit();
		await a.stop();
	}
});
