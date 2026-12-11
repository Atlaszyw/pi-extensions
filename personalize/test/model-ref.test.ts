import assert from "node:assert/strict";
import { test } from "node:test";

import {
	collectPreviousFileLists,
	formatModelRef,
	parseModelRef,
	resolveModelSpec,
	supportedThinkingLevels,
} from "../extensions/personalize/model-ref.ts";

test("parseModelRef: provider/model", () => {
	assert.deepEqual(parseModelRef("deepseek/deepseek-flash"), {
		provider: "deepseek",
		modelId: "deepseek-flash",
		thinkingLevel: undefined,
	});
});

test("parseModelRef: model id keeps later slashes", () => {
	assert.deepEqual(parseModelRef("openrouter/anthropic/claude-x"), {
		provider: "openrouter",
		modelId: "anthropic/claude-x",
		thinkingLevel: undefined,
	});
});

test("parseModelRef: known thinking suffix is split off", () => {
	assert.deepEqual(parseModelRef("deepseek/deepseek-v4-pro:high"), {
		provider: "deepseek",
		modelId: "deepseek-v4-pro",
		thinkingLevel: "high",
	});
});

test("parseModelRef: unknown colon suffix stays in the model id", () => {
	assert.deepEqual(parseModelRef("ollama/llama3:8b"), {
		provider: "ollama",
		modelId: "llama3:8b",
		thinkingLevel: undefined,
	});
});

test("parseModelRef: trims whitespace", () => {
	assert.equal(parseModelRef("  a/b  ").modelId, "b");
});

test("parseModelRef: rejects malformed input", () => {
	for (const bad of ["", "deepseek", "/model", "provider/", "provider/:high"]) {
		assert.throws(() => parseModelRef(bad), /provider\/model/, `should reject ${JSON.stringify(bad)}`);
	}
});

test("formatModelRef round-trips", () => {
	for (const spec of ["a/b", "a/b/c", "a/b:high", "ollama/llama3:8b"]) {
		assert.equal(formatModelRef(parseModelRef(spec)), spec);
	}
});

test("resolveModelSpec: flag beats env beats config", () => {
	assert.deepEqual(resolveModelSpec({ flag: "f/m", env: "e/m", config: "c/m" }), { spec: "f/m", source: "flag" });
	assert.deepEqual(resolveModelSpec({ env: "e/m", config: "c/m" }), { spec: "e/m", source: "env" });
	assert.deepEqual(resolveModelSpec({ config: "c/m" }), { spec: "c/m", source: "config" });
	assert.deepEqual(resolveModelSpec({}), { spec: undefined, source: "default" });
});

test("resolveModelSpec: blank and non-string values are ignored", () => {
	assert.deepEqual(resolveModelSpec({ flag: "  ", env: "", config: "c/m" }), { spec: "c/m", source: "config" });
	assert.deepEqual(resolveModelSpec({ flag: true as unknown as string, config: "c/m" }), {
		spec: "c/m",
		source: "config",
	});
});

test("supportedThinkingLevels: non-reasoning model only allows off", () => {
	assert.deepEqual(supportedThinkingLevels({ reasoning: false }), ["off"]);
});

test("supportedThinkingLevels: default map offers off..high, not xhigh/max", () => {
	assert.deepEqual(supportedThinkingLevels({ reasoning: true }), ["off", "minimal", "low", "medium", "high"]);
});

test("supportedThinkingLevels: null hides a level, strings opt in to xhigh/max", () => {
	const map = { minimal: null, low: "low", medium: null, high: "high", max: "max" };
	assert.deepEqual(supportedThinkingLevels({ reasoning: true, thinkingLevelMap: map }), ["off", "low", "high", "max"]);
});

test("collectPreviousFileLists: reads lists from the latest hook compaction", () => {
	const entries = [
		{ type: "message" },
		{ type: "compaction", fromHook: true, details: { readFiles: ["old.ts"], modifiedFiles: [] } },
		{ type: "message" },
		{ type: "compaction", fromHook: true, details: { readFiles: ["a.ts"], modifiedFiles: ["b.ts"] } },
		{ type: "message" },
	];
	assert.deepEqual(collectPreviousFileLists(entries), { readFiles: ["a.ts"], modifiedFiles: ["b.ts"] });
});

test("collectPreviousFileLists: ignores pi-generated compactions (pi already carries those)", () => {
	const entries = [{ type: "compaction", fromHook: false, details: { readFiles: ["a.ts"], modifiedFiles: [] } }];
	assert.deepEqual(collectPreviousFileLists(entries), { readFiles: [], modifiedFiles: [] });
});

test("collectPreviousFileLists: tolerates missing or malformed details", () => {
	assert.deepEqual(collectPreviousFileLists([]), { readFiles: [], modifiedFiles: [] });
	assert.deepEqual(collectPreviousFileLists([{ type: "compaction", fromHook: true }]), {
		readFiles: [],
		modifiedFiles: [],
	});
	assert.deepEqual(
		collectPreviousFileLists([{ type: "compaction", fromHook: true, details: { readFiles: "x", modifiedFiles: [1, "m.ts"] } }]),
		{ readFiles: [], modifiedFiles: ["m.ts"] },
	);
});
