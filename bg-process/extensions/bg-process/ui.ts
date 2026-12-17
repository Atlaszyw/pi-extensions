/**
 * What people see of background processes in pi's interactive terminal, driven by the mouse
 * only: there are no keys and no commands.
 *
 * - The bar under the input box: [Processes] opens the panel, next to how many processes run and
 *   failed; [Move to background] shows while a bash command runs in the foreground or the agent waits for a
 *   process, and moves them to the background.
 * - The monitor above the input box: live output of running processes. A click on a process
 *   opens its log in the panel; [Hide] hides the monitor.
 * - The panel, floating over the session: the list (a click selects a process, a second click
 *   opens its log), the log of one process, buttons to stop and clear processes and to scroll
 *   sideways, and choices for the monitor and periodic checks. [Close] is the only way out.
 *
 * pi hands the mouse over in fullscreen mode only. In regular mode the bar says so, the monitor
 * still shows, and nothing opens the panel (it could not be closed again).
 *
 * Drawing and click regions only; index.ts owns the processes and the settings.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type Focusable,
	sliceByColumn,
	truncateToWidth,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";

import { classifyLine, type KeyKind } from "./digest.ts";
import { type Columns, hStep, hWindow, maxOffset } from "../../../tui-kit/hscroll.ts";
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

// ---------------------------------------------------------------- click regions

/** A piece of a row: plain text (measured for its columns), how to draw it, and what a click on it does. */
interface Seg<A> {
	text: string;
	style?: (text: string) => string;
	click?: A;
}

interface Hit<A> {
	row: number;
	/** First column, 0-based, and one past the last. */
	start: number;
	end: number;
	action: A;
}

function hitAt<A>(hits: Hit<A>[], x: number, y: number): A | undefined {
	return hits.find((h) => h.row === y && x >= h.start && x < h.end)?.action;
}

/** Segments laid out on rows of `width` columns, `gap` spaces apart, wrapped between segments. */
function flow<A>(items: Seg<A>[], width: number, gap = 2): Seg<A>[][] {
	const rows: Seg<A>[][] = [];
	let row: Seg<A>[] = [];
	let used = 0;
	for (const item of items) {
		const w = visibleWidth(item.text);
		if (row.length > 0 && used + gap + w > width) {
			rows.push(row);
			row = [];
			used = 0;
		}
		if (row.length > 0) {
			row.push({ text: " ".repeat(gap) });
			used += gap;
		}
		row.push(item);
		used += w;
	}
	if (row.length > 0) rows.push(row);
	return rows;
}

/** One row of segments drawn from column `col`; its click regions (cut at column `limit`) go into `hits`. */
function draw<A>(segs: Seg<A>[], row: number, col: number, limit: number, hits: Hit<A>[]): string {
	let at = col;
	const out: string[] = [];
	for (const seg of segs) {
		const w = visibleWidth(seg.text);
		if (seg.click !== undefined && at < limit) hits.push({ row, start: at, end: Math.min(at + w, limit), action: seg.click });
		out.push(seg.style ? seg.style(seg.text) : seg.text);
		at += w;
	}
	return out.join("");
}

/** Mouse handling shared by every clickable thing here: the press is claimed too, so pi turns the release into a click instead of starting a text selection. */
function mouse<A>(hits: Hit<A>[], event: TuiMouseEvent, act: (action: A, event: TuiMouseEvent) => void): TuiMouseEventResult | undefined {
	if (event.button !== "left") return undefined;
	const hit = hitAt(hits, event.x, event.y);
	if (hit === undefined) return undefined;
	if (event.type === "press") return { handled: true, render: false };
	if (event.type !== "click") return undefined;
	act(hit, event);
	return { handled: true };
}

const button = <A>(t: Theme, label: string, click: A, tone: "accent" | "warning" = "accent"): Seg<A> => ({
	text: `[${label}]`,
	style: (s) => t.fg(tone, s),
	click,
});

const radio = <A>(t: Theme, label: string, chosen: boolean, click: A): Seg<A> => ({
	text: `${chosen ? "(•)" : "( )"} ${label}`,
	style: (s) => (chosen ? t.bold(t.fg("accent", s)) : t.fg("muted", s)),
	click,
});

const label = <A>(t: Theme, text: string, tone: "dim" | "warning" | "muted" = "dim"): Seg<A> => ({ text, style: (s) => t.fg(tone, s) });

// ---------------------------------------------------------------- the bar under the input box

export interface BarHost {
	procs(): Proc[];
	/** A bash command runs in the foreground, or the agent waits for a process. */
	blocking(): boolean;
	open(): void;
	background(): void;
	onDispose(): void;
}

type BarClick = "open" | "background";

/** [Processes] and what runs, and [Move to background] while something blocks the agent. */
export class ProcessBar implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly host: BarHost;
	private hits: Hit<BarClick>[] = [];

	constructor(tui: TUI, theme: Theme, host: BarHost) {
		this.tui = tui;
		this.theme = theme;
		this.host = host;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const t = this.theme;
		this.hits = [];
		// pi passes a handle that follows the renderer, so a switch of mode in /settings shows here.
		if (this.tui.mode !== "fullscreen") {
			return [truncateToWidth(t.fg("dim", " The process panel and Move to background work with the mouse, in pi's fullscreen mode (TUI mode in /settings)"), width, "…")];
		}
		const procs = this.host.procs();
		const running = procs.filter((p) => p.alive).length;
		const failed = procs.filter((p) => p.status === "failed").length;
		const segs: Seg<BarClick>[] = [button(t, "Processes", "open")];
		const counts = [running ? `${running} running` : procs.length ? `${procs.length} finished` : "", failed ? `${failed} failed` : ""].filter(Boolean);
		if (counts.length) segs.push({ text: counts.join(" · "), style: (s) => (failed ? t.fg("error", s) : t.fg("dim", s)) });
		if (this.host.blocking()) segs.push(button(t, "Move to background", "background", "warning"));
		const row = flow(segs, Math.max(1, width - 1))[0] ?? [];
		return [truncateToWidth(` ${draw(row, 0, 1, width, this.hits)}`, width, "…")];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return mouse(this.hits, event, (action) => {
			if (action === "open") this.host.open();
			else this.host.background();
		});
	}

	dispose(): void {
		this.host.onDispose();
	}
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
		return mouse(this.hits, event, (action) => {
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

/** Share of the terminal's height the panel takes; one free row and column around it. */
const PANEL_HEIGHT = 0.85;
export const PANEL_OVERLAY = { anchor: "center" as const, width: "90%" as const, maxHeight: "85%" as const, margin: 1 };

/** Rows the panel gets: all pi allows the overlay (it cuts off whatever is past that). */
function panelRows(terminalRows: number): number {
	return Math.max(1, Math.min(Math.floor(terminalRows * PANEL_HEIGHT), terminalRows - 2));
}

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
	close(): void;
	/** Keyboard focus left the panel while it is open: something in the session wants the user. */
	focusLost(): void;
	onDispose(): void;
}

type PanelClick =
	| { kind: "close" }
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

const CLOSE = "[Close]";

export class ProcessPanel implements Component, Focusable {
	/** Fullscreen viewport keys (PgUp, PgDn) come here, where they do nothing, instead of scrolling the session under the panel. */
	readonly capturesViewportInput = true;
	private selected: Proc | undefined;
	private mode: "list" | "logs" = "list";
	/** Logs mode: only error, warning and summary lines. */
	private keyOnly = false;
	/** Logs mode: absolute number of the top line shown, or undefined to follow new output. */
	private top: number | undefined;
	/** Columns scrolled to the right ([◀] [▶]): the command column in the list, the lines in a log. */
	private hOffset = 0;
	/** The furthest right worth scrolling, and the scrolled width, as of the last render. */
	private hMax = 0;
	private hView = 0;
	/** Rows of output in logs mode, as of the last render. */
	private room = 1;
	/** What the last click did, in the bottom edge until the next click. */
	private notice: string | undefined;
	private hits: Hit<PanelClick>[] = [];
	private isFocused = false;
	private readonly ticker: NodeJS.Timeout;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly host: PanelHost;

	constructor(tui: TUI, theme: Theme, host: PanelHost) {
		this.tui = tui;
		this.theme = theme;
		this.host = host;
		this.ticker = setInterval(() => this.tui.requestRender(), 500);
	}

	get focused(): boolean {
		return this.isFocused;
	}

	set focused(value: boolean) {
		const lost = this.isFocused && !value;
		this.isFocused = value;
		if (lost) this.host.focusLost();
	}

	/** Open on this process's log. */
	focusProc(proc: Proc) {
		this.selected = proc;
		this.mode = "logs";
		this.top = undefined;
		this.hOffset = 0;
	}

	invalidate(): void {}

	/** No keys: everything is done with the mouse. */
	handleInput(_data: string): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel" && event.wheelDelta) {
			const procs = this.procs();
			if (this.mode === "logs") this.scrollLogs(this.current(procs), event.wheelDelta);
			else this.step(procs, Math.sign(event.wheelDelta));
			return { handled: true };
		}
		return mouse(this.hits, event, (action, e) => {
			this.notice = undefined;
			this.act(action, (e.clickCount ?? 1) >= 2);
		});
	}

	private act(action: PanelClick, twice: boolean) {
		const procs = this.procs();
		const proc = this.current(procs);
		switch (action.kind) {
			case "close":
				this.host.close();
				return;
			case "row":
				// A second click on the selected process opens its log.
				if (twice && this.selected === action.proc) this.toLogs();
				else this.selected = action.proc;
				return;
			case "logs":
				this.toLogs();
				return;
			case "list":
				this.mode = "list";
				this.top = undefined;
				this.hOffset = 0;
				return;
			case "kill":
				if (proc?.alive) {
					this.host.kill(proc);
					this.notice = `Stopping ${proc.id}`;
				}
				return;
			case "clear": {
				const n = this.host.clear();
				this.notice = n ? `Cleared ${n} finished process${n === 1 ? "" : "es"} (logs kept)` : "No finished processes to clear";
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
				this.notice = this.host.setPolicy(action.policy);
				return;
			case "check":
				if (proc?.running) this.notice = this.host.setCheck(proc, action.seconds);
				return;
		}
	}

	private toLogs() {
		this.mode = "logs";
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

	/** The wheel over the list: the process above or below. */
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

	private edge(text: string): string {
		return this.theme.fg("border", text);
	}

	/** │line│, cut or padded to the inside. */
	private side(line: string, inner: number): string {
		const cut = visibleWidth(line) > inner ? truncateToWidth(line, inner, "…") : line;
		return `${this.edge("│")}${cut}${" ".repeat(Math.max(0, inner - visibleWidth(cut)))}${this.edge("│")}`;
	}

	/** A row of segments inside the frame, one column in from the border. */
	private segRow(segs: Seg<PanelClick>[], row: number, width: number): string {
		return this.side(` ${draw(segs, row, 2, width - 1, this.hits)}`, width - 2);
	}

	/** ├─ label ───┤ (or ╰ ╯ for the bottom). */
	private rule(left: string, text: string, right: string, inner: number): string {
		const fit = text ? truncateToWidth(text, Math.max(0, inner - 3), "…") : "";
		const head = fit ? `${this.edge("─ ")}${fit}${this.edge(" ")}` : "";
		return `${this.edge(left)}${head}${this.edge("─".repeat(Math.max(0, inner - visibleWidth(head))))}${this.edge(right)}`;
	}

	/** ╭─ title ──── [Close] ─╮, with the close button's click region. */
	private topEdge(title: string, width: number): string {
		const closeWidth = visibleWidth(CLOSE);
		const fit = truncateToWidth(title, Math.max(0, width - closeWidth - 9), "…");
		const fill = Math.max(1, width - 3 - visibleWidth(fit) - 1 - 1 - closeWidth - 3);
		const start = 3 + visibleWidth(fit) + 1 + fill + 1;
		this.hits.push({ row: 0, start, end: start + closeWidth, action: { kind: "close" } });
		return `${this.edge("╭─ ")}${fit}${this.edge(` ${"─".repeat(fill)} `)}${this.theme.fg("accent", CLOSE)}${this.edge(" ─╮")}`;
	}

	render(width: number): string[] {
		const t = this.theme;
		this.hits = [];
		const height = panelRows(this.tui.terminal.rows > 0 ? this.tui.terminal.rows : 24);
		// Too narrow for anything but the way out.
		if (width < 30 || height < 8) {
			this.hits.push({ row: 0, start: 0, end: Math.min(visibleWidth(CLOSE), width), action: { kind: "close" } });
			return [truncateToWidth(t.fg("accent", CLOSE), width, "")];
		}
		const procs = this.procs();
		const proc = this.current(procs);
		if (this.mode === "logs" && !proc) this.mode = "list";
		const out = this.mode === "logs" && proc ? this.logsView(proc, width, height) : this.listView(procs, proc, width, height);
		const bottom = this.notice ? t.fg("accent", this.notice) : "";
		out.push(this.rule("╰", bottom, "╯", width - 2));
		return out;
	}

	/** The process table, the selected one's last output, the buttons and the settings. */
	private listView(procs: Proc[], proc: Proc | undefined, width: number, height: number): string[] {
		const t = this.theme;
		const inner = width - 2;
		const running = procs.filter((p) => p.alive).length;
		const out = [this.topEdge(`${t.bold(t.fg("accent", "Background processes"))}${t.fg("dim", ` ${running} running, ${procs.length} in all`)}`, width)];

		// Fixed columns, then the whole command, which [◀] [▶] scroll (all rows together).
		const rows = procs.map((p) => {
			const s = p.snapshot();
			const [icon, color] = STATUS_ICON[s.status] ?? ["?", "warning"];
			const mark = p === proc ? t.fg("accent", "›") : " ";
			const prefix = `${mark}${t.fg(color, icon)} ${t.fg("toolTitle", s.id.padEnd(4))} ${t.bold(oneLine(s.name, 24).padEnd(24))} ${t.fg(color, describeStatus(s).padEnd(16))} ${t.fg("dim", formatDuration(s.runtimeMs).padStart(7))}  `;
			const command = s.command.replace(/\s+/g, " ").trim();
			return { p, prefix, command, view: Math.max(1, inner - visibleWidth(prefix)) };
		});
		this.hMax = Math.max(0, ...rows.map((r) => maxOffset(visibleWidth(r.command), r.view, COLS)));
		this.hView = rows.length ? Math.min(...rows.map((r) => r.view)) : inner;
		const off = Math.min(this.hOffset, this.hMax);

		const tools: Seg<PanelClick>[] = [];
		if (proc) tools.push(button(t, "View log", { kind: "logs" }));
		if (proc?.alive) tools.push(button(t, `Stop ${proc.id}`, { kind: "kill" }, "warning"));
		if (procs.some((p) => !p.alive)) tools.push(button(t, "Clear finished", { kind: "clear" }));
		if (this.hMax > 0) tools.push(button(t, "◀", { kind: "left" }), button(t, "▶", { kind: "right" }));
		if (!tools.length) tools.push(label(t, "Background processes show here, to view, stop and clear"));
		const mon = this.host.monitor();
		const monitor: Seg<PanelClick>[] = [
			label(t, "Monitor"),
			radio(t, "on", mon.on, { kind: "monitor", on: true }),
			radio(t, "off", !mon.on, { kind: "monitor", on: false }),
		];
		if (mon.on && mon.pin) monitor.push(label(t, `Only ${mon.pin.id}; switch back to all from its log`));
		const room = inner - 1;
		const lower = [...flow(tools, room), ...flow(monitor, room), ...flow(this.policySegs(), room)];

		// top edge, the table, a rule, the last output, a rule, the buttons and settings, the bottom edge
		const free = Math.max(2, height - 1 - 1 - 1 - lower.length - 1);
		const listRows = Math.min(Math.max(rows.length, 1), Math.max(1, Math.floor(free / 2)));
		const tailRows = Math.max(0, free - listRows);
		if (!rows.length) {
			out.push(this.side(t.fg("dim", " No background processes yet. The agent starts them with the process tool; long bash commands move here too."), inner));
		} else {
			const at = Math.max(0, rows.findIndex((r) => r.p === proc));
			const start = Math.max(0, Math.min(at - listRows + 1, rows.length - listRows));
			for (const r of rows.slice(start, start + listRows)) {
				// One column more than fits, so side() marks a cut on the right with …
				const row = r.prefix + t.fg("muted", hWindow(r.command, off, r.view + 1, COLS));
				this.hits.push({ row: out.length, start: 1, end: width - 1, action: { kind: "row", proc: r.p } });
				out.push(this.side(r.p === proc ? t.bg("selectedBg", row) : row, inner));
			}
		}
		while (out.length < 1 + listRows) out.push(this.side("", inner));
		const caption = proc ? `${proc.id} ${oneLine(proc.name, 30)} · ${proc.logPath}` : "";
		out.push(this.rule("├", caption ? t.fg("muted", caption) : "", "┤", inner));
		const lines = proc && tailRows ? proc.tail(tailRows) : [];
		for (const l of lines) out.push(this.side(this.styleLine(l), inner));
		for (let i = lines.length; i < tailRows; i++) out.push(this.side("", inner));
		out.push(this.rule("├", "", "┤", inner));
		for (const segs of lower) out.push(this.segRow(segs, out.length, width));
		return out;
	}

	/** Periodic checks: the policy for new background processes, as choices. */
	private policySegs(): Seg<PanelClick>[] {
		const t = this.theme;
		const { policy, paused, choices } = this.host.checks();
		const segs: Seg<PanelClick>[] = [
			label(t, "Periodic checks"),
			radio(t, "auto", policy.mode === "auto", { kind: "policy", policy: { mode: "auto" } }),
			radio(t, "off", policy.mode === "off", { kind: "policy", policy: { mode: "off" } }),
		];
		const shown = [...choices];
		if (policy.mode === "every" && !shown.includes(policy.seconds)) shown.push(policy.seconds);
		for (const s of shown.sort((a, b) => a - b)) {
			segs.push(radio(t, `every ${formatInterval(s)}`, policy.mode === "every" && policy.seconds === s, { kind: "policy", policy: { mode: "every", seconds: s } }));
		}
		if (paused) segs.push(label(t, "paused until you send a message", "warning"));
		return segs;
	}

	/** One process's log: buttons, the lines, its periodic checks and its log file. */
	private logsView(proc: Proc, width: number, height: number): string[] {
		const t = this.theme;
		const inner = width - 2;
		const s = proc.snapshot();
		const { all, base } = this.logLines(proc);

		const tools: Seg<PanelClick>[] = [button(t, "Back to list", { kind: "list" })];
		if (proc.alive) tools.push(button(t, `Stop ${proc.id}`, { kind: "kill" }, "warning"));
		tools.push(button(t, this.keyOnly ? "All lines" : "Key lines only", { kind: "keyOnly", on: !this.keyOnly }));
		tools.push(button(t, "Top", { kind: "top" }));
		if (this.top !== undefined) tools.push(button(t, "Follow", { kind: "follow" }));
		if (this.hMax > 0) tools.push(button(t, "◀", { kind: "left" }), button(t, "▶", { kind: "right" }));
		const pinned = this.host.monitor().pin === proc;
		tools.push(button(t, pinned ? "Monitor all" : "Monitor only this", { kind: "pin", on: !pinned }));
		const room = inner - 1;
		const toolRows = flow(tools, room);
		const checkRows = proc.running ? flow(this.checkSegs(proc), room) : [];

		// top edge, buttons, the lines, a rule, checks, the log file, the bottom edge
		this.room = Math.max(1, height - 1 - toolRows.length - 1 - checkRows.length - 1 - 1);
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

		const out = [this.topEdge(title, width)];
		for (const segs of toolRows) out.push(this.segRow(segs, out.length, width));
		for (const l of slice) out.push(this.side(this.keyOnly ? this.styleKeyLine(l, off, view) : this.styleLine(l, off, view), inner));
		for (let i = slice.length; i < this.room; i++) out.push(this.side("", inner));
		out.push(this.rule("├", "", "┤", inner));
		for (const segs of checkRows) out.push(this.segRow(segs, out.length, width));
		out.push(this.side(t.fg("dim", ` log ${s.logPath}`), inner));
		return out;
	}

	/** Periodic checks of one running process, as choices; who set it. */
	private checkSegs(proc: Proc): Seg<PanelClick>[] {
		const t = this.theme;
		const { choices } = this.host.checks();
		const every = proc.checkEveryMs / 1000;
		const segs: Seg<PanelClick>[] = [label(t, `Checks of ${proc.id}`), radio(t, "off", every === 0, { kind: "check", seconds: 0 })];
		const shown = [...choices];
		if (every > 0 && !shown.includes(every)) shown.push(every);
		for (const s of shown.sort((a, b) => a - b)) segs.push(radio(t, `every ${formatInterval(s)}`, every === s, { kind: "check", seconds: s }));
		if (every > 0) segs.push(label(t, proc.checkBy === "agent" ? "(set by the agent)" : "(set by you)"));
		return segs;
	}

	/** An output line, scrolled to column off of a view `view` columns wide. */
	private styleLine(l: Line, off = 0, view = Number.POSITIVE_INFINITY): string {
		const text = ` ${visibleSlice(untab(l.text), off, view)}`;
		return l.stream === "stderr" ? this.theme.fg("warning", text) : this.theme.fg("toolOutput", text);
	}

	/** A key line with its log line number, colored by kind. */
	private styleKeyLine(l: Line, off = 0, view = Number.POSITIVE_INFINITY): string {
		const num = this.theme.fg("dim", ` ${`L${l.n ?? "…"}`.padStart(7)} `);
		return num + this.theme.fg(KIND_COLOR[classifyLine(l.text) ?? "summary"], visibleSlice(untab(l.text), off, view));
	}

	dispose(): void {
		clearInterval(this.ticker);
		this.host.onDispose();
	}
}
