/**
 * Group chat runtime: polls the groups this session joined, hands an idle session one
 * batched digest, and carries out the group actions (list, join, leave, post, read).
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
	groupJoinText,
	groupListText,
	groupPostText,
	groupReadText,
	groupStatusSuffix,
	groupUnreadText,
	type GroupSummary,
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
import { displayName, type Peer } from "./peers.ts";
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

export interface GroupHost {
	pi: ExtensionAPI;
	root: string;
	selfId: string;
	/** Print and JSON runs neither poll groups nor get a digest; they can still post and read. */
	print: boolean;
	/** Not running, pi idle, and no wake sent in the last 10 s that has not started its turn yet. */
	idle(): boolean;
	/** Record that a turn was just requested with triggerTurn. */
	noteWake(): void;
	stopped(): boolean;
	from(): Message["from"];
	/** Every known session, this one included with its current registration. */
	peers(): Peer[];
	/** Write `groups` into this session's registration. */
	saveGroups(groups: string[]): Promise<void>;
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

function memberOf(peer: Peer, group: string): boolean {
	return peer.reg.groups?.includes(group) ?? false;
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
	 * settles normally. Unread posts keep counting; the status line marks them "held".
	 */
	private afterAbort = false;
	/** Consecutive failed reads per group and key; a success or a vanished file clears the count. */
	private readonly failures = new Map<string, Map<string, number>>();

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

	joined(): string[] {
		return this.book.joined();
	}

	/** PI_INTERCOM_GROUPS at startup: join each, skip (and say so) a name that is not valid. */
	async joinMany(names: string[]): Promise<void> {
		let changed = false;
		for (const input of names) {
			if (this.host.stopped()) return;
			const norm = normalizeGroupName(input);
			if (!norm.ok) {
				// "error": a print run has no UI, and only errors reach its stderr.
				this.host.notify(`intercom skipped a PI_INTERCOM_GROUPS entry: ${norm.error}`, "error");
				continue;
			}
			if (this.book.isJoined(norm.name)) continue;
			try {
				if ((await this.enter(norm.name)) !== undefined) changed = true;
			} catch (error) {
				this.host.reportError(error);
			}
		}
		if (changed && !this.host.stopped()) await this.host.saveGroups(this.joined());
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
			if (await this.scan(this.book.joined())) this.host.refreshStatus();
			this.deliverIfDue();
		} catch (error) {
			this.host.reportError(error);
		} finally {
			this.polling = false;
		}
	}

	/**
	 * Send one digest of every unread post when the session is idle and the scheduler says it
	 * is time. Synchronous from the idle check to sendMessage: an await in between would let a
	 * turn start (or a point-to-point wake go out) after the check.
	 */
	deliverIfDue(): void {
		const host = this.host;
		if (host.stopped() || host.print || this.afterAbort || !host.idle()) return;
		const unread = this.book.unread();
		if (!this.scheduler.decide(unread.map((u) => u.arrivedAt)).due) return;

		const { text, seen, summary } = digestText(unread);
		for (const [group, keys] of Object.entries(seen)) this.book.markSeen(group, keys);
		host.noteWake();
		const details: DigestDetails = { v: 1, sid: host.selfId, seen, summary };
		try {
			host.pi.sendMessage(
				{ customType: GROUP_MESSAGE_TYPE, content: text, display: true, details },
				{ triggerTurn: true },
			);
		} catch (error) {
			host.reportError(error);
			return;
		}
		if (this.scheduler.wakeSent().justPaused) {
			host.notify(
				`group chat woke this session ${this.timing.maxWakes} times without you typing; ` +
					"group wakes are paused until you type something",
				"warning",
			);
		}
		host.refreshStatus();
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
	 * A run settled. One the user stopped with Esc is not followed by a digest, the same rule
	 * point-to-point delivery keeps; a run that ends normally lifts that again. Otherwise this
	 * is the moment posts that piled up during the turn go out.
	 */
	settled(aborted: boolean): void {
		const changed = this.afterAbort !== aborted;
		this.afterAbort = aborted;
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
	 * Drop old posts and stale temp files in every group of the folder, not only the joined
	 * ones: otherwise a group nobody is in any more would never be cleaned. An empty directory
	 * is kept while this session or any registration still lists the group.
	 */
	async cleanup(nowMs: number): Promise<void> {
		if (nowMs - this.lastCleanupAt < CLEANUP_EVERY_MS) return;
		this.lastCleanupAt = nowMs;
		const root = this.host.root;
		const listed = new Set<string>();
		for (const peer of this.host.peers()) for (const group of peer.reg.groups ?? []) listed.add(group);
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

	async list(): Promise<GroupResult> {
		const root = this.host.root;
		const names = new Set(await listGroups(root));
		// A joined group whose empty directory another session just removed is still a group.
		for (const group of this.book.joined()) names.add(group);
		const counts = this.book.counts();
		const peers = this.host.peers();
		const groups: GroupSummary[] = [];
		for (const name of [...names].sort()) {
			const joined = this.book.isJoined(name);
			groups.push({
				name,
				joined,
				messages: (await listGroupKeys(root, name)).length,
				unread: joined ? (counts.get(name) ?? 0) : 0,
				members: peers.filter((peer) => memberOf(peer, name)).map((peer) => ({ label: displayName(peer.reg), state: peer.state })),
			});
		}
		return {
			text: groupListText(groups),
			details: {
				action: "list",
				groups: groups.map((g) => ({ name: g.name, joined: g.joined, messages: g.messages, unread: g.unread })),
			},
		};
	}

	async join(input: string): Promise<GroupResult> {
		const norm = normalizeGroupName(input);
		if (!norm.ok) return failure("join", norm.error);
		const group = norm.name;
		const already = { text: groupJoinText(group, 0, true), details: { action: "join", group, already: true } };
		if (this.book.isJoined(group)) return already;
		const history = await this.enter(group);
		if (history === undefined) return already;
		await this.host.saveGroups(this.joined());
		return { text: groupJoinText(group, history, false), details: { action: "join", group, history } };
	}

	async leave(input: string): Promise<GroupResult> {
		const norm = normalizeGroupName(input);
		if (!norm.ok) return failure("leave", norm.error);
		const group = norm.name;
		if (!this.book.isJoined(group)) return failure("leave", `Not a member of #${group}, so there is nothing to leave.`);
		this.ensureRunning();
		this.book.leave(group);
		this.failures.delete(group);
		this.record({ v: 1, sid: this.host.selfId, op: "leave", group });
		await this.host.saveGroups(this.joined());
		this.host.refreshStatus();
		return { text: `Left #${group}.`, details: { action: "leave", group } };
	}

	async post(input: string, text: string): Promise<GroupResult> {
		const norm = normalizeGroupName(input);
		if (!norm.ok) return failure("post", norm.error);
		if (!text.trim()) return failure("post", "post needs a message.");
		// Checked before the auto-join: an oversized post must leave no trace. Same text as
		// writeGroupMessage, which still enforces the limit itself.
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes > GROUP_LIMITS.textBytes) {
			return failure(
				"post",
				`group message is ${bytes} bytes; the limit is ${GROUP_LIMITS.textBytes} bytes (16 KiB). Write long text into a file in the project and post its path.`,
			);
		}
		const group = norm.name;
		let autoJoined = false;
		if (!this.book.isJoined(group)) {
			const joined = await this.join(group);
			if (joined.isError) return joined;
			autoJoined = joined.details.already !== true;
		}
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
		const members = this.host
			.peers()
			.filter((peer) => peer.reg.id !== this.host.selfId && memberOf(peer, group))
			.map((peer) => ({ label: displayName(peer.reg), state: peer.state }));
		return {
			text: groupPostText(group, members, autoJoined),
			details: { action: "post", group, messageId: msg.id, key, autoJoined },
		};
	}

	/**
	 * With a group and `history` (or a group this session is not in): the latest posts, read or
	 * not, the newest first to fit the read budget; `before` pages back from a key the last read
	 * named. With a joined group: its unread posts. Without a group: the unread posts of every
	 * joined group. Unread posts are returned oldest first, as many as fit, and only what is
	 * returned is marked and recorded as seen, so the rest comes with the next read.
	 */
	async read(input: string | undefined, history: number | undefined, before?: string): Promise<GroupResult> {
		let group: string | undefined;
		if (input !== undefined && input.trim() !== "") {
			const norm = normalizeGroupName(input);
			if (!norm.ok) return failure("read", norm.error);
			group = norm.name;
		}
		const from = before !== undefined && before !== "" ? before : undefined;
		if (history !== undefined && group === undefined) return failure("read", "history needs group");
		if (from !== undefined && history === undefined) return failure("read", "before needs history");

		let text: string;
		let items: ReadPost[];
		let more: number;
		let oldest: string | undefined;
		if (group !== undefined && (history !== undefined || !this.book.isJoined(group))) {
			const want = Number.isFinite(history)
				? Math.min(Math.max(Math.floor(history as number), 1), READ_MAX_HISTORY)
				: READ_DEFAULT;
			({ text, items, more, oldestKey: oldest } = await this.latest(group, want, from));
		} else {
			// Pick up what arrived since the last poll; a batch session does not poll at all.
			await this.scan(group !== undefined ? [group] : this.book.joined());
			const unread = this.book.unread(group);
			const out = groupUnreadText(unread);
			text = out.text;
			items = unread.slice(0, out.shown);
			more = out.left;
		}

		const byGroup = new Map<string, string[]>();
		for (const item of items) {
			if (!this.book.isJoined(item.group)) continue;
			const keys = byGroup.get(item.group) ?? [];
			keys.push(item.key);
			byGroup.set(item.group, keys);
		}
		if (byGroup.size > 0) this.ensureRunning();
		for (const [name, keys] of byGroup) {
			this.book.markSeen(name, keys);
			this.record({ v: 1, sid: this.host.selfId, op: "seen", group: name, keys });
		}
		if (byGroup.size > 0) this.host.refreshStatus();

		return {
			text,
			details: {
				action: "read",
				...(group !== undefined ? { group } : {}),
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
	 * The `/intercom group` subcommands. `say` gets the text of the matching tool result.
	 * `read` shows the latest posts to the person only: it marks nothing seen and appends no
	 * record, because a person having looked is not the model having looked.
	 */
	async command(args: string, say: (text: string, level?: "info" | "warning" | "error") => void): Promise<void> {
		const usage = "usage: /intercom group [join <group> | leave <group> | post <group> <message> | read <group>]";
		const show = (r: GroupResult) => say(r.text, r.isError ? "error" : "info");
		// Cut off one word at a time: a post keeps its own spacing and newlines.
		const split = (text: string): [string, string] => {
			const edge = text.search(/\s/);
			return edge === -1 ? [text, ""] : [text.slice(0, edge), text.slice(edge + 1)];
		};
		const trimmed = args.trim();
		try {
			if (!trimmed) return show(await this.list());
			const [sub, rest] = split(trimmed);
			const [group, text] = split(rest.trimStart());
			if (sub === "join" && group) return show(await this.join(group));
			if (sub === "leave" && group) return show(await this.leave(group));
			if (sub === "post" && group && text.trim()) return show(await this.post(group, text));
			if (sub === "read" && group) {
				const norm = normalizeGroupName(group);
				if (!norm.ok) return say(norm.error, "error");
				return say((await this.latest(norm.name, READ_DEFAULT)).text);
			}
			say(usage, "warning");
		} catch (error) {
			say(error instanceof Error ? error.message : String(error), "error");
		}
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
