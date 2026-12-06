/**
 * Sending as the human user: to everyone, to a group, or to one session, plus @-mention parsing.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import { randomUUID } from "node:crypto";

import { GROUP_LIMITS, normalizeGroupName, postKey, writeGroupMessage } from "./groups.ts";
import type { GroupMessage } from "./groups.ts";
import { writeLogCopyBounded } from "./log.ts";
import { displayName } from "./peers.ts";
import type { Peer, PeerState } from "./peers.ts";
import { LIMITS, writeMessage } from "./store.ts";
import type { Message, Registration } from "./store.ts";

export const USER_ID = "user";
export const STALE_MS = 3_600_000;

export type Target = { kind: "all" } | { kind: "group"; group: string } | { kind: "direct"; id: string };

export interface Recipient {
	id: string;
	label: string;
	state: PeerState;
	tcp: Registration["tcp"];
	/** The session predates the chat window: it cannot answer as the user or leave a log copy. */
	legacy: boolean;
}

export function recipientsFor(target: Target, peers: Peer[]): Recipient[] {
	const picked = peers.filter((p) => {
		if (target.kind === "all") return true;
		if (target.kind === "group") return p.reg.groups?.includes(target.group) ?? false;
		return p.reg.id === target.id;
	});
	return picked.map((p) => ({
		id: p.reg.id,
		label: displayName(p.reg),
		state: p.state,
		tcp: p.reg.tcp,
		legacy: !(p.reg.caps?.includes("user-msg") && p.reg.caps.includes("log")),
	}));
}

const ALL_WORDS = ["所有人", "all", "everyone"];

/** Characters that continue a session name; a mention ends at anything else. */
const NAME_CHAR = /[A-Za-z0-9_-]/;

function mentioned(lower: string, word: string): boolean {
	const needle = `@${word.toLowerCase()}`;
	let from = 0;
	for (;;) {
		const at = lower.indexOf(needle, from);
		if (at < 0) return false;
		from = at + 1;
		const before = at === 0 ? "" : lower[at - 1];
		if (before !== "" && !/\s/.test(before)) continue;
		const after = lower[at + needle.length];
		if (after !== undefined && NAME_CHAR.test(after)) continue;
		return true;
	}
}

/** Lower-case session names mentioned with `@name`, or `["*"]` for everyone; `[]` when none. */
export function parseMentions(text: string, names: string[]): string[] {
	if (!text.includes("@")) return [];
	const lower = text.toLowerCase();
	if (ALL_WORDS.some((w) => mentioned(lower, w))) return ["*"];
	const found: string[] = [];
	for (const name of names) {
		const n = name.toLowerCase();
		if (n !== "" && !found.includes(n) && mentioned(lower, n)) found.push(n);
	}
	return found;
}

export function isStale(sentAt: string, nowMs: number): boolean {
	const t = Date.parse(sentAt);
	if (!Number.isFinite(t)) return false;
	return nowMs - t > STALE_MS;
}

export interface SendOutcome {
	none: boolean;
	delivered: string[];
	mailbox: string[];
	offline: string[];
	/** Recipients whose own inbox write (or ring) failed: the others still got it. */
	failed: { label: string; error: string }[];
	groupKey?: string;
}

export async function sendAsUser(opts: {
	root: string;
	peers: Peer[];
	target: Target;
	text: string;
	host: string;
	job?: string;
	ring?: (id: string, tcp: NonNullable<Registration["tcp"]>, msg: Message) => Promise<boolean>;
	now?: () => Date;
}): Promise<SendOutcome> {
	const { root, peers, target, text } = opts;
	const limit = target.kind === "group" ? GROUP_LIMITS.textBytes : LIMITS.textBytes;
	const bytes = Buffer.byteLength(text, "utf8");
	if (bytes > limit) {
		throw new Error(`message is ${bytes} bytes; the limit is ${limit} bytes. Write long text into a file in the project and send its path.`);
	}
	const outcome: SendOutcome = { none: false, delivered: [], mailbox: [], offline: [], failed: [] };
	const recipients = recipientsFor(target, peers);
	if (recipients.length === 0) return { ...outcome, none: true };

	const sentAt = (opts.now ?? (() => new Date()))().toISOString();
	const from: Message["from"] = { id: USER_ID, name: USER_ID, host: opts.host, ...(opts.job ? { job: opts.job } : {}) };
	const names = recipients.map((r) => r.label);
	const mentions = target.kind === "direct" ? [] : parseMentions(text, names);
	const mentionField = mentions.length > 0 ? { mentions } : {};

	let groupKey: string | undefined;
	let audience: Message["audience"] = "all";
	let group: string | undefined;
	if (target.kind === "group") {
		const norm = normalizeGroupName(target.group);
		if (!norm.ok) throw new Error(norm.error);
		group = norm.name;
		audience = "group";
		const post: GroupMessage = { v: 1, id: randomUUID(), kind: "group", group, from, text, sentAt, origin: "user", ...mentionField };
		groupKey = await writeGroupMessage(root, post);
		outcome.groupKey = groupKey;
	} else if (target.kind === "direct") {
		audience = "direct";
	}

	// One recipient whose directory cannot be written (a deleted inbox, a full or read-only
	// filesystem) must not cost the others their message, and must be reported by name.
	let written = 0;
	for (const r of recipients) {
		const msg: Message = {
			v: 1,
			id: randomUUID(),
			kind: "send",
			from,
			to: r.id,
			text,
			sentAt,
			origin: "user",
			audience,
			...(group !== undefined ? { group, groupKey } : {}),
			...mentionField,
		};
		try {
			await writeMessage(root, msg);
			written += 1;
			if (target.kind === "direct") await writeLogCopyBounded(root, msg);
			if (r.state !== "online") {
				outcome.offline.push(r.label);
				continue;
			}
			let rung = false;
			if (opts.ring && r.tcp) {
				try {
					rung = await opts.ring(r.id, r.tcp, msg);
				} catch {
					rung = false;
				}
			}
			(rung ? outcome.delivered : outcome.mailbox).push(r.label);
		} catch (error) {
			outcome.failed.push({ label: r.label, error: error instanceof Error ? error.message : String(error) });
		}
	}

	// The window's timeline shows what went out: nothing at all reached anybody means no copy,
	// so the timeline never claims a delivery the folder did not get.
	if (target.kind === "all" && written > 0) {
		await writeLogCopyBounded(root, {
			v: 1,
			id: randomUUID(),
			kind: "send",
			from,
			to: "*",
			text,
			sentAt,
			origin: "user",
			audience: "all",
			...mentionField,
		});
	}
	return outcome;
}

export function outcomeText(outcome: SendOutcome, target: Target): string {
	if (outcome.none) return target.kind === "group" ? `#${target.group} 目前没有成员` : "目前没有会话";
	const parts: string[] = [];
	if (outcome.delivered.length > 0) parts.push(`已送达 ${outcome.delivered.join("、")}`);
	if (outcome.mailbox.length > 0) parts.push(`已放进 ${outcome.mailbox.join("、")} 的收件箱，几秒到几十秒内收到`);
	if (outcome.offline.length > 0) parts.push(`${outcome.offline.join("、")} 不在线，恢复后收到`);
	for (const f of outcome.failed) parts.push(`${f.label} 发送失败（${f.error}）`);
	return parts.join("；");
}
