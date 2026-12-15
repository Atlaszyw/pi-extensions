/**
 * The chat window's tabs: All and one per group in the roster. Which tabs each entry is on, and a
 * timeline per tab. Plain node, no pi.
 *
 * All has every entry; a group's tab has the group's share of them, worked out against the
 * roster as it is now, so again whenever the roster (or a takeover) changes. A group's posts are
 * on its tab; a log copy is on a group's tab when every session in it (the user does not count)
 * sits in that group, and on All only otherwise.
 */

import type { Peer } from "./peers.ts";
import type { ResolvedRoster } from "./roster.ts";
import { Timeline } from "./timeline.ts";
import type { Entry } from "./timeline.ts";

export type TabKey = "all" | `#${string}`;

export const ALL: TabKey = "all";

export function groupTab(group: string): TabKey {
	return `#${group}`;
}

const V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The creation time a UUIDv7 carries in its first 48 bits (pi's session ids are v7); undefined for any other id. */
export function uuidV7Ms(id: string): number | undefined {
	const m = V7.exec(id);
	return m ? Number.parseInt(`${m[1]}${m[2]}`, 16) : undefined;
}

export interface Seats {
	/** The groups in the roster, by name. */
	groups: readonly string[];
	/** Each resolved member's session id → its group. */
	groupOf: ReadonlyMap<string, string>;
	/**
	 * A session that was taken over after a /new → the session that took it over, and when (the
	 * new session's id carries its creation time; Infinity when it carries none).
	 */
	takeovers: ReadonlyMap<string, { id: string; atMs: number }>;
}

/**
 * The seats as the window sees them now. Takeovers come from the registrations' links, not from
 * the roster's redirects: once the window has folded the roster to name the new session, the old
 * id is no longer passed on the way to it, yet its messages from before the takeover still belong
 * to the seat.
 */
export function seatsFrom(resolved: ResolvedRoster, peers: Peer[]): Seats {
	const groupOf = new Map<string, string>();
	for (const g of resolved.groups) for (const id of g.members) groupOf.set(id, g.name);
	const claims = new Map<string, Set<string>>();
	const claim = (oldId: string, newId: string) => {
		if (oldId === newId) return;
		const set = claims.get(oldId) ?? new Set<string>();
		set.add(newId);
		claims.set(oldId, set);
	};
	for (const p of peers) {
		if (p.reg.predecessor) claim(p.reg.predecessor.id, p.reg.id);
		if (p.reg.successor) claim(p.reg.id, p.reg.successor.id);
	}
	const takeovers = new Map<string, { id: string; atMs: number }>();
	for (const [oldId, ids] of claims) {
		// More than one claimant (an odd case): the newest id, as the roster settles it.
		const id = [...ids].sort().at(-1)!;
		takeovers.set(oldId, { id, atMs: uuidV7Ms(id) ?? Number.POSITIVE_INFINITY });
	}
	return { groups: resolved.groups.map((g) => g.name).sort(), groupOf, takeovers };
}

/** Equal for two seats exactly when every entry lands on the same tab under both. */
export function seatsKey(seats: Seats): string {
	const byKey = <V>(m: ReadonlyMap<string, V>) => [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return JSON.stringify([seats.groups, byKey(seats.groupOf), byKey(seats.takeovers).map(([k, t]) => [k, t.id])]);
}

/** Longest takeover chain followed; a loop stops sooner. */
const MAX_HOPS = 8;

/** The session that holds `id`'s seat for a message sent at `atMs`. */
function seatAt(id: string, atMs: number, takeovers: Seats["takeovers"]): string {
	let current = id;
	const visited = new Set([id]);
	for (let hop = 0; hop < MAX_HOPS; hop++) {
		const next = takeovers.get(current);
		// Only what was sent before the takeover moves on: after it, the old session speaks for itself.
		if (!next || !(atMs < next.atMs) || visited.has(next.id)) break;
		current = next.id;
		visited.add(current);
	}
	return current;
}

/** The session in `id`'s seat now: every takeover is followed, however recent. */
export function seatNow(id: string, seats: Seats): string {
	return seatAt(id, Number.NEGATIVE_INFINITY, seats.takeovers);
}

/** The group a log copy belongs to: the one every session in it sits in, if there is one. */
function groupOfCopy(entry: Entry, src: { from?: string; to: string }, seats: Seats): string | undefined {
	if (src.to === "*") return undefined;
	const at = Date.parse(entry.sentAt);
	const ids = src.from !== undefined ? [src.from, src.to] : [src.to];
	let group: string | undefined;
	for (const id of ids) {
		const g = seats.groupOf.get(seatAt(id, at, seats.takeovers));
		if (g === undefined || (group !== undefined && g !== group)) return undefined;
		group = g;
	}
	return group;
}

/** The tabs an entry is on: All, then its group's tab if it has one; none for a post of a group the roster no longer has. */
export function tabsOf(entry: Entry, seats: Seats): TabKey[] {
	const src = entry.source;
	if (src.kind === "post") return seats.groups.includes(src.group) ? [ALL, groupTab(src.group)] : [];
	const group = groupOfCopy(entry, src, seats);
	return group !== undefined ? [ALL, groupTab(group)] : [ALL];
}

const NO_SEATS: Seats = { groups: [], groupOf: new Map(), takeovers: new Map() };

/**
 * One timeline per tab, the tab on screen, and the unread entries of the others. Until the first
 * `setSeats` there are no groups, and everything is on All. An entry is read once on whichever
 * tab shows it: it is unread on none of its tabs after that.
 */
export class TabbedTimeline {
	private readonly max: number;
	private seats_: Seats = NO_SEATS;
	private seatsSig = seatsKey(NO_SEATS);
	private readonly lines = new Map<TabKey, Timeline>();
	/** Per tab, the keys of the entries on it that arrived while none of their tabs was on screen. */
	private readonly unreadKeys = new Map<TabKey, Set<string>>();
	private shown: TabKey = ALL;

	constructor(opts: { max?: number } = {}) {
		this.max = opts.max ?? 3000;
	}

	/**
	 * The roster or a takeover may have changed: when the seats route anything differently, every
	 * entry is routed again. A tab whose group left goes, with its entries (a dissolved group's
	 * posts are deleted) and its unread count; the tab on screen going means All is shown.
	 */
	setSeats(seats: Seats): void {
		const sig = seatsKey(seats);
		if (sig === this.seatsSig) return;
		// Each entry once: All may have let go of old entries a group's tab still holds.
		const byKey = new Map<string, Entry>();
		for (const line of this.lines.values()) for (const e of line.entries()) byKey.set(e.key, e);
		const all = [...byKey.values()];
		this.seats_ = seats;
		this.seatsSig = sig;
		const unread = new Set([...this.unreadKeys.values()].flatMap((keys) => [...keys]));
		this.unreadKeys.clear();
		for (const tab of [...this.lines.keys()]) if (!this.has(tab)) this.lines.delete(tab);
		if (!this.has(this.shown)) this.shown = ALL;
		const byTab = this.route(all);
		for (const tab of this.tabs()) this.timeline(tab).replace(byTab.get(tab) ?? []);
		// Unread news moves with its entries; what lands on the tab on screen is seen.
		for (const e of all) if (unread.has(e.key)) this.markUnread(e.key, tabsOf(e, seats));
	}

	/**
	 * Puts new entries on their tabs; returns how many each tab took. With `unread`, an entry none
	 * of whose tabs is on screen counts as unread on each tab it is new to, except the user's own.
	 */
	add(entries: Entry[], opts: { unread: boolean }): Map<TabKey, number> {
		const news: { key: string; tabs: TabKey[] }[] = [];
		if (opts.unread) {
			for (const e of entries) {
				const tabs = tabsOf(e, this.seats_);
				if (e.fromUser || tabs.includes(this.shown)) continue;
				const fresh = tabs.filter((tab) => !this.timeline(tab).has(e.key));
				if (fresh.length > 0) news.push({ key: e.key, tabs: fresh });
			}
		}
		const out = new Map<TabKey, number>();
		for (const [tab, list] of this.route(entries)) out.set(tab, this.timeline(tab).add(list));
		for (const n of news) this.markUnread(n.key, n.tabs);
		return out;
	}

	/** The seats entries are routed by now. */
	seats(): Seats {
		return this.seats_;
	}

	/** All, then the groups by name. */
	tabs(): TabKey[] {
		return [ALL, ...this.seats_.groups.map(groupTab)];
	}

	has(tab: TabKey): boolean {
		return tab === ALL || this.seats_.groups.includes(tab.slice(1));
	}

	/** The tab's timeline; an empty one, kept nowhere, for a tab that does not exist. */
	timeline(tab: TabKey): Timeline {
		let line = this.lines.get(tab);
		if (!line) {
			line = new Timeline({ max: this.max });
			if (this.has(tab)) this.lines.set(tab, line);
		}
		return line;
	}

	unread(tab: TabKey): number {
		return this.unreadKeys.get(tab)?.size ?? 0;
	}

	current(): TabKey {
		return this.shown;
	}

	/** Shows the tab: what was unread on it is read, on every tab it is on (on All, that is everything). */
	show(tab: TabKey): void {
		if (!this.has(tab)) return;
		this.shown = tab;
		if (tab === ALL) {
			this.unreadKeys.clear();
			return;
		}
		const seen = this.unreadKeys.get(tab);
		this.unreadKeys.delete(tab);
		if (!seen) return;
		for (const [other, keys] of this.unreadKeys) {
			for (const key of seen) keys.delete(key);
			if (keys.size === 0) this.unreadKeys.delete(other);
		}
	}

	/** `key` is news on `tabs`, unless one of them is on screen. */
	private markUnread(key: string, tabs: TabKey[]): void {
		if (tabs.includes(this.shown)) return;
		for (const tab of tabs) {
			const keys = this.unreadKeys.get(tab) ?? new Set<string>();
			keys.add(key);
			this.unreadKeys.set(tab, keys);
		}
	}

	private route(entries: Entry[]): Map<TabKey, Entry[]> {
		const out = new Map<TabKey, Entry[]>();
		for (const e of entries) {
			for (const tab of tabsOf(e, this.seats_)) {
				const list = out.get(tab) ?? [];
				list.push(e);
				out.set(tab, list);
			}
		}
		return out;
	}
}

// ------------------------------------------------------------------ the tab row

/** How a tab reads in the tab row: `[All]`, `[#alpha]`, `[#alpha 3]`, `[#alpha 99+]`. */
export function tabLabel(tab: TabKey, unread: number): string {
	const name = tab === ALL ? "All" : tab;
	if (unread <= 0) return `[${name}]`;
	return `[${name} ${unread > 99 ? "99+" : unread}]`;
}

/** Columns between two tabs on a row. */
export const TAB_GAP = 2;

/**
 * Which labels go on which row (indexes, in order), filling each row before the next; a label
 * wider than the screen gets a row of its own. Nothing is cut, so every tab stays clickable.
 */
export function layoutTabs(labels: string[], width: number, measure: (s: string) => number): number[][] {
	const rows: number[][] = [];
	let row: number[] = [];
	let used = 0;
	labels.forEach((label, i) => {
		const w = measure(label);
		if (row.length > 0 && used + TAB_GAP + w > width) {
			rows.push(row);
			row = [];
			used = 0;
		}
		used += (row.length > 0 ? TAB_GAP : 0) + w;
		row.push(i);
	});
	if (row.length > 0) rows.push(row);
	return rows;
}
