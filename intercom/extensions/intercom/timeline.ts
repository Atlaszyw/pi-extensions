/** The chat window's data model: one timeline, the target list and @ completion. Plain node, no pi. */
import type { GroupMessage } from "./groups.ts";
import { displayName, shortId } from "./peers.ts";
import type { Peer } from "./peers.ts";
import type { Message } from "./store.ts";
import type { TabKey } from "./tabs.ts";
import type { GroupMembers, Target } from "./usermsg.ts";

/**
 * Where an entry was read from, which decides the tab it is on: a group's post, or a log copy
 * between two sessions (`from` absent when the user sent it; `to` is a session id or "*").
 */
export type EntrySource = { kind: "post"; group: string } | { kind: "log"; from?: string; to: string };

export interface Entry {
	/** Group post: `g:<group>:<key>`; log copy: `l:<key>`. */
	key: string;
	sentAt: string;
	/** Display name; the user is "you". */
	from: string;
	/** "#design" | "everyone" | a session's display name. */
	to: string;
	/** ask / reply, or a group leader's control request (rename, new). */
	kind?: "ask" | "reply" | "rename" | "new";
	text: string;
	fromUser: boolean;
	source: EntrySource;
}

const USER = "user";

function senderName(from: Message["from"], names: Map<string, string>): string {
	if (from.id === USER) return "you";
	return from.name ?? names.get(from.id) ?? shortId(from.id);
}

export function entryFromPost(group: string, key: string, msg: GroupMessage, names: Map<string, string>): Entry {
	return {
		key: `g:${group}:${key}`,
		sentAt: msg.sentAt,
		from: senderName(msg.from, names),
		to: `#${group}`,
		text: msg.text,
		fromUser: msg.from.id === USER,
		source: { kind: "post", group },
	};
}

export function entryFromLog(key: string, msg: Message, names: Map<string, string>): Entry {
	const e: Entry = {
		key: `l:${key}`,
		sentAt: msg.sentAt,
		from: senderName(msg.from, names),
		to: msg.to === "*" ? "everyone" : (names.get(msg.to) ?? shortId(msg.to)),
		text: msg.text,
		fromUser: msg.from.id === USER,
		source: msg.from.id === USER ? { kind: "log", to: msg.to } : { kind: "log", from: msg.from.id, to: msg.to },
	};
	if (msg.kind === "ask" || msg.kind === "reply") e.kind = msg.kind;
	if (msg.kind === "control" && msg.op !== undefined) {
		e.kind = msg.op;
		// A rename shows the new name; a start-over shows its kickoff (possibly empty).
		if (msg.op === "rename") e.text = msg.name ?? "";
	}
	return e;
}

function compare(a: Entry, b: Entry): number {
	if (a.sentAt !== b.sentAt) return a.sentAt < b.sentAt ? -1 : 1;
	return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Lines the entry at this index takes at the current width, its delivery notes included; at least 1. */
export type Measure = (index: number) => number;

/** The viewport starts at entries[first], with its first `skip` lines above the top edge. */
export interface ViewWindow {
	first: number;
	skip: number;
}

/**
 * The window's entries and where the reader is in them. The place is kept by line, not by entry:
 * either following the bottom, or stopped with a given line of a given entry (by key) on the top
 * row, so entries arriving below or loaded above never move what is on screen. How many lines an
 * entry takes depends on the width and on the delivery notes under it, so every call that needs
 * it is handed a `Measure`.
 */
export class Timeline {
	private list: Entry[] = [];
	private keys = new Set<string>();
	private max: number;
	/** The entry and line on the top row while scrolled away from the bottom; undefined follows the bottom. */
	private pos: { key: string; line: number } | undefined;
	private unseen = 0;

	constructor(opts: { max?: number } = {}) {
		this.max = opts.max ?? 3000;
	}

	add(entries: Entry[]): number {
		// While scrolled away, what sorts after the newest entry so far is news below the view.
		const newest = this.pos ? this.list[this.list.length - 1] : undefined;
		let added = 0;
		for (const e of entries) {
			if (this.keys.has(e.key)) continue;
			this.keys.add(e.key);
			let i = this.list.length;
			while (i > 0 && compare(this.list[i - 1], e) > 0) i--;
			this.list.splice(i, 0, e);
			added++;
			if (newest && compare(e, newest) > 0) this.unseen++;
		}
		while (this.list.length > this.max) {
			const old = this.list.shift();
			if (old) this.keys.delete(old.key);
		}
		return added;
	}

	/**
	 * Swaps in a new set of entries (the tab's share after the roster changed) without moving the
	 * reader: a stopped view stays on its entry and line, or, when that entry left, on the first
	 * entry after it that is still here (following the bottom when none is). What comes in this
	 * way is not news: the "↓ N" count is left as it was.
	 */
	replace(entries: Entry[]): void {
		const next = [...new Map(entries.map((e) => [e.key, e])).values()].sort(compare);
		const kept = next.slice(Math.max(0, next.length - this.max));
		const keys = new Set(kept.map((e) => e.key));
		if (this.pos && !keys.has(this.pos.key)) {
			const at = this.list.findIndex((e) => e.key === this.pos!.key);
			const after = at < 0 ? undefined : this.list.slice(at + 1).find((e) => keys.has(e.key));
			if (after) this.pos = { key: after.key, line: 0 };
			else this.toBottom();
		}
		this.list = kept;
		this.keys = keys;
	}

	entries(): readonly Entry[] {
		return this.list;
	}

	has(key: string): boolean {
		return this.keys.has(key);
	}

	atBottom(): boolean {
		return this.pos === undefined;
	}

	toBottom(): void {
		this.pos = undefined;
		this.unseen = 0;
	}

	/** Stops the view at the first line of the oldest entry loaded (window() follows the bottom again when all of it fits). */
	toTop(): void {
		if (this.list.length > 0) this.pos = { key: this.list[0].key, line: 0 };
	}

	unseenBelow(): number {
		return this.unseen;
	}

	/**
	 * Where the viewport starts for a viewport `height` rows tall. A stopped view whose remaining
	 * lines fit goes back to following the bottom; a line past the end of its entry is clamped,
	 * and an entry that fell off the timeline is replaced by the oldest one.
	 */
	window(height: number, measure: Measure): ViewWindow {
		const at = this.anchor(measure);
		if (at && this.linesFrom(at, measure, height) > height) return at;
		this.toBottom();
		return this.bottom(height, measure);
	}

	/**
	 * Moves the view `delta` lines (negative = up) in a viewport `height` rows tall. True when an
	 * upward move was cut short at the first line of the oldest entry: the caller may load more.
	 */
	scrollBy(delta: number, height: number, measure: Measure): boolean {
		if (delta < 0) {
			let at = this.anchor(measure);
			if (!at) {
				// Everything fits on one screen: the top is already in view, and there is nothing to stop at.
				if (this.linesFrom({ first: 0, skip: 0 }, measure, height) <= height) return true;
				at = this.bottom(height, measure);
			}
			let { first, skip } = at;
			let left = -delta;
			while (left > 0) {
				if (skip > 0) {
					const step = Math.min(skip, left);
					skip -= step;
					left -= step;
				} else if (first > 0) {
					first--;
					skip = Math.max(1, measure(first));
				} else {
					break;
				}
			}
			this.pos = { key: this.list[first].key, line: skip };
			return left > 0;
		}
		const at = this.anchor(measure);
		if (!at || delta === 0) return false;
		let { first, skip } = at;
		let left = delta;
		while (left > 0) {
			const rest = Math.max(1, measure(first)) - 1 - skip;
			if (rest > 0) {
				const step = Math.min(rest, left);
				skip += step;
				left -= step;
			} else if (first < this.list.length - 1) {
				first++;
				skip = 0;
				left--;
			} else {
				break;
			}
		}
		this.pos = { key: this.list[first].key, line: skip };
		if (this.linesFrom({ first, skip }, measure, height) <= height) this.toBottom();
		return false;
	}

	/** The stopped position as indexes, normalized; undefined while following the bottom. */
	private anchor(measure: Measure): ViewWindow | undefined {
		if (!this.pos) return undefined;
		if (this.list.length === 0) {
			this.toBottom();
			return undefined;
		}
		const key = this.pos.key;
		const first = this.list.findIndex((e) => e.key === key);
		if (first < 0) {
			this.pos = { key: this.list[0].key, line: 0 };
			return { first: 0, skip: 0 };
		}
		const skip = Math.min(this.pos.line, Math.max(1, measure(first)) - 1);
		this.pos.line = skip;
		return { first, skip };
	}

	/** Lines from a position to the end, counted only until they pass `limit`. */
	private linesFrom(at: ViewWindow, measure: Measure, limit: number): number {
		let lines = -at.skip;
		for (let i = at.first; i < this.list.length && lines <= limit; i++) lines += Math.max(1, measure(i));
		return lines;
	}

	/** The window that puts the last line of the last entry on the bottom row. */
	private bottom(height: number, measure: Measure): ViewWindow {
		let used = 0;
		for (let i = this.list.length - 1; i >= 0; i--) {
			const lines = Math.max(1, measure(i));
			if (used + lines >= height) return { first: i, skip: used + lines - height };
			used += lines;
		}
		return { first: 0, skip: 0 };
	}
}

/** A send target as a tab offers it; `leader` marks a group's leader among the sessions on All. */
export interface Choice {
	label: string;
	target: Target;
	leader?: true;
}

/**
 * Who a tab sends to. All: everyone, then every session running now (heartbeat seen), the leaders
 * in `leaders` marked. A group's tab: the group, then its members running now. A session another
 * one took over (`replaced`) is never a target.
 */
export function targetsFor(
	tab: TabKey,
	members: GroupMembers,
	peers: Peer[],
	replaced: ReadonlySet<string> = new Set(),
	leaders: ReadonlySet<string> = new Set(),
): Choice[] {
	const group = tab === "all" ? undefined : tab.slice(1);
	const wanted = group === undefined ? () => true : (id: string) => members.get(group)?.includes(id) ?? false;
	const first: Choice =
		group === undefined ? { label: "everyone", target: { kind: "all" } } : { label: `#${group}`, target: { kind: "group", group } };
	const sessions = peers
		.filter((p) => p.state === "online" && !replaced.has(p.reg.id) && wanted(p.reg.id))
		.map((p): Choice => {
			const choice: Choice = { label: displayName(p.reg), target: { kind: "direct", id: p.reg.id } };
			if (group === undefined && leaders.has(p.reg.id)) choice.leader = true;
			return choice;
		})
		.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
	return [first, ...sessions];
}

/** Completes the `@word` that ends at the cursor; undefined when there is nothing to add. */
export function completeMention(
	input: string,
	cursor: number,
	names: string[],
): { input: string; cursor: number } | undefined {
	let start = cursor;
	while (start > 0 && !/\s/.test(input[start - 1])) start--;
	const word = input.slice(start, cursor);
	if (!word.startsWith("@")) return undefined;
	const prefix = word.slice(1);
	const matches = names.filter((n) => n.toLowerCase().startsWith(prefix.toLowerCase()));
	if (matches.length === 0) return undefined;
	const before = input.slice(0, start);
	const after = input.slice(cursor);
	if (matches.length === 1) {
		const text = `${before}@${matches[0]} `;
		return { input: text + after, cursor: text.length };
	}
	let common = matches[0];
	for (const m of matches) while (!m.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
	if (common.length <= prefix.length) return undefined;
	const text = `${before}@${common}`;
	return { input: text + after, cursor: text.length };
}
