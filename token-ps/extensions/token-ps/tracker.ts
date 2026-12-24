const CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const MIN_DECODE_MS = 20;
const MIN_LIVE_DECODE_MS = 100;

export interface UsageLike {
	output?: number;
	reasoning?: number;
}

export interface AssistantMessageLike {
	role?: string;
	provider?: string;
	model?: string;
	responseModel?: string;
	usage?: UsageLike;
	stopReason?: string;
	timestamp?: number;
	durationMs?: number;
}

export interface AssistantStreamEventLike {
	type?: string;
	delta?: string;
}

export interface SessionEntryLike {
	type?: string;
	message?: AssistantMessageLike;
}

export interface TurnSpeedSample {
	model: string;
	outputTokens: number;
	reasoningTokens?: number;
	totalDurationMs: number;
	ttftMs?: number;
	decodeDurationMs?: number;
	e2eTps: number;
	decodeTps?: number;
	estimated: boolean;
	stopReason?: string;
	timestamp: number;
}

export interface LiveSnapshot {
	phase: "waiting" | "streaming";
	elapsedMs: number;
	ttftMs?: number;
	tokens: number;
	estimated: boolean;
	decodeTps?: number;
	e2eTps?: number;
}

export interface ModelSpeedSummary {
	model: string;
	turns: number;
	outputTokens: number;
	reasoningTokens: number;
	totalDurationMs: number;
	e2eTps: number;
	decodeTurns: number;
	decodeOutputTokens: number;
	decodeDurationMs: number;
	decodeTps?: number;
	ttftTurns: number;
	avgTtftMs?: number;
}

export interface SessionSpeedSummary {
	turns: number;
	outputTokens: number;
	reasoningTokens: number;
	totalDurationMs: number;
	avgE2eTps: number;
	avgDecodeTps?: number;
	avgTtftMs?: number;
	minTps: number;
	maxTps: number;
	last?: TurnSpeedSample;
	models: ModelSpeedSummary[];
}

interface ActiveTurn {
	requestStartedAt: number;
	firstTokenAt?: number;
	lastTokenAt?: number;
	deltaCount: number;
	estimatedFloat: number;
	liveOutputTokens: number;
}

export function estimateDeltaTokens(text: string): number {
	if (!text) return 0;
	let total = 0;
	for (const ch of text) {
		total += CJK_RE.test(ch) ? 0.67 : 0.25;
	}
	return total;
}

function modelLabel(msg: AssistantMessageLike): string {
	const id = msg.responseModel || msg.model || "unknown";
	return msg.provider && !id.includes("/") ? `${msg.provider}/${id}` : id;
}

function computeTps(tokens: number, durationMs: number): number {
	return (tokens * 1000) / durationMs;
}

function isDeltaEvent(event: AssistantStreamEventLike | undefined): event is { type: string; delta: string } {
	if (!event || typeof event.delta !== "string" || event.delta.length === 0) return false;
	return event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta";
}

function finitePositive(n: unknown): number | undefined {
	return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
}

function finiteNonNegative(n: unknown): number | undefined {
	return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}

export class TokenSpeedTracker {
	private readonly now: () => number;
	private turnPendingAt?: number;
	private active?: ActiveTurn;
	private records: TurnSpeedSample[] = [];

	constructor(now: () => number = () => performance.now()) {
		this.now = now;
	}

	onTurnStart(at = this.now()): void {
		this.turnPendingAt = at;
	}

	onProviderRequest(at = this.now()): void {
		this.active = {
			requestStartedAt: at,
			deltaCount: 0,
			estimatedFloat: 0,
			liveOutputTokens: 0,
		};
		this.turnPendingAt = undefined;
	}

	onMessageStart(message: AssistantMessageLike | undefined, at = this.now()): void {
		if (!message || message.role !== "assistant") return;
		if (!this.active) {
			this.active = {
				requestStartedAt: this.turnPendingAt ?? at,
				deltaCount: 0,
				estimatedFloat: 0,
				liveOutputTokens: 0,
			};
			this.turnPendingAt = undefined;
		}
		const usageOut = finitePositive(message.usage?.output);
		if (usageOut !== undefined) {
			this.active.liveOutputTokens = Math.max(this.active.liveOutputTokens, usageOut);
		}
	}

	onMessageUpdate(
		message: AssistantMessageLike | undefined,
		streamEvent: AssistantStreamEventLike | undefined,
		at = this.now(),
	): { firstToken: boolean } {
		if (!message || message.role !== "assistant") return { firstToken: false };
		if (!this.active) {
			this.onMessageStart(message, at);
		}
		const active = this.active!;
		let firstToken = false;

		if (isDeltaEvent(streamEvent)) {
			if (active.firstTokenAt === undefined) {
				active.firstTokenAt = at;
				firstToken = true;
			}
			active.lastTokenAt = at;
			active.deltaCount += 1;
			active.estimatedFloat += estimateDeltaTokens(streamEvent.delta);
		}

		const usageOut = finitePositive(message.usage?.output);
		if (usageOut !== undefined) {
			active.liveOutputTokens = Math.max(active.liveOutputTokens, usageOut);
			if (active.firstTokenAt === undefined) {
				active.firstTokenAt = at;
				firstToken = true;
			}
		}

		return { firstToken };
	}

	onMessageEnd(message: AssistantMessageLike | undefined, at = this.now()): TurnSpeedSample | undefined {
		if (!message || message.role !== "assistant") return undefined;
		const active = this.active;
		this.active = undefined;
		this.turnPendingAt = undefined;

		const usageOutput = finitePositive(message.usage?.output);
		const estimatedTokens = active && active.estimatedFloat > 0 ? Math.max(1, Math.round(active.estimatedFloat)) : 0;

		let outputTokens: number;
		let estimated = false;
		if (usageOutput !== undefined) {
			outputTokens = usageOutput;
		} else if (message.stopReason !== "error" && estimatedTokens > 0) {
			outputTokens = estimatedTokens;
			estimated = true;
		} else {
			return undefined;
		}

		const observedTotalMs = active ? Math.max(0, Math.round(at - active.requestStartedAt)) : 0;
		const msgDurationMs = finitePositive(message.durationMs);
		const totalDurationMs = msgDurationMs ?? (observedTotalMs > 0 ? observedTotalMs : undefined);
		if (totalDurationMs === undefined) return undefined;

		let ttftMs: number | undefined;
		let decodeDurationMs: number | undefined;
		if (active?.firstTokenAt !== undefined) {
			const rawTtft = Math.max(0, Math.round(active.firstTokenAt - active.requestStartedAt));
			ttftMs = Math.min(rawTtft, totalDurationMs);
			const handlerLagMs = msgDurationMs !== undefined ? Math.max(0, observedTotalMs - msgDurationMs) : 0;
			const effectiveEndAt =
				handlerLagMs > 50
					? Math.max(active.lastTokenAt ?? active.firstTokenAt, at - handlerLagMs)
					: at;
			const rawDecode = Math.max(0, Math.round(effectiveEndAt - active.firstTokenAt));
			if (active.deltaCount >= 2 && rawDecode >= MIN_DECODE_MS) {
				decodeDurationMs = Math.min(rawDecode, totalDurationMs);
			}
		}

		const reasoningTokens = finiteNonNegative(message.usage?.reasoning);
		const e2eTps = computeTps(outputTokens, totalDurationMs);
		const decodeTps = decodeDurationMs !== undefined ? computeTps(outputTokens, decodeDurationMs) : undefined;

		const sample: TurnSpeedSample = {
			model: modelLabel(message),
			outputTokens,
			reasoningTokens: reasoningTokens && reasoningTokens > 0 ? reasoningTokens : undefined,
			totalDurationMs,
			ttftMs,
			decodeDurationMs,
			e2eTps,
			decodeTps,
			estimated,
			stopReason: message.stopReason,
			timestamp: typeof message.timestamp === "number" ? message.timestamp : Date.now(),
		};

		this.records.push(sample);
		return sample;
	}

	onAbortOrIdle(): void {
		this.active = undefined;
		this.turnPendingAt = undefined;
	}

	hydrateFromEntries(entries: readonly SessionEntryLike[]): void {
		this.active = undefined;
		this.turnPendingAt = undefined;
		this.records = [];
		for (const entry of entries) {
			if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
			const msg = entry.message;
			const outputTokens = finitePositive(msg.usage?.output);
			const totalDurationMs = finitePositive(msg.durationMs);
			if (outputTokens === undefined || totalDurationMs === undefined) continue;
			const reasoningTokens = finiteNonNegative(msg.usage?.reasoning);
			this.records.push({
				model: modelLabel(msg),
				outputTokens,
				reasoningTokens: reasoningTokens && reasoningTokens > 0 ? reasoningTokens : undefined,
				totalDurationMs,
				e2eTps: computeTps(outputTokens, totalDurationMs),
				estimated: false,
				stopReason: msg.stopReason,
				timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
			});
		}
	}

	reset(): void {
		this.active = undefined;
		this.turnPendingAt = undefined;
		this.records = [];
	}

	isActive(): boolean {
		return this.active !== undefined;
	}

	liveSnapshot(at = this.now()): LiveSnapshot | undefined {
		const active = this.active;
		if (!active) return undefined;
		const elapsedMs = Math.max(0, Math.round(at - active.requestStartedAt));
		if (active.firstTokenAt === undefined) {
			return {
				phase: "waiting",
				elapsedMs,
				tokens: 0,
				estimated: false,
			};
		}
		const ttftMs = Math.max(0, Math.round(active.firstTokenAt - active.requestStartedAt));
		const decodeElapsedMs = Math.max(0, at - active.firstTokenAt);
		const estimated = active.liveOutputTokens <= 0;
		const tokens = estimated ? Math.max(1, Math.round(active.estimatedFloat)) : active.liveOutputTokens;
		const decodeTps = decodeElapsedMs >= MIN_LIVE_DECODE_MS ? computeTps(tokens, decodeElapsedMs) : undefined;
		const e2eTps = elapsedMs >= MIN_LIVE_DECODE_MS ? computeTps(tokens, elapsedMs) : undefined;
		return {
			phase: "streaming",
			elapsedMs,
			ttftMs,
			tokens,
			estimated,
			decodeTps,
			e2eTps,
		};
	}

	samples(): readonly TurnSpeedSample[] {
		return this.records;
	}

	summary(): SessionSpeedSummary | undefined {
		if (this.records.length === 0) return undefined;
		let outputTokens = 0;
		let reasoningTokens = 0;
		let totalDurationMs = 0;
		let decodeOutputTokens = 0;
		let decodeDurationMs = 0;
		let ttftSum = 0;
		let ttftCount = 0;
		let minTps = Number.POSITIVE_INFINITY;
		let maxTps = 0;

		const byModel = new Map<
			string,
			{
				turns: number;
				outputTokens: number;
				reasoningTokens: number;
				totalDurationMs: number;
				decodeTurns: number;
				decodeOutputTokens: number;
				decodeDurationMs: number;
				ttftTurns: number;
				ttftSum: number;
			}
		>();

		for (const sample of this.records) {
			outputTokens += sample.outputTokens;
			reasoningTokens += sample.reasoningTokens ?? 0;
			totalDurationMs += sample.totalDurationMs;

			if (sample.decodeDurationMs !== undefined) {
				decodeOutputTokens += sample.outputTokens;
				decodeDurationMs += sample.decodeDurationMs;
			}
			if (sample.ttftMs !== undefined) {
				ttftSum += sample.ttftMs;
				ttftCount += 1;
			}

			const primaryTps = sample.decodeTps ?? sample.e2eTps;
			if (primaryTps < minTps) minTps = primaryTps;
			if (primaryTps > maxTps) maxTps = primaryTps;

			let m = byModel.get(sample.model);
			if (!m) {
				m = {
					turns: 0,
					outputTokens: 0,
					reasoningTokens: 0,
					totalDurationMs: 0,
					decodeTurns: 0,
					decodeOutputTokens: 0,
					decodeDurationMs: 0,
					ttftTurns: 0,
					ttftSum: 0,
				};
				byModel.set(sample.model, m);
			}
			m.turns += 1;
			m.outputTokens += sample.outputTokens;
			m.reasoningTokens += sample.reasoningTokens ?? 0;
			m.totalDurationMs += sample.totalDurationMs;
			if (sample.decodeDurationMs !== undefined) {
				m.decodeTurns += 1;
				m.decodeOutputTokens += sample.outputTokens;
				m.decodeDurationMs += sample.decodeDurationMs;
			}
			if (sample.ttftMs !== undefined) {
				m.ttftTurns += 1;
				m.ttftSum += sample.ttftMs;
			}
		}

		const models: ModelSpeedSummary[] = [...byModel.entries()].map(([model, m]) => ({
			model,
			turns: m.turns,
			outputTokens: m.outputTokens,
			reasoningTokens: m.reasoningTokens,
			totalDurationMs: m.totalDurationMs,
			e2eTps: computeTps(m.outputTokens, m.totalDurationMs),
			decodeTurns: m.decodeTurns,
			decodeOutputTokens: m.decodeOutputTokens,
			decodeDurationMs: m.decodeDurationMs,
			decodeTps: m.decodeDurationMs > 0 ? computeTps(m.decodeOutputTokens, m.decodeDurationMs) : undefined,
			ttftTurns: m.ttftTurns,
			avgTtftMs: m.ttftTurns > 0 ? Math.round(m.ttftSum / m.ttftTurns) : undefined,
		}));

		return {
			turns: this.records.length,
			outputTokens,
			reasoningTokens,
			totalDurationMs,
			avgE2eTps: computeTps(outputTokens, totalDurationMs),
			avgDecodeTps: decodeDurationMs > 0 ? computeTps(decodeOutputTokens, decodeDurationMs) : undefined,
			avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : undefined,
			minTps,
			maxTps,
			last: this.records.at(-1),
			models,
		};
	}
}
