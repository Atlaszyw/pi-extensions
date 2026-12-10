/**
 * The chat window: one full-screen timeline of every group post and direct message in this
 * folder, a "send to" picker and an input box that sends as the user. Any interactive session
 * opens it over its own screen (the [群聊] button under its input box, or `/intercom chat`);
 * closing it goes back to that session, which kept working underneath all along.
 *
 * The window is not the session it opens in: it speaks as the user, never as that session, and
 * keeps nothing of it but the intercom root and the doorbell secret. It only reads the group
 * directories, `log/` and the registrations, and only writes sessions' inboxes, group posts and
 * log copies (through usermsg.ts) and roster.json.
 *
 * Only this file and index.ts import pi. The data model is timeline.ts and the sending is
 * usermsg.ts, both plain node; what is here is file polling and drawing.
 */

import { hostname } from "node:os";
import { basename } from "node:path";

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	Editor,
	Key,
	matchesKey,
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type {
	Component,
	EditorTheme,
	Focusable,
	KeybindingsManager,
	OverlayOptions,
	TUI,
	TuiMouseEvent,
	TuiMouseEventResult,
} from "@earendil-works/pi-tui";

import { DoorbellClient } from "./doorbell.ts";
import { Feed, TIMELINE_MAX } from "./feed.ts";
import { GROUP_LIMITS, removeGroupDir } from "./groups.ts";
import { hitAt, lineHits, type Hit } from "./hits.ts";
import { GroupPanel, type PanelAction, type PanelClick, type PanelLine, type PanelSegment, type PanelSession } from "./panel.ts";
import { PeerTracker, timing, displayName } from "./peers.ts";
import { LIMITS } from "./store.ts";
import type { Message } from "./store.ts";
import { completeMention, targetsFor } from "./timeline.ts";
import type { Entry, Measure, Timeline } from "./timeline.ts";
import { replacedBy, saveRoster } from "./roster.ts";
import { LOBBY, layoutTabs, seatNow, tabLabel, TAB_GAP, type TabKey } from "./tabs.ts";
import { outcomeText, recipientsFor, roster, sendAsUser, skippedFor, type GroupMembers } from "./usermsg.ts";
import type { SendOutcome, Target } from "./usermsg.ts";

/**
 * After Ctrl+C closed the window, Ctrl+C presses this soon after are dropped: they would land in the
 * session's input box, where one clears it and two in a row end the session.
 */
const CLOSE_KEY_GUARD_MS = 500;
/** After a load at the top found nothing (or memory is full), running into the top again reads nothing for this long. */
const OLDER_QUIET_MS = 2000;
const LOADING_OLDER = "正在加载更早的消息…";
/** Delivery lines kept for the window. */
const NOTE_MAX = 100;
/** "HH:MM " in front of every entry; wrapped lines are indented by it. */
const GUTTER = 6;
const NONE: SendOutcome = { none: true, delivered: [], mailbox: [], offline: [], failed: [], skipped: [] };
const HELP = "Enter 发送 · Shift+Enter 换行 · Tab 切换对象（输入 @ 时补全名字）· 滚轮 / PgUp / PgDn 翻看 · 点标签切换群聊 · 点顶栏的 [组] 管理组 · 点 [返回会话] 或 Ctrl+C 回到会话";
/** The top bar's button that opens and closes the group panel, at its first columns. */
const GROUP_BUTTON = "[组]";
/** The top bar's button that closes the window, at its right end. */
const CLOSE_BUTTON = "[返回会话]";
/** The button under a session's input box that opens the window. */
const OPEN_BUTTON = "[群聊]";
/** Panel rows are drawn this far in from the left edge. */
const PANEL_INDENT = 2;

/** What a click on the window can be for. */
type WindowClick = { kind: "panel-toggle" } | { kind: "close" } | { kind: "panel"; click: PanelClick } | { kind: "tab"; tab: TabKey };
/** What a session advertises when it understands a group leader's control messages. */
const LEADER_CAP = "leader-ctl";
/**
 * The window is an overlay that paints every row, not a component in pi's editor slot: in
 * fullscreen mode pi keeps a transcript row above that slot (plus a spacer row), and whatever
 * pi printed before the window opened — its startup notices, a changelog, the model-scope
 * hint — stayed visible in it. Painting the whole screen leaves nothing of pi's own layout.
 */
const WINDOW_OVERLAY: { overlay: true; overlayOptions: () => OverlayOptions } = {
	overlay: true,
	overlayOptions: () => ({ row: 0, col: 0, width: "100%", maxHeight: "100%" }),
};

function pollMs(env: NodeJS.ProcessEnv): number {
	const value = Number(env.PI_INTERCOM_POLL_MS);
	return Number.isFinite(value) && value > 0 ? value : 2000;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ------------------------------------------------------------------ pure layout helpers

/** Text written by other processes: no escape sequences or control characters reach the terminal. */
function clean(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => replaceControlCharacters(stripTerminalSequences(line)))
		.join("\n");
}

function cleanLabel(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text));
}

/** Local wall-clock time of an ISO timestamp, "HH:MM". */
function clock(sentAt: string): string {
	const t = new Date(sentAt);
	if (Number.isNaN(t.getTime())) return "--:--";
	return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** `HH:MM from → to [ask|reply] text`, wrapped under a time gutter. */
function entryLines(e: Entry, width: number, theme: Theme): string[] {
	const route = `${cleanLabel(e.from)} → ${cleanLabel(e.to)}`;
	const head = e.fromUser ? theme.bold(theme.fg("accent", route)) : theme.bold(route);
	const tone = e.kind === "ask" ? "warning" : e.kind === "reply" ? "success" : "accent";
	const kind = e.kind ? ` ${theme.fg(tone, e.kind === "rename" || e.kind === "new" ? `[${e.kind}]` : e.kind)}` : "";
	const text = clean(e.text);
	const body = e.fromUser ? theme.fg("accent", text) : text;
	const wrapped = wrapTextWithAnsi(`${head}${kind}  ${body}`, Math.max(1, width - GUTTER));
	const pad = " ".repeat(GUTTER);
	return wrapped.map((line, i) => (i === 0 ? `${theme.fg("dim", clock(e.sentAt))} ${line}` : `${pad}${line}`));
}

/** A line only this window shows (delivery outcome), indented under the entries. */
function noteLines(text: string, width: number, theme: Theme): string[] {
	const pad = " ".repeat(GUTTER);
	return wrapTextWithAnsi(theme.fg("dim", text), Math.max(1, width - GUTTER)).map((line) => `${pad}${line}`);
}

/** Folder on the left, sessions on the right; the sessions that do not fit become "…". */
function headerLine(left: string, sessions: string[], width: number): string {
	const room = width - visibleWidth(left) - 2;
	let right = "";
	for (const [i, s] of sessions.entries()) {
		const next = right === "" ? s : `${right}  ${s}`;
		// Keep room for "  …" while more sessions follow.
		const more = i < sessions.length - 1 ? 3 : 0;
		if (visibleWidth(next) + more > room) {
			right = right === "" ? "…" : `${right}  …`;
			break;
		}
		right = next;
	}
	const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right));
	return truncateToWidth(`${left}${" ".repeat(gap)}${right}`, width, "…");
}

function sameTarget(a: Target, b: Target): boolean {
	if (a.kind !== b.kind) return false;
	if (a.kind === "group" && b.kind === "group") return a.group === b.group;
	if (a.kind === "direct" && b.kind === "direct") return a.id === b.id;
	return true;
}

/** Start of the whitespace-delimited word that ends at the cursor. */
function wordStart(text: string, cursor: number): number {
	let start = cursor;
	while (start > 0 && !/\s/.test(text[start - 1])) start--;
	return start;
}

/** Editor position (line, column) as an offset into `lines.join("\n")`. */
function offsetOf(lines: string[], cursor: { line: number; col: number }): number {
	let offset = 0;
	for (let i = 0; i < cursor.line && i < lines.length; i++) offset += lines[i].length + 1;
	return offset + cursor.col;
}

// ------------------------------------------------------------------ the window

interface Note {
	/** The sent message's `sentAt`: the note sits under it once it is on the timeline. */
	sentAt: string;
	text: string;
	/** The tab it was sent from: its delivery line shows there only. */
	tab: TabKey;
}

interface ViewDeps {
	tui: TUI;
	theme: Theme;
	keybindings: KeybindingsManager;
	feed: Feed;
	folder: string;
	/** The intercom root: the panel writes roster.json and removes group directories here. */
	root: string;
	send: (target: Target, text: string, sentAt: Date) => Promise<SendOutcome>;
	/** Reads the folder again now instead of at the next poll. */
	refreshSoon: () => void;
	/** Closes the window; `byKey` when Ctrl+C did it rather than a click. */
	exit: (byKey: boolean) => void;
	/** Keyboard focus moved away from the window while it is on screen. */
	focusLost: () => void;
	dispose: () => void;
}

class ChatView implements Component, Focusable {
	/** Fullscreen PgUp/PgDn come here instead of scrolling pi's own transcript. */
	readonly capturesViewportInput = true;
	private readonly deps: ViewDeps;
	private readonly editor: Editor;
	private isFocused = false;
	/** Each tab's chosen send target; a tab not in here uses its first target. */
	private readonly selections = new Map<TabKey, { label: string; target: Target }>();
	/** The tab drawn last: when the feed moves off it because its group went, the window says so. */
	private shownTab: TabKey = LOBBY;
	/** One line above the input: why a send did not go, or what paging did. */
	private notice: string | undefined;
	private readonly notes: Note[] = [];
	private loadingOlder = false;
	/** Per tab: until `until`, running into the top reads nothing and shows `notice` again. */
	private readonly olderQuiet = new Map<TabKey, { until: number; notice: string }>();
	/** From the last render: rows the timeline had for entries (the "↓" row not counted). */
	private bodyRows = 1;
	private readonly lineCache = new Map<string, string[]>();
	private cacheWidth = 0;
	/** The group panel, while it is open; it takes the timeline's place. Driven by clicks only. */
	private panel: GroupPanel | undefined;
	/** The first panel line drawn (the wheel scrolls a panel taller than the window). */
	private panelScroll = 0;
	/** Where each clickable thing was drawn at the last render. */
	private hits: Hit<WindowClick>[] = [];

	constructor(deps: ViewDeps) {
		this.deps = deps;
		const { theme } = deps;
		const editorTheme: EditorTheme = {
			borderColor: (s) => theme.fg("border", s),
			selectList: {
				selectedPrefix: (t) => theme.fg("accent", t),
				selectedText: (t) => theme.fg("accent", t),
				description: (t) => theme.fg("muted", t),
				scrollInfo: (t) => theme.fg("dim", t),
				noMatch: (t) => theme.fg("warning", t),
			},
		};
		this.editor = new Editor(deps.tui, editorTheme);
		this.editor.onSubmit = (text) => this.submit(text);
	}

	get focused(): boolean {
		return this.isFocused;
	}

	set focused(value: boolean) {
		const lost = this.isFocused && !value;
		this.isFocused = value;
		this.editor.focused = value;
		if (lost) this.deps.focusLost();
	}

	invalidate(): void {
		this.lineCache.clear();
		this.editor.invalidate();
	}

	dispose(): void {
		this.deps.dispose();
	}

	handleInput(data: string): void {
		const kb = this.deps.keybindings;
		// A notice answers the last key only; what this key does may set a new one.
		this.notice = undefined;
		if (kb.matches(data, "app.clear")) {
			if (this.editor.getText() === "") {
				this.deps.exit(true);
				return;
			}
			this.editor.setText("");
		} else if (kb.matches(data, "tui.editor.pageUp")) {
			this.scroll(-this.pageLines());
		} else if (kb.matches(data, "tui.editor.pageDown")) {
			this.scroll(this.pageLines());
		} else if (kb.matches(data, "tui.input.tab")) {
			if (!this.complete()) this.cycle(1);
		} else if (matchesKey(data, Key.shift("tab"))) {
			this.cycle(-1);
		} else {
			this.editor.handleInput(data);
		}
		this.deps.tui.requestRender();
	}

	/**
	 * Clicks on the [组] and [返回会话] buttons, the tabs, and the group panel's buttons and rows are this window's; the
	 * wheel scrolls the timeline (or the panel, while it is open) wherever the pointer is. Every
	 * other mouse event still goes to pi, so text selection keeps working.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		// A press on something clickable is ours from the start: pi then turns the release into a
		// click for this window instead of starting a text selection (a second quick press on the
		// same spot would otherwise select a word and swallow the click).
		if (event.type === "press" && event.button === "left" && hitAt(this.hits, event.x, event.y) !== undefined) {
			return { handled: true, render: false };
		}
		if (event.type === "click" && event.button === "left") {
			const hit = hitAt(this.hits, event.x, event.y);
			if (hit === undefined) return undefined;
			this.notice = undefined;
			if (hit.kind === "close") {
				this.deps.exit(false);
				return { handled: true };
			}
			if (hit.kind === "panel-toggle") {
				if (this.panel) this.closePanel();
				else this.openPanel();
			} else if (hit.kind === "tab") {
				// A tab shows that group's chat: the panel, which sits in the chat's place, closes.
				if (this.panel) this.closePanel();
				this.deps.feed.tabs.show(hit.tab);
				this.shownTab = this.deps.feed.tabs.current();
			} else if (this.panel) {
				this.onPanel(this.panel.click(hit.click));
			}
			return { handled: true };
		}
		if (event.type !== "wheel" || !event.wheelDelta) return undefined;
		this.notice = undefined;
		if (this.panel) this.panelScroll = Math.max(0, this.panelScroll + event.wheelDelta);
		else this.scroll(event.wheelDelta);
		return { handled: true };
	}

	render(width: number): string[] {
		const { tui, theme, feed } = this.deps;
		if (width !== this.cacheWidth) {
			this.lineCache.clear();
			this.cacheWidth = width;
		}
		const terminalRows = tui.terminal.rows > 0 ? tui.terminal.rows : 24;
		const rows = terminalRows;

		// The tab on screen went away (its group was dissolved here or in another window): the
		// feed is on the lobby now; say why.
		const tab = feed.tabs.current();
		if (tab !== this.shownTab) {
			if (!feed.tabs.has(this.shownTab)) this.notice = `${this.shownTab} 已解散，回到大厅`;
			this.shownTab = tab;
		}

		// The top bar lists the sessions running now: in a group's tab, that group's members
		// (its leader starred); in the lobby, the whole folder.
		const group = tab === LOBBY ? undefined : feed.resolved().groups.find((g) => `#${g.name}` === tab);
		const sessions = roster(feed.tracker.peers())
			.filter((r) => group === undefined || group.members.includes(r.id))
			.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
			.map((r) => {
				const mark = r.legacy ? theme.fg("warning", "◌") : r.state === "online" ? theme.fg("success", "●") : theme.fg("dim", "○");
				return `${group?.leader === r.id ? "★ " : ""}${cleanLabel(r.label)} ${mark}`;
			});
		const button = this.panel ? theme.bold(theme.fg("accent", GROUP_BUTTON)) : theme.fg("accent", GROUP_BUTTON);
		const left = `${button}  ${theme.bold(`intercom · ${this.deps.folder}`)}`;
		this.hits = [{ row: 0, start: 0, end: Math.min(visibleWidth(GROUP_BUTTON), width), action: { kind: "panel-toggle" } }];
		// [返回会话] at the right end, after the sessions; a window too narrow for it still closes with Ctrl+C.
		const closeWidth = visibleWidth(CLOSE_BUTTON);
		let header: string;
		if (width >= closeWidth + 2 + visibleWidth(GROUP_BUTTON) + 8) {
			const main = headerLine(left, sessions, width - closeWidth - 2);
			const start = visibleWidth(main) + 2;
			header = `${main}  ${theme.fg("accent", CLOSE_BUTTON)}`;
			this.hits.push({ row: 0, start, end: start + closeWidth, action: { kind: "close" } });
		} else {
			header = headerLine(left, sessions, width);
		}
		const tabs = this.tabLines(width);
		const said = this.notice ?? this.panel?.notice();
		const notice = said ? [truncateToWidth(theme.fg("warning", said), width, "…")] : [];
		const picker = this.pickerLine(width);
		const editor = this.editor.render(width);
		const help = truncateToWidth(theme.fg("dim", this.panel ? this.panel.hint() : HELP), width, "…");
		const fixed = 1 + tabs.length + notice.length + 1 + editor.length + 1;
		const height = Math.max(1, rows - fixed);
		const body = this.panel ? this.panelBody(this.panel, width, height, 1 + tabs.length) : this.body(width, height);
		return [header, ...tabs, ...body, ...notice, picker, ...editor, help];
	}

	/**
	 * The tab row under the top bar, wrapped onto more rows when the tabs do not fit (none is cut,
	 * so every one can be clicked): the tab on screen stands out, a tab with unread news is coloured.
	 */
	private tabLines(width: number): string[] {
		const { theme, feed } = this.deps;
		const keys = feed.tabs.tabs();
		const current = feed.tabs.current();
		const labels = keys.map((k) => cleanLabel(tabLabel(k, feed.tabs.unread(k))));
		return layoutTabs(labels, width, visibleWidth).map((row, r) => {
			const segments: { text: string; click?: WindowClick }[] = [];
			const drawn: string[] = [];
			for (const [n, i] of row.entries()) {
				if (n > 0) {
					segments.push({ text: " ".repeat(TAB_GAP) });
					drawn.push(" ".repeat(TAB_GAP));
				}
				segments.push({ text: labels[i], click: { kind: "tab", tab: keys[i] } });
				const style =
					keys[i] === current
						? theme.bold(theme.fg("accent", labels[i]))
						: feed.tabs.unread(keys[i]) > 0
							? theme.bold(theme.fg("warning", labels[i]))
							: theme.fg("muted", labels[i]);
				drawn.push(style);
			}
			this.hits.push(...lineHits(1 + r, 0, segments, width, visibleWidth));
			return truncateToWidth(drawn.join(""), width, "…");
		});
	}

	// -------------------------------------------------------------- timeline area

	private linesOf(e: Entry, width: number): string[] {
		let lines = this.lineCache.get(e.key);
		if (!lines) {
			// Entries that fell off the timeline would otherwise stay here.
			if (this.lineCache.size > TIMELINE_MAX * 2) this.lineCache.clear();
			lines = entryLines(e, width, this.deps.theme);
			this.lineCache.set(e.key, lines);
		}
		return lines;
	}

	/** An entry plus the delivery lines of sends made between it and the next entry. */
	private blockOf(entries: readonly Entry[], i: number, width: number): string[] {
		const e = entries[i];
		const next = entries[i + 1];
		const tab = this.deps.feed.tabs.current();
		const notes = this.notes.filter((n) => n.tab === tab && n.sentAt >= e.sentAt && (!next || n.sentAt < next.sentAt));
		const lines = this.linesOf(e, width);
		if (notes.length === 0) return lines;
		return [...lines, ...notes.flatMap((n) => noteLines(n.text, width, this.deps.theme))];
	}

	/**
	 * The panel's lines in the timeline's place, from `panelScroll` on (kept in range here), with a
	 * click region for every button and row drawn. Body rows start at screen row `top`, under the top bar and the tab row.
	 */
	private panelBody(panel: GroupPanel, width: number, height: number, top: number): string[] {
		const lines = panel.lines();
		this.panelScroll = Math.min(this.panelScroll, Math.max(0, lines.length - height));
		const shown = lines.slice(this.panelScroll, this.panelScroll + height);
		const out = shown.map((line, i) => {
			const segments = line.segments.map((seg) => ({ ...seg, text: cleanLabel(seg.text) }));
			const toWindow = (seg: PanelSegment & { text: string }) =>
				seg.click ? { text: seg.text, click: { kind: "panel", click: seg.click } as WindowClick } : { text: seg.text };
			this.hits.push(...lineHits(top + i, PANEL_INDENT, segments.map(toWindow), width, visibleWidth));
			return truncateToWidth(`${" ".repeat(PANEL_INDENT)}${this.drawSegments(segments)}`, width, "…");
		});
		return [...out, ...Array<string>(Math.max(0, height - out.length)).fill("")];
	}

	private drawSegments(segments: PanelLine["segments"]): string {
		const { theme } = this.deps;
		return segments
			.map((seg) => {
				if (seg.style === "button") return theme.fg("accent", seg.text);
				if (seg.style === "accent") return theme.bold(theme.fg("accent", seg.text));
				if (seg.style === "dim") return theme.fg("dim", seg.text);
				return seg.text;
			})
			.join("");
	}

	private body(width: number, height: number): string[] {
		const { theme, feed } = this.deps;
		const timeline = this.timeline();
		const entries = timeline.entries();
		if (entries.length === 0) {
			this.bodyRows = height;
			const empty = feed.loaded ? "还没有消息。" : "加载中…";
			const tab = feed.tabs.current();
			const notes = this.notes.filter((n) => n.tab === tab);
			const lines = [theme.fg("dim", empty), ...notes.flatMap((n) => noteLines(n.text, width, theme))];
			return [...Array<string>(Math.max(0, height - lines.length)).fill(""), ...lines].slice(-height);
		}

		const measure = this.measure(width);
		// A stopped view gives its last row to the "↓" line.
		let rows = timeline.atBottom() ? height : Math.max(1, height - 1);
		let view = timeline.window(rows, measure);
		if (timeline.atBottom() && rows !== height) {
			// What was left below fit after all: the view follows the bottom again and needs no "↓".
			rows = height;
			view = timeline.window(rows, measure);
		}
		this.bodyRows = rows;
		const lines: string[] = [];
		for (let i = view.first; i < entries.length && lines.length < view.skip + rows; i++) lines.push(...this.blockOf(entries, i, width));
		const shown = lines.slice(view.skip, view.skip + rows);
		const out = [...Array<string>(rows - shown.length).fill(""), ...shown];
		if (!timeline.atBottom()) {
			const unseen = timeline.unseenBelow();
			out.push(unseen > 0 ? theme.fg("accent", `↓ ${unseen} 条新消息`) : theme.fg("dim", "↓ 下面还有消息，往下滚或按 PgDn 回到最新"));
		}
		return out;
	}

	/** The timeline of the tab on screen. */
	private timeline(): Timeline {
		const { tabs } = this.deps.feed;
		return tabs.timeline(tabs.current());
	}

	/** Lines each entry takes at this width, its delivery lines included. */
	private measure(width: number): Measure {
		const entries = this.timeline().entries();
		return (i) => this.blockOf(entries, i, width).length;
	}

	/** PgUp/PgDn: a screen less two lines, so the reader keeps their place. */
	private pageLines(): number {
		return Math.max(1, this.bodyRows - 2);
	}

	/** Moves the timeline by lines; running into the top of what is loaded reads older entries. */
	private scroll(delta: number): void {
		const hitTop = this.timeline().scrollBy(delta, this.bodyRows, this.measure(this.cacheWidth));
		if (!hitTop) return;
		// A wheel flick is a dozen events: one load at a time, and none for a while after the
		// disk had nothing older, so the top of a long history does not list log/ over and over.
		const quiet = this.olderQuiet.get(this.deps.feed.tabs.current());
		if (this.loadingOlder) this.notice = LOADING_OLDER;
		else if (quiet && Date.now() < quiet.until) this.notice = quiet.notice;
		else void this.older();
	}

	private async older(): Promise<void> {
		if (this.loadingOlder) return;
		this.loadingOlder = true;
		this.notice = LOADING_OLDER;
		this.deps.tui.requestRender();
		try {
			const { feed } = this.deps;
			const tab = feed.tabs.current();
			const added = await feed.serial(() => feed.loadOlder(tab));
			if (added === "full") this.notice = `时间线已有 ${TIMELINE_MAX} 条，不再往前加载`;
			else if (added.read === 0) this.notice = "没有更早的消息了";
			else if (added.here === 0) this.notice = "这一批里没有这一页的更早消息，继续往上翻再找";
			else this.notice = `已加载更早的 ${added.here} 条，继续往上翻可以看到`;
			if (added === "full" || added.read === 0) this.olderQuiet.set(tab, { until: Date.now() + OLDER_QUIET_MS, notice: this.notice });
		} catch (error) {
			this.notice = `加载更早的消息失败：${errorText(error)}`;
		} finally {
			this.loadingOlder = false;
			this.deps.tui.requestRender();
		}
	}

	// -------------------------------------------------------------- group panel

	private openPanel(): void {
		const { feed } = this.deps;
		const peers = feed.tracker.peers();
		const sessions: PanelSession[] = peers
			.filter((p) => p.reg.mode !== "print")
			.map((p) => {
				const by = replacedBy(peers, p.reg.id);
				const successor = by !== undefined ? feed.tracker.get(by) : undefined;
				return {
					id: p.reg.id,
					label: displayName(p.reg),
					state: p.state,
					legacy: !(p.reg.caps?.includes(LEADER_CAP) ?? false),
					...(by !== undefined ? { replacedBy: successor ? displayName(successor.reg) : by.replace(/-/g, "").slice(-8) } : {}),
				};
			});
		// Nothing folds the roster while the user edits it: a save would find it moved on.
		feed.holdFold = true;
		this.panel = new GroupPanel(feed.roster.current(), feed.resolved(), sessions);
		this.panelScroll = 0;
	}

	private closePanel(): void {
		this.panel = undefined;
		this.deps.feed.holdFold = false;
	}

	private onPanel(action: PanelAction): void {
		if (action.kind === "close") this.closePanel();
		else if (action.kind === "save") void this.savePanel(action);
		else if (action.kind === "needName") {
			// [下一步]: the box still holds the text. It is emptied only when the name is taken;
			// otherwise it is left exactly as it is (setText would drop a paste behind its marker).
			if (this.submitName(this.editor.getExpandedText())) this.editor.setText("");
		}
	}

	/** Hand the panel a group name; true when it was taken (the panel moved on to the edit view). */
	private submitName(text: string): boolean {
		const panel = this.panel;
		if (!panel) return false;
		panel.submitName(text);
		return panel.mode() === "edit";
	}

	/**
	 * Write the roster the panel made, then remove the post directories it names (a dissolved
	 * group, or a new one an older group left posts in). The roster first: a save refused because
	 * the roster moved on must not have deleted anything.
	 */
	private async savePanel(action: Extract<PanelAction, { kind: "save" }>): Promise<void> {
		const { feed, root } = this.deps;
		const said = this.panel?.notice();
		try {
			const saved = await saveRoster(root, action.roster, action.expectedRev);
			await feed.roster.refresh();
			if (!saved.ok) {
				this.openPanel();
				this.notice = "名单刚在别处改过，已重新载入，请再改一次";
				return;
			}
			for (const group of action.clear) await removeGroupDir(root, group);
			this.openPanel();
			this.notice = said ?? "已保存";
			this.deps.refreshSoon();
		} catch (error) {
			this.notice = `保存失败：${errorText(error)}`;
		} finally {
			this.deps.tui.requestRender();
		}
	}

	// -------------------------------------------------------------- picker and input

	private targets(): { label: string; target: Target }[] {
		const { feed } = this.deps;
		return targetsFor(feed.tabs.current(), feed.members(), feed.tracker.peers(), new Set(feed.resolved().redirects.keys()));
	}

	/**
	 * The tab's send target: the one chosen on this tab while it is still offered; a member that
	 * started over is followed to the session in its seat; otherwise the tab's first target (全体,
	 * or the group).
	 */
	private selection(): { label: string; target: Target } {
		return this.choose().choice;
	}

	/** The tab's send target, and the chosen one it stands in for when that one is no longer offered. */
	private choose(): { choice: { label: string; target: Target }; lost?: { label: string; target: Target } } {
		const list = this.targets();
		const kept = this.selections.get(this.deps.feed.tabs.current());
		if (kept) {
			const same = list.find((t) => sameTarget(t.target, kept.target));
			if (same) return { choice: same };
			if (kept.target.kind === "direct") {
				const id = seatNow(kept.target.id, this.deps.feed.tabs.seats());
				const moved = list.find((t) => sameTarget(t.target, { kind: "direct", id }));
				if (moved) return { choice: moved };
			}
			return { choice: list[0], lost: kept };
		}
		return { choice: list[0] };
	}

	private pickerLine(width: number): string {
		const { theme } = this.deps;
		const list = this.targets();
		const current = this.selection();
		const choices = list.map((t) => cleanLabel(t.label)).join(" / ");
		return truncateToWidth(`发给: ${theme.bold(theme.fg("accent", `[${cleanLabel(current.label)}]`))}  ${theme.fg("dim", `Tab: ${choices}`)}`, width, "…");
	}

	private cycle(step: 1 | -1): void {
		const list = this.targets();
		const at = list.findIndex((t) => sameTarget(t.target, this.selection().target));
		this.selections.set(this.deps.feed.tabs.current(), list[at < 0 ? 0 : (at + step + list.length) % list.length]);
	}

	/** Completes an `@name` at the cursor; false when the cursor is not on one. */
	private complete(): boolean {
		const text = this.editor.getText();
		const cursor = offsetOf(this.editor.getLines(), this.editor.getCursor());
		const start = wordStart(text, cursor);
		if (!text.slice(start, cursor).startsWith("@")) return false;
		const names = recipientsFor(this.selection().target, this.deps.feed.tracker.peers(), this.deps.feed.members()).map((r) => r.label);
		const done = completeMention(text, cursor, names);
		if (!done) return true;
		const typed = text.slice(start, cursor);
		const replacement = done.input.slice(start, done.cursor);
		// Usually only letters are added at the cursor; a different case rewrites the whole text.
		if (replacement.startsWith(typed)) this.editor.insertTextAtCursor(replacement.slice(typed.length));
		else this.editor.setText(done.input);
		return true;
	}

	private submit(text: string): void {
		// While the panel asks for a new group's name, Enter in the input box hands it the name.
		if (this.panel?.mode() === "naming") {
			// The editor has emptied itself (and expanded any paste): put a refused name back.
			if (!this.submitName(text)) this.editor.setText(text);
			this.deps.tui.requestRender();
			return;
		}
		if (text === "") return;
		// A member chosen before it started over is reached in its new session (see choose).
		const { choice, lost } = this.choose();
		if (lost) {
			// The session chosen stopped or left this tab's group while the user typed: never widen a
			// message meant for one session to the group or to everyone without a fresh Enter.
			this.editor.setText(text);
			this.selections.delete(this.deps.feed.tabs.current());
			this.notice = `没有发送：${cleanLabel(lost.label)} 已经不在发送对象里，对象改为 [${cleanLabel(choice.label)}]，确认后再按 Enter`;
			return;
		}
		const target = choice.target;
		const limit = target.kind === "group" ? GROUP_LIMITS.textBytes : LIMITS.textBytes;
		const bytes = Buffer.byteLength(text, "utf8");
		// The editor empties itself before calling here: a message that does not go is put back.
		if (bytes > limit) {
			this.editor.setText(text);
			this.notice = `正文 ${bytes} 字节，超过上限 ${limit} 字节；长内容请写进项目里的文件，再发它的路径`;
			return;
		}
		const peers = this.deps.feed.tracker.peers();
		const members = this.deps.feed.members();
		if (recipientsFor(target, peers, members).length === 0) {
			this.editor.setText(text);
			// Before the first scan the roster is simply not known yet: do not claim there is nobody.
			// After it, name the exited sessions an "all" or group send leaves out (nothing is sent,
			// so the outcome is only about who was skipped).
			this.notice = this.deps.feed.loaded
				? outcomeText({ ...NONE, skipped: skippedFor(target, peers, members) }, target)
				: "还在加载会话列表，请稍等";
			return;
		}
		this.editor.addToHistory(text);
		const sentAt = new Date();
		const note: Note = { sentAt: sentAt.toISOString(), text: "发送中…", tab: this.deps.feed.tabs.current() };
		this.notes.push(note);
		if (this.notes.length > NOTE_MAX) this.notes.shift();
		this.timeline().toBottom();
		this.deps.send(target, text, sentAt).then(
			(outcome) => {
				note.text = outcomeText(outcome, target);
			},
			(error: unknown) => {
				note.text = `发送失败：${errorText(error)}`;
			},
		).finally(() => {
			this.deps.refreshSoon();
			this.deps.tui.requestRender();
		});
	}
}

// ------------------------------------------------------------------ entry points

/** What the window needs from the session it opens in. */
export interface ChatHost {
	/** The intercom root the session runs on. */
	root: string;
	/** The doorbell secret, to ring the sessions it writes to. */
	secret: Buffer;
	/**
	 * Called once when the window is gone: the user closed it, or pi removed it (reload or a
	 * session switch, which leave the promise of openChat pending).
	 */
	onClosed: () => void;
}

/**
 * Opens the chat window over the screen of the session whose `ctx` this is, and resolves when the
 * user closes it. The session keeps running underneath. The caller checks for an interactive
 * terminal first.
 */
export async function openChat(ctx: ExtensionContext, host: ChatHost): Promise<void> {
	const env = process.env;
	const { root, secret } = host;
	const client = env.PI_INTERCOM_TCP === "0" ? undefined : new DoorbellClient({ secret });
	const ring = client
		? async (id: string, tcp: { port: number; addrs: string[] }, msg: Message) => (await client.ring(id, tcp, msg)).ok
		: undefined;
	const feed = new Feed(root, new PeerTracker(timing(env)));
	const machine = hostname();
	const folder = basename(ctx.cwd) || ctx.cwd;

	await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
		let timer: NodeJS.Timeout | undefined;
		const stop = () => {
			if (timer) clearInterval(timer);
			timer = undefined;
		};
		let busy = false;
		const tick = async () => {
			if (busy || !timer) return;
			busy = true;
			try {
				await feed.serial(() => feed.refresh());
			} catch {
				// Every read in refresh is already guarded; nothing here is worth stopping for.
			} finally {
				busy = false;
				tui.requestRender();
			}
		};
		/** Set once the window is on its way out, however it goes. */
		let closing = false;
		let disposed = false;
		const close = (byKey: boolean) => {
			if (closing) return;
			closing = true;
			stop();
			done();
			if (byKey) guardCloseKey(ctx, keybindings);
		};
		const view = new ChatView({
			tui,
			theme,
			keybindings,
			feed,
			folder,
			root,
			send: (target, text, sentAt) =>
				sendAsUser({
					root,
					peers: feed.tracker.peers(),
					members: feed.members(),
					target,
					text,
					host: machine,
					...(env.LSB_JOBID ? { job: env.LSB_JOBID } : {}),
					...(ring ? { ring } : {}),
					now: () => sentAt,
				}),
			refreshSoon: () => void tick(),
			exit: close,
			// Focus leaves an open window only when the session underneath needs the user: an
			// extension asks a question or wants a confirmation. That dialog would take every key
			// typed here (an Enter picks its first answer) while the window hides it, so the window
			// steps aside. Not from inside pi's focus change: closing moves focus again.
			focusLost: () => {
				setTimeout(() => {
					if (closing) return;
					close(false);
					try {
						ctx.ui.notify("聊天窗口已关闭：这个会话在等你回应", "info");
					} catch {
						// The session is being replaced.
					}
				}, 0);
			},
			// pi disposes the component after done(), and also on reload or a session switch without
			// calling done() (its focus moves first: the closing flag keeps focusLost quiet then).
			dispose: () => {
				stop();
				closing = true;
				if (disposed) return;
				disposed = true;
				host.onClosed();
			},
		});
		timer = setInterval(() => void tick(), pollMs(env));
		timer.unref();
		void tick();
		return view;
	}, WINDOW_OVERLAY);
}

/** Drops the Ctrl+C presses that follow the one that closed the window (see CLOSE_KEY_GUARD_MS). */
function guardCloseKey(ctx: ExtensionContext, keybindings: KeybindingsManager): void {
	const until = Date.now() + CLOSE_KEY_GUARD_MS;
	let off: (() => void) | undefined;
	try {
		off = ctx.ui.onTerminalInput((data) =>
			Date.now() < until && keybindings.matches(data, "app.clear") ? { consume: true } : undefined,
		);
	} catch {
		// The session is being replaced; there is no input box left to protect.
		return;
	}
	setTimeout(() => off?.(), CLOSE_KEY_GUARD_MS).unref();
}

/**
 * The one-line widget under a session's input box: a [群聊] button that opens the window. pi only
 * hands the mouse over in fullscreen mode; in regular mode the line says to type the command.
 */
export function chatButton(open: () => void): (tui: TUI, theme: Theme) => Component {
	const pad = 1;
	const onButton = (event: TuiMouseEvent) =>
		event.button === "left" && event.y === 0 && event.x >= pad && event.x < pad + visibleWidth(OPEN_BUTTON);
	return (tui, theme) => ({
		render(width: number): string[] {
			// pi passes a handle that follows the renderer, so a switch of mode in /settings shows here.
			const line =
				tui.mode === "fullscreen"
					? `${" ".repeat(pad)}${theme.fg("accent", OPEN_BUTTON)}`
					: `${" ".repeat(pad)}${theme.fg("dim", "群聊：输入 /intercom chat 打开")}`;
			return [truncateToWidth(line, width, "…")];
		},
		handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
			if (!onButton(event)) return undefined;
			// The press is ours too, so pi turns the release into a click here instead of starting a
			// text selection.
			if (event.type === "press") return { handled: true, render: false };
			if (event.type !== "click") return undefined;
			open();
			return { handled: true };
		},
		invalidate() {},
	});
}
