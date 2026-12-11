/** Unit tests of the process manager (plain node, no pi): node --test test/manager.test.ts */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";

import {
	cleanLine,
	compilePattern,
	describeStatus,
	defaultName,
	detectOutputRedirect,
	detectShellBackground,
	LIMITS,
	parseInterval,
	type ProcEvent,
	ProcessManager,
} from "../extensions/zellij-shell/manager.ts";

const root = mkdtempSync(join(tmpdir(), "zs-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

function makeManager() {
	const events: ProcEvent[] = [];
	const m = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e) });
	return { m, events };
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(cond: () => boolean, ms = 5000) {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error("condition not met in time");
		await sleep(20);
	}
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

// ---------------------------------------------------------------- pure helpers

test("cleanLine strips ANSI, keeps the last carriage-return segment", () => {
	assert.equal(cleanLine("\x1b[32mgreen\x1b[0m text"), "green text");
	assert.equal(cleanLine("progress 10%\rprogress 90%\r"), "progress 90%");
	assert.equal(cleanLine("windows line\r"), "windows line");
	assert.equal(cleanLine("\x1b]8;;http://x\x07link\x1b]8;;\x07"), "link");
	assert.equal(cleanLine("tab\tkept\x07"), "tab\tkept");
	assert.ok(cleanLine("x".repeat(LIMITS.lineChars + 10)).endsWith("…[line cut]"));
});

test("compilePattern: literal by default, regex on request, rejects empty and bad", () => {
	assert.ok(compilePattern("a.b").test("xa.by"));
	assert.ok(!compilePattern("a.b").test("axb"));
	assert.ok(compilePattern("a.b", true).test("axb"));
	assert.ok(compilePattern("READY", false, true).test("server ready"));
	assert.throws(() => compilePattern(""), /empty/);
	assert.throws(() => compilePattern("(", true), /bad regex/);
});

test("detectShellBackground flags real background jobs only", () => {
	const flagged = [
		"npm run dev &",
		"cd app && npm start & echo started",
		"nohup ./server > log 2>&1",
		"setsid sleep 100",
		"FOO=1 nohup x",
		"sleep 10 & disown",
		"sudo nohup thing",
		"(sleep 100 &)",
		"python -m http.server 8000 &\n",
		"x=$(date); server &",
		"out=$(sleep 9 &)",
		"if true; then server & fi",
		"cat <<EOF > f\nbody\nEOF\nserver &",
		"2>/dev/null nohup ./x",
		"nohup>log ./x",
	];
	for (const cmd of flagged) assert.ok(detectShellBackground(cmd), `should flag: ${cmd}`);

	const fine = [
		"make && make test",
		"cmd 2>&1 | tee log",
		"cmd &> out.log",
		"cmd >&2",
		"cmd |& grep x",
		"echo 'a & b'",
		'echo "run it with & at the end"',
		"echo a \\& b",
		"echo $(( 6 & 3 ))",
		"ls # comment with &",
		"a & b & wait",
		"for f in *; do gzip $f & done; wait",
		"cat > run.sh <<'EOF'\nsleep 1 &\nnohup x\nEOF\nchmod +x run.sh",
		"cat <<EOF\n  x & y\nEOF",
		"echo nohup is a word",
		"grep -r setsid .",
		"[[ -n x && -n y ]]",
		'data="$(curl -s "https://api.example.com/items?page=1&limit=10")"',
		'echo "count: $(grep -c "a & b" f)"',
		'git commit -m "$(printf "fix: A&B")"',
		"git commit -m \"$(cat <<'EOF'\nsupport 3.5\" disks & tapes\nEOF\n)\"",
		"if (( n & 1 )); then echo odd; fi",
		"(( x = a & b ))",
		"echo ${t//&/and}",
		"cat <<\\EOF\na & b\nEOF",
		"cat <<'END-OF-FILE'\nx & y\nEND-OF-FILE",
		"cat <<-\"E\"\n\tz & w\n\tE",
		"srv & PID=$!; sleep 1; curl localhost; kill $PID",
		"echo `date &`",
	];
	for (const cmd of fine) assert.equal(detectShellBackground(cmd), undefined, `should allow: ${cmd}`);
});

test("detectOutputRedirect finds files that take a command's stdout", () => {
	const cases: [string, string[]][] = [
		["./sim > sim.log 2>&1", ["sim.log"]],
		["make >> build.log", ["build.log"]],
		["npm test &> out.txt", ["out.txt"]],
		["npm test &>> out.txt", ["out.txt"]],
		["cmd 1> o.txt 2> e.txt", ["o.txt"]],
		["cd dir && ./run.sh >| run.log", ["run.log"]],
		['python sim.py > "my log.txt"', ['"my log.txt"']],
		["./sim>sim.log", ["sim.log"]],
		["(./a > a.log; ./b)", ["a.log"]],
		["a > x.log; b >> x.log", ["x.log"]],
		["cat > run.sh <<'EOF'\necho hi > inner.txt\nEOF\n./run.sh", ["run.sh"]],
		["cmd >& out.log", ["out.log"]],
		["cmd >&out.log", ["out.log"]],
	];
	for (const [cmd, want] of cases) assert.deepEqual(detectOutputRedirect(cmd), want, cmd);

	const fine = [
		"cmd 2>&1 | tee log",
		"cmd 2> err.log",
		"cmd 2>>err.log",
		"cmd >&2",
		"cmd > /dev/null 2>&1",
		"cmd &> /dev/null",
		"exec 3> fd.log",
		"echo 'a > b'",
		'echo "x > y"',
		"echo a \\> b",
		"x=$(cmd > f.txt); echo $x",
		"if (( a > b )); then echo y; fi",
		"echo $(( a > b ))",
		"cat <<EOF\na > b\nEOF",
		"ls # > note",
		"make && make test",
		"echo msg >/dev/stderr",
		"echo x > /dev/stdout",
		"cmd > /dev/fd/2",
		"cmd > /dev/tty",
		'[[ "$a" > "$b" ]] && echo y',
		"exec {fd}>f.log",
	];
	for (const cmd of fine) assert.deepEqual(detectOutputRedirect(cmd), [], cmd);
});

// ---------------------------------------------------------------- processes

test("start captures stdout/stderr, exit code and a log file", async () => {
	const { m, events } = makeManager();
	const p = m.start({ command: "echo out; echo err >&2; printf 'no newline'; exit 3", cwd: root });
	await p.finished;
	assert.equal(p.status, "failed");
	assert.equal(p.exitCode, 3);
	// stdout and stderr are separate pipes: compare without their relative order.
	assert.deepEqual(p.lines.map((l) => `${l.stream}:${l.text}`).sort(), [
		"stderr:err",
		"stdout:no newline",
		"stdout:out",
	]);
	assert.equal(events.length, 1);
	assert.equal(events[0].kind, "exit");
	await sleep(50);
	const log = readFileSync(p.logPath, "utf8");
	assert.match(log, /out\n/);
	assert.match(log, /err\n/);
	assert.match(log, /no newline\n/);
	await m.shutdown();
});

test("a zero exit is 'exited'; env and cwd are applied; names default from the command", async () => {
	const { m } = makeManager();
	const p = m.start({ command: 'echo "$FOO" && pwd', cwd: root, env: { FOO: "bar" } });
	await p.finished;
	assert.equal(p.status, "exited");
	assert.deepEqual(
		p.lines.map((l) => l.text),
		["bar", root],
	);
	assert.equal(p.name, "pwd");
	await m.shutdown();
});

test("start rejects an empty command and a missing cwd", () => {
	const { m } = makeManager();
	assert.throws(() => m.start({ command: "  ", cwd: root }), /empty/);
	assert.throws(() => m.start({ command: "true", cwd: join(root, "nope") }), /not a directory/);
});

test("watch fires once; repeat watches are throttled and summarized", async () => {
	const { m, events } = makeManager();
	const gap = LIMITS.repeatGapMs;
	LIMITS.repeatGapMs = 300;
	try {
		const p = m.start({
			command: "for i in 1 2 3 4 5; do echo tick $i; echo ERR $i >&2; done; sleep 0.5",
			cwd: root,
			watches: [{ pattern: "tick" }, { pattern: "err \\d", regex: true, ignoreCase: true, stream: "stderr", repeat: true }],
		});
		await p.finished;
		const matches = events.filter((e) => e.kind === "match") as Extract<ProcEvent, { kind: "match" }>[];
		const ticks = matches.filter((e) => e.watch.pattern === "tick");
		assert.equal(ticks.length, 1, "non-repeat watch fires once");
		assert.equal(ticks[0].line.text, "tick 1");
		const errs = matches.filter((e) => e.watch.pattern !== "tick");
		assert.equal(errs.length, 2, "first match, then one summary of the throttled rest");
		assert.equal(errs[0].line.text, "ERR 1");
		assert.equal(errs[1].count, 4);
		assert.equal(errs[1].line.text, "ERR 5");
		assert.equal(events.at(-1)?.kind, "exit");
	} finally {
		LIMITS.repeatGapMs = gap;
	}
	await m.shutdown();
});

test("wait: until-match, timeout, exit; events during a wait are returned, not emitted", async () => {
	const { m, events } = makeManager();
	const p = m.start({
		command: "echo starting; sleep 0.3; echo READY now; sleep 0.3; echo bye",
		cwd: root,
		watches: [{ pattern: "READY" }],
	});
	const r1 = await p.wait({ timeoutMs: 5000, until: /READY/ });
	assert.equal(r1.reason, "match");
	assert.equal(r1.line?.text, "READY now");
	assert.equal(r1.events.length, 1, "the watch match is handed to the waiter");
	assert.equal(events.length, 0, "and not emitted");

	const r2 = await p.wait({ timeoutMs: 50 });
	assert.equal(r2.reason, "timeout");

	const r3 = await p.wait({ timeoutMs: 5000 });
	assert.equal(r3.reason, "exit");
	assert.equal(r3.events.map((e) => e.kind).join(), "exit");
	assert.equal(events.length, 0);

	const r4 = await p.wait({ timeoutMs: 5000 });
	assert.equal(r4.reason, "exit", "waiting on an ended process returns at once");
	await m.shutdown();
});

test("wait can be aborted", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "sleep 5", cwd: root });
	const ac = new AbortController();
	setTimeout(() => ac.abort(), 50);
	const r = await p.wait({ timeoutMs: 5000, signal: ac.signal });
	assert.equal(r.reason, "aborted");
	await m.shutdown();
});

test("kill stops the whole process tree and marks it killed", async () => {
	const { m, events } = makeManager();
	const pidFile = join(root, "grandchild.pid");
	// The grandchild ignores nothing special; it must die with the group.
	const p = m.start({ command: `sleep 30 & echo $! > ${pidFile}; wait`, cwd: root });
	await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0);
	const grandchild = Number(readFileSync(pidFile, "utf8").trim());
	assert.ok(pidAlive(grandchild));
	await m.kill(p, "agent");
	assert.equal(p.status, "killed");
	assert.equal(p.killedBy, "agent");
	await until(() => !pidAlive(grandchild));
	assert.equal(events.at(-1)?.kind, "exit");
	await m.shutdown();
});

test("kill escalates to SIGKILL when SIGTERM is ignored", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "trap '' TERM; echo armed; while true; do sleep 0.1; done", cwd: root });
	await p.wait({ timeoutMs: 3000, until: /armed/ });
	const t0 = Date.now();
	await m.kill(p, "user", "SIGTERM", 300);
	assert.ok(p.exited);
	assert.equal(p.status, "killed");
	assert.ok(Date.now() - t0 < 3000);
	await m.shutdown();
});

test("write sends stdin; end closes it", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "while read l; do echo got:$l; done; echo eof", cwd: root });
	p.write("one\n", false);
	const r = await p.wait({ timeoutMs: 3000, until: /got:one/ });
	assert.equal(r.reason, "match");
	p.write("two\n", true);
	await p.finished;
	assert.deepEqual(
		p.lines.map((l) => l.text),
		["got:one", "got:two", "eof"],
	);
	assert.throws(() => p.write("x", false), /not running/);
	await m.shutdown();
});

test("tail filters by stream and pattern and includes the partial line while running", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "echo a1; sleep 0.05; echo b1 >&2; sleep 0.05; echo a2; printf 'prompt> '; sleep 2", cwd: root });
	await until(() => p.partialLines().length > 0);
	assert.deepEqual(
		p.tail(10).map((l) => l.text),
		["a1", "b1", "a2", "prompt> "],
	);
	assert.deepEqual(
		p.tail(10, "stderr").map((l) => l.text),
		["b1"],
	);
	assert.deepEqual(
		p.tail(10, "both", /a\d/).map((l) => l.text),
		["a1", "a2"],
	);
	assert.deepEqual(
		p.tail(2).map((l) => l.text),
		["a2", "prompt> "],
	);
	await m.shutdown();
});

test("setWatches replace/append/clear; a bad pattern changes nothing", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "sleep 2", cwd: root, watches: [{ pattern: "a" }] });
	p.setWatches("append", [{ pattern: "b" }]);
	assert.deepEqual(
		p.watches.map((w) => w.pattern),
		["a", "b"],
	);
	assert.throws(() => p.setWatches("replace", [{ pattern: "(", regex: true }]));
	assert.equal(p.watches.length, 2);
	p.setWatches("replace", [{ pattern: "c" }]);
	assert.deepEqual(
		p.watches.map((w) => w.pattern),
		["c"],
	);
	p.setWatches("clear");
	assert.equal(p.watches.length, 0);
	await m.shutdown();
});

test("get by id or name; clear forgets finished processes but keeps their logs", async () => {
	const { m } = makeManager();
	const a = m.start({ command: "true", cwd: root, name: "job" });
	await a.finished;
	const b = m.start({ command: "sleep 2", cwd: root, name: "job" });
	assert.equal(m.get("p1"), a);
	assert.equal(m.get("job"), b, "the running one wins");
	await sleep(50);
	assert.ok(existsSync(a.logPath));
	const gone = m.clear();
	assert.deepEqual(
		gone.map((p) => p.id),
		["p1"],
	);
	assert.ok(existsSync(a.logPath), "clear keeps the log file");
	assert.deepEqual(
		m.list().map((p) => p.id),
		["p2"],
	);
	await m.shutdown();
});

test("shutdown kills running processes, stays silent and keeps the logs", async () => {
	const { m, events } = makeManager();
	const p = m.start({ command: "sleep 30", cwd: root });
	await sleep(50);
	const pid = p.pid as number;
	await m.shutdown();
	assert.ok(p.exited);
	assert.ok(!pidAlive(pid));
	assert.equal(events.length, 0, "no notifications after shutdown");
	assert.ok(existsSync(p.logPath), "the log outlives the session");
	assert.throws(() => m.start({ command: "true", cwd: root }), /shut down/);
});

test("a spawn failure (missing shell) ends as failed instead of throwing", async () => {
	const events: ProcEvent[] = [];
	const m = new ProcessManager({ logParent: root, onEvent: (e) => events.push(e), shell: { shell: "/nonexistent/sh", args: ["-c"] } });
	const p = m.start({ command: "true", cwd: root });
	await p.finished;
	assert.equal(p.status, "failed");
	assert.match(p.error ?? "", /ENOENT/);
	assert.equal(events.length, 1);
	await m.shutdown();
});

test("the ring buffer keeps the newest lines", async () => {
	const { m } = makeManager();
	const keep = LIMITS.bufferLines;
	LIMITS.bufferLines = 100;
	try {
		const p = m.start({ command: "seq 1 1000", cwd: root });
		await p.finished;
		assert.equal(p.lineCount, 1000);
		assert.ok(p.lines.length <= 120);
		assert.equal(p.lines.at(-1)?.text, "1000");
	} finally {
		LIMITS.bufferLines = keep;
	}
	await m.shutdown();
});

// ---------------------------------------------------------------- review regressions

test("a leader that exits leaves its group lingering: reported, kept, killable, killed at shutdown", async () => {
	const { m } = makeManager();
	const pidFile = join(root, "linger.pid");
	const p = m.start({ command: `sleep 30 & echo $! > ${pidFile}; echo hi`, cwd: root });
	await p.finished;
	const child = Number(readFileSync(pidFile, "utf8").trim());
	assert.equal(p.status, "exited");
	assert.ok(p.alive, "group still has a member");
	assert.match(describeStatus(p.snapshot()), /still run in its group/);
	assert.deepEqual(m.clear(), [], "a lingering group is not cleared");
	await m.kill(p, "agent");
	assert.ok(!pidAlive(child));
	assert.ok(!p.alive);
	assert.equal(p.status, "exited", "the leader's own status stays");

	const q = m.start({ command: `sleep 30 & echo $! > ${pidFile}.2`, cwd: root });
	await q.finished;
	const child2 = Number(readFileSync(`${pidFile}.2`, "utf8").trim());
	assert.ok(pidAlive(child2));
	await m.shutdown();
	assert.ok(!pidAlive(child2), "shutdown kills processes left in a group");
});

test("kill waits for children that ignore SIGTERM and escalates", async () => {
	const { m } = makeManager();
	const pidFile = join(root, "stubborn.pid");
	const p = m.start({
		command: `sh -c 'trap "" TERM; echo $$ > ${pidFile}; while true; do sleep 0.1; done' & wait`,
		cwd: root,
	});
	await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0);
	const child = Number(readFileSync(pidFile, "utf8").trim());
	await m.kill(p, "agent", "SIGTERM", 300);
	assert.ok(!pidAlive(child), "the TERM-ignoring child is SIGKILLed");
	assert.ok(!p.alive);
	await m.shutdown();
});

test("concurrent waits: each held event is returned to one waiter only", async () => {
	const { m, events } = makeManager();
	const p = m.start({ command: "sleep 0.3; echo READY; sleep 0.3", cwd: root, watches: [{ pattern: "READY" }] });
	const [a, b] = await Promise.all([p.wait({ timeoutMs: 5000, until: /READY/ }), p.wait({ timeoutMs: 5000 })]);
	const matches = [...a.events, ...b.events].filter((e) => e.kind === "match");
	assert.equal(matches.length, 1);
	const exits = [...a.events, ...b.events].filter((e) => e.kind === "exit");
	assert.equal(exits.length, 1);
	assert.equal(events.length, 0);
	// A wait started after an event happened does not get it.
	const q = m.start({ command: "echo GO; sleep 0.6", cwd: root, watches: [{ pattern: "GO" }] });
	const first = q.wait({ timeoutMs: 400 });
	await sleep(200);
	const late = await q.wait({ timeoutMs: 100 });
	assert.equal(late.events.length, 0);
	assert.equal((await first).events.length, 1);
	await m.shutdown();
});

test("signals: crashes are failures, stop signals are kills", async () => {
	const { m } = makeManager();
	const crash = m.start({ command: "kill -SEGV $$", cwd: root });
	await crash.finished;
	assert.equal(crash.status, "failed");
	assert.match(describeStatus(crash.snapshot()), /failed \(SIGSEGV\)/);
	const stopped = m.start({ command: "kill -TERM $$", cwd: root });
	await stopped.finished;
	assert.equal(stopped.status, "killed");
	await m.shutdown();
});

test("logs live in a private directory", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "echo secret", cwd: root });
	await p.finished;
	await sleep(50);
	assert.equal(statSync(m.logDir).mode & 0o777, 0o700);
	assert.equal(statSync(p.logPath).mode & 0o077, 0);
	assert.match(m.logDir, /pi-zellij-shell-[^/]+$/);
	await m.shutdown();
});

/** Finished logs go to <proj>/.pi/log; live logs under root (instead of the OS temp dir). */
function projectManager(proj: string) {
	return new ProcessManager({ projectDir: proj, logParent: root, onEvent: () => {} });
}
const keptDir = (proj: string, m: ProcessManager) => join(proj, ".pi", "log", basename(m.logDir));

test("a running process logs outside the project; at its end the log moves to <projectDir>/.pi/log", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = projectManager(proj);
	const p = m.start({ command: "echo hi; sleep 0.3", cwd: proj });
	const live = p.logPath;
	assert.equal(dirname(live), m.logDir);
	assert.ok(!live.startsWith(proj), "the live log is not under the project");
	assert.match(basename(m.logDir), /^pi-zellij-shell-/);
	await p.finished;
	assert.equal(p.logPath, join(keptDir(proj, m), "p1.log"));
	assert.equal(p.snapshot().logPath, p.logPath);
	assert.equal(readFileSync(p.logPath, "utf8"), "hi\n");
	assert.equal(statSync(keptDir(proj, m)).mode & 0o777, 0o700);
	assert.equal(statSync(p.logPath).mode & 0o077, 0);
	assert.equal(readFileSync(join(proj, ".pi", "log", ".gitignore"), "utf8"), "*\n");
	assert.ok(lstatSync(live).isSymbolicLink(), "the old path still leads to the log");
	assert.equal(readFileSync(live, "utf8"), "hi\n");
	await m.shutdown();
	assert.equal(readFileSync(p.logPath, "utf8"), "hi\n");
});

test("recursive grep in the project does not read its own log", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	// .pi older than the sources: grep reaches it after it has printed a lot (newest entries first on tmpfs).
	mkdirSync(join(proj, ".pi", "log"), { recursive: true });
	mkdirSync(join(proj, "src"));
	for (let f = 0; f < 300; f++) writeFileSync(join(proj, "src", `f${f}.txt`), "foo line\n".repeat(50));
	const m = projectManager(proj);
	// A foreground bash run first (its log is dropped), then a background one.
	for (const hidden of [true, false]) {
		const p = m.start({ command: "grep -rn foo .", cwd: proj, hidden, stdin: "ignore" });
		const stop = setTimeout(() => p.sendSignal("SIGKILL"), 10000);
		await p.finished;
		clearTimeout(stop);
		assert.equal(p.lineCount, 15000, `hidden=${hidden}: only the project's own files`);
		if (hidden) m.discard(p);
	}
	await m.shutdown();
});

test("a session with only foreground runs leaves nothing behind", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = projectManager(proj);
	const quick = m.start({ command: "echo x", cwd: proj, hidden: true, stdin: "ignore" });
	await quick.finished;
	m.discard(quick);
	m.start({ command: "sleep 30", cwd: proj, hidden: true }); // still running at shutdown
	await sleep(50);
	await m.shutdown();
	assert.ok(!existsSync(join(proj, ".pi")), "nothing made in the project");
	assert.ok(!existsSync(m.logDir), "nothing left in the temp dir");

	// A project's own .pi stays.
	mkdirSync(join(proj, ".pi"));
	writeFileSync(join(proj, ".pi", "settings.json"), "{}");
	const m2 = projectManager(proj);
	const h = m2.start({ command: "true", cwd: proj, hidden: true, stdin: "ignore" });
	await h.finished;
	m2.discard(h);
	await m2.shutdown();
	assert.ok(existsSync(join(proj, ".pi", "settings.json")));
	assert.ok(!existsSync(join(proj, ".pi", "log")));
});

test("at shutdown a revealed run's log is kept and a hidden run's log is deleted", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = projectManager(proj);
	const shown = m.start({ command: "echo early; sleep 30", cwd: proj, hidden: true, stdin: "ignore" });
	const hidden = m.start({ command: "echo secret; sleep 30", cwd: proj, hidden: true, stdin: "ignore" });
	await sleep(150);
	m.reveal(shown, "turn");
	const hiddenLog = hidden.logPath;
	await m.shutdown();
	assert.equal(shown.logPath, join(keptDir(proj, m), "p1.log"));
	assert.match(readFileSync(shown.logPath, "utf8"), /early/);
	assert.ok(!existsSync(hiddenLog));
	assert.ok(!existsSync(m.logDir), "nothing left in the temp dir");
});

test("when pi exits without shutdown, logs are still moved and hidden ones deleted", () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const manager = new URL("../extensions/zellij-shell/manager.ts", import.meta.url).href;
	const script = `
		import { ProcessManager } from ${JSON.stringify(manager)};
		const m = new ProcessManager({ projectDir: ${JSON.stringify(proj)}, logParent: ${JSON.stringify(root)}, onEvent: () => {} });
		const p = m.start({ command: "echo kept; sleep 30", cwd: ${JSON.stringify(proj)} });
		const h = m.start({ command: "echo gone; sleep 30", cwd: ${JSON.stringify(proj)}, hidden: true, stdin: "ignore" });
		setTimeout(() => { console.log(JSON.stringify({ dir: m.logDir, hidden: h.logPath })); process.exit(0); }, 300);
	`;
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	const { dir, hidden } = JSON.parse(r.stdout);
	assert.equal(readFileSync(join(proj, ".pi", "log", basename(dir), "p1.log"), "utf8"), "kept\n");
	assert.ok(!existsSync(hidden));
});

test("a project dir that cannot hold logs leaves them in the temp dir", async () => {
	const notDir = join(root, "plain-file");
	writeFileSync(notDir, "");
	const m = projectManager(notDir);
	const p = m.start({ command: "echo ok", cwd: root });
	await p.finished;
	assert.equal(dirname(p.logPath), m.logDir);
	await m.shutdown();
	assert.equal(readFileSync(p.logPath, "utf8"), "ok\n");
});

test("a .pi/log that others can write to is not used", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	mkdirSync(join(proj, ".pi", "log"), { recursive: true });
	chmodSync(join(proj, ".pi", "log"), 0o777);
	const m = projectManager(proj);
	const p = m.start({ command: "echo x", cwd: proj });
	await p.finished;
	assert.equal(dirname(p.logPath), m.logDir, "kept where it ran");
	assert.ok(!p.logPath.startsWith(proj));
	await m.shutdown();
	assert.ok(existsSync(p.logPath));
});

test("a project dir that is gone is not made again", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = projectManager(proj);
	rmSync(proj, { recursive: true });
	const p = m.start({ command: "echo x", cwd: root });
	await p.finished;
	assert.ok(!existsSync(proj));
	assert.equal(dirname(p.logPath), m.logDir);
	await m.shutdown();
});

test("a kept-log dir removed during the session is made again", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = projectManager(proj);
	const a = m.start({ command: "echo a", cwd: proj });
	await a.finished;
	rmSync(join(proj, ".pi"), { recursive: true, force: true }); // e.g. git clean -fdX
	const b = m.start({ command: "echo b", cwd: proj });
	await b.finished;
	assert.equal(b.logPath, join(keptDir(proj, m), "p2.log"));
	assert.equal(readFileSync(b.logPath, "utf8"), "b\n");
	await m.shutdown();
});

test("two sessions in one project keep their logs apart", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const a = projectManager(proj);
	const b = projectManager(proj);
	const pa = a.start({ command: "echo a", cwd: proj });
	const pb = b.start({ command: "sleep 30", cwd: proj });
	await pa.finished;
	assert.equal(pa.id, pb.id, "both are p1");
	await a.shutdown();
	await b.shutdown();
	assert.notEqual(dirname(pa.logPath), dirname(pb.logPath));
	assert.equal(dirname(dirname(pa.logPath)), join(proj, ".pi", "log"));
	assert.equal(dirname(dirname(pb.logPath)), join(proj, ".pi", "log"));
	assert.equal(readFileSync(pa.logPath, "utf8"), "a\n");
	assert.ok(existsSync(pb.logPath));
});

// ---------------------------------------------------------------- foreground bash runs

test("hidden runs: not listed, no events, raw output forwarded, stdin is /dev/null", async () => {
	const { m, events } = makeManager();
	const raw: Buffer[] = [];
	const p = m.start({
		command: "echo out; cat; echo after-cat",
		cwd: root,
		hidden: true,
		stdin: "ignore",
		onRaw: (b) => raw.push(b),
	});
	assert.equal(m.list().length, 0);
	assert.equal(m.get(p.id), undefined);
	await p.finished;
	assert.equal(Buffer.concat(raw).toString(), "out\nafter-cat\n", "cat sees EOF at once");
	assert.equal(events.length, 0, "a hidden run reports nothing");
	assert.throws(() => p.write("x", false), /not running/);
	m.discard(p);
	assert.ok(!existsSync(p.logPath));
	await m.shutdown();
});

test("reveal hands a hidden run to the background: new id, renamed log, events from then on", async () => {
	const { m, events } = makeManager();
	const p = m.start({ command: "echo early; sleep 0.4; echo late", cwd: root, hidden: true, stdin: "ignore" });
	await sleep(150);
	const oldLog = p.logPath;
	m.reveal(p, "turn");
	assert.equal(p.id, "p1");
	assert.equal(m.get("p1"), p);
	assert.ok(!existsSync(oldLog));
	await p.finished;
	await sleep(50);
	assert.match(readFileSync(p.logPath, "utf8"), /early\nlate\n/, "the log keeps the output from before the move");
	assert.equal(events.map((e) => e.kind).join(), "exit");
	assert.throws(() => p.write("x", false), /not running/);
	await m.shutdown();
});

test("hidden runs are killed at shutdown too", async () => {
	const { m } = makeManager();
	const p = m.start({ command: "sleep 30", cwd: root, hidden: true });
	await sleep(50);
	const pid = p.pid as number;
	await m.shutdown();
	assert.ok(!pidAlive(pid));
});

test("defaultName picks the first real step of the command", () => {
	assert.equal(defaultName("npm run dev"), "npm run");
	assert.equal(defaultName("cd web && npm run build"), "npm run");
	assert.equal(defaultName("export CI=1; NODE_ENV=test pytest -x tests/"), "pytest -x");
	assert.equal(defaultName("echo 'start'; make -j8 all"), "make -j8");
	assert.equal(defaultName("echo 'only output'"), "echo only");
	assert.equal(defaultName("   "), "process");
});

test("setDeadline stops a process that runs too long and notes why", async () => {
	const { m, events } = makeManager();
	const p = m.start({ command: "sleep 30", cwd: root });
	m.setDeadline(p, 300, "its timeout of 0.3 s was reached");
	assert.ok(p.snapshot().deadlineAt, "the deadline is visible while it runs");
	await p.finished;
	await sleep(50);
	const s = p.snapshot();
	assert.equal(s.status, "killed");
	assert.equal(s.note, "its timeout of 0.3 s was reached");
	assert.equal(s.deadlineAt, undefined);
	assert.equal(events.filter((e) => e.kind === "exit").length, 1);
	const quick = m.start({ command: "true", cwd: root });
	m.setDeadline(quick, 200, "never");
	await quick.finished;
	await sleep(300);
	assert.equal(quick.snapshot().status, "exited");
	assert.equal(quick.snapshot().note, undefined);
	await m.shutdown();
});

test("parseInterval: seconds from plain numbers and s/m/h units, 0 for off", () => {
	assert.equal(parseInterval("600"), 600);
	assert.equal(parseInterval("90s"), 90);
	assert.equal(parseInterval("10m"), 600);
	assert.equal(parseInterval("1.5h"), 5400);
	assert.equal(parseInterval(" 2 min "), 120);
	assert.equal(parseInterval("0.5"), 0.5);
	assert.equal(parseInterval("off"), 0);
	assert.equal(parseInterval("0"), 0);
	assert.equal(parseInterval(""), undefined);
	assert.equal(parseInterval(undefined), undefined);
	assert.equal(parseInterval("soon"), undefined);
	assert.equal(parseInterval("-5m"), undefined);
	assert.equal(parseInterval("10d"), undefined);
});

// ---------------------------------------------------------------- external (pane) processes

function fakeDriver() {
	const calls: string[] = [];
	return {
		calls,
		driver: {
			signal: (sig: string) => void calls.push(`signal ${sig}`),
			write: (input: string | undefined, end: boolean) => void calls.push(`write ${JSON.stringify(input)} ${end}`),
		},
	};
}

test("adopt: output fed from a pane is split into lines, its end is an exit event with the code", async () => {
	const { m, events } = makeManager();
	const { driver } = fakeDriver();
	const dir = mkdtempSync(join(root, "pane-"));
	const p = m.adopt({ command: "make sim", cwd: "/nowhere/remote", logPath: join(dir, "p1.log") }, driver);
	assert.equal(p.external, true);
	assert.equal(p.startedBy, "agent");
	p.feed(Buffer.from("a\r\nb"));
	p.feed(Buffer.from("\r\nc\r\n"));
	p.end(2);
	await until(() => events.some((e) => e.kind === "exit"));
	assert.deepEqual(p.lines.map((l) => l.text), ["a", "b", "c"]);
	assert.equal(p.status, "failed");
	assert.equal(p.exitCode, 2);
	assert.equal(readFileSync(p.logPath, "utf8"), "a\nb\nc\n");
	assert.equal(p.snapshot().startedBy, "agent");
});

test("adopt: kill goes through the driver, SIGTERM then SIGKILL after the grace time", async () => {
	const { m } = makeManager();
	const { driver, calls } = fakeDriver();
	const p = m.adopt({ command: "sleep 30", cwd: "/", logPath: join(mkdtempSync(join(root, "pane-")), "p1.log") }, driver);
	const killed = m.kill(p, "agent", "SIGTERM", 200);
	await sleep(400);
	assert.deepEqual(calls, ["signal SIGTERM", "signal SIGKILL"]);
	p.end(null);
	await killed;
	assert.equal(p.status, "killed");
	assert.equal(p.killedBy, "agent");
});

test("adopt: write goes to the driver", () => {
	const { m } = makeManager();
	const { driver, calls } = fakeDriver();
	const p = m.adopt({ command: "python3", cwd: "/", logPath: join(mkdtempSync(join(root, "pane-")), "p1.log") }, driver);
	p.write("1+1\n", false);
	p.write(undefined, true);
	assert.deepEqual(calls, ['write "1+1\\n" false', "write undefined true"]);
});

test("adopt: shutdown leaves a pane process running and does not signal it", async () => {
	const { m } = makeManager();
	const { driver, calls } = fakeDriver();
	const p = m.adopt({ command: "sleep 30", cwd: "/", logPath: join(mkdtempSync(join(root, "pane-")), "p1.log") }, driver);
	await m.shutdown(100);
	assert.equal(p.status, "running");
	assert.deepEqual(calls, []);
});

test("adopt: exit 130 that the agent did not ask for is a stop by the user", async () => {
	const { m } = makeManager();
	const p = m.adopt({ command: "sleep 30", cwd: "/", logPath: join(mkdtempSync(join(root, "pane-")), "p1.log") }, fakeDriver().driver);
	p.end(130);
	await p.finished;
	assert.equal(p.status, "killed");
	assert.equal(p.killedBy, "user");
	const q = m.adopt({ command: "x", cwd: "/", logPath: join(mkdtempSync(join(root, "pane-")), "p2.log") }, fakeDriver().driver);
	q.end(0, { userStop: true });
	await q.finished;
	assert.equal(q.killedBy, "user");
});

test("adopt: a given id is kept and later ids follow it; startedBy user is recorded", () => {
	const { m } = makeManager();
	const dir = mkdtempSync(join(root, "pane-"));
	const p = m.adopt({ id: "p7", command: "x", cwd: "/", logPath: join(dir, "p7.log"), startedBy: "user" }, fakeDriver().driver);
	assert.equal(p.id, "p7");
	assert.equal(p.snapshot().startedBy, "user");
	const q = m.start({ command: "true", cwd: root });
	assert.equal(q.id, "p8");
});

test("adopt: a log from a keepFrom dir moves to .pi/log when the process ends", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = new ProcessManager({ projectDir: proj, logParent: root, onEvent: () => {} });
	m.start({ command: "true", cwd: root }); // makes the session's own log dir
	const dir = mkdtempSync(join(root, "pane-"));
	m.keepFrom(dir);
	const p = m.adopt({ command: "x", cwd: "/", logPath: join(dir, "p9.log") }, fakeDriver().driver);
	p.feed(Buffer.from("kept\n"));
	p.end(0);
	await p.finished;
	await until(() => p.logPath.includes(join(".pi", "log")));
	assert.equal(readFileSync(p.logPath, "utf8"), "kept\n");
});

test("adopt: when pi exits without shutdown, a pane process is not signalled and its log stays in place", () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const pane = mkdtempSync(join(root, "pane-"));
	const marker = join(pane, "signalled");
	const manager = new URL("../extensions/zellij-shell/manager.ts", import.meta.url).href;
	const script = `
		import { writeFileSync } from "node:fs";
		import { ProcessManager } from ${JSON.stringify(manager)};
		const m = new ProcessManager({ projectDir: ${JSON.stringify(proj)}, logParent: ${JSON.stringify(root)}, onEvent: () => {} });
		m.keepFrom(${JSON.stringify(pane)});
		const driver = { signal: (s) => writeFileSync(${JSON.stringify(marker)}, s), write: () => {} };
		const p = m.adopt({ command: "sim", cwd: "/", logPath: ${JSON.stringify(join(pane, "p1.log"))} }, driver);
		m.start({ command: "sleep 30", cwd: ${JSON.stringify(proj)} });
		p.feed(Buffer.from("still running\\n"));
		setTimeout(() => process.exit(0), 300);
	`;
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(!existsSync(marker), "the pane process was signalled");
	assert.equal(readFileSync(join(pane, "p1.log"), "utf8"), "still running\n");
});

test("adopt: with logDir the log is named after the id; lineBase continues the line numbers of a log", async () => {
	const { m } = makeManager();
	const dir = mkdtempSync(join(root, "pane-"));
	writeFileSync(join(dir, "p3.log"), "one\ntwo\n");
	const p = m.adopt({ id: "p3", command: "x", cwd: "/", logDir: dir, lineBase: 2 }, fakeDriver().driver);
	assert.equal(p.logPath, join(dir, "p3.log"));
	p.feed(Buffer.from("three\n"));
	assert.equal(p.lineCount, 3);
	assert.deepEqual(p.recent().map((l) => [l.n, l.text]), [[3, "three"]]);
	assert.equal(readFileSync(p.logPath, "utf8"), "one\ntwo\nthree\n");
});

test("reserveIds: ids already used by an earlier pi of the session are not handed out again", () => {
	const { m } = makeManager();
	assert.equal(m.lastId, 0);
	m.reserveIds(5);
	assert.equal(m.start({ command: "true", cwd: root }).id, "p6");
	m.reserveIds(2); // never goes back
	assert.equal(m.lastId, 6);
});
