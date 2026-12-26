import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { parseAuditVerdict, runVerifyCommand } from "../extensions/goal/audit.ts";
import {
	applyTaskUpdates,
	archiveGoal,
	createGoal,
	findTask,
	flattenTasks,
	formatGoalSummary,
	formatGoalSystemPrompt,
	goalProgress,
	listActiveGoals,
	listArchivedGoals,
	loadActiveGoal,
	loadArchivedGoal,
	replaceSubtasks,
	saveGoal,
	setGoalActive,
	setGoalBlocked,
	setGoalPaused,
	setGoalWaiting,
	shouldResumeOnBgMessage,
} from "../extensions/goal/store.ts";

const skipPi = process.env.TUI_KIT_PI ? false : "pi not found (set PI_NODE_MODULES)";
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never;

function withTempDir(fn: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "pi-goal-test-"));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("create, load, update tasks, and archive a goal", () => {
	withTempDir((dir) => {
		const created = createGoal(dir, {
			objective: "Add CSV export\nWith full tests",
			tasks: ["Inspect data", "Implement exporter", "Write tests"],
		});
		assert.equal(created.title, "Add CSV export");
		assert.equal(created.status, "active");
		assert.equal(created.tasks.length, 3);
		assert.equal(created.tasks[0]!.id, "t1");

		const loaded = loadActiveGoal(dir, created.id);
		assert.ok(loaded);
		assert.equal(loaded.objective, "Add CSV export\nWith full tests");

		const { goal: updated, missing } = applyTaskUpdates(loaded, [
			{ id: "t1", status: "done", note: "checked schema" },
			{ id: "t2", status: "in_progress" },
			{ id: "t99", status: "done" },
		]);
		assert.deepEqual(missing, ["t99"]);
		saveGoal(dir, updated);

		const prog = goalProgress(updated);
		assert.equal(prog.done, 1);
		assert.equal(prog.inProgress, 1);
		assert.equal(prog.pending, 1);
		assert.equal(prog.current?.id, "t2");
		assert.equal(prog.next?.id, "t3");

		assert.equal(listActiveGoals(dir).length, 1);
		const archived = archiveGoal(dir, updated, "all tests green");
		assert.equal(archived.status, "completed");
		assert.equal(listActiveGoals(dir).length, 0);
		assert.equal(listArchivedGoals(dir).length, 1);
		assert.equal(loadArchivedGoal(dir, created.id)?.completionSummary, "all tests green");
	});
});

test("waiting state transitions and bg-process resume rules", () => {
	withTempDir((dir) => {
		const g = createGoal(dir, { objective: "Run regression" });
		const waitingAll = setGoalWaiting(g, "waiting for sim", undefined);
		assert.equal(waitingAll.status, "waiting");
		assert.equal(waitingAll.waitReason, "waiting for sim");
		assert.equal(waitingAll.waitFor, undefined);

		assert.equal(shouldResumeOnBgMessage(waitingAll, { checks: [{ id: "p1" }] }), false);
		assert.equal(shouldResumeOnBgMessage(waitingAll, { running: [{ id: "p1" }] }), false);
		assert.equal(
			shouldResumeOnBgMessage(waitingAll, { events: [{ kind: "exit", process: { id: "p1", name: "sim" } }] }),
			true,
		);

		const waitingSpecific = setGoalWaiting(g, "waiting for p1", ["p1"]);
		assert.deepEqual(waitingSpecific.waitFor, ["p1"]);

		assert.equal(
			shouldResumeOnBgMessage(
				waitingSpecific,
				{ events: [{ kind: "exit", process: { id: "p2", name: "lint" } }] },
				[
					{ id: "p1", name: "sim", alive: true, status: "running" },
					{ id: "p2", name: "lint", alive: false, status: "exited" },
				],
			),
			false,
		);

		assert.equal(
			shouldResumeOnBgMessage(
				waitingSpecific,
				{ events: [{ kind: "exit", process: { id: "p1", name: "sim" } }] },
				[{ id: "p1", name: "sim", alive: false, status: "exited" }],
			),
			true,
		);

		assert.equal(
			shouldResumeOnBgMessage(
				waitingSpecific,
				{ events: [{ kind: "match", process: { id: "p2", name: "other" } }] },
				[{ id: "p1", name: "sim", alive: false, status: "exited" }],
			),
			true,
		);

		const paused = setGoalPaused(waitingSpecific, "user pause");
		assert.equal(paused.status, "paused");
		assert.equal(paused.waitFor, undefined);

		const blocked = setGoalBlocked(paused, "missing credential");
		assert.equal(blocked.status, "blocked");
		assert.equal(blocked.blockReason, "missing credential");

		const resumed = setGoalActive(blocked, true);
		assert.equal(resumed.status, "active");
		assert.equal(resumed.runs, 0);
		assert.equal(resumed.blockReason, undefined);
	});
});

test("system prompt includes waiting guidance and live process status", () => {
	withTempDir((dir) => {
		const g = setGoalWaiting(createGoal(dir, { objective: "Verify build", mode: "ordered" }), "waiting for build", ["p1"]);
		const prompt = formatGoalSystemPrompt(g, [{ id: "p1", name: "build", alive: true, status: "running" }]);
		assert.ok(prompt.includes("<goal>"));
		assert.ok(prompt.includes("p1 (running)"));
		assert.ok(prompt.includes('action: "wait"'));
		assert.ok(prompt.includes("ordered goal"));
	});
});

test("goalBar and GoalWindow render waiting status and handle actions", { skip: skipPi }, async () => {
	const { goalBar, GoalWindow } = await import("../extensions/goal/ui.ts");
	const { createGoal: mk } = await import("../extensions/goal/store.ts");
	withTempDir((dir) => {
		let g = setGoalWaiting(mk(dir, { objective: "Run sims", tasks: ["compile", "simulate"] }), "waiting for sim", ["p1"]);
		let opened = false;
		const barItem = goalBar({
			focused: () => g,
			draft: () => undefined,
			openCount: () => 1,
			liveProcs: () => [{ id: "p1", name: "sim", alive: true, status: "running" }],
			open: () => {
				opened = true;
			},
		});
		const segText = barItem.segs().map((s) => s.text).join(" ");
		assert.ok(segText.includes("[Goal]"));
		assert.ok(segText.includes("waiting 0/2"));
		assert.ok(segText.includes("p1"));
		barItem.act("open");
		assert.equal(opened, true);

		const fakeTui = { terminal: { rows: 30 }, mode: "fullscreen", requestRender() {} } as never;
		const keys = { matches: () => false, keys: () => [] };
		const win = new GoalWindow(
			{ tui: fakeTui, theme, keys, done: () => {} },
			{
				focused: () => g,
				activeGoals: () => [g],
				archivedGoals: () => [],
				liveProcs: () => [{ id: "p1", name: "sim", alive: true, status: "running" }],
				focus: () => "focused",
				unfocus: () => "unfocused",
				pause: () => {
					g = setGoalPaused(g, "paused");
					return "paused";
				},
				resume: () => {
					g = setGoalActive(g, true);
					return "resumed";
				},
				toggleAuto: () => {
					g = { ...g, autoContinue: !g.autoContinue };
					return "toggled";
				},
				toggleAudit: () => {
					g = { ...g, audit: !g.audit };
					return "toggled audit";
				},
				complete: () => "completed",
			},
		);
		try {
			const rendered = win.render(80).map(plain).join("\n");
			assert.ok(rendered.includes("waiting"));
			assert.ok(rendered.includes("p1 running"));
			assert.ok(rendered.includes("[Resume]"));
			assert.ok(rendered.includes("[Audit: on]"));
			assert.ok(rendered.includes("[t1] compile"));
		} finally {
			win.dispose();
		}
	});
});

test("extension lifecycle: waiting suppresses auto-continue, periodic check stays waiting, bg exit resumes", { skip: skipPi }, async () => {
	const { default: goalExtension } = await import("../extensions/goal/index.ts");
	const dir = mkdtempSync(join(tmpdir(), "pi-goal-ext-"));
	try {
		const handlers = new Map<string, ((...args: any[]) => any)[]>();
		let toolExec: ((id: string, params: any, sig: any, upd: any, ctx: any) => Promise<any>) | undefined;
		const sentMessages: { msg: any; opts: any }[] = [];
		const entries: { customType: string; data: any }[] = [];

		const fakePi = {
			on(event: string, fn: (...args: any[]) => any) {
				const list = handlers.get(event) ?? [];
				list.push(fn);
				handlers.set(event, list);
			},
			registerTool(def: any) {
				toolExec = def.execute;
			},
			registerCommand() {},
			registerMessageRenderer() {},
			appendEntry(customType: string, data: any) {
				entries.push({ customType, data });
			},
			sendMessage(msg: any, opts: any) {
				sentMessages.push({ msg, opts });
			},
			sendUserMessage() {},
		};

		goalExtension(fakePi as never);

		const ctx = {
			cwd: dir,
			hasUI: false,
			sessionManager: {
				getBranch: () => entries.map((e) => ({ type: "custom", customType: e.customType, data: e.data })),
			},
		};
		for (const fn of handlers.get("session_start") ?? []) fn({}, ctx);

		await toolExec!("c1", { action: "create", objective: "Run long sim", tasks: ["start sim", "analyze"] }, undefined, undefined, ctx);

		const before1 = { messageType: "user", systemPromptOptions: { sections: {} as Record<string, string> } };
		for (const fn of handlers.get("before_agent_start") ?? []) fn(before1, ctx);
		assert.ok(before1.systemPromptOptions.sections.goal?.includes("Run long sim"));

		await toolExec!("c2", { action: "wait", reason: "waiting for sim p1", wait_for: ["p1"] }, undefined, undefined, ctx);

		for (const fn of handlers.get("agent_settled") ?? []) fn({ aborted: false }, ctx);
		assert.equal(sentMessages.length, 0);

		const beforeCheck = {
			messageType: "custom",
			message: { customType: "bg-process", details: { checks: [{ id: "p1" }] } },
			systemPromptOptions: { sections: {} as Record<string, string> },
		};
		for (const fn of handlers.get("before_agent_start") ?? []) fn(beforeCheck, ctx);
		assert.ok(beforeCheck.systemPromptOptions.sections.goal?.includes("Status: waiting"));

		for (const fn of handlers.get("agent_settled") ?? []) fn({ aborted: false }, ctx);
		assert.equal(sentMessages.length, 0);

		const beforeExit = {
			messageType: "custom",
			message: { customType: "bg-process", details: { events: [{ kind: "exit", process: { id: "p1", name: "sim" } }] } },
			systemPromptOptions: { sections: {} as Record<string, string> },
		};
		for (const fn of handlers.get("before_agent_start") ?? []) fn(beforeExit, ctx);
		assert.ok(beforeExit.systemPromptOptions.sections.goal?.includes("Status: active"));

		for (const fn of handlers.get("tool_call") ?? []) fn({ toolName: "read" }, ctx);
		for (const fn of handlers.get("agent_settled") ?? []) fn({ aborted: false }, ctx);
		assert.equal(sentMessages.length, 1);
		assert.equal(sentMessages[0]!.msg.customType, "goal-continue");
		assert.equal(sentMessages[0]!.opts.triggerTurn, true);

		for (const fn of handlers.get("session_shutdown") ?? []) fn({}, ctx);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("parseAuditVerdict and runVerifyCommand", async () => {
	assert.equal(parseAuditVerdict("Looks great.\n<approved/>").approved, true);
	const rej = parseAuditVerdict("Checked files.\n<rejected>\n- missing test\n</rejected>");
	assert.equal(rej.approved, false);
	assert.ok(rej.feedback.includes("missing test"));
	assert.equal(parseAuditVerdict("No tag here").approved, false);
	assert.equal(parseAuditVerdict("").approved, false);

	const dir = mkdtempSync(join(tmpdir(), "pi-goal-verify-"));
	try {
		const okRes = await runVerifyCommand("echo verify-ok", dir);
		assert.equal(okRes.ok, true);
		assert.equal(okRes.exitCode, 0);
		assert.ok(okRes.output.includes("verify-ok"));

		const failRes = await runVerifyCommand("echo verify-bad >&2; exit 2", dir);
		assert.equal(failRes.ok, false);
		assert.equal(failRes.exitCode, 2);
		assert.ok(failRes.output.includes("verify-bad"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("complete runs verify command and independent auditor before archiving", { skip: skipPi }, async () => {
	const { default: goalExtension } = await import("../extensions/goal/index.ts");
	const dir = mkdtempSync(join(tmpdir(), "pi-goal-audit-"));
	const prevBin = process.env.PI_GOAL_PI_BIN;
	try {
		const fakePiBin = join(dir, "fake-pi.sh");
		const flagFile = join(dir, "approve.flag");
		writeFileSync(
			fakePiBin,
			`#!/bin/sh\nif [ -f "${flagFile}" ]; then\n  echo "All checks passed."\n  echo "<approved/>"\nelse\n  echo "<rejected>"\n  echo "- missing approve.flag"\n  echo "</rejected>"\nfi\n`,
			"utf8",
		);
		chmodSync(fakePiBin, 0o755);
		process.env.PI_GOAL_PI_BIN = fakePiBin;

		const handlers = new Map<string, ((...args: any[]) => any)[]>();
		let toolExec: ((id: string, params: any, sig: any, upd: any, ctx: any) => Promise<any>) | undefined;
		const entries: { customType: string; data: any }[] = [];

		goalExtension({
			on(event: string, fn: (...args: any[]) => any) {
				const list = handlers.get(event) ?? [];
				list.push(fn);
				handlers.set(event, list);
			},
			registerTool(def: any) {
				toolExec = def.execute;
			},
			registerCommand() {},
			registerMessageRenderer() {},
			appendEntry(customType: string, data: any) {
				entries.push({ customType, data });
			},
			sendMessage() {},
			sendUserMessage() {},
		} as never);

		const ctx = {
			cwd: dir,
			hasUI: false,
			sessionManager: {
				getBranch: () => entries.map((e) => ({ type: "custom", customType: e.customType, data: e.data })),
			},
		};
		for (const fn of handlers.get("session_start") ?? []) fn({}, ctx);

		await toolExec!(
			"c1",
			{ action: "create", objective: "Create ok.txt and approve.flag", verify: "test -f ok.txt" },
			undefined,
			undefined,
			ctx,
		);

		const r1 = await toolExec!("c2", { action: "complete", summary: "done" }, undefined, undefined, ctx);
		assert.ok(r1.content[0].text.includes("verify command failed"));
		assert.equal(listActiveGoals(dir).length, 1);
		assert.equal(listActiveGoals(dir)[0]!.lastAudit?.verdict, "verify_failed");

		writeFileSync(join(dir, "ok.txt"), "ok\n", "utf8");
		const r2 = await toolExec!("c3", { action: "complete", summary: "created ok.txt" }, undefined, undefined, ctx);
		assert.ok(r2.content[0].text.includes("rejected by independent auditor"));
		assert.ok(r2.content[0].text.includes("missing approve.flag"));
		assert.equal(listActiveGoals(dir).length, 1);
		assert.equal(listActiveGoals(dir)[0]!.lastAudit?.verdict, "rejected");

		writeFileSync(flagFile, "1\n", "utf8");
		const r3 = await toolExec!("c4", { action: "complete", summary: "both files ready" }, undefined, undefined, ctx);
		assert.ok(r3.content[0].text.includes("completed and archived"));
		assert.equal(listActiveGoals(dir).length, 0);
		assert.equal(listArchivedGoals(dir).length, 1);
		assert.equal(listArchivedGoals(dir)[0]!.lastAudit?.verdict, "approved");

		for (const fn of handlers.get("session_shutdown") ?? []) fn({}, ctx);
	} finally {
		if (prevBin === undefined) delete process.env.PI_GOAL_PI_BIN;
		else process.env.PI_GOAL_PI_BIN = prevBin;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("draft flow: /goal enters draft, DraftConfirmWindow confirms or continues chatting", { skip: skipPi }, async () => {
	const { default: goalExtension } = await import("../extensions/goal/index.ts");
	const { DraftConfirmWindow } = await import("../extensions/goal/ui.ts");
	const dir = mkdtempSync(join(tmpdir(), "pi-goal-draft-"));
	try {
		const fakeTui = { terminal: { rows: 30 }, mode: "fullscreen", requestRender() {} } as never;
		const keys = { matches: (_d: string, _id: string) => false, keys: () => [] };
		let decided: { decision: string; audit: boolean } | undefined;
		const win = new DraftConfirmWindow(
			{ tui: fakeTui, theme, keys, close: () => {} },
			{ mode: "ordered", seed: "migrate auth", title: "Migrate auth", objective: "Step 1\nStep 2", tasks: ["Step 1", "Step 2"], audit: true, verify: "npm test" },
			(d, updated) => {
				decided = { decision: d, audit: updated.audit };
			},
		);
		const text = win.render(80).map(plain).join("\n");
		assert.ok(text.includes("[Confirm & Start]"));
		assert.ok(text.includes("[Audit: on]"));
		assert.ok(text.includes("[Continue chatting]"));
		assert.ok(text.includes("[Cancel draft]"));
		assert.ok(text.includes("Verify: npm test"));
		assert.ok(text.includes("[t1] Step 1"));
		win.dispose();
		assert.equal(decided, undefined);

		const handlers = new Map<string, ((...args: any[]) => any)[]>();
		const commands = new Map<string, (args: string, ctx: any) => Promise<void>>();
		let toolExec: ((id: string, params: any, sig: any, upd: any, ctx: any) => Promise<any>) | undefined;
		const entries: { customType: string; data: any }[] = [];
		const sentMessages: any[] = [];
		let uiDecision: "chat" | "confirm" | "cancel" = "chat";

		goalExtension({
			on(event: string, fn: (...args: any[]) => any) {
				const list = handlers.get(event) ?? [];
				list.push(fn);
				handlers.set(event, list);
			},
			registerTool(def: any) {
				toolExec = def.execute;
			},
			registerCommand(name: string, def: any) {
				commands.set(name, def.handler);
			},
			registerMessageRenderer() {},
			appendEntry(customType: string, data: any) {
				entries.push({ customType, data });
			},
			sendMessage(msg: any) {
				sentMessages.push(msg);
			},
			sendUserMessage() {},
		} as never);

		const fakeUi = {
			notify() {},
			setWidget() {},
			onTerminalInput: () => () => {},
			custom(factory: any) {
				const keybindings = {
					matches: (data: string, id: string) =>
						(id === "tui.select.confirm" && data === "\r") || false,
					getKeys: () => [],
				};
				return new Promise<void>((resolve) => {
					const comp = factory(fakeTui, theme, keybindings, () => resolve());
					comp.render(80);
					if (uiDecision === "confirm") {
						comp.handleInput("\r");
					} else if (uiDecision === "chat") {
						comp.handleInput("\x1b");
					} else {
						const lines = comp.render(80).map(plain);
						const rowIdx = lines.findIndex((l: string) => l.includes("[Cancel draft]"));
						const colIdx = lines[rowIdx].indexOf("[Cancel draft]");
						comp.handleMouse({ type: "press", x: colIdx + 2, y: rowIdx, button: "left" });
						comp.handleMouse({ type: "click", x: colIdx + 2, y: rowIdx, button: "left" });
					}
					comp.dispose();
				});
			},
		};

		const ctx = {
			cwd: dir,
			hasUI: true,
			ui: fakeUi,
			sessionManager: {
				getBranch: () => entries.map((e) => ({ type: "custom", customType: e.customType, data: e.data })),
			},
		};
		for (const fn of handlers.get("session_start") ?? []) fn({}, ctx);

		await commands.get("goal")!("Add export feature", ctx);
		assert.equal(listActiveGoals(dir).length, 0);

		const beforeDraft = { messageType: "user", systemPromptOptions: { sections: {} as Record<string, string> } };
		for (const fn of handlers.get("before_agent_start") ?? []) fn(beforeDraft, ctx);
		assert.ok(beforeDraft.systemPromptOptions.sections.goal?.includes("<goal-draft>"));

		for (const fn of handlers.get("agent_settled") ?? []) fn({ aborted: false }, ctx);
		assert.equal(sentMessages.length, 0);

		uiDecision = "chat";
		const rChat = await toolExec!(
			"p1",
			{ action: "propose", objective: "Add CSV export", tasks: ["Implement", "Test"] },
			undefined,
			undefined,
			ctx,
		);
		assert.ok(rChat.content[0].text.includes("continue refining"));
		assert.equal(listActiveGoals(dir).length, 0);

		uiDecision = "confirm";
		const rConfirm = await toolExec!(
			"p2",
			{ action: "propose", objective: "Add CSV export with docs", tasks: ["Implement", "Test", "Docs"] },
			undefined,
			undefined,
			ctx,
		);
		assert.ok(rConfirm.content[0].text.includes("User confirmed"));
		assert.equal(listActiveGoals(dir).length, 1);
		assert.equal(listActiveGoals(dir)[0]!.tasks.length, 3);

		for (const fn of handlers.get("session_shutdown") ?? []) fn({}, ctx);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("multi-way task tree: hierarchical IDs, parent rollup, partial waiting, and replaceSubtasks", () => {
	withTempDir((dir) => {
		const g = createGoal(dir, {
			objective: "Verify block",
			tasks: [
				{
					title: "Regression",
					children: [{ title: "Compile" }, { title: "Run sim" }],
				},
				{
					title: "Docs",
					children: [{ title: "Update README" }],
				},
			],
		});

		const flat = flattenTasks(g.tasks);
		assert.equal(flat.length, 5);
		assert.equal(flat[0]!.task.id, "t1");
		assert.equal(flat[1]!.task.id, "t1.1");
		assert.equal(flat[2]!.task.id, "t1.2");
		assert.equal(flat[3]!.task.id, "t2");
		assert.equal(flat[4]!.task.id, "t2.1");

		let p = goalProgress(g);
		assert.equal(p.total, 3);
		assert.equal(p.done, 0);

		const step1 = applyTaskUpdates(g, [
			{ id: "t1.1", status: "done" },
			{ id: "t1.2", status: "waiting", note: "waiting for p1" },
		]).goal;
		assert.equal(findTask(step1.tasks, "t1")?.status, "waiting");
		p = goalProgress(step1);
		assert.equal(p.done, 1);
		assert.equal(p.waiting, 1);
		assert.equal(p.pending, 1);
		assert.equal(p.next?.id, "t2.1");

		const summary = formatGoalSummary(step1);
		assert.ok(summary.includes("└─ ⏳ [t1.2] Run sim — waiting for p1"));
		assert.ok(summary.includes("[t1] Regression (1/2)"));

		const expanded = replaceSubtasks(step1, "t2", [{ title: "Update README" }, { title: "Add examples" }]);
		assert.equal(expanded.found, true);
		assert.equal(findTask(expanded.goal.tasks, "t2.2")?.title, "Add examples");

		const finished = applyTaskUpdates(expanded.goal, [
			{ id: "t1.2", status: "done" },
			{ id: "t2.1", status: "done" },
			{ id: "t2.2", status: "done" },
		]).goal;
		assert.equal(findTask(finished.tasks, "t1")?.status, "done");
		assert.equal(findTask(finished.tasks, "t2")?.status, "done");
		assert.equal(goalProgress(finished).done, 4);
		assert.equal(goalProgress(finished).total, 4);
	});
});
