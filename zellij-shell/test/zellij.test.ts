/** Unit tests of zellij.ts: names, parsing, OSC 7501, and the shell launchers (real bash and fish). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { OscScanner, type ScanEvent } from "../extensions/zellij-shell/shell.ts";
import {
	OSC7501_CLEAR,
	osc7501,
	parseClients,
	sessionName,
	shellKind,
	writeLauncher,
	Zellij,
} from "../extensions/zellij-shell/zellij.ts";

const root = mkdtempSync(join(tmpdir(), "zs-zj-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("sessionName: pi-<folder>-<8 hex of the whole session id>, only [A-Za-z0-9_-], at most 48 long", () => {
	const a = sessionName("/a/My Proj", "01a2601d-c741-727b-a2dc-c6a610aec099");
	assert.match(a, /^pi-My_Proj-[0-9a-f]{8}$/);
	// UUIDv7 ids of sessions made the same hour share their start: the names must still differ
	assert.notEqual(a, sessionName("/a/My Proj", "01a2601d-c726-754a-a2d0-ede5b3289ecf"));
	assert.equal(a, sessionName("/a/My Proj", "01a2601d-c741-727b-a2dc-c6a610aec099"), "stable");
	assert.match(sessionName("/", "x"), /^pi-root-[0-9a-f]{8}$/);
	const long = sessionName(`/x/${"n".repeat(80)}`, "ffffff00");
	assert.ok(long.length <= 48, long);
});

test("parseClients reads the focused pane of each client", () => {
	const text = "CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n1          terminal_12    claude         \n154        terminal_3     fish\n";
	assert.deepEqual(parseClients(text), [
		{ client: "1", pane: "terminal_12" },
		{ client: "154", pane: "terminal_3" },
	]);
	assert.deepEqual(parseClients(""), []);
});

test("osc7501 builds the program status sequence; clear resets it", () => {
	const msg = Buffer.from("密码").toString("base64");
	assert.equal(osc7501("blocked", { kind: "auth", msg: "密码" }), `\x1b]7501;state=blocked:app=pi:kind=auth:msg=${msg}\x1b\\`);
	assert.equal(osc7501("working", { progress: 140 }), "\x1b]7501;state=working:app=pi:progress=100\x1b\\");
	assert.equal(OSC7501_CLEAR, "\x1b]7501;state=clear\x1b\\");
});

test("shellKind: fish, zsh, and everything else is driven as bash", () => {
	assert.equal(shellKind("/usr/bin/fish"), "fish");
	assert.equal(shellKind("/bin/zsh"), "zsh");
	assert.equal(shellKind("/bin/bash"), "bash");
	assert.equal(shellKind("/bin/sh"), "bash");
});

test("Zellij targets its session and drops ZELLIJ_PANE_ID from the environment", () => {
	const z = new Zellij("pi-x-1", { env: { PATH: "/bin", ZELLIJ_PANE_ID: "3", ZELLIJ: "0" } });
	assert.deepEqual(z.args(["action", "list-panes"]), ["-s", "pi-x-1", "action", "list-panes"]);
	assert.equal(z.env.ZELLIJ_PANE_ID, undefined);
	assert.equal(z.env.PATH, "/bin");
});

/** Runs a launcher with commands on its stdin (script gives the shell a pty), returns the scanned raw log. */
async function runLauncher(kind: "bash", shellPath: string, input: string[], init?: string, env: NodeJS.ProcessEnv = {}) {
	const dir = mkdtempSync(join(root, `${kind}-`));
	const l = writeLauncher(dir, "s1", kind, shellPath, init);
	const child = spawn("/bin/sh", [l.outer], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, ...env } });
	const exited = new Promise((ok) => child.on("exit", ok));
	for (const line of input) {
		await new Promise((ok) => setTimeout(ok, 700));
		child.stdin.write(line);
	}
	await new Promise((ok) => setTimeout(ok, 700));
	child.stdin.end();
	await Promise.race([exited, new Promise((ok) => setTimeout(ok, 5000))]);
	child.kill("SIGKILL");
	const events: ScanEvent[] = new OscScanner().feed(readFileSync(l.raw));
	return { l, events, raw: readFileSync(l.raw, "utf8") };
}

test("bash launcher: the injected integration reports each command with its text and exit status", async () => {
	const { l, events } = await runLauncher("bash", "/bin/bash", ["echo hi; false\n", "true\n", "exit\n"]);
	// A D comes with every prompt, the first one too (nothing ran yet): the tracker ignores those.
	const marks = events.filter((e) => e.kind === "start" || e.kind === "end");
	const first = marks.findIndex((e) => e.kind === "start");
	assert.deepEqual(marks.slice(first, first + 4), [
		{ kind: "start", cmdline: "echo hi; false" },
		{ kind: "end", status: 1 },
		{ kind: "start", cmdline: "true" },
		{ kind: "end", status: 0 },
	]);
	assert.ok(events.some((e) => e.kind === "prompt" && e.mark === "B"), "the prompt end (B) is reported");
	assert.ok(events.some((e) => e.kind === "host"), "the cwd (OSC 7) is reported");
	assert.match(readFileSync(l.pidFile, "utf8"), /^\d+\s*$/);
	assert.match(readFileSync(l.spidFile, "utf8"), /^\d+\s*$/);
	assert.ok(existsSync(l.ttyFile));
});

// The fish launcher is tested in a real zellij pane (panes.test.ts): fish 4 asks its terminal
// questions (ESC[c) at start and waits for answers that only a terminal emulator gives.

test("bash before 4.4 (DEBUG trap): the user's own PROMPT_COMMAND does not fake a command start", async () => {
	const home = mkdtempSync(join(root, "home-"));
	writeFileSync(join(home, ".bashrc"), "PROMPT_COMMAND='true; :'\n");
	const { events } = await runLauncher("bash", "/bin/bash", ["echo hi; false\n", "true\n", "exit\n"], undefined, {
		HOME: home,
		PI_BG_BASH_DEBUG_TRAP: "1", // the branch bash < 4.4 takes
	});
	const starts = events.filter((e) => e.kind === "start").map((e) => (e as { cmdline?: string }).cmdline);
	assert.deepEqual(starts.slice(0, 2), ["echo hi; false", "true"]);
	const marks = events.filter((e) => e.kind === "start" || e.kind === "end");
	const first = marks.findIndex((e) => e.kind === "start");
	assert.deepEqual(marks.slice(first, first + 4), [
		{ kind: "start", cmdline: "echo hi; false" },
		{ kind: "end", status: 1 },
		{ kind: "start", cmdline: "true" },
		{ kind: "end", status: 0 },
	]);
});
