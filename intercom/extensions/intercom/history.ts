/** What intercom reads back from the session record on start and resume: seen ids, open asks, the predecessor link. */
import { GROUP_MESSAGE_TYPE } from "./groupchat.ts";
import { isLink, type Message } from "./store.ts";

export const MESSAGE_TYPE = "intercom";
export const REPLY_ENTRY = "intercom-reply";
export const REPLIED_ENTRY = "intercom-replied";
export const CONTROL_ENTRY = "intercom-control";
export const PREDECESSOR_ENTRY = "intercom-predecessor";

const ASK_RESTORE_MS = 24 * 3600_000;

export interface HistorySink {
	seen: { add(id: string): void };
	pending: { add(msg: Message, atMs: number): void; answered(askId: string): void };
	reg: { predecessor?: { id: string; rev: number } };
}

/**
 * One of our messages (point-to-point, or a group digest) came after the model's last message:
 * the model has not read it. Entries that never reach the model (state records, labels, the
 * session name) are looked past; anything else that is a message ends the search. With
 * `pastAborted`, so is the empty assistant message pi writes when the user stops a run: the
 * model never answered what came before it.
 */
export function oursAfterLastMessage(branch: unknown[], opts: { pastAborted?: boolean } = {}): boolean {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i] as { type?: unknown; customType?: unknown; message?: { role?: unknown; stopReason?: unknown } } | undefined;
		if (!entry || typeof entry !== "object") continue;
		if (opts.pastAborted && entry.type === "message" && entry.message?.role === "assistant" && entry.message.stopReason === "aborted") {
			continue;
		}
		if (entry.type === "custom_message") {
			if (entry.customType === MESSAGE_TYPE || entry.customType === GROUP_MESSAGE_TYPE) return true;
			continue;
		}
		if (entry.type === "custom" || entry.type === "label" || entry.type === "session_info") continue;
		if (entry.type === "model_change" || entry.type === "thinking_level_change") continue;
		return false;
	}
	return false;
}

/** Ids of intercom messages already written into this session's record. */
export function recordedMessageIds(entries: unknown[]): Set<string> {
	const ids = new Set<string>();
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as { type?: unknown; customType?: unknown; details?: unknown };
		if (entry.type !== "custom_message" || entry.customType !== MESSAGE_TYPE) continue;
		const details = entry.details as Message | undefined;
		if (typeof details?.id === "string") ids.add(details.id);
	}
	return ids;
}

/** Rebuild the dedupe set and the unanswered asks from the session record. */
export function restoreHistory(entries: unknown[], sink: HistorySink, now = Date.now()): void {
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as { type?: unknown; customType?: unknown; details?: unknown; data?: unknown; timestamp?: unknown };
		const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
		const nowMs = Number.isFinite(at) ? at : now;
		if (entry.type === "custom_message" && entry.customType === MESSAGE_TYPE) {
			const details = entry.details as Message | undefined;
			if (!details || typeof details.id !== "string" || details.v !== 1) continue;
			sink.seen.add(details.id);
			// An ask older than a day is not something a peer still waits on; restoring it would
			// let a later `reply` without `to` answer a question nobody listens to.
			if (details.kind === "ask" && now - nowMs < ASK_RESTORE_MS) sink.pending.add(details, nowMs);
			continue;
		}
		if (entry.type !== "custom") continue;
		const data = entry.data as { id?: unknown; replyTo?: unknown } | undefined;
		if (entry.customType === REPLY_ENTRY && typeof data?.id === "string") sink.seen.add(data.id);
		if (entry.customType === CONTROL_ENTRY && typeof data?.id === "string") sink.seen.add(data.id);
		if (entry.customType === PREDECESSOR_ENTRY && isLink(entry.data)) sink.reg.predecessor = { id: entry.data.id, rev: entry.data.rev };
		if (entry.customType === REPLIED_ENTRY && typeof data?.replyTo === "string") sink.pending.answered(data.replyTo);
	}
}
