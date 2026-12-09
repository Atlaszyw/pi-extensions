/**
 * The roster: which sessions form which group, and who leads each one. The user writes it from
 * the chat window's group panel; sessions only read it. One file, `<root>/roster.json`, written
 * whole with tmp + rename, so a reader opening it by name never sees half of it.
 *
 * A member that runs /new gets a new session id. The roster keeps the id it was given; who that
 * entry means now is resolved from the takeover links in the registrations (`successor` on the
 * old one, `predecessor` on the new one), but only for takeovers at or after the rev the entry
 * was added in: a replaced session the user adds back later stays itself.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { normalizeGroupName } from "./groups.ts";
import type { Peer } from "./peers.ts";
import { writeFileAtomic } from "./store.ts";

export const ROSTER_FILE = "roster.json";

export interface RosterMember {
	id: string;
	/** The roster rev this id was added (or last rewritten) in. */
	since: number;
}

export interface RosterGroup {
	leader: string;
	members: RosterMember[];
}

export interface Roster {
	v: 1;
	rev: number;
	groups: Record<string, RosterGroup>;
}

export const EMPTY_ROSTER: Roster = Object.freeze({ v: 1, rev: 0, groups: Object.freeze({}) }) as Roster;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRev(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function errno(error: unknown): string | undefined {
	return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

/** One group's shape, or undefined; members repeated within the group are kept once. */
function groupShape(name: string, value: unknown): RosterGroup | undefined {
	const norm = normalizeGroupName(name);
	if (!norm.ok || norm.name !== name) return undefined;
	if (!isRecord(value) || typeof value.leader !== "string" || !Array.isArray(value.members)) return undefined;
	const members: RosterMember[] = [];
	for (const entry of value.members) {
		if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0 || !isRev(entry.since)) return undefined;
		if (!members.some((m) => m.id === entry.id)) members.push({ id: entry.id, since: entry.since });
	}
	return { leader: value.leader, members };
}

/**
 * A roster, or undefined when the top level is not one. A group that breaks the rules is dropped:
 * fewer than two members, a leader who is not a member, a bad name or entry. An id in several
 * groups stays in the first by name and is taken out of the others (which may then be dropped).
 */
export function validateRoster(x: unknown): Roster | undefined {
	if (!isRecord(x) || x.v !== 1 || !isRev(x.rev) || !isRecord(x.groups)) return undefined;
	const groups: Record<string, RosterGroup> = {};
	const taken = new Set<string>();
	for (const name of Object.keys(x.groups).sort()) {
		const shape = groupShape(name, x.groups[name]);
		if (!shape) continue;
		const members = shape.members.filter((m) => !taken.has(m.id));
		if (members.length < 2 || !members.some((m) => m.id === shape.leader)) continue;
		for (const m of members) taken.add(m.id);
		groups[name] = { leader: shape.leader, members };
	}
	return { v: 1, rev: x.rev, groups };
}

/** Whether validation kept every group and every entry of the file as written. */
function isWhole(parsed: unknown, roster: Roster): boolean {
	if (!isRecord(parsed) || !isRecord(parsed.groups)) return false;
	const names = Object.keys(parsed.groups);
	if (names.length !== Object.keys(roster.groups).length) return false;
	return names.every((name) => {
		const raw = (parsed.groups as Record<string, unknown>)[name];
		const kept = roster.groups[name];
		return kept !== undefined && isRecord(raw) && Array.isArray(raw.members) && raw.members.length === kept.members.length;
	});
}

export async function readRoster(root: string): Promise<Roster | "missing" | "invalid"> {
	let fh;
	try {
		fh = await open(join(root, ROSTER_FILE), "r");
	} catch (error) {
		if (errno(error) === "ENOENT") return "missing";
		throw error;
	}
	try {
		const raw = await fh.readFile("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return "invalid";
		}
		const roster = validateRoster(parsed);
		// A file validation had to cut anything from is broken as a whole: dropping one bad group
		// would silently take its members out of it, and a fold or a panel save would make that
		// permanent. The reader keeps its last good roster instead.
		return roster && isWhole(parsed, roster) ? roster : "invalid";
	} finally {
		await fh.close();
	}
}

/**
 * Write `next` as rev expectedRev + 1, unless the roster on disk has moved on from expectedRev
 * (a missing file is rev 0). An unreadable file is overwritten: the panel is how it gets fixed.
 */
export async function saveRoster(
	root: string,
	next: Roster,
	expectedRev: number,
): Promise<{ ok: true; roster: Roster } | { ok: false; current: Roster }> {
	const current = await readRoster(root);
	if (current !== "invalid") {
		const rev = current === "missing" ? 0 : current.rev;
		if (rev !== expectedRev) return { ok: false, current: current === "missing" ? EMPTY_ROSTER : current };
	}
	const roster: Roster = { v: 1, rev: expectedRev + 1, groups: next.groups };
	await writeFileAtomic(root, `.tmp-roster-${randomBytes(4).toString("hex")}`, ROSTER_FILE, `${JSON.stringify(roster, null, 2)}\n`);
	return { ok: true, roster };
}

/** The last good roster of a folder; a broken file keeps the previous one. */
export class RosterCache {
	private readonly root: string;
	private roster: Roster = EMPTY_ROSTER;

	constructor(root: string) {
		this.root = root;
	}

	current(): Roster {
		return this.roster;
	}

	/** Start from a roster known to be good (handed over by the session /new replaced) until a read succeeds. */
	seed(roster: Roster): void {
		if (this.roster.rev === 0) this.roster = roster;
	}

	/** "invalid" (a broken file, or a read that failed) keeps the last good roster. */
	async refresh(): Promise<"ok" | "missing" | "invalid"> {
		let read: Roster | "missing" | "invalid";
		try {
			read = await readRoster(this.root);
		} catch {
			return "invalid";
		}
		if (read === "invalid") return "invalid";
		if (read === "missing") {
			this.roster = EMPTY_ROSTER;
			return "missing";
		}
		this.roster = read;
		return "ok";
	}
}

// ------------------------------------------------------------------ resolution

export interface GroupView {
	name: string;
	/** Undefined when the leader's seat lost a conflict to another group. */
	leader?: string;
	/** Resolved session ids, in roster order. */
	members: string[];
}

export interface ResolvedRoster {
	groups: GroupView[];
	/** Every id passed on the way from a roster entry to its current session → that session. */
	redirects: Map<string, string>;
}

export interface Membership {
	group: string;
	role: "leader" | "member";
	leaderId?: string;
	members: string[];
}

/** Sessions that took `id` over at or after `since`. */
function successorsOf(id: string, since: number, byId: Map<string, Peer>, peers: Peer[]): string[] {
	const out = new Set<string>();
	const link = byId.get(id)?.reg.successor;
	if (link && link.rev >= since) out.add(link.id);
	for (const p of peers) {
		const back = p.reg.predecessor;
		if (back && back.id === id && back.rev >= since) out.add(p.reg.id);
	}
	return [...out];
}

/**
 * One of several claimants: a working session first (one named only by an old registration is
 * not scanned yet, so it is just starting and counts as working), then the greatest id — pi's
 * ids are UUIDv7, so that is the newest.
 */
function pick(ids: string[], byId: Map<string, Peer>): string {
	const working = ids.filter((id) => byId.get(id)?.state !== "exited");
	const pool = working.length > 0 ? working : ids;
	return [...pool].sort().at(-1)!;
}

function follow(entry: RosterMember, byId: Map<string, Peer>, peers: Peer[]): { final: string; passed: string[] } {
	let current = entry.id;
	const passed: string[] = [];
	const visited = new Set([current]);
	for (;;) {
		const next = successorsOf(current, entry.since, byId, peers).filter((id) => !visited.has(id));
		if (next.length === 0) return { final: current, passed };
		passed.push(current);
		current = pick(next, byId);
		visited.add(current);
	}
}

interface Seat {
	group: string;
	index: number;
	final: string;
	direct: boolean;
}

/** Resolve each entry, then settle sessions reached from more than one entry. */
function seats(roster: Roster, peers: Peer[]): { won: Map<string, Seat[]>; redirects: Map<string, string> } {
	const byId = new Map(peers.map((p) => [p.reg.id, p]));
	const redirects = new Map<string, string>();
	const claims = new Map<string, Seat[]>();
	const names = Object.keys(roster.groups).sort();
	for (const name of names) {
		const group = roster.groups[name]!;
		group.members.forEach((entry, index) => {
			const { final, passed } = follow(entry, byId, peers);
			for (const id of passed) redirects.set(id, final);
			const seat: Seat = { group: name, index, final, direct: final === entry.id };
			claims.set(final, [...(claims.get(final) ?? []), seat]);
		});
	}
	const won = new Map<string, Seat[]>();
	for (const list of claims.values()) {
		// Named directly beats reached through a takeover; then the group first by name, then
		// the entry first in its group.
		const winner = [...list].sort((a, b) => {
			if (a.direct !== b.direct) return a.direct ? -1 : 1;
			if (a.group !== b.group) return a.group < b.group ? -1 : 1;
			return a.index - b.index;
		})[0]!;
		won.set(winner.group, [...(won.get(winner.group) ?? []), winner]);
	}
	return { won, redirects };
}

export function resolveRoster(roster: Roster, peers: Peer[]): ResolvedRoster {
	const { won, redirects } = seats(roster, peers);
	const groups: GroupView[] = [];
	for (const name of Object.keys(roster.groups).sort()) {
		const group = roster.groups[name]!;
		const kept = (won.get(name) ?? []).sort((a, b) => a.index - b.index);
		const leaderIndex = group.members.findIndex((m) => m.id === group.leader);
		const leaderSeat = kept.find((s) => s.index === leaderIndex);
		groups.push({
			name,
			...(leaderSeat ? { leader: leaderSeat.final } : {}),
			members: kept.map((s) => s.final),
		});
	}
	return { groups, redirects };
}

export function membershipOf(resolved: ResolvedRoster, id: string): Membership | undefined {
	const group = resolved.groups.find((g) => g.members.includes(id));
	if (!group) return undefined;
	return {
		group: group.name,
		role: group.leader === id ? "leader" : "member",
		...(group.leader !== undefined ? { leaderId: group.leader } : {}),
		members: [...group.members],
	};
}

/**
 * The roster with every entry that resolves to another session rewritten to that session, its
 * `since` set to the rev this roster will be saved as (rev + 1; saveRoster bumps rev). An entry
 * that lost a conflict is left as it is. Undefined when nothing would change.
 */
export function foldRoster(roster: Roster, resolved: ResolvedRoster): Roster | undefined {
	let changed = false;
	const groups: Record<string, RosterGroup> = {};
	const nextSince = roster.rev + 1;
	for (const [name, group] of Object.entries(roster.groups)) {
		const view = resolved.groups.find((g) => g.name === name);
		const named = new Set(group.members.map((m) => m.id));
		let leader = group.leader;
		const members = group.members.map((entry) => {
			const final = resolved.redirects.get(entry.id);
			// Only an entry whose session is still in this group's view is rewritten, and never
			// onto an id the group already names.
			if (final === undefined || final === entry.id || named.has(final) || !view?.members.includes(final)) return entry;
			changed = true;
			if (entry.id === group.leader) leader = final;
			return { id: final, since: nextSince };
		});
		groups[name] = { leader, members };
	}
	return changed ? { v: 1, rev: roster.rev, groups } : undefined;
}

/**
 * One fold step as the chat window runs it: re-read the roster, resolve it against `peers`, and
 * save the folded roster when any entry moved to a session that took it over. True when it saved;
 * false when nothing moved, or the roster changed under it, or the write failed (the next round
 * tries again).
 */
export async function foldIfNeeded(root: string, cache: RosterCache, peers: Peer[]): Promise<boolean> {
	// Never write over a file that cannot be read: the user is fixing it, or will.
	if ((await cache.refresh()) === "invalid") return false;
	const current = cache.current();
	const folded = foldRoster(current, resolveRoster(current, peers));
	if (!folded) return false;
	try {
		const saved = await saveRoster(root, folded, current.rev);
		if (!saved.ok) return false;
	} catch {
		return false;
	}
	await cache.refresh();
	return true;
}

/** Any session that took this one over, whatever the rev (for the panel's label). */
export function replacedBy(peers: Peer[], id: string): string | undefined {
	const byId = new Map(peers.map((p) => [p.reg.id, p]));
	const ids = successorsOf(id, 0, byId, peers);
	return ids.length > 0 ? pick(ids, byId) : undefined;
}
