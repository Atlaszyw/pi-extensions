/**
 * Group chat runtime: follows the roster into the one group the user put this session in, polls
 * it, hands an idle session one batched digest, and carries out the group actions (members, post,
 * read). Sessions never join or leave a group themselves: the user forms groups in the chat window.
 *
 * It knows pi only through `GroupHost`, which index.ts builds from its session state. Pi's
 * packages are imported as types only, so node erases them and nothing here loads pi.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";

import {
	DigestScheduler,
	GroupBook,
	applyDigestDetails,
	applyRecord,
	type DigestDetails,
	type DigestTiming,
	type GroupRecord,
} from "./digest.ts";
import {
	READ_MAX_HISTORY,
	digestText,
	groupMembersText,
	groupPostText,
	groupReadText,
	groupStatusSuffix,
	groupUnreadText,
	type ReadPost,
} from "./format.ts";
import {
	GROUP_LIMITS,
	cleanupGroup,
	ensureGroup,
	listGroupKeys,
	listGroups,
	normalizeGroupName,
	readGroupMessage,
	writeGroupMessage,
	type GroupMessage,
} from "./groups.ts";
import { cleanupLog } from "./log.ts";
import { displayName, shortId, type Peer, type PeerState } from "./peers.ts";
import type { Membership } from "./roster.ts";
import type { Message } from "./store.ts";

/** customType of the digest message (a custom_message in the session record). */
export const GROUP_MESSAGE_TYPE = "intercom-group";
/** customType of the join / leave / seen records (custom entries in the session record). */
export const GROUP_STATE_ENTRY = "intercom-group-state";

/** Stat-ing every post of every group on NFS is heavy; once per this period is enough for a 7-day retention. */
const CLEANUP_EVERY_MS = 10 * 60_000;
const READ_DEFAULT = 20;
/** Reading an entry failed this many polls in a row (a directory, no permission): stop trying. */
const READ_FAILURES_MAX = 3;
/** What every group action says to a session the roster puts in no group. */
export const NOT_IN_GROUP = "This session is not in a group; your user forms groups in the intercom chat window.";

export interface GroupHost {
	pi: ExtensionAPI;
	root: string;
	selfId: string;
	/** Print and JSON runs neither poll groups nor get a digest; they can still post and read. */
	print: boolean;
	/** Not running, pi idle, and no wake sent in the last 10 s that has not started its turn yet. */
	idle(): boolean;
	/** A turn is running (not a compaction), and the session is not about to start over. */
	busy(): boolean;
	/** Record that a turn was just requested with triggerTurn. */
	noteWake(): void;
	stopped(): boolean;
	from(): Message["from"];
	/** Every known session, this one included with its current registration. */
	peers(): Peer[];
	/** Re-read roster.json (bounded); "invalid" keeps the last good roster. A timeout counts as "ok" (nothing changed). */
	refreshRoster(): Promise<"ok" | "missing" | "invalid">;
	/** This session's place in the roster as resolved now. */
	membership(): Membership | undefined;
	/** Group names in the roster, for cleanup. */
	rosterGroups(): string[];
	refreshStatus(): void;
	notify(text: string, level?: "info" | "warning" | "error"): void;
	reportError(error: unknown): void;
}

export interface GroupResult {
	text: string;
	details: Record<string, unknown>;
	isError?: boolean;
}

function failure(action: string, text: string): GroupResult {
	return { text, details: { action, error: true }, isError: true };
}

/**
 * A group name exactly as normalizeGroupName produces it. Group names become directory paths
 * (groups.ts does not guard them), so a name from the session record that is anything else,
 * "../sessions" or "Design", must never reach the book.
 */
function isGroupName(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const norm = normalizeGroupName(value);
	return norm.ok && norm.name === value;
}

/** Digest details with only the `seen` groups that pass isGroupName; anything else as given. */
function withValidSeen(details: unknown): unknown {
	if (!details || typeof details !== "object") return details;
	const seen = (details as { seen?: unknown }).seen;
	if (!seen || typeof seen !== "object" || Array.isArray(seen)) return details;
	return { ...details, seen: Object.fromEntries(Object.entries(seen).filter(([group]) => isGroupName(group))) };
}

/** The ids of the digests in a session record (digests without one are skipped). */
export function recordedDigestIds(entries: unknown[]): Set<string> {
	const ids = new Set<string>();
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as { type?: unknown; customType?: unknown; details?: unknown };
		if (entry.type !== "custom_message" || entry.customType !== GROUP_MESSAGE_TYPE) continue;
		const id = (entry.details as { id?: unknown } | null | undefined)?.id;
		if (typeof id === "string") ids.add(id);
	}
	return ids;
}

export class GroupChat {
	private readonly host: GroupHost;
	private readonly pollMs: number;
	private readonly timing: DigestTiming;
	private readonly clock: () => number;
	private readonly book: GroupBook;
	private readonly scheduler: DigestScheduler;
	private timer: NodeJS.Timeout | undefined;
	/** True while a poll is in flight: a stuck NFS read must not pile polls up. */
	private polling = false;
	private lastCleanupAt = Number.NEGATIVE_INFINITY;
	/**
	 * The last run ended with Esc: no digest starts a turn until the user types or a later run
	 * settles normally, or until a post has waited `forceMs` since then. Unread posts keep
	 * counting; the status line marks them "held".
	 */
	private afterAbort = false;
	/** When that Esc happened. */
	private abortedAt = Number.NEGATIVE_INFINITY;
	/** Digests pushed into the running turn; cleared when the run settles. */
	private readonly injected = new Set<string>();
	/** Of those, the ones already granted one more round at the settle boundary. */
	private readonly continuedFor = new Set<string>();
	/** Consecutive failed reads per group and key; a success or a vanished file clears the count. */
	private readonly failures = new Map<string, Map<string, number>>();
	/** The last roster read: a broken file warns once, when it turns broken. */
	private rosterState: "ok" | "missing" | "invalid" = "ok";

	constructor(host: GroupHost, opts: { pollMs: number; timing: DigestTiming; now?: () => number }) {
		this.host = host;
		this.pollMs = opts.pollMs;
		this.timing = opts.timing;
		this.clock = opts.now ?? Date.now;
		this.book = new GroupBook(host.selfId);
		this.scheduler = new DigestScheduler(opts.timing, this.clock);
	}

	/**
	 * Replay the session record, in order: joins, leaves, reads, and delivered digests. The
	 * record is a file anyone can edit, so a group name that normalizeGroupName would not
	 * produce is skipped, in every record kind and in a digest's `seen` map.
	 */
	restore(entries: unknown[]): void {
		for (const raw of entries) {
			if (!raw || typeof raw !== "object") continue;
			const entry = raw as { type?: unknown; customType?: unknown; data?: unknown; details?: unknown };
			if (entry.type === "custom" && entry.customType === GROUP_STATE_ENTRY) {
				const data = entry.data as { group?: unknown } | null | undefined;
				if (!data || typeof data !== "object" || !isGroupName(data.group)) continue;
				applyRecord(this.book, entry.data, this.host.selfId);
			} else if (entry.type === "custom_message" && entry.customType === GROUP_MESSAGE_TYPE) {
				applyDigestDetails(this.book, withValidSeen(entry.details), this.host.selfId);
			}
		}
	}

	/** The group this session is in (the roster's, once a poll has followed it). */
	current(): string | undefined {
		return this.book.joined()[0];
	}

	/**
	 * Follow the roster: leave every other group this session was in, and enter `group` (its
	 * existing posts count as seen, as when the user adds a session to a group with history).
	 */
	async sync(group: string | undefined): Promise<void> {
		let changed = false;
		for (const old of this.book.joined()) {
			if (old === group) continue;
			this.ensureRunning();
			this.book.leave(old);
			this.failures.delete(old);
			this.record({ v: 1, sid: this.host.selfId, op: "leave", group: old });
			changed = true;
		}
		if (group !== undefined && !this.book.isJoined(group)) {
			if ((await this.enter(group)) !== undefined) changed = true;
		}
		if (changed) this.host.refreshStatus();
	}

	start(): void {
		if (this.host.print) return;
		this.stop();
		this.timer = setInterval(() => {
			void this.poll();
		}, this.pollMs);
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	async poll(): Promise<void> {
		if (this.polling || this.host.stopped()) return;
		this.polling = true;
		try {
			const state = await this.host.refreshRoster();
			if (state === "invalid" && this.rosterState !== "invalid") {
				this.host.notify("intercom could not read roster.json; keeping the last good roster", "warning");
			}
			this.rosterState = state;
			await this.sync(this.host.membership()?.group);
			if (await this.scan(this.book.joined())) this.host.refreshStatus();
			this.deliverIfDue();
		} catch (error) {
			this.host.reportError(error);
		} finally {
			this.polling = false;
		}
	}

	/**
	 * Send one digest of every unread post when it is time. Synchronous from the idle and busy
	 * checks to sendMessage: an await in between would let a turn start (or a point-to-point wake
	 * go out) after the check.
	 *
	 * - Idle: when the scheduler says the batch is ready, unless group wakes are paused or the
	 *   user stopped the last run with Esc. A post unread for `forceMs` goes out anyway, waking
	 *   the session despite the pause, the Esc hold (counted from the Esc) and the wake gap.
	 * - Busy: nothing, until a post has been unread for `forceMs`. Then the digest is pushed
	 *   into the running turn without starting another one: pi appends it when the current step
	 *   ends, and the model reads it at its next step (see needsRound for the last step).
	 */
	deliverIfDue(): void {
		const host = this.host;
		if (host.stopped() || host.print) return;
		const unread = this.book.unread();
		if (unread.length === 0) return;
		const arrivals = unread.map((u) => u.arrivedAt);

		if (host.idle()) {
			const ready = !this.afterAbort && this.scheduler.decide(arrivals).due;
			if (!ready && !this.scheduler.overdue(arrivals, this.afterAbort ? this.abortedAt : undefined)) return;
			const { text, seen, summary } = digestText(unread);
			if (!this.send(text, seen, summary, true)) return;
			if (!ready) {
				this.scheduler.forcedSent();
			} else if (this.scheduler.wakeSent().justPaused) {
				host.notify(
					`group chat woke this session ${this.timing.maxWakes} times without you typing; ` +
						"group wakes are paused until you type something",
					"warning",
				);
			}
			host.refreshStatus();
			return;
		}

		if (host.busy() && this.scheduler.overdue(arrivals)) {
			const { text, seen, summary } = digestText(unread, { midTurnMs: this.timing.forceMs });
			if (this.send(text, seen, summary, false)) host.refreshStatus();
		}
	}

	/** Mark the posts seen and send the digest; `wake` starts a turn, otherwise it joins the running one. */
	private send(text: string, seen: Record<string, string[]>, summary: string, wake: boolean): boolean {
		const host = this.host;
		for (const [group, keys] of Object.entries(seen)) this.book.markSeen(group, keys);
		if (wake) host.noteWake();
		const id = randomUUID();
		const details: DigestDetails = { v: 1, sid: host.selfId, seen, summary, id };
		// Registered before the send: pi may record the message before sendMessage returns.
		if (!wake) this.injected.add(id);
		try {
			host.pi.sendMessage(
				{ customType: GROUP_MESSAGE_TYPE, content: text, display: true, details },
				// Explicitly false while busy, never undefined: undefined would steer the digest into
				// the agent's queue, which an abort or clear_queue can empty.
				{ triggerTurn: wake },
			);
		} catch (error) {
			this.injected.delete(id);
			host.reportError(error);
			return false;
		}
		return true;
	}

	/**
	 * At the settle boundary: a digest pushed into this run that pi has not appended yet (it
	 * arrived after the last step ended) would reach the record only after the model's last
	 * word. True once per such digest, so the caller asks pi for one more round, in which the
	 * model reads it. `recorded` gives the digest ids already in the session record.
	 */
	needsRound(recorded: () => Set<string>): boolean {
		if (this.injected.size === 0) return false;
		const ids = recorded();
		for (const id of this.injected) {
			if (ids.has(id) || this.continuedFor.has(id)) continue;
			this.continuedFor.add(id);
			return true;
		}
		return false;
	}

	/**
	 * Every unread post as one digest's text, for a message from the user to carry along: a
	 * session told "do what carol said" has then seen what carol said. The posts are marked and
	 * recorded as seen. Nothing is sent, so this is no group wake and the scheduler does not
	 * count it. Undefined when nothing is unread.
	 */
	takeUnread(): string | undefined {
		if (this.host.stopped()) return undefined;
		const unread = this.book.unread();
		if (unread.length === 0) return undefined;
		const { text, seen } = digestText(unread);
		for (const [group, keys] of Object.entries(seen)) {
			this.book.markSeen(group, keys);
			this.record({ v: 1, sid: this.host.selfId, op: "seen", group, keys });
		}
		this.host.refreshStatus();
		return text;
	}

	/**
	 * A post of a joined group that reached this session some other way (the user's group
	 * message, also delivered to the inbox): seen, and recorded so, before any poll reads it.
	 */
	markSeen(group: string, key: string): void {
		if (this.host.stopped() || !this.book.isJoined(group)) return;
		this.book.markSeen(group, [key]);
		this.record({ v: 1, sid: this.host.selfId, op: "seen", group, keys: [key] });
	}

	/**
	 * A run settled. One the user stopped with Esc is not followed by a digest (until a post has
	 * waited `forceMs` since the Esc), the same rule point-to-point delivery keeps; a run that
	 * ends normally lifts that again. Otherwise this is the moment posts that piled up during
	 * the turn go out.
	 */
	settled(aborted: boolean): void {
		this.injected.clear();
		this.continuedFor.clear();
		const changed = this.afterAbort !== aborted;
		this.afterAbort = aborted;
		if (aborted) this.abortedAt = this.clock();
		if (changed) this.host.refreshStatus();
		this.deliverIfDue();
	}

	/** The user typed something: group wakes count from zero again, and a pause or an Esc hold ends. */
	userTyped(): void {
		const wasHeld = this.afterAbort;
		this.afterAbort = false;
		const wasPaused = this.scheduler.isPaused();
		this.scheduler.userTyped();
		if (wasPaused || wasHeld) this.host.refreshStatus();
	}

	/**
	 * Drop old posts and stale temp files in every group of the folder, not only this session's:
	 * otherwise a group nobody is in any more would never be cleaned. An empty directory is kept
	 * while the roster still has the group.
	 */
	async cleanup(nowMs: number): Promise<void> {
		if (nowMs - this.lastCleanupAt < CLEANUP_EVERY_MS) return;
		this.lastCleanupAt = nowMs;
		const root = this.host.root;
		const listed = new Set(this.host.rosterGroups());
		for (const group of await listGroups(root)) {
			if (this.host.stopped()) return;
			try {
				await cleanupGroup(root, group, nowMs, { keepDir: this.book.isJoined(group) || listed.has(group) });
				if (this.book.isJoined(group)) this.book.prune(group, await listGroupKeys(root, group));
			} catch (error) {
				this.host.reportError(error);
			}
		}
		try {
			await cleanupLog(root, nowMs);
		} catch (error) {
			this.host.reportError(error);
		}
	}

	statusSuffix(): string {
		return groupStatusSuffix(this.book.counts(), this.scheduler.isPaused(), this.afterAbort);
	}

	/** The members of this session's group as the roster resolves them, the leader starred. */
	async members(): Promise<GroupResult> {
		const membership = this.host.membership();
		if (!membership) return failure("members", NOT_IN_GROUP);
		const peers = new Map(this.host.peers().map((p) => [p.reg.id, p]));
		const members = membership.members.map((id) => {
			const peer = peers.get(id);
			const state: PeerState = peer?.state ?? "silent";
			return {
				label: peer ? displayName(peer.reg) : shortId(id),
				id,
				state,
				leader: id === membership.leaderId,
				self: id === this.host.selfId,
			};
		});
		return {
			text: groupMembersText(membership.group, members),
			details: { action: "members", group: membership.group, members: members.map((m) => ({ id: m.id, state: m.state, leader: m.leader })) },
		};
	}

	async post(text: string): Promise<GroupResult> {
		if (!text.trim()) return failure("post", "post needs a message.");
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes > GROUP_LIMITS.textBytes) {
			return failure(
				"post",
				`group message is ${bytes} bytes; the limit is ${GROUP_LIMITS.textBytes} bytes (16 KiB). Write long text into a file in the project and post its path.`,
			);
		}
		const group = this.current();
		if (group === undefined) return failure("post", NOT_IN_GROUP);
		this.ensureRunning();
		const msg: GroupMessage = {
			v: 1,
			id: randomUUID(),
			kind: "group",
			group,
			from: this.host.from(),
			text,
			sentAt: new Date().toISOString(),
		};
		const key = await writeGroupMessage(this.host.root, msg);
		this.book.markSeen(group, [key]);
		const ids = new Set(this.host.membership()?.members ?? []);
		const members = this.host
			.peers()
			.filter((peer) => peer.reg.id !== this.host.selfId && ids.has(peer.reg.id))
			.map((peer) => ({ label: displayName(peer.reg), state: peer.state }));
		return {
			text: groupPostText(group, members),
			details: { action: "post", group, messageId: msg.id, key },
		};
	}

	/**
	 * With `history`: the latest posts of this session's group, read or not, the newest first to
	 * fit the read budget; `before` pages back from a key the last read named. Without it: the
	 * unread posts, oldest first, as many as fit; only what is returned is marked and recorded
	 * as seen, so the rest comes with the next read.
	 */
	async read(history?: number, before?: string): Promise<GroupResult> {
		const from = before !== undefined && before !== "" ? before : undefined;
		if (from !== undefined && history === undefined) return failure("read", "before needs history");
		const group = this.current();
		if (group === undefined) return failure("read", NOT_IN_GROUP);

		let text: string;
		let items: ReadPost[];
		let more: number;
		let oldest: string | undefined;
		if (history !== undefined) {
			const want = Number.isFinite(history) ? Math.min(Math.max(Math.floor(history), 1), READ_MAX_HISTORY) : READ_DEFAULT;
			({ text, items, more, oldestKey: oldest } = await this.latest(group, want, from));
		} else {
			// Pick up what arrived since the last poll; a batch session does not poll at all.
			await this.scan([group]);
			const unread = this.book.unread(group);
			const out = groupUnreadText(unread);
			text = out.text;
			items = unread.slice(0, out.shown);
			more = out.left;
		}

		const keys = items.filter((item) => item.group === group).map((item) => item.key);
		if (keys.length > 0) {
			this.ensureRunning();
			this.book.markSeen(group, keys);
			this.record({ v: 1, sid: this.host.selfId, op: "seen", group, keys });
			this.host.refreshStatus();
		}

		return {
			text,
			details: {
				action: "read",
				group,
				count: items.length,
				more,
				...(oldest !== undefined && more > 0 ? { oldest } : {}),
			},
		};
	}

	/**
	 * The last `want` posts of a group older than `before` (all of them without it), read or not,
	 * cut to the newest that fit the read budget. Returns the text, the posts it shows, how many
	 * older ones are left out, and the key of the oldest shown, which pages further back. Marks nothing.
	 */
	private async latest(
		group: string,
		want: number,
		before?: string,
	): Promise<{ text: string; items: ReadPost[]; more: number; oldestKey?: string }> {
		// `before` is only ever compared with listed keys, never put into a path.
		let keys = await listGroupKeys(this.host.root, group);
		if (before !== undefined) keys = keys.filter((key) => key < before);
		const posts: ReadPost[] = [];
		for (const key of keys.slice(-want)) {
			let got: GroupMessage | "missing" | "bad";
			try {
				got = await readGroupMessage(this.host.root, group, key);
			} catch (error) {
				// A transient read error (ESTALE, EIO) skips the post this time; it is not bad.
				this.host.reportError(error);
				continue;
			}
			if (got === "missing" || got === "bad") continue;
			posts.push({ group, key, msg: got });
		}
		const out = groupReadText(posts, keys);
		return { text: out.text, items: posts.slice(posts.length - out.shown), more: out.more, oldestKey: out.oldestKey };
	}

	/**
	 * Read the posts of `groups` this session has not looked at yet into the book. True when
	 * an unread count changed. A transient read error leaves the key for the next poll; an entry
	 * that fails READ_FAILURES_MAX polls in a row is marked bad like a broken file, so a directory
	 * or an unreadable file in the group does not warn on every poll for ever.
	 */
	private async scan(groups: string[]): Promise<boolean> {
		const before = this.countsKey();
		const root = this.host.root;
		for (const group of groups) {
			if (this.host.stopped()) break;
			let keys: string[];
			try {
				keys = await listGroupKeys(root, group);
			} catch (error) {
				this.host.reportError(error);
				continue;
			}
			const failures = this.failures.get(group);
			if (failures) {
				const listed = new Set(keys);
				for (const key of failures.keys()) if (!listed.has(key)) failures.delete(key);
			}
			for (const key of this.book.toRead(group, keys)) {
				let got: GroupMessage | "missing" | "bad";
				try {
					got = await readGroupMessage(root, group, key);
				} catch (error) {
					// ESTALE, EIO, a directory where a file should be. Once is not a bad post: the
					// key is neither seen nor bad, so the next poll reads it again.
					if (this.failedAgain(group, key) < READ_FAILURES_MAX) {
						this.host.reportError(error);
						continue;
					}
					got = "bad";
				}
				this.failures.get(group)?.delete(key);
				if (got === "missing") continue;
				if (got === "bad") {
					if (this.book.markBad(group, key)) {
						this.host.notify(`intercom skipped an unreadable group post in #${group} (${key})`, "warning");
					}
					continue;
				}
				this.book.addMessage(group, key, got, this.clock());
			}
		}
		return this.countsKey() !== before;
	}

	/**
	 * Join `group` in the book and the session record, without writing the registration.
	 * Returns how many posts the group already had (they count as seen), or undefined when
	 * another call joined it while this one waited on the filesystem.
	 */
	private async enter(group: string): Promise<number | undefined> {
		const root = this.host.root;
		await ensureGroup(root, group);
		const keys = await listGroupKeys(root, group);
		this.ensureRunning();
		if (this.book.isJoined(group)) return undefined;
		this.book.join(group, keys);
		this.record({ v: 1, sid: this.host.selfId, op: "join", group, seen: keys });
		return keys.length;
	}

	/** Count one more failed read of `key` in a row; returns the count. */
	private failedAgain(group: string, key: string): number {
		const counts = this.failures.get(group) ?? new Map<string, number>();
		this.failures.set(group, counts);
		const n = (counts.get(key) ?? 0) + 1;
		counts.set(key, n);
		return n;
	}

	private record(record: GroupRecord): void {
		this.host.pi.appendEntry(GROUP_STATE_ENTRY, record);
	}

	/** A replaced session's pi object throws when used; say plainly that intercom stopped. */
	private ensureRunning(): void {
		if (this.host.stopped()) throw new Error("intercom is not running in this session");
	}

	private countsKey(): string {
		return [...this.book.counts()].map(([group, n]) => `${group}:${n}`).join(",");
	}
}
