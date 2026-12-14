/**
 * Peer liveness and target resolution for the intercom extension.
 *
 * Liveness is judged only from what THIS process has seen: a registration is online when
 * the beat counter was observed to change within the alive window. A peer's own timestamps
 * (written on another node, with a possibly different clock) are never compared to ours.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import { listRegistrationIds, readRegistration, type Registration } from "./store.ts";

export type PeerState = "online" | "silent" | "exited";

export interface Peer {
	reg: Registration;
	state: PeerState;
	/** Local clock time of the last observed change. */
	lastChangeMs: number;
}

export interface Timing {
	heartbeatMs: number;
	/** A peer whose beat has not changed for this long is silent. */
	aliveMs: number;
	/** Allowance for the first sight of a registration, whose mtime comes from the NFS server. */
	firstSeenMs: number;
	/** A claim left behind by another owner is reclaimed after this long of local observation. */
	reclaimMs: number;
	/** A registration unchanged for this long is removed by any session. */
	staleMs: number;
}

const DEFAULT_HEARTBEAT_MS = 20_000;
const STALE_MS = 24 * 3600_000;

export function timing(env: NodeJS.ProcessEnv): Timing {
	const raw = Number(env.PI_INTERCOM_HEARTBEAT_MS);
	const heartbeatMs = Number.isSafeInteger(raw) && raw > 0 ? raw : DEFAULT_HEARTBEAT_MS;
	return {
		heartbeatMs,
		aliveMs: Math.round(heartbeatMs * 4.5),
		firstSeenMs: heartbeatMs * 6,
		reclaimMs: heartbeatMs * 6,
		staleMs: STALE_MS,
	};
}

interface Observed {
	reg: Registration;
	beat: number;
	lastChangeMs: number;
}

export class PeerTracker {
	private readonly t: Timing;
	private readonly clock: () => number;
	private readonly observed = new Map<string, Observed>();

	constructor(t: Timing, now: () => number = Date.now) {
		this.t = t;
		this.clock = now;
	}

	observe(reg: Registration, mtimeMs: number): void {
		const now = this.clock();
		const prev = this.observed.get(reg.id);
		if (!prev) {
			// First sight has no local observation yet: trust a recent mtime, with a wide
			// margin because that mtime came from the file server's clock. A registration that
			// already looks stale must be immediately eligible for cleanup, or a session that
			// died before this process started would keep its file until we have watched it
			// for 24 h ourselves.
			const fresh = now - mtimeMs < this.t.firstSeenMs;
			this.observed.set(reg.id, {
				reg,
				beat: reg.beat,
				lastChangeMs: fresh ? now : Math.min(mtimeMs, now - this.t.aliveMs - 1),
			});
			return;
		}
		const lastChangeMs = reg.beat !== prev.beat ? now : prev.lastChangeMs;
		this.observed.set(reg.id, { reg, beat: reg.beat, lastChangeMs });
	}

	forget(id: string): void {
		this.observed.delete(id);
	}

	ids(): string[] {
		return [...this.observed.keys()].sort();
	}

	get(id: string): Peer | undefined {
		const entry = this.observed.get(id);
		return entry ? this.toPeer(entry) : undefined;
	}

	/** Every known session, including this one. */
	peers(): Peer[] {
		return [...this.observed.values()].map((entry) => this.toPeer(entry)).sort((a, b) => (a.reg.id < b.reg.id ? -1 : a.reg.id > b.reg.id ? 1 : 0));
	}

	staleIds(): string[] {
		const now = this.clock();
		return [...this.observed.entries()]
			.filter(([, entry]) => now - entry.lastChangeMs > this.t.staleMs)
			.map(([id]) => id)
			.sort();
	}

	private toPeer(entry: Observed): Peer {
		return { reg: entry.reg, state: this.stateOf(entry), lastChangeMs: entry.lastChangeMs };
	}

	private stateOf(entry: Observed): PeerState {
		if (entry.reg.status === "exited") return "exited";
		return this.clock() - entry.lastChangeMs <= this.t.aliveMs ? "online" : "silent";
	}
}

/**
 * Re-read every registration by exact name: the listing only finds ids that are new, and
 * a stale directory cache can hide a fresh one but never corrupts a file opened by name.
 *
 * A read that fails for a reason other than "missing" (ESTALE, EIO, a transient NFS
 * error) skips that id for this round: its tracked state stays as it was, and one bad
 * registration never stops the others from updating.
 */
export async function scanPeers(
	root: string,
	tracker: PeerTracker,
	reader: (root: string, id: string) => Promise<{ reg: Registration; mtimeMs: number } | "missing" | "invalid"> = readRegistration,
): Promise<void> {
	const listed = await listRegistrationIds(root);
	const known = tracker.ids();
	let round = [...new Set([...listed, ...known])];
	const read = new Set<string>();
	// A session that took another over after a /new is named in the old registration, which
	// is read by name; its own file may not be listed yet on NFS, but it opens by name.
	for (let hop = 0; hop < SUCCESSOR_HOPS && round.length > 0; hop++) {
		for (const id of round) read.add(id);
		await readRound(root, tracker, reader, round);
		round = [
			...new Set(
				round.flatMap((id) => {
					const next = tracker.get(id)?.reg.successor?.id;
					return next !== undefined && !read.has(next) ? [next] : [];
				}),
			),
		];
	}
}

/** How many successor hops one scan follows past the listing; a loop stops here. */
const SUCCESSOR_HOPS = 8;

async function readRound(
	root: string,
	tracker: PeerTracker,
	reader: (root: string, id: string) => Promise<{ reg: Registration; mtimeMs: number } | "missing" | "invalid">,
	all: string[],
): Promise<void> {
	await Promise.all(
		all.map(async (id) => {
			let read: Awaited<ReturnType<typeof reader>>;
			try {
				read = await reader(root, id);
			} catch {
				return;
			}
			if (read === "missing") {
				// Gone: either removed by another session's cleanup or the session vanished.
				tracker.forget(id);
				return;
			}
			if (read === "invalid") {
				// Another version's registration, or a corrupt file: never list it as a peer.
				tracker.forget(id);
				return;
			}
			tracker.observe(read.reg, read.mtimeMs);
		}),
	);
}

export function displayName(reg: Registration): string {
	// No host in the fallback: a session resumed on another node keeps its id but changes
	// host, and a name that moves is useless for addressing.
	return reg.name ?? shortId(reg.id);
}

/**
 * The random end of a session id, without dashes. pi's session ids are UUIDv7, whose first 8 hex
 * digits are a millisecond timestamp: two sessions started within the same minute share them,
 * so the beginning of an id is the worst part to show or address. The last 8 digits are random.
 */
export function shortId(id: string): string {
	return id.replace(/-/g, "").slice(-8);
}

export type Resolved = { ok: true; peer: Peer } | { ok: false; error: string };

const MIN_PREFIX = 4;

function nameMatches(peer: Peer, needle: string): boolean {
	return peer.reg.name !== undefined && peer.reg.name.toLowerCase() === needle.toLowerCase();
}

/**
 * Whether `needle` names the session with this id by part of it: at least MIN_PREFIX characters
 * from the start of the id, or from its end with the dashes removed — the last form is what a
 * list shows for an unnamed session, and what a reply is told to send back.
 */
export function idMatches(id: string, needle: string): boolean {
	if (needle.length < MIN_PREFIX) return false;
	return id.startsWith(needle) || id.replace(/-/g, "").endsWith(needle);
}

/** Longest session name `checkName` accepts, in characters (code points). */
export const NAME_MAX = 32;
/** Words that mean everyone in an @-mention (usermsg.ts), so no session can be called one. */
export const ALL_WORDS = ["所有人", "all", "everyone"];
/** What the chat window calls the user and everyone, plus the @-everyone words. */
const RESERVED_NAMES = ["全体", "你", "you", "user", ...ALL_WORDS];

/**
 * A name this session may take (trimmed), or why not. Sessions find each other by id; a name is
 * a label for people, so it must not be mistaken for anything else: a group (#), a mention (@),
 * the user or everyone in the chat window, another running session (the window's send targets
 * and @ tell sessions apart by name), or part of another session's id — `resolveTarget` tries names first
 * and without case, so such a name would take that session's messages.
 */
export function checkName(input: string, peers: Peer[], selfId: string): { ok: true; name: string } | { ok: false; error: string } {
	const name = input.trim();
	if (name === "") return { ok: false, error: "a session name cannot be empty" };
	if (/[\s\p{Cc}]/u.test(name)) {
		return { ok: false, error: "a session name cannot contain spaces or control characters; use one word such as reviewer or sim-runner" };
	}
	if ([...name].length > NAME_MAX) return { ok: false, error: `a session name is at most ${NAME_MAX} characters` };
	if (name.startsWith("#") || name.startsWith("@")) {
		return { ok: false, error: "a session name cannot start with # (a group) or @ (a mention)" };
	}
	const lower = name.toLowerCase();
	if (RESERVED_NAMES.some((word) => word.toLowerCase() === lower)) {
		return { ok: false, error: `"${name}" is reserved: the chat window uses it for the user or for everyone` };
	}
	const others = peers.filter((p) => p.reg.id !== selfId);
	const taken = others.find((p) => p.state !== "exited" && p.reg.name?.toLowerCase() === lower);
	if (taken) return { ok: false, error: `"${name}" is already the name of session ${shortId(taken.reg.id)}` };
	const byId = others.find((p) => idMatches(p.reg.id, lower));
	if (byId) {
		return { ok: false, error: `"${name}" would be mistaken for the id of session ${displayName(byId.reg)} (${shortId(byId.reg.id)})` };
	}
	return { ok: true, name };
}

/**
 * Resolve a target name, full id, or part of an id — the start or the end of it (design §6).
 * Named matches are tried before id parts, and online sessions before the rest, so a leftover
 * registration of an exited session never shadows the live one with the same name. This session
 * is removed from the candidates first: it is in the roster too, and addressing yourself is an
 * error rather than a self-delivery.
 */
export function resolveTarget(peers: Peer[], to: string, selfId: string): Resolved {
	const needle = to.trim();
	if (needle.length === 0) return { ok: false, error: "no target given" };
	if (needle === selfId) return yourself();

	const others = peers.filter((p) => p.reg.id !== selfId);
	const self = peers.find((p) => p.reg.id === selfId);

	const byId = others.find((p) => p.reg.id === needle);
	if (byId) return { ok: true, peer: byId };

	const named = pick(others.filter((p) => nameMatches(p, needle)));
	if (named.kind === "one") return { ok: true, peer: named.peer };
	if (named.kind === "many") return { ok: false, error: ambiguous(needle, named.peers) };
	if (self && nameMatches(self, needle)) return yourself();

	// An id is addressed by its start or by its end, and a needle that matches one session each
	// way is ambiguous rather than a guess.
	const byPart = pick(others.filter((p) => idMatches(p.reg.id, needle)));
	if (byPart.kind === "one") return { ok: true, peer: byPart.peer };
	if (byPart.kind === "many") return { ok: false, error: ambiguous(needle, byPart.peers) };

	if (needle.length < MIN_PREFIX) {
		return { ok: false, error: `"${needle}" is too short: an id prefix or suffix needs at least ${MIN_PREFIX} characters` };
	}
	if (self && idMatches(self.reg.id, needle)) return yourself();

	return { ok: false, error: `no session matches "${needle}"; use intercom list to see ids` };
}

function yourself(): Resolved {
	return { ok: false, error: "you cannot send a message to yourself" };
}

type Pick = { kind: "one"; peer: Peer } | { kind: "many"; peers: Peer[] } | { kind: "none" };

function pick(candidates: Peer[]): Pick {
	if (candidates.length === 0) return { kind: "none" };
	const online = candidates.filter((p) => p.state === "online");
	const pool = online.length > 0 ? online : candidates;
	if (pool.length === 1) return { kind: "one", peer: pool[0]! };
	return { kind: "many", peers: pool };
}

/** The candidates as `name (short id), host, state`; an unnamed session is its short id once. */
function ambiguous(needle: string, peers: Peer[]): string {
	const list = peers
		.map((p) => {
			const shown = displayName(p.reg);
			const id = shortId(p.reg.id);
			return `${shown === id ? shown : `${shown} (${id})`}, ${p.reg.host}, ${p.state}`;
		})
		.join("; ");
	return `"${needle}" matches ${peers.length} sessions: ${list}. Use a session id`;
}
