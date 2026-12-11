/**
 * PanePool against a real zellij (and fish), in a private socket dir: node --test test/panes.test.ts
 * Every test makes its own session and removes it at the end.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { type ProcEvent, ProcessManager } from "../extensions/zellij-shell/manager.ts";
import { chmodSync, mkdirSync, statSync } from "node:fs";
import { defaultStateRoot, PanePool, type PoolState } from "../extensions/zellij-shell/panes.ts";

const root = mkdtempSync(join(tmpdir(), "zs-panes-"));
const sockets = join(root, "zsock");
const env = { ...process.env, ZELLIJ_SOCKET_DIR: sockets };
delete env.ZELLIJ_PANE_ID;
const made: string[] = [];
after(() => {
	for (const s of made) zj(["kill-session", s], true), zj(["delete-session", s, "--force"], true);
	rmSync(root, { recursive: true, force: true });
});

function zj(args: string[], quiet = false): string {
	try {
		return execFileSync("zellij", args, { env, encoding: "utf8", timeout: 10_000 });
	} catch (e) {
		if (quiet) return "";
		throw e;
	}
}
const sessions = () => zj(["list-sessions", "-n"], true);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 15_000, what = "condition") {
	const end = Date.now() + ms;
	while (!(await cond())) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(50);
	}
}

let seq = 0;
function makePool(opts: { init?: string; rawCap?: number; clients?: () => Promise<{ client: string; pane: string }[]>; session?: string } = {}) {
	const session = opts.session ?? `zst-${process.pid}-${++seq}`;
	made.push(session);
	const events: ProcEvent[] = [];
	const users: string[] = [];
	const manager = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e) });
	const stateRoot = join(root, "state");
	const pool = new PanePool({
		manager,
		session,
		cwd: root,
		stateRoot,
		shell: process.env.ZELLIJ_SHELL_TEST_FISH ?? "/usr/bin/fish",
		init: opts.init,
		env,
		rawCap: opts.rawCap,
		clients: opts.clients,
		onUserCommand: (p) => users.push(p.id),
	});
	const type = (pane: string, text: string) => zj(["-s", session, "action", "write-chars", "-p", pane, "--", text]);
	const key = (pane: string, k: string) => zj(["-s", session, "action", "send-keys", "-p", pane, k]);
	const exitOf = (id: string) => events.find((e) => e.kind === "exit" && e.proc.id === id);
	return { session, pool, manager, events, users, type, key, exitOf, stateRoot };
}

test("a command runs in a shell of the session; its output and exit code come back", async () => {
	const t = makePool();
	try {
		const p = await t.pool.start({ command: "echo hi; false" });
		await until(() => !!t.exitOf(p.id), 15_000, "exit");
		assert.equal(p.exitCode, 1);
		assert.ok(p.lines.some((l) => l.text === "hi"), JSON.stringify(p.lines));
		assert.equal(p.shell, "s1");
		assert.match(sessions(), new RegExp(t.session));
	} finally {
		await t.pool.detach();
	}
});

test("two commands at once get two shells", async () => {
	const t = makePool();
	try {
		const a = await t.pool.start({ command: "sleep 3" });
		const b = await t.pool.start({ command: "sleep 3" });
		assert.notEqual(a.shell, b.shell);
		assert.equal(t.pool.shells().length, 2);
	} finally {
		await t.pool.detach();
	}
});

test("bash syntax for a local fish is refused before anything is typed", async () => {
	const t = makePool();
	try {
		await t.pool.start({ command: "true" }); // the shell exists
		await assert.rejects(t.pool.start({ command: "for i in 1 2; do echo $i; done" }), /fish/);
		const s = t.pool.shells()[0];
		assert.equal(s.state, "idle");
	} finally {
		await t.pool.detach();
	}
});

test("the init file is sourced in each new shell, and fish abbreviations are not expanded", async () => {
	const init = join(root, "init.fish");
	writeFileSync(init, "set -gx PI_INIT_OK yes\nabbr -a zzt 'echo EXPANDED'\n");
	const t = makePool({ init });
	try {
		const p = await t.pool.start({ command: "echo init=$PI_INIT_OK" });
		await until(() => !!t.exitOf(p.id));
		assert.ok(p.lines.some((l) => l.text === "init=yes"), JSON.stringify(p.lines));
		const q = await t.pool.start({ command: "zzt" });
		await until(() => !!t.exitOf(q.id));
		assert.equal(q.exitCode, 127);
		assert.ok(!q.lines.some((l) => l.text.includes("EXPANDED")));
	} finally {
		await t.pool.detach();
	}
});

test("a long command the user types becomes a user process; a short one is not recorded", async () => {
	const t = makePool();
	try {
		await t.pool.start({ command: "true" });
		const pane = t.pool.shells()[0].pane;
		t.type(pane, "true\r");
		await sleep(1500);
		assert.deepEqual(t.users, []);
		t.type(pane, "sleep 2.5; echo u-done\r");
		await until(() => t.users.length === 1, 10_000, "user process");
		const u = t.manager.get(t.users[0]);
		assert.equal(u?.startedBy, "user");
		await until(() => !!t.exitOf(t.users[0]), 10_000, "user exit");
		assert.ok(u?.lines.some((l) => l.text === "u-done"));
	} finally {
		await t.pool.detach();
	}
});

test("a shell the user is typing in is left alone: the next command gets a new shell", async () => {
	const t = makePool();
	try {
		await t.pool.start({ command: "true" });
		const first = t.pool.shells()[0];
		await sleep(500); // a person starts typing after the prompt is drawn
		t.type(first.pane, "ech");
		await until(() => t.pool.shells()[0].state === "typing", 5000, "typing");
		const p = await t.pool.start({ command: "echo other" });
		assert.notEqual(p.shell, first.name);
	} finally {
		await t.pool.detach();
	}
});

test("Ctrl-C from the user stops the agent's command as a stop by the user", async () => {
	const t = makePool();
	try {
		const p = await t.pool.start({ command: "sleep 30" });
		await sleep(500);
		const pane = t.pool.shells().find((s) => s.name === p.shell)?.pane as string;
		t.key(pane, "Ctrl c");
		await until(() => !!t.exitOf(p.id), 10_000, "exit");
		assert.equal(p.killedBy, "user");
		assert.equal(p.status, "killed");
	} finally {
		await t.pool.detach();
	}
});

test("a pane the user closes ends its command as stopped by the user and leaves the pool", async () => {
	const t = makePool();
	try {
		await t.pool.start({ command: "sleep 30" }); // s1 busy: keeps the session alive
		const p = await t.pool.start({ command: "sleep 30" });
		assert.equal(p.shell, "s2");
		const s2 = t.pool.shells().find((s) => s.name === "s2")?.pane as string;
		zj(["-s", t.session, "action", "close-pane", "-p", s2]);
		await until(() => !!t.exitOf(p.id), 10_000, "exit");
		assert.equal(p.killedBy, "user");
		assert.ok(!t.pool.shells().some((s) => s.name === "s2"));
	} finally {
		await t.pool.detach();
	}
});

test("kill stops a local command (Ctrl-C first)", async () => {
	const t = makePool();
	try {
		const p = await t.pool.start({ command: "sleep 30" });
		await sleep(300);
		const t0 = Date.now();
		await t.manager.kill(p, "agent");
		assert.ok(!p.running);
		assert.ok(Date.now() - t0 < 4000);
		assert.equal(p.killedBy, "agent");
	} finally {
		await t.pool.detach();
	}
});

test("a command that opens a shell of its own ends as a login; the shell is then only used by name", async () => {
	const t = makePool();
	try {
		const p = await t.pool.start({ command: "fish --no-config" });
		await until(() => !!t.exitOf(p.id), 10_000, "login");
		assert.match(p.note ?? "", /opened a shell/);
		const inner = await t.pool.start({ command: "echo in", shell: p.shell });
		await until(() => !!t.exitOf(inner.id));
		assert.ok(inner.lines.some((l) => l.text === "in"));
		const other = await t.pool.start({ command: "echo out" });
		assert.notEqual(other.shell, p.shell);
	} finally {
		await t.pool.detach();
	}
});

test("detach keeps a session with a running command; restore picks it up and reports its end", async () => {
	const t = makePool();
	let state: PoolState;
	{
		const p = await t.pool.start({ command: "sleep 3; echo late" });
		assert.equal(p.id, "p1");
		assert.equal(await t.pool.detach(), "kept");
		state = t.pool.state();
	}
	assert.match(sessions(), new RegExp(t.session));
	await sleep(3500); // it ends while nobody listens
	const events: ProcEvent[] = [];
	const manager = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e) });
	const pool = await PanePool.restore(state, { manager, cwd: root, stateRoot: t.stateRoot, env });
	assert.ok(pool);
	try {
		await until(() => events.some((e) => e.kind === "exit" && e.proc.id === "p1"), 10_000, "late exit");
		const p = manager.get("p1");
		assert.equal(p?.exitCode, 0);
		assert.ok(p?.lines.some((l) => l.text === "late"));
		assert.equal(manager.start({ command: "true", cwd: root }).id, "p2");
	} finally {
		assert.equal(await pool?.detach(), "deleted");
	}
	assert.doesNotMatch(sessions(), new RegExp(`^${t.session} `, "m"));
});

test("orphans: a session nobody owns with idle shells is removed; one with a running command stays", async () => {
	const idle = makePool();
	await idle.pool.start({ command: "true" });
	const busy = makePool();
	await busy.pool.start({ command: "sleep 20" });
	// both pis "die": their state stays behind with an owner pid that is gone
	for (const t of [idle, busy]) {
		t.pool.abandon(999_999_999);
	}
	const removed = await PanePool.cleanOrphans(idle.stateRoot, env);
	assert.ok(removed.includes(idle.session), JSON.stringify(removed));
	assert.ok(!removed.includes(busy.session));
	assert.match(sessions(), new RegExp(busy.session));
	zj(["kill-session", busy.session], true);
});

test("a command that runs exit ends its shell: reported as such, not as a stop by the user; the next start gets a new shell", async () => {
	const t = makePool();
	try {
		await t.pool.start({ command: "sleep 20" }); // s1 keeps the session alive
		const p = await t.pool.start({ command: "echo x; exit 4" });
		await until(() => !!t.exitOf(p.id), 10_000, "exit");
		assert.equal(p.killedBy, undefined);
		assert.equal(p.status, "failed");
		assert.match(p.note ?? "", /exit.*ended the shell/);
		assert.ok(!t.pool.shells().some((s) => s.name === p.shell));
		const q = await t.pool.start({ command: "echo again" });
		assert.notEqual(q.shell, p.shell);
	} finally {
		await t.pool.detach();
	}
});

test("restore: ids go on after those used before, and old kept logs are not written to again", async () => {
	const t = makePool();
	const done = await t.pool.start({ command: "echo old-run" });
	await until(() => !!t.exitOf(done.id));
	const login = await t.pool.start({ command: "fish --no-config", shell: done.shell }); // only a login keeps it
	await until(() => !login.running);
	assert.equal(await t.pool.detach(), "kept");
	const state = t.pool.state();
	const manager = new ProcessManager({ logParent: root, onEvent: () => {} });
	const pool = await PanePool.restore(state, { manager, cwd: root, stateRoot: t.stateRoot, env });
	try {
		const next = await pool!.start({ command: "echo new-run" });
		assert.equal(next.id, "p3");
		await until(() => !next.running);
		assert.doesNotMatch(readFileSync(done.logPath, "utf8"), /new-run/);
	} finally {
		zj(["kill-session", t.session], true);
	}
});

test("orphans: a kept session whose saved commands have ended since is not removed (their end is still to be told)", async () => {
	const t = makePool();
	await t.pool.start({ command: "sleep 1" });
	t.pool.abandon(999_999_999);
	await sleep(1500);
	const removed = await PanePool.cleanOrphans(t.stateRoot, env);
	assert.ok(!removed.includes(t.session), JSON.stringify(removed));
	assert.match(sessions(), new RegExp(t.session));
	zj(["kill-session", t.session], true);
});

test("the state is saved as commands start, so a pi that crashed is taken up; new shells never reuse a name", async () => {
	const t = makePool();
	const p = await t.pool.start({ command: "sleep 2; echo after-crash" });
	const saved = JSON.parse(readFileSync(join(t.stateRoot, t.session, "state.json"), "utf8")) as PoolState;
	assert.deepEqual(saved.procs.map((x) => x.id), [p.id]);
	t.pool.abandon(999_999_999); // pi dies: no detach
	const events: ProcEvent[] = [];
	const manager = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e) });
	const pool = await PanePool.restore(saved, { manager, cwd: root, stateRoot: t.stateRoot, env });
	try {
		await until(() => events.some((e) => e.kind === "exit" && e.proc.id === p.id), 10_000, "exit after crash");
		assert.ok(manager.get(p.id)?.lines.some((l) => l.text === "after-crash"));
		const q = await pool!.start({ command: "sleep 5" });
		const r = await pool!.start({ command: "true" });
		assert.ok(![q.shell, r.shell].includes("s1") || q.shell === "s1", "s1 is reused only as the same shell");
		assert.equal(new Set(pool!.shells().map((v) => v.name)).size, pool!.shells().length);
	} finally {
		zj(["kill-session", t.session], true);
	}
	// a fresh pool for a session name whose files are there already picks a new shell name
	const fresh = makePool({ session: t.session });
	try {
		const f = await fresh.pool.start({ command: "true" });
		assert.notEqual(f.shell, "s1");
	} finally {
		await fresh.pool.detach();
	}
});

test("the raw recording of an idle shell is cut back once it passes its cap", async () => {
	const t = makePool({ rawCap: 64 * 1024 });
	try {
		const p = await t.pool.start({ command: "seq 1 40000" });
		await until(() => !p.running);
		const raw = join(t.stateRoot, t.session, "shells", `${p.shell}.raw`);
		await until(() => statSync(raw).size < 64 * 1024, 5000, "the raw log cut back");
		const q = await t.pool.start({ command: "echo still-tracked", shell: p.shell });
		await until(() => !q.running);
		assert.ok(q.lines.some((l) => l.text === "still-tracked"));
	} finally {
		await t.pool.detach();
	}
});

test("keys and write only reach a process while it runs in its shell", async () => {
	const t = makePool();
	try {
		const p = await t.pool.start({ command: "echo x" });
		await until(() => !p.running);
		await assert.rejects(t.pool.keys(p, ["Enter"]), /not running/);
	} finally {
		await t.pool.detach();
	}
});

test("a shell the user is focused on is not typed into, even by name", async () => {
	let focused = "";
	const t = makePool({ clients: async () => (focused ? [{ client: "1", pane: focused }] : []) });
	try {
		const p = await t.pool.start({ command: "true" });
		await until(() => t.pool.shells().find((v) => v.name === p.shell)?.state === "idle", 5000, "back at the prompt");
		focused = t.pool.shells().find((v) => v.name === p.shell)?.pane as string;
		await assert.rejects(t.pool.start({ command: "echo hi", shell: p.shell }), /focused/);
		const q = await t.pool.start({ command: "echo hi" });
		assert.notEqual(q.shell, p.shell);
	} finally {
		await t.pool.detach();
	}
});

test("a command runs where its shell is, and the process says where that is", async () => {
	const t = makePool();
	try {
		const a = await t.pool.start({ command: "cd /tmp" });
		await until(() => !a.running);
		const b = await t.pool.start({ command: "pwd", shell: a.shell });
		await until(() => !b.running);
		assert.equal(b.cwd, "/tmp");
		assert.ok(b.lines.some((l) => l.text === "/tmp"));
	} finally {
		await t.pool.detach();
	}
});

test("the state dir is a private dir in persistent storage, refused when others can write to it", () => {
	const saved = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = "/x/state";
	try {
		assert.equal(defaultStateRoot(), "/x/state/pi-zellij-shell");
	} finally {
		if (saved === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = saved;
	}
	const open = join(root, "open-root");
	mkdirSync(open, { recursive: true });
	chmodSync(open, 0o777);
	const manager = new ProcessManager({ logParent: root, onEvent: () => {} });
	assert.throws(() => new PanePool({ manager, session: "zst-unsafe", cwd: root, stateRoot: open, env }), /others can write/);
});

test("zellij 0.46: the pane's attention shows the failure with its first error, and is cleared once the result was seen", async (t) => {
	const version = zj(["--version"], true).trim();
	if (!/0\.(4[6-9]|[5-9]\d)/.test(version)) return t.skip(`attention needs zellij 0.46 (${version})`);
	const p0 = makePool();
	try {
		const p = await p0.pool.start({ name: "sim", command: "echo 'UVM_ERROR @ 10ns: mismatch'; false" });
		await until(() => !!p0.exitOf(p.id), 10_000, "exit");
		const pane = p0.pool.shells().find((v) => v.name === p.shell)?.pane as string;
		const attention = () => {
			const list = JSON.parse(zj(["-s", p0.session, "action", "list-panes", "-j", "-a"])) as { id: number; is_plugin: boolean; title: string; attention?: { status: string; text?: string; seen?: boolean } }[];
			return list.find((x) => !x.is_plugin && `terminal_${x.id}` === pane);
		};
		await until(() => attention()?.attention?.status === "Failed", 5000, "the pane marked failed");
		assert.match(attention()?.attention?.text ?? "", /UVM_ERROR/);
		await until(() => /^sim ✗ exit 1/.test(attention()?.title ?? ""), 5000, `the failed name (now ${JSON.stringify(attention()?.title)})`); // renames are sent async
		p0.pool.markSeen(p);
		await until(() => attention()?.attention?.seen === true || attention()?.attention?.status === "Idle", 5000, "seen");
		await until(() => attention()?.title === p.shell, 5000, "the shell's own name back");
	} finally {
		await p0.pool.detach();
	}
});

test("after a reboot (the zellij server gone, the session only resurrectable), restore brings the shells back and ends what ran as unknown", async () => {
	const t = makePool();
	const done = await t.pool.start({ command: "echo before-reboot" });
	await until(() => !done.running);
	const p = await t.pool.start({ command: "sleep 30" });
	assert.equal(await t.pool.detach(), "kept");
	const state = t.pool.state();
	zj(["-s", t.session, "action", "save-session"], true); // zellij saves its layout every so often anyway
	zj(["kill-session", t.session], true); // what a reboot leaves: a session zellij can resurrect
	await until(() => /EXITED/.test(sessions().split("\n").find((l) => l.startsWith(t.session)) ?? ""), 10_000, "resurrectable");
	const events: ProcEvent[] = [];
	const users: string[] = [];
	const manager = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e) });
	const pool = await PanePool.restore(state, { manager, cwd: root, stateRoot: t.stateRoot, env, onUserCommand: (x) => users.push(x.id) });
	try {
		assert.ok(pool);
		const back = manager.get(p.id);
		assert.ok(back && !back.running, "the command that ran is over");
		assert.match(back?.note ?? "", /restarted/);
		const line = () => sessions().split("\n").find((l) => l.startsWith(`${t.session} `)) ?? "";
		await until(() => line() !== "" && !/EXITED/.test(line()), 15_000, "running again");
		await until(() => pool!.shells().some((v) => v.state === "idle"), 20_000, "a shell back at its prompt");
		await sleep(2500);
		assert.deepEqual(users, [], "old commands in the recording are not taken for new ones");
		const q = await pool!.start({ command: "echo after-reboot" });
		await until(() => !q.running);
		assert.ok(q.lines.some((l) => l.text === "after-reboot"));
	} finally {
		await pool?.detach();
		zj(["kill-session", t.session], true);
		zj(["delete-session", t.session, "--force"], true);
	}
});
