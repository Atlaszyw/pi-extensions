import { idMatches, shortId } from "./peers.ts";
import type { Message } from "./store.ts";

/**
 * The ask this session is blocking on. pi runs one agent at a time, so one
 * outstanding ask per session is enough, and a second one is refused outright
 * instead of being queued invisibly.
 */
export interface AskWait {
	askId: string;
	targetId: string;
	promise: Promise<Message>;
}

interface Waiting {
	askId: string;
	targetId: string;
	resolve(msg: Message): void;
	reject(error: Error): void;
	cleanup(): void;
}

const PREVIEW_CHARS = 80;

/** One line, short enough for a list row. */
export function previewText(text: string): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	return oneLine.length > PREVIEW_CHARS ? `${oneLine.slice(0, PREVIEW_CHARS - 1)}…` : oneLine;
}

export class AskWaiter {
	private current: Waiting | undefined;

	start(askId: string, targetId: string, timeoutMs: number, signal?: AbortSignal): AskWait {
		if (this.current) {
			throw new Error(
				`already waiting for a reply to ask ${this.current.askId} from ${this.current.targetId}; ` +
					"only one ask per session can wait at a time. Use send for a message that needs no answer.",
			);
		}

		const entry = { askId, targetId } as Waiting;
		const promise = new Promise<Message>((resolve, reject) => {
			let settled = false;
			entry.resolve = (msg) => {
				if (settled) return;
				settled = true;
				entry.cleanup();
				resolve(msg);
			};
			entry.reject = (error) => {
				if (settled) return;
				settled = true;
				entry.cleanup();
				reject(error);
			};
		});
		// The caller always awaits this promise; this keeps a rejection that arrives
		// after the tool call was already torn down from becoming an unhandled rejection.
		void promise.catch(() => undefined);

		// Deliberately not unref'd: an ask that still waits must keep the process alive, or a
		// batch run would exit with code 0 while the other side is still thinking.
		const timer = setTimeout(() => {
			entry.reject(
				new Error(
					`ask ${askId} timed out after ${timeoutMs} ms without a reply from ${targetId}. ` +
						"The question may still be waiting on the other side; use send if you only need to deliver it.",
				),
			);
		}, timeoutMs);

		const onAbort = () => entry.reject(new Error(`ask ${askId} was cancelled while waiting for a reply from ${targetId}`));
		signal?.addEventListener("abort", onAbort, { once: true });
		entry.cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (this.current === entry) this.current = undefined;
		};
		this.current = entry;

		if (signal?.aborted) onAbort();
		return { askId, targetId, promise };
	}

	waiting(): { askId: string; targetId: string } | undefined {
		return this.current ? { askId: this.current.askId, targetId: this.current.targetId } : undefined;
	}

	/** True when this message answers the ask we are blocking on. */
	offer(msg: Message): boolean {
		const current = this.current;
		if (!current) return false;
		if (msg.kind !== "reply" || msg.replyTo !== current.askId || msg.from.id !== current.targetId) return false;
		current.resolve(msg);
		return true;
	}

	fail(reason: string): void {
		this.current?.reject(new Error(reason));
	}
}

export interface InboundAsk {
	id: string;
	from: Message["from"];
	receivedAt: number;
	preview: string;
}

/**
 * An ask is answered with the same address a list shows: the sender's name, its full id, or part
 * of its id — the start, or the end without dashes (`intercom reply` after an `address:` line).
 */
function matchesSender(ask: InboundAsk, to: string): boolean {
	if (ask.from.id === to) return true;
	if (ask.from.name?.toLowerCase() === to.toLowerCase()) return true;
	return idMatches(ask.from.id, to);
}

function describeAsks(asks: InboundAsk[]): string {
	return asks
		.map((ask) => `${ask.from.name ?? ask.from.host} <${shortId(ask.from.id)}>`)
		.join(", ");
}

/** Asks that arrived and have not been answered yet. */
export class PendingAsks {
	private readonly asks = new Map<string, InboundAsk>();

	add(msg: Message, nowMs: number): void {
		if (msg.kind !== "ask") return;
		this.asks.set(msg.id, { id: msg.id, from: msg.from, receivedAt: nowMs, preview: previewText(msg.text) });
	}

	answered(askId: string): void {
		this.asks.delete(askId);
	}

	list(): InboundAsk[] {
		return [...this.asks.values()].sort((a, b) => a.receivedAt - b.receivedAt);
	}

	/**
	 * Choose the ask a `reply` answers. An explicit `to` wins, because the agent
	 * only passes it when it means to pick a peer out of several.
	 */
	pick(to: string | undefined, current: string | undefined): { ok: true; ask: InboundAsk } | { ok: false; error: string } {
		const pending = this.list();
		if (pending.length === 0) {
			return {
				ok: false,
				error: "no pending ask to answer: no peer is waiting on this session. Use send to start a new message.",
			};
		}

		if (to) {
			const matched = pending.filter((ask) => matchesSender(ask, to));
			if (matched.length === 1) return { ok: true, ask: matched[0]! };
			if (matched.length > 1) {
				return { ok: false, error: `several pending asks from "${to}" (${describeAsks(matched)}); pass a full session id` };
			}
			return { ok: false, error: `no pending ask from "${to}". Waiting asks: ${describeAsks(pending)}` };
		}

		if (current) {
			const ask = this.asks.get(current);
			if (ask) return { ok: true, ask };
		}
		if (pending.length === 1) return { ok: true, ask: pending[0]! };
		return { ok: false, error: `several asks are waiting (${describeAsks(pending)}); pass to set the peer to reply to` };
	}
}

/**
 * Heartbeats are read by exact file name, so "the target is gone" is immediate, while its
 * inbox is found by listing a directory, which a shared filesystem may lag on by tens of
 * seconds. Give a reply that lag before failing the ask: a peer that answered just before it
 * died must still be able to answer.
 */
export class DeadPeerGrace {
	private readonly firstSeen = new Map<string, number>();
	private readonly graceMs: number;
	private readonly clock: () => number;

	constructor(graceMs: number, now: () => number = Date.now) {
		this.graceMs = graceMs;
		this.clock = now;
	}

	/** True once the peer has been seen not running for the whole grace period. */
	expired(peerId: string): boolean {
		const now = this.clock();
		const first = this.firstSeen.get(peerId);
		if (first === undefined) {
			this.firstSeen.set(peerId, now);
			return false;
		}
		return now - first >= this.graceMs;
	}

	/** The peer is running again: the next sighting restarts the clock. */
	clear(peerId: string): void {
		this.firstSeen.delete(peerId);
	}
}
