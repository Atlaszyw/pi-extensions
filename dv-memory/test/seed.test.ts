/** Validates the shipped seed memories: node --test test/seed.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { DESCRIPTION_MAX, findSensitive, loadMemories, renderIndex, SEED_CATEGORIES } from "../extensions/dv-memory/store.ts";

const seedDir = join(dirname(fileURLToPath(import.meta.url)), "..", "memory");
const tmp = mkdtempSync(join(tmpdir(), "dv-seed-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const roots = { seed: seedDir, global: join(tmp, "global"), project: join(tmp, "project"), projectPath: tmp };
const result = loadMemories(roots);

test("seeds load without errors", () => {
	assert.deepEqual(result.errors, []);
	assert.ok(result.memories.length > 0, "no seeds found");
});

test("every seed is well-formed", () => {
	for (const m of result.memories) {
		assert.equal(m.scope, "seed", m.name);
		assert.ok(m.source.trim(), `${m.name}: empty source`);
		assert.ok(SEED_CATEGORIES.includes(m.category), `${m.name}: bad category ${m.category}`);
		assert.equal(relative(seedDir, m.path).split(sep).join("/"), `${m.category}/${m.name}.md`, `${m.name}: wrong path`);
		assert.ok(m.description.length <= DESCRIPTION_MAX, `${m.name}: description ${m.description.length} chars`);
		assert.ok(!/[\r\n]/.test(m.description), `${m.name}: multi-line description`);
		for (const key of ["**规则**", "**原因**", "**怎么用**"]) assert.ok(m.body.includes(key), `${m.name}: missing ${key}`);
		assert.deepEqual(findSensitive(readFileSync(m.path, "utf8")), [], `${m.name}: sensitive data`);
	}
});

test("seed dir holds only .md files", () => {
	const walk = (dir: string) => {
		for (const e of readdirSync(dir)) {
			const p = join(dir, e);
			if (statSync(p).isDirectory()) walk(p);
			else assert.ok(e.endsWith(".md"), `unexpected file ${p}`);
		}
	};
	walk(seedDir);
});

// The default budget is 16000; seeds get at most 12000 of it, the rest is left for global and project memories.
test("seeds fit the 12000-char seed cap", () => {
	const full = renderIndex(result.memories, "tool", roots, Infinity).text.length;
	const r = renderIndex(result.memories, "tool", roots, 12000);
	assert.equal(r.level, 1, `level-1 seed index is ${full} chars, over the 12000 seed cap; rendered at level ${r.level}`);
});
