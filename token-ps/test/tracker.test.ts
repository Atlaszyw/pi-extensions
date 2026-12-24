import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateDeltaTokens, TokenSpeedTracker } from "../extensions/token-ps/tracker.ts";

function fakeClock(start = 1000) {
	let now = start;
	return {
		now: () => now,
		advance: (ms: number) => {
			now += ms;
			return now;
		},
		set: (ms: number) => {
			now = ms;
			return now;
		},
	};
}

test("estimateDeltaTokens handles ASCII and CJK text", () => {
	assert.equal(estimateDeltaTokens(""), 0);
	assert.equal(estimateDeltaTokens("abcd"), 1);
	const cjk = estimateDeltaTokens("测试中文速度");
	assert.ok(cjk > 3.5 && cjk < 4.5, `unexpected CJK estimate: ${cjk}`);
	const mixed = estimateDeltaTokens("请计算token/s");
	assert.ok(mixed > 3.5 && mixed < 4.5, `unexpected mixed estimate: ${mixed}`);
});

test("multi-chunk streaming turn computes TTFT, decode TPS, and e2e TPS", () => {
	const clock = fakeClock(1000);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onTurnStart();
	clock.advance(10);
	tracker.onProviderRequest();
	assert.equal(tracker.isActive(), true);

	clock.advance(200);
	assert.deepEqual(tracker.liveSnapshot(), {
		phase: "waiting",
		elapsedMs: 200,
		tokens: 0,
		estimated: false,
	});

	tracker.onMessageStart({ role: "assistant", provider: "openai", model: "gpt-test" });
	clock.advance(300);
	const first = tracker.onMessageUpdate(
		{ role: "assistant" },
		{ type: "text_delta", delta: "Hello world!" },
	);
	assert.equal(first.firstToken, true);

	const earlyLive = tracker.liveSnapshot();
	assert.equal(earlyLive?.phase, "streaming");
	assert.equal(earlyLive?.ttftMs, 500);
	assert.equal(earlyLive?.decodeTps, undefined);

	clock.advance(500);
	const second = tracker.onMessageUpdate(
		{ role: "assistant", usage: { output: 25 } },
		{ type: "text_delta", delta: " more tokens arriving here" },
	);
	assert.equal(second.firstToken, false);

	const midLive = tracker.liveSnapshot();
	assert.equal(midLive?.phase, "streaming");
	assert.equal(midLive?.tokens, 25);
	assert.equal(midLive?.estimated, false);
	assert.equal(Math.round(midLive!.decodeTps!), 50);
	assert.equal(Math.round(midLive!.e2eTps!), 25);

	clock.advance(500);
	const sample = tracker.onMessageEnd({
		role: "assistant",
		provider: "openai",
		model: "gpt-test",
		usage: { output: 100, reasoning: 30 },
		stopReason: "stop",
		durationMs: 1500,
		timestamp: 12345,
	});

	assert.ok(sample);
	assert.equal(tracker.isActive(), false);
	assert.equal(sample.model, "openai/gpt-test");
	assert.equal(sample.outputTokens, 100);
	assert.equal(sample.reasoningTokens, 30);
	assert.equal(sample.totalDurationMs, 1500);
	assert.equal(sample.ttftMs, 500);
	assert.equal(sample.decodeDurationMs, 1000);
	assert.equal(Math.round(sample.decodeTps!), 100);
	assert.equal(Number(sample.e2eTps.toFixed(1)), 66.7);
	assert.equal(sample.estimated, false);
});

test("single-chunk response avoids inflated decode TPS", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onProviderRequest();
	clock.advance(400);
	tracker.onMessageStart({ role: "assistant", model: "fast-model" });
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "Complete reply in one chunk." });
	clock.advance(2);
	const sample = tracker.onMessageEnd({
		role: "assistant",
		model: "fast-model",
		usage: { output: 20 },
		stopReason: "stop",
		durationMs: 402,
	});

	assert.ok(sample);
	assert.equal(sample.ttftMs, 400);
	assert.equal(sample.decodeDurationMs, undefined);
	assert.equal(sample.decodeTps, undefined);
	assert.equal(Number(sample.e2eTps.toFixed(1)), 49.8);
});

test("provider retry resets request start time", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onProviderRequest();
	clock.advance(2000);
	tracker.onProviderRequest();
	clock.advance(200);
	tracker.onMessageStart({ role: "assistant", model: "retry-model" });
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "part1" });
	clock.advance(300);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "part2" });
	const sample = tracker.onMessageEnd({
		role: "assistant",
		model: "retry-model",
		usage: { output: 50 },
		stopReason: "stop",
	});

	assert.ok(sample);
	assert.equal(sample.totalDurationMs, 500);
	assert.equal(sample.ttftMs, 200);
	assert.equal(sample.decodeDurationMs, 300);
});

test("error with zero output is skipped while aborted with tokens is recorded", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onProviderRequest();
	clock.advance(500);
	const failed = tracker.onMessageEnd({
		role: "assistant",
		model: "m",
		usage: { output: 0 },
		stopReason: "error",
		durationMs: 500,
	});
	assert.equal(failed, undefined);
	assert.equal(tracker.summary(), undefined);

	tracker.onProviderRequest();
	clock.advance(100);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "thinking_delta", delta: "step 1 " });
	clock.advance(400);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "thinking_delta", delta: "step 2" });
	const aborted = tracker.onMessageEnd({
		role: "assistant",
		model: "m",
		usage: { output: 20 },
		stopReason: "aborted",
		durationMs: 500,
	});
	assert.ok(aborted);
	assert.equal(aborted.stopReason, "aborted");
	assert.equal(tracker.samples().length, 1);
});

test("falls back to estimated tokens when provider omits usage output", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onProviderRequest();
	clock.advance(100);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "12345678" });
	clock.advance(400);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "12345678" });
	const sample = tracker.onMessageEnd({
		role: "assistant",
		model: "custom-endpoint",
		usage: { output: 0 },
		stopReason: "stop",
		durationMs: 500,
	});

	assert.ok(sample);
	assert.equal(sample.estimated, true);
	assert.equal(sample.outputTokens, 4);
	assert.equal(sample.e2eTps, 8);
});

test("weighted session summary and model grouping across turns and history hydration", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.hydrateFromEntries([
		{ type: "message", message: { role: "user" } },
		{
			type: "message",
			message: {
				role: "assistant",
				provider: "p1",
				model: "m1",
				usage: { output: 100 },
				durationMs: 1000,
				stopReason: "stop",
				timestamp: 1,
			},
		},
		{
			type: "message",
			message: {
				role: "assistant",
				provider: "p1",
				model: "m1",
				usage: { output: 0 },
				durationMs: 500,
				stopReason: "error",
				timestamp: 2,
			},
		},
		{
			type: "message",
			message: {
				role: "assistant",
				provider: "p2",
				model: "m2",
				usage: { output: 200, reasoning: 50 },
				durationMs: 4000,
				stopReason: "stop",
				timestamp: 3,
			},
		},
	]);

	const summary = tracker.summary();
	assert.ok(summary);
	assert.equal(summary.turns, 2);
	assert.equal(summary.outputTokens, 300);
	assert.equal(summary.reasoningTokens, 50);
	assert.equal(summary.totalDurationMs, 5000);
	assert.equal(summary.avgE2eTps, 60);
	assert.equal(summary.avgDecodeTps, undefined);
	assert.equal(summary.minTps, 50);
	assert.equal(summary.maxTps, 100);
	assert.equal(summary.models.length, 2);
	assert.equal(summary.models[0]?.model, "p1/m1");
	assert.equal(summary.models[0]?.e2eTps, 100);
	assert.equal(summary.models[1]?.model, "p2/m2");
	assert.equal(summary.models[1]?.e2eTps, 50);

	tracker.reset();
	assert.equal(tracker.summary(), undefined);
	assert.equal(tracker.samples().length, 0);
});

test("compensates decode duration when message_end is delayed by earlier handlers", () => {
	const clock = fakeClock(0);
	const tracker = new TokenSpeedTracker(clock.now);

	tracker.onProviderRequest();
	clock.advance(100);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "chunk1 " });
	clock.advance(500);
	tracker.onMessageUpdate({ role: "assistant" }, { type: "text_delta", delta: "chunk2" });
	clock.advance(510);
	const sample = tracker.onMessageEnd({
		role: "assistant",
		model: "lag-model",
		usage: { output: 50 },
		stopReason: "stop",
		durationMs: 610,
	});

	assert.ok(sample);
	assert.equal(sample.totalDurationMs, 610);
	assert.equal(sample.ttftMs, 100);
	assert.equal(sample.decodeDurationMs, 510);
});
