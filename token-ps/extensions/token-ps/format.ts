import type { TpsMetric } from "./settings.ts";
import type { LiveSnapshot, SessionSpeedSummary, TurnSpeedSample } from "./tracker.ts";

export function formatTps(tps: number): string {
	if (!Number.isFinite(tps) || tps < 0) return "0.0";
	return tps >= 1000 ? Math.round(tps).toString() : tps.toFixed(1);
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "0ms";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const totalSeconds = Math.round(ms / 1000);
	const mins = Math.floor(totalSeconds / 60);
	const secs = totalSeconds % 60;
	return `${mins}m${secs}s`;
}

export function formatTokens(count: number): string {
	return Math.round(count).toLocaleString("en-US");
}

export function formatLiveStatus(live: LiveSnapshot, metric: TpsMetric): string {
	if (live.phase === "waiting") {
		return `tps: waiting ${formatDuration(live.elapsedMs)}`;
	}
	const prefix = live.estimated ? "~" : "";
	const tps = metric === "e2e" ? live.e2eTps : (live.decodeTps ?? live.e2eTps);
	const parts: string[] = [];
	if (tps !== undefined) {
		parts.push(`${prefix}${formatTps(tps)} tok/s`);
	} else {
		parts.push("tps: streaming");
	}
	parts.push(`${prefix}${formatTokens(live.tokens)} tok`);
	if (live.ttftMs !== undefined) {
		parts.push(`ttft ${formatDuration(live.ttftMs)}`);
	}
	return parts.join(" · ");
}

export function formatIdleStatus(summary: SessionSpeedSummary | undefined, metric: TpsMetric): string | undefined {
	const last = summary?.last;
	if (!summary || !last) return undefined;
	const prefix = last.estimated ? "~" : "";
	const parts: string[] = [];

	if (metric === "e2e") {
		parts.push(`${prefix}${formatTps(last.e2eTps)} tok/s`);
		if (last.ttftMs !== undefined) parts.push(`ttft ${formatDuration(last.ttftMs)}`);
		if (summary.turns > 1) parts.push(`avg ${formatTps(summary.avgE2eTps)}`);
	} else if (metric === "decode") {
		if (last.decodeTps !== undefined) {
			parts.push(`${prefix}${formatTps(last.decodeTps)} tok/s`);
		} else {
			parts.push(`${prefix}${formatTps(last.e2eTps)} tok/s (e2e)`);
		}
		if (last.ttftMs !== undefined) parts.push(`ttft ${formatDuration(last.ttftMs)}`);
		if (summary.turns > 1) {
			parts.push(`avg ${formatTps(summary.avgDecodeTps ?? summary.avgE2eTps)}`);
		}
	} else {
		if (last.decodeTps !== undefined) {
			parts.push(`${prefix}${formatTps(last.decodeTps)} tok/s`);
			parts.push(`e2e ${formatTps(last.e2eTps)}`);
		} else {
			parts.push(`${prefix}${formatTps(last.e2eTps)} tok/s`);
		}
		if (last.ttftMs !== undefined) parts.push(`ttft ${formatDuration(last.ttftMs)}`);
		if (summary.turns > 1) {
			parts.push(`avg ${formatTps(summary.avgDecodeTps ?? summary.avgE2eTps)}`);
		}
	}

	return parts.join(" · ");
}

function formatTurnLine(index: number, sample: TurnSpeedSample): string {
	const prefix = sample.estimated ? "~" : "";
	const tokens =
		sample.reasoningTokens !== undefined
			? `${prefix}${formatTokens(sample.outputTokens)} tok (think ${formatTokens(sample.reasoningTokens)})`
			: `${prefix}${formatTokens(sample.outputTokens)} tok`;
	const speed =
		sample.decodeTps !== undefined
			? `${prefix}${formatTps(sample.decodeTps)} tok/s (e2e ${formatTps(sample.e2eTps)})`
			: `${prefix}${formatTps(sample.e2eTps)} tok/s`;
	const extras: string[] = [formatDuration(sample.totalDurationMs)];
	if (sample.ttftMs !== undefined) extras.push(`ttft ${formatDuration(sample.ttftMs)}`);
	if (sample.stopReason && sample.stopReason !== "stop" && sample.stopReason !== "toolUse") {
		extras.push(sample.stopReason);
	}
	return `  #${index} ${sample.model}: ${speed} | ${tokens} | ${extras.join(", ")}`;
}

export interface ReportOptions {
	enabled: boolean;
	metric: TpsMetric;
	source: "config" | "default";
	error?: string;
	recentLimit?: number;
}

export function formatReport(
	summary: SessionSpeedSummary | undefined,
	samples: readonly TurnSpeedSample[],
	opts: ReportOptions,
): string {
	const where = opts.source === "config" ? "token-ps.json" : "default";
	const header = `[token-ps] status bar: ${opts.enabled ? "on" : "off"} | metric: ${opts.metric} (from ${where})`;
	const lines: string[] = [header];
	if (opts.error) {
		lines.push(`Invalid settings file: ${opts.error}`);
	}

	if (!summary || !summary.last) {
		lines.push("No timed assistant responses recorded in this session yet.");
		return lines.join("\n");
	}

	const last = summary.last;
	const lastPrefix = last.estimated ? "~" : "";
	const lastSpeed =
		last.decodeTps !== undefined
			? `${lastPrefix}${formatTps(last.decodeTps)} tok/s decode, ${lastPrefix}${formatTps(last.e2eTps)} tok/s e2e`
			: `${lastPrefix}${formatTps(last.e2eTps)} tok/s e2e`;
	const lastParts = [
		lastSpeed,
		`${lastPrefix}${formatTokens(last.outputTokens)} tok${last.reasoningTokens ? ` (think ${formatTokens(last.reasoningTokens)})` : ""}`,
		formatDuration(last.totalDurationMs),
	];
	if (last.ttftMs !== undefined) lastParts.push(`ttft ${formatDuration(last.ttftMs)}`);
	lines.push(`Last (${last.model}): ${lastParts.join(" | ")}`);

	const sessionParts = [
		`${summary.turns} ${summary.turns === 1 ? "turn" : "turns"}`,
		`${formatTokens(summary.outputTokens)} tok`,
		formatDuration(summary.totalDurationMs),
		`avg e2e ${formatTps(summary.avgE2eTps)} tok/s`,
	];
	if (summary.avgDecodeTps !== undefined) {
		sessionParts.push(`avg decode ${formatTps(summary.avgDecodeTps)} tok/s`);
	}
	if (summary.avgTtftMs !== undefined) {
		sessionParts.push(`avg ttft ${formatDuration(summary.avgTtftMs)}`);
	}
	if (summary.turns > 1) {
		sessionParts.push(`range ${formatTps(summary.minTps)}–${formatTps(summary.maxTps)} tok/s`);
	}
	lines.push(`Session: ${sessionParts.join(" | ")}`);

	if (summary.models.length > 1) {
		lines.push("By model:");
		for (const m of summary.models) {
			const parts = [
				`${m.turns} ${m.turns === 1 ? "turn" : "turns"}`,
				`${formatTokens(m.outputTokens)} tok`,
				`e2e ${formatTps(m.e2eTps)} tok/s`,
			];
			if (m.decodeTps !== undefined) parts.push(`decode ${formatTps(m.decodeTps)} tok/s`);
			if (m.avgTtftMs !== undefined) parts.push(`ttft ${formatDuration(m.avgTtftMs)}`);
			lines.push(`  ${m.model}: ${parts.join(" | ")}`);
		}
	}

	const limit = opts.recentLimit ?? 5;
	const start = Math.max(0, samples.length - limit);
	if (samples.length > 1) {
		lines.push(`Recent (${samples.length - start} of ${samples.length}):`);
		for (let i = start; i < samples.length; i++) {
			lines.push(formatTurnLine(i + 1, samples[i]!));
		}
	}

	return lines.join("\n");
}
