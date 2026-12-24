/**
 * End-to-end test: a real pi (RPC mode) with this package installed through settings.json,
 * so that the child pi processes load it too, talking to a local mock OpenAI server. The
 * mock tells the processes apart by the agent prompt in their system prompt
 * (AGENT-MARK:<name>), scripts the top-level session with keywords, and records every
 * request: which tools and skills each process saw and when it asked.
 *
 * Run: node --test test/integration.mjs      (needs pi on PATH; no network)
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BG_EXT = resolve(PACKAGE, "..", "bg-process", "extensions", "bg-process", "index.ts");

// ---------------------------------------------------------------- mock model

/** keyword in the top session's prompt -> subagent arguments */
const SCRIPT = {
	SINGLE: { agent: "echo", task: "hello CHILDTASK" },
	PARALLEL: { tasks: [{ agent: "sleeper", task: "T1" }, { agent: "sleeper", task: "T2" }, { agent: "sleeper", task: "T3" }] },
	NESTED: { agent: "boss", task: "delegate something" },
	UNKNOWN: { agent: "nope", task: "x" },
	NEEDY: { agent: "needy", task: "x" },
	FAILER: { agent: "failer", task: "x" },
	APIERR: { agent: "apierr", task: "x" },
	MIXED: { tasks: [{ agent: "echo", task: "mixed ok" }, { agent: "nope", task: "x" }] },
	SLOW: { agent: "slowpoke", task: "take forever" },
	SLOWTWO: { tasks: [{ agent: "slowpoke", task: "one" }, { agent: "slowpoke", task: "two" }] },
	CCSTYLE: { subagent_type: "echo", prompt: "claude code style", description: "cc" },
	SUBDIR: { agent: "echo", task: "where am I", cwd: "sub" },
	ATFILE: { agent: "echo", task: "@missing.md read it" },
	MODDER: { agent: "modder", task: "x" },
	CUTOFF: { agent: "cutoff", task: "x" },
	BACKGROUND: { agent: "sleeper", task: "bg work", background: true },
	BGKILL: { agent: "slowpoke", task: "bg forever", background: true },
	// ELSEWHERE (a folder outside the project) is filled in by its test.
};

let requests = [];
let callSeq = 0;
const held = new Set();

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
		const messages = body.messages ?? [];
		const sys = messages[0]?.role === "system" || messages[0]?.role === "developer" ? textOf(messages[0].content) : "";
		const who = sys.match(/AGENT-MARK:(\w+)/)?.[1] ?? "top";
		const last = messages.at(-1) ?? {};
		const lastText = textOf(last.content);
		const users = messages.filter((m) => m.role === "user").map((m) => textOf(m.content));
		const tools = (body.tools ?? []).map((t) => t.function?.name);
		const toolDescs = Object.fromEntries((body.tools ?? []).map((t) => [t.function?.name, t.function?.description ?? ""]));
		requests.push({ who, t: Date.now(), tools, toolDescs, sys, lastText, role: last.role, users });
		const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: body.model };
		const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
		const reply = (text) =>
			sse(res, [
				{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
				"[DONE]",
			]);
		const callTool = (name, args) => {
			const chunk = (fn) => ({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...fn }] } }] });
			sse(res, [
				chunk({ id: `call_${++callSeq}`, type: "function", function: { name, arguments: "" } }),
				chunk({ function: { arguments: JSON.stringify(args) } }),
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
				"[DONE]",
			]);
		};
		const callTools = (calls) => {
			const chunks = [];
			calls.forEach(([name, args], index) => {
				chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, id: `call_${++callSeq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
			});
			sse(res, [...chunks, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }, "[DONE]"]);
		};
		if (who === "top") {
			if (last.role === "tool") return reply("TOP-ACK");
			const kill = lastText.match(/KILLIT (\S+)/);
			if (kill) return callTool("process", { action: "kill", id: kill[1] });
			if (lastText.includes("TWOCALLS"))
				return callTools([["subagent", { agent: "sleeper", task: "first" }], ["subagent", { agent: "sleeper", task: "second" }]]);
			const twice = lastText.match(/TWORESUMES (\S+)/);
			if (twice) return callTools([["subagent", { resume: twice[1], task: "a" }], ["subagent", { resume: twice[1], task: "b" }]]);
			const resume = lastText.match(/RESUME (\S+)/);
			if (resume) return callTool("subagent", { resume: resume[1], task: "FOLLOWUP" });
			const key = Object.keys(SCRIPT).sort((x, y) => y.length - x.length).find((k) => lastText.includes(k));
			if (key && body.tools?.length) return callTool("subagent", SCRIPT[key]);
			return reply("TOP-PLAIN");
		}
		if (who === "echo") {
			if (users.length > 1) return reply(`ECHO-RESUMED users=${users.length} first=${users[0]}`);
			return reply(`ECHO-ANSWER: ${lastText}`);
		}
		if (who === "apierr") {
			res.writeHead(400, { "content-type": "application/json" });
			return res.end(JSON.stringify({ error: { message: "APIERR bad request", type: "invalid_request_error" } }));
		}
		if (who === "sleeper") return setTimeout(() => reply(`SLEPT ${lastText}`), 1500);
		if (who === "cutoff")
			return sse(res, [
				{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "PARTIAL answer" }, finish_reason: null }] },
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage },
				"[DONE]",
			]);
		if (who === "boss") {
			if (last.role === "tool") return reply(`BOSS-DONE: ${lastText.slice(0, 300)}`);
			return callTool("subagent", { agent: "echo", task: "from boss" });
		}
		if (who === "slowpoke") {
			held.add(res);
			res.on("close", () => held.delete(res));
			return; // never answers
		}
		return reply(`UNSCRIPTED ${who}`);
	});
});

// ---------------------------------------------------------------- fixtures

let agentDir;
let workDir;
let fixPkg;

const agentFile = (name, front, body = "") =>
	`---\nname: ${name}\ndescription: the ${name} test agent\n${front}---\nAGENT-MARK:${name}\n${body}\n`;

before(async () => {
	await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
	const port = server.address().port;
	agentDir = mkdtempSync(join(tmpdir(), "subagents-agent-"));
	workDir = mkdtempSync(join(tmpdir(), "subagents-work-"));
	mkdirSync(join(workDir, "sub"));
	fixPkg = mkdtempSync(join(tmpdir(), "subagents-fixpkg-"));
	mkdirSync(join(fixPkg, "agents"));
	for (const s of ["fix-skill", "other-skill"]) {
		mkdirSync(join(fixPkg, "skills", s), { recursive: true });
		writeFileSync(join(fixPkg, "skills", s, "SKILL.md"), `---\nname: ${s}\ndescription: ${s.toUpperCase()}-DESC\n---\nbody\n`);
	}
	writeFileSync(
		join(fixPkg, "package.json"),
		JSON.stringify({ name: "fix", pi: { skills: ["./skills"] }, "pi-subagents": { agents: ["./agents"] } }),
	);
	const agents = {
		echo: "tools: read, bash\nskills: fix-skill\ninheritSkills: false\nsystemPromptMode: append\n",
		sleeper: "tools: read\n",
		boss: "tools: read\nallowNestedSubagents: true\n",
		slowpoke: "tools: read\n",
		needy: "tools: read\nskills: missing-skill\n",
		failer: "tools: read\nmodel: nosuchprovider/x\n",
		apierr: "tools: read\n",
		modder: "tools: -write, -edit\n",
		cutoff: "tools: read\n",
		replacer: "tools: read\nsystemPromptMode: replace\n",
	};
	for (const [name, front] of Object.entries(agents)) writeFileSync(join(fixPkg, "agents", `${name}.md`), agentFile(name, front));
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
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [PACKAGE, fixPkg] }));
	writeFileSync(join(agentDir, "APPEND_SYSTEM.md"), "APPEND-RULES of the user");
});

after(() => {
	for (const res of held) res.destroy();
	server.close();
	for (const d of [agentDir, workDir, fixPkg]) rmSync(d, { recursive: true, force: true });
});

/** This environment, minus what a subagent running these tests would pass on. */
const outsideEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_SUBAGENT_")));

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
			"--model",
			"mock/main",
		],
		{ cwd: workDir, env: { ...outsideEnv, ...env }, stdio: ["pipe", "pipe", "pipe"] },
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
	const waitFor = (match, ms = 30000) =>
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
	const prompt = async (message, { wait = true } = {}) => {
		const before = settledCount();
		const res = await send({ type: "prompt", message });
		assert.equal(res.success, true, `prompt rejected: ${JSON.stringify(res)}`);
		if (!wait || res.data?.disposition === "handled") return res;
		await waitFor(() => settledCount() > before, 60000);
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
			setTimeout(() => child.kill("SIGTERM"), 5000).unref();
		});
	return { send, prompt, waitFor, events, toolResults, stop, stderr: () => stderr };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function eventually(cond, ms = 20000, what = "condition") {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(50);
	}
}
const of = (who) => requests.filter((r) => r.who === who);
/** Child pi processes still running for one of our agents (pi renames its process, so look at the environment). */
const childProcs = (agent) =>
	readdirSync("/proc")
		.filter((d) => /^\d+$/.test(d))
		.filter((pid) => {
			try {
				return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").some((v) => v.startsWith(`PI_SUBAGENT_RUN_ID=${agent}-`));
			} catch {
				return false;
			}
		});

// ---------------------------------------------------------------- tests

test("one run: the child gets its agent's prompt, tools and skills, and its answer comes back", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("SINGLE please");
		const r = pi.toolResults().at(-1);
		assert.equal(r.name, "subagent");
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^## echo-1 \(echo\) completed in \d+s, 1 turn/);
		assert.match(r.text, /ECHO-ANSWER: hello CHILDTASK/);
		assert.match(r.text, /resume: "echo-1"/);

		const child = of("echo")[0];
		assert.deepEqual(child.tools.sort(), ["bash", "read"], "only the agent's tools; no subagent tool");
		assert.match(child.sys, /AGENT-MARK:echo/, "agent prompt appended");
		assert.match(child.sys, /You are/, "appended to pi's own prompt, not replacing it");
		assert.match(child.sys, /APPEND-RULES of the user[\s\S]*AGENT-MARK:echo/, "APPEND_SYSTEM.md kept, before the agent's prompt");
		assert.match(child.sys, /FIX-SKILL-DESC/, "the skill it lists");
		assert.doesNotMatch(child.sys, /OTHER-SKILL-DESC/, "inheritSkills: false hides the others");
		assert.equal(child.users[0], "hello CHILDTASK");

		const top = of("top")[0];
		assert.ok(top.tools.includes("subagent"));
		assert.match(top.toolDescs.subagent, /- echo: the echo test agent/, "the tool lists the agents");
		assert.match(top.toolDescs.subagent, /- boss: the boss test agent/);
		assert.match(top.sys, /- subagent: Delegate tasks/, "one line in pi's tool list");

		const run = r.details.runs[0];
		assert.equal(run.status, "completed");
		assert.ok(existsSync(run.sessionFile), "the child's session is kept");
		assert.match(run.sessionFile, /subagent-sessions/);
		assert.ok(!readdirSync(join(agentDir, "sessions")).some((f) => f.includes(run.sessionFile.split("_").at(-1))), "not among the user's sessions");
	} finally {
		await pi.stop();
	}
});

test("resume continues a run with its context, also after pi restarts", async () => {
	requests = [];
	let pi = startPi();
	let sessionFile;
	let firstFile;
	try {
		await pi.prompt("SINGLE please");
		firstFile = pi.toolResults().at(-1).details.runs[0].sessionFile;
		const firstContent = readFileSync(firstFile, "utf8");
		await pi.prompt("RESUME echo-1 now");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^## echo-1 \(echo\) completed/);
		assert.match(r.text, /ECHO-RESUMED users=2 first=hello CHILDTASK/);
		sessionFile = r.details.runs[0].sessionFile;
		assert.notEqual(sessionFile, firstFile, "a resume forks the run's session");
		assert.equal(readFileSync(firstFile, "utf8"), firstContent, "and leaves the original as it was");
		assert.equal(r.details.runs[0].resumed, true);
		const resumedReq = of("echo").at(-1);
		assert.deepEqual(resumedReq.tools.sort(), ["bash", "read"], "the agent's setup applies on resume too");
		assert.match(resumedReq.sys, /AGENT-MARK:echo/);

		await pi.prompt("RESUME echo-9 please");
		const bad = pi.toolResults().at(-1);
		assert.equal(bad.isError, true);
		assert.match(bad.text, /no finished run "echo-9" in this session \(known: echo-1\)/);
	} finally {
		await pi.stop();
	}

	pi = startPi({}, ["--continue"]);
	try {
		await pi.prompt("RESUME echo-1 again");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /ECHO-RESUMED users=3/, "the latest state of the run");
		assert.ok(![firstFile, sessionFile].includes(r.details.runs[0].sessionFile));
		await pi.prompt("SINGLE once more");
		assert.match(pi.toolResults().at(-1).text, /^## echo-2 \(echo\)/, "ids continue after a restart");
	} finally {
		await pi.stop();
	}
});

test("tasks run in parallel, up to PI_SUBAGENT_CONCURRENCY at a time", async () => {
	requests = [];
	let pi = startPi();
	try {
		await pi.prompt("PARALLEL go");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		for (const id of ["sleeper-1", "sleeper-2", "sleeper-3"]) assert.match(r.text, new RegExp(`## ${id} \\(sleeper\\) completed`));
		for (const t of ["T1", "T2", "T3"]) assert.match(r.text, new RegExp(`SLEPT ${t}`));
		const times = of("sleeper").map((q) => q.t);
		assert.equal(times.length, 3);
		assert.ok(Math.max(...times) - Math.min(...times) < 1400, `children overlapped: ${times.map((t) => t - times[0])}`);
	} finally {
		await pi.stop();
	}

	requests = [];
	pi = startPi({ PI_SUBAGENT_CONCURRENCY: "1" });
	try {
		await pi.prompt("PARALLEL go");
		const times = of("sleeper").map((q) => q.t).sort((a, b) => a - b);
		assert.equal(times.length, 3);
		assert.ok(times[1] - times[0] >= 1400 && times[2] - times[1] >= 1400, `one at a time: ${times.map((t) => t - times[0])}`);
	} finally {
		await pi.stop();
	}
});

test("several subagent calls in one message run together and never share an id", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("TWOCALLS now");
		const [a, b] = pi.toolResults().slice(-2);
		assert.equal(a.isError, false, a.text);
		assert.equal(b.isError, false, b.text);
		const ids = [a, b].map((r) => r.details.runs[0].id).sort();
		assert.deepEqual(ids, ["sleeper-1", "sleeper-2"]);
		const times = of("sleeper").map((q) => q.t);
		assert.ok(Math.abs(times[1] - times[0]) < 1400, "the two calls overlapped");

		await pi.prompt("TWORESUMES sleeper-1");
		const [c, d] = pi.toolResults().slice(-2);
		const texts = [c.text, d.text];
		assert.ok(texts.some((t) => /## sleeper-1 \(sleeper\) completed/.test(t)), texts.join("\n---\n"));
		assert.ok(texts.some((t) => /run "sleeper-1" is busy/.test(t)), texts.join("\n---\n"));
	} finally {
		await pi.stop();
	}
});

test("an agent with allowNestedSubagents dispatches its own subagents; others cannot", async () => {
	requests = [];
	let pi = startPi();
	try {
		await pi.prompt("NESTED go");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /## boss-1 \(boss\) completed/);
		assert.match(r.text, /BOSS-DONE: ## echo-1 \(echo\) completed/);
		assert.match(r.text, /ECHO-ANSWER: from boss/);
		assert.ok(of("boss")[0].tools.includes("subagent"));
		assert.ok(!of("echo")[0].tools.includes("subagent"));
		// The grandchild's session lives under the boss's own session id.
		const dirs = readdirSync(join(agentDir, "subagent-sessions"));
		assert.ok(dirs.length >= 2, `session dirs: ${dirs}`);
	} finally {
		await pi.stop();
	}

	requests = [];
	pi = startPi({ PI_SUBAGENT_MAX_DEPTH: "1" });
	try {
		await pi.prompt("NESTED go");
		assert.ok(!of("boss")[0].tools.includes("subagent"), "depth limit takes the tool away");
		assert.equal(of("echo").length, 0);
	} finally {
		await pi.stop();
	}
});

test("errors: unknown agent, missing skill, child failure, partial success, cwd", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("UNKNOWN agent");
		let r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /unknown agent "nope" \(available: apierr, boss, cutoff, echo, failer, modder, needy, replacer, sleeper, slowpoke\)/);

		await pi.prompt("NEEDY agent");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true);
		assert.match(r.text, /needs skills that are not installed: missing-skill/);

		await pi.prompt("FAILER agent");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true, r.text);
		assert.match(r.text, /^## failer-1 \(failer\) failed/);
		assert.match(r.text, /Error: pi exited with code 1\n.*Model "nosuchprovider\/x" not found/s);

		await pi.prompt("APIERR agent");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true, r.text);
		assert.match(r.text, /^## apierr-1 \(apierr\) failed/);
		assert.match(r.text, /APIERR bad request/);

		await pi.prompt("MIXED bag");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, "one success is not an error result");
		assert.match(r.text, /## echo-1 \(echo\) completed/);
		assert.match(r.text, /## nope \(nope\) failed\n\nError: unknown agent "nope"/);

		await pi.prompt("SUBDIR run");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);

		await pi.prompt("CCSTYLE call");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /ECHO-ANSWER: claude code style/);

		await pi.prompt("CUTOFF answer");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, true, r.text);
		assert.match(r.text, /^## cutoff-1 \(cutoff\) failed/);
		assert.match(r.text, /cut off at the model's output limit/);
		assert.match(r.text, /PARTIAL answer/, "what there is still comes back");
	} finally {
		await pi.stop();
	}
});

test("task text and tool lists reach the child as the agent wrote them", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("ATFILE task");
		let r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /ECHO-ANSWER: Task: @missing.md read it/, "an @ task is not read as a file to attach");

		await pi.prompt("MODDER run");
		r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		assert.deepEqual(of("modder")[0].tools.sort(), ["bash", "read"], "-write, -edit off pi's defaults, and no subagent");
	} finally {
		await pi.stop();
	}
});

test("aborting the session's run kills a running child", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("SLOW one", { wait: false });
		await eventually(() => of("slowpoke").length > 0, 20000, "slowpoke to ask the model");
		assert.equal(childProcs("slowpoke").length, 1);
		await pi.send({ type: "abort" });
		await eventually(() => pi.toolResults().some((t) => t.name === "subagent"), 20000, "the tool to return");
		const r = pi.toolResults().at(-1);
		assert.match(r.text, /## slowpoke-1 \(slowpoke\) aborted/);
		await eventually(() => childProcs("slowpoke").length === 0, 8000, "the child to exit");
	} finally {
		await pi.stop();
	}
});

test("background: the call returns at once, the answer arrives as a message, and process kill stops it", async () => {
	requests = [];
	const pi = startPi({}, ["-e", BG_EXT]);
	try {
		await pi.prompt("BACKGROUND please");
		const r = pi.toolResults().at(-1);
		assert.equal(r.name, "subagent");
		assert.equal(r.isError, false, r.text);
		assert.match(r.text, /^## sleeper-1 \(sleeper\) running in the background as process p\d+/);
		const pid = r.details.runs[0].processId;
		assert.match(String(pid), /^p\d+$/);
		assert.match(r.text, new RegExp(`process output ${pid}`));
		assert.ok(childProcs("sleeper").length > 0, "the run is still going after the call returned");

		await eventually(
			() => of("top").some((q) => /## sleeper-1 \(sleeper\) completed/.test(q.users.at(-1) ?? "")),
			20000,
			"the completion message to reach the model",
		);
		const done = of("top").find((q) => /## sleeper-1 \(sleeper\) completed/.test(q.users.at(-1) ?? ""));
		assert.match(done.users.at(-1), /SLEPT bg work/);
		assert.match(done.users.at(-1), /resume: "sleeper-1"/);

		await pi.prompt("BGKILL please");
		const k = pi.toolResults().at(-1);
		assert.match(k.text, /^## slowpoke-1 \(slowpoke\) running in the background as process p\d+/);
		const kpid = k.details.runs[0].processId;
		await eventually(() => childProcs("slowpoke").length > 0, 20000, "slowpoke to start");
		await pi.prompt(`KILLIT ${kpid}`);
		const killRes = pi.toolResults().filter((t) => t.name === "process").at(-1);
		assert.ok(killRes, "process kill was called");
		assert.equal(killRes.isError, false, killRes.text);
		await eventually(() => childProcs("slowpoke").length === 0, 8000, "the killed child to exit");
		await eventually(
			() => of("top").some((q) => /## slowpoke-1 \(slowpoke\) aborted/.test(q.users.at(-1) ?? "")),
			20000,
			"the aborted run's message",
		);
	} finally {
		await pi.stop();
	}
});

test("quitting pi stops running children", async () => {
	requests = [];
	const pi = startPi();
	await pi.prompt("SLOW one", { wait: false });
	await eventually(() => of("slowpoke").length > 0, 20000, "slowpoke to start");
	await pi.stop();
	await eventually(() => childProcs("slowpoke").length === 0, 8000, "the child to exit");
});

test("quitting pi does not start runs that were still queued", async () => {
	requests = [];
	const pi = startPi({ PI_SUBAGENT_CONCURRENCY: "1" });
	await pi.prompt("SLOWTWO now", { wait: false });
	await eventually(() => of("slowpoke").length > 0, 20000, "the first slowpoke to start");
	await pi.stop();
	await sleep(1500);
	await eventually(() => childProcs("slowpoke").length === 0, 8000, "no slowpoke left");
	assert.equal(of("slowpoke").length, 1, "the queued run never started");
});

test("without a session of its own, runs still resume, and their sessions go away on quit", async () => {
	requests = [];
	const pi = startPi({}, ["--no-session"]);
	let file;
	try {
		await pi.prompt("SINGLE please");
		file = pi.toolResults().at(-1).details.runs[0].sessionFile;
		assert.ok(file.startsWith(tmpdir()), file);
		await pi.prompt("RESUME echo-1 now");
		assert.match(pi.toolResults().at(-1).text, /ECHO-RESUMED users=2/);
	} finally {
		await pi.stop();
	}
	assert.equal(existsSync(file), false);
});

test("a project's own agents wait for an explicit trust decision", async () => {
	requests = [];
	const proj = join(workDir, ".pi", "agents");
	mkdirSync(proj, { recursive: true });
	writeFileSync(join(proj, "local.md"), agentFile("local", "tools: read\n"));
	const trustFile = join(agentDir, "trust.json");
	try {
		// pi asks nothing for a .pi that holds only agents; they stay out until someone says yes.
		let pi = startPi();
		try {
			await pi.prompt("hello");
			assert.doesNotMatch(of("top").at(-1).toolDescs.subagent, /- local:/, "not listed before a decision");
			await pi.prompt("/subagents");
			const note = await pi.waitFor((m) => m.type === "extension_ui_request" && m.method === "notify" && /Agents \(/.test(m.message ?? ""));
			assert.match(note.message, /Not loaded: the agents in .*\.pi\/agents, until you trust this folder \(\/subagents trust\)/);
			await pi.prompt("/subagents trust");
			await pi.waitFor((m) => m.type === "extension_ui_request" && m.method === "notify" && /^Trusted /.test(m.message ?? ""));
			assert.equal(Object.values(JSON.parse(readFileSync(trustFile, "utf8")))[0], true, "saved in pi's trust.json");
			await pi.prompt("hello again");
			assert.match(of("top").at(-1).toolDescs.subagent, /- local: the local test agent/, "listed right away");
		} finally {
			await pi.stop();
		}
		pi = startPi();
		try {
			await pi.prompt("hello");
			assert.match(of("top").at(-1).toolDescs.subagent, /- local: the local test agent/, "and after a restart");
		} finally {
			await pi.stop();
		}
		pi = startPi({}, ["--no-approve"]);
		try {
			await pi.prompt("hello");
			assert.doesNotMatch(of("top").at(-1).toolDescs.subagent, /- local:/, "--no-approve: not listed");
		} finally {
			await pi.stop();
		}
	} finally {
		rmSync(join(workDir, ".pi"), { recursive: true, force: true });
		rmSync(trustFile, { force: true });
	}
});

test("a run in another folder does not trust that folder", async () => {
	requests = [];
	const other = mkdtempSync(join(tmpdir(), "subagents-other-"));
	mkdirSync(join(other, ".pi"));
	writeFileSync(join(other, ".pi", "APPEND_SYSTEM.md"), "FOREIGN-RULES");
	// replace mode: pi still looks for APPEND_SYSTEM.md itself, and loads the project's only if it trusts the folder.
	SCRIPT.ELSEWHERE = { agent: "replacer", task: "over there", cwd: other };
	const pi = startPi();
	try {
		await pi.prompt("ELSEWHERE run");
		const r = pi.toolResults().at(-1);
		assert.equal(r.isError, false, r.text);
		const child = of("replacer").at(-1);
		assert.match(child.sys, /^AGENT-MARK:replacer/);
		assert.doesNotMatch(child.sys, /FOREIGN-RULES/, "the other folder's .pi is not loaded");
		assert.match(child.sys, /APPEND-RULES of the user/);
	} finally {
		await pi.stop();
		delete SCRIPT.ELSEWHERE;
		rmSync(other, { recursive: true, force: true });
	}
});

test("/subagents lists agents and runs", async () => {
	requests = [];
	const pi = startPi();
	try {
		await pi.prompt("SINGLE please");
		await pi.prompt("/subagents");
		const note = await pi.waitFor((m) => m.type === "extension_ui_request" && m.method === "notify" && /Agents \(/.test(m.message ?? ""));
		assert.match(note.message, /echo \(package, skills: fix-skill\)/);
		assert.match(note.message, /boss \(package, nests\)/);
		assert.match(note.message, /needy \(package, skills: missing-skill\)\n {4}missing skills: missing-skill/);
		assert.match(note.message, /Runs in this session \(1\):\n {2}echo-1 /);
	} finally {
		await pi.stop();
	}
});
