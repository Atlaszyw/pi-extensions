import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { bashBlockedText, replaceBlockedMessage, scanMessage, scanToolResultEvent, toolBlockedText } from "./rules.ts";
import { findSshKey } from "./scan.ts";
import { GUARD_MODES, type GuardMode, loadGuardSettings, updateGuardSettings } from "./settings.ts";

const NAME = "output-guard";
const TAG = "[output-guard]";
const PROMPT =
	"Output guard is on: any tool output, assistant output, or ! bash output containing SSH key material " +
	"(OpenSSH/PEM/PuTTY private keys or SSH public key lines) is blocked and replaced with an error before it reaches the conversation or session. " +
	"Do not read or print SSH private keys (.ssh/id_*, *.pem, *.ppk); use ssh-agent or ask the user to handle the key. " +
	"If the user explicitly needs the raw output, they can run /output-guard allow.";

const MODE_LABEL: Record<GuardMode, string> = {
	block: "block: SSH key material in outputs is blocked",
	allow: "allow: outputs are not checked",
};

export function registerOutputGuard(pi: ExtensionAPI, settingsFile: () => string) {
	function current(): { mode: GuardMode; source: "config" | "default"; error?: string } {
		try {
			const mode = loadGuardSettings(settingsFile()).mode;
			return mode ? { mode, source: "config" } : { mode: "block", source: "default" };
		} catch (err) {
			return { mode: "block", source: "default", error: (err as Error).message };
		}
	}

	pi.on("tool_result", async (event, ctx) => {
		if (current().mode !== "block") return;
		const match = scanToolResultEvent(event);
		if (!match) return;
		ctx.ui.notify(`${TAG} blocked output of ${event.toolName}: ${match.label}`, "warning");
		return {
			content: [{ type: "text", text: toolBlockedText(event.toolName, match) }],
			details: null,
			isError: true,
		};
	});

	pi.on("message_end", async (event, ctx) => {
		if (current().mode !== "block") return;
		const match = scanMessage(event.message);
		if (!match) return;
		const message = event.message as { role?: string };
		if (message.role === "user" || message.role === "system") return;
		ctx.ui.notify(`${TAG} blocked output: ${match.label}`, "warning");
		return { message: replaceBlockedMessage(event.message, match) as typeof event.message };
	});

	pi.on("user_bash", (event, ctx) => {
		if (current().mode !== "block") return;
		const local = createLocalBashOperations();
		return {
			operations: {
				async exec(command, cwd, options) {
					const chunks: Buffer[] = [];
					const deliver = (forceBlock: boolean) => {
						const output = Buffer.concat(chunks).toString("utf8");
						const match = forceBlock ? findSshKey(output) : undefined;
						if (match) {
							ctx.ui.notify(`${TAG} blocked output of ! command: ${match.label}`, "warning");
							options.onData(Buffer.from(bashBlockedText(match), "utf8"));
							return;
						}
						for (const chunk of chunks) options.onData(chunk);
					};
					try {
						const result = await local.exec(command, cwd, {
							...options,
							onData: (data) => chunks.push(data),
						});
						deliver(true);
						return result;
					} catch (err) {
						deliver(true);
						throw err;
					}
				},
			},
		};
	});

	pi.on("before_agent_start", (event) => {
		const { [NAME]: _stale, ...sections } = event.systemPromptOptions.sections ?? {};
		event.systemPromptOptions.sections = current().mode === "block" ? { ...sections, [NAME]: PROMPT } : sections;
	});

	function status(): string {
		const { mode, source, error } = current();
		const where = source === "config" ? "output-guard.json" : "default";
		return `${TAG} now: ${MODE_LABEL[mode]} (from ${where})${error ? `\nInvalid settings file: ${error}` : ""}`;
	}

	pi.registerCommand(NAME, {
		description: "Output guard: /output-guard [block | allow | status]",
		getArgumentCompletions: (prefix: string) => {
			const items = [...GUARD_MODES, "status"]
				.filter((v) => v.startsWith(prefix.trim()))
				.map((v) => ({ value: v, label: v }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			let arg = args.trim().toLowerCase();
			if (arg === "status" || (!arg && !ctx.hasUI)) {
				ctx.ui.notify(status(), "info");
				return;
			}
			if (!arg) {
				const labels = GUARD_MODES.map((m) => MODE_LABEL[m]);
				const choice = await ctx.ui.select("Output guard", labels);
				if (!choice) return;
				arg = GUARD_MODES[labels.indexOf(choice)] ?? "";
			}
			if (!(GUARD_MODES as readonly string[]).includes(arg)) {
				ctx.ui.notify(`${TAG} unknown ${arg}; use block, allow or status`, "warning");
				return;
			}
			try {
				updateGuardSettings(settingsFile(), { mode: arg as GuardMode });
			} catch (err) {
				ctx.ui.notify(`${TAG} not saved: ${(err as Error).message}`, "error");
				return;
			}
			ctx.ui.notify(`${TAG} changed to ${MODE_LABEL[arg as GuardMode]}`, "info");
		},
	});
}
