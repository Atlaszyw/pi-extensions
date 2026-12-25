import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { dock, type DockHandle } from "../../../tui-kit/dock.ts";
import { openFloating } from "../../../tui-kit/window.ts";
import { runIndependentAudit, runVerifyCommand } from "./audit.ts";
import {
	applyTaskUpdates,
	archiveGoal,
	type BgEventSummary,
	type BgProcInfo,
	createGoal,
	formatContinuePrompt,
	formatGoalSummary,
	formatGoalSystemPrompt,
	type Goal,
	listActiveGoals,
	listArchivedGoals,
	loadActiveGoal,
	normalizeTasks,
	saveGoal,
	setGoalActive,
	setGoalBlocked,
	setGoalPaused,
	setGoalWaiting,
	shouldResumeOnBgMessage,
	type TaskStatus,
	type TaskUpdateInput,
} from "./store.ts";
import { goalBar, type GoalBarClick, type GoalTab, GoalWindow } from "./ui.ts";

const FOCUS_ENTRY = "goal-focus";
const CONTINUE_MSG = "goal-continue";
const BG_BRIDGE_KEY = Symbol.for("pi-bg-process.bridge");

interface BgBridgeLike {
	manager(): {
		list(): { id: string; name: string; alive: boolean; status: string }[];
	};
}

function parseNonNegInt(raw: string | undefined, fallback: number): number {
	if (raw === undefined || raw.trim() === "") return fallback;
	const n = Number.parseInt(raw, 10);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const MAX_IDLE_TURNS = parseNonNegInt(process.env.PI_GOAL_MAX_IDLE_TURNS, 3);
const MAX_AUTO_RUNS = parseNonNegInt(process.env.PI_GOAL_MAX_RUNS, 30);
const DEFAULT_AUDIT = process.env.PI_GOAL_AUDIT !== "0" && process.env.PI_GOAL_AUDIT?.toLowerCase() !== "false";
const VERIFY_TIMEOUT_MS = parseNonNegInt(process.env.PI_GOAL_VERIFY_TIMEOUT_S, 120) * 1000;
const AUDIT_TIMEOUT_MS = parseNonNegInt(process.env.PI_GOAL_AUDIT_TIMEOUT_S, 180) * 1000;

function liveBgProcs(): BgProcInfo[] {
	const bridge = (globalThis as Record<symbol, unknown>)[BG_BRIDGE_KEY] as Partial<BgBridgeLike> | undefined;
	if (!bridge || typeof bridge.manager !== "function") return [];
	try {
		return bridge
			.manager()
			.list()
			.map((p) => ({ id: p.id, name: p.name, alive: p.alive, status: p.status }));
	} catch {
		return [];
	}
}

function readFocusedIdFromBranch(ctx: ExtensionContext): string | undefined {
	const branch = ctx.sessionManager.getBranch();
	let found: string | undefined;
	for (const entry of branch) {
		if (entry.type === "custom" && entry.customType === FOCUS_ENTRY) {
			const data = entry.data as { goalId?: string | null } | undefined;
			found = typeof data?.goalId === "string" && data.goalId.length > 0 ? data.goalId : undefined;
		}
	}
	return found;
}

const GoalToolParams = Type.Object({
	action: StringEnum(["status", "create", "update", "task", "wait", "resume", "blocked", "complete"], {
		description:
			"status: inspect focused goal; create: create and focus a goal; update: update title/objective/tasks; " +
			"task: update one or more task statuses; wait: mark goal waiting on background tasks so auto-continue pauses; " +
			"resume: return waiting/paused/blocked goal to active; blocked: stop auto-continue and ask user for help; " +
			"complete: mark goal done and archive it.",
	}),
	title: Type.Optional(Type.String({ description: "Short one-line goal title (for create/update)." })),
	objective: Type.Optional(Type.String({ description: "Full goal objective and completion criteria (for create/update)." })),
	mode: Type.Optional(
		StringEnum(["regular", "ordered"], {
			description: "regular (flexible) or ordered (step-by-step). Default: regular.",
		}),
	),
	tasks: Type.Optional(Type.Array(Type.String(), { description: "Task titles (for create or replacing tasks in update)." })),
	verify: Type.Optional(
		Type.String({
			description: "Optional shell verification command to run before completing (for create/update; pass empty string to clear).",
		}),
	),
	audit: Type.Optional(Type.Boolean({ description: "Enable/disable independent completion audit (for create/update). Default: true." })),
	task_id: Type.Optional(Type.String({ description: "Task id such as t1 (for action: task)." })),
	task_status: Type.Optional(StringEnum(["pending", "in_progress", "done", "skipped"])),
	note: Type.Optional(Type.String({ description: "Short evidence or skip reason (for action: task)." })),
	task_updates: Type.Optional(
		Type.Array(
			Type.Object({
				id: Type.String(),
				status: StringEnum(["pending", "in_progress", "done", "skipped"]),
				note: Type.Optional(Type.String()),
			}),
			{ description: "Batch task updates (for action: task)." },
		),
	),
	reason: Type.Optional(Type.String({ description: "Why the goal is waiting or blocked." })),
	wait_for: Type.Optional(
		Type.Array(Type.String(), {
			description: "Optional bg-process IDs or names being waited on (for action: wait). Auto-resumes when any exits or matches a watch.",
		}),
	),
	summary: Type.Optional(Type.String({ description: "Completion summary (for action: complete)." })),
});

export default function goalExtension(pi: ExtensionAPI) {
	let ui: ExtensionUIContext | undefined;
	let cwd = process.cwd();
	let focusedId: string | undefined;
	let bar: DockHandle<GoalBarClick> | undefined;
	let windowOpen = false;
	let runByUs = false;
	let hadToolCallThisTurn = false;
	let idleTurns = 0;

	function currentGoal(): Goal | undefined {
		if (!focusedId) return undefined;
		const g = loadActiveGoal(cwd, focusedId);
		if (!g) focusedId = undefined;
		return g;
	}

	function setFocus(id: string | undefined): void {
		focusedId = id;
		pi.appendEntry(FOCUS_ENTRY, { goalId: id ?? null });
		syncUi();
	}

	function syncUi(): void {
		if (!ui) return;
		if (!bar) bar = dock<GoalBarClick>(ui, "goal");
		bar.set(
			goalBar({
				focused: () => currentGoal(),
				openCount: () => listActiveGoals(cwd).length,
				liveProcs: () => liveBgProcs(),
				open: () => openWindow(),
			}),
		);
	}

	function openWindow(initialTab?: GoalTab): void {
		if (!ui) return;
		if (windowOpen) return;
		windowOpen = true;
		void openFloating(
			ui,
			{
				steppedAside: "Goal panel closed: something else in pi took the keyboard",
				onClosed: () => {
					windowOpen = false;
					syncUi();
				},
			},
			(deps) =>
				new GoalWindow(
					deps,
					{
						focused: () => currentGoal(),
						activeGoals: () => listActiveGoals(cwd),
						archivedGoals: () => listArchivedGoals(cwd),
						liveProcs: () => liveBgProcs(),
						focus: (id) => {
							const target = loadActiveGoal(cwd, id);
							if (!target) return `Goal ${id} no longer exists`;
							setFocus(target.id);
							return `Focused: ${target.title}`;
						},
						unfocus: () => {
							setFocus(undefined);
							return "Unfocused current goal";
						},
						pause: () => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							saveGoal(cwd, setGoalPaused(g, "paused by user"));
							syncUi();
							return "Goal paused";
						},
						resume: () => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							idleTurns = 0;
							saveGoal(cwd, setGoalActive(g, true));
							syncUi();
							return "Goal resumed";
						},
						toggleAuto: () => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							const next: Goal = { ...g, autoContinue: !g.autoContinue, updatedAt: Date.now() };
							saveGoal(cwd, next);
							syncUi();
							return `Auto-continue ${next.autoContinue ? "on" : "off"}`;
						},
						toggleAudit: () => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							const next: Goal = { ...g, audit: !g.audit, updatedAt: Date.now() };
							saveGoal(cwd, next);
							syncUi();
							return `Independent audit ${next.audit ? "on" : "off"}`;
						},
						complete: () => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							archiveGoal(cwd, g);
							setFocus(undefined);
							return `Completed and archived: ${g.title}`;
						},
						cycleTask: (taskId) => {
							const g = currentGoal();
							if (!g) return "No focused goal";
							const target = g.tasks.find((t) => t.id === taskId);
							if (!target) return `Task ${taskId} not found`;
							const order: TaskStatus[] = ["pending", "in_progress", "done"];
							const idx = order.indexOf(target.status);
							const nextStatus = order[(idx + 1) % order.length]!;
							const res = applyTaskUpdates(g, [{ id: taskId, status: nextStatus }]);
							saveGoal(cwd, res.goal);
							syncUi();
							return `[${taskId}] → ${nextStatus}`;
						},
					},
					initialTab,
				),
		);
	}

	pi.registerMessageRenderer(CONTINUE_MSG, (message, _options, theme) => {
		const details = message.details as { run?: number; goalId?: string } | undefined;
		const runTag = details?.run ? ` (run #${details.run})` : "";
		return new Text(theme.fg("dim", `[goal] auto-continue${runTag}`), 0, 0);
	});

	pi.registerTool({
		name: "goal",
		label: "Goal",
		description:
			"Manage the session's persistent goal and task list. Use action 'wait' before ending your turn whenever you are " +
			"waiting on background processes or background subagents so auto-continue does not wake you repeatedly.",
		parameters: GoalToolParams,
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			cwd = ctx.cwd;
			const action = params.action;

			if (action === "status") {
				const g = currentGoal();
				if (g) {
					return {
						content: [{ type: "text", text: formatGoalSummary(g, liveBgProcs()) }],
						details: { goal: g },
					};
				}
				const open = listActiveGoals(cwd);
				if (open.length === 0) {
					return { content: [{ type: "text", text: "No focused goal and no open goals in this project." }], details: {} };
				}
				const listText = open.map((item) => `- [${item.id}] (${item.status}) ${item.title}`).join("\n");
				return {
					content: [{ type: "text", text: `No goal is currently focused. Open goals:\n${listText}` }],
					details: { open },
				};
			}

			if (action === "create") {
				if (!params.objective?.trim()) {
					throw new Error("objective is required for action: create");
				}
				const created = createGoal(cwd, {
					title: params.title,
					objective: params.objective,
					mode: params.mode,
					tasks: params.tasks,
					verify: params.verify,
					audit: params.audit ?? DEFAULT_AUDIT,
				});
				idleTurns = 0;
				setFocus(created.id);
				return {
					content: [{ type: "text", text: `Created and focused goal.\n\n${formatGoalSummary(created)}` }],
					details: { goal: created },
				};
			}

			const g = currentGoal();
			if (!g) {
				throw new Error("No goal is currently focused. Use action: create or /goal <objective> first.");
			}

			if (action === "update") {
				const next: Goal = {
					...g,
					title: params.title?.trim() || g.title,
					objective: params.objective?.trim() || g.objective,
					mode: params.mode ?? g.mode,
					tasks: params.tasks ? normalizeTasks(params.tasks) : g.tasks,
					verify: params.verify !== undefined ? params.verify.trim() || undefined : g.verify,
					audit: params.audit !== undefined ? params.audit : g.audit,
					updatedAt: Date.now(),
				};
				saveGoal(cwd, next);
				syncUi();
				return {
					content: [{ type: "text", text: `Updated goal.\n\n${formatGoalSummary(next, liveBgProcs())}` }],
					details: { goal: next },
				};
			}

			if (action === "task") {
				const updates: TaskUpdateInput[] = [];
				if (params.task_updates && params.task_updates.length > 0) {
					for (const u of params.task_updates) updates.push({ id: u.id, status: u.status, note: u.note });
				} else if (params.task_id && params.task_status) {
					updates.push({ id: params.task_id, status: params.task_status, note: params.note });
				} else {
					throw new Error("Provide task_id + task_status, or task_updates for action: task");
				}
				const { goal: updated, missing } = applyTaskUpdates(g, updates);
				saveGoal(cwd, updated);
				syncUi();
				const warn = missing.length > 0 ? `\nWarning: unknown task id(s): ${missing.join(", ")}` : "";
				return {
					content: [{ type: "text", text: `Updated tasks.${warn}\n\n${formatGoalSummary(updated, liveBgProcs())}` }],
					details: { goal: updated, missing },
				};
			}

			if (action === "wait") {
				const reason = params.reason?.trim() || "waiting for background task";
				const waiting = setGoalWaiting(g, reason, params.wait_for);
				idleTurns = 0;
				saveGoal(cwd, waiting);
				syncUi();

				const procs = liveBgProcs();
				const notes: string[] = [
					`Goal [${waiting.id}] is now WAITING (${waiting.waitReason}). Auto-continue is suspended until a waited task finishes or the user responds.`,
				];
				if (waiting.waitFor && waiting.waitFor.length > 0 && procs.length > 0) {
					const alreadyDone: string[] = [];
					const running: string[] = [];
					for (const ref of waiting.waitFor) {
						const found = procs.find((p) => p.id === ref || p.name === ref);
						if (!found) continue;
						if (found.alive) running.push(`${found.id} (${found.name})`);
						else alreadyDone.push(`${found.id} (${found.status})`);
					}
					if (running.length > 0) notes.push(`Running: ${running.join(", ")}`);
					if (alreadyDone.length > 0) {
						notes.push(`Note: already finished: ${alreadyDone.join(", ")}. You may inspect their output now or resume.`);
					}
				}
				return {
					content: [{ type: "text", text: notes.join("\n") }],
					details: { goal: waiting },
				};
			}

			if (action === "resume") {
				idleTurns = 0;
				const active = setGoalActive(g, false);
				saveGoal(cwd, active);
				syncUi();
				return {
					content: [{ type: "text", text: `Goal [${active.id}] is now active.\n\n${formatGoalSummary(active)}` }],
					details: { goal: active },
				};
			}

			if (action === "blocked") {
				const reason = params.reason?.trim() || "needs user input";
				const blocked = setGoalBlocked(g, reason);
				idleTurns = 0;
				saveGoal(cwd, blocked);
				syncUi();
				return {
					content: [{ type: "text", text: `Goal [${blocked.id}] marked blocked: ${blocked.blockReason}. Auto-continue stopped.` }],
					details: { goal: blocked },
				};
			}

			if (action === "complete") {
				let working = g;
				const notes: string[] = [];

				if (working.verify) {
					onUpdate?.({
						content: [{ type: "text", text: `Running verify command: ${working.verify}` }],
						details: { phase: "verify", command: working.verify },
					});
					const vres = await runVerifyCommand(working.verify, cwd, signal, VERIFY_TIMEOUT_MS);
					if (!vres.ok) {
						const feedback = `Verify command failed (exit ${String(vres.exitCode)}): ${working.verify}${vres.output ? `\n${vres.output}` : ""}`;
						working = {
							...setGoalActive(working, false),
							lastAudit: { verdict: "verify_failed", feedback, at: Date.now() },
						};
						saveGoal(cwd, working);
						syncUi();
						return {
							content: [
								{
									type: "text",
									text: `Completion rejected — verify command failed. Fix the issues and try again.\n\n${feedback}`,
								},
							],
							details: { goal: working, verified: false, exitCode: vres.exitCode },
						};
					}
					notes.push(`Verify command passed: ${working.verify}`);
				}

				if (working.audit) {
					onUpdate?.({
						content: [{ type: "text", text: "Running independent completion audit..." }],
						details: { phase: "audit" },
					});
					const envModel = process.env.PI_GOAL_AUDIT_MODEL?.trim();
					const auditModel = envModel || ctx.model?.id;
					const auditProvider = envModel ? undefined : ctx.model?.provider;
					const ares = await runIndependentAudit(working, cwd, {
						summary: params.summary,
						provider: auditProvider,
						model: auditModel,
						signal,
						timeoutMs: AUDIT_TIMEOUT_MS,
					});
					if (!ares.approved) {
						working = {
							...setGoalActive(working, false),
							lastAudit: { verdict: "rejected", feedback: ares.feedback, at: Date.now() },
						};
						saveGoal(cwd, working);
						syncUi();
						return {
							content: [
								{
									type: "text",
									text: `Completion rejected by independent auditor. Address the gaps below and call complete again:\n\n${ares.feedback}`,
								},
							],
							details: { goal: working, audited: true, approved: false },
						};
					}
					working = {
						...working,
						lastAudit: { verdict: "approved", feedback: ares.feedback, at: Date.now() },
					};
					notes.push(`Independent audit approved: ${ares.feedback}`);
				}

				const archived = archiveGoal(cwd, working, params.summary);
				idleTurns = 0;
				setFocus(undefined);
				const extra = notes.length > 0 ? `\n${notes.join("\n")}` : "";
				return {
					content: [
						{
							type: "text",
							text: `Goal [${archived.id}] completed and archived: ${archived.title}${archived.completionSummary ? `\nSummary: ${archived.completionSummary}` : ""}${extra}`,
						},
					],
					details: { goal: archived, approved: true },
				};
			}

			throw new Error(`Unknown action: ${String(action)}`);
		},
	});

	pi.registerCommand("goal", {
		description: "Start a goal (/goal <objective>) or open the Goal panel",
		handler: async (args, ctx) => {
			cwd = ctx.cwd;
			const objective = args.trim();
			if (!objective) {
				if (ctx.hasUI) openWindow();
				else {
					const g = currentGoal();
					ctx.ui.notify(g ? formatGoalSummary(g, liveBgProcs()) : "No focused goal", "info");
				}
				return;
			}
			const created = createGoal(cwd, { objective, mode: "regular", audit: DEFAULT_AUDIT });
			idleTurns = 0;
			setFocus(created.id);
			ctx.ui.notify(`Goal started: ${created.title}`, "info");
			pi.sendUserMessage(
				`Start working on the focused goal: ${created.objective}\nBreak it into tasks using the \`goal\` tool if helpful, then begin executing.`,
			);
		},
	});

	pi.registerCommand("goal-ordered", {
		description: "Start an ordered step-by-step goal (/goal-ordered <objective>)",
		handler: async (args, ctx) => {
			cwd = ctx.cwd;
			const objective = args.trim();
			if (!objective) {
				ctx.ui.notify("Usage: /goal-ordered <objective>", "warning");
				return;
			}
			const created = createGoal(cwd, { objective, mode: "ordered", audit: DEFAULT_AUDIT });
			idleTurns = 0;
			setFocus(created.id);
			ctx.ui.notify(`Ordered goal started: ${created.title}`, "info");
			pi.sendUserMessage(
				`Start working on the ordered goal: ${created.objective}\nDefine the ordered steps via the \`goal\` tool, then execute them strictly in order.`,
			);
		},
	});

	pi.registerCommand("goal-pause", {
		description: "Pause the focused goal",
		handler: async (args, ctx) => {
			cwd = ctx.cwd;
			const g = currentGoal();
			if (!g) {
				ctx.ui.notify("No focused goal to pause", "warning");
				return;
			}
			saveGoal(cwd, setGoalPaused(g, args.trim() || "paused by user"));
			syncUi();
			ctx.ui.notify(`Paused goal: ${g.title}`, "info");
		},
	});

	pi.registerCommand("goal-resume", {
		description: "Resume a paused, waiting, or blocked goal (optionally with instructions)",
		handler: async (args, ctx) => {
			cwd = ctx.cwd;
			const g = currentGoal();
			if (!g) {
				ctx.ui.notify("No focused goal to resume", "warning");
				return;
			}
			idleTurns = 0;
			const active = setGoalActive(g, true);
			saveGoal(cwd, active);
			syncUi();
			ctx.ui.notify(`Resumed goal: ${active.title}`, "info");
			const extra = args.trim();
			pi.sendUserMessage(extra ? `${extra}\n\nContinue working on the resumed goal.` : "Resume working on the focused goal.");
		},
	});

	pi.registerCommand("goal-clear", {
		description: "Archive and clear the focused goal",
		handler: async (_args, ctx) => {
			cwd = ctx.cwd;
			const g = currentGoal();
			if (!g) {
				ctx.ui.notify("No focused goal to clear", "warning");
				return;
			}
			archiveGoal(cwd, g, "cleared by user");
			idleTurns = 0;
			setFocus(undefined);
			ctx.ui.notify(`Archived goal: ${g.title}`, "info");
		},
	});

	pi.registerCommand("goal-focus", {
		description: "Open the Goal panel to switch between open goals",
		handler: async (_args, ctx) => {
			cwd = ctx.cwd;
			if (ctx.hasUI) openWindow("all");
		},
	});

	pi.registerCommand("goal-verify", {
		description: "Set or clear the verify command for the focused goal (/goal-verify <cmd> | clear)",
		handler: async (args, ctx) => {
			cwd = ctx.cwd;
			const g = currentGoal();
			if (!g) {
				ctx.ui.notify("No focused goal", "warning");
				return;
			}
			const cmd = args.trim();
			if (!cmd) {
				ctx.ui.notify(g.verify ? `Verify command: ${g.verify}` : "No verify command set", "info");
				return;
			}
			const nextVerify = cmd === "clear" || cmd === "off" || cmd === "none" ? undefined : cmd;
			saveGoal(cwd, { ...g, verify: nextVerify, updatedAt: Date.now() });
			syncUi();
			ctx.ui.notify(nextVerify ? `Verify command set: ${nextVerify}` : "Verify command cleared", "info");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		cwd = ctx.cwd;
		ui = ctx.hasUI ? ctx.ui : undefined;
		focusedId = readFocusedIdFromBranch(ctx);
		idleTurns = 0;
		runByUs = false;
		hadToolCallThisTurn = false;
		syncUi();
	});

	pi.on("session_tree", (_event, ctx) => {
		cwd = ctx.cwd;
		focusedId = readFocusedIdFromBranch(ctx);
		syncUi();
	});

	pi.on("input", (event) => {
		if (event.source !== "extension") {
			idleTurns = 0;
		}
		return { action: "continue" as const };
	});

	pi.on("tool_call", () => {
		hadToolCallThisTurn = true;
	});

	pi.on("before_agent_start", (event) => {
		hadToolCallThisTurn = false;
		runByUs = event.messageType === "custom" && event.message.customType === CONTINUE_MSG;

		let g = currentGoal();
		if (g) {
			if (event.messageType === "user") {
				idleTurns = 0;
				if (g.status === "waiting") {
					g = setGoalActive(g, true);
					saveGoal(cwd, g);
					syncUi();
				} else if (g.status === "active" && g.runs > 0) {
					g = { ...g, runs: 0, updatedAt: Date.now() };
					saveGoal(cwd, g);
					syncUi();
				}
			} else if (event.messageType === "custom" && event.message.customType === "bg-process") {
				if (g.status === "waiting") {
					const details = event.message.details as
						| { events?: BgEventSummary[]; checks?: unknown[]; running?: unknown[] }
						| undefined;
					if (shouldResumeOnBgMessage(g, details, liveBgProcs())) {
						g = setGoalActive(g, false);
						idleTurns = 0;
						saveGoal(cwd, g);
						syncUi();
					}
				}
			}
		}

		const { goal: _stale, ...sections } = event.systemPromptOptions.sections ?? {};
		if (g && g.status !== "completed") {
			event.systemPromptOptions.sections = {
				...sections,
				goal: formatGoalSystemPrompt(g, liveBgProcs()),
			};
		} else {
			event.systemPromptOptions.sections = sections;
		}
	});

	pi.on("agent_settled", (event) => {
		const g = currentGoal();
		if (!g) {
			runByUs = false;
			return;
		}

		if (event.aborted) {
			if (g.status === "active") {
				saveGoal(cwd, setGoalPaused(g, "interrupted by user"));
				syncUi();
				ui?.notify(`Goal paused (interrupted): ${g.title}`, "info");
			}
			runByUs = false;
			return;
		}

		if (g.status !== "active" || !g.autoContinue) {
			runByUs = false;
			syncUi();
			return;
		}

		if (runByUs && !hadToolCallThisTurn) {
			idleTurns++;
		} else {
			idleTurns = 0;
		}

		if (MAX_IDLE_TURNS > 0 && idleTurns >= MAX_IDLE_TURNS) {
			saveGoal(cwd, setGoalPaused(g, `paused after ${idleTurns} idle turns with no tool calls`));
			syncUi();
			ui?.notify(`Goal paused after ${idleTurns} idle turns: ${g.title}`, "warning");
			runByUs = false;
			return;
		}

		if (MAX_AUTO_RUNS > 0 && g.runs >= MAX_AUTO_RUNS) {
			saveGoal(cwd, setGoalPaused(g, `reached autonomous run limit (${MAX_AUTO_RUNS})`));
			syncUi();
			ui?.notify(`Goal paused at ${MAX_AUTO_RUNS} autonomous runs; use /goal-resume to continue`, "warning");
			runByUs = false;
			return;
		}

		const next: Goal = { ...g, runs: g.runs + 1, updatedAt: Date.now() };
		saveGoal(cwd, next);
		syncUi();
		runByUs = false;

		pi.sendMessage(
			{
				customType: CONTINUE_MSG,
				content: formatContinuePrompt(next),
				display: true,
				details: { goalId: next.id, run: next.runs },
			},
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	});

	pi.on("session_shutdown", () => {
		bar?.set(undefined);
		bar = undefined;
		ui = undefined;
		windowOpen = false;
		runByUs = false;
		hadToolCallThisTurn = false;
		idleTurns = 0;
	});
}
