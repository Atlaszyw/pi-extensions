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
			// margin because that mtime came from the file server's clock. Anything older
			// starts out silent rather than pretending to be online.
			const fresh = now - mtimeMs < this.t.firstSeenMs;
			this.observed.set(reg.id, {
				reg,
				beat: reg.beat,
				lastChangeMs: fresh ? now : now - this.t.aliveMs - 1,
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
 */
export async function scanPeers(root: string, tracker: PeerTracker): Promise<void> {
	const listed = await listRegistrationIds(root);
	const known = tracker.ids();
	const all = [...new Set([...listed, ...known])];
	await Promise.all(
		all.map(async (id) => {
			const read = await readRegistration(root, id);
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
	return reg.name ?? `${reg.host}-${reg.id.slice(0, 6)}`;
}

export type Resolved = { ok: true; peer: Peer } | { ok: false; error: string };

const MIN_PREFIX = 4;

/**
 * Resolve a target name, full id, or id prefix (design §6). Named matches are tried
 * before prefixes, and online sessions before the rest, so a leftover registration of an
 * exited session never shadows the live one with the same name.
 */
export function resolveTarget(peers: Peer[], to: string, selfId: string): Resolved {
	const needle = to.trim();
	if (needle.length === 0) return { ok: false, error: "no target given" };
	if (needle === selfId) return { ok: false, error: "you cannot send a message to yourself" };

	const byId = peers.find((p) => p.reg.id === needle);
	if (byId) return { ok: true, peer: byId };

	const byName = peers.filter((p) => p.reg.name !== undefined && p.reg.name.toLowerCase() === needle.toLowerCase());
	const named = pick(byName);
	if (named.kind === "one") return { ok: true, peer: named.peer };
	if (named.kind === "many") return { ok: false, error: ambiguous(needle, named.peers) };

	if (needle.length < MIN_PREFIX) {
		return { ok: false, error: `"${needle}" is too short: an id prefix needs at least ${MIN_PREFIX} characters` };
	}
	const byPrefix = peers.filter((p) => p.reg.id.startsWith(needle));
	const prefixed = pick(byPrefix);
	if (prefixed.kind === "one") return { ok: true, peer: prefixed.peer };
	if (prefixed.kind === "many") return { ok: false, error: ambiguous(needle, prefixed.peers) };

	return { ok: false, error: `no session matches "${needle}"; use intercom list to see ids` };
}

type Pick = { kind: "one"; peer: Peer } | { kind: "many"; peers: Peer[] } | { kind: "none" };

function pick(candidates: Peer[]): Pick {
	if (candidates.length === 0) return { kind: "none" };
	const online = candidates.filter((p) => p.state === "online");
	const pool = online.length > 0 ? online : candidates;
	if (pool.length === 1) return { kind: "one", peer: pool[0]! };
	return { kind: "many", peers: pool };
}

function ambiguous(needle: string, peers: Peer[]): string {
	const list = peers.map((p) => `${displayName(p.reg)} (${p.reg.id.slice(0, 8)}, ${p.reg.host}, ${p.state})`).join("; ");
	return `"${needle}" matches ${peers.length} sessions: ${list}. Use a session id`;
}
