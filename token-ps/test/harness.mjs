import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const EXTENSION = join(ROOT, "extensions", "token-ps", "index.ts");

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(text) {
	return typeof text === "string" ? text.replace(ANSI_RE, "") : text;
}

export function startPi({ agentDir, workDir, model, args = [], env = {}, timeoutMs = 30000 }) {
	const child = spawn(
		"pi",
		[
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
			model,
			...args,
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

	const waitFor = (match, ms = timeoutMs) =>
		new Promise((ok, fail) => {
			const hit = events.find(match);
			if (hit) return ok(hit);
			const timer = setTimeout(() => fail(new Error(`timeout waiting for event\nstderr:\n${stderr}`)), ms);
			waiters.push({ match, resolve: (m) => (clearTimeout(timer), ok(m)) });
		});

	let seq = 0;
	const send = async (cmd) => {
		const id = `t${++seq}`;
		child.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`);
		return waitFor((m) => m.type === "response" && m.id === id);
	};

	const prompt = async (message) => {
		const settledBefore = events.filter((m) => m.type === "agent_settled").length;
		const res = await send({ type: "prompt", message });
		assert.equal(res.success, true, `prompt rejected: ${JSON.stringify(res)}`);
		if (res.data?.disposition === "handled") return res;
		await waitFor(() => events.filter((m) => m.type === "agent_settled").length > settledBefore);
		return res;
	};

	const notifications = () =>
		events.filter((m) => m.type === "extension_ui_request" && m.method === "notify").map((m) => m.message);

	const statuses = (key = "token-ps") =>
		events
			.filter((m) => m.type === "extension_ui_request" && m.method === "setStatus" && m.statusKey === key)
			.map((m) => (m.statusText === undefined ? undefined : stripAnsi(m.statusText)));

	const stop = () =>
		new Promise((ok) => {
			if (child.exitCode !== null) return ok();
			child.on("exit", ok);
			child.stdin.end();
			setTimeout(() => child.kill("SIGTERM"), 3000).unref();
		});

	return { pid: child.pid, send, prompt, waitFor, events, notifications, statuses, stop, stderr: () => stderr };
}
