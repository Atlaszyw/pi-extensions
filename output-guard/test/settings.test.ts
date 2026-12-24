import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadGuardSettings, updateGuardSettings } from "../extensions/output-guard/settings.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "output-guard-"));

test("missing settings file defaults to empty settings", () => {
	assert.deepEqual(loadGuardSettings(join(tmp(), "nope.json")), {});
});

test("block and allow round-trip and unknown keys stay", () => {
	const file = join(tmp(), "nested", "output-guard.json");
	updateGuardSettings(file, { mode: "allow" });
	assert.deepEqual(loadGuardSettings(file), { mode: "allow" });
	writeFileSync(file, JSON.stringify({ mode: "block", future: true }));
	updateGuardSettings(file, { mode: "allow" });
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { mode: "allow", future: true });
});

test("invalid JSON or mode is reported against the file", () => {
	const dir = tmp();
	const bad = join(dir, "bad.json");
	writeFileSync(bad, "{ not json");
	assert.throws(() => loadGuardSettings(bad), (err: Error) => err.message.includes(bad));
	const invalid = join(dir, "invalid.json");
	writeFileSync(invalid, JSON.stringify({ mode: "maybe" }));
	assert.throws(() => loadGuardSettings(invalid), /mode.*block.*allow/);
	assert.throws(() => updateGuardSettings(invalid, { mode: "allow" }), /mode.*block.*allow/);
});
