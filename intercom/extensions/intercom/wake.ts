/**
 * Reply-loop breaker (design §4a): count how often one peer wakes this session, stop starting
 * new turns for that peer once it does it too often, and wake once more when the window frees
 * a slot — otherwise a peer that paces its messages just under the limit would stall until a
 * human typed something.
 *
 * Only a wake counts — an idle session receiving a message with `triggerTurn`. A message
 * steered into a running turn, an ask (its reply goes to the blocked tool call), and a batch
 * run (which never wakes) are all outside this budget.
 */
export const WAKE = { max: 5, windowMs: 120_000, maxTrips: 3 } as const;

/** Two trips closer than this many windows apart are consecutive. */
const TRIP_WINDOW_FACTOR = 2;

export type WakeCheck =
	| { wake: true }
	| {
			wake: false;
			/** Wakes allowed in the current window. */
			count: number;
			/** First hold of this window: the caller tells the user once. */
			tripped: boolean;
			/** Automatic catch-up wakes for this peer are paused. */
			paused: boolean;
			/** This call is the one that paused the peer. */
			justPaused: boolean;
			/** When a slot frees; absent while paused. */
			catchUpAt?: number;
	  };

interface PeerWakes {
	/** Local times of the wakes this peer was allowed, oldest first. */
	times: number[];
	/** Already warned about this hold spell, so the warning is shown once per window. */
	tripped: boolean;
	/** Trips counted towards the pause, and when the last one happened. */
	trips: number;
	lastTripAt?: number;
	paused: boolean;
}

export class WakeLimiter {
	private readonly max: number;
	private readonly windowMs: number;
	private readonly maxTrips: number;
	private readonly clock: () => number;
	private readonly peers = new Map<string, PeerWakes>();

	constructor(opts: { max?: number; windowMs?: number; maxTrips?: number; now?: () => number } = {}) {
		this.max = opts.max ?? WAKE.max;
		this.windowMs = opts.windowMs ?? WAKE.windowMs;
		this.maxTrips = opts.maxTrips ?? WAKE.maxTrips;
		this.clock = opts.now ?? Date.now;
	}

	check(peerId: string): WakeCheck {
		const now = this.clock();
		const entry = this.entry(peerId, now);

		if (entry.paused) {
			return { wake: false, count: entry.times.length, tripped: false, paused: true, justPaused: false };
		}

		if (entry.times.length < this.max) {
			entry.times.push(now);
			entry.tripped = false;
			return { wake: true };
		}

		const tripped = !entry.tripped;
		entry.tripped = true;
		let justPaused = false;
		if (tripped && this.countTrip(entry, now)) justPaused = true;

		return {
			wake: false,
			count: entry.times.length,
			tripped,
			paused: entry.paused,
			justPaused,
			...(entry.paused ? {} : { catchUpAt: this.nextFreeAt(peerId) }),
		};
	}

	/**
	 * Spend one wake on a catch-up: true when the slot was free and the wake is booked.
	 * Refused while the peer is paused.
	 */
	catchUp(peerId: string): boolean {
		const now = this.clock();
		const entry = this.entry(peerId, now);
		if (entry.paused) return false;
		if (entry.times.length >= this.max) return false;
		entry.times.push(now);
		// A wake happened, so the next hold is a new spell: it may warn the user again.
		entry.tripped = false;
		return true;
	}

	/** When the oldest wake of the window leaves it, i.e. when a catch-up may fire. */
	nextFreeAt(peerId: string): number | undefined {
		const now = this.clock();
		const entry = this.entry(peerId, now);
		const oldest = entry.times[0];
		return oldest === undefined ? undefined : oldest + this.windowMs;
	}

	/** The user typed: every peer starts over, and paused ones are allowed to wake again. */
	resetForUser(): void {
		this.peers.clear();
	}

	private entry(peerId: string, now: number): PeerWakes {
		const existing = this.peers.get(peerId);
		const entry: PeerWakes = existing ?? { times: [], tripped: false, trips: 0, paused: false };
		entry.times = entry.times.filter((at) => now - at < this.windowMs);
		this.peers.set(peerId, entry);
		return entry;
	}

	/**
	 * Returns true when this trip is the one that pauses the peer.
	 *
	 * At most one trip counts per window: with a catch-up wake in between, `tripped` starts a
	 * new hold spell inside the same window, and counting each of those would pause a peer that
	 * merely keeps a steady pace. Three windows in a row that trip are what pause it.
	 */
	private countTrip(entry: PeerWakes, now: number): boolean {
		if (entry.lastTripAt === undefined) {
			entry.trips = 1;
		} else {
			const gap = now - entry.lastTripAt;
			if (gap > this.windowMs * TRIP_WINDOW_FACTOR) entry.trips = 1;
			else if (gap >= this.windowMs) entry.trips += 1;
			else return false; // same window: this trip does not count
		}
		entry.lastTripAt = now;
		if (entry.trips >= this.maxTrips) {
			entry.paused = true;
			return true;
		}
		return false;
	}
}
