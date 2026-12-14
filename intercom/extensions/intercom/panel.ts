/**
 * The chat window's group panel: the user forms groups here — who is in each, who leads it — and
 * the result is written to roster.json by the window. This file is the panel's state and rules
 * only; chat.ts maps keys to it and draws its lines. Plain node, no pi.
 */

import { normalizeGroupName } from "./groups.ts";
import { shortId, type PeerState } from "./peers.ts";
import { foldRoster, validateRoster, type ResolvedRoster, type Roster, type RosterGroup, type RosterMember } from "./roster.ts";

export interface PanelSession {
	id: string;
	label: string;
	state: PeerState;
	/** Predates leader control: it can be in a group, but a leader cannot steer it until restarted. */
	legacy: boolean;
	/** The label of the session that took this one over after a /new, if any. */
	replacedBy?: string;
}

/** What a click on a panel segment does. */
export type PanelClick =
	| { kind: "close" }
	| { kind: "new" }
	| { kind: "next" }
	| { kind: "cancel" }
	| { kind: "edit"; group: string }
	| { kind: "dissolve"; group: string }
	| { kind: "confirmDissolve"; group: string }
	| { kind: "toggle"; id: string }
	| { kind: "lead"; id: string }
	| { kind: "save" };

export type PanelAction =
	| { kind: "none" }
	| { kind: "close" }
	/** [Next] was clicked: the window passes the text of its input box to submitName. */
	| { kind: "needName" }
	/** Write `roster` if the file is still at `expectedRev`; then remove the post directories in `clear`. */
	| { kind: "save"; roster: Roster; expectedRev: number; clear: string[] };

export type PanelStyle = "button" | "text" | "dim" | "accent";

/** A piece of a panel line; one with `click` is a place the user can click. */
export interface PanelSegment {
	text: string;
	style: PanelStyle;
	click?: PanelClick;
}

export interface PanelLine {
	segments: PanelSegment[];
}

const NONE: PanelAction = { kind: "none" };
const BAD_NAME = "A group name has letters, digits, _ and -, starts with a letter or digit, and is at most 32 characters";

interface Editing {
	name: string;
	isNew: boolean;
	ticked: Set<string>;
	leader?: string;
	/** The group's members when the edit began: listed even when not running, so they can be taken out. */
	members: Set<string>;
}

export class GroupPanel {
	private readonly roster: Roster;
	private readonly resolved: ResolvedRoster;
	private readonly sessions: PanelSession[];
	private readonly labels = new Map<string, string>();
	private view: "list" | "naming" | "edit" = "list";
	private editing: Editing | undefined;
	private confirm: string | undefined;
	private note: string | undefined;

	constructor(roster: Roster, resolved: ResolvedRoster, sessions: PanelSession[]) {
		this.roster = roster;
		this.resolved = resolved;
		const known = new Map(sessions.map((s) => [s.id, s]));
		// A member with no registration left (gone for a day) is still a row, so it can be unticked.
		for (const g of resolved.groups) {
			for (const id of g.members) {
				if (!known.has(id)) known.set(id, { id, label: shortId(id), state: "exited", legacy: false });
			}
		}
		this.sessions = [...known.values()].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
		for (const s of this.sessions) this.labels.set(s.id, s.label);
	}

	mode(): "list" | "naming" | "edit" {
		return this.view;
	}

	notice(): string | undefined {
		return this.note;
	}

	click(c: PanelClick): PanelAction {
		this.note = undefined;
		const confirming = this.confirm;
		this.confirm = undefined;
		switch (c.kind) {
			case "close":
				return { kind: "close" };
			case "new":
				this.view = "naming";
				return NONE;
			case "next":
				return { kind: "needName" };
			case "cancel":
				// From a confirmation, the name prompt or an edit: back to the list as it was.
				this.view = "list";
				this.editing = undefined;
				return NONE;
			case "edit": {
				const g = this.resolved.groups.find((x) => x.name === c.group);
				if (!g) return NONE;
				this.editing = {
					name: g.name,
					isNew: false,
					ticked: new Set(g.members),
					members: new Set(g.members),
					...(g.leader !== undefined ? { leader: g.leader } : {}),
				};
				this.view = "edit";
				return NONE;
			}
			case "dissolve":
				this.confirm = c.group;
				this.note = `Dissolve ${c.group}? Click [Confirm]`;
				return NONE;
			case "confirmDissolve": {
				if (confirming !== c.group || this.roster.groups[c.group] === undefined) return NONE;
				const rest = Object.fromEntries(Object.entries(this.roster.groups).filter(([name]) => name !== c.group));
				this.note = `Dissolved ${c.group}`;
				return { kind: "save", roster: { v: 1, rev: this.roster.rev, groups: rest }, expectedRev: this.roster.rev, clear: [c.group] };
			}
			case "toggle": {
				const e = this.editing;
				if (!e) return NONE;
				if (e.ticked.has(c.id)) {
					e.ticked.delete(c.id);
					if (e.leader === c.id) delete e.leader;
				} else {
					e.ticked.add(c.id);
				}
				return NONE;
			}
			case "lead": {
				const e = this.editing;
				if (!e) return NONE;
				e.ticked.add(c.id);
				e.leader = c.id;
				return NONE;
			}
			case "save":
				return this.editing ? this.save(this.editing) : NONE;
		}
	}

	/** The name typed into the window's input box. Accepted: on to the edit view. Refused: a notice; the text stays the window's. */
	submitName(text: string): PanelAction {
		this.note = undefined;
		if (this.view !== "naming") return NONE;
		const norm = normalizeGroupName(text);
		if (!norm.ok) {
			this.note = BAD_NAME;
			return NONE;
		}
		if (this.roster.groups[norm.name] !== undefined) {
			this.note = `Group ${norm.name} already exists`;
			return NONE;
		}
		this.editing = { name: norm.name, isNew: true, ticked: new Set(), members: new Set() };
		this.view = "edit";
		return NONE;
	}

	lines(): PanelLine[] {
		const out: PanelLine[] = [];
		const gap: PanelSegment = { text: " ", style: "text" };
		const button = (text: string, click: PanelClick): PanelSegment => ({ text, style: "button", click });
		if (this.view === "list") {
			out.push({ segments: [button("[Close]", { kind: "close" }), { text: "  Groups", style: "dim" }] });
			for (const g of this.resolved.groups) {
				const lead =
					this.confirm === g.name
						? [button("[Confirm]", { kind: "confirmDissolve", group: g.name }), gap, button("[Cancel]", { kind: "cancel" }), { text: `  Dissolve ${g.name}?`, style: "accent" as const }]
						: [button("[Edit]", { kind: "edit", group: g.name }), gap, button("[Dissolve]", { kind: "dissolve", group: g.name }), { text: `  ${g.name}    ${this.summary(g.leader, g.members)}`, style: "text" as const }];
				out.push({ segments: lead });
			}
			out.push({ segments: [button("[+ New group]", { kind: "new" })] });
		} else if (this.view === "naming") {
			out.push({
				segments: [button("[Next]", { kind: "next" }), gap, button("[Cancel]", { kind: "cancel" }), { text: "  New group: type its name in the input box below", style: "dim" }],
			});
		} else if (this.editing) {
			const e = this.editing;
			out.push({
				segments: [button("[Save]", { kind: "save" }), gap, button("[Cancel]", { kind: "cancel" }), { text: `  ${e.isNew ? "New group" : "Edit group"} ${e.name}`, style: "dim" }],
			});
			// The sessions running now, and this group's own members whatever their state: a session
			// that came and went long ago is not offered, but a member that exited can be taken out.
			for (const s of this.sessions.filter((x) => x.state === "online" || e.members.has(x.id) || e.ticked.has(x.id))) {
				const ticked = e.ticked.has(s.id);
				const lead = e.leader === s.id;
				const other = this.groupOf(s.id);
				const status = [
					other !== undefined && other !== e.name ? `in ${other}` : "",
					s.replacedBy !== undefined ? `replaced by ${s.replacedBy}` : "",
					s.legacy ? "◌ old version, restart it" : s.state === "online" ? "●" : s.state === "exited" ? "○ exited" : "○",
				].filter((x) => x !== "");
				out.push({
					segments: [
						{ text: ticked ? "[x]" : "[ ]", style: "button", click: { kind: "toggle", id: s.id } },
						gap,
						{ text: lead ? "★" : "☆", style: lead ? "accent" : "button", click: { kind: "lead", id: s.id } },
						gap,
						{ text: s.label, style: "text", click: { kind: "toggle", id: s.id } },
						{ text: `   ${status.join("   ")}`, style: "dim" },
					],
				});
			}
		}
		return out;
	}

	hint(): string {
		if (this.view === "naming") return "Type the group name in the input box below, then click [Next] (or press Enter)";
		if (this.view === "edit") return "Click a box to add or remove a member, ☆ to make the leader, then [Save] or [Cancel]";
		return "[Edit] changes a group, [Dissolve] dissolves it, [+ New group] makes one; [Groups] in the top bar or [Close] goes back to the chat";
	}

	// -------------------------------------------------------------- saving

	private save(e: Editing): PanelAction {
		if (e.ticked.size < 2) {
			this.note = "A group needs at least 2 members";
			return NONE;
		}
		if (e.leader === undefined || !e.ticked.has(e.leader)) {
			this.note = "Choose a leader (click ☆)";
			return NONE;
		}
		const moved = [...e.ticked].filter((id) => {
			const g = this.groupOf(id);
			return g !== undefined && g !== e.name;
		});
		for (const g of this.resolved.groups) {
			if (g.name === e.name) continue;
			const leaving = moved.filter((id) => g.members.includes(id));
			if (leaving.length === 0) continue;
			const left = g.members.length - leaving.length;
			if (left < 2) {
				this.note = `${g.name} would be left with ${left} member${left === 1 ? "" : "s"}; edit ${g.name} first`;
				return NONE;
			}
			if (g.leader !== undefined && leaving.includes(g.leader)) {
				this.note = `${g.name} would have no leader; edit ${g.name} first`;
				return NONE;
			}
		}

		const next = this.roster.rev + 1;
		// Start from the roster with every takeover written in: an old id another session took
		// over must not stay in one group while the user puts that old session in another.
		const base = foldRoster(this.roster, this.resolved) ?? this.roster;
		const resolvedId = (entry: RosterMember) => this.resolved.redirects.get(entry.id) ?? entry.id;
		const groups: Record<string, RosterGroup> = {};
		for (const [name, group] of Object.entries(base.groups)) {
			if (name === e.name) continue;
			const members = group.members.filter((entry) => !moved.includes(resolvedId(entry)));
			groups[name] = { leader: group.leader, members };
		}
		const members: RosterMember[] = [];
		const used = new Set<string>();
		for (const entry of base.groups[e.name]?.members ?? []) {
			const id = resolvedId(entry);
			if (!e.ticked.has(id) || used.has(id)) continue;
			members.push(id === entry.id ? entry : { id, since: next });
			used.add(id);
		}
		for (const s of this.sessions) {
			if (!e.ticked.has(s.id) || used.has(s.id)) continue;
			members.push({ id: s.id, since: next });
			used.add(s.id);
		}
		groups[e.name] = { leader: e.leader, members };
		const roster: Roster = { v: 1, rev: this.roster.rev, groups };
		// What readers make of the file must be exactly what the user sees saved.
		if (!sameRoster(validateRoster(roster), roster)) {
			this.note = "The groups conflict; nothing was saved. Close the panel, open it again and make the change again";
			return NONE;
		}

		this.note =
			moved.length > 0
				? moved.map((id) => `${this.label(id)} moves from ${this.groupOf(id)} to ${e.name}`).join("; ")
				: `Saved ${e.name}`;
		return { kind: "save", roster, expectedRev: this.roster.rev, clear: e.isNew ? [e.name] : [] };
	}

	// -------------------------------------------------------------- helpers

	private groupOf(id: string): string | undefined {
		return this.resolved.groups.find((g) => g.members.includes(id))?.name;
	}

	private label(id: string): string {
		return this.labels.get(id) ?? shortId(id);
	}

	private summary(leader: string | undefined, members: string[]): string {
		const head = leader !== undefined ? `★ ${this.label(leader)}` : "(no leader)";
		const rest = members.filter((id) => id !== leader).map((id) => this.label(id));
		return rest.length > 0 ? `${head} · ${rest.join(", ")}` : head;
	}
}

/** Same groups, leaders and entries (group order aside). */
function sameRoster(a: Roster | undefined, b: Roster): boolean {
	if (!a) return false;
	const names = Object.keys(b.groups);
	if (Object.keys(a.groups).length !== names.length) return false;
	return names.every((name) => {
		const x = a.groups[name];
		const y = b.groups[name]!;
		return (
			x !== undefined &&
			x.leader === y.leader &&
			x.members.length === y.members.length &&
			x.members.every((m, i) => m.id === y.members[i]!.id && m.since === y.members[i]!.since)
		);
	});
}
