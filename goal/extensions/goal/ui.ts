import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

import type { DockItem } from "../../../tui-kit/dock.ts";
import { type BodyLine, clean, cleanLabel, drawRow, measure } from "../../../tui-kit/draw.ts";
import type { KeyGroup } from "../../../tui-kit/keys.ts";
import { button, flow, type Hit, label, type Seg, type SegStyle, tab } from "../../../tui-kit/layout.ts";
import { FloatingWindow, type Screen, type WindowDeps } from "../../../tui-kit/window.ts";
import {
	type BgProcInfo,
	deriveTitle,
	flattenTasks,
	type Goal,
	type GoalDraft,
	goalProgress,
	type GoalStatus,
	normalizeTasks,
	type TaskStatus,
} from "./store.ts";

export type GoalBarClick = "open";

export interface GoalBarHost {
	focused(): Goal | undefined;
	draft(): GoalDraft | undefined;
	openCount(): number;
	liveProcs(): BgProcInfo[];
	open(): void;
}

const STATUS_BADGE: Record<GoalStatus, { icon: string; text: string; style: SegStyle }> = {
	active: { icon: "●", text: "active", style: "accent" },
	waiting: { icon: "⏳", text: "waiting", style: "warning" },
	paused: { icon: "⏸", text: "paused", style: "dim" },
	blocked: { icon: "✗", text: "blocked", style: "error" },
	completed: { icon: "✓", text: "done", style: "success" },
};

const TASK_ICON: Record<TaskStatus, { icon: string; style: SegStyle }> = {
	done: { icon: "✓", style: "success" },
	in_progress: { icon: "▸", style: "accent" },
	waiting: { icon: "⏳", style: "warning" },
	pending: { icon: "○", style: "dim" },
	skipped: { icon: "–", style: "dim" },
};

function oneLine(text: string, max: number): string {
	const flat = cleanLabel(text).replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function wrapText(text: string, width: number): string[] {
	const limit = Math.max(8, width);
	const out: string[] = [];
	for (const rawLine of clean(text).split(/\r?\n/)) {
		if (!rawLine.trim()) {
			out.push("");
			continue;
		}
		let rest = rawLine;
		while (measure(rest) > limit) {
			let cut = limit;
			while (cut > 0 && measure(rest.slice(0, cut)) > limit) cut--;
			const space = rest.lastIndexOf(" ", cut);
			const splitAt = space > Math.floor(cut * 0.4) ? space : Math.max(1, cut);
			out.push(rest.slice(0, splitAt).trimEnd());
			rest = rest.slice(splitAt).trimStart();
		}
		out.push(rest);
	}
	return out;
}

function formatAge(ms: number): string {
	const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
	if (sec < 60) return `${sec}s ago`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m ago`;
	const hr = Math.floor(min / 60);
	if (hr < 24) return `${hr}h ago`;
	return `${Math.floor(hr / 24)}d ago`;
}

export function goalBar(host: GoalBarHost): DockItem<GoalBarClick> {
	return {
		segs: () => {
			const d = host.draft();
			const g = host.focused();
			const segs: Seg<GoalBarClick>[] = [button("Goal", "open")];
			if (d) {
				segs.push(label("✎ drafting", "warning"));
				const title = d.title ?? deriveTitle(d.objective ?? d.seed, 24);
				if (title) segs.push(label(oneLine(title, 24), "dim"));
				return segs;
			}
			if (!g) {
				const count = host.openCount();
				if (count > 0) segs.push(label(`${count} open`, "dim"));
				return segs;
			}
			const badge = STATUS_BADGE[g.status];
			const p = goalProgress(g);
			const prog = p.total > 0 ? ` ${p.done}/${p.total}` : "";
			segs.push(label(`${badge.icon} ${badge.text}${prog}`, badge.style));
			if (g.status === "waiting") {
				const detail = g.waitFor?.length ? g.waitFor.join(",") : g.waitReason ?? "";
				if (detail) segs.push(label(oneLine(detail, 24), "dim"));
			} else {
				segs.push(label(oneLine(g.title, 28), "dim"));
			}
			return segs;
		},
		act: () => host.open(),
		mouseOnly: "Goal panel works with the mouse in fullscreen mode (or use /goal)",
	};
}

export interface GoalWindowHost {
	focused(): Goal | undefined;
	activeGoals(): Goal[];
	archivedGoals(): Goal[];
	liveProcs(): BgProcInfo[];
	focus(id: string): string;
	unfocus(): string;
	pause(): string;
	resume(): string;
	toggleAuto(): string;
	toggleAudit(): string;
	complete(): string;
}

export type GoalTab = "current" | "all" | "archived";

type GoalWindowClick =
	| { kind: "tab"; tab: GoalTab }
	| { kind: "pause" }
	| { kind: "resume" }
	| { kind: "toggleAuto" }
	| { kind: "toggleAudit" }
	| { kind: "complete" }
	| { kind: "unfocus" }
	| { kind: "goal"; id: string };

const TABS: GoalTab[] = ["current", "all", "archived"];

export class GoalWindow extends FloatingWindow<GoalWindowClick> {
	private activeTab: GoalTab;
	private scroll = 0;
	private selectedIdx = 0;
	private room = 1;
	private readonly host: GoalWindowHost;
	private readonly ticker: NodeJS.Timeout;

	constructor(deps: WindowDeps, host: GoalWindowHost, initialTab?: GoalTab) {
		super(deps);
		this.host = host;
		this.activeTab = initialTab ?? (host.focused() ? "current" : "all");
		this.ticker = setInterval(() => this.tui.requestRender(), 1000);
		this.ticker.unref?.();
	}

	override dispose(): void {
		clearInterval(this.ticker);
		super.dispose();
	}

	private switchTab(next: GoalTab): void {
		this.activeTab = next;
		this.scroll = 0;
		this.selectedIdx = 0;
	}

	private stepTab(delta: number): void {
		const idx = TABS.indexOf(this.activeTab);
		this.switchTab(TABS[(idx + delta + TABS.length) % TABS.length]!);
	}

	protected override wheel(delta: number): void {
		const step = delta > 0 ? 3 : -3;
		if (this.activeTab === "current") {
			this.scroll = Math.max(0, this.scroll + step);
		} else {
			this.moveSelection(delta > 0 ? 1 : -1);
		}
	}

	private listForTab(): Goal[] {
		return this.activeTab === "all" ? this.host.activeGoals() : this.host.archivedGoals();
	}

	private moveSelection(delta: number): void {
		if (this.activeTab === "current") {
			this.scroll = Math.max(0, this.scroll + delta);
			return;
		}
		const list = this.listForTab();
		if (list.length === 0) return;
		this.selectedIdx = Math.max(0, Math.min(list.length - 1, this.selectedIdx + delta));
	}

	private confirmSelected(): void {
		if (this.activeTab === "all") {
			const list = this.host.activeGoals();
			const target = list[this.selectedIdx];
			if (!target) return;
			this.notice = { text: this.host.focus(target.id), tone: "info" };
			this.switchTab("current");
		}
	}

	protected override keys(): KeyGroup[] {
		const groups: KeyGroup[] = [
			{ label: "close", on: { back: () => this.close("key") } },
			{ label: "tab", on: { nextTab: () => this.stepTab(1), prevTab: () => this.stepTab(-1) } },
			{
				label: this.activeTab === "current" ? "scroll" : "select",
				on: {
					up: () => this.moveSelection(-1),
					down: () => this.moveSelection(1),
				},
			},
			{
				label: "page",
				on: {
					pageUp: () => {
						if (this.activeTab === "current") this.scroll = Math.max(0, this.scroll - Math.max(1, this.room - 2));
						else this.moveSelection(-Math.max(1, this.room - 2));
					},
					pageDown: () => {
						if (this.activeTab === "current") this.scroll += Math.max(1, this.room - 2);
						else this.moveSelection(Math.max(1, this.room - 2));
					},
				},
			},
		];
		if (this.activeTab === "all" && this.host.activeGoals().length > 0) {
			groups.push({ label: "focus", on: { confirm: () => this.confirmSelected() } });
		}
		return groups;
	}

	protected override act(action: GoalWindowClick): void {
		switch (action.kind) {
			case "tab":
				this.switchTab(action.tab);
				return;
			case "pause":
				this.notice = { text: this.host.pause(), tone: "info" };
				return;
			case "resume":
				this.notice = { text: this.host.resume(), tone: "info" };
				return;
			case "toggleAuto":
				this.notice = { text: this.host.toggleAuto(), tone: "info" };
				return;
			case "toggleAudit":
				this.notice = { text: this.host.toggleAudit(), tone: "info" };
				return;
			case "complete":
				this.notice = { text: this.host.complete(), tone: "info" };
				this.switchTab("all");
				return;
			case "unfocus":
				this.notice = { text: this.host.unfocus(), tone: "info" };
				this.switchTab("all");
				return;
			case "goal": {
				const list = this.host.activeGoals();
				const idx = list.findIndex((g) => g.id === action.id);
				if (idx >= 0 && idx === this.selectedIdx) {
					this.notice = { text: this.host.focus(action.id), tone: "info" };
					this.switchTab("current");
				} else if (idx >= 0) {
					this.selectedIdx = idx;
				}
				return;
			}
		}
	}

	protected override screen(inner: number, rows: number): Screen<GoalWindowClick> {
		const t: Theme = this.theme;
		const hits: Hit<GoalWindowClick>[] = [];
		const body: BodyLine[] = [];
		const active = this.host.activeGoals();
		const archived = this.host.archivedGoals();

		const tabSegs: Seg<GoalWindowClick>[] = [
			tab("Current", this.activeTab === "current", { kind: "tab", tab: "current" }),
			tab(`All goals (${active.length})`, this.activeTab === "all", { kind: "tab", tab: "all" }),
			tab(`Archived (${archived.length})`, this.activeTab === "archived", { kind: "tab", tab: "archived" }),
		];
		for (const line of flow(tabSegs, inner - 2, measure)) {
			body.push(` ${drawRow(t, line, body.length, 1, inner, hits)}`);
		}
		body.push({ rule: "" });

		if (this.activeTab === "current") {
			this.renderCurrent(inner, rows, body, hits);
		} else if (this.activeTab === "all") {
			this.renderList(active, true, inner, rows, body, hits);
		} else {
			this.renderList(archived, false, inner, rows, body, hits);
		}

		const focused = this.host.focused();
		const title = focused ? `Goal · ${oneLine(focused.title, 40)}` : "Goals";
		return { title, body, hits };
	}

	private renderCurrent(inner: number, rows: number, body: BodyLine[], hits: Hit<GoalWindowClick>[]): void {
		const t = this.theme;
		const g = this.host.focused();
		if (!g) {
			body.push("");
			body.push(t.fg("dim", " No goal focused in this session."));
			body.push(t.fg("dim", " Use /goal <objective> to start one, or pick an open goal in the All goals tab."));
			return;
		}

		const badge = STATUS_BADGE[g.status];
		const p = goalProgress(g);
		const progText = p.total > 0 ? `${p.done}/${p.total} tasks` : "no tasks";
		const headerSegs: Seg<GoalWindowClick>[] = [
			label(`${badge.icon} ${badge.text}`, badge.style),
			label(" · ", "dim"),
			label(g.mode, "muted"),
			label(` · ${progText}`, "dim"),
			label(` · runs: ${g.runs}`, "dim"),
			label(` · auto: ${g.autoContinue ? "on" : "off"}`, g.autoContinue ? "accent" : "dim"),
			label(` · audit: ${g.audit ? "on" : "off"}`, g.audit ? "accent" : "dim"),
		];
		body.push(` ${drawRow(t, headerSegs, body.length, 1, inner, hits)}`);

		if (g.verify) {
			body.push(truncateToWidth(` ${t.fg("dim", "Verify:")} ${cleanLabel(g.verify)}`, inner, "…"));
		}

		if (g.status === "waiting") {
			const reason = cleanLabel(g.waitReason ?? "waiting for background task");
			body.push(truncateToWidth(` ${t.fg("warning", "Waiting:")} ${reason}`, inner, "…"));
			if (g.waitFor && g.waitFor.length > 0) {
				const procs = this.host.liveProcs();
				const parts = g.waitFor.map((ref) => {
					const found = procs.find((pr) => pr.id === ref || pr.name === ref);
					if (!found) return t.fg("dim", `${ref} (unknown)`);
					const color = found.alive ? "accent" : found.status === "failed" ? "error" : "success";
					return `${t.fg("toolTitle", found.id)} ${t.fg(color, found.status)}`;
				});
				body.push(truncateToWidth(` ${t.fg("dim", "Processes:")} ${parts.join(t.fg("dim", ", "))}`, inner, "…"));
			}
		} else if (g.status === "paused" && g.pauseReason) {
			body.push(truncateToWidth(` ${t.fg("dim", "Paused:")} ${cleanLabel(g.pauseReason)}`, inner, "…"));
		} else if (g.status === "blocked" && g.blockReason) {
			body.push(truncateToWidth(` ${t.fg("error", "Blocked:")} ${cleanLabel(g.blockReason)}`, inner, "…"));
		}

		if (g.lastAudit && g.lastAudit.verdict !== "approved") {
			body.push(
				truncateToWidth(
					` ${t.fg("warning", `Last ${g.lastAudit.verdict}:`)} ${oneLine(g.lastAudit.feedback, Math.max(20, inner - 20))}`,
					inner,
					"…",
				),
			);
		}

		const actions: Seg<GoalWindowClick>[] = [];
		if (g.status === "active" || g.status === "waiting") {
			actions.push(button("Pause", { kind: "pause" }));
		}
		if (g.status !== "active") {
			actions.push(button("Resume", { kind: "resume" }));
		}
		actions.push(button(`Auto: ${g.autoContinue ? "on" : "off"}`, { kind: "toggleAuto" }));
		actions.push(button(`Audit: ${g.audit ? "on" : "off"}`, { kind: "toggleAudit" }));
		actions.push(button("Complete", { kind: "complete" }));
		actions.push(button("Unfocus", { kind: "unfocus" }));
		for (const line of flow(actions, inner - 2, measure)) {
			body.push(` ${drawRow(t, line, body.length, 1, inner, hits)}`);
		}

		body.push({ rule: "Objective" });
		const scrollLines: string[] = [];
		for (const line of wrapText(g.objective, inner - 2)) {
			scrollLines.push(` ${line}`);
		}
		const flat = flattenTasks(g.tasks);
		if (flat.length > 0) {
			scrollLines.push("");
			scrollLines.push(` ${t.bold(`Tasks (${p.done}/${p.total})`)}`);
			for (const row of flat) {
				const task = row.task;
				const ti = TASK_ICON[task.status];
				const color =
					ti.style === "accent" ? "accent" : ti.style === "success" ? "success" : ti.style === "warning" ? "warning" : "dim";
				const icon = t.fg(color, ti.icon);
				const guide = row.treePrefix ? t.fg("dim", row.treePrefix) : "";
				const idStr = t.fg("dim", `[${task.id}]`);
				const titleStr = task.status === "done" ? t.fg("dim", cleanLabel(task.title)) : cleanLabel(task.title);
				const subStr = row.isParent ? t.fg("dim", ` (${row.leafDone}/${row.leafTotal})`) : "";
				const noteStr = task.note ? t.fg("dim", ` — ${cleanLabel(task.note)}`) : "";
				scrollLines.push(truncateToWidth(`   ${guide}${icon} ${idStr} ${titleStr}${subStr}${noteStr}`, inner, "…"));
			}
		}

		this.room = Math.max(1, rows - body.length);
		const maxScroll = Math.max(0, scrollLines.length - this.room);
		if (this.scroll > maxScroll) this.scroll = maxScroll;
		for (const line of scrollLines.slice(this.scroll, this.scroll + this.room)) {
			body.push(line);
		}
	}

	private renderList(
		goals: Goal[],
		clickable: boolean,
		inner: number,
		rows: number,
		body: BodyLine[],
		hits: Hit<GoalWindowClick>[],
	): void {
		const t = this.theme;
		if (goals.length === 0) {
			body.push("");
			body.push(t.fg("dim", clickable ? " No open goals in this project. Use /goal <objective> to create one." : " No archived goals yet."));
			return;
		}
		const focusedId = this.host.focused()?.id;
		this.room = Math.max(1, rows - body.length);
		if (this.selectedIdx >= goals.length) this.selectedIdx = goals.length - 1;
		const start = Math.max(0, Math.min(this.selectedIdx - Math.floor(this.room / 2), Math.max(0, goals.length - this.room)));
		const slice = goals.slice(start, start + this.room);
		slice.forEach((g, offset) => {
			const idx = start + offset;
			const selected = idx === this.selectedIdx;
			const badge = STATUS_BADGE[g.status];
			const p = goalProgress(g);
			const prog = p.total > 0 ? `${p.done}/${p.total}` : "-";
			const focusedTag = g.id === focusedId ? ` ${t.fg("accent", "[focused]")}` : "";
			const prefix = selected ? t.fg("accent", "›") : " ";
			const color = badge.style === "accent" ? "accent" : badge.style === "warning" ? "warning" : badge.style === "error" ? "error" : badge.style === "success" ? "success" : "dim";
			const rowText = truncateToWidth(
				` ${prefix} ${t.fg(color, `${badge.icon} ${badge.text.padEnd(7)}`)} ${t.fg("dim", prog.padEnd(5))} ${cleanLabel(g.title)}${focusedTag} ${t.fg("dim", formatAge(g.updatedAt))}`,
				inner,
				"…",
			);
			if (clickable) {
				hits.push({ row: body.length, start: 0, end: inner, action: { kind: "goal", id: g.id } });
			}
			body.push(rowText);
		});
	}
}

export type DraftDecision = "confirm" | "chat" | "cancel";

type DraftConfirmClick = { kind: "confirm" } | { kind: "chat" } | { kind: "cancel" } | { kind: "toggleAudit" };

export class DraftConfirmWindow extends FloatingWindow<DraftConfirmClick> {
	private draft: GoalDraft;
	private scroll = 0;
	private room = 1;
	private readonly onDecision: (decision: DraftDecision, draft: GoalDraft) => void;

	constructor(deps: WindowDeps, draft: GoalDraft, onDecision: (decision: DraftDecision, draft: GoalDraft) => void) {
		super(deps);
		this.draft = { ...draft, tasks: draft.tasks ? [...draft.tasks] : undefined };
		this.onDecision = onDecision;
	}

	protected override wheel(delta: number): void {
		this.scroll = Math.max(0, this.scroll + (delta > 0 ? 3 : -3));
	}

	private decide(decision: DraftDecision, how: "key" | "click"): void {
		this.onDecision(decision, this.draft);
		this.close(how);
	}

	protected override keys(): KeyGroup[] {
		return [
			{ label: "continue chatting", on: { back: () => this.decide("chat", "key") } },
			{ label: "confirm & start", on: { confirm: () => this.decide("confirm", "key") } },
			{
				label: "scroll",
				on: {
					up: () => {
						this.scroll = Math.max(0, this.scroll - 1);
					},
					down: () => {
						this.scroll += 1;
					},
					pageUp: () => {
						this.scroll = Math.max(0, this.scroll - Math.max(1, this.room - 2));
					},
					pageDown: () => {
						this.scroll += Math.max(1, this.room - 2);
					},
				},
			},
		];
	}

	protected override act(action: DraftConfirmClick): void {
		if (action.kind === "confirm") {
			this.decide("confirm", "click");
			return;
		}
		if (action.kind === "chat") {
			this.decide("chat", "click");
			return;
		}
		if (action.kind === "cancel") {
			this.decide("cancel", "click");
			return;
		}
		if (action.kind === "toggleAudit") {
			this.draft = { ...this.draft, audit: !this.draft.audit };
			this.notice = { text: `Independent audit ${this.draft.audit ? "on" : "off"}`, tone: "info" };
		}
	}

	protected override screen(inner: number, rows: number): Screen<DraftConfirmClick> {
		const t = this.theme;
		const hits: Hit<DraftConfirmClick>[] = [];
		const body: BodyLine[] = [];
		const objective = this.draft.objective ?? this.draft.seed;
		const title = this.draft.title ?? deriveTitle(objective, 48);

		const headerSegs: Seg<DraftConfirmClick>[] = [
			label("✎ Proposed goal", "warning"),
			label(" · ", "dim"),
			label(this.draft.mode, "muted"),
			label(` · audit: ${this.draft.audit ? "on" : "off"}`, this.draft.audit ? "accent" : "dim"),
		];
		body.push(` ${drawRow(t, headerSegs, body.length, 1, inner, hits)}`);
		if (this.draft.verify) {
			body.push(truncateToWidth(` ${t.fg("dim", "Verify:")} ${cleanLabel(this.draft.verify)}`, inner, "…"));
		}

		const actions: Seg<DraftConfirmClick>[] = [
			button("Confirm & Start", { kind: "confirm" }, true),
			button(`Audit: ${this.draft.audit ? "on" : "off"}`, { kind: "toggleAudit" }),
			button("Continue chatting", { kind: "chat" }),
			button("Cancel draft", { kind: "cancel" }),
		];
		for (const line of flow(actions, inner - 2, measure)) {
			body.push(` ${drawRow(t, line, body.length, 1, inner, hits)}`);
		}

		body.push({ rule: "Plan" });
		const scrollLines: string[] = [];
		scrollLines.push(` ${t.bold(cleanLabel(title))}`);
		scrollLines.push("");
		for (const line of wrapText(objective, inner - 2)) {
			scrollLines.push(` ${line}`);
		}
		const normalized = normalizeTasks(this.draft.tasks);
		if (normalized.length > 0) {
			const flat = flattenTasks(normalized);
			scrollLines.push("");
			scrollLines.push(` ${t.bold(`Tasks (${flat.filter((r) => !r.isParent).length})`)}`);
			for (const row of flat) {
				const guide = row.treePrefix ? t.fg("dim", row.treePrefix) : "";
				scrollLines.push(truncateToWidth(`   ${guide}${t.fg("dim", `[${row.task.id}]`)} ${cleanLabel(row.task.title)}`, inner, "…"));
			}
		}

		this.room = Math.max(1, rows - body.length);
		const maxScroll = Math.max(0, scrollLines.length - this.room);
		if (this.scroll > maxScroll) this.scroll = maxScroll;
		for (const line of scrollLines.slice(this.scroll, this.scroll + this.room)) {
			body.push(line);
		}

		return { title: `Confirm Goal · ${oneLine(title, 36)}`, body, hits };
	}
}
