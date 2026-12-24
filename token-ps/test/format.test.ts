import assert from "node:assert/strict";
import { test } from "node:test";

import {
	formatDuration,
	formatIdleStatus,
	formatLiveStatus,
	formatReport,
	formatTps,
} from "../extensions/token-ps/format.ts";
import type { SessionSpeedSummary, TurnSpeedSample } from "../extensions/token-ps/tracker.ts";

test("formatTps and formatDuration cover short, medium, and long values", () => {
	assert.equal(formatTps(42.34), "42.3");
	assert.equal(formatTps(1250.6), "1251");
	assert.equal(formatDuration(345), "345ms");
	assert.equal(formatDuration(1520), "1.5s");
	assert.equal(formatDuration(75_000), "1m15s");
});

test("formatLiveStatus formats waiting, estimated streaming, and exact streaming states", () => {
	assert.equal(
		formatLiveStatus({ phase: "waiting", elapsedMs: 650, tokens: 0, estimated: false }, "both"),
		"tps: waiting 650ms",
	);
	assert.equal(
		formatLiveStatus(
			{
				phase: "streaming",
				elapsedMs: 1200,
				ttftMs: 400,
				tokens: 48,
				estimated: true,
				decodeTps: 60,
				e2eTps: 40,
			},
			"both",
		),
		"~60.0 tok/s · ~48 tok · ttft 400ms",
	);
	assert.equal(
		formatLiveStatus(
			{
				phase: "streaming",
				elapsedMs: 1200,
				ttftMs: 400,
				tokens: 48,
				estimated: false,
				decodeTps: 60,
				e2eTps: 40,
			},
			"e2e",
		),
		"40.0 tok/s · 48 tok · ttft 400ms",
	);
});

test("formatIdleStatus respects both, decode, and e2e metrics", () => {
	const sample: TurnSpeedSample = {
		model: "mock/main",
		outputTokens: 100,
		totalDurationMs: 2000,
		ttftMs: 500,
		decodeDurationMs: 1500,
		e2eTps: 50,
		decodeTps: 66.7,
		estimated: false,
		stopReason: "stop",
		timestamp: 1,
	};
	const summary: SessionSpeedSummary = {
		turns: 2,
		outputTokens: 200,
		reasoningTokens: 0,
		totalDurationMs: 4000,
		avgE2eTps: 50,
		avgDecodeTps: 62.5,
		avgTtftMs: 450,
		minTps: 58.3,
		maxTps: 66.7,
		last: sample,
		models: [],
	};

	assert.equal(formatIdleStatus(summary, "both"), "66.7 tok/s · e2e 50.0 · ttft 500ms · avg 62.5");
	assert.equal(formatIdleStatus(summary, "decode"), "66.7 tok/s · ttft 500ms · avg 62.5");
	assert.equal(formatIdleStatus(summary, "e2e"), "50.0 tok/s · ttft 500ms · avg 50.0");

	const singleNoDecode: SessionSpeedSummary = {
		...summary,
		turns: 1,
		avgDecodeTps: undefined,
		last: { ...sample, decodeTps: undefined, decodeDurationMs: undefined, ttftMs: undefined },
	};
	assert.equal(formatIdleStatus(singleNoDecode, "both"), "50.0 tok/s");
	assert.equal(formatIdleStatus(singleNoDecode, "decode"), "50.0 tok/s (e2e)");
});

test("formatReport renders empty state and multi-model session report", () => {
	const empty = formatReport(undefined, [], {
		enabled: true,
		metric: "both",
		source: "default",
	});
	assert.match(empty, /\[token-ps\] status bar: on \| metric: both \(from default\)/);
	assert.match(empty, /No timed assistant responses/);

	const s1: TurnSpeedSample = {
		model: "p1/m1",
		outputTokens: 80,
		reasoningTokens: 20,
		totalDurationMs: 2000,
		ttftMs: 400,
		decodeDurationMs: 1600,
		e2eTps: 40,
		decodeTps: 50,
		estimated: false,
		stopReason: "stop",
		timestamp: 1,
	};
	const s2: TurnSpeedSample = {
		model: "p2/m2",
		outputTokens: 120,
		totalDurationMs: 2000,
		e2eTps: 60,
		estimated: false,
		stopReason: "stop",
		timestamp: 2,
	};
	const summary: SessionSpeedSummary = {
		turns: 2,
		outputTokens: 200,
		reasoningTokens: 20,
		totalDurationMs: 4000,
		avgE2eTps: 50,
		avgDecodeTps: 50,
		avgTtftMs: 400,
		minTps: 50,
		maxTps: 60,
		last: s2,
		models: [
			{
				model: "p1/m1",
				turns: 1,
				outputTokens: 80,
				reasoningTokens: 20,
				totalDurationMs: 2000,
				e2eTps: 40,
				decodeTurns: 1,
				decodeOutputTokens: 80,
				decodeDurationMs: 1600,
				decodeTps: 50,
				ttftTurns: 1,
				avgTtftMs: 400,
			},
			{
				model: "p2/m2",
				turns: 1,
				outputTokens: 120,
				reasoningTokens: 0,
				totalDurationMs: 2000,
				e2eTps: 60,
				decodeTurns: 0,
				decodeOutputTokens: 0,
				decodeDurationMs: 0,
				ttftTurns: 0,
			},
		],
	};

	const report = formatReport(summary, [s1, s2], {
		enabled: true,
		metric: "both",
		source: "config",
	});
	assert.match(report, /Last \(p2\/m2\): 60\.0 tok\/s e2e \| 120 tok \| 2\.0s/);
	assert.match(report, /Session: 2 turns \| 200 tok \| 4\.0s \| avg e2e 50\.0 tok\/s \| avg decode 50\.0 tok\/s \| avg ttft 400ms/);
	assert.match(report, /By model:/);
	assert.match(report, /p1\/m1: 1 turn \| 80 tok \| e2e 40\.0 tok\/s \| decode 50\.0 tok\/s \| ttft 400ms/);
	assert.match(report, /Recent \(2 of 2\):/);
	assert.match(report, /#1 p1\/m1: 50\.0 tok\/s \(e2e 40\.0\) \| 80 tok \(think 20\)/);
});
