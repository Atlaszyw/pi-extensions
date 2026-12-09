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
	clickOn(p, "[+ 新建组]");
	assert.equal(p.mode(), "naming");
	assert.deepEqual(p.submitName("alpha"), { kind: "none" });
	assert.equal(p.mode(), "edit");
	clickOn(p, "[ ]", " a");
	assert.deepEqual(clickOn(p, "[保存]"), { kind: "none" });
	assert.equal(p.notice(), "组至少要有 2 个成员");
	clickOn(p, "b", " b");
	assert.deepEqual(clickOn(p, "[保存]"), { kind: "none" });
	// It points at what to click: the panel has no keys.
	assert.equal(p.notice(), "要指定一个 leader（点 ☆）");
	clickOn(p, "☆", " b");
	assert.ok(rowOf(p, "b")?.startsWith("[x] ★ b"), rowOf(p, "b"));
	const saved = clickOn(p, "[保存]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.equal(saved.expectedRev, 0);
	assert.deepEqual(saved.roster.groups.alpha, { leader: "b", members: [m("a"), m("b")] });
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("a bad or taken group name is refused", () => {
	const roster: Roster = { v: 1, rev: 3, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	clickOn(p, "[+ 新建组]");
	p.submitName("Bad Name");
	assert.equal(p.mode(), "naming");
	assert.match(p.notice() ?? "", /组名只能用字母、数字、_、-/);
	p.submitName("alpha");
	assert.equal(p.mode(), "naming");
	assert.equal(p.notice(), "已经有组 alpha");
	clickOn(p, "[取消]");
	assert.equal(p.mode(), "list");
});

test("next asks the window for the name, and a refused name stays the user's to fix", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	clickOn(p, "[+ 新建组]");
	assert.ok(texts(p).some((t) => t.includes("在下面的输入框里输入组名")));
	assert.deepEqual(clickOn(p, "[下一步]"), { kind: "needName" });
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
	clickOn(p, "[编辑]", "alpha");
	assert.equal(p.mode(), "edit");
	assert.ok(rowOf(p, "b")?.includes("在 beta"));
	clickOn(p, "[ ]", " b");
	const saved = clickOn(p, "[保存]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha?.members, [m("a"), m("c"), m("b", 5)]);
	assert.deepEqual(saved.roster.groups.beta?.members, [m("d"), m("e")]);
	assert.match(p.notice() ?? "", /b 会从 beta 移到 alpha/);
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
	clickOn(p, "[编辑]", "alpha");
	clickOn(p, "[ ]", " b");
	assert.deepEqual(clickOn(p, "[保存]"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta 只剩 1 个成员，先改 beta/);
	clickOn(p, "[x]", " b");
	clickOn(p, "[ ]", " d");
	assert.deepEqual(clickOn(p, "[保存]"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta/);
});

test("dissolving needs a confirming click", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b")]);
	assert.deepEqual(clickOn(p, "[解散]", "alpha"), { kind: "none" });
	assert.ok(texts(p).some((t) => t.startsWith("[确认解散] [取消]") && t.includes("解散 alpha？")), JSON.stringify(texts(p)));
	assert.deepEqual(clickOn(p, "[取消]", "解散 alpha"), { kind: "none" });
	assert.ok(texts(p).some((t) => t.startsWith("[编辑] [解散]") && t.includes("alpha")));
	clickOn(p, "[解散]", "alpha");
	const saved = clickOn(p, "[确认解散]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups, {});
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("unchanged members keep their since", () => {
	const roster: Roster = { v: 1, rev: 6, groups: { alpha: { leader: "a", members: [m("a", 2), m("b", 4)] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	clickOn(p, "[编辑]", "alpha");
	clickOn(p, "[ ]", " c");
	const saved = clickOn(p, "[保存]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha?.members, [m("a", 2), m("b", 4), m("c", 7)]);
});

test("a replaced session is labelled and can still be ticked", () => {
	// Taken over, then resumed by the user: running again, so it is listed, with where its seat went.
	const p = panel(EMPTY_ROSTER, [session("a"), session("old-b", { replacedBy: "b" }), session("e", { legacy: true })]);
	clickOn(p, "[+ 新建组]");
	p.submitName("alpha");
	assert.ok(rowOf(p, "old-b")?.includes("已被 b 接替"));
	assert.ok(rowOf(p, "e")?.includes("◌ 旧版，需重启"));
	clickOn(p, "☆", " a");
	clickOn(p, "[ ]", " old-b");
	assert.equal(clickOn(p, "[保存]").kind, "save");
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
	clickOn(p, "[编辑]", "beta");
	assert.ok(texts(p)[0]?.includes("编辑组 beta"));
	clickOn(p, "[ ]", " x1");
	const saved = clickOn(p, "[保存]");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha, { leader: "a", members: [m("a"), m("x2", 2)] });
	assert.deepEqual(saved.roster.groups.beta, { leader: "b", members: [m("b"), m("c"), m("x1", 2)] });
	assert.deepEqual(validateRoster(saved.roster), saved.roster);
});

test("close and cancel", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	clickOn(p, "[+ 新建组]");
	p.submitName("x1");
	assert.equal(p.mode(), "edit");
	clickOn(p, "[取消]");
	assert.equal(p.mode(), "list");
	assert.deepEqual(clickOn(p, "[关闭]"), { kind: "close" });
});

test("the edit rows put the box and the star first, and buttons lead every row", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	assert.ok(texts(p)[0]?.startsWith("[关闭]"));
	clickOn(p, "[编辑]", "alpha");
	assert.ok(texts(p)[0]?.startsWith("[保存] [取消]"));
	assert.ok(rowOf(p, "a")?.startsWith("[x] ★ a"));
	assert.ok(rowOf(p, "b")?.startsWith("[x] ☆ b"));
	assert.ok(rowOf(p, "c")?.startsWith("[ ] ☆ c"));
	assert.ok(p.hint().includes("点方框勾选"));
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
	clickOn(p, "[编辑]", "alpha");
	// "[x] ★ name …": the name starts at the seventh character.
	const nameOf = (t: string) => t.slice(6).split(" ")[0];
	const names = texts(p).slice(1).map(nameOf);
	assert.deepEqual(names, ["a", "b", "gone", "new"]);
	assert.ok(rowOf(p, "gone")?.includes("○ 已退出"), "alpha's own exited member stays, so it can be taken out");
	// A new group: only running sessions.
	clickOn(p, "[取消]");
	clickOn(p, "[+ 新建组]");
	p.submitName("gamma");
	assert.deepEqual(texts(p).slice(1).map(nameOf), ["a", "b", "new"]);
});
