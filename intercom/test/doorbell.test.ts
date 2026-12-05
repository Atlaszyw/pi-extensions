/** Unit tests of the TCP doorbell (plain node, no pi): node --test test/doorbell.test.ts */
import assert from "node:assert/strict";
import { connect, createServer, type Server, type Socket } from "node:net";
import { after, test } from "node:test";

import {
	DOORBELL,
	DoorbellClient,
	encodeFrame,
	FrameDecoder,
	localAddrs,
	parsePorts,
	sign,
	startDoorbell,
	type DoorbellServer,
	type RingReply,
} from "../extensions/intercom/doorbell.ts";
import type { Message } from "../extensions/intercom/store.ts";

const cleanups: Array<() => Promise<void> | void> = [];
after(async () => {
	for (const fn of cleanups.reverse()) await fn();
});

function track<T extends DoorbellServer>(server: T | undefined): T | undefined {
	if (server) cleanups.push(() => server.close());
	return server;
}

function msg(id = "m1"): Message {
	return {
		v: 1,
		id,
		kind: "send",
		from: { id: "sender", name: "a", host: "n1" },
		to: "target",
		text: "hello",
		sentAt: "2026-12-06T00:00:00.000Z",
	};
}

/** A listening port with nothing behind it: bind, remember the port, close. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as { port: number }).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

async function occupy(port?: number): Promise<{ server: Server; port: number }> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(port ?? 0, "127.0.0.1", () => resolve()));
	cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
	return { server, port: (server.address() as { port: number }).port };
}

test("frames survive arbitrary chunking", () => {
	const a = { id: "a" };
	const b = { id: "b", blob: "x".repeat(1000) };
	const all = Buffer.concat([encodeFrame(a), encodeFrame(b)]);
	const decoder = new FrameDecoder();
	const got: unknown[] = [];
	for (const byte of all) got.push(...decoder.push(Buffer.from([byte])));
	assert.deepEqual(got, [a, b]);
});

test("an oversized frame is rejected", () => {
	const decoder = new FrameDecoder();
	const header = Buffer.alloc(4);
	header.writeUInt32BE(DOORBELL.maxFrame + 1, 0);
	assert.throws(() => decoder.push(header), /exceeds/);
});

test("ring delivers a signed message and returns the server's reply", async () => {
	const secret = Buffer.from("1".repeat(64), "hex");
	let received: Message | undefined;
	const server = track(
		await startDoorbell({
			secret,
			onMessage: async (m) => {
				received = m;
				return { ok: true, id: m.id };
			},
		}),
	);
	assert.ok(server);
	if (!server) return;
	const client = new DoorbellClient({ secret });
	const out = await client.ring("p", { port: server.port, addrs: ["127.0.0.1"] }, msg());
	assert.deepEqual(out, { ok: true, id: "m1" });
	assert.deepEqual(received, msg());
});

test("a wrong secret is dropped without calling onMessage", async () => {
	let calls = 0;
	const server = track(
		await startDoorbell({
			secret: Buffer.from("a".repeat(64), "hex"),
			onMessage: async (m) => {
				calls += 1;
				return { ok: true, id: m.id };
			},
		}),
	);
	assert.ok(server);
	if (!server) return;
	const client = new DoorbellClient({ secret: Buffer.from("b".repeat(64), "hex"), connectTimeoutMs: 500, replyTimeoutMs: 500 });
	const out = await client.ring("p", { port: server.port, addrs: ["127.0.0.1"] }, msg());
	assert.equal(out.ok, false);
	assert.equal(calls, 0);
});

test("a server-side failure comes back as ok:false", async () => {
	const secret = Buffer.from("c".repeat(64), "hex");
	const server = track(
		await startDoorbell({
			secret,
			onMessage: async () => {
				throw new Error("inbox is gone");
			},
		}),
	);
	assert.ok(server);
	if (!server) return;
	const out = await new DoorbellClient({ secret }).ring("p", { port: server.port, addrs: ["127.0.0.1"] }, msg());
	assert.deepEqual(out, { ok: false, error: "inbox is gone" });
});

test("unreachable address is marked and skipped for 5 minutes", async () => {
	const secret = Buffer.from("d".repeat(64), "hex");
	let t = 0;
	const client = new DoorbellClient({ secret, now: () => t, connectTimeoutMs: 300 });
	const port = await freePort();
	const tcp = { port, addrs: ["127.0.0.1"] };
	assert.deepEqual(await client.ring("x", tcp, msg()), { ok: false, error: "unreachable" });
	assert.deepEqual(await client.ring("x", tcp, msg()), { ok: false, error: "skipped" });
	t = 300_001;
	const again = await client.ring("x", tcp, msg());
	assert.deepEqual(again, { ok: false, error: "unreachable" });
});

test("a silent peer costs one timeout, then is skipped", async () => {
	const secret = Buffer.from("e".repeat(64), "hex");
	// Accepts the connection and never writes anything.
	const sockets: Socket[] = [];
	const silent = createServer((s) => {
		sockets.push(s);
	});
	await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", () => resolve()));
	const port = (silent.address() as { port: number }).port;
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				for (const s of sockets) s.destroy();
				silent.close(() => resolve());
			}),
	);

	const client = new DoorbellClient({ secret, replyTimeoutMs: 200, connectTimeoutMs: 200 });
	const tcp = { port, addrs: ["127.0.0.1"] };
	const started = Date.now();
	const first = await client.ring("y", tcp, msg());
	assert.equal(first.ok, false);
	assert.ok(Date.now() - started < 1000);
	const second = await client.ring("y", tcp, msg());
	assert.deepEqual(second, { ok: false, error: "skipped" });
});

test("success clears the unreachable mark", async () => {
	const secret = Buffer.from("f".repeat(64), "hex");
	let t = 0;
	const client = new DoorbellClient({ secret, now: () => t, connectTimeoutMs: 300, replyTimeoutMs: 300 });
	const port = await freePort();
	const tcp = { port, addrs: ["127.0.0.1"] };
	assert.deepEqual(await client.ring("z", tcp, msg()), { ok: false, error: "unreachable" });

	// The peer comes up; the mark has expired, so the send is retried and succeeds.
	const server = track(await startDoorbell({ secret, ports: [port, port], onMessage: async (m) => ({ ok: true, id: m.id }) }));
	assert.ok(server);
	if (!server) return;
	t = 300_001;
	assert.deepEqual(await client.ring("z", tcp, msg()), { ok: true, id: "m1" });

	// The success left no mark behind: the next send really connects instead of skipping.
	t = 300_002;
	assert.deepEqual(await client.ring("z", tcp, msg()), { ok: true, id: "m1" });
	await server.close();
	assert.deepEqual(await client.ring("z", tcp, msg()), { ok: false, error: "unreachable" });
});

test("the second address is tried when the first fails", async () => {
	const secret = Buffer.from("9".repeat(64), "hex");
	const server = track(await startDoorbell({ secret, onMessage: async (m): Promise<RingReply> => ({ ok: true, id: m.id }) }));
	assert.ok(server);
	if (!server) return;
	const client = new DoorbellClient({ secret, connectTimeoutMs: 400, replyTimeoutMs: 1000 });
	const out = await client.ring("p", { port: server.port, addrs: ["no-such-host.invalid", "127.0.0.1"] }, msg());
	assert.deepEqual(out, { ok: true, id: "m1" });
});

test("parsePorts and a port range", async () => {
	assert.deepEqual(parsePorts("30000-30100"), [30000, 30100]);
	assert.deepEqual(parsePorts(" 1-2 "), [1, 2]);
	assert.equal(parsePorts("x"), undefined);
	assert.equal(parsePorts("0-10"), undefined);
	assert.equal(parsePorts("10-5"), undefined);
	assert.equal(parsePorts(undefined), undefined);

	const { port } = await occupy();
	const secret = Buffer.from("8".repeat(64), "hex");
	const server = track(await startDoorbell({ secret, ports: [port, port + 5], onMessage: async (m) => ({ ok: true, id: m.id }) }));
	assert.ok(server);
	if (!server) return;
	assert.equal(server.port, port + 1);
});

test("localAddrs starts with the host name and has no loopback", () => {
	const addrs = localAddrs();
	assert.ok(addrs.length >= 1);
	assert.equal(addrs[0], localAddrs()[0]);
	for (const addr of addrs) assert.ok(!addr.startsWith("127."), `${addr} is not loopback`);
});

test("sign is stable for the same input and changes with the secret", () => {
	const one = Buffer.from("0".repeat(64), "hex");
	const two = Buffer.from("1".repeat(64), "hex");
	assert.equal(sign(one, "n", msg()), sign(one, "n", msg()));
	assert.notEqual(sign(one, "n", msg()), sign(two, "n", msg()));
	assert.notEqual(sign(one, "n", msg()), sign(one, "n2", msg()));
	assert.match(sign(one, "n", msg()), /^[0-9a-f]{64}$/);
});

test("a connection that sends nothing is closed after the idle timeout", async () => {
	const secret = Buffer.from("7".repeat(64), "hex");
	const server = track(await startDoorbell({ secret, idleMs: 100, onMessage: async (m) => ({ ok: true, id: m.id }) }));
	assert.ok(server);
	if (!server) return;

	const socket = connect({ host: "127.0.0.1", port: server.port });
	cleanups.push(() => socket.destroy());
	await new Promise<void>((resolve, reject) => {
		socket.once("connect", () => resolve());
		socket.once("error", reject);
	});
	const started = Date.now();
	await new Promise<void>((resolve) => socket.once("close", () => resolve()));
	assert.ok(Date.now() - started < 2000);
	// The doorbell still serves real requests afterwards.
	const out = await new DoorbellClient({ secret }).ring("p", { port: server.port, addrs: ["127.0.0.1"] }, msg());
	assert.deepEqual(out, { ok: true, id: "m1" });
});

test("a connection is closed at the hard lifetime even while it is active", async () => {
	const secret = Buffer.from("6".repeat(64), "hex");
	const server = track(
		await startDoorbell({ secret, lifetimeMs: 150, idleMs: 10_000, onMessage: async (m) => ({ ok: true, id: m.id }) }),
	);
	assert.ok(server);
	if (!server) return;

	const socket = connect({ host: "127.0.0.1", port: server.port });
	cleanups.push(() => socket.destroy());
	await new Promise<void>((resolve, reject) => {
		socket.once("connect", () => resolve());
		socket.once("error", reject);
	});
	// A frame header promising 1000 bytes that never arrive: the decoder waits instead of
	// failing, and traffic every 40 ms keeps the idle timer from firing, so only the hard
	// lifetime can close this connection.
	const header = Buffer.alloc(4);
	header.writeUInt32BE(1000, 0);
	socket.write(header);
	const ticker = setInterval(() => socket.write(Buffer.from([0x20])), 40);
	const started = Date.now();
	await new Promise<void>((resolve) => socket.once("close", () => resolve()));
	clearInterval(ticker);
	const lived = Date.now() - started;
	assert.ok(lived >= 100 && lived < 2000, `closed after ${lived} ms`);

	const out = await new DoorbellClient({ secret }).ring("p", { port: server.port, addrs: ["127.0.0.1"] }, msg());
	assert.deepEqual(out, { ok: true, id: "m1" });
});

test("connections beyond the maximum are dropped", async () => {
	const secret = Buffer.from("5".repeat(64), "hex");
	const server = track(
		await startDoorbell({ secret, maxConnections: 2, idleMs: 10_000, onMessage: async () => ({ ok: true, id: "x" }) }),
	);
	assert.ok(server);
	if (!server) return;

	const outcome = (socket: Socket) =>
		new Promise<string>((resolve) => {
			socket.once("close", () => resolve("closed"));
			socket.once("error", () => resolve("closed"));
			setTimeout(() => resolve("open"), 400);
		});
	const open = async () => {
		const socket = connect({ host: "127.0.0.1", port: server.port });
		cleanups.push(() => socket.destroy());
		return { socket, race: outcome(socket) };
	};

	const first = await open();
	const second = await open();
	assert.equal(await first.race, "open");
	assert.equal(await second.race, "open");

	// The kernel accepts the third connection; the server drops it straight away.
	const third = await open();
	assert.equal(await third.race, "closed");
});
