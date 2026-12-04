/** Unit tests of memory parsing and loading (plain node, no pi): node --test test/store.test.ts */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import {
	loadMemories,
	memoryRoots,
	parseMemory,
	projectKey,
	projectRoot,
	serializeMemory,
	type Memory,
	type Roots,
} from "../extensions/dv-memory/store.ts";

const root = mkdtempSync(join(tmpdir(), "dvm-store-"));
after(() => rmSync(root, { recursive: true, force: true }));

const SAMPLE = "---\nname: config-db-scope\ndescription: 作用域要精确\ncategory: tb\ntags: [uvm, config_db]\nsource: https://x\n---\n\n**规则**：a\n";

/** A memory file's text. */
const file = (name: string, category = "tb") => `---\nname: ${name}\ndescription: d-${name}\ncategory: ${category}\n---\n\nbody ${name}\n`;

function put(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function rootsIn(r: string): Roots {
	return { seed: join(r, "seed"), global: join(r, "global"), project: join(r, "project"), projectPath: r };
}

test("parseMemory reads frontmatter and body", () => {
	const m = parseMemory(SAMPLE, "/p/a.md", "seed");
	assert.equal(m.name, "config-db-scope");
	assert.equal(m.description, "作用域要精确");
	assert.equal(m.category, "tb");
	assert.deepEqual(m.tags, ["uvm", "config_db"]);
	assert.equal(m.source, "https://x");
	assert.equal(m.body, "**规则**：a");
	assert.equal(m.scope, "seed");
	assert.equal(m.path, "/p/a.md");
});

test("parseMemory tolerates CRLF and BOM", () => {
	const m = parseMemory("﻿" + SAMPLE.replace(/\n/g, "\r\n"), "/p/a.md", "seed");
	assert.equal(m.name, "config-db-scope");
	assert.deepEqual(m.tags, ["uvm", "config_db"]);
	assert.equal(m.source, "https://x");
	assert.equal(m.body, "**规则**：a");
});

test("parseMemory keeps later --- in the body", () => {
	const m = parseMemory("---\nname: x\ndescription: d\ncategory: tb\n---\n\na\n\n---\n\nb\n", "/p/x.md", "global");
	assert.equal(m.body, "a\n\n---\n\nb");
});

test("parseMemory rejects missing fields", () => {
	assert.throws(() => parseMemory("---\nname: x\ncategory: tb\n---\n\nb\n", "/p/x.md", "seed"), /description/);
	assert.throws(() => parseMemory("just text\n", "/p/x.md", "seed"));
});

test("parseMemory accepts a long description", () => {
	const long = "长".repeat(100);
	const m = parseMemory(`---\nname: x\ndescription: ${long}\ncategory: tb\n---\n\nb\n`, "/p/x.md", "global");
	assert.equal(m.description, long);
});

test("serializeMemory round-trips", () => {
	const m = { name: "x-y", description: "简述", category: "debug", tags: ["a", "b"], source: "s", body: "line1\n\n---\n\nline2" };
	const back = parseMemory(serializeMemory(m), "/p/x.md", "project");
	for (const k of ["name", "description", "category", "tags", "source", "body"] as const) assert.deepEqual(back[k], m[k]);
	const bare = serializeMemory({ ...m, tags: [], source: "" });
	assert.doesNotMatch(bare, /^tags:/m);
	assert.doesNotMatch(bare, /^source:/m);
});

test("loadMemories applies project > global > seed", () => {
	const roots = rootsIn(mkdtempSync(join(root, "load-")));
	put(join(roots.seed, "tb", "a.md"), file("a"));
	put(join(roots.seed, "tb", "b.md"), file("b"));
	put(join(roots.seed, "tb", "bad.md"), "no frontmatter");
	put(join(roots.global, "a.md"), file("a"));
	put(join(roots.project, "b.md"), file("b"));
	put(join(roots.project, "PROJECT"), roots.projectPath);
	const res = loadMemories(roots);
	assert.deepEqual(res.memories.map((m) => [m.name, m.scope]), [["a", "global"], ["b", "project"]]);
	assert.deepEqual(res.shadowed.map((m) => [m.name, m.scope]), [["a", "seed"], ["b", "seed"]]);
	assert.equal(res.errors.length, 1);
	assert.match(res.errors[0].path, /bad\.md$/);
});

test("loadMemories reports same-scope duplicates", () => {
	const roots = rootsIn(mkdtempSync(join(root, "dup-")));
	put(join(roots.seed, "tb", "x.md"), file("x", "tb"));
	put(join(roots.seed, "debug", "x.md"), file("x", "debug"));
	const res = loadMemories(roots);
	assert.equal(res.errors.length, 1);
	assert.match(res.errors[0].error, /x/);
	assert.equal(res.memories.length, 1);
	// sorted readdir: debug/ is read before tb/, so it is the one kept
	assert.equal(res.memories[0].category, "debug");
});

test("loadMemories tolerates missing dirs", () => {
	const res = loadMemories(rootsIn(join(root, "nothing")));
	assert.deepEqual(res, { memories: [], shadowed: [], errors: [] });
});

test("memories sorted by category order then name", () => {
	const roots = rootsIn(mkdtempSync(join(root, "sort-")));
	put(join(roots.global, "m1.md"), file("m1", "zzz"));
	put(join(roots.global, "m2.md"), file("m2", "process"));
	put(join(roots.global, "m3.md"), file("m3", "tb"));
	const cats = loadMemories(roots).memories.map((m: Memory) => m.category);
	assert.deepEqual(cats, ["tb", "process", "zzz"]);
});

test("projectRoot finds the git root", () => {
	const r = mkdtempSync(join(root, "git-"));
	mkdirSync(join(r, "repo", ".git"), { recursive: true });
	mkdirSync(join(r, "repo", "a", "b"), { recursive: true });
	assert.equal(projectRoot(join(r, "repo", "a", "b")), join(r, "repo"));
	mkdirSync(join(r, "wt", "sub"), { recursive: true });
	writeFileSync(join(r, "wt", ".git"), "gitdir: elsewhere\n");
	assert.equal(projectRoot(join(r, "wt", "sub")), join(r, "wt"));
	mkdirSync(join(r, "plain"), { recursive: true });
	assert.equal(projectRoot(join(r, "plain")), join(r, "plain"));
});

test("projectKey matches pi's session dir encoding", () => {
	assert.equal(projectKey("/home/main/Projects/boox"), "--home-main-Projects-boox--");
});

test("memoryRoots", () => {
	const r = mkdtempSync(join(root, "roots-"));
	mkdirSync(join(r, "repo", ".git"), { recursive: true });
	mkdirSync(join(r, "repo", "a"), { recursive: true });
	const got = memoryRoots({ seedDir: "/S", agentDir: "/A", cwd: join(r, "repo", "a") });
	assert.deepEqual(got, {
		seed: "/S",
		global: "/A/memory/global",
		project: "/A/memory/projects/" + projectKey(join(r, "repo")),
		projectPath: join(r, "repo"),
	});
});
