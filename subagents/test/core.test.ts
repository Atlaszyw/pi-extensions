import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	type AgentDef,
	agentDirsOfPackage,
	appendSystemFileFor,
	applyEvent,
	capText,
	childArgs,
	childTrust,
	discoverAgents,
	emptyProgress,
	findSessionFile,
	hasBinary,
	LineSplitter,
	nextRunId,
	packageRootsFromSettings,
	parseAgent,
	projectConfigDir,
	resolvePackageRoot,
	Semaphore,
	shellCommand,
	toBool,
	toList,
} from "../extensions/subagents/core.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Enough YAML for these tests: `key: value`, [a, b], true/false. */
function parse(text: string) {
	const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	if (!m) return { frontmatter: {}, body: text };
	const frontmatter: Record<string, unknown> = {};
	for (const line of m[1].split("\n")) {
		const kv = line.match(/^(\w+):\s*(.*)$/);
		if (!kv) continue;
		const v = kv[2].trim();
		frontmatter[kv[1]] =
			v === "true" ? true : v === "false" ? false : v.startsWith("[") ? v.slice(1, -1).split(",").map((x) => x.trim()) : v;
	}
	return { frontmatter, body: m[2] };
}

const agentText = (name: string, extra = "", body = `You are ${name}.`) =>
	`---\nname: ${name}\ndescription: the ${name} agent\n${extra}---\n${body}\n`;

function tmp(): string {
	return mkdtempSync(join(tmpdir(), "subagents-test-"));
}

test("frontmatter values", () => {
	assert.deepEqual(toList("read, grep ,find"), ["read", "grep", "find"]);
	assert.deepEqual(toList(["a", " b ", 3, ""]), ["a", "b"]);
	assert.deepEqual(toList(undefined), []);
	assert.equal(toBool("false", true), false);
	assert.equal(toBool(true, false), true);
	assert.equal(toBool("maybe", true), true);
});

test("parseAgent reads every field and its defaults", () => {
	const a = parseAgent(
		agentText("x", "tools: read, bash\nskills: s1, s2\ninheritSkills: false\nsystemPromptMode: replace\nallowNestedSubagents: true\nmodel: p/m\nthinking: high\n"),
		"/a/x.md",
		"package",
		parse,
	) as AgentDef;
	assert.equal(typeof a, "object");
	assert.deepEqual(a.tools, ["read", "bash"]);
	assert.deepEqual(a.skills, ["s1", "s2"]);
	assert.equal(a.inheritSkills, false);
	assert.equal(a.systemPromptMode, "replace");
	assert.equal(a.allowNested, true);
	assert.equal(a.model, "p/m");
	assert.equal(a.thinking, "high");
	assert.equal(a.prompt.trim(), "You are x.");

	const d = parseAgent(agentText("y"), "/a/y.md", "user", parse) as AgentDef;
	assert.equal(d.tools, undefined);
	assert.equal(d.inheritSkills, true);
	assert.equal(d.systemPromptMode, "append");
	assert.equal(d.allowNested, false);

	assert.match(parseAgent("---\nname: z\n---\nbody", "/a/z.md", "user", parse) as string, /needs name and description/);
	assert.match(parseAgent(agentText("bad name"), "/a/b.md", "user", parse) as string, /bad agent name/);
});

test("package sources resolve like pi installs them", () => {
	const base = "/home/u/.pi/agent";
	assert.equal(resolvePackageRoot("../../Projects/pe/dv-vp", base, "/home/u"), "/home/u/Projects/pe/dv-vp");
	assert.equal(resolvePackageRoot("~/x", base, "/home/u"), "/home/u/x");
	assert.equal(resolvePackageRoot("/abs/p", base), "/abs/p");
	assert.equal(resolvePackageRoot("file:./p", base), "/home/u/.pi/agent/p");
	assert.equal(resolvePackageRoot("git:github.com/a/b", base), "/home/u/.pi/agent/git/github.com/a/b");
	assert.equal(resolvePackageRoot("git:github.com/a/b@v1.2", base), "/home/u/.pi/agent/git/github.com/a/b");
	assert.equal(resolvePackageRoot("https://github.com/a/b.git", base), "/home/u/.pi/agent/git/github.com/a/b");
	assert.equal(resolvePackageRoot("git:git@github.com:a/b", base), "/home/u/.pi/agent/git/github.com/a/b");
	assert.equal(resolvePackageRoot("npm:@s/pkg@1.0.0", base), "/home/u/.pi/agent/npm/node_modules/@s/pkg");
	assert.equal(resolvePackageRoot("npm:pkg", base), "/home/u/.pi/agent/npm/node_modules/pkg");
	assert.equal(resolvePackageRoot("pe/dv-vp", base), "/home/u/.pi/agent/pe/dv-vp", "a bare relative path is local, as in pi");
	assert.equal(resolvePackageRoot("github:a/b", base), undefined);
});

test("settings packages and package manifests", () => {
	const dir = tmp();
	try {
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages: ["./a", { source: "/abs/b" }, 7] }));
		assert.deepEqual(packageRootsFromSettings(join(dir, "settings.json")), [join(dir, "a"), "/abs/b"]);
		assert.deepEqual(packageRootsFromSettings(join(dir, "missing.json")), []);

		mkdirSync(join(dir, "p"));
		writeFileSync(join(dir, "p", "package.json"), JSON.stringify({ "pi-subagents": { agents: ["./agents"] }, pi: { subagents: { agents: "./more" } } }));
		assert.deepEqual(agentDirsOfPackage(join(dir, "p")), [join(dir, "p", "agents"), join(dir, "p", "more")]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("discovery: package < user < project; project agents only when allowed", () => {
	const dir = tmp();
	try {
		const agentDir = join(dir, "agent");
		const pkg = join(dir, "pkg");
		const project = join(dir, "proj");
		mkdirSync(join(agentDir, "agents"), { recursive: true });
		mkdirSync(join(pkg, "agents"), { recursive: true });
		mkdirSync(join(project, ".pi", "agents"), { recursive: true });
		mkdirSync(join(project, "sub"));
		const projPkg = join(dir, "projpkg");
		mkdirSync(join(projPkg, "agents"), { recursive: true });
		writeFileSync(join(projPkg, "package.json"), JSON.stringify({ "pi-subagents": { agents: ["./agents"] } }));
		writeFileSync(join(projPkg, "agents", "shared.md"), agentText("shared", "", "from project package"));
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ packages: [projPkg] }));
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ "pi-subagents": { agents: ["./agents"] } }));
		writeFileSync(join(pkg, "agents", "shared.md"), agentText("shared", "", "from package"));
		writeFileSync(join(pkg, "agents", "only-pkg.md"), agentText("only-pkg"));
		writeFileSync(join(pkg, "agents", "broken.md"), "no frontmatter");
		writeFileSync(join(agentDir, "agents", "shared.md"), agentText("shared", "", "from user"));
		writeFileSync(join(project, ".pi", "agents", "shared.md"), agentText("shared", "", "from project"));
		writeFileSync(join(project, ".pi", "agents", "dup1.md"), agentText("dup"));
		writeFileSync(join(project, ".pi", "agents", "dup2.md"), agentText("dup"));

		const untrusted = discoverAgents({ agentDir, cwd: project, projectTrusted: false, projectAgents: true, parse });
		assert.equal(untrusted.agents.get("shared")?.prompt.trim(), "from user");
		assert.equal(untrusted.agents.get("shared")?.source, "user");
		assert.ok(untrusted.agents.has("only-pkg"));
		assert.ok(!untrusted.agents.has("dup"));
		assert.ok(untrusted.problems.some((p) => p.includes("broken.md")));
		assert.equal(untrusted.withheldProjectAgents, join(project, ".pi", "agents"));

		// pi trusts the folder, but its own agents wait for an explicit decision.
		const noAgents = discoverAgents({ agentDir, cwd: project, projectTrusted: true, projectAgents: false, parse });
		assert.equal(noAgents.agents.get("shared")?.prompt.trim(), "from user", "the user's agent beats the project package's");
		assert.ok(!noAgents.agents.has("dup"));
		assert.equal(noAgents.withheldProjectAgents, join(project, ".pi", "agents"));

		const trusted = discoverAgents({ agentDir, cwd: project, projectTrusted: true, projectAgents: true, parse });
		assert.equal(trusted.agents.get("shared")?.prompt.trim(), "from project");
		assert.equal(trusted.agents.get("dup")?.file, join(project, ".pi", "agents", "dup1.md"));
		assert.ok(trusted.problems.some((p) => p.includes("defined twice")));
		assert.equal(trusted.withheldProjectAgents, undefined);

		// pi reads only <cwd>/.pi: a subdirectory of the project has no project agents.
		const sub = discoverAgents({ agentDir, cwd: join(project, "sub"), projectTrusted: true, projectAgents: true, parse });
		assert.equal(sub.agents.get("shared")?.prompt.trim(), "from user");

		// The project's packages come after the user's: same-name agents of the project win.
		rmSync(join(agentDir, "agents", "shared.md"));
		rmSync(join(project, ".pi", "agents", "shared.md"));
		const pkgs = discoverAgents({ agentDir, cwd: project, projectTrusted: true, projectAgents: true, parse });
		assert.equal(pkgs.agents.get("shared")?.prompt.trim(), "from project package");

		// Packages pi reports from loaded resources count too.
		writeFileSync(join(agentDir, "settings.json"), "{}");
		assert.ok(!discoverAgents({ agentDir, cwd: dir, projectTrusted: false, projectAgents: false, parse }).agents.has("only-pkg"));
		assert.ok(
			discoverAgents({ agentDir, cwd: dir, projectTrusted: false, projectAgents: false, parse, extraPackageRoots: [pkg] }).agents.has("only-pkg"),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("project config dir: only <cwd>/.pi, never ~/.pi", () => {
	const dir = tmp();
	try {
		mkdirSync(join(dir, ".pi"));
		mkdirSync(join(dir, "proj", "deep"), { recursive: true });
		assert.equal(projectConfigDir(dir, dir), undefined, "~/.pi is pi's home");
		assert.equal(projectConfigDir(dir, "/nowhere"), join(dir, ".pi"));
		assert.equal(projectConfigDir(join(dir, "proj", "deep"), "/nowhere"), undefined, "no walking up");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("child trust, APPEND_SYSTEM.md, helper binaries", () => {
	assert.equal(childTrust(true, "/p", "/p/"), "approve");
	assert.equal(childTrust(true, "/p", "/other/clone"), "default", "--approve would trust a folder nobody looked at");
	assert.equal(childTrust(false, "/p", "/p"), "no-approve");
	const dir = tmp();
	try {
		const agentDir = join(dir, "agent");
		const cwd = join(dir, "proj");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		mkdirSync(join(agentDir, "bin"), { recursive: true });
		assert.equal(appendSystemFileFor(cwd, agentDir, true), undefined);
		writeFileSync(join(agentDir, "APPEND_SYSTEM.md"), "user rules");
		assert.equal(appendSystemFileFor(cwd, agentDir, true), join(agentDir, "APPEND_SYSTEM.md"));
		writeFileSync(join(cwd, ".pi", "APPEND_SYSTEM.md"), "project rules");
		assert.equal(appendSystemFileFor(cwd, agentDir, true), join(cwd, ".pi", "APPEND_SYSTEM.md"));
		assert.equal(appendSystemFileFor(cwd, agentDir, false), join(agentDir, "APPEND_SYSTEM.md"));

		assert.equal(hasBinary(["rg"], agentDir, ""), false);
		writeFileSync(join(agentDir, "bin", "rg"), "");
		assert.equal(hasBinary(["rg"], agentDir, ""), true, "pi's own bin dir");
		mkdirSync(join(dir, "path"));
		writeFileSync(join(dir, "path", "fdfind"), "");
		assert.equal(hasBinary(["fd", "fdfind"], agentDir, `/nonexistent:${join(dir, "path")}`), true, "on PATH, under another name");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the DV agents of this repository load, and every skill they name exists", () => {
	const dir = tmp();
	try {
		const packages = ["dv-rampup", "dv-vp", "dv-debug"].map((p) => join(REPO, p));
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages }));
		const { agents, problems } = discoverAgents({ agentDir: dir, cwd: dir, projectTrusted: false, parse });
		assert.deepEqual(problems, []);
		const expected = ["dv-rampup", "dv-vp"].flatMap((p) => readdirSync(join(REPO, p, "agents")).filter((f) => f.endsWith(".md")));
		assert.equal(agents.size, expected.length);
		const skills = new Set(packages.flatMap((p) => {
			try {
				return readdirSync(join(p, "skills"));
			} catch {
				return [];
			}
		}));
		for (const a of agents.values()) {
			assert.equal(a.inheritSkills, false, a.name);
			assert.ok(a.tools?.length, a.name);
			for (const s of a.skills) assert.ok(skills.has(s), `${a.name} names a skill that does not exist: ${s}`);
			const text = readFileSync(a.file, "utf8");
			if (/allowNestedSubagents:\s*true/.test(text)) assert.equal(a.allowNested, true, a.name);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const agent = (over: Partial<AgentDef> = {}): AgentDef => ({
	name: "w",
	description: "d",
	tools: ["read", "bash"],
	skills: [],
	inheritSkills: true,
	systemPromptMode: "append",
	allowNested: false,
	prompt: "be w",
	source: "package",
	file: "/a/w.md",
	...over,
});

const base = {
	task: "-do it",
	skillFiles: [],
	sessionDir: "/s",
	trust: "approve" as const,
	offline: true,
	nested: false,
	toolName: "subagent",
};
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test("childArgs: tools, MCP, nesting", () => {
	let a = childArgs({ ...base, agent: agent(), promptFile: "/p.md", inheritModel: "mock/main", inheritThinking: "high", sessionName: "w: x" });
	assert.deepEqual(a.slice(0, 4), ["--mode", "json", "-p", "--offline"]);
	assert.ok(!childArgs({ ...base, agent: agent(), offline: false }).includes("--offline"));
	assert.equal(after(a, "--model"), "mock/main");
	assert.equal(after(a, "--thinking"), "high");
	assert.equal(after(a, "--tools"), "read,bash");
	assert.ok(a.includes("--no-mcp"));
	assert.equal(after(a, "--append-system-prompt"), "/p.md");
	assert.equal(after(a, "--name"), "w: x");
	assert.ok(a.includes("--approve"));
	assert.deepEqual(a.slice(-2), ["--", "-do it"], "a task starting with - is not an option");
	assert.ok(!a.includes("--no-skills"));
	assert.equal(after(a, "--exclude-tools"), "subagent");

	a = childArgs({ ...base, agent: agent({ tools: ["read", "subagent", "mcp__srv__q"] }), nested: true });
	assert.equal(after(a, "--tools"), "read,mcp__srv__q,subagent");
	assert.ok(!a.includes("--no-mcp"), "an MCP tool in the list keeps MCP");
	assert.ok(!a.includes("--exclude-tools"));
	a = childArgs({ ...base, agent: agent({ tools: ["read", "mcp__*"] }) });
	assert.ok(!a.includes("--no-mcp"), "a pattern may name MCP tools");

	a = childArgs({ ...base, agent: agent({ tools: undefined }) });
	assert.equal(after(a, "--exclude-tools"), "subagent");
	assert.ok(!a.includes("--tools"));
	a = childArgs({ ...base, agent: agent({ tools: undefined }), nested: true });
	assert.ok(!a.includes("--exclude-tools"));

	// +name/-name entries change pi's defaults; they cannot be mixed with plain names.
	a = childArgs({ ...base, agent: agent({ tools: ["-write", "-edit", "+subagent"] }) });
	assert.equal(after(a, "--tools"), "-write,-edit");
	assert.equal(after(a, "--exclude-tools"), "subagent", "no nesting unless allowed");
	assert.ok(!a.includes("--no-mcp"));
	a = childArgs({ ...base, agent: agent({ tools: ["-write"] }), nested: true });
	assert.equal(after(a, "--tools"), "-write,+subagent");
	assert.ok(!a.includes("--exclude-tools"));
});

test("childArgs: model, skills, prompt mode, resume, trust", () => {
	let a = childArgs({ ...base, agent: agent({ model: "deepseek/x" }), inheritModel: "mock/main", inheritThinking: "high" });
	assert.equal(after(a, "--model"), "deepseek/x");
	assert.ok(!a.includes("--thinking"), "an agent's own model does not take the session's thinking level");
	a = childArgs({ ...base, agent: agent({ model: "deepseek/x", thinking: "low" }) });
	assert.equal(after(a, "--thinking"), "low");

	a = childArgs({ ...base, agent: agent({ inheritSkills: false, skills: ["s1"] }), skillFiles: ["/k/s1/SKILL.md"] });
	assert.ok(a.includes("--no-skills"));
	assert.equal(after(a, "--skill"), "/k/s1/SKILL.md");

	a = childArgs({ ...base, agent: agent({ systemPromptMode: "replace" }), promptFile: "/p.md", appendSystemFile: "/A.md" });
	assert.equal(after(a, "--system-prompt"), "be w");
	assert.ok(!a.includes("--append-system-prompt"), "pi finds APPEND_SYSTEM.md itself");

	// --append-system-prompt turns off pi's own APPEND_SYSTEM.md, so it is passed first.
	a = childArgs({ ...base, agent: agent(), promptFile: "/p.md", appendSystemFile: "/A.md" });
	assert.deepEqual(a.filter((_, i) => a[i - 1] === "--append-system-prompt"), ["/A.md", "/p.md"]);
	a = childArgs({ ...base, agent: agent({ prompt: " " }), promptFile: "/p.md", appendSystemFile: "/A.md" });
	assert.ok(!a.includes("--append-system-prompt"));

	a = childArgs({ ...base, agent: agent(), forkFrom: "/s/f.jsonl", sessionName: "n", trust: "no-approve" });
	assert.equal(after(a, "--fork"), "/s/f.jsonl");
	assert.ok(!a.includes("--session") && !a.includes("--name"));
	assert.ok(a.includes("--no-approve"));
	a = childArgs({ ...base, agent: agent(), trust: "default" });
	assert.ok(!a.includes("--approve") && !a.includes("--no-approve"));

	a = childArgs({ ...base, agent: agent(), task: "@docs/w.md do it" });
	assert.equal(a.at(-1), "Task: @docs/w.md do it", "pi would read @... as a file to attach");
});

test("applyEvent follows a child's JSON stream", () => {
	const p = emptyProgress();
	assert.equal(applyEvent(p, JSON.stringify({ type: "session", id: "abc" })), false);
	assert.equal(p.sessionId, "abc");
	applyEvent(p, "not json");
	applyEvent(p, JSON.stringify({ type: "message_end", message: { role: "user", content: "hi" } }));
	const usage = { input: 100, output: 20, cacheRead: 5, cacheWrite: 0, totalTokens: 125, cost: { total: 0.01 } };
	assert.ok(
		applyEvent(p, JSON.stringify({
			type: "message_end",
			message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "make  all" } }], usage, model: "m1", stopReason: "toolUse" },
		})),
	);
	applyEvent(p, JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done.\nAll good." }], usage, stopReason: "stop" } }));
	assert.deepEqual(p.activity, ["$ make all", "» Done. All good."]);
	assert.equal(p.finalText, "Done.\nAll good.");
	assert.equal(p.usage.turns, 2);
	assert.equal(p.usage.input, 200);
	assert.equal(p.usage.contextTokens, 125);
	assert.equal(p.model, "m1");
	assert.equal(p.stopReason, "stop");
	applyEvent(p, JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429" } }));
	assert.equal(p.stopReason, "error");
	assert.equal(p.errorMessage, "429");
	assert.equal(p.finalText, "Done.\nAll good.", "an empty message keeps the last answer");
});

test("LineSplitter joins chunks, and a huge line stays cheap", () => {
	const lines: string[] = [];
	const s = new LineSplitter((l) => lines.push(l));
	s.push("a\nb");
	s.push("c\n\nd");
	s.push("e");
	s.push("\nf\n");
	s.end();
	assert.deepEqual(lines, ["a", "bc", "", "de", "f"]);

	let big = 0;
	const t = new LineSplitter((l) => {
		big = l.length;
	});
	const chunk = "x".repeat(64 * 1024);
	const t0 = Date.now();
	for (let i = 0; i < 640; i++) t.push(chunk); // 40 MB in one line
	t.push("\n");
	assert.equal(big, 640 * chunk.length);
	assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
	const p = emptyProgress();
	assert.equal(applyEvent(p, `{"type":"agent_end","messages":[${"1,".repeat(10)}1]}`), false);
	assert.equal(applyEvent(p, '{"type":"session","id":"z"}'), false);
	assert.equal(p.sessionId, "z");
});

test("shellCommand quotes only what needs it", () => {
	assert.equal(shellCommand("/usr/bin/pi", ["--mode", "json", "-p"]), "/usr/bin/pi --mode json -p");
	assert.equal(shellCommand("pi", ["--", "it's a @file"]), `pi -- 'it'\\''s a @file'`);
	assert.equal(shellCommand("pi", ["--", ""]), "pi -- ''");
});

test("run ids, session files, capping", () => {
	assert.equal(nextRunId("w", []), "w-1");
	assert.equal(nextRunId("w", ["w-1", "w-3", "w-x", "ww-9"]), "w-4");
	const dir = tmp();
	try {
		writeFileSync(join(dir, "2026-01-01T00-00-00-000Z_abc-123.jsonl"), "");
		assert.equal(findSessionFile(dir, "abc-123"), join(dir, "2026-01-01T00-00-00-000Z_abc-123.jsonl"));
		assert.equal(findSessionFile(dir, "nope"), undefined);
		assert.equal(findSessionFile(join(dir, "missing"), "abc-123"), undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	assert.deepEqual(capText("short", 100), { text: "short", cut: false });
	const c = capText("é".repeat(100), 51);
	assert.equal(c.cut, true);
	assert.ok(Buffer.byteLength(c.text) <= 51);
	assert.ok(!c.text.includes("�"));
	assert.equal(capText(`${"x".repeat(90)}\n${"y".repeat(30)}`, 100).text, "x".repeat(90));
});

test("Semaphore limits holders and lets waiters abort", async () => {
	const s = new Semaphore(2);
	const r1 = await s.acquire();
	const r2 = await s.acquire();
	let third = false;
	const p3 = s.acquire().then((r) => {
		third = true;
		return r;
	});
	const ac = new AbortController();
	const p4 = s.acquire(ac.signal);
	await new Promise((ok) => setTimeout(ok, 10));
	assert.equal(third, false);
	ac.abort();
	await assert.rejects(p4, /aborted/);
	r1();
	r1(); // a second release is a no-op
	const r3 = await p3;
	assert.equal(third, true);
	assert.equal(s.busy, 2);
	r2();
	r3();
	assert.equal(s.busy, 0);
	await assert.rejects(s.acquire(AbortSignal.abort()), /aborted/);
});
