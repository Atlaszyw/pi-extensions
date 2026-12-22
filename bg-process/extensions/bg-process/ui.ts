/**
 * What people see of background processes in pi's interactive terminal, driven by the mouse, with
 * keys inside the panel. There are no commands.
 *
 * - The bar under the input box: [Processes] opens the panel, next to how many processes run and
 *   failed; [Move to background] shows while a bash command runs in the foreground or the agent waits for a
 *   process, and moves them to the background.
 * - The monitor above the input box: live output of running processes. A click on a process
 *   opens its log in the panel; [Hide] hides the monitor.
 * - The panel, floating over the session (a tui-kit floating window): the list (a click selects a
 *   process, a second click opens its log), the log of one process, buttons to stop and clear
 *   processes and to scroll sideways, and choices for the monitor and periodic checks. Keys move
 *   around it (its bottom edge lists them); [Close] or Esc on the list closes it.
 *
 * pi hands the mouse over in fullscreen mode only. In regular mode the bar says so, the monitor
 * still shows, and nothing opens the panel.
 *
 * Drawing and click regions only; index.ts owns the processes and the settings.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, sliceByColumn, truncateToWidth, type TUI, type TuiMouseEvent, type TuiMouseEventResult, visibleWidth } from "@earendil-works/pi-tui";

import { type BodyLine, clickOf, drawRow, measure } from "../../../tui-kit/draw.ts";
import { type Columns, hStep, hWindow, maxOffset } from "../../../tui-kit/hscroll.ts";
import type { KeyGroup } from "../../../tui-kit/keys.ts";
import { button, flow, type Hit, label, radio, type Seg } from "../../../tui-kit/layout.ts";
import type { DockItem } from "../../../tui-kit/dock.ts";
import { FloatingWindow, type Screen, type WindowDeps } from "../../../tui-kit/window.ts";
import { classifyLine, type KeyKind } from "./digest.ts";
import { describeStatus, formatDuration, formatInterval, type Line, type Proc } from "./manager.ts";

// ---------------------------------------------------------------- shared text helpers

export const oneLine = (text: string, max = 80) => {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export const KIND_COLOR: Record<KeyKind, "error" | "warning" | "accent"> = { error: "error", warning: "warning", summary: "accent" };

/** "3 err 12 warn" in the theme's colors, or "". */
export function keyCounts(t: Theme, lines: Record<KeyKind, number>): string {
	return [
		lines.error ? t.fg("error", `${lines.error} err`) : "",
		lines.warning ? t.fg("warning", `${lines.warning} warn`) : "",
	]
		.filter(Boolean)
		.join(" ");
}

const STATUS_ICON: Record<string, [string, "accent" | "success" | "error" | "warning"]> = {
	running: ["●", "accent"],
	exited: ["✓", "success"],
	failed: ["✗", "error"],
	killed: ["■", "warning"],
};

/** Display columns of plain text for horizontal scrolling (wide characters count as two). */
const COLS: Columns = { width: visibleWidth, slice: (s, a, n) => sliceByColumn(s, a, n, true) };

const untab = (text: string) => text.replace(/\t/g, "    ");

const closeSgr = (text: string) => (text.includes("\x1b") ? `${text}\x1b[0m` : text);

/** Plain text from column off, one column more than view (pad() then marks a cut on the right with …). */
function visibleSlice(text: string, off: number, view: number): string {
	if (off <= 0 && !Number.isFinite(view)) return text;
	return sliceByColumn(text, off, Number.isFinite(view) ? view + 1 : visibleWidth(text), true);
}

/**
 * Who decides on periodic checks of new background processes: the agent, for tasks it expects
 * to run long (auto); nobody (off, and the agent's checkEvery is ignored); or the user's interval
 * (every; an explicit checkEvery of the agent, usually passing on what the user said, wins).
 */
export type CheckPolicy = { mode: "auto" } | { mode: "off" } | { mode: "every"; seconds: number };

// ---------------------------------------------------------------- the bar under the input box

export interface BarHost {
	procs(): Proc[];
	/** A bash command runs in the foreground, or the agent waits for a process. */
	blocking(): boolean;
	open(): void;
	background(): void;
}

export type BarClick = "open" | "background";

export type ProcessBar = DockItem<BarClick>;

/** [Processes] and what runs, and [Move to background] while something blocks the agent. */
export function processBar(host: BarHost): ProcessBar {
	return {
		segs: () => {
			const procs = host.procs();
			const running = procs.filter((p) => p.alive).length;
			const failed = procs.filter((p) => p.status === "failed").length;
			const segs: Seg<BarClick>[] = [];
			const counts = [running ? `${running} running` : procs.length ? `${procs.length} finished` : "", failed ? `${failed} failed` : ""].filter(Boolean);
			if (counts.length) segs.push(label(counts.join(" · "), failed ? "error" : "dim"));
			if (host.blocking()) segs.push(button("Move to background", "background", true));
			segs.push(button("Processes", "open"));
			return segs;
		},
		act: (action) => {
			if (action === "open") host.open();
			else host.background();
		},
		mouseOnly: "The process panel and Move to background work with the mouse, in pi's fullscreen mode (TUI mode in /settings)",
	};
}

// ---------------------------------------------------------------- monitor widget

/** Output lines in the monitor, shared by the processes shown, and how many processes it shows. */
export interface MonitorOptions {
	lines: number;
	procs: number;
	/** Shortest gap between two renders caused by new output. */
	frameMs: number;
}

export interface MonitorHost {
	procs(): Proc[];
	/** Once a second: running times, and removing the widget once nothing is left to show. */
	tick(): void;
	/** Open the panel, on this process's log (or on the list). */
	open(proc?: Proc): void;
	hide(): void;
	onDispose(): void;
}

type MonitorClick = { kind: "open"; proc?: Proc } | { kind: "hide" };

/**
 * Live output of running background processes above the editor: a status line per process
 * and its last lines (an unfinished progress line included), colored by kind. Up to
 * `procs` processes share `lines` lines. It never takes the keyboard; in fullscreen mode a
 * click on a process opens its log, and [Hide] hides the monitor.
 */
export class MonitorWidget implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly host: MonitorHost;
	private readonly options: MonitorOptions;
	private readonly ticker: NodeJS.Timeout;
	private renderTimer?: NodeJS.Timeout;
	private lastRender = 0;
	private hits: Hit<MonitorClick>[] = [];

	constructor(tui: TUI, theme: Theme, host: MonitorHost, options: MonitorOptions) {
		this.tui = tui;
		this.theme = theme;
		this.host = host;
		this.options = options;
		this.ticker = setInterval(() => {
			host.tick();
			this.tui.requestRender();
		}, 1000);
		this.ticker.unref?.();
	}

	/** New output: render again soon, at most once per frameMs. */
	poke(): void {
		if (this.renderTimer) return;
		const wait = Math.max(0, this.options.frameMs - (Date.now() - this.lastRender));
		this.renderTimer = setTimeout(() => {
			this.renderTimer = undefined;
			this.tui.requestRender();
		}, wait);
		this.renderTimer.unref?.();
	}

	invalidate(): void {}

	render(width: number): string[] {
		this.lastRender = Date.now();
		this.hits = [];
		const t = this.theme;
		const all = this.host.procs();
		if (!all.length || width < 12) return [];
		const clickable = this.tui.mode === "fullscreen";
		const fit = (s: string) => truncateToWidth(s, width, "…");
		const live = all.filter((p) => p.alive);
		const shown = [...live, ...all.filter((p) => !p.alive)].slice(0, this.options.procs);
		const per = Math.max(1, Math.floor(this.options.lines / shown.length));

		const title = ` Background processes · ${live.length} running${clickable ? " · click a process for its log" : ""} `;
		const hide = clickable ? "[Hide]" : "";
		const fill = Math.max(0, width - 2 - visibleWidth(title) - visibleWidth(hide) - (hide ? 3 : 0));
		const rule = t.fg("border", "──") + t.fg("dim", title) + t.fg("border", "─".repeat(fill)) + (hide ? ` ${t.fg("accent", hide)} ${t.fg("border", "─")}` : "");
		if (hide) {
			const start = 2 + visibleWidth(title) + fill + 1;
			this.hits.push({ row: 0, start, end: start + visibleWidth(hide), action: { kind: "hide" } });
		}
		const out = [truncateToWidth(rule, width, "")];
		for (const p of shown) {
			const s = p.snapshot();
			const [icon, color] = STATUS_ICON[s.status] ?? ["?", "warning"];
			const counts = keyCounts(t, p.keys.lines);
			if (clickable) this.hits.push({ row: out.length, start: 0, end: width, action: { kind: "open", proc: p } });
			out.push(
				fit(
					`${t.fg(color, icon)} ${t.fg("toolTitle", s.id)} ${t.bold(oneLine(s.name, 24))} ${t.fg(color, describeStatus(s))} ` +
						`${t.fg("dim", `${formatDuration(s.runtimeMs)} · ${s.lines} lines`)}${counts ? ` ${counts}` : ""} ` +
						t.fg("muted", oneLine(s.command, 200)),
				),
			);
			const lines = p.tail(p.alive ? per : Math.min(per, 2));
			if (!lines.length) out.push(fit(t.fg("dim", "  (no output yet)")));
			for (const l of lines) {
				const kind = classifyLine(l.text);
				if (l.ansi !== undefined) {
					out.push(fit(closeSgr(`  ${untab(l.ansi)}`)));
					continue;
				}
				const text = `  ${l.text.replace(/\t/g, "    ")}`;
				out.push(fit(kind && kind !== "summary" ? t.fg(KIND_COLOR[kind], text) : t.fg("dim", text)));
			}
		}
		if (all.length > shown.length) {
			if (clickable) this.hits.push({ row: out.length, start: 0, end: width, action: { kind: "open" } });
			out.push(fit(t.fg("dim", `  ${all.length - shown.length} more${clickable ? "; click here to see all" : ""}`)));
		}
		return out;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return clickOf(this.hits, event, (action) => {
			if (action.kind === "hide") this.host.hide();
			else this.host.open(action.proc);
		});
	}

	dispose(): void {
		clearInterval(this.ticker);
		if (this.renderTimer) clearTimeout(this.renderTimer);
		this.renderTimer = undefined;
		this.host.onDispose();
	}
}

// ---------------------------------------------------------------- the panel

export interface PanelHost {
	procs(): Proc[];
	kill(proc: Proc): void;
	/** Forget the finished processes (their logs stay); how many went. */
	clear(): number;
	monitor(): { on: boolean; pin: Proc | undefined };
	setMonitor(on: boolean, pin?: Proc): void;
	checks(): { policy: CheckPolicy; paused: boolean; choices: number[] };
	/** The policy for new background processes (off and an interval apply to running ones too); what changed, to show. */
	setPolicy(policy: CheckPolicy): string;
	/** Periodic checks of one running process every `seconds`, or none for 0; what changed, to show. */
	setCheck(proc: Proc, seconds: number): string;
}

type PanelClick =
	| { kind: "row"; proc: Proc }
	| { kind: "logs" }
	| { kind: "list" }
	| { kind: "kill" }
	| { kind: "clear" }
	| { kind: "left" }
	| { kind: "right" }
	| { kind: "keyOnly"; on: boolean }
	| { kind: "top" }
	| { kind: "follow" }
	| { kind: "pin"; on: boolean }
	| { kind: "monitor"; on: boolean }
	| { kind: "policy"; policy: CheckPolicy }
	| { kind: "check"; seconds: number };

export class ProcessPanel extends FloatingWindow<PanelClick> {
	private selected: Proc | undefined;
	private mode: "list" | "logs" = "list";
	/** Logs mode: only error, warning and summary lines. */
	private keyOnly = false;
	/** Logs mode: absolute number of the top line shown, or undefined to follow new output. */
	private top: number | undefined;
	/** Columns scrolled to the right ([◀] [▶], ←→): the command column in the list, the lines in a log. */
	private hOffset = 0;
	/** The furthest right worth scrolling, and the scrolled width, as of the last render. */
	private hMax = 0;
	private hView = 0;
	/** Rows of output in logs mode, and rows of the process table in list mode, as of the last render. */
	private room = 1;
	private listRows = 1;
	private readonly ticker: NodeJS.Timeout;
	private readonly host: PanelHost;

	constructor(deps: WindowDeps, host: PanelHost) {
		super(deps);
		this.host = host;
		this.ticker = setInterval(() => this.tui.requestRender(), 500);
	}

	/** Open on this process's log. */
	focusProc(proc: Proc) {
		this.selected = proc;
		this.mode = "logs";
		this.top = undefined;
		this.hOffset = 0;
	}

	protected wheel(delta: number): void {
		const procs = this.procs();
		if (this.mode === "logs") this.scrollLogs(this.current(procs), delta);
		else this.step(procs, Math.sign(delta));
	}

	protected act(action: PanelClick, clicks: number): void {
		const procs = this.procs();
		const proc = this.current(procs);
		switch (action.kind) {
			case "row":
				// A second click on the selected process opens its log.
				if (clicks >= 2 && this.selected === action.proc) this.toLogs();
				else this.selected = action.proc;
				return;
			case "logs":
				this.toLogs();
				return;
			case "list":
				this.toList();
				return;
			case "kill":
				if (proc?.alive) {
					this.host.kill(proc);
					this.say(`Stopping ${proc.id}`);
				}
				return;
			case "clear": {
				const n = this.host.clear();
				this.say(n ? `Cleared ${n} finished process${n === 1 ? "" : "es"} (logs kept)` : "No finished processes to clear");
				return;
			}
			case "left":
				this.hOffset = Math.max(0, Math.min(this.hOffset, this.hMax) - hStep(this.hView));
				return;
			case "right":
				this.hOffset = Math.min(this.hMax, this.hOffset + hStep(this.hView));
				return;
			case "keyOnly":
				this.keyOnly = action.on;
				this.top = undefined;
				return;
			case "top":
				this.scrollLogs(proc, "top");
				return;
			case "follow":
				this.scrollLogs(proc, "bottom");
				return;
			case "pin":
				if (proc) this.host.setMonitor(true, action.on ? proc : undefined);
				return;
			case "monitor":
				this.host.setMonitor(action.on);
				return;
			case "policy":
				this.say(this.host.setPolicy(action.policy));
				return;
			case "check":
				if (proc?.running) this.say(this.host.setCheck(proc, action.seconds));
				return;
		}
	}

	/**
	 * The list: Esc closes, ↑↓ select, Enter opens the log, PgUp/PgDn and Ctrl+Home/End move further,
	 * ←→ scroll the commands. A log: Esc back to the list, ↑↓ and PgUp/PgDn scroll, Ctrl+Home to the
	 * top, Ctrl+End follows again, ←→ scroll sideways.
	 */
	protected keys(): KeyGroup[] {
		const procs = this.procs();
		const proc = this.current(procs);
		const sideways: KeyGroup[] =
			this.hMax > 0 ? [{ label: "scroll", on: { left: () => this.act({ kind: "left" }, 1), right: () => this.act({ kind: "right" }, 1) } }] : [];
		if (this.mode === "logs" && proc) {
			return [
				{ label: "back", on: { back: () => this.toList() } },
				{ label: "line", on: { up: () => this.scrollLogs(proc, -1), down: () => this.scrollLogs(proc, 1) } },
				{ label: "page", on: { pageUp: () => this.scrollLogs(proc, -this.room), pageDown: () => this.scrollLogs(proc, this.room) } },
				{ label: "top", on: { top: () => this.scrollLogs(proc, "top") } },
				...(this.top !== undefined ? [{ label: "follow", on: { bottom: () => this.scrollLogs(proc, "bottom") } }] : []),
				...sideways,
			];
		}
		const groups: KeyGroup[] = [{ label: "close", on: { back: () => this.close("key") } }];
		if (procs.length > 0) {
			groups.push({ label: "select", on: { up: () => this.step(procs, -1), down: () => this.step(procs, 1) } });
			groups.push({ label: "log", on: { confirm: () => this.toLogs() } });
		}
		if (procs.length > 1) {
			groups.push({ label: "page", on: { pageUp: () => this.step(procs, -this.listRows), pageDown: () => this.step(procs, this.listRows) } });
			groups.push({ label: "first/last", on: { top: () => this.step(procs, -procs.length), bottom: () => this.step(procs, procs.length) } });
		}
		return [...groups, ...sideways];
	}

	private say(text: string) {
		this.notice = { text, tone: "info" };
	}

	private toLogs() {
		if (!this.current(this.procs())) return;
		this.mode = "logs";
		this.top = undefined;
		this.hOffset = 0;
	}

	private toList() {
		this.mode = "list";
		this.top = undefined;
		this.hOffset = 0;
	}

	private procs(): Proc[] {
		return this.host.procs();
	}

	/** The selected process: the first one when none is, or the selected one went (cleared). */
	private current(procs: Proc[]): Proc | undefined {
		if (!this.selected || !procs.includes(this.selected)) this.selected = procs[0];
		return this.selected;
	}

	/** The process `delta` above or below the selected one, kept in the list. */
	private step(procs: Proc[], delta: number) {
		const at = procs.indexOf(this.current(procs) as Proc);
		if (at < 0) return;
		this.selected = procs[Math.max(0, Math.min(procs.length - 1, at + delta))];
	}

	/** Lines of a process in logs mode, and the scroll position of the first one. */
	private logLines(proc: Proc): { all: Line[]; base: number } {
		const all = proc.recent();
		if (this.keyOnly) return { all: all.filter((l) => classifyLine(l.text)), base: 0 };
		return { all, base: proc.lineCount - proc.lines.length };
	}

	private scrollLogs(proc: Proc | undefined, delta: number | "top" | "bottom") {
		if (!proc) return;
		const { all, base } = this.logLines(proc);
		const last = base + Math.max(0, all.length - this.room); // top line of the last page
		if (delta === "bottom") {
			this.top = undefined;
			return;
		}
		const from = this.top ?? last;
		const next = delta === "top" ? base : Math.max(base, Math.min(last, from + delta));
		this.top = next >= last && delta !== "top" ? undefined : next;
	}

	// -------------------------------------------------------------- drawing

	protected screen(inner: number, rows: number): Screen<PanelClick> {
		const procs = this.procs();
		const proc = this.current(procs);
		if (this.mode === "logs" && !proc) this.mode = "list";
		return this.mode === "logs" && proc ? this.logsView(proc, inner, rows) : this.listView(procs, proc, inner, rows);
	}

	/** A row of segments, one column in from the frame. */
	private segRow(segs: Seg<PanelClick>[], row: number, inner: number, hits: Hit<PanelClick>[]): string {
		return ` ${drawRow(this.theme, segs, row, 1, inner, hits)}`;
	}

	/** The process table, the selected one's last output, the buttons and the settings. */
	private listView(procs: Proc[], proc: Proc | undefined, inner: number, rows: number): Screen<PanelClick> {
		const t = this.theme;
		const running = procs.filter((p) => p.alive).length;
		const title = `${t.bold(t.fg("accent", "Background processes"))}${t.fg("dim", ` ${running} running, ${procs.length} in all`)}`;
		const body: BodyLine[] = [];
		const hits: Hit<PanelClick>[] = [];

		// Fixed columns, then the whole command, which [◀] [▶] scroll (all rows together).
		const table = procs.map((p) => {
			const s = p.snapshot();
			const [icon, color] = STATUS_ICON[s.status] ?? ["?", "warning"];
			const mark = p === proc ? t.fg("accent", "›") : " ";
			const prefix = `${mark}${t.fg(color, icon)} ${t.fg("toolTitle", s.id.padEnd(4))} ${t.bold(oneLine(s.name, 24).padEnd(24))} ${t.fg(color, describeStatus(s).padEnd(16))} ${t.fg("dim", formatDuration(s.runtimeMs).padStart(7))}  `;
			const command = s.command.replace(/\s+/g, " ").trim();
			return { p, prefix, command, view: Math.max(1, inner - visibleWidth(prefix)) };
		});
		this.hMax = Math.max(0, ...table.map((r) => maxOffset(visibleWidth(r.command), r.view, COLS)));
		this.hView = table.length ? Math.min(...table.map((r) => r.view)) : inner;
		const off = Math.min(this.hOffset, this.hMax);

		const tools: Seg<PanelClick>[] = [];
		if (proc) tools.push(button("View log", { kind: "logs" }));
		if (proc?.alive) tools.push(button(`Stop ${proc.id}`, { kind: "kill" }, true));
		if (procs.some((p) => !p.alive)) tools.push(button("Clear finished", { kind: "clear" }));
		if (this.hMax > 0) tools.push(button("◀", { kind: "left" }), button("▶", { kind: "right" }));
		if (!tools.length) tools.push(label("Background processes show here, to view, stop and clear"));
		const mon = this.host.monitor();
		const monitor: Seg<PanelClick>[] = [label("Monitor"), radio("on", mon.on, { kind: "monitor", on: true }), radio("off", !mon.on, { kind: "monitor", on: false })];
		if (mon.on && mon.pin) monitor.push(label(`Only ${mon.pin.id}; switch back to all from its log`));
		const room = inner - 1;
		const lower = [...flow(tools, room, measure), ...flow(monitor, room, measure), ...flow(this.policySegs(), room, measure)];

		// the table, a rule, the last output, a rule, the buttons and settings
		const free = Math.max(2, rows - 2 - lower.length);
		const listRows = Math.min(Math.max(table.length, 1), Math.max(1, Math.floor(free / 2)));
		this.listRows = listRows;
		const tailRows = Math.max(0, free - listRows);
		if (!table.length) {
			body.push(t.fg("dim", " No background processes yet. The agent starts them with the process tool; long bash commands move here too."));
		} else {
			const at = Math.max(0, table.findIndex((r) => r.p === proc));
			const start = Math.max(0, Math.min(at - listRows + 1, table.length - listRows));
			for (const r of table.slice(start, start + listRows)) {
				// One column more than fits, so the frame marks a cut on the right with …
				const row = r.prefix + t.fg("muted", hWindow(r.command, off, r.view + 1, COLS));
				hits.push({ row: body.length, start: 0, end: inner, action: { kind: "row", proc: r.p } });
				body.push(r.p === proc ? t.bg("selectedBg", row) : row);
			}
		}
		while (body.length < listRows) body.push("");
		const caption = proc ? `${proc.id} ${oneLine(proc.name, 30)} · ${proc.logPath}` : "";
		body.push({ rule: caption ? t.fg("muted", caption) : "" });
		const lines = proc && tailRows ? proc.tail(tailRows) : [];
		for (const l of lines) body.push(this.styleLine(l));
		for (let i = lines.length; i < tailRows; i++) body.push("");
		body.push({ rule: "" });
		for (const segs of lower) body.push(this.segRow(segs, body.length, inner, hits));
		return { title, body, hits };
	}

	/** Periodic checks: the policy for new background processes, as choices. */
	private policySegs(): Seg<PanelClick>[] {
		const { policy, paused, choices } = this.host.checks();
		const segs: Seg<PanelClick>[] = [
			label("Periodic checks"),
			radio("auto", policy.mode === "auto", { kind: "policy", policy: { mode: "auto" } }),
			radio("off", policy.mode === "off", { kind: "policy", policy: { mode: "off" } }),
		];
		const shown = [...choices];
		if (policy.mode === "every" && !shown.includes(policy.seconds)) shown.push(policy.seconds);
		for (const s of shown.sort((a, b) => a - b)) {
			segs.push(radio(`every ${formatInterval(s)}`, policy.mode === "every" && policy.seconds === s, { kind: "policy", policy: { mode: "every", seconds: s } }));
		}
		if (paused) segs.push(label("paused until you send a message", "warning"));
		return segs;
	}

	/** One process's log: buttons, the lines, its periodic checks and its log file. */
	private logsView(proc: Proc, inner: number, rows: number): Screen<PanelClick> {
		const t = this.theme;
		const s = proc.snapshot();
		const { all, base } = this.logLines(proc);
		const body: BodyLine[] = [];
		const hits: Hit<PanelClick>[] = [];

		const tools: Seg<PanelClick>[] = [button("Back to list", { kind: "list" })];
		if (proc.alive) tools.push(button(`Stop ${proc.id}`, { kind: "kill" }, true));
		tools.push(button(this.keyOnly ? "All lines" : "Key lines only", { kind: "keyOnly", on: !this.keyOnly }));
		tools.push(button("Top", { kind: "top" }));
		if (this.top !== undefined) tools.push(button("Follow", { kind: "follow" }));
		if (this.hMax > 0) tools.push(button("◀", { kind: "left" }), button("▶", { kind: "right" }));
		const pinned = this.host.monitor().pin === proc;
		tools.push(button(pinned ? "Monitor all" : "Monitor only this", { kind: "pin", on: !pinned }));
		const room = inner - 1;
		const toolRows = flow(tools, room, measure);
		const checkRows = proc.running ? flow(this.checkSegs(proc), room, measure) : [];

		// buttons, the lines, a rule, checks, the log file
		this.room = Math.max(1, rows - toolRows.length - 1 - checkRows.length - 1);
		const start = this.top === undefined ? Math.max(0, all.length - this.room) : Math.max(0, this.top - base);
		const slice = all.slice(start, start + this.room);
		// [◀] [▶] scroll the lines shown; the L<n> column of key lines stays.
		const view = Math.max(1, inner - (this.keyOnly ? 9 : 1));
		this.hView = view;
		this.hMax = Math.max(0, ...slice.map((l) => visibleWidth(untab(l.text)) - view));
		const off = Math.min(this.hOffset, this.hMax);
		const range = this.keyOnly
			? slice.length
				? `key lines ${start + 1}-${start + slice.length} / ${all.length} (in memory)`
				: "no key lines in memory"
			: slice.length
				? `lines ${base + start + 1}-${base + start + slice.length} / ${base + all.length}`
				: "no output yet";
		const at = off > 0 ? `${range} · ${off} columns right` : range;
		const pos = this.top === undefined ? t.fg("success", `following · ${at}`) : t.fg("warning", `stopped here · ${at}`);
		const counts = keyCounts(t, proc.keys.lines);
		const title = `${t.fg("toolTitle", `${s.id} ${oneLine(s.name, 30)}`)} ${t.fg("muted", describeStatus(s))}${counts ? ` ${counts}` : ""} ${pos}`;

		for (const segs of toolRows) body.push(this.segRow(segs, body.length, inner, hits));
		for (const l of slice) body.push(this.keyOnly ? this.styleKeyLine(l, off, view) : this.styleLine(l, off, view));
		for (let i = slice.length; i < this.room; i++) body.push("");
		body.push({ rule: "" });
		for (const segs of checkRows) body.push(this.segRow(segs, body.length, inner, hits));
		body.push(t.fg("dim", ` log ${s.logPath}`));
		return { title, body, hits };
	}

	/** Periodic checks of one running process, as choices; who set it. */
	private checkSegs(proc: Proc): Seg<PanelClick>[] {
		const { choices } = this.host.checks();
		const every = proc.checkEveryMs / 1000;
		const segs: Seg<PanelClick>[] = [label(`Checks of ${proc.id}`), radio("off", every === 0, { kind: "check", seconds: 0 })];
		const shown = [...choices];
		if (every > 0 && !shown.includes(every)) shown.push(every);
		for (const s of shown.sort((a, b) => a - b)) segs.push(radio(`every ${formatInterval(s)}`, every === s, { kind: "check", seconds: s }));
		if (every > 0) segs.push(label(proc.checkBy === "agent" ? "(set by the agent)" : "(set by you)"));
		return segs;
	}

	/** An output line, scrolled to column off of a view `view` columns wide. */
	private styleLine(l: Line, off = 0, view = Number.POSITIVE_INFINITY): string {
		if (l.ansi !== undefined) return closeSgr(` ${visibleSlice(untab(l.ansi), off, view)}`);
		const text = ` ${visibleSlice(untab(l.text), off, view)}`;
		return l.stream === "stderr" ? this.theme.fg("warning", text) : this.theme.fg("toolOutput", text);
	}

	/** A key line with its log line number, colored by kind. */
	private styleKeyLine(l: Line, off = 0, view = Number.POSITIVE_INFINITY): string {
		const num = this.theme.fg("dim", ` ${`L${l.n ?? "…"}`.padStart(7)} `);
		if (l.ansi !== undefined) return num + closeSgr(visibleSlice(untab(l.ansi), off, view));
		return num + this.theme.fg(KIND_COLOR[classifyLine(l.text) ?? "summary"], visibleSlice(untab(l.text), off, view));
	}

	dispose(): void {
		clearInterval(this.ticker);
		super.dispose();
	}
}
