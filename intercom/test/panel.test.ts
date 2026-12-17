/** Unit tests of the chat window's group panel (plain node, no pi): node --test test/panel.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { GroupPanel, type PanelAction, type PanelSession } from "../extensions/intercom/panel.ts";
import { EMPTY_ROSTER, resolveRoster, validateRoster, type Roster } from "../extensions/intercom/roster.ts";

function session(id: string, patch: Partial<PanelSession> = {}): PanelSession {
	return { id, label: id, state: "online", legacy: false, ...patch };
}

function panel(roster: Roster, sessions: PanelSession[]): GroupPanel {
	// The ids are their own sessions: no takeovers in these tests.
	return new GroupPanel(roster, resolveRoster(roster, []), sessions);
}

const m = (id: string, since = 1) => ({ id, since });
const rowText = (segments: { text: string }[]) => segments.map((x) => x.text).join("");
const texts = (p: GroupPanel) => p.lines().map((l) => rowText(l.segments));

/** Click the segment labelled `label`, on the first row whose text contains `row` (any row without it). */
function clickOn(p: GroupPanel, label: string, row = ""): PanelAction {
	for (const line of p.lines()) {
		if (!rowText(line.segments).includes(row)) continue;
		const seg = line.segments.find((x) => x.text === label && x.click);
		if (seg?.click) return p.click(seg.click);
	}
	throw new Error(`no clickable "${label}" on a row with "${row}": ${JSON.stringify(texts(p))}`);
}

/** A session row of the edit view, found by its name segment. */
const rowOf = (p: GroupPanel, name: string) => texts(p).find((t) => t.includes(` ${name}`) && (t.startsWith("[x]") || t.startsWith("[ ]")));

test("creating a group needs a name, two members and a leader", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b"), session("c")]);
	assert.equal(p.mode(), "list");
	clickOn(p, "[+ New group]");
	assert.equal(p.mode(), "naming");
	assert.deepEqual(p.submitName("alpha"), { kind: "none" });
	assert.equal(p.mode(), "edit");
	clickOn(p, "[ ]", " a");
	assert.deepEqual(clickOn(p, "[Save]"), { kind: "none" });
	assert.equal(p.notice(), "A group needs at least 2 members");
	clickOn(p, "b", " b");
	assert.deepEqual(clickOn(p, "[Save]"), { kind: "none" });
	// It points at what to click: the panel has no keys.
	assert.equal(p.notice(), "Choose a leader (click ☆)");
	clickOn(p, "☆", " b");
	assert.ok(rowOf(p, "b")?.startsWith("[x] ★ b"), rowOf(p, "b"));
	const saved = clickOn(p, "[Save]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.equal(saved.expectedRev, 0);
	assert.deepEqual(saved.roster.groups.alpha, { leader: "b", members: [m("a"), m("b")] });
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("a bad or taken group name is refused", () => {
	const roster: Roster = { v: 1, rev: 3, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	clickOn(p, "[+ New group]");
	p.submitName("Bad Name");
	assert.equal(p.mode(), "naming");
	assert.match(p.notice() ?? "", /A group name has letters, digits, _ and -/);
	p.submitName("alpha");
	assert.equal(p.mode(), "naming");
	assert.equal(p.notice(), "Group alpha already exists");
	clickOn(p, "[Cancel]");
	assert.equal(p.mode(), "list");
});

test("next asks the window for the name, and a refused name stays the user's to fix", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	clickOn(p, "[+ New group]");
	assert.ok(texts(p).some((t) => t.includes("type its name in the input box below")));
	assert.deepEqual(clickOn(p, "[Next]"), { kind: "needName" });
	assert.deepEqual(p.submitName(""), { kind: "none" });
	assert.equal(p.mode(), "naming");
});

test("ticking a session from another group moves it and says so", () => {
	const roster: Roster = {
		v: 1,
		rev: 4,
		groups: {
			alpha: { leader: "a", members: [m("a"), m("c")] },
			beta: { leader: "d", members: [m("b"), m("d"), m("e")] },
		},
	};
	const p = panel(roster, [session("a"), session("b"), session("c"), session("d"), session("e")]);
	clickOn(p, "[Edit]", "alpha");
	assert.equal(p.mode(), "edit");
	assert.ok(rowOf(p, "b")?.includes("in beta"));
	clickOn(p, "[ ]", " b");
	const saved = clickOn(p, "[Save]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha?.members, [m("a"), m("c"), m("b", 5)]);
	assert.deepEqual(saved.roster.groups.beta?.members, [m("d"), m("e")]);
	assert.match(p.notice() ?? "", /b moves from beta to alpha/);
	assert.deepEqual(saved.clear, []);
});

test("a move that breaks the other group is refused", () => {
	const roster: Roster = {
		v: 1,
		rev: 2,
		groups: {
			alpha: { leader: "a", members: [m("a"), m("c")] },
			beta: { leader: "d", members: [m("b"), m("d")] },
		},
	};
	const p = panel(roster, [session("a"), session("b"), session("c"), session("d")]);
	clickOn(p, "[Edit]", "alpha");
	clickOn(p, "[ ]", " b");
	assert.deepEqual(clickOn(p, "[Save]"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta would be left with 1 member; edit beta first/);
	clickOn(p, "[x]", " b");
	clickOn(p, "[ ]", " d");
	assert.deepEqual(clickOn(p, "[Save]"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta/);
});

test("dissolving needs a confirming click", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b")]);
	assert.deepEqual(clickOn(p, "[Dissolve]", "alpha"), { kind: "none" });
	assert.ok(texts(p).some((t) => t.startsWith("[Confirm] [Cancel]") && t.includes("Dissolve alpha?")), JSON.stringify(texts(p)));
	assert.deepEqual(clickOn(p, "[Cancel]", "Dissolve alpha"), { kind: "none" });
	assert.ok(texts(p).some((t) => t.startsWith("[Edit] [Dissolve]") && t.includes("alpha")));
	clickOn(p, "[Dissolve]", "alpha");
	const saved = clickOn(p, "[Confirm]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups, {});
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("unchanged members keep their since", () => {
	const roster: Roster = { v: 1, rev: 6, groups: { alpha: { leader: "a", members: [m("a", 2), m("b", 4)] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	clickOn(p, "[Edit]", "alpha");
	clickOn(p, "[ ]", " c");
	const saved = clickOn(p, "[Save]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha?.members, [m("a", 2), m("b", 4), m("c", 7)]);
});

test("a replaced session is labelled and can still be ticked", () => {
	// Taken over, then resumed by the user: running again, so it is listed, with where its seat went.
	const p = panel(EMPTY_ROSTER, [session("a"), session("old-b", { replacedBy: "b" }), session("e", { legacy: true })]);
	clickOn(p, "[+ New group]");
	p.submitName("alpha");
	assert.ok(rowOf(p, "old-b")?.includes("replaced by b"));
	assert.ok(rowOf(p, "e")?.includes("◌ old version, restart it"));
	clickOn(p, "☆", " a");
	clickOn(p, "[ ]", " old-b");
	assert.equal(clickOn(p, "[Save]").kind, "save");
});

test("ticking a replaced session into another group keeps both seats and one id per group", () => {
	const roster: Roster = {
		v: 1,
		rev: 1,
		groups: {
			alpha: { leader: "a", members: [m("a"), m("x1")] },
			beta: { leader: "b", members: [m("b"), m("c")] },
		},
	};
	// x1 started over as x2 (alpha's seat), then the user resumed x1.
	const peer = (id: string, patch: Record<string, unknown> = {}) =>
		({ reg: { v: 1, id, cwd: "/p", host: "h", pid: 1, mode: "interactive", status: "idle", startedAt: "s", beat: 1, owner: "o", tcp: null, ...patch }, state: "online", lastChangeMs: 0 }) as never;
	const peers = [peer("a"), peer("b"), peer("c"), peer("x1", { successor: { id: "x2", rev: 1 } }), peer("x2", { predecessor: { id: "x1", rev: 1 } })];
	const p = new GroupPanel(roster, resolveRoster(roster, peers), [session("a"), session("b"), session("c"), session("x1", { replacedBy: "x2" }), session("x2")]);
	clickOn(p, "[Edit]", "beta");
	assert.ok(texts(p)[0]?.includes("Edit group beta"));
	clickOn(p, "[ ]", " x1");
	const saved = clickOn(p, "[Save]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha, { leader: "a", members: [m("a"), m("x2", 2)] });
	assert.deepEqual(saved.roster.groups.beta, { leader: "b", members: [m("b"), m("c"), m("x1", 2)] });
	assert.deepEqual(validateRoster(saved.roster), saved.roster);
});

test("close and cancel", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	clickOn(p, "[+ New group]");
	p.submitName("x1");
	assert.equal(p.mode(), "edit");
	clickOn(p, "[Cancel]");
	assert.equal(p.mode(), "list");
	assert.deepEqual(clickOn(p, "[Back to chat]"), { kind: "close" });
});

test("a refusal is a problem, a result is information", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	clickOn(p, "[+ New group]");
	p.submitName("bad name!");
	assert.equal(p.noticeTone(), "problem");
	p.submitName("alpha");
	clickOn(p, "[Save]");
	assert.equal(p.notice(), "A group needs at least 2 members");
	assert.equal(p.noticeTone(), "problem");
	clickOn(p, "[ ]", "a");
	clickOn(p, "[ ]", "b");
	clickOn(p, "☆", "a");
	clickOn(p, "[Save]");
	assert.equal(p.notice(), "Saved alpha");
	assert.equal(p.noticeTone(), "info");
});

test("back (Esc) cancels what is under way, and on the list goes back to the chat", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	// Confirming a dissolve: back drops the question and stays on the list.
	clickOn(p, "[Dissolve]", "alpha");
	assert.ok(texts(p).some((t) => t.startsWith("[Confirm]")));
	assert.equal(p.backLabel(), "cancel");
	assert.deepEqual(p.back(), { kind: "none" });
	assert.equal(p.mode(), "list");
	assert.ok(!texts(p).some((t) => t.startsWith("[Confirm]")));
	// Naming a new group: back to the list.
	clickOn(p, "[+ New group]");
	assert.equal(p.backLabel(), "cancel");
	assert.deepEqual(p.back(), { kind: "none" });
	assert.equal(p.mode(), "list");
	// Editing: back to the list, the edit dropped.
	clickOn(p, "[Edit]", "alpha");
	clickOn(p, "[ ]", "c");
	assert.deepEqual(p.back(), { kind: "none" });
	assert.equal(p.mode(), "list");
	clickOn(p, "[Edit]", "alpha");
	assert.ok(rowOf(p, "c")?.startsWith("[ ]"), "the tick was not kept");
	p.back();
	// The list: back to the chat.
	assert.equal(p.backLabel(), "back to chat");
	assert.deepEqual(p.back(), { kind: "close" });
});

test("every view says what to do on the row under its first", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b")]);
	const second = () => p.lines()[1].segments;
	assert.deepEqual(second().map((x) => x.style), ["dim"]);
	assert.equal(rowText(second()), "  [Edit] changes a group, [Dissolve] dissolves it, [+ New group] makes one");
	clickOn(p, "[+ New group]");
	assert.equal(rowText(second()), "  Type the group name in the input box below, then click [Next] (or press Enter)");
	p.submitName("gamma");
	assert.equal(rowText(second()), "  Click a box to add or remove a member, ☆ to make the leader, then [Save] or [Cancel]");
	assert.ok(second().every((x) => x.click === undefined));
});

test("the edit rows put the box and the star first, and buttons lead every row", () => {
	// Styles are tui-kit's: buttons, plain text, dim text, and the leader's star in the strong style.
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	assert.ok(texts(p)[0]?.startsWith("[Back to chat]"));
	clickOn(p, "[Edit]", "alpha");
	assert.ok(texts(p)[0]?.startsWith("[Save] [Cancel]"));
	assert.ok(rowOf(p, "a")?.startsWith("[x] ★ a"));
	assert.ok(rowOf(p, "b")?.startsWith("[x] ☆ b"));
	assert.ok(rowOf(p, "c")?.startsWith("[ ] ☆ c"));
});

test("the edit view lists the sessions running now, plus this group's own members that are not", () => {
	const roster: Roster = {
		v: 1,
		rev: 1,
		groups: {
			alpha: { leader: "a", members: [m("a"), m("gone")] },
			beta: { leader: "b", members: [m("b"), m("b-gone")] },
		},
	};
	const p = panel(roster, [
		session("a"),
		session("b"),
		session("new"),
		session("gone", { state: "exited" }),
		session("b-gone", { state: "exited" }),
		session("old", { state: "exited" }),
		session("stuck", { state: "silent" }),
	]);
	clickOn(p, "[Edit]", "alpha");
	// "[x] ★ name …": the name starts at the seventh character.
	const nameOf = (t: string) => t.slice(6).split(" ")[0];
	const names = texts(p).slice(2).map(nameOf);
	assert.deepEqual(names, ["a", "b", "gone", "new"]);
	assert.ok(rowOf(p, "gone")?.includes("○ exited"), "alpha's own exited member stays, so it can be taken out");
	// A new group: only running sessions.
	clickOn(p, "[Cancel]");
	clickOn(p, "[+ New group]");
	p.submitName("gamma");
	assert.deepEqual(texts(p).slice(2).map(nameOf), ["a", "b", "new"]);
});
