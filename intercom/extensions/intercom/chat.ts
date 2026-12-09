/**
 * The chat window (`pi --intercom-chat`): one full-screen timeline of every group post and
 * direct message in this folder, a "send to" picker and an input box that sends as the user.
 *
 * The window is not a session: it never registers, never receives, joins no group. It only
 * reads the group directories, `log/` and the registrations, and only writes other sessions'
 * inboxes, group posts and log copies (through usermsg.ts).
 *
 * Only this file and index.ts import pi. The data model is timeline.ts and the sending is
 * usermsg.ts, both plain node; what is here is file polling and drawing.
 */

import { hostname } from "node:os";
import { basename } from "node:path";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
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
import { GROUP_LIMITS, listGroupKeys, listGroups, readGroupMessage, removeGroupDir } from "./groups.ts";
import { hitAt, lineHits, type Hit } from "./hits.ts";
import { GroupPanel, type PanelAction, type PanelClick, type PanelLine, type PanelSegment, type PanelSession } from "./panel.ts";
import { listLogDays, listLogKeys, logDay, readLogMessage } from "./log.ts";
import { PeerTracker, scanPeers, timing, displayName } from "./peers.ts";
import { LIMITS, loadSecret, openRoot } from "./store.ts";
import type { Message } from "./store.ts";
import { Timeline, completeMention, entryFromLog, entryFromPost, targetsFor } from "./timeline.ts";
import type { Entry, Measure } from "./timeline.ts";
import { RosterCache, foldIfNeeded, replacedBy, resolveRoster, saveRoster, type ResolvedRoster } from "./roster.ts";
import { followTakeover, outcomeText, recipientsFor, roster, sendAsUser, skippedFor, type GroupMembers } from "./usermsg.ts";
import type { SendOutcome, Target } from "./usermsg.ts";

/** Newest posts read from a group the first time it is seen. */
const GROUP_FIRST = 300;
/** Most entries one load at the top reads. */
const PAGE = 300;
/** After a load at the top found nothing (or memory is full), running into the top again reads nothing for this long. */
const OLDER_QUIET_MS = 2000;
const LOADING_OLDER = "正在加载更早的消息…";
/** Entries kept in memory; older ones fall off. */
const TIMELINE_MAX = 3000;
/** Files read at once. */
const READ_CONCURRENCY = 16;
/** Delivery lines kept for the window. */
const NOTE_MAX = 100;
/** "HH:MM " in front of every entry; wrapped lines are indented by it. */
const GUTTER = 6;
const DAY_MS = 86_400_000;
/**
 * `Feed.floors` keys: one per source, and the log never shares a key with a group — a group
 * may legally be called "log", and then the two would move each other's boundary.
 */
const LOG_FLOOR = "l:";
const groupFloor = (group: string) => `g:${group}`;
const NONE: SendOutcome = { none: true, delivered: [], mailbox: [], offline: [], failed: [], skipped: [] };
const HELP = "Enter 发送 · Shift+Enter 换行 · Tab 切换对象（输入 @ 时补全名字）· 滚轮 / PgUp / PgDn 翻看 · 点顶栏的 [组] 管理组 · Ctrl+C 退出";
/** The top bar's button that opens and closes the group panel, at its first columns. */
const GROUP_BUTTON = "[组]";
/** Panel rows are drawn this far in from the left edge. */
const PANEL_INDENT = 2;

/** What a click on the window can be for. */
type WindowClick = { kind: "panel-toggle" } | { kind: "panel"; click: PanelClick };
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

// ------------------------------------------------------------------ files → timeline

interface ReadTask {
	id: string;
	read: () => Promise<Entry | undefined>;
}

/**
 * Everything the window knows from disk: sessions, groups and the timeline. Each source (the
 * log, or one group) has a floor: keys from it up are read as they appear, older ones only
 * when the user pages back. A file is read once; a failed read is retried on the next round.
 */
class Feed {
	readonly timeline = new Timeline({ max: TIMELINE_MAX });
	readonly tracker: PeerTracker;
	/** The groups the user formed (roster.json), as last read. */
	readonly roster: RosterCache;
	/** Set by the group panel while it edits, so the window does not fold the roster under it. */
	holdFold = false;
	private readonly root: string;
	private readonly names = new Map<string, string>();
	/** Timeline keys read, being read, or unreadable for good. */
	private readonly seen = new Set<string>();
	private readonly floors = new Map<string, string>();
	private readonly groupKeys = new Map<string, string[]>();
	private chain: Promise<void> = Promise.resolve();
	loaded = false;

	constructor(root: string, tracker: PeerTracker) {
		this.root = root;
		this.tracker = tracker;
		this.roster = new RosterCache(root);
	}

	/** Refresh and paging touch the same floors: one at a time. */
	serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.chain.then(fn);
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	/** The groups in the roster, by name. A post directory the roster does not have is not shown. */
	groups(): string[] {
		return Object.keys(this.roster.current().groups).sort();
	}

	/** The roster resolved against the sessions as last scanned. */
	resolved(): ResolvedRoster {
		return resolveRoster(this.roster.current(), this.tracker.peers());
	}

	/** Each group's members now: who a group send reaches. */
	members(): GroupMembers {
		return new Map(this.resolved().groups.map((g) => [g.name, g.members]));
	}

	async refresh(nowMs: number = Date.now()): Promise<void> {
		try {
			await scanPeers(this.root, this.tracker);
		} catch {
			// The registrations are read again next round.
		}
		for (const p of this.tracker.peers()) this.names.set(p.reg.id, displayName(p.reg));
		// The window is the roster's only writer: it keeps the ids there those of the sessions now
		// in each seat, so takeover chains stay one step long.
		if (this.holdFold) await this.roster.refresh();
		else await foldIfNeeded(this.root, this.roster, this.tracker.peers()).catch(() => false);

		const tasks: ReadTask[] = [];
		const inRoster = new Set(this.groups());
		const dirs = (await listGroups(this.root).catch(() => undefined))?.filter((g) => inRoster.has(g));
		for (const group of dirs ?? []) {
			const keys = await listGroupKeys(this.root, group).catch(() => undefined);
			if (!keys) continue;
			this.groupKeys.set(group, keys);
			let floor = this.floors.get(groupFloor(group));
			if (floor === undefined) {
				floor = keys.length > GROUP_FIRST ? keys[keys.length - GROUP_FIRST] : "";
				this.floors.set(groupFloor(group), floor);
			}
			for (const key of keys) if (key >= floor) this.queue(tasks, `g:${group}:${key}`, () => this.readPost(group, key));
		}

		const yesterday = logDay(new Date(nowMs - DAY_MS).toISOString());
		const listed: { day: string; key: string }[] = [];
		for (const day of [yesterday, logDay(new Date(nowMs).toISOString())]) {
			const keys = await listLogKeys(this.root, day).catch(() => undefined);
			for (const key of keys ?? []) listed.push({ day, key });
		}
		let logFloor = this.floors.get(LOG_FLOOR);
		if (logFloor === undefined) {
			// Today and yesterday, unless that is more than the timeline keeps.
			logFloor = listed.length > TIMELINE_MAX ? listed[listed.length - TIMELINE_MAX].key : yesterday.replace(/-/g, "");
			this.floors.set(LOG_FLOOR, logFloor);
		}
		for (const { day, key } of listed) if (key >= logFloor) this.queue(tasks, `l:${key}`, () => this.readCopy(day, key));

		this.timeline.add(await this.readAll(tasks));
		this.loaded = true;
	}

	/** Reads up to one page of entries older than everything loaded; "full" when memory is. */
	async loadOlder(): Promise<number | "full"> {
		const room = TIMELINE_MAX - this.timeline.entries().length;
		if (room <= 0) return "full";
		const want = Math.min(PAGE, room);
		const found: (ReadTask & { source: string; key: string })[] = [];

		const logFloor = this.floors.get(LOG_FLOOR);
		if (logFloor !== undefined) {
			const days = (await listLogDays(this.root).catch(() => [] as string[])).filter((d) => d.replace(/-/g, "") <= logFloor.slice(0, 8));
			let count = 0;
			for (const day of days.reverse()) {
				const keys = await listLogKeys(this.root, day).catch(() => undefined);
				// A day that cannot be listed now stops the walk, so the floor never passes it.
				if (!keys) break;
				// Unseen keys above the floor are copies an earlier page failed to read: retry them.
				const older = keys.filter((k) => k < logFloor || !this.seen.has(`l:${k}`));
				for (const key of older) found.push({ source: LOG_FLOOR, key, id: `l:${key}`, read: () => this.readCopy(day, key) });
				count += older.length;
				if (count >= want) break;
			}
		}
		for (const [group, keys] of this.groupKeys) {
			const floor = this.floors.get(groupFloor(group));
			if (floor === undefined) continue;
			for (const key of keys.filter((k) => k < floor).slice(-want)) {
				found.push({ source: groupFloor(group), key, id: `g:${group}:${key}`, read: () => this.readPost(group, key) });
			}
		}

		// Keys of every source start with the send time, so the newest `want` across sources is
		// a run at the top of each source: each floor moves down to the oldest key taken from it.
		found.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
		const taken = found.slice(0, want);
		for (const t of taken) {
			const floor = this.floors.get(t.source);
			if (floor === undefined || t.key < floor) this.floors.set(t.source, t.key);
		}
		const tasks: ReadTask[] = [];
		for (const t of taken) this.queue(tasks, t.id, t.read);
		return this.timeline.add(await this.readAll(tasks));
	}

	private queue(tasks: ReadTask[], id: string, read: () => Promise<Entry | undefined>): void {
		if (this.seen.has(id)) return;
		this.seen.add(id);
		tasks.push({ id, read });
	}

	private async readPost(group: string, key: string): Promise<Entry | undefined> {
		const msg = await readGroupMessage(this.root, group, key);
		// Gone (cleaned up) or unreadable for good: stays seen, never read again.
		if (msg === "missing" || msg === "bad") return undefined;
		return entryFromPost(group, key, msg, this.names);
	}

	private async readCopy(day: string, key: string): Promise<Entry | undefined> {
		const msg = await readLogMessage(this.root, day, key);
		if (msg === "missing" || msg === "bad") return undefined;
		return entryFromLog(key, msg, this.names);
	}

	private async readAll(tasks: ReadTask[]): Promise<Entry[]> {
		const out: Entry[] = [];
		let next = 0;
		const worker = async () => {
			while (next < tasks.length) {
				const task = tasks[next++];
				try {
					const entry = await task.read();
					if (entry) out.push(entry);
				} catch {
					// A transient error (NFS): read it again next round.
					this.seen.delete(task.id);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, tasks.length) }, worker));
		// In time order, each Timeline.add insert lands at the end instead of scanning back.
		return out.sort((a, b) => (a.sentAt !== b.sentAt ? (a.sentAt < b.sentAt ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	}
}

// ------------------------------------------------------------------ the window

interface Note {
	/** The sent message's `sentAt`: the note sits under it once it is on the timeline. */
	sentAt: string;
	text: string;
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
	exit: () => void;
	dispose: () => void;
}

class ChatView implements Component, Focusable {
	/** Fullscreen PgUp/PgDn come here instead of scrolling pi's own transcript. */
	readonly capturesViewportInput = true;
	private readonly deps: ViewDeps;
	private readonly editor: Editor;
	private isFocused = false;
	private selected: { label: string; target: Target } = { label: "全体", target: { kind: "all" } };
	/** One line above the input: why a send did not go, or what paging did. */
	private notice: string | undefined;
	private readonly notes: Note[] = [];
	private loadingOlder = false;
	/** Until then, running into the top reads nothing and shows `olderNotice` again. */
	private olderQuietUntil = 0;
	private olderNotice = "";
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
		this.isFocused = value;
		this.editor.focused = value;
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
				this.deps.exit();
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
	 * Clicks on the [组] button and on the group panel's buttons and rows are this window's; the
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
			if (hit.kind === "panel-toggle") {
				if (this.panel) this.closePanel();
				else this.openPanel();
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

		// The top bar is the folder's roster, not the send targets: a session that exited is still
		// listed (as ○), even though a 全体 or group send leaves it out.
		const sessions = roster(feed.tracker.peers())
			.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
			.map((r) => {
				const mark = r.legacy ? theme.fg("warning", "◌") : r.state === "online" ? theme.fg("success", "●") : theme.fg("dim", "○");
				return `${cleanLabel(r.label)} ${mark}`;
			});
		const button = this.panel ? theme.bold(theme.fg("accent", GROUP_BUTTON)) : theme.fg("accent", GROUP_BUTTON);
		const header = headerLine(`${button}  ${theme.bold(`intercom · ${this.deps.folder}`)}`, sessions, width);
		this.hits = [{ row: 0, start: 0, end: Math.min(visibleWidth(GROUP_BUTTON), width), action: { kind: "panel-toggle" } }];
		const said = this.notice ?? this.panel?.notice();
		const notice = said ? [truncateToWidth(theme.fg("warning", said), width, "…")] : [];
		const picker = this.pickerLine(width);
		const editor = this.editor.render(width);
		const help = truncateToWidth(theme.fg("dim", this.panel ? this.panel.hint() : HELP), width, "…");
		const fixed = 1 + notice.length + 1 + editor.length + 1;
		const height = Math.max(1, rows - fixed);
		const body = this.panel ? this.panelBody(this.panel, width, height) : this.body(width, height);
		return [header, ...body, ...notice, picker, ...editor, help];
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
		const notes = this.notes.filter((n) => n.sentAt >= e.sentAt && (!next || n.sentAt < next.sentAt));
		const lines = this.linesOf(e, width);
		if (notes.length === 0) return lines;
		return [...lines, ...notes.flatMap((n) => noteLines(n.text, width, this.deps.theme))];
	}

	/**
	 * The panel's lines in the timeline's place, from `panelScroll` on (kept in range here), with a
	 * click region for every button and row drawn. Body rows start at screen row 1, under the top bar.
	 */
	private panelBody(panel: GroupPanel, width: number, height: number): string[] {
		const lines = panel.lines();
		this.panelScroll = Math.min(this.panelScroll, Math.max(0, lines.length - height));
		const shown = lines.slice(this.panelScroll, this.panelScroll + height);
		const out = shown.map((line, i) => {
			const segments = line.segments.map((seg) => ({ ...seg, text: cleanLabel(seg.text) }));
			const toWindow = (seg: PanelSegment & { text: string }) =>
				seg.click ? { text: seg.text, click: { kind: "panel", click: seg.click } as WindowClick } : { text: seg.text };
			this.hits.push(...lineHits(1 + i, PANEL_INDENT, segments.map(toWindow), width, visibleWidth));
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
		const timeline = feed.timeline;
		const entries = timeline.entries();
		if (entries.length === 0) {
			this.bodyRows = height;
			const empty = feed.loaded ? "还没有消息。" : "加载中…";
			const lines = [theme.fg("dim", empty), ...this.notes.flatMap((n) => noteLines(n.text, width, theme))];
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

	/** Lines each entry takes at this width, its delivery lines included. */
	private measure(width: number): Measure {
		const entries = this.deps.feed.timeline.entries();
		return (i) => this.blockOf(entries, i, width).length;
	}

	/** PgUp/PgDn: a screen less two lines, so the reader keeps their place. */
	private pageLines(): number {
		return Math.max(1, this.bodyRows - 2);
	}

	/** Moves the timeline by lines; running into the top of what is loaded reads older entries. */
	private scroll(delta: number): void {
		const hitTop = this.deps.feed.timeline.scrollBy(delta, this.bodyRows, this.measure(this.cacheWidth));
		if (!hitTop) return;
		// A wheel flick is a dozen events: one load at a time, and none for a while after the
		// disk had nothing older, so the top of a long history does not list log/ over and over.
		if (this.loadingOlder) this.notice = LOADING_OLDER;
		else if (Date.now() < this.olderQuietUntil) this.notice = this.olderNotice;
		else void this.older();
	}

	private async older(): Promise<void> {
		if (this.loadingOlder) return;
		this.loadingOlder = true;
		this.notice = LOADING_OLDER;
		this.deps.tui.requestRender();
		try {
			const added = await this.deps.feed.serial(() => this.deps.feed.loadOlder());
			if (added === "full") this.notice = `时间线已有 ${TIMELINE_MAX} 条，不再往前加载`;
			else if (added === 0) this.notice = "没有更早的消息了";
			else this.notice = `已加载更早的 ${added} 条，继续往上翻可以看到`;
			if (added === "full" || added === 0) {
				this.olderQuietUntil = Date.now() + OLDER_QUIET_MS;
				this.olderNotice = this.notice;
			}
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
		return targetsFor(this.deps.feed.groups(), this.deps.feed.tracker.peers(), new Set(this.deps.feed.resolved().redirects.keys()));
	}

	private pickerLine(width: number): string {
		const { theme } = this.deps;
		const list = this.targets();
		const current = list.find((t) => sameTarget(t.target, this.selected.target)) ?? this.selected;
		const choices = list.map((t) => cleanLabel(t.label)).join(" / ");
		return truncateToWidth(`发给: ${theme.bold(theme.fg("accent", `[${cleanLabel(current.label)}]`))}  ${theme.fg("dim", `Tab: ${choices}`)}`, width, "…");
	}

	private cycle(step: 1 | -1): void {
		const list = this.targets();
		const at = list.findIndex((t) => sameTarget(t.target, this.selected.target));
		this.selected = list[at < 0 ? 0 : (at + step + list.length) % list.length];
	}

	/** Completes an `@name` at the cursor; false when the cursor is not on one. */
	private complete(): boolean {
		const text = this.editor.getText();
		const cursor = offsetOf(this.editor.getLines(), this.editor.getCursor());
		const start = wordStart(text, cursor);
		if (!text.slice(start, cursor).startsWith("@")) return false;
		const names = recipientsFor(this.selected.target, this.deps.feed.tracker.peers(), this.deps.feed.members()).map((r) => r.label);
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
		// A member chosen before it started over is reached in its new session.
		const target = followTakeover(this.selected.target, this.deps.feed.resolved().redirects);
		if (target !== this.selected.target) {
			this.selected = this.targets().find((t) => sameTarget(t.target, target)) ?? { label: this.selected.label, target };
		}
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
		const note: Note = { sentAt: sentAt.toISOString(), text: "发送中…" };
		this.notes.push(note);
		if (this.notes.length > NOTE_MAX) this.notes.shift();
		this.deps.feed.timeline.toBottom();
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

// ------------------------------------------------------------------ entry point

export async function runChat(_pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	const env = process.env;
	const fail = (reason: string) => {
		const text = `intercom 聊天窗口无法打开：${reason}`;
		ctx.ui.notify(text, "error");
		// Fullscreen mode drops the screen on exit: say it again once the terminal is back.
		process.once("exit", () => console.error(text));
		ctx.shutdown();
	};

	// Not a rejection-free call: mkdir and the .gitignore write can fail (EACCES, EIO, ENOSPC).
	// Whatever goes wrong before the window is open has to say so and end the process.
	let opened: Awaited<ReturnType<typeof openRoot>>;
	try {
		opened = await openRoot(ctx.cwd, env);
	} catch (error) {
		fail(`建不了收件目录（${errorText(error)}）`);
		return;
	}
	if (!opened.ok) {
		fail(opened.reason);
		return;
	}
	let secret: Buffer;
	try {
		secret = await loadSecret(opened.root);
	} catch (error) {
		fail(`读不了 secret（${errorText(error)}）`);
		return;
	}
	const root = opened.root;
	const client = env.PI_INTERCOM_TCP === "0" ? undefined : new DoorbellClient({ secret });
	const ring = client
		? async (id: string, tcp: { port: number; addrs: string[] }, msg: Message) => (await client.ring(id, tcp, msg)).ok
		: undefined;
	const feed = new Feed(root, new PeerTracker(timing(env)));
	const host = hostname();
	const folder = basename(ctx.cwd) || ctx.cwd;

	try {
		// The footer (model, tokens) means nothing here, and the window wants the whole screen.
		ctx.ui.setFooter(() => ({ render: () => [], invalidate() {} }));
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
						host,
						...(env.LSB_JOBID ? { job: env.LSB_JOBID } : {}),
						...(ring ? { ring } : {}),
						now: () => sentAt,
					}),
				refreshSoon: () => void tick(),
				exit: () => {
					stop();
					done();
				},
				// pi disposes the component after done(), and also on reload without calling done().
				dispose: stop,
			});
			timer = setInterval(() => void tick(), pollMs(env));
			timer.unref();
			void tick();
			return view;
		}, WINDOW_OVERLAY);
	} catch (error) {
		fail(errorText(error));
		return;
	}
	ctx.shutdown();
}
