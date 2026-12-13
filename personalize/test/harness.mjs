/** Drive a real pi process in RPC mode with the personalize extension loaded. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const EXTENSION = join(ROOT, "extensions", "personalize", "index.ts");

/**
 * @param {{ agentDir: string, workDir: string, model: string, args?: string[], env?: Record<string,string>, timeoutMs?: number }} opts
 */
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
		{ cwd: workDir, env: { ...process.env, PI_COMPACTION_MODEL: "", ...env }, stdio: ["pipe", "pipe", "pipe"] },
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
		// Cancel any dialog an extension opens; tests never expect one.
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

	/** Send a prompt and wait until pi has fully settled (or the command was handled inline). */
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

	/** Error text of assistant messages that failed (e.g. provider 401). */
	const assistantErrors = () =>
		events
			.filter((m) => m.type === "message_end" && m.message?.role === "assistant" && m.message.errorMessage)
			.map((m) => m.message.errorMessage);

	const stop = () =>
		new Promise((ok) => {
			if (child.exitCode !== null) return ok();
			child.on("exit", ok);
			child.stdin.end();
			setTimeout(() => child.kill("SIGTERM"), 3000).unref();
		});

	return { pid: child.pid, send, prompt, waitFor, events, notifications, assistantErrors, stop, stderr: () => stderr };
}
