/** The chat window's data model: one timeline, the target list and @ completion. Plain node, no pi. */
import type { GroupMessage } from "./groups.ts";
import { displayName, shortId } from "./peers.ts";
import type { Peer } from "./peers.ts";
import type { Message } from "./store.ts";
import type { Target } from "./usermsg.ts";

export interface Entry {
	/** Group post: `g:<group>:<key>`; log copy: `l:<key>`. */
	key: string;
	sentAt: string;
	/** Display name; the user is "你". */
	from: string;
	/** "#design" | "全体" | a session's display name. */
	to: string;
	kind?: "ask" | "reply";
	text: string;
	fromUser: boolean;
}

const USER = "user";

function senderName(from: Message["from"], names: Map<string, string>): string {
	if (from.id === USER) return "你";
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
	};
}

export function entryFromLog(key: string, msg: Message, names: Map<string, string>): Entry {
	const e: Entry = {
		key: `l:${key}`,
		sentAt: msg.sentAt,
		from: senderName(msg.from, names),
		to: msg.to === "*" ? "全体" : (names.get(msg.to) ?? shortId(msg.to)),
		text: msg.text,
		fromUser: msg.from.id === USER,
	};
	if (msg.kind === "ask" || msg.kind === "reply") e.kind = msg.kind;
	return e;
}

function compare(a: Entry, b: Entry): number {
	if (a.sentAt !== b.sentAt) return a.sentAt < b.sentAt ? -1 : 1;
	return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export class Timeline {
	private list: Entry[] = [];
	private keys = new Set<string>();
	private max: number;
	/** Entries below the last visible one; 0 follows the bottom. */
	private off = 0;
	private unseen = 0;

	constructor(opts: { max?: number } = {}) {
		this.max = opts.max ?? 3000;
	}

	add(entries: Entry[]): number {
		const anchor = this.off > 0 ? this.list[this.list.length - 1 - this.off] : undefined;
		let added = 0;
		let below = 0;
		for (const e of entries) {
			if (this.keys.has(e.key)) continue;
			this.keys.add(e.key);
			let i = this.list.length;
			while (i > 0 && compare(this.list[i - 1], e) > 0) i--;
			this.list.splice(i, 0, e);
			added++;
			if (anchor && compare(e, anchor) > 0) below++;
		}
		this.off += below;
		this.unseen += below;
		while (this.list.length > this.max) {
			const old = this.list.shift();
			if (old) this.keys.delete(old.key);
		}
		this.off = Math.min(this.off, Math.max(0, this.list.length - 1));
		return added;
	}

	entries(): readonly Entry[] {
		return this.list;
	}

	offset(): number {
		return this.off;
	}

	atBottom(): boolean {
		return this.off === 0;
	}

	scrollUp(n: number): void {
		this.off = Math.min(this.off + Math.max(0, n), Math.max(0, this.list.length - 1));
	}

	scrollDown(n: number): void {
		this.off = Math.max(0, this.off - Math.max(0, n));
		if (this.off === 0) this.unseen = 0;
	}

	toBottom(): void {
		this.off = 0;
		this.unseen = 0;
	}

	unseenBelow(): number {
		return this.unseen;
	}
}

export function targetsFor(groups: string[], peers: Peer[]): { label: string; target: Target }[] {
	const out: { label: string; target: Target }[] = [{ label: "全体", target: { kind: "all" } }];
	for (const g of [...groups].sort()) out.push({ label: `#${g}`, target: { kind: "group", group: g } });
	const sessions = peers
		.map((p) => ({ label: displayName(p.reg), target: { kind: "direct", id: p.reg.id } as Target }))
		.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
	return [...out, ...sessions];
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
