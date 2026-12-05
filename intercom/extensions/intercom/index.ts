import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

import { AskWaiter, PendingAsks } from "./asks.ts";
import { DoorbellClient, parsePorts, startDoorbell, type DoorbellServer } from "./doorbell.ts";
import { inboundContent } from "./format.ts";
import { PeerTracker, displayName, resolveTarget, scanPeers, timing, type Timing } from "./peers.ts";
import { Receiver, SeenSet } from "./receiver.ts";
import {
	loadSecret,
	newOwner,
	openRoot,
	readRegistration,
	removeStaleSession,
	withTimeout,
	writeMessage,
	writeRegistration,
	type Message,
	type Registration,
} from "./store.ts";

/**
 * Extension layer: everything that has to know about pi. The transport itself lives in
 * store.ts / peers.ts / doorbell.ts / receiver.ts and runs without pi, so it can be tested
 * under plain node.
 */

const MESSAGE_TYPE = "intercom";
const REPLY_ENTRY = "intercom-reply";
const REPLIED_ENTRY = "intercom-replied";
const SHUTDOWN_WRITE_MS = 1000;
const ERROR_NOTIFY_MS = 60_000;
const OWNER_KEY = Symbol.for("pi-intercom-lite.process");

interface State {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
	root: string;
	selfId: string;
	owner: string;
	secret: Buffer;
	timing: Timing;
	tracker: PeerTracker;
	seen: SeenSet;
	receiver: Receiver;
	bell?: DoorbellServer;
	client?: DoorbellClient;
	reg: Registration;
	waiter: AskWaiter;
	pending: PendingAsks;
	currentAsk?: string;
	localFs?: { fsType: string; mount: string };
	heartbeat?: NodeJS.Timeout;
	stopped: boolean;
	lastErrorAt: number;
}

let state: State | undefined;

function numberEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
	const value = Number(env[name]);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

function askTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_ASK_TIMEOUT_MS", 600_000);
}

function pollMs(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_POLL_MS", 2000);
}

/** One owner string per process: a restarted or reloaded session gets a new one. */
function processOwner(): string {
	const globals = globalThis as typeof globalThis & { [OWNER_KEY]?: string };
	globals[OWNER_KEY] ??= newOwner();
	return globals[OWNER_KEY]!;
}

function isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.PI_INTERCOM === "0") return false;
	const depth = Number(env.PI_SUBAGENT_DEPTH);
	return !(Number.isFinite(depth) && depth >= 1);
}

/** Print and JSON runs have no terminal, and must not be woken by a peer. */
function registrationMode(ctx: ExtensionContext): Registration["mode"] {
	return ctx.mode === "print" || ctx.mode === "json" ? "print" : "interactive";
}

function notify(ctx: ExtensionContext, text: string, level: "info" | "warning" | "error" = "info"): void {
	if (!ctx.hasUI) {
		if (level === "error") console.error(`[intercom] ${text}`);
		return;
	}
	try {
		ctx.ui.notify(text, level);
	} catch {
		// The UI can vanish while a session is being replaced.
	}
}

function currentName(pi: ExtensionAPI): string | undefined {
	const name = pi.getSessionName?.()?.trim();
	return name ? name : undefined;
}

function selfFrom(s: State): Message["from"] {
	const name = currentName(s.pi);
	return {
		id: s.selfId,
		...(name ? { name } : {}),
		host: s.reg.host,
		...(s.reg.job ? { job: s.reg.job } : {}),
	};
}

async function writeReg(patch: Partial<Registration> = {}): Promise<void> {
	const s = state;
	if (!s) return;
	s.reg = { ...s.reg, ...patch, beat: s.reg.beat + 1 };
	try {
		await writeRegistration(s.root, s.reg);
	} catch (error) {
		reportError(s, error);
	}
}

function reportError(s: State, error: unknown): void {
	const now = Date.now();
	if (now - s.lastErrorAt < ERROR_NOTIFY_MS) return;
	s.lastErrorAt = now;
	const text = error instanceof Error ? error.message : String(error);
	notify(s.ctx, `intercom filesystem problem: ${text}`, "warning");
}

function acceptIncoming(s: State): boolean {
	// A print-mode session that is idle leaves its mail in the inbox: nothing would read it,
	// and waking it would keep a batch job alive.
	if (s.reg.mode === "print") return !s.ctx.isIdle();
	return true;
}

async function deliver(s: State, msg: Message): Promise<void> {
	if (s.waiter.offer(msg)) {
		s.pi.appendEntry(REPLY_ENTRY, { id: msg.id });
		return;
	}

	if (msg.kind === "ask") s.pending.add(msg, Date.now());
	const late = msg.kind === "reply";
	const idle = s.ctx.isIdle();
	if (idle && msg.kind === "ask") s.currentAsk = msg.id;
	s.pi.sendMessage(
		{
			customType: MESSAGE_TYPE,
			content: inboundContent(msg, { late }),
			display: true,
			details: msg,
		},
		idle ? { triggerTurn: true } : { deliverAs: "steer" },
	);
}

/**
 * Choose the target, write the message into its inbox, then try the doorbell. The mailbox
 * is the record: the doorbell only saves the receiver a poll.
 */
async function sendMessage(
	kind: Message["kind"],
	to: string,
	text: string,
	opts: { replyTo?: string; id?: string } = {},
): Promise<{ msg: Message; path: "doorbell" | "mailbox" | "offline"; target: { id: string; label: string } }> {
	const s = state;
	if (!s) throw new Error("intercom is not running in this session");

	const resolved = resolveTarget(s.tracker.peers(), to, s.selfId);
	if (!resolved.ok) throw new Error(resolved.error);
	const target = resolved.peer;

	const msg: Message = {
		v: 1,
		id: opts.id ?? randomUUID(),
		kind,
		from: selfFrom(s),
		to: target.reg.id,
		text,
		...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
		sentAt: new Date().toISOString(),
	};
	await writeMessage(s.root, msg);

	let path: "doorbell" | "mailbox" | "offline" = target.state === "online" ? "mailbox" : "offline";
	if (path !== "offline" && s.client && target.reg.tcp) {
		const reply = await s.client.ring(target.reg.id, target.reg.tcp, msg);
		if (reply.ok) path = "doorbell";
	}
	return { msg, path, target: { id: target.reg.id, label: displayName(target.reg) } };
}

/** Rebuild the dedupe set and the unanswered asks from the session record. */
function restoreFromHistory(s: State): void {
	let entries: unknown[];
	try {
		entries = s.ctx.sessionManager.getEntries();
	} catch {
		return;
	}
	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as { type?: unknown; customType?: unknown; details?: unknown; data?: unknown; timestamp?: unknown };
		const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
		const nowMs = Number.isFinite(at) ? at : Date.now();
		if (entry.type === "custom_message" && entry.customType === MESSAGE_TYPE) {
			const details = entry.details as Message | undefined;
			if (!details || typeof details.id !== "string" || details.v !== 1) continue;
			s.seen.add(details.id);
			if (details.kind === "ask") s.pending.add(details, nowMs);
			continue;
		}
		if (entry.type !== "custom") continue;
		const data = entry.data as { id?: unknown; replyTo?: unknown } | undefined;
		if (entry.customType === REPLY_ENTRY && typeof data?.id === "string") s.seen.add(data.id);
		if (entry.customType === REPLIED_ENTRY && typeof data?.replyTo === "string") s.pending.answered(data.replyTo);
	}
}

async function heartbeatTick(s: State): Promise<void> {
	if (s.stopped) return;

	// Another process may have taken this session over (the same session file opened on a
	// second node). Only the owner may keep receiving and beating.
	let current: Awaited<ReturnType<typeof readRegistration>> | undefined;
	try {
		current = await readRegistration(s.root, s.selfId);
	} catch (error) {
		reportError(s, error);
	}
	if (current && current !== "missing" && current !== "invalid" && current.reg.owner !== s.owner) {
		const where = current.reg.host;
		await stopRuntime(s);
		notify(s.ctx, `this session is now open on ${where}; it stopped receiving intercom messages here`, "warning");
		return;
	}

	await writeReg({ name: currentName(s.pi) });
	try {
		await scanPeers(s.root, s.tracker);
	} catch (error) {
		reportError(s, error);
	}
	await s.receiver.reclaimStale();
	for (const id of s.tracker.staleIds()) {
		try {
			await removeStaleSession(s.root, id, Date.now());
		} catch (error) {
			reportError(s, error);
		}
	}

	const waiting = s.waiter.waiting();
	if (waiting) {
		const peer = s.tracker.get(waiting.targetId);
		if (!peer) {
			s.waiter.fail(`session ${waiting.targetId} is not running and has left the folder, so the ask was abandoned`);
		} else if (peer.state === "silent") {
			s.waiter.fail(`${displayName(peer.reg)} is not running: no heartbeat for ${s.timing.aliveMs} ms, so the ask was abandoned`);
		} else if (peer.state === "exited") {
			s.waiter.fail(`${displayName(peer.reg)} has exited, so the ask was abandoned`);
		}
	}
}

async function stopRuntime(s: State): Promise<void> {
	if (s.stopped) return;
	s.stopped = true;
	if (s.heartbeat) clearInterval(s.heartbeat);
	s.heartbeat = undefined;
	s.receiver.stop();
	if (s.bell) {
		const bell = s.bell;
		s.bell = undefined;
		await bell.close().catch(() => undefined);
	}
	s.client = undefined;
	if (state === s) state = undefined;
}

async function startRuntime(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	const env = process.env;
	const rootResult = await openRoot(ctx.cwd, env);
	if (!rootResult.ok) {
		notify(ctx, `intercom is off in this folder: ${rootResult.reason}`, "warning");
		return;
	}

	let secret: Buffer;
	try {
		secret = await loadSecret(rootResult.root);
	} catch (error) {
		notify(ctx, `intercom is off: cannot read the secret (${error instanceof Error ? error.message : String(error)})`, "error");
		return;
	}

	const t = timing(env);
	const selfId = ctx.sessionManager.getSessionId();
	const owner = processOwner();
	const name = currentName(pi);
	const reg: Registration = {
		v: 1,
		id: selfId,
		...(name ? { name } : {}),
		cwd: ctx.cwd,
		host: hostname(),
		pid: process.pid,
		...(env.LSB_JOBID ? { job: env.LSB_JOBID } : {}),
		...(env.LSB_QUEUE ? { queue: env.LSB_QUEUE } : {}),
		mode: registrationMode(ctx),
		status: "idle",
		...(ctx.model?.id ? { model: ctx.model.id } : {}),
		startedAt: new Date().toISOString(),
		beat: 0,
		owner,
		tcp: null,
	};

	const seen = new SeenSet();
	const tracker = new PeerTracker(t);
	const waiter = new AskWaiter();
	const pending = new PendingAsks();
	const live = (): State | undefined => state;
	const s: State = {
		pi,
		ctx,
		root: rootResult.root,
		selfId,
		owner,
		secret,
		timing: t,
		tracker,
		seen,
		receiver: undefined as unknown as Receiver,
		reg,
		waiter,
		pending,
		localFs: rootResult.localFs,
		stopped: false,
		lastErrorAt: 0,
	};

	// The receiver is built before its own state exists; the callbacks read the module
	// state so a replaced session never delivers into the old one.
	s.receiver = new Receiver({
		root: s.root,
		selfId,
		owner,
		pollMs: pollMs(env),
		reclaimMs: t.reclaimMs,
		seen,
		accept: () => {
			const now = live();
			return now ? acceptIncoming(now) : false;
		},
		deliver: async (msg) => {
			const now = live();
			if (!now) throw new Error("intercom stopped in this session");
			await deliver(now, msg);
		},
		onBad: (msgId) => notify(ctx, `intercom dropped an unreadable message file (${msgId})`, "warning"),
		onError: (error) => reportError(s, error),
	});

	restoreFromHistory(s);

	if (env.PI_INTERCOM_TCP !== "0") {
		const bell = await startDoorbell({
			secret,
			ports: parsePorts(env.PI_INTERCOM_PORTS),
			onMessage: (msg) => s.receiver.handleDoorbell(msg),
		});
		if (bell) {
			s.bell = bell;
			s.reg.tcp = { port: bell.port, addrs: bell.addrs };
		}
		s.client = new DoorbellClient({ secret });
	}

	state = s;
	await writeReg();
	s.receiver.start();
	s.heartbeat = setInterval(() => {
		void heartbeatTick(s);
	}, t.heartbeatMs);
	s.heartbeat.unref?.();

	if (s.localFs && s.reg.job) {
		notify(
			ctx,
			`intercom folder is on local disk (${s.localFs.fsType} at ${s.localFs.mount}); ` +
				"sessions on other nodes will not see these messages",
			"warning",
		);
	}
}

export default function intercomExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		if (state) await stopRuntime(state);
		if (!isEnabled()) return;
		await startRuntime(pi, ctx);
	});

	pi.on("agent_start", () => {
		void writeReg({ status: "busy" });
	});

	pi.on("agent_settled", () => {
		if (!state) return;
		state.currentAsk = undefined;
		void writeReg({ status: "idle" });
	});

	pi.on("model_select", (event) => {
		void writeReg({ model: event.model.id });
	});

	pi.on("session_info_changed", (event) => {
		void writeReg({ name: event.name ?? undefined });
	});

	pi.on("session_shutdown", async (event) => {
		const s = state;
		if (!s) return;
		await stopRuntime(s);
		if (event.reason === "reload") return;
		// Bounded: pi waits for this handler with no timeout of its own, and a stuck NFS
		// write would hang the exit. A late failure is swallowed by withTimeout.
		await withTimeout(
			(async () => {
				const current = await readRegistration(s.root, s.selfId);
				if (!current || current === "missing" || current === "invalid") return;
				if (current.reg.owner !== s.owner) return;
				await writeRegistration(s.root, { ...current.reg, status: "exited", beat: current.reg.beat + 1 });
			})().catch(() => undefined),
			SHUTDOWN_WRITE_MS,
		).catch(() => undefined);
	});
}
