import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { startPi as startPiProcess } from "./harness.mjs";

const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));

function readBody(req) {
	return new Promise((ok) => {
		let data = "";
		req.on("data", (c) => (data += c));
		req.on("end", () => ok(data));
	});
}

async function streamSse(res, steps) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	for (const step of steps) {
		if (step.waitMs) await delay(step.waitMs);
		if (res.writableEnded) return;
		res.write(`data: ${typeof step.data === "string" ? step.data : JSON.stringify(step.data)}\n\n`);
	}
	res.end();
}

function textOf(content) {
	return typeof content === "string" ? content : (content ?? []).map((p) => p.text ?? "").join("");
}

const server = createServer(async (req, res) => {
	const raw = await readBody(req);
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

	if (lastText.includes("SLOWSTREAM")) {
		await streamSse(res, [
			{
				waitMs: 120,
				data: { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "First chunk of text. " }, finish_reason: null }] },
			},
			{
				waitMs: 120,
				data: { ...base, choices: [{ index: 0, delta: { content: "Second chunk of text. " }, finish_reason: null }] },
			},
			{
				waitMs: 120,
				data: { ...base, choices: [{ index: 0, delta: { content: "Third chunk done." }, finish_reason: null }] },
			},
			{
				waitMs: 20,
				data: {
					...base,
					choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
					usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 },
				},
			},
			{ data: "[DONE]" },
		]);
		return;
	}

	await streamSse(res, [
		{
			waitMs: 60,
			data: { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Quick part one " }, finish_reason: null }] },
		},
		{
			waitMs: 80,
			data: { ...base, choices: [{ index: 0, delta: { content: "quick part two." }, finish_reason: null }] },
		},
		{
			waitMs: 10,
			data: {
				...base,
				choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
				usage: { prompt_tokens: 15, completion_tokens: 25, total_tokens: 40 },
			},
		},
		{ data: "[DONE]" },
	]);
});

let agentDir;
let workDir;

function setupDirs(port) {
	agentDir = mkdtempSync(join(tmpdir(), "tps-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "tps-work-"));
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
}

function startPi(extraArgs = []) {
	return startPiProcess({ agentDir, workDir, model: "mock/main-model", args: extraArgs });
}

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
});

after(() => server.close());

beforeEach(() => {
	setupDirs(server.address().port);
});

test("streams live status updates and settles with exact decode/e2e TPS and TTFT", async () => {
	const pi = startPi();
	try {
		await pi.prompt("SLOWSTREAM");
		const statuses = pi.statuses();
		assert.ok(statuses.length >= 2, `expected multiple status updates, got: ${JSON.stringify(statuses)}`);
		assert.ok(
			statuses.some((s) => typeof s === "string" && s.includes("tps: waiting")),
			`expected waiting status in: ${JSON.stringify(statuses)}`,
		);
		const settled = statuses.at(-1);
		assert.ok(typeof settled === "string", `expected settled status, got: ${JSON.stringify(statuses)}`);
		assert.match(settled, /\d+\.\d+ tok\/s · e2e \d+\.\d+ · ttft \d+/);

		await pi.prompt("/tps");
		const report = pi.notifications().at(-1) ?? "";
		assert.match(report, /\[token-ps\] status bar: on \| metric: both/);
		assert.match(report, /Last \(mock\/main-model\): \d+\.\d+ tok\/s decode, \d+\.\d+ tok\/s e2e \| 40 tok/);
		assert.match(report, /Session: 1 turn \| 40 tok/);
	} finally {
		await pi.stop();
	}
});

test("accumulates multiple turns and supports /tps metric, off, on, and reset", async () => {
	const pi = startPi();
	try {
		await pi.prompt("SLOWSTREAM");
		await pi.prompt("SECOND");

		const settled = pi.statuses().at(-1) ?? "";
		assert.match(settled, /avg \d+\.\d+/);

		await pi.prompt("/tps stats");
		const report = pi.notifications().at(-1) ?? "";
		assert.match(report, /Session: 2 turns \| 65 tok/);
		assert.match(report, /Recent \(2 of 2\):/);

		await pi.prompt("/tps metric e2e");
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "token-ps.json"), "utf8")), { metric: "e2e" });
		const e2eStatus = pi.statuses().at(-1) ?? "";
		assert.doesNotMatch(e2eStatus, / · e2e /);
		assert.match(e2eStatus, /\d+\.\d+ tok\/s · ttft/);

		await pi.prompt("/tps off");
		assert.equal(pi.statuses().at(-1), undefined);
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "token-ps.json"), "utf8")), {
			metric: "e2e",
			enabled: false,
		});

		await pi.prompt("/tps on");
		assert.match(pi.statuses().at(-1) ?? "", /\d+\.\d+ tok\/s/);

		await pi.prompt("/tps reset");
		assert.equal(pi.statuses().at(-1), undefined);
		await pi.prompt("/tps");
		assert.match(pi.notifications().at(-1) ?? "", /No timed assistant responses/);
	} finally {
		await pi.stop();
	}
});

test("rehydrates speed statistics when resuming an existing session", async () => {
	let sessionFile;
	const first = startPi();
	try {
		await first.prompt("SLOWSTREAM");
		const state = await first.send({ type: "get_state" });
		sessionFile = state.data.sessionFile;
		assert.ok(sessionFile);
	} finally {
		await first.stop();
	}

	const resumed = startPi(["--session", sessionFile]);
	try {
		await resumed.prompt("/tps");
		const report = resumed.notifications().at(-1) ?? "";
		assert.match(report, /Last \(mock\/main-model\): \d+\.\d+ tok\/s e2e \| 40 tok/);
		assert.match(report, /Session: 1 turn \| 40 tok/);
		assert.ok(
			resumed.statuses().some((s) => typeof s === "string" && /\d+\.\d+ tok\/s/.test(s)),
			`expected rehydrated status bar, got: ${JSON.stringify(resumed.statuses())}`,
		);
	} finally {
		await resumed.stop();
	}
});
