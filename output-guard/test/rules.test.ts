import assert from "node:assert/strict";
import { test } from "node:test";

import {
	assistantBlockedText,
	replaceBlockedMessage,
	scanMessage,
	scanToolResultEvent,
	toolBlockedText,
} from "../extensions/output-guard/rules.ts";
import { findSshKey } from "../extensions/output-guard/scan.ts";

const PRIVATE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
const PUBLIC_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl user@host";

test("toolBlockedText and assistantBlockedText name the rule without leaking the key", () => {
	const match = findSshKey(PRIVATE_KEY)!;
	const toolText = toolBlockedText("read", match);
	assert.match(toolText, /output-guard: the output of tool "read" was blocked/);
	assert.match(toolText, /OpenSSH private key/);
	assert.match(toolText, /\/output-guard allow/);
	assert.ok(!toolText.includes("BEGIN OPENSSH PRIVATE KEY"));
	assert.match(assistantBlockedText(match), /output-guard: this assistant message was blocked/);
});

test("scanToolResultEvent checks text blocks, structuredContent and details", () => {
	const match = findSshKey(PUBLIC_KEY)!;
	assert.equal(scanToolResultEvent({ content: [{ type: "text", text: PRIVATE_KEY }] })?.kind, "openssh-private-key");
	assert.equal(
		scanToolResultEvent({ content: [{ type: "text", text: "ok" }], structuredContent: { output: PUBLIC_KEY } })?.kind,
		"ssh-public-key",
	);
	assert.equal(scanToolResultEvent({ content: [], details: { nested: [PUBLIC_KEY] } })?.kind, "ssh-public-key");
	assert.equal(scanToolResultEvent({ content: [{ type: "text", text: "normal output" }] }), undefined);
	assert.ok(match);
});

test("scanMessage covers assistant text, thinking, tool calls and tool results", () => {
	assert.equal(
		scanMessage({ role: "assistant", content: [{ type: "text", text: `here: ${PRIVATE_KEY}` }] })?.kind,
		"openssh-private-key",
	);
	assert.equal(
		scanMessage({ role: "assistant", content: [{ type: "thinking", thinking: PUBLIC_KEY }] })?.kind,
		"ssh-public-key",
	);
	assert.equal(
		scanMessage({ role: "assistant", content: [{ type: "toolCall", arguments: { content: PRIVATE_KEY } }] })?.kind,
		"openssh-private-key",
	);
	assert.equal(scanMessage({ role: "toolResult", content: [{ type: "text", text: PRIVATE_KEY }] })?.kind, "openssh-private-key");
	assert.equal(scanMessage({ role: "user", content: `mine: ${PRIVATE_KEY}` }), undefined);
	assert.equal(scanMessage({ role: "assistant", content: [{ type: "text", text: "safe" }] }), undefined);
});

test("replaceBlockedMessage keeps the role and drops the key material", () => {
	const match = findSshKey(PRIVATE_KEY)!;
	const assistant = replaceBlockedMessage(
		{
			role: "assistant",
			content: [
				{ type: "text", text: "leaked" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "cat key" } },
			],
			stopReason: "toolUse",
			api: "openai-completions",
			provider: "mock",
			model: "m",
			usage: {},
			timestamp: 1,
		},
		match,
	) as Record<string, unknown>;
	assert.equal(assistant.role, "assistant");
	assert.equal(assistant.stopReason, "stop");
	assert.deepEqual(assistant.content, [{ type: "text", text: assistantBlockedText(match) }]);
	const toolResult = replaceBlockedMessage(
		{ role: "toolResult", toolName: "read", toolCallId: "c1", content: [{ type: "text", text: PRIVATE_KEY }], details: { x: 1 } },
		match,
	) as Record<string, unknown>;
	assert.equal(toolResult.isError, true);
	assert.equal(toolResult.details, undefined);
	assert.match((toolResult.content as { text: string }[])[0].text, /blocked/);
	assert.equal(JSON.stringify(toolResult).includes("BEGIN OPENSSH PRIVATE KEY"), false);
});
