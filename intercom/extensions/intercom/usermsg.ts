/**
 * Sending as the human user: to everyone, to a group, or to one session, plus @-mention parsing.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import { randomUUID } from "node:crypto";

import { GROUP_LIMITS, normalizeGroupName, postKey, writeGroupMessage } from "./groups.ts";
import type { GroupMessage } from "./groups.ts";
import { writeLogCopyBounded } from "./log.ts";
import { ALL_WORDS, displayName } from "./peers.ts";
import type { Peer, PeerState } from "./peers.ts";
import { LIMITS, writeMessage } from "./store.ts";
import type { Message, Registration } from "./store.ts";

export const USER_ID = "user";
export const STALE_MS = 3_600_000;

export type Target = { kind: "all" } | { kind: "group"; group: string } | { kind: "direct"; id: string };

/**
 * A direct target moved on to the session that took it over after a /new (the roster's
 * redirects): to the user it is the same member. Other targets are returned as they are.
 */
export function followTakeover(target: Target, redirects: ReadonlyMap<string, string>): Target {
	if (target.kind !== "direct") return target;
	const now = redirects.get(target.id);
	return now !== undefined && now !== target.id ? { kind: "direct", id: now } : target;
}

/** Each group's members as the roster resolves them now: group name → session ids. */
export type GroupMembers = ReadonlyMap<string, readonly string[]>;

export interface Recipient {
	id: string;
	label: string;
	state: PeerState;
	tcp: Registration["tcp"];
	/** The session predates the chat window: it cannot answer as the user or leave a log copy. */
	legacy: boolean;
}

/** One session as the window lists it: label, state, and whether it predates the chat window. */
function toRecipient(p: Peer): Recipient {
	return {
		id: p.reg.id,
		label: displayName(p.reg),
		state: p.state,
		tcp: p.reg.tcp,
		legacy: !(p.reg.caps?.includes("user-msg") && p.reg.caps.includes("log")),
	};
}

/**
 * What the window's top bar lists: the sessions running now (heartbeat seen), in tracker order.
 * One that exited, or whose heartbeat stopped (a job killed with bkill never writes "exited"),
 * is not shown, though a send to everyone still reaches a silent one (see recipientsFor).
 */
export function roster(peers: Peer[]): Recipient[] {
	return peers.filter((p) => p.state === "online").map(toRecipient);
}

/**
 * Whether this target names this session at all, before anything about its state is applied. A
 * group's members come from the roster, never from a registration (older versions listed the
 * groups a session joined there).
 */
function inTarget(target: Target, p: Peer, members: GroupMembers): boolean {
	if (target.kind === "direct") return p.reg.id === target.id;
	if (target.kind === "all") return true;
	return members.get(target.group)?.includes(p.reg.id) ?? false;
}

/**
 * Who a send reaches. "everyone" and a group mean the sessions that are currently working: a session
 * that exited normally is left out (it would carry the instruction into a resume that may never
 * happen), while a silent one stays — a stuck node or NFS lag can look like a silent session, and
 * skipping a live session would lose the message. A direct send still reaches an exited session.
 * The window's top bar does not use this: it lists the whole roster (see `roster`).
 */
export function recipientsFor(target: Target, peers: Peer[], members: GroupMembers): Recipient[] {
	return peers
		.filter((p) => inTarget(target, p, members) && (target.kind === "direct" || p.state !== "exited"))
		.map(toRecipient);
}

/**
 * The labels of the sessions a send of this target leaves out because they have exited, in peer
 * order. A direct send leaves nobody out: it can be aimed at an exited session on purpose.
 */
export function skippedFor(target: Target, peers: Peer[], members: GroupMembers): string[] {
	if (target.kind === "direct") return [];
	return peers.filter((p) => p.state === "exited" && inTarget(target, p, members)).map((p) => displayName(p.reg));
}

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
	/** Sessions left out of an "all" or group send because they had exited. */
	skipped: string[];
	groupKey?: string;
}

export async function sendAsUser(opts: {
	root: string;
	peers: Peer[];
	/** Group members as the roster resolves them (for a group target). */
	members: GroupMembers;
	target: Target;
	text: string;
	host: string;
	job?: string;
	ring?: (id: string, tcp: NonNullable<Registration["tcp"]>, msg: Message) => Promise<boolean>;
	now?: () => Date;
}): Promise<SendOutcome> {
	const { root, peers, members, target, text } = opts;
	const limit = target.kind === "group" ? GROUP_LIMITS.textBytes : LIMITS.textBytes;
	const bytes = Buffer.byteLength(text, "utf8");
	if (bytes > limit) {
		throw new Error(`message is ${bytes} bytes; the limit is ${limit} bytes. Write long text into a file in the project and send its path.`);
	}
	const outcome: SendOutcome = {
		none: false,
		delivered: [],
		mailbox: [],
		offline: [],
		failed: [],
		skipped: skippedFor(target, peers, members),
	};
	const recipients = recipientsFor(target, peers, members);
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
	if (outcome.none) {
		const group = target.kind === "group";
		if (outcome.skipped.length === 0) return group ? `#${target.group} has no members` : "No sessions";
		const who = outcome.skipped.join(", ");
		return `${group ? `#${target.group} has no running members` : "No running sessions"}; skipped ${who}, which exited`;
	}
	const parts: string[] = [];
	if (outcome.delivered.length > 0) parts.push(`delivered to ${outcome.delivered.join(", ")}`);
	if (outcome.mailbox.length > 0) parts.push(`left in the inbox of ${outcome.mailbox.join(", ")}, read within seconds to a minute`);
	if (outcome.offline.length > 0) parts.push(`${outcome.offline.join(", ")} offline, gets it when back`);
	for (const f of outcome.failed) parts.push(`sending to ${f.label} failed (${f.error})`);
	if (outcome.skipped.length > 0) parts.push(`skipped ${outcome.skipped.join(", ")}, which exited`);
	return parts.join("; ");
}
