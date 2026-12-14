/**
 * Feature: the model does not add comments to code. An edit or write that leaves a code file with
 * more comment lines than before is rejected before it reaches the disk; the model is told which
 * lines and resubmits without them. The system prompt says so up front, to spare the retries.
 * comment-scan.ts decides what is a comment.
 *
 * Settings: "comments": "block" | "allow" in personalize.json, set with /comments; default block.
 * Files written through bash (heredocs, sed -i, scripts) are not seen.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { type Change, type CommentLine, judgeChange } from "./comment-scan.ts";
import { COMMENT_MODES, type CommentMode, type SettingsStore } from "./settings.ts";

const NAME = "comments";
const TAG = "[comments]";
const MAX_LISTED = 5;
const PROMPT =
	"Do not add comments when writing or editing code: no new comment lines, docstrings or trailing comments. " +
	"Rewording or removing existing comments is fine. " +
	"Tool directives are not comments and are fine to write: a shebang, lint, type-checker and formatter pragmas " +
	"(# noqa, // eslint-disable-next-line, // @ts-expect-error), synthesis and coverage directives " +
	"(// synthesis translate_off, // coverage off). " +
	"An edit or write that adds comments to a code file is rejected. " +
	"If the user explicitly asks for a comment, say that comments are blocked in this session and that running /comments allow lifts the block.";

const MODE_LABEL: Record<CommentMode, string> = {
	block: "block: edits that add comments are rejected",
	allow: "allow: comments are not checked",
};

/** A tool's path argument as pi's edit and write tools resolve it. */
function resolveToolPath(path: string, cwd: string): string {
	const p = path.startsWith("@") ? path.slice(1) : path;
	if (p === "~") return homedir();
	if (p.startsWith("~/")) return join(homedir(), p.slice(2));
	return isAbsolute(p) ? p : resolve(cwd, p);
}

export function rejection(tool: string, path: string, added: readonly CommentLine[]): string {
	const listed = added.slice(0, MAX_LISTED).map((c) => `  ${c.line > 0 ? `L${c.line}: ` : ""}${c.source}`);
	if (added.length > MAX_LISTED) listed.push(`  … and ${added.length - MAX_LISTED} more`);
	return [
		`personalize: ${tool} of ${path} rejected: it adds ${added.length} comment line(s):`,
		...listed,
		"The user does not want comments added to code (this includes docstrings and trailing comments). " +
			"Resubmit the change without them. Rewording or removing existing comments is fine. " +
			"If a listed line is code rather than a comment, do not change it to satisfy this check; tell the user, who can run /comments allow.",
	].join("\n");
}

function changeOf(toolName: string, input: Record<string, unknown>): Change | undefined {
	if (toolName === "write") return typeof input.content === "string" ? { kind: "write", content: input.content } : undefined;
	if (!Array.isArray(input.edits)) return undefined;
	const edits = input.edits.filter(
		(e): e is { oldText: string; newText: string } =>
			typeof e === "object" && e !== null && typeof e.oldText === "string" && typeof e.newText === "string",
	);
	return { kind: "edit", edits };
}

export function registerCommentGuard(pi: ExtensionAPI, store: SettingsStore) {
	function current(): { mode: CommentMode; source: "config" | "default"; error?: string } {
		try {
			const mode = store.load().comments;
			return mode ? { mode, source: "config" } : { mode: "block", source: "default" };
		} catch (err) {
			return { mode: "block", source: "default", error: (err as Error).message };
		}
	}

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		if (current().mode !== "block") return;
		const input = event.input as Record<string, unknown>;
		if (typeof input.path !== "string") return;
		const change = changeOf(event.toolName, input);
		if (!change) return;
		const file = resolveToolPath(input.path, ctx.cwd);
		const original = await readFile(file, "utf8").catch(() => undefined);
		const added = judgeChange(file, original, change);
		if (added.length === 0) return;
		return { block: true, reason: rejection(event.toolName, input.path, added) };
	});

	pi.on("before_agent_start", (event) => {
		const { comments: _stale, ...sections } = event.systemPromptOptions.sections ?? {};
		event.systemPromptOptions.sections = current().mode === "block" ? { ...sections, comments: PROMPT } : sections;
	});

	function status(): string {
		const { mode, source, error } = current();
		const where = source === "config" ? "personalize.json" : "default";
		return `${TAG} now: ${MODE_LABEL[mode]} (from ${where})${error ? `\nInvalid settings file: ${error}` : ""}`;
	}

	pi.registerCommand(NAME, {
		description: "Comment guard: /comments [block | allow | status]",
		getArgumentCompletions: (prefix: string) => {
			const items = [...COMMENT_MODES, "status"]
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
				const labels = COMMENT_MODES.map((m) => MODE_LABEL[m]);
				const choice = await ctx.ui.select("Comment guard", labels);
				if (!choice) return;
				arg = COMMENT_MODES[labels.indexOf(choice)] ?? "";
			}
			if (!(COMMENT_MODES as readonly string[]).includes(arg)) {
				ctx.ui.notify(`${TAG} unknown ${arg}; use block, allow or status`, "warning");
				return;
			}
			try {
				store.update({ comments: arg as CommentMode });
			} catch (err) {
				ctx.ui.notify(`${TAG} not saved: ${(err as Error).message}`, "error");
				return;
			}
			ctx.ui.notify(`${TAG} changed to ${MODE_LABEL[arg as CommentMode]}`, "info");
		},
	});
}
