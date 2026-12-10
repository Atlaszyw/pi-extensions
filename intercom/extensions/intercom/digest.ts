/**
 * Unread tracking and wake scheduling for group chat. Pure in-memory logic, no I/O.
 *
 * What is unread is decided by keys, never by time: a post whose `sentAt` is older than ones
 * already seen but that shows up in a listing later (clock skew, NFS lag) is still unread.
 */
import type { GroupMessage } from "./groups.ts";

export const GROUP_DIGEST = { quietMs: 30_000, maxWaitMs: 120_000, wakeGapMs: 300_000, maxWakes: 12, forceMs: 600_000 } as const;

export interface DigestTiming {
	quietMs: number;
	maxWaitMs: number;
	wakeGapMs: number;
	maxWakes: number;
	/**
	 * A post unread this long is pushed whatever holds it back: into an idle session despite a
	 * pause, an Esc hold or the wake gap, or into the turn a busy session is running.
	 */
	forceMs: number;
}

export interface Unread {
	group: string;
	key: string;
	msg: GroupMessage;
	/** Local time this session first read the post. */
	arrivedAt: number;
}

interface GroupState {
	seen: Set<string>;
	unread: Map<string, Unread>;
	bad: Set<string>;
}

export class GroupBook {
	private readonly selfId: string;
	private readonly groups = new Map<string, GroupState>();

	constructor(selfId: string) {
		this.selfId = selfId;
	}

	joined(): string[] {
		return [...this.groups.keys()].sort();
	}

	isJoined(group: string): boolean {
		return this.groups.has(group);
	}

	join(group: string, existingKeys: string[]): void {
		if (this.groups.has(group)) return;
		this.groups.set(group, { seen: new Set(existingKeys), unread: new Map(), bad: new Set() });
	}

	leave(group: string): void {
		this.groups.delete(group);
	}

	markSeen(group: string, keys: string[]): void {
		const state = this.groups.get(group);
		if (!state) return;
		for (const key of keys) {
			state.seen.add(key);
			state.unread.delete(key);
		}
	}

	toRead(group: string, listed: string[]): string[] {
		const state = this.groups.get(group);
		if (!state) return [];
		return listed.filter((key) => !state.seen.has(key) && !state.unread.has(key) && !state.bad.has(key));
	}

	addMessage(group: string, key: string, msg: GroupMessage, nowMs: number): void {
		const state = this.groups.get(group);
		if (!state) return;
		if (msg.from.id === this.selfId || msg.origin === "user") {
			state.seen.add(key);
			return;
		}
		if (state.seen.has(key) || state.unread.has(key)) return;
		state.unread.set(key, { group, key, msg, arrivedAt: nowMs });
	}

	/** True the first time a key is reported bad, so the caller warns once. */
	markBad(group: string, key: string): boolean {
		const state = this.groups.get(group);
		if (!state || state.bad.has(key)) return false;
		state.bad.add(key);
		return true;
	}

	unread(group?: string): Unread[] {
		const out: Unread[] = [];
		for (const [name, state] of this.groups) {
			if (group === undefined || group === name) out.push(...state.unread.values());
		}
		return out.sort((a, b) => compare(a.msg.sentAt, b.msg.sentAt) || compare(a.msg.id, b.msg.id));
	}

	counts(): Map<string, number> {
		const out = new Map<string, number>();
		for (const [name, state] of this.groups) {
			if (state.unread.size > 0) out.set(name, state.unread.size);
		}
		return out;
	}

	/** Forget keys whose files are gone, so the sets follow the (retention-bounded) directory. */
	prune(group: string, listed: string[]): void {
		const state = this.groups.get(group);
		if (!state) return;
		const present = new Set(listed);
		for (const set of [state.seen, state.bad]) {
			for (const key of set) if (!present.has(key)) set.delete(key);
		}
	}
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export type GroupRecord =
	| { v: 1; sid: string; op: "join"; group: string; seen: string[] }
	| { v: 1; sid: string; op: "leave"; group: string }
	| { v: 1; sid: string; op: "seen"; group: string; keys: string[] };

export interface DigestDetails {
	v: 1;
	sid: string;
	seen: Record<string, string[]>;
	summary: string;
	/** Tells a digest pushed into a running turn apart in the record; older digests have none. */
	id?: string;
}

function isObject(x: unknown): x is Record<string, unknown> {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isStrings(x: unknown): x is string[] {
	return Array.isArray(x) && x.every((s) => typeof s === "string");
}

/**
 * Replay one session-record entry. Only entries written by this session id count: a forked
 * session copies its parent's record but is a new identity that has seen none of it.
 */
export function applyRecord(book: GroupBook, record: unknown, selfId: string): void {
	if (!isObject(record) || record.v !== 1 || record.sid !== selfId || typeof record.group !== "string") return;
	if (record.op === "join" && isStrings(record.seen)) book.join(record.group, record.seen);
	else if (record.op === "leave") book.leave(record.group);
	else if (record.op === "seen" && isStrings(record.keys)) book.markSeen(record.group, record.keys);
}

export function applyDigestDetails(book: GroupBook, details: unknown, selfId: string): void {
	if (!isObject(details) || details.v !== 1 || details.sid !== selfId || !isObject(details.seen)) return;
	for (const [group, keys] of Object.entries(details.seen)) {
		if (isStrings(keys)) book.markSeen(group, keys);
	}
}

export type DigestDecision = { due: true } | { due: false; reason: "empty" | "paused" | "waiting"; at?: number };

export class DigestScheduler {
	private readonly t: DigestTiming;
	private readonly clock: () => number;
	private wakes = 0;
	private paused = false;
	private lastWakeAt = -Infinity;

	constructor(t: DigestTiming, now: () => number = Date.now) {
		this.t = t;
		this.clock = now;
	}

	/** `arrivals` are the local arrival times of the unread posts. */
	decide(arrivals: number[]): DigestDecision {
		if (arrivals.length === 0) return { due: false, reason: "empty" };
		if (this.paused) return { due: false, reason: "paused" };
		const readyAt = Math.min(Math.max(...arrivals) + this.t.quietMs, Math.min(...arrivals) + this.t.maxWaitMs);
		const at = Math.max(readyAt, this.lastWakeAt + this.t.wakeGapMs);
		return this.clock() >= at ? { due: true } : { due: false, reason: "waiting", at };
	}

	/**
	 * The oldest unread post has waited `forceMs`, so it is pushed now. `since` is when the user
	 * last stopped the session with Esc, if that hold is still on: the push then also waits
	 * `forceMs` from that moment, so a session the user has just stopped is not woken at once.
	 */
	overdue(arrivals: number[], since?: number): boolean {
		if (arrivals.length === 0) return false;
		const from = Math.max(Math.min(...arrivals), since ?? Number.NEGATIVE_INFINITY);
		return this.clock() >= from + this.t.forceMs;
	}

	/** A forced wake went out: the next ordinary digest waits the wake gap, the pause count is untouched. */
	forcedSent(): void {
		this.lastWakeAt = this.clock();
	}

	wakeSent(): { justPaused: boolean } {
		this.lastWakeAt = this.clock();
		this.wakes += 1;
		if (this.wakes >= this.t.maxWakes && !this.paused) {
			this.paused = true;
			return { justPaused: true };
		}
		return { justPaused: false };
	}

	userTyped(): void {
		this.wakes = 0;
		this.paused = false;
	}

	isPaused(): boolean {
		return this.paused;
	}
}
