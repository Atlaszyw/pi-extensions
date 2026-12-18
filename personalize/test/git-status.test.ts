import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	formatGitStatus,
	parsePorcelainV2,
	registerGitStatus,
} from "../extensions/personalize/git-status.ts";

const SAMPLE = [
	"# branch.oid 1234567890abcdef",
	"# branch.head main",
	"# branch.upstream origin/main",
	"# branch.ab +2 -1",
	"1 M. N... 100644 100644 100644 aaa bbb a.txt",
	"1 .M N... 100644 100644 100644 aaa bbb b.txt",
	"1 MM N... 100644 100644 100644 aaa bbb c.txt",
	"2 R. N... 100644 100644 100644 aaa bbb R100 d.txt\te.txt",
	"u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt",
	"? new.txt",
	"? other.txt",
].join("\n");

test("parsePorcelainV2 counts staged, unstaged, untracked, conflicted and ahead/behind", () => {
	const status = parsePorcelainV2(SAMPLE);
	assert.deepEqual(status, {
		branch: "main",
		initial: false,
		ahead: 2,
		behind: 1,
		staged: 3,
		unstaged: 2,
		untracked: 2,
		conflicted: 1,
	});
	assert.equal(formatGitStatus(status!), "git: main ↑2 ↓1 U1 S3 M2 ?2");
});

test("parsePorcelainV2: detached HEAD and a repo with no commits", () => {
	const detached = parsePorcelainV2("# branch.oid abcdef1234567890\n# branch.head (detached)\n");
	assert.equal(detached?.branch, "@abcdef1");
	assert.equal(formatGitStatus(detached!), "git: @abcdef1 ✓");

	const initial = parsePorcelainV2("# branch.oid (initial)\n# branch.head main\n");
	assert.equal(initial?.initial, true);
	assert.equal(formatGitStatus(initial!), "git: main (no commits) ✓");
});

test("parsePorcelainV2: output without branch headers means not a git repo", () => {
	assert.equal(parsePorcelainV2(""), undefined);
	assert.equal(parsePorcelainV2("fatal: not a git repository\n"), undefined);
});

test("registerGitStatus shows status inside a repo, updates on events, and clears outside one", async () => {
	const dir = mkdtempSync(join(tmpdir(), "git-status-"));
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	git("init", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "test");
	writeFileSync(join(dir, "a.txt"), "one\n");
	git("add", "a.txt");
	git("commit", "-m", "init");

	const handlers = new Map<string, ((event: any, ctx: any) => any)[]>();
	let latest: string | undefined;
	const pi = {
		on(name: string, fn: (event: any, ctx: any) => any) {
			handlers.set(name, [...(handlers.get(name) ?? []), fn]);
		},
		async exec(cmd: string, args: string[], opts: { cwd?: string }) {
			try {
				const stdout = execFileSync(cmd, args, { cwd: opts.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
				return { stdout, stderr: "", code: 0, killed: false, truncated: false };
			} catch (err: any) {
				return {
					stdout: err.stdout?.toString() ?? "",
					stderr: err.stderr?.toString() ?? "",
					code: err.status ?? 1,
					killed: false,
					truncated: false,
				};
			}
		},
	};
	const ctx = {
		cwd: dir,
		ui: {
			setStatus(key: string, text: string | undefined) {
				if (key === "git-status") latest = text;
			},
		},
	};
	const emit = async (name: string, event: any = {}) => {
		for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
	};

	registerGitStatus(pi as any);
	await emit("session_start");
	assert.equal(latest, "git: main ✓");

	writeFileSync(join(dir, "b.txt"), "new\n");
	await emit("tool_result");
	await new Promise((ok) => setTimeout(ok, 450));
	assert.equal(latest, "git: main ?1");
	await emit("session_shutdown");

	ctx.cwd = mkdtempSync(join(tmpdir(), "git-status-plain-"));
	await emit("session_start");
	assert.equal(latest, undefined);
	await emit("session_shutdown");
});
