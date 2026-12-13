import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadSettings, updateSettings } from "../extensions/personalize/settings.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "personalize-"));

test("loadSettings: missing file yields empty settings", () => {
	assert.deepEqual(loadSettings(join(tmp(), "nope.json")), {});
});

test("updateSettings + loadSettings round-trip, creating parent dirs", () => {
	const file = join(tmp(), "nested", "personalize.json");
	updateSettings(file, { compactionModel: "deepseek/deepseek-flash" });
	assert.deepEqual(loadSettings(file), { compactionModel: "deepseek/deepseek-flash" });
	assert.ok(readFileSync(file, "utf8").endsWith("\n"));
});

test("updateSettings: undefined removes a key; unknown keys, such as an old capsule, stay as they are", () => {
	const file = join(tmp(), "p.json");
	writeFileSync(file, JSON.stringify({ compactionModel: "a/b", capsule: { style: "block" }, future: 1 }));
	updateSettings(file, { compactionModel: undefined });
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { capsule: { style: "block" }, future: 1 });
});

test("loadSettings: an old capsule key is ignored, whatever it holds", () => {
	const file = join(tmp(), "p.json");
	writeFileSync(file, JSON.stringify({ capsule: "on" }));
	assert.deepEqual(loadSettings(file), {});
});

test("loadSettings: invalid JSON throws a message naming the file", () => {
	const file = join(tmp(), "bad.json");
	writeFileSync(file, "{ not json");
	assert.throws(() => loadSettings(file), (err: Error) => err.message.includes(file));
});

test("loadSettings: wrong types are rejected", () => {
	const dir = tmp();
	const cases: [unknown, RegExp][] = [
		[{ compactionModel: 42 }, /compactionModel/],
		[{ compactionModel: ["a/b"] }, /compactionModel/],
	];
	for (const [data, re] of cases) {
		const file = join(dir, "bad.json");
		writeFileSync(file, JSON.stringify(data));
		assert.throws(() => loadSettings(file), re);
	}
});

test("updateSettings: a malformed file is reported and left as it is", () => {
	const file = join(tmp(), "p.json");
	writeFileSync(file, JSON.stringify({ compactionModel: 42 }));
	assert.throws(() => updateSettings(file, {}), /compactionModel/);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { compactionModel: 42 });
});

test("legacy compaction-model.json is read until the first save folds it in and removes it", () => {
	const dir = tmp();
	const file = join(dir, "personalize.json");
	const legacy = join(dir, "compaction-model.json");
	writeFileSync(legacy, JSON.stringify({ model: "old/model:high" }));
	assert.deepEqual(loadSettings(file, legacy), { compactionModel: "old/model:high" });

	// Any save keeps the legacy model, in the new file.
	updateSettings(file, {}, legacy);
	assert.equal(existsSync(legacy), false);
	assert.deepEqual(loadSettings(file, legacy), { compactionModel: "old/model:high" });
});

test("legacy file: a reset in the new file is not undone by it", () => {
	const dir = tmp();
	const file = join(dir, "personalize.json");
	const legacy = join(dir, "compaction-model.json");
	writeFileSync(legacy, JSON.stringify({ model: "old/model" }));
	updateSettings(file, { compactionModel: undefined }, legacy);
	assert.deepEqual(loadSettings(file, legacy), {});
});

test("legacy file: the new file's model wins", () => {
	const dir = tmp();
	const file = join(dir, "personalize.json");
	const legacy = join(dir, "compaction-model.json");
	writeFileSync(file, JSON.stringify({ compactionModel: "new/model" }));
	writeFileSync(legacy, JSON.stringify({ model: "old/model" }));
	assert.deepEqual(loadSettings(file, legacy), { compactionModel: "new/model" });
});

test("a malformed legacy file is ignored and left in place", () => {
	const dir = tmp();
	const file = join(dir, "personalize.json");
	const legacy = join(dir, "compaction-model.json");
	writeFileSync(file, JSON.stringify({ compactionModel: "new/model" }));
	writeFileSync(legacy, "{ model: oops");
	assert.deepEqual(loadSettings(file, legacy), { compactionModel: "new/model" });
	updateSettings(file, { compactionModel: "other/model" }, legacy);
	assert.deepEqual(loadSettings(file, legacy), { compactionModel: "other/model" });
	assert.equal(existsSync(legacy), true);
});

test("comments: block or allow round-trips; anything else is refused", () => {
	const file = join(tmp(), "p.json");
	updateSettings(file, { comments: "allow" });
	assert.deepEqual(loadSettings(file), { comments: "allow" });
	writeFileSync(file, JSON.stringify({ comments: "maybe" }));
	assert.throws(() => loadSettings(file), /comments/);
});
