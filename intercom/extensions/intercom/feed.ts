/**
 * What the chat window knows from disk: the sessions, the roster, and every entry it has read,
 * each on its tab (tabs.ts). Plain node, no pi: the window (chat.ts) only draws it.
 */

import { listGroupKeys, listGroups, readGroupMessage } from "./groups.ts";
import { listLogDays, listLogKeys, logDay, readLogMessage } from "./log.ts";
import { displayName, scanPeers } from "./peers.ts";
import type { PeerTracker } from "./peers.ts";
import { RosterCache, foldIfNeeded, resolveRoster, type ResolvedRoster } from "./roster.ts";
import { LOBBY, TabbedTimeline, seatsFrom, type TabKey } from "./tabs.ts";
import { entryFromLog, entryFromPost } from "./timeline.ts";
import type { Entry } from "./timeline.ts";
import type { GroupMembers } from "./usermsg.ts";

/** Newest posts read from a group the first time it is seen. */
const GROUP_FIRST = 300;
/** Most entries one load at the top reads. */
const PAGE = 300;
/** Entries each tab keeps in memory; older ones fall off. */
export const TIMELINE_MAX = 3000;
/** Files read at once. */
const READ_CONCURRENCY = 16;
const DAY_MS = 86_400_000;
/**
 * `Feed.floors` keys: one per source, and the log never shares a key with a group — a group
 * may legally be called "log", and then the two would move each other's boundary.
 */
const LOG_FLOOR = "l:";
const groupFloor = (group: string) => `g:${group}`;

interface ReadTask {
	id: string;
	read: () => Promise<Entry | undefined>;
}

/**
 * Everything the window knows from disk: sessions, groups and the tabs' timelines. Each source
 * (the log, or one group) has a floor: keys from it up are read as they appear, older ones only
 * when the user pages back. A file is read once; a failed read is retried on the next round.
 */
export class Feed {
	readonly tabs: TabbedTimeline;
	readonly tracker: PeerTracker;
	/** The groups the user formed (roster.json), as last read. */
	readonly roster: RosterCache;
	/** Set by the group panel while it edits, so the window does not fold the roster under it. */
	holdFold = false;
	loaded = false;
	private readonly root: string;
	private readonly max: number;
	private readonly names = new Map<string, string>();
	/** Timeline keys read, being read, or unreadable for good. */
	private readonly seen = new Set<string>();
	private readonly floors = new Map<string, string>();
	private readonly groupKeys = new Map<string, string[]>();
	/** The groups of the roster as the last refresh found them. */
	private known = new Set<string>();
	private chain: Promise<void> = Promise.resolve();

	constructor(root: string, tracker: PeerTracker, opts: { max?: number } = {}) {
		this.root = root;
		this.tracker = tracker;
		this.roster = new RosterCache(root);
		this.max = opts.max ?? TIMELINE_MAX;
		this.tabs = new TabbedTimeline({ max: this.max });
	}

	/** Refresh and paging touch the same floors: one at a time. */
	serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.chain.then(fn);
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	/** The groups in the roster, by name. A post directory the roster does not have is not shown. */
	groups(): string[] {
		return Object.keys(this.roster.current().groups).sort();
	}

	/** The roster resolved against the sessions as last scanned. */
	resolved(): ResolvedRoster {
		return resolveRoster(this.roster.current(), this.tracker.peers());
	}

	/** Each group's members now: who a group send reaches. */
	members(): GroupMembers {
		return new Map(this.resolved().groups.map((g) => [g.name, g.members]));
	}

	async refresh(nowMs: number = Date.now()): Promise<void> {
		try {
			await scanPeers(this.root, this.tracker);
		} catch {
			// The registrations are read again next round.
		}
		for (const p of this.tracker.peers()) this.names.set(p.reg.id, displayName(p.reg));
		// The window is the roster's only writer: it keeps the ids there those of the sessions now
		// in each seat, so takeover chains stay one step long.
		if (this.holdFold) await this.roster.refresh();
		else await foldIfNeeded(this.root, this.roster, this.tracker.peers()).catch(() => false);

		const inRoster = new Set(this.groups());
		// A group that left the roster leaves the window with its posts; should a group of that
		// name come back, what is still on disk is read again from scratch.
		for (const group of this.known) if (!inRoster.has(group)) this.forget(group);
		this.known = inRoster;
		this.tabs.setSeats(seatsFrom(this.resolved(), this.tracker.peers()));

		const tasks: ReadTask[] = [];
		// A group read for the first time (new to the window, back in the roster, or listed only
		// now after a failed listing) brings its history, not news: none of it counts as unread.
		const history: ReadTask[] = [];
		const dirs = (await listGroups(this.root).catch(() => undefined))?.filter((g) => inRoster.has(g));
		for (const group of dirs ?? []) {
			const keys = await listGroupKeys(this.root, group).catch(() => undefined);
			if (!keys) continue;
			this.groupKeys.set(group, keys);
			let floor = this.floors.get(groupFloor(group));
			const into = floor === undefined ? history : tasks;
			if (floor === undefined) {
				floor = keys.length > GROUP_FIRST ? keys[keys.length - GROUP_FIRST] : "";
				this.floors.set(groupFloor(group), floor);
			}
			for (const key of keys) if (key >= floor) this.queue(into, `g:${group}:${key}`, () => this.readPost(group, key));
		}

		const yesterday = logDay(new Date(nowMs - DAY_MS).toISOString());
		const listed: { day: string; key: string }[] = [];
		for (const day of [yesterday, logDay(new Date(nowMs).toISOString())]) {
			const keys = await listLogKeys(this.root, day).catch(() => undefined);
			for (const key of keys ?? []) listed.push({ day, key });
		}
		let logFloor = this.floors.get(LOG_FLOOR);
		if (logFloor === undefined) {
			// Today and yesterday, unless that is more than a tab keeps.
			logFloor = listed.length > this.max ? listed[listed.length - this.max].key : yesterday.replace(/-/g, "");
			this.floors.set(LOG_FLOOR, logFloor);
		}
		for (const { day, key } of listed) if (key >= logFloor) this.queue(tasks, `l:${key}`, () => this.readCopy(day, key));

		// Only what arrives after the first load is news.
		this.tabs.add(await this.readAll(history), { unread: false });
		this.tabs.add(await this.readAll(tasks), { unread: this.loaded });
		this.loaded = true;
	}

	/**
	 * Reads up to one page of entries older than everything loaded from the sources of one tab:
	 * log/, and for a group's tab that group's posts. What is read goes to whichever tab it is on;
	 * `read` counts the files, `here` what landed on this tab. "full" when this tab is.
	 */
	async loadOlder(tab: TabKey): Promise<{ read: number; here: number } | "full"> {
		const room = this.max - this.tabs.timeline(tab).entries().length;
		if (room <= 0) return "full";
		const want = Math.min(PAGE, room);
		const found: (ReadTask & { source: string; key: string })[] = [];

		const logFloor = this.floors.get(LOG_FLOOR);
		if (logFloor !== undefined) {
			const days = (await listLogDays(this.root).catch(() => [] as string[])).filter((d) => d.replace(/-/g, "") <= logFloor.slice(0, 8));
			let count = 0;
			for (const day of days.reverse()) {
				const keys = await listLogKeys(this.root, day).catch(() => undefined);
				// A day that cannot be listed now stops the walk, so the floor never passes it.
				if (!keys) break;
				// Unseen keys above the floor are copies an earlier page failed to read: retry them.
				const older = keys.filter((k) => k < logFloor || !this.seen.has(`l:${k}`));
				for (const key of older) found.push({ source: LOG_FLOOR, key, id: `l:${key}`, read: () => this.readCopy(day, key) });
				count += older.length;
				if (count >= want) break;
			}
		}
		const group = tab === LOBBY ? undefined : tab.slice(1);
		const keys = group !== undefined ? this.groupKeys.get(group) : undefined;
		const floor = group !== undefined ? this.floors.get(groupFloor(group)) : undefined;
		if (group !== undefined && keys && floor !== undefined) {
			for (const key of keys.filter((k) => k < floor).slice(-want)) {
				found.push({ source: groupFloor(group), key, id: `g:${group}:${key}`, read: () => this.readPost(group, key) });
			}
		}

		// Keys of every source start with the send time, so the newest `want` across sources is
		// a run at the top of each source: each floor moves down to the oldest key taken from it.
		found.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
		const taken = found.slice(0, want);
		for (const t of taken) {
			const f = this.floors.get(t.source);
			if (f === undefined || t.key < f) this.floors.set(t.source, t.key);
		}
		const tasks: ReadTask[] = [];
		for (const t of taken) this.queue(tasks, t.id, t.read);
		const added = this.tabs.add(await this.readAll(tasks), { unread: false });
		return { read: taken.length, here: added.get(tab) ?? 0 };
	}

	/** Drops what was read of a group, so a group of that name starts from what is on disk. */
	private forget(group: string): void {
		const prefix = `g:${group}:`;
		for (const id of [...this.seen]) if (id.startsWith(prefix)) this.seen.delete(id);
		this.floors.delete(groupFloor(group));
		this.groupKeys.delete(group);
	}

	private queue(tasks: ReadTask[], id: string, read: () => Promise<Entry | undefined>): void {
		if (this.seen.has(id)) return;
		this.seen.add(id);
		tasks.push({ id, read });
	}

	private async readPost(group: string, key: string): Promise<Entry | undefined> {
		const msg = await readGroupMessage(this.root, group, key);
		// Gone (cleaned up) or unreadable for good: stays seen, never read again.
		if (msg === "missing" || msg === "bad") return undefined;
		return entryFromPost(group, key, msg, this.names);
	}

	private async readCopy(day: string, key: string): Promise<Entry | undefined> {
		const msg = await readLogMessage(this.root, day, key);
		if (msg === "missing" || msg === "bad") return undefined;
		return entryFromLog(key, msg, this.names);
	}

	private async readAll(tasks: ReadTask[]): Promise<Entry[]> {
		const out: Entry[] = [];
		let next = 0;
		const worker = async () => {
			while (next < tasks.length) {
				const task = tasks[next++];
				try {
					const entry = await task.read();
					if (entry) out.push(entry);
				} catch {
					// A transient error (NFS): read it again next round.
					this.seen.delete(task.id);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, tasks.length) }, worker));
		// In time order, each Timeline.add insert lands at the end instead of scanning back.
		return out.sort((a, b) => (a.sentAt !== b.sentAt ? (a.sentAt < b.sentAt ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	}
}
