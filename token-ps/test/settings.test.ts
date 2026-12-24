import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadTpsSettings, updateTpsSettings } from "../extensions/token-ps/settings.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "token-ps-"));

test("missing settings file defaults to empty settings", () => {
	assert.deepEqual(loadTpsSettings(join(tmp(), "nope.json")), {});
});

test("enabled and metric round-trip and unknown keys stay", () => {
	const file = join(tmp(), "nested", "token-ps.json");
	updateTpsSettings(file, { enabled: false, metric: "e2e" });
	assert.deepEqual(loadTpsSettings(file), { enabled: false, metric: "e2e" });

	writeFileSync(file, JSON.stringify({ enabled: false, metric: "e2e", future: 42 }));
	updateTpsSettings(file, { metric: "decode" });
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
		enabled: false,
		metric: "decode",
		future: 42,
	});
});

test("invalid JSON, enabled, or metric is reported against the file", () => {
	const dir = tmp();
	const bad = join(dir, "bad.json");
	writeFileSync(bad, "{ not json");
	assert.throws(() => loadTpsSettings(bad), (err: Error) => err.message.includes(bad));

	const badEnabled = join(dir, "bad-enabled.json");
	writeFileSync(badEnabled, JSON.stringify({ enabled: "yes" }));
	assert.throws(() => loadTpsSettings(badEnabled), /enabled.*boolean/);

	const badMetric = join(dir, "bad-metric.json");
	writeFileSync(badMetric, JSON.stringify({ metric: "fast" }));
	assert.throws(() => loadTpsSettings(badMetric), /metric.*both.*decode.*e2e/);
	assert.throws(() => updateTpsSettings(badMetric, { enabled: true }), /metric.*both.*decode.*e2e/);
});
