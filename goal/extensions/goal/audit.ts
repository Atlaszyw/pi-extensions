import { spawn } from "node:child_process";

import { formatGoalSummary, type Goal } from "./store.ts";

export interface VerifyResult {
	ok: boolean;
	exitCode: number | null;
	output: string;
	aborted?: boolean;
	timedOut?: boolean;
}

export interface AuditVerdict {
	approved: boolean;
	feedback: string;
}

export interface AuditRunOptions {
	summary?: string;
	piBin?: string;
	provider?: string;
	model?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
}

export interface AuditRunResult extends AuditVerdict {
	aborted?: boolean;
	timedOut?: boolean;
	exitCode: number | null;
}

const MAX_CAPTURE_CHARS = 12000;
const MAX_FEEDBACK_CHARS = 4000;

function trimTail(text: string, limit: number): string {
	const cleaned = text.trim();
	if (cleaned.length <= limit) return cleaned;
	return `…\n${cleaned.slice(cleaned.length - limit)}`;
}

function killTree(pid: number | undefined): void {
	if (!pid) return;
	try {
		if (process.platform !== "win32") process.kill(-pid, "SIGTERM");
		else process.kill(pid, "SIGTERM");
	} catch {
		try {
			process.kill(pid, "SIGTERM");
		} catch {}
	}
}

function runProcess(
	command: string,
	args: string[],
	cwd: string,
	signal: AbortSignal | undefined,
	timeoutMs: number,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; aborted: boolean; timedOut: boolean }> {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve({ exitCode: null, stdout: "", stderr: "aborted", aborted: true, timedOut: false });
			return;
		}
		const child = spawn(command, args, {
			cwd,
			detached: process.platform !== "win32",
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PI_OFFLINE: process.env.PI_OFFLINE ?? "1" },
		});

		let stdout = "";
		let stderr = "";
		let aborted = false;
		let timedOut = false;
		let settled = false;

		const append = (buf: string, chunk: Buffer): string => {
			const next = buf + chunk.toString("utf8");
			return next.length > MAX_CAPTURE_CHARS * 2 ? next.slice(next.length - MAX_CAPTURE_CHARS * 2) : next;
		};

		child.stdout?.on("data", (c: Buffer) => {
			stdout = append(stdout, c);
		});
		child.stderr?.on("data", (c: Buffer) => {
			stderr = append(stderr, c);
		});

		const finish = (exitCode: number | null) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve({ exitCode, stdout, stderr, aborted, timedOut });
		};

		const onAbort = () => {
			aborted = true;
			killTree(child.pid);
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const timer =
			timeoutMs > 0
				? setTimeout(() => {
						timedOut = true;
						killTree(child.pid);
					}, timeoutMs)
				: undefined;
		timer?.unref?.();

		child.on("error", (err) => {
			stderr = `${stderr}\n${err.message}`.trim();
			finish(null);
		});
		child.on("close", (code) => {
			finish(code);
		});
	});
}

export async function runVerifyCommand(
	cmd: string,
	cwd: string,
	signal?: AbortSignal,
	timeoutMs = 120_000,
): Promise<VerifyResult> {
	const res = await runProcess("sh", ["-c", cmd], cwd, signal, timeoutMs);
	const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
	if (res.aborted) {
		return { ok: false, exitCode: res.exitCode, output: "Verify command aborted.", aborted: true };
	}
	if (res.timedOut) {
		return {
			ok: false,
			exitCode: res.exitCode,
			output: `Verify command timed out after ${Math.round(timeoutMs / 1000)}s.\n${trimTail(combined, MAX_FEEDBACK_CHARS)}`.trim(),
			timedOut: true,
		};
	}
	return {
		ok: res.exitCode === 0,
		exitCode: res.exitCode,
		output: trimTail(combined, MAX_FEEDBACK_CHARS),
	};
}

export function buildAuditPrompt(goal: Goal, summary?: string): string {
	const claim = summary?.trim() ? summary.trim() : "(no completion summary provided)";
	return [
		"You are an independent completion auditor. Verify whether the goal below is genuinely complete in the current workspace.",
		"Do NOT trust the agent's completion claim on its own — inspect the actual files, git diff, or run read-only checks/tests as needed.",
		"Do NOT edit or write any files.",
		"",
		formatGoalSummary(goal),
		"",
		"Agent's completion claim (unverified):",
		claim,
		"",
		"Decision format (REQUIRED):",
		"- If all requirements in the objective are genuinely met, end your response with:",
		"  <approved/>",
		"- If anything is missing, broken, untested, or unverified, end your response with:",
		"  <rejected>",
		"  Concise bullet list of concrete gaps to fix.",
		"  </rejected>",
	].join("\n");
}

export function parseAuditVerdict(output: string): AuditVerdict {
	const trimmed = output.trim();
	if (!trimmed) {
		return { approved: false, feedback: "Auditor returned an empty response." };
	}
	const rejectedMatch = trimmed.match(/<rejected>([\s\S]*?)<\/rejected>/i);
	if (rejectedMatch) {
		const body = trimTail(rejectedMatch[1] ?? "", MAX_FEEDBACK_CHARS);
		return { approved: false, feedback: body || "Auditor rejected completion without details." };
	}
	if (/<disapproved\s*\/?>/i.test(trimmed)) {
		const cleaned = trimTail(trimmed.replace(/<\/?disapproved\s*\/?>/gi, ""), MAX_FEEDBACK_CHARS);
		return { approved: false, feedback: cleaned || "Auditor disapproved completion." };
	}
	if (/<approved\s*\/>/i.test(trimmed) || /<approved>[\s\S]*?<\/approved>/i.test(trimmed)) {
		const cleaned = trimTail(trimmed.replace(/<\/?approved\s*\/?>/gi, ""), MAX_FEEDBACK_CHARS);
		return { approved: true, feedback: cleaned || "Approved." };
	}
	return {
		approved: false,
		feedback: `Auditor did not emit <approved/> or <rejected>:\n${trimTail(trimmed, MAX_FEEDBACK_CHARS)}`,
	};
}

export async function runIndependentAudit(goal: Goal, cwd: string, options: AuditRunOptions = {}): Promise<AuditRunResult> {
	const piBin = options.piBin?.trim() || process.env.PI_GOAL_PI_BIN?.trim() || "pi";
	const timeoutMs = options.timeoutMs ?? 180_000;
	const args: string[] = [
		"-p",
		"--no-session",
		"--no-extensions",
		"--no-mcp",
		"--no-skills",
		"--no-prompt-templates",
		"--no-themes",
		"--tools",
		"read,bash,grep,find,ls",
	];
	const modelOverride = options.model?.trim();
	const providerOverride = options.provider?.trim();
	if (modelOverride) {
		if (providerOverride && !modelOverride.includes("/")) {
			args.push("--provider", providerOverride);
		}
		args.push("--model", modelOverride);
	}
	args.push("--", buildAuditPrompt(goal, options.summary));

	const res = await runProcess(piBin, args, cwd, options.signal, timeoutMs);
	if (res.aborted) {
		return { approved: false, feedback: "Independent audit aborted.", aborted: true, exitCode: res.exitCode };
	}
	if (res.timedOut) {
		return {
			approved: false,
			feedback: `Independent audit timed out after ${Math.round(timeoutMs / 1000)}s.`,
			timedOut: true,
			exitCode: res.exitCode,
		};
	}
	if (res.exitCode !== 0 && !res.stdout.trim()) {
		const errText = trimTail(res.stderr || `auditor exited with code ${String(res.exitCode)}`, MAX_FEEDBACK_CHARS);
		return { approved: false, feedback: `Independent audit failed to run: ${errText}`, exitCode: res.exitCode };
	}
	const verdict = parseAuditVerdict(res.stdout);
	return { ...verdict, exitCode: res.exitCode };
}
