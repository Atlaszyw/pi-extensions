/**
 * End-to-end test: a real pi process (RPC mode) with the extension loaded, talking to a
 * local mock server that speaks both OpenAI chat-completions and Anthropic messages.
 *
 *   mock-main/main-model        openai-completions  -> conversation model
 *   mock-compact/compact-model  anthropic-messages  -> compaction model (via the extension)
 *
 * The mock records which endpoint served each request, so we can prove the summary
 * request went to the chosen provider and the conversation stayed on the main one.
 *
 * Run: node test/integration.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { startPi as startPiProcess } from "./harness.mjs";
const SUMMARY_MARKER = "context summarization assistant";

// ---------------------------------------------------------------- mock server

/** @type {{ api: "openai" | "anthropic", model: string, summary: boolean }[]} */
let requests = [];
let anthropicFails = false;
/** The system prompt of the latest conversation request. */
let lastSystem = "";

function readBody(req) {
	return new Promise((ok) => {
		let data = "";
		req.on("data", (c) => (data += c));
		req.on("end", () => ok(data));
	});
}

function sse(res, events) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	for (const [event, data] of events) {
		if (event) res.write(`event: ${event}\n`);
		res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
	}
	res.end();
}

const server = createServer(async (req, res) => {
	const raw = await readBody(req);
	const body = raw ? JSON.parse(raw) : {};
	const summary = raw.includes(SUMMARY_MARKER);
	// The Anthropic SDK appends query strings such as ?beta=true.
	const path = new URL(req.url, "http://mock").pathname;

	if (req.method === "POST" && path.endsWith("/chat/completions")) {
		requests.push({ api: "openai", model: body.model, summary });
		const text = summary ? "## Goal\nMOCK-SUMMARY-FROM-OPENAI" : "MOCK-REPLY";
		const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
		const last = body.messages?.at(-1);
		const lastText = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
		const textOf = (c) => (typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? "").join(""));
		const normalUsage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
		const hugeUsage = { prompt_tokens: 120_000, completion_tokens: 10, total_tokens: 120_010 };
		const fullUsage = { prompt_tokens: 127_500, completion_tokens: 10, total_tokens: 127_510 };
		const replyUsage =
			!summary && last?.role === "user"
				? lastText.includes("FULLUSAGE")
					? fullUsage
					: lastText.includes("HUGEUSAGE")
						? hugeUsage
						: normalUsage
				: normalUsage;
		if (!summary) {
			lastSystem = (body.messages ?? [])
				.filter((m) => m.role === "system" || m.role === "developer")
				.map((m) => textOf(m.content))
				.join("\n");
		}
		// "TOOLCALL <name> <json>" makes the model call that tool with those arguments.
		const toolCall = last?.role === "user" ? /TOOLCALL (\w+) (\{.*\})$/.exec(textOf(last.content)) : null;
		if (!summary && toolCall) {
			const call = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
			return sse(res, [
				[null, call({ id: `call_${requests.length}`, type: "function", function: { name: toolCall[1], arguments: "" } })],
				[null, call({ function: { arguments: toolCall[2] } })],
				[
					null,
					{
						...base,
						choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
						usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
					},
				],
				[null, "[DONE]"],
			]);
		}
		if (!summary && last?.role === "user" && lastText.includes("READFILE")) {
			// Make pi run its real `read` tool so the session records a file operation.
			const call = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
			return sse(res, [
				[null, call({ id: "call_1", type: "function", function: { name: "read", arguments: "" } })],
				[null, call({ function: { arguments: JSON.stringify({ path: "notes.txt" }) } })],
				[
					null,
					{
						...base,
						choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
						usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
					},
				],
				[null, "[DONE]"],
			]);
		}
		return sse(res, [
			[null, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }],
			[
				null,
				{
					...base,
					choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
					usage: replyUsage,
				},
			],
			[null, "[DONE]"],
		]);
	}

	if (req.method === "POST" && path.endsWith("/v1/messages")) {
		requests.push({ api: "anthropic", model: body.model, summary });
		if (anthropicFails) {
			res.writeHead(400, { "content-type": "application/json" });
			return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "mock failure" } }));
		}
		const text = summary ? "## Goal\nMOCK-SUMMARY-FROM-ANTHROPIC" : "MOCK-REPLY";
		return sse(res, [
			[
				"message_start",
				{
					type: "message_start",
					message: {
						id: "msg_1",
						type: "message",
						role: "assistant",
						model: body.model,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage: { input_tokens: 13, output_tokens: 0 },
					},
				},
			],
			["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
			["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
			["content_block_stop", { type: "content_block_stop", index: 0 }],
			[
				"message_delta",
				{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } },
			],
			["message_stop", { type: "message_stop" }],
		]);
	}

	console.error(`mock: unmatched ${req.method} ${req.url}`);
	res.writeHead(404).end();
});

// ---------------------------------------------------------------- pi harness

let agentDir;
let workDir;

function writeAgentDir(port) {
	agentDir = mkdtempSync(join(tmpdir(), "cm-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "cm-work-"));
	const model = (id) => ({
		id,
		name: id,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 4096,
	});
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				"mock-main": {
					baseUrl: `http://127.0.0.1:${port}/openai`,
					api: "openai-completions",
					apiKey: "test-key",
					models: [model("main-model")],
				},
				"mock-compact": {
					baseUrl: `http://127.0.0.1:${port}/anthropic`,
					api: "anthropic-messages",
					apiKey: "test-key",
					models: [model("compact-model")],
				},
			},
		}),
	);
	// Keep almost nothing verbatim so a two-turn session has something to summarize.
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
}

/** Start pi against the mock providers. */
function startPi({ args = [], env = {} } = {}) {
	return startPiProcess({ agentDir, workDir, model: "mock-main/main-model", args, env });
}

async function twoTurnsThenCompact(pi) {
	await pi.prompt("first question about apples");
	await pi.prompt("second question about pears");
	requests = requests.filter(() => false); // only look at the compaction requests
	const res = await pi.send({ type: "compact" });
	assert.equal(res.success, true, `compact failed: ${JSON.stringify(res)}\n${pi.stderr()}`);
	return res.data;
}

// ---------------------------------------------------------------- tests

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	writeAgentDir(server.address().port);
});
after(() => server.close());
beforeEach(() => {
	requests = [];
	anthropicFails = false;
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	writeFileSync(join(agentDir, "personalize.json"), "{}\n");
	rmSync(join(agentDir, "compaction-model.json"), { force: true });
	rmSync(join(agentDir, "open-sessions"), { recursive: true, force: true });
});

test("conversation stays on main model; compaction uses the chosen provider (flag)", async () => {
	const pi = startPi({ args: ["--compaction-model", "mock-compact/compact-model"] });
	try {
		await pi.prompt("first question about apples");
		assert.ok(requests.length > 0 && requests.every((r) => r.api === "openai" && !r.summary), "prompts go to main");
		await pi.prompt("second question about pears");
		requests = [];
		const res = await pi.send({ type: "compact" });
		assert.equal(res.success, true, JSON.stringify(res));
		const data = res.data;
		assert.match(data.summary, /MOCK-SUMMARY-FROM-ANTHROPIC/);
		assert.equal(data.details.compactionModel, "mock-compact/compact-model");
		assert.equal(data.details.thinkingLevel, "off");
		assert.deepEqual(
			requests.map((r) => [r.api, r.model, r.summary]),
			requests.map(() => ["anthropic", "compact-model", true]),
		);
		assert.ok(requests.length >= 1);
	} finally {
		await pi.stop();
	}
});

test("nothing configured: pi default compaction on the conversation model", async () => {
	const pi = startPi();
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.match(data.summary, /MOCK-SUMMARY-FROM-OPENAI/);
		assert.equal(data.details?.compactionModel, undefined);
		assert.ok(requests.every((r) => r.api === "openai"));
	} finally {
		await pi.stop();
	}
});

test("env var selects the model", async () => {
	const pi = startPi({ env: { PI_COMPACTION_MODEL: "mock-compact/compact-model" } });
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.equal(data.details.compactionModel, "mock-compact/compact-model");
		assert.ok(requests.every((r) => r.api === "anthropic"));
	} finally {
		await pi.stop();
	}
});

test("unknown model: warns and falls back to pi default", async () => {
	const pi = startPi({ args: ["--compaction-model", "nope/missing"] });
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.match(data.summary, /MOCK-SUMMARY-FROM-OPENAI/);
		assert.ok(pi.notifications().some((m) => m.includes("nope/missing")), pi.notifications().join("\n"));
	} finally {
		await pi.stop();
	}
});

test("chosen provider errors: falls back to pi default and still compacts", async () => {
	anthropicFails = true;
	const pi = startPi({ args: ["--compaction-model", "mock-compact/compact-model"] });
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.match(data.summary, /MOCK-SUMMARY-FROM-OPENAI/);
		assert.equal(data.details?.compactionModel, undefined);
		assert.deepEqual([...new Set(requests.map((r) => r.api))].sort(), ["anthropic", "openai"]);
		assert.ok(pi.notifications().some((m) => m.includes("compaction failed")), pi.notifications().join("\n"));
	} finally {
		await pi.stop();
	}
});

test("/compaction-model command persists the choice and reset clears it", async () => {
	const file = join(agentDir, "personalize.json");
	let pi = startPi();
	try {
		await pi.prompt("/compaction-model mock-compact/compact-model");
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { compactionModel: "mock-compact/compact-model" });
		await pi.prompt("/compaction-model status");
		assert.ok(pi.notifications().some((m) => m.includes("mock-compact/compact-model") && m.includes("personalize.json")));
	} finally {
		await pi.stop();
	}

	// A fresh process picks the saved choice up.
	pi = startPi();
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.equal(data.details.compactionModel, "mock-compact/compact-model");
		await pi.prompt("/compaction-model default");
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
	} finally {
		await pi.stop();
	}
});

test("file lists survive consecutive extension compactions", async () => {
	writeFileSync(join(workDir, "notes.txt"), "hello\n");
	const pi = startPi({ args: ["--compaction-model", "mock-compact/compact-model"] });
	try {
		await pi.prompt("READFILE please");
		assert.ok(
			pi.events.some((m) => m.type === "tool_execution_end" && m.toolName === "read"),
			"read tool should have run",
		);
		await pi.prompt("next question");
		const first = (await pi.send({ type: "compact" })).data;
		assert.equal(first.details.compactionModel, "mock-compact/compact-model");
		assert.ok(first.details.readFiles.some((f) => f.endsWith("notes.txt")), JSON.stringify(first.details));

		// The read is now only remembered by the first (hook-made) summary.
		await pi.prompt("third question");
		await pi.prompt("fourth question");
		const second = (await pi.send({ type: "compact" })).data;
		assert.equal(second.details.compactionModel, "mock-compact/compact-model");
		assert.ok(second.details.readFiles.some((f) => f.endsWith("notes.txt")), JSON.stringify(second.details));
		assert.match(second.summary, /<read-files>[\s\S]*notes\.txt/);
	} finally {
		await pi.stop();
	}
});

test("early compaction precomputes in the background and switches only when pi compacts", async () => {
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ compaction: { reserveTokens: 1_000, keepRecentTokens: 10_000 } }),
	);
	writeFileSync(join(agentDir, "personalize.json"), JSON.stringify({ compactionModel: "mock-compact/compact-model" }));
	const pi = startPi();
	try {
		await pi.prompt("first question about apples");
		await pi.prompt(`HUGEUSAGE ${"x".repeat(60_000)}`);
		assert.ok(
			pi.notifications().some((m) => m.includes("[early-compact]") && m.includes("summarizing in the background")),
			pi.notifications().join("\n"),
		);
		await pi.waitFor(
			(m) => m.type === "extension_ui_request" && m.method === "notify" && m.message.includes("[early-compact]") && m.message.includes("summary ready"),
		);
		assert.equal(requests.filter((r) => r.summary).length, 1);
		assert.ok(requests.some((r) => r.api === "anthropic" && r.summary), JSON.stringify(requests));
		assert.equal(
			pi.events.filter((m) => m.type === "compaction_end").length,
			0,
			"the conversation is untouched until pi compacts",
		);
		assert.equal(
			pi.events.filter((m) => m.type === "entry_appended" && m.entry?.type === "compaction").length,
			0,
		);

		await pi.prompt("FULLUSAGE question");
		const compaction = pi.events.find((m) => m.type === "compaction_end")?.result;
		assert.ok(compaction, JSON.stringify(pi.events.map((e) => e.type)));
		assert.match(compaction.summary, /MOCK-SUMMARY-FROM-ANTHROPIC/);
		assert.equal(compaction.details.earlyCompaction, true);
		assert.equal(compaction.details.compactionModel, "mock-compact/compact-model");
		assert.equal(requests.filter((r) => r.summary).length, 1, "the ready summary is reused without another model call");

		await pi.prompt("follow-up question after compaction");
		assert.deepEqual(pi.assistantErrors(), []);
		assert.equal(pi.events.filter((m) => m.type === "compaction_end").length, 1);
	} finally {
		await pi.stop();
	}
});

test("pi compaction disabled: no background summarization and no compaction", async () => {
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ compaction: { enabled: false, reserveTokens: 1_000, keepRecentTokens: 10_000 } }),
	);
	const pi = startPi();
	try {
		await pi.prompt("first question about apples");
		await pi.prompt(`HUGEUSAGE ${"x".repeat(60_000)}`);
		await pi.prompt("FULLUSAGE question");
		assert.equal(pi.events.filter((m) => m.type === "compaction_end").length, 0);
		assert.ok(requests.every((r) => !r.summary), JSON.stringify(requests));
		assert.ok(!pi.notifications().some((m) => m.startsWith("[early-compact]")), pi.notifications().join("\n"));
	} finally {
		await pi.stop();
	}
});

test("/compaction-model rejects unknown models without touching the config", async () => {
	const file = join(agentDir, "personalize.json");
	const pi = startPi();
	try {
		await pi.prompt("/compaction-model nope/missing");
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
		assert.ok(pi.notifications().some((m) => m.includes("no model ")));
	} finally {
		await pi.stop();
	}
	assert.ok(existsSync(file));
});

test("a compaction model saved by older versions in compaction-model.json is used, and moved on the next save", async () => {
	const legacy = join(agentDir, "compaction-model.json");
	const file = join(agentDir, "personalize.json");
	rmSync(file);
	writeFileSync(legacy, JSON.stringify({ model: "mock-compact/compact-model" }));
	const pi = startPi();
	try {
		const data = await twoTurnsThenCompact(pi);
		assert.equal(data.details.compactionModel, "mock-compact/compact-model");
		await pi.prompt("/compaction-model mock-compact/compact-model");
		assert.equal(existsSync(legacy), false, "legacy file folded in and removed");
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { compactionModel: "mock-compact/compact-model" });
	} finally {
		await pi.stop();
	}
});

// ---------------------------------------------------------------- open sessions

const openDir = () => join(agentDir, "open-sessions");
const entryOf = (pid) => join(openDir(), `${hostname()}-${pid}.json`);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function until(check, ms = 2000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) return false;
		await sleep(50);
	}
	return true;
}

/** A pi with a session file on disk: one prompt writes it. */
async function piWithSession(opts) {
	const pi = startPi(opts);
	try {
		await pi.prompt("hello");
		const state = await pi.send({ type: "get_state" });
		const sessionFile = state.data.sessionFile;
		assert.ok(sessionFile && existsSync(sessionFile), `no session file: ${JSON.stringify(state)}`);
		return { pi, sessionFile };
	} catch (err) {
		await pi.stop();
		throw err;
	}
}

test("a session open in another pi is not resumed; after that pi exits it is", async () => {
	const { pi: a, sessionFile } = await piWithSession();
	const b = startPi();
	try {
		assert.ok(await until(() => existsSync(entryOf(a.pid))), "A registered its session");
		const record = JSON.parse(readFileSync(entryOf(a.pid), "utf8"));
		assert.equal(record.sessionFile, sessionFile);
		if (existsSync("/proc/self/stat")) assert.match(record.procStart ?? "", /^\d+$/, "records its start time");

		const refused = await b.send({ type: "switch_session", sessionPath: sessionFile });
		assert.equal(refused.data?.cancelled, true, JSON.stringify(refused));
		assert.ok(
			b.notifications().some((m) => m.includes("not resumed") && m.includes(`pid ${a.pid}`)),
			b.notifications().join("\n"),
		);

		await a.stop();
		assert.ok(await until(() => !existsSync(entryOf(a.pid))), "A removed its entry on exit");
		const resumed = await b.send({ type: "switch_session", sessionPath: sessionFile });
		assert.equal(resumed.data?.cancelled, false, JSON.stringify(resumed));
	} finally {
		await a.stop();
		await b.stop();
	}
});

test("opening a session that runs elsewhere warns at startup", async () => {
	const { pi: a, sessionFile } = await piWithSession();
	let c;
	try {
		assert.ok(await until(() => existsSync(entryOf(a.pid))), "A registered its session");
		c = startPi({ args: ["--session", sessionFile] });
		const note = await c.waitFor(
			(m) => m.type === "extension_ui_request" && m.method === "notify" && m.message.includes(`also open in another pi: pid ${a.pid}`),
			10000,
		);
		assert.equal(note.notifyType, "warning");
	} finally {
		await a.stop();
		await c?.stop();
	}
});

test("--no-session registers nothing", async () => {
	const d = startPi({ args: ["--no-session"] });
	try {
		await d.prompt("hi");
		await sleep(300);
		const mine = existsSync(openDir()) ? readdirSync(openDir()).filter((n) => n.endsWith(`-${d.pid}.json`)) : [];
		assert.deepEqual(mine, []);
	} finally {
		await d.stop();
	}
});

test("the heartbeat rewrites the entry", async () => {
	const { pi } = await piWithSession({ env: { PI_OPEN_SESSIONS_HEARTBEAT_MS: "200" } });
	try {
		assert.ok(await until(() => existsSync(entryOf(pi.pid))));
		const first = JSON.parse(readFileSync(entryOf(pi.pid), "utf8")).beat;
		await sleep(700);
		const later = JSON.parse(readFileSync(entryOf(pi.pid), "utf8")).beat;
		assert.ok(later > first, `beat ${first} -> ${later}`);
	} finally {
		await pi.stop();
	}
});

// ---------------------------------------------------------------- comment guard

const toolResults = (pi) =>
	pi.events.filter((m) => m.type === "message_end" && m.message?.role === "toolResult").map((m) => m.message);
const resultText = (msg) => (msg.content ?? []).map((p) => p.text ?? "").join("");
const ADD_COMMENT = 'TOOLCALL edit {"path":"code.py","edits":[{"oldText":"x = 1","newText":"# set x\\nx = 1"}]}';

test("an edit that adds a comment is rejected and the file stays as it was", async () => {
	const file = join(workDir, "code.py");
	writeFileSync(file, "x = 1\n");
	const pi = startPi();
	try {
		await pi.prompt(ADD_COMMENT);
		const result = toolResults(pi).at(-1);
		assert.ok(result, "a tool result");
		assert.equal(result.isError, true, resultText(result));
		assert.match(resultText(result), /rejected: it adds 1 comment line/);
		assert.match(resultText(result), /L1: # set x/);
		assert.equal(readFileSync(file, "utf8"), "x = 1\n");
		assert.match(lastSystem, /Do not add comments/);
		assert.match(lastSystem, /Tool directives are not comments/);
		assert.match(lastSystem, /\/\/ synthesis translate_off/);
		assert.match(lastSystem, /If the user explicitly asks for a comment, say that comments are blocked in this session and that running \/comments allow lifts the block\./);
	} finally {
		await pi.stop();
	}
});

test("/comments allow lets the same edit through and drops the prompt section", async () => {
	const file = join(workDir, "code.py");
	writeFileSync(file, "x = 1\n");
	const pi = startPi();
	try {
		await pi.prompt("/comments allow");
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "personalize.json"), "utf8")), { comments: "allow" });
		await pi.prompt(ADD_COMMENT);
		assert.equal(readFileSync(file, "utf8"), "# set x\nx = 1\n");
		assert.doesNotMatch(lastSystem, /Do not add comments/);
		await pi.prompt("/comments status");
		assert.ok(pi.notifications().some((m) => m.startsWith("[comments]") && m.includes("allow")), pi.notifications().join("\n"));
	} finally {
		await pi.stop();
	}
});

test("a write of a new file without comments goes through, with one it does not", async () => {
	const pi = startPi();
	try {
		await pi.prompt('TOOLCALL write {"path":"new.ts","content":"export const a = 1;\\n"}');
		assert.equal(readFileSync(join(workDir, "new.ts"), "utf8"), "export const a = 1;\n");
		await pi.prompt('TOOLCALL write {"path":"new2.ts","content":"// why\\nexport const a = 1;\\n"}');
		assert.equal(existsSync(join(workDir, "new2.ts")), false);
		assert.equal(toolResults(pi).at(-1)?.isError, true);
	} finally {
		await pi.stop();
	}
});
