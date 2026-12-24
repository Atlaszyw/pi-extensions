import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { startPi as startPiProcess } from "./harness.mjs";

const PRIVATE_KEY = [
	"-----BEGIN OPENSSH PRIVATE KEY-----",
	"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
	"QyNTUxOQAAACDummyDummyDummyDummyDummyDummyDummyDummyDummyDummyDum",
	"-----END OPENSSH PRIVATE KEY-----",
].join("\n");
const PUBLIC_KEY =
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl user@host";

let requestBodies = [];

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

function textOf(content) {
	return typeof content === "string" ? content : (content ?? []).map((p) => p.text ?? "").join("");
}

const server = createServer(async (req, res) => {
	const raw = await readBody(req);
	requestBodies.push(raw);
	const body = raw ? JSON.parse(raw) : {};
	const path = new URL(req.url, "http://mock").pathname;
	if (req.method !== "POST" || !path.endsWith("/chat/completions")) {
		res.writeHead(404).end();
		return;
	}
	const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
	const messages = body.messages ?? [];
	const last = messages.at(-1);
	const lastText = last?.role === "user" ? textOf(last.content) : "";
	const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
	const textReply = (text, finish = "stop") =>
		sse(res, [
			[null, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }],
			[null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage }],
			[null, "[DONE]"],
		]);
	const toolReply = (name, args) => {
		const call = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
		return sse(res, [
			[null, call({ id: "call_1", type: "function", function: { name, arguments: "" } })],
			[null, call({ function: { arguments: JSON.stringify(args) } })],
			[null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }],
			[null, "[DONE]"],
		]);
	};
	if (last?.role === "tool") return textReply("done");
	if (lastText.includes("READPUB")) return toolReply("read", { path: "id_ed25519.pub" });
	if (lastText.includes("READKEY")) return toolReply("read", { path: "id_ed25519" });
	if (lastText.includes("BASHKEY")) return toolReply("bash", { command: "cat id_ed25519" });
	if (lastText.includes("ECHOKEY")) return textReply(PRIVATE_KEY);
	if (lastText.includes("ECHOPUB")) return textReply(PUBLIC_KEY);
	return textReply("MOCK-REPLY");
});

let agentDir;
let workDir;

function setupDirs(port) {
	agentDir = mkdtempSync(join(tmpdir(), "og-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "og-work-"));
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					baseUrl: `http://127.0.0.1:${port}/openai`,
					api: "openai-completions",
					apiKey: "test-key",
					models: [
						{
							id: "main-model",
							name: "main-model",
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
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { enabled: false } }));
	writeFileSync(join(workDir, "id_ed25519"), `${PRIVATE_KEY}\n`);
	writeFileSync(join(workDir, "id_ed25519.pub"), `${PUBLIC_KEY}\n`);
}

function startPi() {
	return startPiProcess({ agentDir, workDir, model: "mock/main-model" });
}

async function messagesOf(pi) {
	const res = await pi.send({ type: "get_messages" });
	assert.equal(res.success, true, JSON.stringify(res));
	return res.data.messages;
}

async function sessionText(pi) {
	const state = await pi.send({ type: "get_state" });
	const file = state.data.sessionFile;
	assert.ok(file, JSON.stringify(state));
	return readFileSync(file, "utf8");
}

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
});

after(() => server.close());

beforeEach(() => {
	requestBodies = [];
	setupDirs(server.address().port);
});

test("read tool output with an OpenSSH private key is blocked before the model or session sees it", async () => {
	const pi = startPi();
	try {
		await pi.prompt("READKEY");
		const msgs = await messagesOf(pi);
		const toolResult = msgs.find((m) => m.role === "toolResult");
		assert.ok(toolResult, JSON.stringify(msgs));
		assert.match(textOf(toolResult.content), /output-guard: the output of tool "read" was blocked/);
		assert.equal(toolResult.isError, true);
		assert.equal(JSON.stringify(msgs).includes("BEGIN OPENSSH PRIVATE KEY"), false);
		assert.equal(requestBodies.some((b) => b.includes("BEGIN OPENSSH PRIVATE KEY")), false);
		assert.equal(requestBodies.some((b) => b.includes("b3BlbnNzaC1rZXktdjE")), false);
		assert.equal((await sessionText(pi)).includes("BEGIN OPENSSH PRIVATE KEY"), false);
		assert.ok(pi.notifications().some((m) => m.includes("[output-guard] blocked output of read")));
	} finally {
		await pi.stop();
	}
});

test("read tool output with an SSH public key is blocked", async () => {
	const pi = startPi();
	try {
		await pi.prompt("READPUB");
		const msgs = await messagesOf(pi);
		const toolResult = msgs.find((m) => m.role === "toolResult");
		assert.ok(toolResult);
		assert.match(textOf(toolResult.content), /SSH public key/);
		assert.equal(JSON.stringify(msgs).includes("AAAAC3NzaC1lZDI1NTE5"), false);
		assert.equal(requestBodies.some((b) => b.includes("AAAAC3NzaC1lZDI1NTE5")), false);
	} finally {
		await pi.stop();
	}
});

test("bash tool output containing a private key is blocked", async () => {
	const pi = startPi();
	try {
		await pi.prompt("BASHKEY");
		const msgs = await messagesOf(pi);
		const toolResult = msgs.find((m) => m.role === "toolResult");
		assert.ok(toolResult);
		assert.match(textOf(toolResult.content), /output-guard: the output of tool "bash" was blocked/);
		assert.equal(JSON.stringify(msgs).includes("BEGIN OPENSSH PRIVATE KEY"), false);
		assert.equal(requestBodies.some((b) => b.includes("BEGIN OPENSSH PRIVATE KEY")), false);
		assert.equal((await sessionText(pi)).includes("BEGIN OPENSSH PRIVATE KEY"), false);
	} finally {
		await pi.stop();
	}
});

test("assistant output containing a private key is replaced before persistence", async () => {
	const pi = startPi();
	try {
		await pi.prompt("ECHOKEY");
		const msgs = await messagesOf(pi);
		const assistant = msgs.filter((m) => m.role === "assistant").at(-1);
		assert.ok(assistant);
		assert.match(textOf(assistant.content), /output-guard: this assistant message was blocked/);
		assert.equal(assistant.stopReason, "stop");
		assert.equal(JSON.stringify(msgs).includes("BEGIN OPENSSH PRIVATE KEY"), false);
		assert.equal(requestBodies.some((b) => b.includes("BEGIN OPENSSH PRIVATE KEY")), false);
		assert.equal((await sessionText(pi)).includes("BEGIN OPENSSH PRIVATE KEY"), false);
	} finally {
		await pi.stop();
	}
});

test("assistant output containing a public key is replaced before persistence", async () => {
	const pi = startPi();
	try {
		await pi.prompt("ECHOPUB");
		const msgs = await messagesOf(pi);
		const assistant = msgs.filter((m) => m.role === "assistant").at(-1);
		assert.ok(assistant);
		assert.match(textOf(assistant.content), /SSH public key/);
		assert.equal(JSON.stringify(msgs).includes("AAAAC3NzaC1lZDI1NTE5"), false);
	} finally {
		await pi.stop();
	}
});

test("! user bash output containing a private key is blocked", async () => {
	const pi = startPi();
	try {
		const res = await pi.send({ type: "bash", command: "cat id_ed25519" });
		assert.equal(res.success, true, JSON.stringify(res));
		assert.match(res.data.output, /output-guard: the output of this ! command was blocked/);
		assert.equal(res.data.output.includes("BEGIN OPENSSH PRIVATE KEY"), false);
		await pi.prompt("hello");
		assert.equal((await sessionText(pi)).includes("BEGIN OPENSSH PRIVATE KEY"), false);
		assert.equal(requestBodies.some((b) => b.includes("BEGIN OPENSSH PRIVATE KEY")), false);
		assert.ok(pi.notifications().some((m) => m.includes("[output-guard] blocked output of ! command")));
	} finally {
		await pi.stop();
	}
});

test("/output-guard allow persists and disables the block; /output-guard block restores it", async () => {
	const pi = startPi();
	try {
		await pi.prompt("/output-guard allow");
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "output-guard.json"), "utf8")), { mode: "allow" });
		requestBodies = [];
		await pi.prompt("READKEY");
		const msgs = await messagesOf(pi);
		const toolResult = msgs.find((m) => m.role === "toolResult");
		assert.ok(toolResult);
		assert.match(textOf(toolResult.content), /BEGIN OPENSSH PRIVATE KEY/);
		assert.ok(requestBodies.some((b) => b.includes("BEGIN OPENSSH PRIVATE KEY")));
		await pi.prompt("/output-guard block");
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "output-guard.json"), "utf8")), { mode: "block" });
		await pi.prompt("/output-guard status");
		assert.ok(pi.notifications().some((m) => m.includes("[output-guard] now: block")));
	} finally {
		await pi.stop();
	}
});
