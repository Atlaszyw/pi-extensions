/**
 * Reply-loop breaker (design §4a): count how often one peer wakes this session, and stop
 * starting new turns for that peer once it does it too often. Held messages still land in
 * the conversation; they just wait for the next turn instead of starting one.
 *
 * Only a wake counts — an idle session receiving a message with `triggerTurn`. A message
 * steered into a running turn, an ask (its reply goes to the blocked tool call), and a
 * batch run (which never wakes) are all outside this budget.
 */
export const WAKE = { max: 5, windowMs: 120_000 } as const;

export type WakeCheck = { wake: true } | { wake: false; count: number; tripped: boolean };

interface PeerWakes {
	/** Local times of the wakes this peer was allowed, oldest first. */
	times: number[];
	/** Already warned about this hold spell, so the warning is shown once per window. */
	tripped: boolean;
}

export class WakeLimiter {
	private readonly max: number;
	private readonly windowMs: number;
	private readonly clock: () => number;
	private readonly peers = new Map<string, PeerWakes>();

	constructor(opts: { max?: number; windowMs?: number; now?: () => number } = {}) {
		this.max = opts.max ?? WAKE.max;
		this.windowMs = opts.windowMs ?? WAKE.windowMs;
		this.clock = opts.now ?? Date.now;
	}

	check(peerId: string): WakeCheck {
		const now = this.clock();
		const entry = this.peers.get(peerId) ?? { times: [], tripped: false };
		entry.times = entry.times.filter((at) => now - at < this.windowMs);
		this.peers.set(peerId, entry);

		if (entry.times.length < this.max) {
			entry.times.push(now);
			entry.tripped = false;
			return { wake: true };
		}

		const tripped = !entry.tripped;
		entry.tripped = true;
		return { wake: false, count: entry.times.length, tripped };
	}
}
