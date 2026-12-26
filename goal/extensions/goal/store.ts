import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type GoalMode = "regular" | "ordered";
export type GoalStatus = "active" | "waiting" | "paused" | "blocked" | "completed";
export type TaskStatus = "pending" | "in_progress" | "waiting" | "done" | "skipped";

export interface GoalTask {
	id: string;
	title: string;
	status: TaskStatus;
	note?: string;
	children?: GoalTask[];
}

export type TaskInput =
	| string
	| {
			title: string;
			status?: TaskStatus;
			note?: string;
			children?: TaskInput[];
	  };

export interface FlattenedTask {
	task: GoalTask;
	depth: number;
	treePrefix: string;
	isParent: boolean;
	leafDone: number;
	leafTotal: number;
}

export interface GoalAuditRecord {
	verdict: "approved" | "rejected" | "verify_failed";
	feedback: string;
	at: number;
}

export interface Goal {
	id: string;
	title: string;
	objective: string;
	mode: GoalMode;
	status: GoalStatus;
	autoContinue: boolean;
	audit: boolean;
	verify?: string;
	lastAudit?: GoalAuditRecord;
	waitReason?: string;
	waitFor?: string[];
	pauseReason?: string;
	blockReason?: string;
	completionSummary?: string;
	tasks: GoalTask[];
	runs: number;
	createdAt: number;
	updatedAt: number;
	completedAt?: number;
}

export interface BgProcInfo {
	id: string;
	name: string;
	alive: boolean;
	status: string;
}

export interface BgEventSummary {
	kind: string;
	process: { id: string; name: string; status?: string };
}

export interface GoalDraft {
	mode: GoalMode;
	seed: string;
	title?: string;
	objective?: string;
	tasks?: TaskInput[];
	verify?: string;
	audit: boolean;
}

export interface CreateGoalInput {
	title?: string;
	objective: string;
	mode?: GoalMode;
	tasks?: TaskInput[];
	autoContinue?: boolean;
	audit?: boolean;
	verify?: string;
}

export interface TaskUpdateInput {
	id: string;
	status: TaskStatus;
	note?: string;
}

export interface ProgressStats {
	total: number;
	done: number;
	skipped: number;
	inProgress: number;
	waiting: number;
	pending: number;
	current?: GoalTask;
	next?: GoalTask;
}

const ACTIVE_DIR = "active";
const ARCHIVED_DIR = "archived";

export function goalsRoot(cwd: string): string {
	return join(cwd, ".pi", "goals");
}

function activeDir(cwd: string): string {
	return join(goalsRoot(cwd), ACTIVE_DIR);
}

function archivedDir(cwd: string): string {
	return join(goalsRoot(cwd), ARCHIVED_DIR);
}

function ensureDir(dir: string): void {
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function atomicWriteJson(filePath: string, data: unknown): void {
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
	renameSync(tmp, filePath);
}

export function deriveTitle(objective: string, maxLen = 64): string {
	const firstLine =
		objective
			.split(/\r?\n/)
			.map((l) => l.trim())
			.find((l) => l.length > 0) ?? "Untitled goal";
	const clean = firstLine.replace(/^#+\s*/, "").replace(/\s+/g, " ");
	return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export function makeGoalId(now = Date.now()): string {
	const d = new Date(now);
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
	const rand = Math.random().toString(36).slice(2, 6);
	return `g-${stamp}-${rand}`;
}

const MAX_TASK_DEPTH = 3;

function validTaskStatus(raw: unknown): TaskStatus {
	if (raw === "done" || raw === "in_progress" || raw === "waiting" || raw === "skipped") return raw;
	return "pending";
}

export function normalizeTasks(raw: TaskInput[] | undefined, idPrefix = "", depth = 0): GoalTask[] {
	if (!raw || raw.length === 0) return [];
	const out: GoalTask[] = [];
	for (const item of raw) {
		const isStr = typeof item === "string";
		const title = (isStr ? item : item?.title ?? "").trim();
		if (!title) continue;
		const id = idPrefix ? `${idPrefix}.${out.length + 1}` : `t${out.length + 1}`;
		const task: GoalTask = {
			id,
			title,
			status: isStr ? "pending" : validTaskStatus(item.status),
		};
		if (!isStr && typeof item.note === "string" && item.note.trim()) {
			task.note = item.note.trim();
		}
		if (!isStr && Array.isArray(item.children) && item.children.length > 0) {
			if (depth + 1 < MAX_TASK_DEPTH) {
				const kids = normalizeTasks(item.children, id, depth + 1);
				if (kids.length > 0) task.children = kids;
			} else {
				out.push(task);
				const flatKids = normalizeTasks(item.children, idPrefix, depth);
				for (const fk of flatKids) {
					fk.id = idPrefix ? `${idPrefix}.${out.length + 1}` : `t${out.length + 1}`;
					out.push(fk);
				}
				continue;
			}
		}
		out.push(task);
	}
	return out;
}

function hydrateTasks(raw: unknown): GoalTask[] {
	if (!Array.isArray(raw)) return [];
	const out: GoalTask[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const obj = item as Partial<GoalTask>;
		if (typeof obj.id !== "string" || typeof obj.title !== "string") continue;
		const task: GoalTask = {
			id: obj.id,
			title: obj.title,
			status: validTaskStatus(obj.status),
		};
		if (typeof obj.note === "string" && obj.note.trim()) task.note = obj.note.trim();
		if (Array.isArray(obj.children) && obj.children.length > 0) {
			const kids = hydrateTasks(obj.children);
			if (kids.length > 0) task.children = kids;
		}
		out.push(task);
	}
	return out;
}

function cloneTasks(tasks: GoalTask[]): GoalTask[] {
	return tasks.map((t) => ({
		...t,
		children: t.children ? cloneTasks(t.children) : undefined,
	}));
}

export function findTask(tasks: GoalTask[], id: string): GoalTask | undefined {
	for (const t of tasks) {
		if (t.id === id) return t;
		if (t.children) {
			const hit = findTask(t.children, id);
			if (hit) return hit;
		}
	}
	return undefined;
}

function leafCounts(tasks: GoalTask[]): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (const t of tasks) {
		if (t.children && t.children.length > 0) {
			const sub = leafCounts(t.children);
			done += sub.done;
			total += sub.total;
		} else {
			total++;
			if (t.status === "done") done++;
		}
	}
	return { done, total };
}

export function flattenTasks(tasks: GoalTask[], depth = 0, ancestorGuides = ""): FlattenedTask[] {
	const out: FlattenedTask[] = [];
	tasks.forEach((task, idx) => {
		const last = idx === tasks.length - 1;
		const branch = depth === 0 ? "" : `${ancestorGuides}${last ? "└─ " : "├─ "}`;
		const isParent = !!(task.children && task.children.length > 0);
		const counts = isParent ? leafCounts(task.children!) : { done: task.status === "done" ? 1 : 0, total: 1 };
		out.push({
			task,
			depth,
			treePrefix: branch,
			isParent,
			leafDone: counts.done,
			leafTotal: counts.total,
		});
		if (isParent) {
			const nextGuides = depth === 0 ? "" : `${ancestorGuides}${last ? "   " : "│  "}`;
			out.push(...flattenTasks(task.children!, depth + 1, nextGuides));
		}
	});
	return out;
}

function rollupParents(tasks: GoalTask[], explicitIds: Set<string>): void {
	for (const t of tasks) {
		if (!t.children || t.children.length === 0) continue;
		rollupParents(t.children, explicitIds);
		if (explicitIds.has(t.id)) continue;
		const statuses = t.children.map((c) => c.status);
		if (statuses.every((s) => s === "done" || s === "skipped") && statuses.some((s) => s === "done")) {
			t.status = "done";
		} else if (statuses.every((s) => s === "skipped")) {
			t.status = "skipped";
		} else if (statuses.some((s) => s === "in_progress")) {
			t.status = "in_progress";
		} else if (statuses.some((s) => s === "waiting") && !statuses.some((s) => s === "pending")) {
			t.status = "waiting";
		} else if (statuses.some((s) => s === "done") && statuses.some((s) => s === "pending" || s === "waiting")) {
			t.status = "in_progress";
		} else if (statuses.every((s) => s === "pending")) {
			t.status = "pending";
		}
	}
}

export function replaceSubtasks(goal: Goal, parentId: string, subtasks: TaskInput[], now = Date.now()): { goal: Goal; found: boolean } {
	const tasks = cloneTasks(goal.tasks);
	const parent = findTask(tasks, parentId);
	if (!parent) return { goal, found: false };
	const depth = parentId.split(".").length;
	const normalized = normalizeTasks(subtasks, parentId, depth);
	parent.children = normalized.length > 0 ? normalized : undefined;
	rollupParents(tasks, new Set());
	return { goal: { ...goal, tasks, updatedAt: now }, found: true };
}

export function createGoal(cwd: string, input: CreateGoalInput, now = Date.now()): Goal {
	const objective = input.objective.trim();
	if (!objective) throw new Error("objective is required");
	const verify = input.verify?.trim() || undefined;
	const goal: Goal = {
		id: makeGoalId(now),
		title: input.title?.trim() || deriveTitle(objective),
		objective,
		mode: input.mode === "ordered" ? "ordered" : "regular",
		status: "active",
		autoContinue: input.autoContinue ?? true,
		audit: input.audit ?? true,
		verify,
		tasks: normalizeTasks(input.tasks),
		runs: 0,
		createdAt: now,
		updatedAt: now,
	};
	saveGoal(cwd, goal);
	return goal;
}

export function saveGoal(cwd: string, goal: Goal): void {
	const dir = goal.status === "completed" ? archivedDir(cwd) : activeDir(cwd);
	ensureDir(dir);
	atomicWriteJson(join(dir, `${goal.id}.json`), goal);
}

function readGoalFile(filePath: string): Goal | undefined {
	if (!existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<Goal>;
		if (!parsed || typeof parsed.id !== "string" || typeof parsed.objective !== "string") return undefined;
		return {
			id: parsed.id,
			title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title : deriveTitle(parsed.objective),
			objective: parsed.objective,
			mode: parsed.mode === "ordered" ? "ordered" : "regular",
			status:
				parsed.status === "waiting" ||
				parsed.status === "paused" ||
				parsed.status === "blocked" ||
				parsed.status === "completed"
					? parsed.status
					: "active",
			autoContinue: typeof parsed.autoContinue === "boolean" ? parsed.autoContinue : true,
			audit: typeof parsed.audit === "boolean" ? parsed.audit : true,
			verify: typeof parsed.verify === "string" && parsed.verify.trim() ? parsed.verify.trim() : undefined,
			lastAudit:
				parsed.lastAudit &&
				typeof parsed.lastAudit === "object" &&
				(parsed.lastAudit.verdict === "approved" ||
					parsed.lastAudit.verdict === "rejected" ||
					parsed.lastAudit.verdict === "verify_failed") &&
				typeof parsed.lastAudit.feedback === "string"
					? {
							verdict: parsed.lastAudit.verdict,
							feedback: parsed.lastAudit.feedback,
							at: typeof parsed.lastAudit.at === "number" ? parsed.lastAudit.at : Date.now(),
						}
					: undefined,
			waitReason: typeof parsed.waitReason === "string" ? parsed.waitReason : undefined,
			waitFor: Array.isArray(parsed.waitFor) ? parsed.waitFor.filter((x): x is string => typeof x === "string" && x.length > 0) : undefined,
			pauseReason: typeof parsed.pauseReason === "string" ? parsed.pauseReason : undefined,
			blockReason: typeof parsed.blockReason === "string" ? parsed.blockReason : undefined,
			completionSummary: typeof parsed.completionSummary === "string" ? parsed.completionSummary : undefined,
			tasks: hydrateTasks(parsed.tasks),
			runs: typeof parsed.runs === "number" && Number.isFinite(parsed.runs) ? parsed.runs : 0,
			createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
			updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
			completedAt: typeof parsed.completedAt === "number" ? parsed.completedAt : undefined,
		};
	} catch {
		return undefined;
	}
}

export function loadActiveGoal(cwd: string, id: string): Goal | undefined {
	return readGoalFile(join(activeDir(cwd), `${id}.json`));
}

export function loadArchivedGoal(cwd: string, id: string): Goal | undefined {
	return readGoalFile(join(archivedDir(cwd), `${id}.json`));
}

function listDir(dir: string): Goal[] {
	if (!existsSync(dir)) return [];
	const out: Goal[] = [];
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".json")) continue;
		const g = readGoalFile(join(dir, name));
		if (g) out.push(g);
	}
	return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function listActiveGoals(cwd: string): Goal[] {
	return listDir(activeDir(cwd));
}

export function listArchivedGoals(cwd: string): Goal[] {
	return listDir(archivedDir(cwd));
}

export function archiveGoal(cwd: string, goal: Goal, summary?: string, now = Date.now()): Goal {
	const updated: Goal = {
		...goal,
		status: "completed",
		autoContinue: false,
		waitReason: undefined,
		waitFor: undefined,
		pauseReason: undefined,
		blockReason: undefined,
		completionSummary: summary?.trim() || goal.completionSummary,
		updatedAt: now,
		completedAt: now,
	};
	ensureDir(archivedDir(cwd));
	atomicWriteJson(join(archivedDir(cwd), `${updated.id}.json`), updated);
	const oldPath = join(activeDir(cwd), `${updated.id}.json`);
	if (existsSync(oldPath)) rmSync(oldPath, { force: true });
	return updated;
}

export function setGoalWaiting(goal: Goal, reason: string, waitFor?: string[], now = Date.now()): Goal {
	const ids = (waitFor ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
	return {
		...goal,
		status: "waiting",
		waitReason: reason.trim() || "waiting for background task",
		waitFor: ids.length > 0 ? [...new Set(ids)] : undefined,
		pauseReason: undefined,
		blockReason: undefined,
		updatedAt: now,
	};
}

export function setGoalPaused(goal: Goal, reason?: string, now = Date.now()): Goal {
	return {
		...goal,
		status: "paused",
		pauseReason: reason?.trim() || undefined,
		waitReason: undefined,
		waitFor: undefined,
		updatedAt: now,
	};
}

export function setGoalBlocked(goal: Goal, reason: string, now = Date.now()): Goal {
	return {
		...goal,
		status: "blocked",
		blockReason: reason.trim() || "blocked",
		waitReason: undefined,
		waitFor: undefined,
		updatedAt: now,
	};
}

export function setGoalActive(goal: Goal, resetRuns = false, now = Date.now()): Goal {
	return {
		...goal,
		status: "active",
		waitReason: undefined,
		waitFor: undefined,
		pauseReason: undefined,
		blockReason: undefined,
		runs: resetRuns ? 0 : goal.runs,
		updatedAt: now,
	};
}

export function applyTaskUpdates(goal: Goal, updates: TaskUpdateInput[], now = Date.now()): { goal: Goal; missing: string[] } {
	const missing: string[] = [];
	const tasks = cloneTasks(goal.tasks);
	const explicitIds = new Set<string>();
	for (const u of updates) {
		const target = findTask(tasks, u.id);
		if (!target) {
			missing.push(u.id);
			continue;
		}
		explicitIds.add(u.id);
		target.status = u.status;
		if (u.note !== undefined) {
			const trimmed = u.note.trim();
			target.note = trimmed || undefined;
		}
	}
	rollupParents(tasks, explicitIds);
	return {
		goal: { ...goal, tasks, updatedAt: now },
		missing,
	};
}

export function goalProgress(goal: Goal): ProgressStats {
	let total = 0;
	let done = 0;
	let skipped = 0;
	let inProgress = 0;
	let waiting = 0;
	let pending = 0;
	let current: GoalTask | undefined;
	let next: GoalTask | undefined;
	const walk = (nodes: GoalTask[]) => {
		for (const t of nodes) {
			if (t.children && t.children.length > 0) {
				walk(t.children);
				continue;
			}
			total++;
			if (t.status === "done") done++;
			else if (t.status === "skipped") skipped++;
			else if (t.status === "in_progress") {
				inProgress++;
				if (!current) current = t;
			} else if (t.status === "waiting") {
				waiting++;
			} else {
				pending++;
				if (!next) next = t;
			}
		}
	};
	walk(goal.tasks);
	return { total, done, skipped, inProgress, waiting, pending, current, next };
}

export function shouldResumeOnBgMessage(
	goal: Goal,
	details: { events?: BgEventSummary[]; checks?: unknown[]; running?: unknown[] } | undefined,
	liveProcs?: BgProcInfo[],
): boolean {
	if (goal.status !== "waiting") return false;
	const events = Array.isArray(details?.events) ? details.events : [];
	if (events.length === 0) return false;
	const waitFor = goal.waitFor ?? [];
	if (waitFor.length === 0) return true;
	const targets = new Set(waitFor);
	for (const e of events) {
		if (targets.has(e.process.id) || targets.has(e.process.name)) return true;
	}
	if (liveProcs) {
		const anyAlive = liveProcs.some((p) => p.alive && (targets.has(p.id) || targets.has(p.name)));
		if (!anyAlive) return true;
	}
	return false;
}

export function formatGoalSummary(goal: Goal, liveProcs?: BgProcInfo[]): string {
	const p = goalProgress(goal);
	const lines: string[] = [
		`Goal [${goal.id}]: ${goal.title}`,
		`Status: ${goal.status} | Mode: ${goal.mode} | Auto-continue: ${goal.autoContinue ? "on" : "off"} | Audit: ${goal.audit ? "on" : "off"}`,
	];
	if (goal.verify) lines.push(`Verify command: ${goal.verify}`);
	if (goal.lastAudit && goal.lastAudit.verdict !== "approved") {
		lines.push(`Last audit (${goal.lastAudit.verdict}): ${goal.lastAudit.feedback}`);
	}
	if (goal.status === "waiting") {
		const waitParts = [goal.waitReason ?? "waiting for background task"];
		if (goal.waitFor && goal.waitFor.length > 0) {
			const statuses = goal.waitFor.map((ref) => {
				const found = liveProcs?.find((pr) => pr.id === ref || pr.name === ref);
				return found ? `${found.id} (${found.status})` : ref;
			});
			waitParts.push(`for: ${statuses.join(", ")}`);
		}
		lines.push(`Waiting: ${waitParts.join(" — ")}`);
	}
	if (goal.status === "paused" && goal.pauseReason) lines.push(`Pause reason: ${goal.pauseReason}`);
	if (goal.status === "blocked" && goal.blockReason) lines.push(`Block reason: ${goal.blockReason}`);
	lines.push(`Objective:\n${goal.objective}`);
	if (p.total > 0) {
		const extras = [
			p.waiting ? `${p.waiting} waiting` : "",
			p.skipped ? `${p.skipped} skipped` : "",
		].filter(Boolean);
		lines.push(`Tasks (${p.done}/${p.total} done${extras.length ? `, ${extras.join(", ")}` : ""}):`);
		const icon: Record<TaskStatus, string> = { done: "✓", in_progress: "▸", waiting: "⏳", pending: "○", skipped: "–" };
		for (const row of flattenTasks(goal.tasks)) {
			const sub = row.isParent ? ` (${row.leafDone}/${row.leafTotal})` : "";
			const note = row.task.note ? ` — ${row.task.note}` : "";
			lines.push(`  ${row.treePrefix}${icon[row.task.status]} [${row.task.id}] ${row.task.title}${sub}${note}`);
		}
	}
	return lines.join("\n");
}

export function formatGoalSystemPrompt(goal: Goal, liveProcs?: BgProcInfo[]): string {
	const modeRule =
		goal.mode === "ordered"
			? "This is an ordered goal: work through the task tree strictly in order without skipping ahead."
			: "This is a flexible task tree: you may advance independent branches in any order. When one branch is waiting on a background task, mark that task `waiting` (with a note naming the process id) and keep working on other non-blocking pending branches.";
	const waitRule =
		"Only when no independent non-blocking tasks remain and you must wait for background processes or subagents to finish, " +
		'call the `goal` tool with `action: "wait"` (passing `reason` and `wait_for` process IDs/names) before ending your turn. ' +
		"While the goal is `waiting`, auto-continue will NOT wake you up; it will automatically resume when the waited background task finishes or matches a watch.";
	const endRule =
		'When all requirements are met, call `goal` with `action: "complete"`. ' +
		'If you genuinely need user input or cannot proceed, call `goal` with `action: "blocked"` and explain why.';
	return [
		"<goal>",
		formatGoalSummary(goal, liveProcs),
		"",
		`Rules:`,
		`- ${modeRule}`,
		`- ${waitRule}`,
		`- ${endRule}`,
		"</goal>",
	].join("\n");
}

export function formatContinuePrompt(goal: Goal): string {
	const p = goalProgress(goal);
	const focus = p.current
		? `Current task: [${p.current.id}] ${p.current.title}.`
		: p.next
			? `Next available task: [${p.next.id}] ${p.next.title}.`
			: p.waiting > 0
				? `${p.waiting} task(s) are waiting and no pending tasks remain.`
				: `Goal: ${goal.title}.`;
	const orderedHint = goal.mode === "ordered" ? " Follow the tasks in order." : "";
	return (
		`[goal] Continue working on the active goal. ${focus}${orderedHint} ` +
		`Update task progress with the \`goal\` tool, call \`goal(action: "wait")\` if no non-blocking tasks remain and you are waiting on background tasks, ` +
		`\`goal(action: "blocked")\` if you need user input, or \`goal(action: "complete")\` when finished.`
	);
}

export function formatDraftSummary(draft: GoalDraft): string {
	const lines: string[] = [`Draft (${draft.mode}) | Audit: ${draft.audit ? "on" : "off"}`];
	if (draft.title) lines.push(`Title: ${draft.title}`);
	if (draft.verify) lines.push(`Verify command: ${draft.verify}`);
	lines.push(`Objective:\n${draft.objective ?? draft.seed}`);
	const normalized = normalizeTasks(draft.tasks);
	if (normalized.length > 0) {
		lines.push("Tasks:");
		for (const row of flattenTasks(normalized)) {
			lines.push(`  ${row.treePrefix}[${row.task.id}] ${row.task.title}`);
		}
	}
	return lines.join("\n");
}

export function formatDraftSystemPrompt(draft: GoalDraft): string {
	const modeHint =
		draft.mode === "ordered"
			? "This will be an ordered goal: propose numbered sequential steps in tasks."
			: "This will be a regular goal: propose clear completion criteria and an optional task list.";
	return [
		"<goal-draft>",
		"You are currently drafting a goal with the user. Do NOT start editing files or executing the goal yet.",
		formatDraftSummary(draft),
		"",
		"Rules:",
		`- ${modeHint}`,
		"- If anything important is ambiguous (scope, acceptance criteria, or verify command), ask concise focused questions first.",
		'- Once the plan is clear, call the `goal` tool with `action: "propose"` (providing `title`, `objective`, `mode`, `tasks`, and optional `verify`/`audit`) so the user can review and confirm it.',
		"- Do not call `action: \"create\"` to bypass confirmation while a draft is open.",
		"</goal-draft>",
	].join("\n");
}
