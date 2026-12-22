import assert from "node:assert/strict";
import { test } from "node:test";

import { shouldCompactEarly } from "../extensions/personalize/early-compaction-rules.ts";
import { buildEarlyPreparation } from "../extensions/personalize/early-compaction.ts";

test("shouldCompactEarly: starts once usage enters contextWindow - keepRecentTokens", () => {
	assert.equal(shouldCompactEarly(77_999, 128_000, 50_000), false);
	assert.equal(shouldCompactEarly(78_000, 128_000, 50_000), true);
	assert.equal(shouldCompactEarly(100_000, 128_000, 50_000), true);
	assert.equal(shouldCompactEarly(null, 128_000, 50_000), false);
	assert.equal(shouldCompactEarly(100_000, 0, 50_000), false);
	assert.equal(shouldCompactEarly(100_000, 128_000, 0), false);
});

function entry(id: string, role: string, text: string) {
	const content = role === "assistant" ? [{ type: "text", text }] : text;
	return { sourceEntry: { id, type: "message" }, messages: [{ role, content }] };
}

test("buildEarlyPreparation: keeps recent turns verbatim and splits a cut turn", () => {
	const entries = [
		entry("u1", "user", "first question about apples"),
		entry("a1", "assistant", "first answer about apples"),
		entry("u2", "user", "second question about pears"),
		entry("a2", "assistant", "second answer about pears"),
	];
	const preparation = buildEarlyPreparation(entries, entries.map((e) => e.sourceEntry), 1, 16_384);
	assert.ok(preparation);
	assert.equal(preparation.firstKeptEntryId, "a2");
	assert.equal(preparation.isSplitTurn, true);
	assert.deepEqual(
		preparation.messagesToSummarize.map((m) => m.content),
		["first question about apples", [{ type: "text", text: "first answer about apples" }]],
	);
	assert.deepEqual(
		preparation.turnPrefixMessages.map((m) => m.content),
		["second question about pears"],
	);
});

test("buildEarlyPreparation: nothing to summarize when everything fits the keep window", () => {
	const entries = [entry("u1", "user", "short"), entry("a1", "assistant", "short")];
	assert.equal(buildEarlyPreparation(entries, entries.map((e) => e.sourceEntry), 1_000_000, 16_384), undefined);
});

test("buildEarlyPreparation: skips right after a compaction entry and carries previous file lists", () => {
	const branch = [{ type: "compaction", details: { readFiles: ["src/a.ts"], modifiedFiles: ["src/b.ts"] } }];
	assert.equal(buildEarlyPreparation([], branch, 1, 16_384), undefined);

	const entries = [
		{ sourceEntry: { id: "c1", type: "compaction", summary: "old summary" }, messages: [{ role: "compactionSummary", summary: "old summary" }] },
		entry("u1", "user", "first question about apples"),
		entry("a1", "assistant", "first answer about apples"),
		entry("u2", "user", "second question about pears"),
		entry("a2", "assistant", "second answer about pears"),
	];
	const preparation = buildEarlyPreparation([...entries], [...branch, ...entries.slice(1).map((e) => e.sourceEntry)], 1, 16_384);
	assert.ok(preparation);
	assert.equal(preparation.previousSummary, "old summary");
	assert.ok(preparation.fileOps.read.has("src/a.ts"));
	assert.ok(preparation.fileOps.edited.has("src/b.ts"));
});
