/**
 * The chat window: one full-screen timeline of every group post and direct message in this
 * folder, a "send to" picker and an input box that sends as the user. Any interactive session
 * opens it floating over its screen with the [Group chat] button under its input box; [Close] in
 * the top edge or Esc goes back to that session, which kept working underneath all along. It is a
 * tui-kit floating window: driven by the mouse, plus the window keys its bottom edge lists (Tab
 * switches tabs, PgUp/PgDn and Ctrl+Home/End scroll); every other key goes to the input box.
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
import { Editor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, EditorTheme, TUI } from "@earendil-works/pi-tui";

import { cleanLabel, clean, drawRow, measure, type Notice } from "../../../tui-kit/draw.ts";
import { INPUT_NEWLINE, INPUT_SUBMIT, type KeyGroup } from "../../../tui-kit/keys.ts";
import { button, flow, type Hit, label, radio, type Seg, tab } from "../../../tui-kit/layout.ts";
import { ButtonBar, FloatingWindow, openFloating, type Screen, type WindowDeps } from "../../../tui-kit/window.ts";
import { DoorbellClient } from "./doorbell.ts";
import { type Draft, NameStash, SendGuard } from "./draft.ts";
import { Feed, TIMELINE_MAX } from "./feed.ts";
import { GROUP_LIMITS, removeGroupDir } from "./groups.ts";
import { GroupPanel, type PanelAction, type PanelClick, type PanelSession } from "./panel.ts";
import { PeerTracker, timing, displayName } from "./peers.ts";
import { LIMITS } from "./store.ts";
import type { Message } from "./store.ts";
import { targetsFor, type Choice } from "./timeline.ts";
import type { Entry, Measure, Timeline } from "./timeline.ts";
import { replacedBy, saveRoster } from "./roster.ts";
import { ALL, seatNow, tabLabel, type TabKey } from "./tabs.ts";
import { outcomeText, recipientsFor, roster, sendAsUser, skippedFor, type GroupMembers } from "./usermsg.ts";
import type { SendOutcome, Target } from "./usermsg.ts";

/** After a load at the top found nothing (or memory is full), running into the top again reads nothing for this long. */
const OLDER_QUIET_MS = 2000;
const LOADING_OLDER = "Loading older messages…";
/** Delivery lines kept for the window. */
const NOTE_MAX = 100;
/** "HH:MM " in front of every entry; wrapped lines are indented by it. */
const GUTTER = 6;
const NONE: SendOutcome = { none: true, delivered: [], mailbox: [], offline: [], failed: [], skipped: [] };
/** The top bar's button that opens and closes the group panel, at its first columns. */
const GROUP_BUTTON = "[Groups]";
/** The button at the right of the "send to" row that sends what is in the input box. */
const SEND_BUTTON = "[Send]";
/** In front of the send targets. */
const PICKER_LEAD = "To  ";
/** Panel rows are drawn this far in from the left edge. */
const PANEL_INDENT = 2;

/** What a click on the window can be for. */
type WindowClick =
	| { kind: "panel-toggle" }
	| { kind: "panel"; click: PanelClick }
	| { kind: "tab"; tab: TabKey }
	| { kind: "target"; choice: Choice }
	| { kind: "send" }
	| { kind: "bottom" };
/** What a session advertises when it understands a group leader's control messages. */
const LEADER_CAP = "leader-ctl";
function pollMs(env: NodeJS.ProcessEnv): number {
	const value = Number(env.PI_INTERCOM_POLL_MS);
	return Number.isFinite(value) && value > 0 ? value : 2000;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ------------------------------------------------------------------ pure layout helpers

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

// ------------------------------------------------------------------ the window

interface Note {
	/** The sent message's `sentAt`: the note sits under it once it is on the timeline. */
	sentAt: string;
	text: string;
	/** The tab it was sent from: its delivery line shows there only. */
	tab: TabKey;
}

interface ViewDeps {
	feed: Feed;
	folder: string;
	/** The intercom root: the panel writes roster.json and removes group directories here. */
	root: string;
	send: (target: Target, text: string, sentAt: Date) => Promise<SendOutcome>;
	/** Reads the folder again now instead of at the next poll. */
	refreshSoon: () => void;
	/** What was left unsent when the window last closed in this session. */
	draft?: Draft;
}

class ChatView extends FloatingWindow<WindowClick> {
	private readonly deps: ViewDeps;
	private readonly editor: Editor;
	/** Each tab's chosen send target; a tab not in here uses its first target. */
	private readonly selections = new Map<TabKey, Choice>();
	/** The tab drawn last: when the feed moves off it because its group went, the window says so. */
	private shownTab: TabKey = ALL;
	private readonly notes: Note[] = [];
	private loadingOlder = false;
	/** Per tab: until `until`, running into the top reads nothing and shows `notice` again. */
	private readonly olderQuiet = new Map<TabKey, { until: number; notice: string }>();
	/** From the last render: rows the timeline had for entries (the "↓" row not counted). */
	private bodyRows = 1;
	/** From the last render: rows the group panel had. */
	private panelRows = 1;
	private readonly lineCache = new Map<string, string[]>();
	private cacheWidth = 0;
	/** The group panel, while it is open; it takes the timeline's place. */
	private panel: GroupPanel | undefined;
	/** The first panel line drawn (the wheel and PgUp/PgDn scroll a panel taller than the window). */
	private panelScroll = 0;
	/** Where each clickable thing was drawn at the last render, from the first row inside the frame. */
	private hits: Hit<WindowClick>[] = [];
	/** Holds the first send after a tab change with text in the box. */
	private readonly guard = new SendGuard();
	/** What was in the box while the group panel borrows it for a new group's name. */
	private readonly stash = new NameStash();
	/** The draft to put back on its tab and target once the folder is read (the tabs come from it). */
	private pendingDraft: Draft | undefined;

	constructor(win: WindowDeps, deps: ViewDeps) {
		super(win);
		this.deps = deps;
		const theme = this.theme;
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
		this.editor = new Editor(this.tui, editorTheme);
		this.editor.onSubmit = (text) => this.submit(text);
		if (deps.draft) {
			this.editor.setText(deps.draft.text);
			this.pendingDraft = deps.draft;
		}
	}

	/** What to keep when the window closes: the unsent text, its tab and the target chosen there. */
	draftNow(): Draft | undefined {
		const text = this.boxText();
		if (text.trim() === "") return undefined;
		if (this.pendingDraft) return { ...this.pendingDraft, text };
		const tab = this.deps.feed.tabs.current();
		const choice = this.selections.get(tab);
		return { text, tab, ...(choice ? { choice } : {}), ...(this.guard.isHeld() ? { held: true } : {}) };
	}

	/**
	 * Back on the draft's tab with its target. A tab that went (its group was dissolved) leaves the
	 * window on All, and the first send is held: the target is not the one the draft was written for.
	 */
	private applyDraft(draft: Draft): void {
		this.pendingDraft = undefined;
		const { tabs } = this.deps.feed;
		if (draft.held) this.guard.hold();
		if (tabs.has(draft.tab)) {
			tabs.show(draft.tab);
			this.shownTab = tabs.current();
			// A target no longer offered is caught when sending (see choose).
			if (draft.choice) this.selections.set(draft.tab, draft.choice);
		} else {
			this.guard.noteTab(draft.tab, tabs.current(), draft.text);
		}
	}

	/** Naming a new group borrows the input box: what was in it is put aside, and put back when naming ends. */
	private syncNaming(): void {
		const naming = this.panel?.mode() === "naming";
		if (naming && !this.stash.active()) {
			this.stash.begin(this.editor.getExpandedText());
			this.editor.setText("");
		} else if (!naming && this.stash.active()) {
			this.editor.setText(this.stash.end());
		}
	}

	protected onFocus(focused: boolean): void {
		this.editor.focused = focused;
	}

	invalidate(): void {
		this.lineCache.clear();
		this.editor.invalidate();
	}

	/** What the last click or key did, or else what the group panel says. */
	protected noticeNow(): Notice | undefined {
		const said = this.panel?.notice();
		return this.notice ?? (said !== undefined && this.panel ? { text: said, tone: this.panel.noticeTone() } : undefined);
	}

	private say(text: string, tone: Notice["tone"] = "info"): void {
		this.notice = { text, tone };
	}

	/** Keys the window's actions do not take go to the input box: Enter sends, Shift+Enter starts a new line. */
	protected otherKey(data: string): void {
		this.editor.handleInput(data);
		// An emptied box holds nothing: what is typed next is written for the target on screen.
		if (!this.stash.active() && this.editor.getText().trim() === "") this.guard.clear();
	}

	/** What is in the box for a message: the draft put aside while a group is being named, or the box. */
	private boxText(): string {
		return this.stash.active() ? (this.stash.saved() ?? "") : this.editor.getExpandedText();
	}

	/**
	 * Esc closes the window, or goes back in the group panel; Tab and Shift+Tab switch tabs;
	 * PgUp/PgDn page the timeline (or the panel), Ctrl+Home/End go to the oldest loaded and the
	 * latest message (the panel's top and bottom).
	 */
	protected keys(): KeyGroup[] {
		const tabs: KeyGroup[] =
			this.deps.feed.tabs.tabs().length > 1 ? [{ label: "tab", on: { nextTab: () => this.cycleTab(1), prevTab: () => this.cycleTab(-1) } }] : [];
		const panel = this.panel;
		if (panel) {
			return [
				{
					label: panel.backLabel(),
					on: {
						back: () => {
							this.onPanel(panel.back());
							this.syncNaming();
						},
					},
				},
				...(panel.mode() === "naming" ? [{ label: "next", hint: INPUT_SUBMIT }] : []),
				...tabs,
				{ label: "scroll", on: { pageUp: () => this.scrollPanel(-this.panelRows), pageDown: () => this.scrollPanel(this.panelRows) } },
				{ label: "top/bottom", on: { top: () => this.scrollPanel(-Number.MAX_SAFE_INTEGER), bottom: () => this.scrollPanel(Number.MAX_SAFE_INTEGER) } },
			];
		}
		return [
			{ label: "close", on: { back: () => this.close("key") } },
			{ label: "send", hint: INPUT_SUBMIT },
			{ label: "new line", hint: INPUT_NEWLINE },
			...tabs,
			{ label: "scroll", on: { pageUp: () => this.scroll(-this.bodyRows), pageDown: () => this.scroll(this.bodyRows) } },
			{ label: "oldest/latest", on: { top: () => this.timeline().toTop(), bottom: () => this.timeline().toBottom() } },
		];
	}

	/**
	 * Clicks on [Groups], [Send], the tabs, the send targets, the "↓" row and the group panel's
	 * buttons and rows. Every other mouse event still goes to pi, so text selection keeps working.
	 */
	protected act(hit: WindowClick): void {
		if (hit.kind === "target") {
			this.selections.set(this.deps.feed.tabs.current(), hit.choice);
			// Choosing the target is the check a held send asks for.
			this.guard.clear();
		} else if (hit.kind === "send") {
			// What Enter in the input box does: the text with pastes expanded, trimmed, the box emptied.
			const text = this.editor.getExpandedText().trim();
			this.editor.setText("");
			this.submit(text);
		} else if (hit.kind === "bottom") {
			this.timeline().toBottom();
		} else if (hit.kind === "panel-toggle") {
			if (this.panel) this.closePanel();
			else this.openPanel();
		} else if (hit.kind === "tab") {
			this.showTab(hit.tab);
		} else if (this.panel) {
			this.onPanel(this.panel.click(hit.click));
		}
		this.syncNaming();
	}

	/** The wheel scrolls the timeline (or the panel, while it is open) wherever the pointer is. */
	protected wheel(delta: number): void {
		if (this.panel) this.scrollPanel(delta);
		else this.scroll(delta);
	}

	/**
	 * A tab shows that group's chat: the panel, which sits in the chat's place, closes. With text in
	 * the box, the first send after the switch is held (the tab's target is another one).
	 */
	private showTab(tab: TabKey): void {
		if (this.panel) this.closePanel();
		const before = this.deps.feed.tabs.current();
		this.deps.feed.tabs.show(tab);
		this.shownTab = this.deps.feed.tabs.current();
		this.guard.noteTab(before, this.shownTab, this.editor.getExpandedText());
	}

	/** The next (or previous) tab in the tab row, round. */
	private cycleTab(delta: number): void {
		const keys = this.deps.feed.tabs.tabs();
		if (keys.length < 2) return;
		const at = Math.max(0, keys.indexOf(this.deps.feed.tabs.current()));
		this.showTab(keys[(at + delta + keys.length) % keys.length]);
	}

	private scrollPanel(delta: number): void {
		// panelBody keeps it in range at the next render.
		this.panelScroll = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, this.panelScroll + delta));
	}

	/** The window's title, the rows inside its frame and their click regions. */
	protected screen(inner: number, rows: number): Screen<WindowClick> {
		const { theme } = this;
		const title = theme.bold(theme.fg("accent", `intercom · ${cleanLabel(this.deps.folder)}`));
		const body = this.inside(inner, rows);
		return { title, body, hits: this.hits };
	}

	/** Everything inside the frame, `rows` lines of `width` columns. */
	private inside(width: number, rows: number): string[] {
		const { theme } = this;
		const { feed } = this.deps;
		if (width !== this.cacheWidth) {
			this.lineCache.clear();
			this.cacheWidth = width;
		}
		if (this.pendingDraft && feed.loaded) this.applyDraft(this.pendingDraft);

		// The tab on screen went away (its group was dissolved here or in another window): the
		// feed is on All now; say why.
		const tab = feed.tabs.current();
		if (tab !== this.shownTab) {
			if (!feed.tabs.has(this.shownTab)) {
				this.say(`${this.shownTab} was dissolved; back to All`, "problem");
				// What was being written for the group would now go to everyone: hold its first send.
				this.guard.noteTab(this.shownTab, tab, this.boxText());
			}
			this.shownTab = tab;
		}

		// The top bar lists the sessions running now: in a group's tab, that group's members; on
		// All, the whole folder. Leaders are starred.
		const groups = feed.resolved().groups;
		const group = tab === ALL ? undefined : groups.find((g) => `#${g.name}` === tab);
		const leaders = new Set((group ? [group] : groups).flatMap((g) => (g.leader !== undefined ? [g.leader] : [])));
		const sessions = roster(feed.tracker.peers())
			.filter((r) => group === undefined || group.members.includes(r.id))
			.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
			.map((r) => {
				const mark = r.legacy ? theme.fg("warning", "◌") : r.state === "online" ? theme.fg("success", "●") : theme.fg("dim", "○");
				return `${leaders.has(r.id) ? "★ " : ""}${cleanLabel(r.label)} ${mark}`;
			});
		// The folder and [Close] are in the frame's top edge; this row has [Groups] and the sessions.
		const left = this.panel ? theme.bold(theme.fg("accent", GROUP_BUTTON)) : theme.fg("accent", GROUP_BUTTON);
		this.hits = [{ row: 0, start: 0, end: Math.min(visibleWidth(GROUP_BUTTON), width), action: { kind: "panel-toggle" } }];
		const header = headerLine(left, sessions, width);
		const tabs = this.tabLines(width);
		const pickerRows = flow(this.choiceSegs(), this.pickerRoom(width), measure);
		const editor = this.editor.render(width);
		const fixed = 1 + tabs.length + pickerRows.length + editor.length;
		const height = Math.max(1, rows - fixed);
		const top = 1 + tabs.length;
		const body = this.panel ? this.panelBody(this.panel, width, height, top) : this.body(width, height, top);
		const picker = this.pickerLines(width, pickerRows, top + body.length);
		return [header, ...tabs, ...body, ...picker, ...editor];
	}

	/**
	 * The tab row under the top bar, wrapped onto more rows when the tabs do not fit (none is cut,
	 * so every one can be clicked): the tab on screen stands out, a tab with unread news is coloured.
	 */
	private tabLines(width: number): string[] {
		const { feed } = this.deps;
		const current = feed.tabs.current();
		const segs = feed.tabs.tabs().map((key) => {
			const unread = feed.tabs.unread(key);
			return tab<WindowClick>(cleanLabel(tabLabel(key, unread)), key === current ? "current" : unread > 0 ? "unread" : "other", { kind: "tab", tab: key });
		});
		return flow(segs, width, measure).map((row, r) => truncateToWidth(drawRow(this.theme, row, 1 + r, 0, width, this.hits), width, "…"));
	}

	// -------------------------------------------------------------- timeline area

	private linesOf(e: Entry, width: number): string[] {
		let lines = this.lineCache.get(e.key);
		if (!lines) {
			// Entries that fell off the timeline would otherwise stay here.
			if (this.lineCache.size > TIMELINE_MAX * 2) this.lineCache.clear();
			lines = entryLines(e, width, this.theme);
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
		return [...lines, ...notes.flatMap((n) => noteLines(n.text, width, this.theme))];
	}

	/**
	 * The panel's lines in the timeline's place, from `panelScroll` on (kept in range here), with a
	 * click region for every button and row drawn. Body rows start at screen row `top`, under the top bar and the tab row.
	 */
	private panelBody(panel: GroupPanel, width: number, height: number, top: number): string[] {
		this.panelRows = height;
		const lines = panel.lines();
		this.panelScroll = Math.min(this.panelScroll, Math.max(0, lines.length - height));
		const shown = lines.slice(this.panelScroll, this.panelScroll + height);
		const out = shown.map((line, i) => {
			const segments: Seg<WindowClick>[] = line.segments.map((seg) => ({
				text: cleanLabel(seg.text),
				...(seg.style !== undefined ? { style: seg.style } : {}),
				...(seg.click !== undefined ? { click: { kind: "panel", click: seg.click } as WindowClick } : {}),
			}));
			return truncateToWidth(`${" ".repeat(PANEL_INDENT)}${drawRow(this.theme, segments, top + i, PANEL_INDENT, width, this.hits)}`, width, "…");
		});
		return [...out, ...Array<string>(Math.max(0, height - out.length)).fill("")];
	}

	/** The timeline in `height` rows, the first of them at window row `top`. */
	private body(width: number, height: number, top: number): string[] {
		const { theme } = this;
		const { feed } = this.deps;
		const timeline = this.timeline();
		const entries = timeline.entries();
		if (entries.length === 0) {
			this.bodyRows = height;
			const empty = feed.loaded ? "No messages yet." : "Loading…";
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
			// The whole row is a button back to the newest message.
			const unseen = timeline.unseenBelow();
			this.hits.push({ row: top + out.length, start: 0, end: width, action: { kind: "bottom" } });
			out.push(
				unseen > 0
					? theme.fg("accent", `↓ ${unseen} new message${unseen === 1 ? "" : "s"} (click here for the latest)`)
					: theme.fg("dim", "↓ More messages below; scroll down or click here for the latest"),
			);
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

	/** Moves the timeline by lines; running into the top of what is loaded reads older entries. */
	private scroll(delta: number): void {
		const hitTop = this.timeline().scrollBy(delta, this.bodyRows, this.measure(this.cacheWidth));
		if (!hitTop) return;
		// A wheel flick is a dozen events: one load at a time, and none for a while after the
		// disk had nothing older, so the top of a long history does not list log/ over and over.
		const quiet = this.olderQuiet.get(this.deps.feed.tabs.current());
		if (this.loadingOlder) this.say(LOADING_OLDER);
		else if (quiet && Date.now() < quiet.until) this.say(quiet.notice);
		else void this.older();
	}

	private async older(): Promise<void> {
		if (this.loadingOlder) return;
		this.loadingOlder = true;
		this.say(LOADING_OLDER);
		this.tui.requestRender();
		try {
			const { feed } = this.deps;
			const tab = feed.tabs.current();
			const added = await feed.serial(() => feed.loadOlder(tab));
			const text =
				added === "full"
					? `The timeline holds ${TIMELINE_MAX} messages; no older ones load`
					: added.read === 0
						? "No older messages"
						: added.here === 0
							? "No older messages for this tab in that batch; scroll up to look further"
							: `Loaded ${added.here} older message${added.here === 1 ? "" : "s"}; scroll up to see them`;
			this.say(text);
			if (added === "full" || added.read === 0) this.olderQuiet.set(tab, { until: Date.now() + OLDER_QUIET_MS, notice: text });
		} catch (error) {
			this.say(`Loading older messages failed: ${errorText(error)}`, "problem");
		} finally {
			this.loadingOlder = false;
			this.tui.requestRender();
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
		this.syncNaming();
	}

	private onPanel(action: PanelAction): void {
		if (action.kind === "close") this.closePanel();
		else if (action.kind === "save") void this.savePanel(action);
		else if (action.kind === "needName") {
			// [Next]: the box holds the name. Taken, the naming ends and the box gets back what was
			// in it before (syncNaming); refused, it is left exactly as it is to be fixed.
			this.submitName(this.editor.getExpandedText());
			this.syncNaming();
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
				this.say("The groups changed elsewhere and were reloaded; make the change again", "problem");
				return;
			}
			for (const group of action.clear) await removeGroupDir(root, group);
			this.openPanel();
			this.say(said ?? "Saved");
			this.deps.refreshSoon();
		} catch (error) {
			this.say(`Saving failed: ${errorText(error)}`, "problem");
		} finally {
			this.tui.requestRender();
		}
	}

	// -------------------------------------------------------------- picker and input

	private targets(): Choice[] {
		const { feed } = this.deps;
		const resolved = feed.resolved();
		const leaders = new Set(resolved.groups.flatMap((g) => (g.leader !== undefined ? [g.leader] : [])));
		return targetsFor(feed.tabs.current(), feed.members(), feed.tracker.peers(), new Set(resolved.redirects.keys()), leaders);
	}

	/**
	 * The tab's send target: the one chosen on this tab while it is still offered; a member that
	 * started over is followed to the session in its seat; otherwise the tab's first target (everyone,
	 * or the group).
	 */
	private selection(): Choice {
		return this.choose().choice;
	}

	/** The tab's send target, and the chosen one it stands in for when that one is no longer offered. */
	private choose(): { choice: Choice; lost?: Choice } {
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

	/** The send targets as the "send to" rows show them: a radio button and a name each. */
	private choiceSegs(): Seg<WindowClick>[] {
		const current = this.selection();
		return this.targets().map((choice) =>
			radio<WindowClick>(`${choice.leader ? "★ " : ""}${cleanLabel(choice.label)}`, sameTarget(choice.target, current.target), { kind: "target", choice }),
		);
	}

	/** Columns the targets may take on a "send to" row, after the lead-in and before [Send]. */
	private pickerRoom(width: number): number {
		return Math.max(1, width - visibleWidth(PICKER_LEAD) - visibleWidth(SEND_BUTTON) - 2);
	}

	/**
	 * The "send to" rows from window row `top`: every target of this tab is a radio button to click
	 * (wrapped onto more rows when they do not fit, none cut), and [Send] is at the right of the first.
	 */
	private pickerLines(width: number, rows: Seg<WindowClick>[][], top: number): string[] {
		const { theme } = this;
		const lead = visibleWidth(PICKER_LEAD);
		return rows.map((row, r) => {
			const segs = [label<WindowClick>(r === 0 ? PICKER_LEAD : " ".repeat(lead)), ...row];
			let line = drawRow(theme, segs, top + r, 0, width, this.hits);
			if (r === 0) {
				const used = visibleWidth(line);
				const sendWidth = visibleWidth(SEND_BUTTON);
				const start = Math.max(used + 1, width - sendWidth);
				line = `${line}${" ".repeat(start - used)}${theme.fg("accent", SEND_BUTTON)}`;
				this.hits.push({ row: top, start, end: Math.min(start + sendWidth, width), action: { kind: "send" } });
			}
			return truncateToWidth(line, width, "…");
		});
	}

	private submit(text: string): void {
		// While the panel asks for a new group's name, Enter in the input box hands it the name.
		if (this.panel?.mode() === "naming") {
			// The editor has emptied itself (and expanded any paste): put a refused name back; a
			// taken one ends the naming, and the box gets back what was in it before.
			if (!this.submitName(text)) this.editor.setText(text);
			else this.syncNaming();
			this.tui.requestRender();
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
			this.say(`Not sent: ${cleanLabel(lost.label)} is no longer a target; the target is now [${cleanLabel(choice.label)}]. Check it, then click [Send]`, "problem");
			return;
		}
		const target = choice.target;
		// Written on another tab, for another target: the first send after the switch is held.
		const held = this.guard.check(target, cleanLabel(choice.label));
		if (!held.ok) {
			this.editor.setText(text);
			this.say(held.notice, "problem");
			return;
		}
		const limit = target.kind === "group" ? GROUP_LIMITS.textBytes : LIMITS.textBytes;
		const bytes = Buffer.byteLength(text, "utf8");
		// The editor empties itself before calling here: a message that does not go is put back.
		if (bytes > limit) {
			this.editor.setText(text);
			this.say(`The message is ${bytes} bytes, over the ${limit}-byte limit; put long content in a file in the project and send its path`, "problem");
			return;
		}
		const peers = this.deps.feed.tracker.peers();
		const members = this.deps.feed.members();
		if (recipientsFor(target, peers, members).length === 0) {
			this.editor.setText(text);
			// Before the first scan the roster is simply not known yet: do not claim there is nobody.
			// After it, name the exited sessions an "all" or group send leaves out (nothing is sent,
			// so the outcome is only about who was skipped).
			this.say(
				this.deps.feed.loaded ? outcomeText({ ...NONE, skipped: skippedFor(target, peers, members) }, target) : "Still loading the session list; wait a moment",
				"problem",
			);
			return;
		}
		this.editor.addToHistory(text);
		this.guard.clear();
		const sentAt = new Date();
		const note: Note = { sentAt: sentAt.toISOString(), text: "Sending…", tab: this.deps.feed.tabs.current() };
		this.notes.push(note);
		if (this.notes.length > NOTE_MAX) this.notes.shift();
		this.timeline().toBottom();
		this.deps.send(target, text, sentAt).then(
			(outcome) => {
				note.text = outcomeText(outcome, target);
			},
			(error: unknown) => {
				note.text = `Sending failed: ${errorText(error)}`;
			},
		).finally(() => {
			this.deps.refreshSoon();
			this.tui.requestRender();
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
	/** Where the session keeps what was left unsent when the window closed, for the next opening. */
	draft: { get(): Draft | undefined; set(draft: Draft | undefined): void };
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

	let tui: TUI | undefined;
	let view: ChatView | undefined;
	const draft = host.draft.get();
	host.draft.set(undefined);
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
			tui?.requestRender();
		}
	};
	await openFloating(
		ctx.ui,
		{
			// Focus leaves an open window only when something else in pi needs the keyboard: an extension
			// of the session asks a question or wants a confirmation (that dialog would take every key
			// typed here, an Enter picks its first answer, while the window hides it), pi's own search,
			// or another window. The window steps aside.
			steppedAside: "Chat window closed: something else in pi took the keyboard",
			// pi disposes the window after it closes, and also on reload or a session switch.
			onClosed: () => {
				host.draft.set(view?.draftNow());
				stop();
				host.onClosed();
			},
		},
		(win) => {
			tui = win.tui;
			view = new ChatView(win, {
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
				...(draft ? { draft } : {}),
			});
			timer = setInterval(() => void tick(), pollMs(env));
			timer.unref();
			void tick();
			return view;
		},
	);
}

/**
 * The one-line widget under a session's input box: a [Group chat] button that opens the window. pi only
 * hands the mouse over in fullscreen mode, and the window is opened with the mouse; in regular mode
 * the line says so.
 */
export function chatButton(open: () => void): (tui: TUI, theme: Theme) => Component {
	return (tui, theme) =>
		new ButtonBar<"open">(tui, theme, {
			segs: () => [button("Group chat", "open")],
			act: () => open(),
			mouseOnly: "The group chat window works with the mouse, in pi's fullscreen mode (TUI mode in /settings)",
		});
}
