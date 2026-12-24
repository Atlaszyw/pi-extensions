import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatIdleStatus, formatLiveStatus, formatReport } from "./format.ts";
import { loadTpsSettings, TPS_METRICS, type TpsMetric, updateTpsSettings } from "./settings.ts";
import { type AssistantMessageLike, type AssistantStreamEventLike, type SessionEntryLike, TokenSpeedTracker } from "./tracker.ts";

const NAME = "token-ps";
const TAG = "[token-ps]";
const DEFAULT_TICK_MS = 250;

const METRIC_LABEL: Record<TpsMetric, string> = {
	both: "both: show decode tok/s and end-to-end tok/s",
	decode: "decode: show decode tok/s only (falls back to e2e)",
	e2e: "e2e: show end-to-end tok/s (includes TTFT)",
};

const TOP_SUBCOMMANDS = ["stats", "on", "off", "metric", "reset"] as const;

export interface TokenPsOptions {
	tickMs?: number;
	now?: () => number;
}

export function registerTokenPs(pi: ExtensionAPI, settingsFile: () => string, opts: TokenPsOptions = {}) {
	const tickMs = opts.tickMs ?? DEFAULT_TICK_MS;
	const tracker = new TokenSpeedTracker(opts.now);

	let ctx: ExtensionContext | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let inTurn = false;
	let lastRendered: string | undefined;
	let cachedConfig: { enabled: boolean; metric: TpsMetric; source: "config" | "default"; error?: string } = {
		enabled: true,
		metric: "both",
		source: "default",
	};

	function reloadConfig() {
		try {
			const loaded = loadTpsSettings(settingsFile());
			const fromConfig = loaded.enabled !== undefined || loaded.metric !== undefined;
			cachedConfig = {
				enabled: loaded.enabled ?? true,
				metric: loaded.metric ?? "both",
				source: fromConfig ? "config" : "default",
			};
		} catch (err) {
			cachedConfig = {
				enabled: true,
				metric: "both",
				source: "default",
				error: (err as Error).message,
			};
		}
		return cachedConfig;
	}

	function applyStatus(text: string | undefined, tone: "accent" | "dim"): void {
		if (!ctx) return;
		const styled =
			text === undefined ? undefined : ctx.ui.theme?.fg ? ctx.ui.theme.fg(tone, text) : text;
		if (styled === lastRendered) return;
		lastRendered = styled;
		ctx.ui.setStatus(NAME, styled);
	}

	function renderStatus(): void {
		if (!ctx) return;
		if (!cachedConfig.enabled) {
			applyStatus(undefined, "dim");
			return;
		}
		const live = tracker.liveSnapshot();
		if (live) {
			applyStatus(formatLiveStatus(live, cachedConfig.metric), "accent");
			return;
		}
		const idle = formatIdleStatus(tracker.summary(), cachedConfig.metric);
		applyStatus(idle, "dim");
	}

	function stopTimer(): void {
		if (timer) clearInterval(timer);
		timer = undefined;
	}

	function startTimer(): void {
		if (timer || !ctx?.hasUI || !cachedConfig.enabled) return;
		timer = setInterval(() => {
			if (!tracker.isActive() || !cachedConfig.enabled) {
				stopTimer();
				return;
			}
			renderStatus();
		}, tickMs);
		timer.unref();
	}

	function hydrate(nextCtx: ExtensionContext): void {
		const entries = nextCtx.sessionManager.getBranch() as readonly SessionEntryLike[];
		tracker.hydrateFromEntries(entries);
		renderStatus();
	}

	pi.on("session_start", (_event, nextCtx) => {
		stopTimer();
		inTurn = false;
		lastRendered = undefined;
		ctx = nextCtx;
		reloadConfig();
		hydrate(nextCtx);
	});

	pi.on("session_tree", (_event, nextCtx) => {
		ctx = nextCtx;
		if (!tracker.isActive()) {
			hydrate(nextCtx);
		}
	});

	pi.on("turn_start", (_event, nextCtx) => {
		ctx = nextCtx;
		inTurn = true;
		reloadConfig();
		tracker.onTurnStart();
	});

	pi.on("before_provider_request", (_event, nextCtx) => {
		ctx = nextCtx;
		if (!inTurn) return;
		tracker.onProviderRequest();
		startTimer();
		renderStatus();
	});

	pi.on("message_start", (event, nextCtx) => {
		ctx = nextCtx;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		tracker.onMessageStart(message);
		startTimer();
		renderStatus();
	});

	pi.on("message_update", (event, nextCtx) => {
		ctx = nextCtx;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		const streamEvent = event.assistantMessageEvent as AssistantStreamEventLike | undefined;
		const { firstToken } = tracker.onMessageUpdate(message, streamEvent);
		if (firstToken) {
			startTimer();
			renderStatus();
		}
	});

	pi.on("message_end", (event, nextCtx) => {
		ctx = nextCtx;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		tracker.onMessageEnd(message);
		stopTimer();
		renderStatus();
	});

	pi.on("turn_end", (_event, nextCtx) => {
		ctx = nextCtx;
		inTurn = false;
		if (tracker.isActive()) {
			tracker.onAbortOrIdle();
			stopTimer();
			renderStatus();
		}
	});

	pi.on("agent_end", (_event, nextCtx) => {
		ctx = nextCtx;
		inTurn = false;
		if (tracker.isActive()) {
			tracker.onAbortOrIdle();
			stopTimer();
			renderStatus();
		}
	});

	pi.on("agent_settled", (_event, nextCtx) => {
		ctx = nextCtx;
		inTurn = false;
		if (tracker.isActive()) {
			tracker.onAbortOrIdle();
			stopTimer();
			renderStatus();
		}
	});

	pi.on("session_shutdown", () => {
		stopTimer();
		inTurn = false;
		tracker.onAbortOrIdle();
		if (ctx) {
			lastRendered = undefined;
			ctx.ui.setStatus(NAME, undefined);
		}
		ctx = undefined;
	});

	pi.registerCommand("tps", {
		description: "Token/s speed stats and settings: /tps [stats | on | off | metric <both|decode|e2e> | reset]",
		getArgumentCompletions: (prefix: string) => {
			const trimmed = prefix.trimStart();
			const lower = trimmed.toLowerCase();
			if (lower.startsWith("metric ")) {
				const sub = lower.slice("metric ".length).trimStart();
				const items = TPS_METRICS.filter((m) => m.startsWith(sub)).map((m) => ({
					value: `metric ${m}`,
					label: `metric ${m}`,
				}));
				return items.length > 0 ? items : null;
			}
			const items = TOP_SUBCOMMANDS.filter((cmd) => cmd.startsWith(lower)).map((cmd) => ({
				value: cmd,
				label: cmd,
			}));
			return items.length > 0 ? items : null;
		},
		handler: async (args, cmdCtx) => {
			ctx = cmdCtx;
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const sub = (parts[0] ?? "").toLowerCase();

			if (!sub || sub === "stats" || sub === "status") {
				const cfg = reloadConfig();
				cmdCtx.ui.notify(formatReport(tracker.summary(), tracker.samples(), cfg), "info");
				return;
			}

			if (sub === "on" || sub === "off") {
				const enabled = sub === "on";
				try {
					updateTpsSettings(settingsFile(), { enabled });
				} catch (err) {
					cmdCtx.ui.notify(`${TAG} not saved: ${(err as Error).message}`, "error");
					return;
				}
				reloadConfig();
				if (enabled && tracker.isActive()) startTimer();
				else if (!enabled) stopTimer();
				renderStatus();
				cmdCtx.ui.notify(`${TAG} status bar turned ${enabled ? "on" : "off"}`, "info");
				return;
			}

			if (sub === "metric") {
				let choice = (parts[1] ?? "").toLowerCase();
				if (!choice) {
					if (!cmdCtx.hasUI) {
						const cfg = reloadConfig();
						cmdCtx.ui.notify(`${TAG} current metric: ${METRIC_LABEL[cfg.metric]}`, "info");
						return;
					}
					const labels = TPS_METRICS.map((m) => METRIC_LABEL[m]);
					const picked = await cmdCtx.ui.select("Token/s display metric", labels);
					if (!picked) return;
					choice = TPS_METRICS[labels.indexOf(picked)] ?? "";
				}
				if (!(TPS_METRICS as readonly string[]).includes(choice)) {
					cmdCtx.ui.notify(`${TAG} unknown metric "${choice}"; use both, decode, or e2e`, "warning");
					return;
				}
				try {
					updateTpsSettings(settingsFile(), { metric: choice as TpsMetric });
				} catch (err) {
					cmdCtx.ui.notify(`${TAG} not saved: ${(err as Error).message}`, "error");
					return;
				}
				reloadConfig();
				renderStatus();
				cmdCtx.ui.notify(`${TAG} metric changed to ${METRIC_LABEL[choice as TpsMetric]}`, "info");
				return;
			}

			if (sub === "reset") {
				stopTimer();
				inTurn = false;
				tracker.reset();
				renderStatus();
				cmdCtx.ui.notify(`${TAG} session speed statistics cleared`, "info");
				return;
			}

			cmdCtx.ui.notify(`${TAG} unknown "${parts.join(" ")}"; use stats, on, off, metric <both|decode|e2e>, or reset`, "warning");
		},
	});
}
