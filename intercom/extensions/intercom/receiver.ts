/**
 * The inbox receiver: polling, claiming, dedupe, crash reclaim, and the doorbell entry.
 *
 * The mailbox is the source of truth. Every message is claimed by renaming it inside the
 * inbox directory, so two processes reading the same inbox (the same session reopened on
 * two nodes) can never both deliver one message. A claim left behind by a crashed owner is
 * taken back after `reclaimMs` of local observation; a repeated delivery after that is
 * stopped by the seen set, which is also restored from the session record.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import type { RingReply } from "./doorbell.ts";
import {
	claimMessage,
	cleanupInbox,
	deleteMessage,
	finishMessage,
	listInbox,
	unclaimMessage,
	type Message,
} from "./store.ts";

const DEFAULT_SEEN_MAX = 2000;

/** Message ids already delivered, oldest evicted first. */
export class SeenSet {
	private readonly ids = new Set<string>();
	private readonly max: number;

	constructor(max: number = DEFAULT_SEEN_MAX) {
		this.max = max;
	}

	has(id: string): boolean {
		return this.ids.has(id);
	}

	/** Drop an id again, for a caller that reserved it before delivery and then failed. */
	delete(id: string): void {
		this.ids.delete(id);
	}

	add(id: string): void {
		if (this.ids.has(id)) {
			this.ids.delete(id);
		}
		this.ids.add(id);
		while (this.ids.size > this.max) {
			const oldest = this.ids.values().next().value;
			if (oldest === undefined) break;
			this.ids.delete(oldest);
		}
	}
}

export interface ReceiverOptions {
	root: string;
	selfId: string;
	owner: string;
	pollMs: number;
	reclaimMs: number;
	now?: () => number;
	seen: SeenSet;
	/** false while a print-mode session is idle: leave the mail in the inbox. */
	accept: () => boolean;
	deliver: (msg: Message) => Promise<void>;
	onBad?: (msgId: string) => void;
	/** A transient filesystem error (ESTALE, EIO) skipped this round; the poll keeps running. */
	onError?: (error: unknown) => void;
}

function closer(a: Message, b: Message): number {
	if (a.sentAt !== b.sentAt) return a.sentAt < b.sentAt ? -1 : 1;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class Receiver {
	private readonly o: ReceiverOptions;
	private readonly clock: () => number;
	private timer: NodeJS.Timeout | undefined;
	private polling = false;
	/**
	 * Message ids a delivery is in progress for. The poll and the doorbell can both see the
	 * same message (the sender writes the file, then rings): without this, the file would be
	 * claimed by the poll while the doorbell is still delivering, and both paths would inject.
	 */
	private readonly inflight = new Set<string>();
	/** `${owner}/${msgId}` -> local time this process first saw the foreign claim. */
	private readonly foreignClaims = new Map<string, number>();

	constructor(options: ReceiverOptions) {
		this.o = options;
		this.clock = options.now ?? Date.now;
	}

	start(): void {
		this.stop();
		this.timer = setInterval(() => {
			void this.tick();
		}, this.o.pollMs);
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	private async tick(): Promise<void> {
		if (this.polling) return;
		this.polling = true;
		try {
			await this.pollOnce();
		} catch (error) {
			this.report(error);
		} finally {
			this.polling = false;
		}
	}

	async pollOnce(): Promise<void> {
		if (!this.o.accept()) {
			// A print-mode session that is not running leaves its mail in the inbox; only the
			// leftovers need cleaning up.
			try {
				await cleanupInbox(this.o.root, this.o.selfId, this.clock());
			} catch (error) {
				this.report(error);
			}
			return;
		}

		let ready: string[];
		try {
			ready = (await listInbox(this.o.root, this.o.selfId)).ready;
		} catch (error) {
			// A stuck or stale NFS handle must not kill the timer chain: try again next round.
			this.report(error);
			return;
		}

		const batch: Message[] = [];
		for (const msgId of ready) {
			let claimed: Message | "gone" | "bad";
			try {
				claimed = await claimMessage(this.o.root, this.o.selfId, msgId, this.o.owner);
			} catch (error) {
				this.report(error);
				continue;
			}
			if (claimed === "gone") continue;
			if (claimed === "bad") {
				this.o.onBad?.(msgId);
				continue;
			}
			batch.push(claimed);
		}

		batch.sort(closer);
		for (const msg of batch) await this.process(msg);

		try {
			await cleanupInbox(this.o.root, this.o.selfId, this.clock());
		} catch (error) {
			this.report(error);
		}
	}

	private async process(msg: Message): Promise<void> {
		if (this.o.seen.has(msg.id)) {
			// Delivered already: this claim only has to be released.
			await this.settle(msg.id);
			return;
		}
		if (this.inflight.has(msg.id)) {
			// The doorbell is delivering this message right now. Put the file back instead of
			// dropping the claim: if that delivery fails, the next poll must still find it.
			await unclaimMessage(this.o.root, this.o.selfId, msg.id, this.o.owner).catch((error: unknown) => this.report(error));
			return;
		}
		this.inflight.add(msg.id);
		try {
			await this.o.deliver(msg);
		} catch {
			// Not delivered: put it back so the next poll retries it.
			this.inflight.delete(msg.id);
			await unclaimMessage(this.o.root, this.o.selfId, msg.id, this.o.owner).catch((error: unknown) => this.report(error));
			return;
		}
		this.inflight.delete(msg.id);
		this.o.seen.add(msg.id);
		await this.settle(msg.id);
	}

	private async settle(msgId: string): Promise<void> {
		await finishMessage(this.o.root, this.o.selfId, msgId, this.o.owner).catch((error: unknown) => this.report(error));
	}

	/**
	 * Take back claims of owners that are no longer around (a receiver killed between claim
	 * and finish). Only after `reclaimMs` of watching the same claim from this process, so a
	 * live owner that is merely slow keeps its message.
	 */
	async reclaimStale(): Promise<void> {
		let claimed: { owner: string; msgId: string }[];
		try {
			claimed = (await listInbox(this.o.root, this.o.selfId)).claimed;
		} catch (error) {
			this.report(error);
			return;
		}

		const now = this.clock();
		const live = new Set<string>();
		for (const { owner, msgId } of claimed) {
			if (owner === this.o.owner) continue;
			const key = `${owner}/${msgId}`;
			live.add(key);
			const firstSeen = this.foreignClaims.get(key);
			if (firstSeen === undefined) {
				this.foreignClaims.set(key, now);
				continue;
			}
			if (now - firstSeen < this.o.reclaimMs) continue;
			try {
				await unclaimMessage(this.o.root, this.o.selfId, msgId, owner);
			} catch (error) {
				this.report(error);
				continue;
			}
			this.foreignClaims.delete(key);
		}
		for (const key of [...this.foreignClaims.keys()]) {
			if (!live.has(key)) this.foreignClaims.delete(key);
		}
	}

	/**
	 * The doorbell path. The file in the inbox stays authoritative: it is deleted only
	 * after the message is delivered or recognised as already seen.
	 */
	async handleDoorbell(msg: Message): Promise<RingReply> {
		// A reused port can put another session's doorbell in this inbox directory; the
		// message is not ours, and its own mailbox still holds it.
		if (msg.to !== this.o.selfId) return { ok: false, error: "wrong recipient" };
		if (!this.o.accept()) return { ok: false, error: "idle-print" };

		if (this.inflight.has(msg.id)) {
			// The poll is delivering this message right now. Answer the doorbell, but leave the
			// file alone: the poll owns the claim and releases it when it is done.
			return { ok: true, id: msg.id };
		}
		if (!this.o.seen.has(msg.id)) {
			this.inflight.add(msg.id);
			try {
				await this.o.deliver(msg);
			} catch (error) {
				this.inflight.delete(msg.id);
				return { ok: false, error: describe(error) };
			}
			this.inflight.delete(msg.id);
			this.o.seen.add(msg.id);
		}
		try {
			await deleteMessage(this.o.root, this.o.selfId, msg.id);
		} catch {
			// A failed delete is harmless: the next poll recognises the id and drops the file.
		}
		return { ok: true, id: msg.id };
	}

	private report(error: unknown): void {
		this.o.onError?.(error);
	}
}
