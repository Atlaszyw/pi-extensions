/** Intercom's settings from the environment: timeouts, wake and poll intervals, owner, on/off. */
import { GROUP_DIGEST, type DigestTiming } from "./digest.ts";
import { newOwner } from "./store.ts";
import { WAKE } from "./wake.ts";

export const MAX_TIMER_MS = 2_147_483_647;
const OWNER_KEY = Symbol.for("pi-intercom-lite.process");

export function numberEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
	const value = Number(env[name]);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function askTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_ASK_TIMEOUT_MS", 600_000);
}

export function wakeWindowMs(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_WAKE_WINDOW_MS", WAKE.windowMs);
}

export function wakeMax(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_WAKE_MAX", WAKE.max);
}

export function pollMs(env: NodeJS.ProcessEnv = process.env): number {
	return numberEnv(env, "PI_INTERCOM_POLL_MS", 2000);
}

export function forceMs(env: NodeJS.ProcessEnv = process.env): number {
	return Math.min(numberEnv(env, "PI_INTERCOM_FORCE_MS", GROUP_DIGEST.forceMs), MAX_TIMER_MS);
}

export function groupTiming(env: NodeJS.ProcessEnv = process.env): DigestTiming {
	return {
		quietMs: numberEnv(env, "PI_INTERCOM_GROUP_QUIET_MS", GROUP_DIGEST.quietMs),
		maxWaitMs: numberEnv(env, "PI_INTERCOM_GROUP_MAX_WAIT_MS", GROUP_DIGEST.maxWaitMs),
		wakeGapMs: numberEnv(env, "PI_INTERCOM_GROUP_WAKE_MS", GROUP_DIGEST.wakeGapMs),
		maxWakes: numberEnv(env, "PI_INTERCOM_GROUP_MAX_WAKES", GROUP_DIGEST.maxWakes),
		forceMs: forceMs(env),
	};
}

/** One owner string per process: a restarted or reloaded session gets a new one. */
export function processOwner(): string {
	const globals = globalThis as typeof globalThis & { [OWNER_KEY]?: string };
	globals[OWNER_KEY] ??= newOwner();
	return globals[OWNER_KEY]!;
}

export function isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.PI_INTERCOM === "0") return false;
	const depth = Number(env.PI_SUBAGENT_DEPTH);
	return !(Number.isFinite(depth) && depth >= 1);
}
