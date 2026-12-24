import { type SshKeyMatch, findSshKey, findSshKeyInValue } from "./scan.ts";

export function toolBlockedText(toolName: string, match: SshKeyMatch): string {
	return (
		`output-guard: the output of tool "${toolName}" was blocked because it contains an SSH key (${match.label}). ` +
		`No part of that output was sent to the model or stored in the session. ` +
		`Do not read or print SSH keys again; ask the user to handle the key. ` +
		`The user can run /output-guard allow to disable this check.`
	);
}

export function assistantBlockedText(match: SshKeyMatch): string {
	return (
		`output-guard: this assistant message was blocked because it contained an SSH key (${match.label}). ` +
		`Its content was replaced before it was stored or sent in later requests.`
	);
}

export function bashBlockedText(match: SshKeyMatch): string {
	return (
		`output-guard: the output of this ! command was blocked because it contains an SSH key (${match.label}). ` +
		`No part of that output was sent to the model or stored in the session. ` +
		`The user can run /output-guard allow to disable this check.`
	);
}

export function customBlockedText(match: SshKeyMatch): string {
	return `output-guard: this message was blocked because it contained an SSH key (${match.label}).`;
}

function scanContent(content: unknown): SshKeyMatch | undefined {
	if (typeof content === "string") return findSshKey(content);
	if (!Array.isArray(content)) return undefined;
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		if (b.type === "text" && typeof b.text === "string") {
			const match = findSshKey(b.text);
			if (match) return match;
		}
		if (b.type === "thinking" && typeof b.thinking === "string") {
			const match = findSshKey(b.thinking);
			if (match) return match;
		}
		if (b.type === "toolCall") {
			const match = findSshKeyInValue(b.arguments);
			if (match) return match;
		}
	}
	return undefined;
}

export function scanMessage(message: unknown): SshKeyMatch | undefined {
	if (!message || typeof message !== "object") return undefined;
	const m = message as Record<string, unknown>;
	switch (m.role) {
		case "assistant": {
			const match = scanContent(m.content);
			if (match) return match;
			return typeof m.errorMessage === "string" ? findSshKey(m.errorMessage) : undefined;
		}
		case "toolResult":
		case "custom": {
			const match = scanContent(m.content);
			if (match) return match;
			return findSshKeyInValue(m.details);
		}
		case "bashExecution":
			return typeof m.output === "string" ? findSshKey(m.output) : undefined;
		case "compactionSummary":
		case "branchSummary":
			return typeof m.summary === "string" ? findSshKey(m.summary) : undefined;
		default:
			return undefined;
	}
}

export function scanToolResultEvent(event: {
	content?: unknown;
	structuredContent?: unknown;
	details?: unknown;
}): SshKeyMatch | undefined {
	const match = scanContent(event.content);
	if (match) return match;
	return findSshKeyInValue(event.structuredContent) ?? findSshKeyInValue(event.details);
}

export function replaceBlockedMessage(message: unknown, match: SshKeyMatch): unknown {
	if (!message || typeof message !== "object") return message;
	const m = message as Record<string, unknown>;
	switch (m.role) {
		case "assistant": {
			const stopReason = m.stopReason === "error" || m.stopReason === "aborted" ? m.stopReason : "stop";
			const out: Record<string, unknown> = {
				...m,
				content: [{ type: "text", text: assistantBlockedText(match) }],
				stopReason,
			};
			if (stopReason === "error" || stopReason === "aborted") out.errorMessage = assistantBlockedText(match);
			else delete out.errorMessage;
			return out;
		}
		case "toolResult":
			return {
				...m,
				content: [{ type: "text", text: toolBlockedText(String(m.toolName ?? "tool"), match) }],
				isError: true,
				details: undefined,
			};
		case "custom": {
			const content = typeof m.content === "string" ? customBlockedText(match) : [{ type: "text", text: customBlockedText(match) }];
			return { ...m, content };
		}
		case "bashExecution":
			return { ...m, output: bashBlockedText(match) };
		case "compactionSummary":
		case "branchSummary":
			return { ...m, summary: assistantBlockedText(match) };
		default:
			return message;
	}
}
