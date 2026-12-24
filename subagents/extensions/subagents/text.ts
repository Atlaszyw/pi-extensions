/** Run records and the text shown for them. */
import { capText, formatDuration, type RunStatus, type Usage } from "./core.ts";

export interface RunView {
	id: string;
	agent: string;
	task: string;
	resumed: boolean;
	status: RunStatus;
	startedAt?: number;
	endedAt?: number;
	activity: string[];
	output: string;
	error?: string;
	usage: Usage;
	model?: string;
	sessionFile?: string;
	processId?: string;
}

export interface Details {
	runs: RunView[];
	/** Every run failed (or the call was refused): the tool result is marked as an error. */
	failed?: boolean;
}

/** What a finished run leaves behind for resume (also saved as a session entry). */
export interface RunRecord {
	id: string;
	agent: string;
	cwd: string;
	sessionFile: string;
}

export interface Job {
	agent?: string;
	resume?: string;
	task: string;
	cwd?: string;
	background?: boolean;
}

export const isDone = (s: RunStatus) => s === "completed" || s === "failed" || s === "aborted";
export const isFailed = (s: RunStatus) => s === "failed" || s === "aborted";

/** A copy for details; its output is already capped (the whole answer lives in the child session). */
export function slim(v: RunView): RunView {
	return { ...v, activity: [...v.activity] };
}

/** First non-empty line of markdown, without its heading, list and emphasis marks. */
export function plainLine(md: string): string {
	const line = md.split("\n").map((l) => l.trim()).find((l) => l && !/^(```|---+$)/.test(l)) ?? "";
	const t = line.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "").replace(/\*\*|__|`/g, "");
	return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}

export function progressLine(views: RunView[]): string {
	const count = (f: (s: RunStatus) => boolean) => views.filter((v) => f(v.status)).length;
	return `subagents: ${count(isDone)}/${views.length} done, ${count((s) => s === "running")} running, ${count((s) => s === "queued")} queued`;
}

export function formatRunText(v: RunView, full: string, maxBytes: number): string {
	const time = v.startedAt ? ` in ${formatDuration((v.endedAt ?? Date.now()) - v.startedAt)}` : "";
	const turns = v.usage.turns ? `, ${v.usage.turns} turn${v.usage.turns > 1 ? "s" : ""}` : "";
	const proc = v.processId ? ` · process ${v.processId}` : "";
	const head = `## ${v.id} (${v.agent}) ${v.status}${time}${turns}${proc}`;
	const parts = [head];
	if (v.error) parts.push(`Error: ${v.error}`);
	if (full.trim()) {
		const { text, cut } = capText(full.trim(), maxBytes);
		parts.push(text);
		if (cut) parts.push(`[answer cut at ${Math.round(maxBytes / 1024)} KB; the whole run is in ${v.sessionFile ?? "its session"}]`);
	} else if (!v.error) parts.push("(no answer)");
	return parts.join("\n\n");
}
