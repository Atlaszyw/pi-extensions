/** Unit tests of memory parsing and loading (plain node, no pi): node --test test/store.test.ts */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";

import {
	deleteMemory,
	findSensitive,
	loadMemories,
	memoryRoots,
	normalizeName,
	parseMemory,
	projectKey,
	projectRoot,
	queryTokens,
	renderIndex,
	searchMemories,
	serializeMemory,
	writeMemory,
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

test("parseMemory strips only a clean pair of quotes", () => {
	const m = parseMemory(`---\nname: "x"\ndescription: "foo" 和 "bar"\ncategory: 'tb'\ntags: ["a", '"b"', c"d"]\nsource: "s"\n---\n\nb\n`, "/p/x.md", "global");
	assert.equal(m.name, "x");
	assert.equal(m.description, '"foo" 和 "bar"');
	assert.equal(m.category, "tb");
	assert.deepEqual(m.tags, ["a", '"b"', 'c"d"']);
	assert.equal(m.source, "s");
});

test("serializeMemory round-trips quoted values", () => {
	for (const v of ['"foo" 和 "bar"', '"foo"', "'foo'", "''", `"a" 'b'`, `'it's'`]) {
		const m = { name: "x", description: v, category: "tb", tags: [v, "plain"], source: v, body: "b" };
		const back = parseMemory(serializeMemory(m), "/p/x.md", "global");
		assert.deepEqual([back.description, back.tags, back.source], [v, [v, "plain"], v], v);
	}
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

test("loadMemories rejects a file not named <name>.md", () => {
	const roots = rootsIn(mkdtempSync(join(root, "fname-")));
	put(join(roots.seed, "tb", "s-file.md"), file("s-name"));
	put(join(roots.global, "a-notes.md"), file("zz-thing"));
	put(join(roots.project, "p-file.md"), file("p-name"));
	put(join(roots.project, "ok.md"), file("ok"));
	const res = loadMemories(roots);
	assert.deepEqual(res.memories.map((m) => m.name), ["ok"]);
	const errors = Object.fromEntries(res.errors.map((e) => [basename(e.path), e.error]));
	assert.deepEqual(Object.keys(errors).sort(), ["a-notes.md", "p-file.md", "s-file.md"]);
	assert.match(errors["a-notes.md"], /zz-thing\.md/);
});

test("write and delete agree with the index when a file is misnamed", () => {
	const roots = rootsIn(mkdtempSync(join(root, "misnamed-")));
	put(join(roots.global, "a-notes.md"), file("zz-thing"));
	assert.equal(deleteMemory(roots, "global", "zz-thing"), false);
	writeMemory(roots, "global", { ...input, name: "zz-thing" });
	const res = loadMemories(roots);
	assert.deepEqual(res.memories.map((m) => [m.name, basename(m.path)]), [["zz-thing", "zz-thing.md"]]);
	assert.deepEqual(res.errors.map((e) => basename(e.path)), ["a-notes.md"]);
	assert.equal(deleteMemory(roots, "global", "zz-thing"), true);
	assert.deepEqual(loadMemories(roots).memories, []);
	assert.ok(existsSync(join(roots.global, "a-notes.md")), "the misnamed file is left alone");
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

/** A memory for index tests. */
const mem = (name: string, scope: Memory["scope"], category = "tb", description = `d-${name}`): Memory => ({
	name,
	description,
	category,
	tags: [],
	source: "",
	body: "",
	scope,
	path: `/p/${name}.md`,
});

const indexRoots: Roots = { seed: "/S", global: "/G", project: "/P", projectPath: "/repo" };
const smallSet = [mem("s1", "seed"), mem("s2", "seed"), mem("g1", "global", "debug"), mem("p1", "project", "tool")];
const bigSet = [
	...Array.from({ length: 60 }, (_, i) => mem(`seed-${String(i).padStart(2, "0")}`, "seed", "tb", "述".repeat(50))),
	mem("g1", "global", "debug", "全局的"),
	mem("p1", "project", "tb", "项目的"),
];

test("renderIndex level 1 lists every entry", () => {
	const r = renderIndex(smallSet, "tool", indexRoots, 100000);
	assert.equal(r.level, 1);
	assert.match(r.text, /### TB 构造（tb）/);
	assert.match(r.text, /### tool（tool）/);
	assert.match(r.text, /^- s1：d-s1$/m);
	assert.match(r.text, /^- s2：d-s2$/m);
	assert.match(r.text, /^- g1〔全局〕：d-g1$/m);
	assert.match(r.text, /^- p1〔项目〕：d-p1$/m);
});

test("renderIndex via tool tells how to read", () => {
	const first = renderIndex(smallSet, "tool", indexRoots, 100000).text.split("\n\n")[0];
	assert.match(first, /memory 工具 read/);
	assert.match(first, /read/);
	assert.doesNotMatch(first, /\/S|\/G|\/P/);
});

test("renderIndex via read gives directories", () => {
	const text = renderIndex(smallSet, "read", indexRoots, 100000).text;
	assert.match(text, /相关的用 read 工具读全文/);
	assert.ok(text.includes("/S/<类别>/<名称>.md"));
	assert.ok(text.includes("/G/<名称>.md"));
	assert.ok(text.includes("/P/<名称>.md"));
});

test("renderIndex via read never mentions the memory tool", () => {
	for (const budget of [100000, 200]) {
		const text = renderIndex(bigSet, "read", indexRoots, budget).text;
		assert.doesNotMatch(text, /memory 工具/, `budget ${budget}`);
		assert.doesNotMatch(text, /memory search/, `budget ${budget}`);
	}
});

test("renderIndex degrades to names", () => {
	const full = renderIndex(bigSet, "tool", indexRoots, 1e9);
	assert.equal(full.level, 1);
	const r = renderIndex(bigSet, "tool", indexRoots, full.text.length - 1);
	assert.equal(r.level, 2);
	assert.ok(r.text.includes("### TB 构造（tb）"));
	assert.ok(r.text.includes("seed-00, seed-01, seed-02"));
	assert.ok(!r.text.includes("述"));
	assert.match(r.text, /^- g1〔全局〕：全局的$/m);
	assert.match(r.text, /^- p1〔项目〕：项目的$/m);
});

test("renderIndex degrades to counts", () => {
	const r = renderIndex(bigSet, "tool", indexRoots, 200);
	assert.equal(r.level, 3);
	assert.ok(r.text.includes("tb 60 条"));
	assert.ok(!r.text.includes("seed-00"));
	assert.match(r.text, /^- g1〔全局〕：全局的$/m);
	assert.match(r.text, /^- p1〔项目〕：项目的$/m);
	assert.ok(r.text.includes("memory search"));
	assert.ok(renderIndex(bigSet, "read", indexRoots, 200).text.includes("用 ls 浏览 /S/<类别>/ 。"));
});

test("queryTokens splits ascii and cjk", () => {
	assert.deepEqual(queryTokens("复位时清空 Scoreboard, config_db"), ["复位", "位时", "时清", "清空", "scoreboard", "config_db"]);
});

/** A memory with searchable body and tags. */
const sm = (name: string, o: Partial<Memory> = {}): Memory => ({ ...mem(name, "global"), description: "", ...o });

test("searchMemories ranks name > description/tags > body", () => {
	const ms = [sm("in-body", { body: "an objection here" }), sm("x-tags", { tags: ["objection"] }), sm("objection-name"), sm("none", { body: "nothing" })];
	const hits = searchMemories(ms, "objection");
	assert.deepEqual(hits.map((h) => [h.memory.name, h.score]), [["objection-name", 3], ["x-tags", 2], ["in-body", 1]]);
	assert.deepEqual(searchMemories([sm("d", { description: "Objection" })], "objection").map((h) => h.score), [2]);
});

test("searchMemories filters by category and limit", () => {
	const ms = [sm("a1", { category: "tb", body: "foo" }), sm("a2", { category: "tb", body: "foo" }), sm("b1", { category: "debug", body: "foo" })];
	const hits = searchMemories(ms, "foo", { category: "tb", limit: 1 });
	assert.equal(hits.length, 1);
	assert.equal(hits[0].memory.category, "tb");
});

test("searchMemories empty query lists all", () => {
	const ms = [...Array.from({ length: 12 }, (_, i) => sm(`z${String(i).padStart(2, "0")}`, { category: "process" })), sm("t", { category: "tb" })];
	const hits = searchMemories(ms, "");
	assert.equal(hits.length, 13);
	assert.ok(hits.every((h) => h.score === 0));
	assert.equal(hits[0].memory.name, "t");
});

test("normalizeName", () => {
	assert.equal(normalizeName("AXI Bridge_ID reset"), "axi-bridge-id-reset");
	assert.equal(normalizeName("--a--b--"), "a-b");
	assert.throws(() => normalizeName("复位经验"), /小写字母/);
	assert.throws(() => normalizeName("a".repeat(65)));
});

test("findSensitive hits values only", () => {
	for (const t of ["27000@lic-server", "10.0.3.17", "LM_LICENSE_FILE=5280@host", "setenv SNPSLMD_LICENSE_FILE /opt/x", "password: hunter2", "api_key=abc"]) {
		assert.ok(findSensitive(t).length > 0, t);
	}
	for (const t of ["设置 LM_LICENSE_FILE 环境变量", "seed 12345", "UVM 1.2", "email the designer"]) {
		assert.deepEqual(findSensitive(t), [], t);
	}
});

test("findSensitive knows full-width colons, 密码/口令 and LRM section numbers", () => {
	assert.deepEqual(findSensitive("密码：hunter2"), ["密码：hunter2"]);
	assert.deepEqual(findSensitive("登录 password：hunter2"), ["password：hunter2"]);
	assert.deepEqual(findSensitive("口令=abc"), ["口令=abc"]);
	assert.deepEqual(findSensitive("服务器 口令 : abc"), ["口令 : abc"]);
	for (const t of ["见 IEEE 1800-2017 §16.12.1.2", "LRM § 16.12.1.2 的 vacuous 规则", "密码学", "口令不要写进记忆"]) {
		assert.deepEqual(findSensitive(t), [], t);
	}
	assert.deepEqual(findSensitive("§16.12 之后 10.0.3.17"), ["10.0.3.17"]);
});

const input = { name: "my-note", description: "简述", category: "tb", body: "正文", tags: ["a", "b"], source: "s" };

test("writeMemory creates then overwrites", () => {
	const roots = rootsIn(mkdtempSync(join(root, "write-")));
	const r = writeMemory(roots, "project", input);
	assert.equal(r.created, true);
	assert.equal(r.name, "my-note");
	assert.equal(r.path, join(roots.project, "my-note.md"));
	assert.equal(readFileSync(join(roots.project, "PROJECT"), "utf8"), roots.projectPath);
	const m = loadMemories(roots).memories[0];
	for (const k of ["name", "description", "category", "tags", "source", "body"] as const) assert.deepEqual(m[k], input[k]);
	assert.equal(m.scope, "project");
	const again = writeMemory(roots, "project", { ...input, body: "新正文" });
	assert.equal(again.created, false);
	assert.equal(loadMemories(roots).memories[0].body, "新正文");
});

test("writeMemory rejects bad input", () => {
	const roots = rootsIn(mkdtempSync(join(root, "bad-")));
	const bad = (o: object, re: RegExp) => assert.throws(() => writeMemory(roots, "global", { ...input, ...o }), re);
	bad({ description: "长".repeat(61) }, /description/);
	bad({ description: "a\nb" }, /description/);
	bad({ body: "  " }, /body/);
	bad({ category: "" }, /category/);
	bad({ category: "a b" }, /category/);
	bad({ category: "t\nb" }, /category/);
	bad({ source: "a\nb" }, /source/);
	bad({ tags: ["a\nb"] }, /tags/);
	bad({ tags: ["a,b"] }, /tags/);
	bad({ tags: ["[a]"] }, /tags/);
	// quoted as a whole and holding the other quote: no frontmatter form reads back as written
	bad({ description: `"it's"` }, /description/);
	bad({ source: `'say "hi"'` }, /source/);
	bad({ tags: [`"it's"`] }, /tags/);
	assert.throws(() => writeMemory(roots, "global", { ...input, body: "license 27000@lic-server" }), /27000@lic-server/);
	assert.equal(existsSync(roots.global), false);
});

test("writeMemory trims and lowercases fields", () => {
	const roots = rootsIn(mkdtempSync(join(root, "trim-")));
	writeMemory(roots, "global", { ...input, description: "  简述 ", category: " TB ", tags: [" a ", ""], source: " s " });
	const m = loadMemories(roots).memories[0];
	assert.deepEqual([m.description, m.category, m.tags, m.source], ["简述", "tb", ["a"], "s"]);
});

test("writeMemory is atomic", () => {
	const roots = rootsIn(mkdtempSync(join(root, "atomic-")));
	for (let i = 0; i < 20; i++) writeMemory(roots, "project", { ...input, body: `v${i}` });
	assert.deepEqual(readdirSync(roots.project).sort(), ["PROJECT", "my-note.md"]);
});

test("writeMemory never touches seed", () => {
	const roots = rootsIn(mkdtempSync(join(root, "seedw-")));
	assert.throws(() => writeMemory(roots, "seed" as never, input), /global 或 project/);
	assert.equal(existsSync(roots.seed), false);
});

test("deleteMemory", () => {
	const roots = rootsIn(mkdtempSync(join(root, "del-")));
	const { path } = writeMemory(roots, "global", input);
	assert.equal(deleteMemory(roots, "global", "my-note"), true);
	assert.equal(existsSync(path), false);
	assert.equal(deleteMemory(roots, "global", "my-note"), false);
	assert.throws(() => deleteMemory(roots, "global", "../x"), /name/);
});
