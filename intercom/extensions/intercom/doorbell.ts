/**
 * The TCP doorbell for the intercom extension. The mailbox is the source of truth; the
 * doorbell only lets a peer skip one poll interval, and it carries the whole message so a
 * doorbell that never arrives costs nothing.
 *
 * Security: every request carries a MAC keyed by the folder secret, which only sessions of
 * the same user can read (design §5). A request with a bad MAC is dropped without a reply.
 *
 * Plain node, so `node --test` runs it without pi.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, connect, type Server, type Socket } from "node:net";
import { hostname, networkInterfaces } from "node:os";

import type { Message } from "./store.ts";

export const DOORBELL = {
	maxFrame: 262144,
	connectTimeoutMs: 1500,
	replyTimeoutMs: 5000,
	/** A peer that did not answer is not rung again for this long. */
	unreachableMs: 300000,
	/** A doorbell connection that sends nothing is dropped after this long. */
	idleMs: 10000,
	/** No connection lives longer than this, however busy it is. */
	lifetimeMs: 15000,
	/** Connections accepted at once; the port is reachable by anything on the cluster. */
	maxConnections: 64,
} as const;

export type RingReply = { ok: true; id: string } | { ok: false; error: string };

const LISTEN_HOST = "0.0.0.0";
const UNREACHABLE = "unreachable";
const SKIPPED = "skipped";

// ------------------------------------------------------------------ frames

export function encodeFrame(obj: unknown): Buffer {
	const json = JSON.stringify(obj);
	const payload = Buffer.from(json, "utf8");
	const frame = Buffer.allocUnsafe(4 + payload.length);
	frame.writeUInt32BE(payload.length, 0);
	payload.copy(frame, 4);
	return frame;
}

/** Length-prefixed JSON frames; a frame larger than the limit is a protocol error. */
export class FrameDecoder {
	private buf: Buffer = Buffer.alloc(0);
	private readonly maxFrame: number;

	constructor(maxFrame: number = DOORBELL.maxFrame) {
		this.maxFrame = maxFrame;
	}

	push(chunk: Buffer): unknown[] {
		this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
		const out: unknown[] = [];
		for (;;) {
			if (this.buf.length < 4) return out;
			const length = this.buf.readUInt32BE(0);
			if (length > this.maxFrame) {
				this.buf = Buffer.alloc(0);
				throw new Error(`doorbell frame of ${length} bytes exceeds the ${this.maxFrame}-byte limit`);
			}
			if (this.buf.length < 4 + length) return out;
			const payload = this.buf.subarray(4, 4 + length);
			this.buf = this.buf.subarray(4 + length);
			out.push(JSON.parse(payload.toString("utf8")));
		}
	}
}

// ------------------------------------------------------------------ auth

export function sign(secret: Buffer, nonce: string, msg: Message): string {
	return createHmac("sha256", secret).update(`${nonce}${JSON.stringify(msg)}`).digest("hex");
}

function macMatches(expected: string, given: unknown): boolean {
	if (typeof given !== "string" || given.length !== expected.length) return false;
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(given, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseReply(value: unknown): RingReply | undefined {
	if (!isRecord(value)) return undefined;
	if (value.ok === true && typeof value.id === "string") return { ok: true, id: value.id };
	if (value.ok === false && typeof value.error === "string") return { ok: false, error: value.error };
	return undefined;
}

// ------------------------------------------------------------------ ports

export function parsePorts(s: string | undefined): [number, number] | undefined {
	if (s === undefined) return undefined;
	const match = /^\s*(\d{1,5})\s*-\s*(\d{1,5})\s*$/.exec(s);
	if (!match) return undefined;
	const lo = Number(match[1]);
	const hi = Number(match[2]);
	if (lo < 1 || hi > 65535 || lo > hi) return undefined;
	return [lo, hi];
}

export function localAddrs(): string[] {
	const addrs = new Set<string>([hostname()]);
	for (const list of Object.values(networkInterfaces())) {
		for (const iface of list ?? []) {
			if (iface.family !== "IPv4" || iface.internal) continue;
			addrs.add(iface.address);
		}
	}
	return [...addrs];
}

// ------------------------------------------------------------------ server

export interface DoorbellServer {
	port: number;
	addrs: string[];
	close(): Promise<void>;
}

function listenOnce(server: Server, port: number): Promise<number | undefined> {
	return new Promise((resolve) => {
		const onError = (error: NodeJS.ErrnoException) => {
			server.off("listening", onListening);
			if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(undefined);
			else resolve(undefined);
		};
		const onListening = () => {
			server.off("error", onError);
			const address = server.address();
			resolve(typeof address === "object" && address !== null ? address.port : undefined);
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen(port, LISTEN_HOST);
	});
}

/**
 * Start the doorbell. Returns undefined when no port could be bound: the mailbox keeps
 * working, so a cluster that forbids listening sockets only loses the fast path.
 */
export async function startDoorbell(opts: {
	secret: Buffer;
	ports?: [number, number];
	onMessage: (msg: Message) => Promise<RingReply>;
	/** A connection that says nothing is dropped after this long (default DOORBELL.idleMs). */
	idleMs?: number;
	/** Hard cap on how long one connection may live (default DOORBELL.lifetimeMs). */
	lifetimeMs?: number;
	/** Cap on simultaneous connections (default DOORBELL.maxConnections). */
	maxConnections?: number;
}): Promise<DoorbellServer | undefined> {
	const idleMs = opts.idleMs ?? DOORBELL.idleMs;
	const lifetimeMs = opts.lifetimeMs ?? DOORBELL.lifetimeMs;
	const sockets = new Set<Socket>();
	const server = createServer((socket) => {
		sockets.add(socket);
		const decoder = new FrameDecoder();
		socket.setNoDelay(true);
		// Anything on the cluster can open this port; a connection that never completes a frame
		// must not sit in the set for the life of the session, and no connection may outlive
		// the hard lifetime even if it keeps trickling bytes.
		socket.setTimeout(idleMs, () => socket.destroy());
		const lifetime = setTimeout(() => socket.destroy(), lifetimeMs);
		lifetime.unref?.();
		socket.on("error", () => socket.destroy());
		socket.on("close", () => {
			clearTimeout(lifetime);
			sockets.delete(socket);
		});
		socket.on("data", (chunk) => {
			let frames: unknown[];
			try {
				frames = decoder.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const frame of frames) {
				void handleRequest(frame, socket);
			}
		});
	});

	async function handleRequest(frame: unknown, socket: Socket): Promise<void> {
		if (!isRecord(frame) || frame.v !== 1) {
			socket.destroy();
			return;
		}
		const nonce = frame.nonce;
		const msg = frame.msg;
		if (typeof nonce !== "string" || !isRecord(msg) || typeof msg.id !== "string") {
			socket.destroy();
			return;
		}
		if (!macMatches(sign(opts.secret, nonce, msg as unknown as Message), frame.mac)) {
			// Wrong secret: say nothing at all, so a stranger learns nothing.
			socket.destroy();
			return;
		}

		let reply: RingReply;
		try {
			reply = await opts.onMessage(msg as unknown as Message);
		} catch (error) {
			reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (socket.destroyed) return;
		socket.end(encodeFrame(reply));
	}

	server.maxConnections = opts.maxConnections ?? DOORBELL.maxConnections;

	let port: number | undefined;
	if (opts.ports) {
		for (let candidate = opts.ports[0]; candidate <= opts.ports[1]; candidate += 1) {
			port = await listenOnce(server, candidate);
			if (port !== undefined) break;
		}
	} else {
		port = await listenOnce(server, 0);
	}
	if (port === undefined) {
		server.close();
		return undefined;
	}
	server.unref();

	return {
		port,
		addrs: localAddrs(),
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				sockets.clear();
				server.close(() => resolve());
			}),
	};
}

// ------------------------------------------------------------------ client

export interface DoorbellClientOptions {
	secret: Buffer;
	now?: () => number;
	connectTimeoutMs?: number;
	replyTimeoutMs?: number;
	unreachableMs?: number;
}

type Attempt = RingReply | "connect-failed" | "no-reply" | "timeout";

export class DoorbellClient {
	private readonly secret: Buffer;
	private readonly clock: () => number;
	private readonly connectTimeoutMs: number;
	private readonly replyTimeoutMs: number;
	private readonly unreachableMs: number;
	/** `peerId:port` -> local time until which the peer is not rung again. */
	private readonly unreachable = new Map<string, number>();

	constructor(opts: DoorbellClientOptions) {
		this.secret = opts.secret;
		this.clock = opts.now ?? Date.now;
		this.connectTimeoutMs = opts.connectTimeoutMs ?? DOORBELL.connectTimeoutMs;
		this.replyTimeoutMs = opts.replyTimeoutMs ?? DOORBELL.replyTimeoutMs;
		this.unreachableMs = opts.unreachableMs ?? DOORBELL.unreachableMs;
	}

	async ring(
		peerId: string,
		tcp: { port: number; addrs: string[] },
		msg: Message,
	): Promise<RingReply | { ok: false; error: typeof UNREACHABLE | typeof SKIPPED }> {
		const key = `${peerId}:${tcp.port}`;
		const until = this.unreachable.get(key);
		if (until !== undefined) {
			if (this.clock() < until) return { ok: false, error: SKIPPED };
			this.unreachable.delete(key);
		}

		for (const addr of tcp.addrs) {
			const attempt = await this.attempt(addr, tcp.port, msg);
			if (attempt === "connect-failed") continue;
			if (attempt === "timeout") {
				// Connected but silent: the firewall dropped the reply, or the peer is wedged.
				// Stop paying this timeout on every send for a while.
				this.unreachable.set(key, this.clock() + this.unreachableMs);
				return { ok: false, error: UNREACHABLE };
			}
			if (attempt === "no-reply") return { ok: false, error: "no reply" };
			if (attempt.ok) this.unreachable.delete(key);
			// A server-side refusal is a real answer, not a transport failure: no marking.
			return attempt;
		}

		this.unreachable.set(key, this.clock() + this.unreachableMs);
		return { ok: false, error: UNREACHABLE };
	}

	private attempt(addr: string, port: number, msg: Message): Promise<Attempt> {
		return new Promise((resolve) => {
			const socket = connect({ host: addr, port });
			const nonce = randomUUID();
			const decoder = new FrameDecoder();
			let connected = false;
			let settled = false;
			let connectTimer: NodeJS.Timeout | undefined;
			let replyTimer: NodeJS.Timeout | undefined;

			const finish = (result: Attempt) => {
				if (settled) return;
				settled = true;
				if (connectTimer) clearTimeout(connectTimer);
				if (replyTimer) clearTimeout(replyTimer);
				socket.removeAllListeners();
				socket.destroy();
				resolve(result);
			};

			connectTimer = setTimeout(() => finish("connect-failed"), this.connectTimeoutMs);
			socket.setNoDelay(true);
			socket.on("connect", () => {
				connected = true;
				if (connectTimer) clearTimeout(connectTimer);
				socket.write(encodeFrame({ v: 1, nonce, msg, mac: sign(this.secret, nonce, msg) }));
				replyTimer = setTimeout(() => finish("timeout"), this.replyTimeoutMs);
			});
			socket.on("data", (chunk) => {
				let frames: unknown[];
				try {
					frames = decoder.push(chunk);
				} catch {
					finish("no-reply");
					return;
				}
				for (const frame of frames) {
					const reply = parseReply(frame);
					if (reply) finish(reply);
				}
			});
			socket.on("error", () => finish(connected ? "no-reply" : "connect-failed"));
			socket.on("close", () => finish(connected ? "no-reply" : "connect-failed"));
		});
	}
}
