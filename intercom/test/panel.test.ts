/** Unit tests of the chat window's group panel (plain node, no pi): node --test test/panel.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { GroupPanel, type PanelKey, type PanelSession } from "../extensions/intercom/panel.ts";
import { EMPTY_ROSTER, resolveRoster, validateRoster, type Roster } from "../extensions/intercom/roster.ts";

function session(id: string, patch: Partial<PanelSession> = {}): PanelSession {
	return { id, label: id, state: "online", legacy: false, ...patch };
}

function panel(roster: Roster, sessions: PanelSession[]): GroupPanel {
	// The ids are their own sessions: no takeovers in these tests.
	return new GroupPanel(roster, resolveRoster(roster, []), sessions);
}

function press(p: GroupPanel, ...keys: PanelKey[]) {
	let last: ReturnType<GroupPanel["handle"]> = { kind: "none" };
	for (const key of keys) last = p.handle(key);
	return last;
}

const typed = (text: string): PanelKey[] => [...text].map((ch) => ({ text: ch }));
const texts = (p: GroupPanel) => p.lines().map((l) => l.text);
const m = (id: string, since = 1) => ({ id, since });

/** Move the edit cursor onto the session labelled `label`. */
function to(p: GroupPanel, label: string) {
	for (let i = 0; i < 20 && !p.lines().find((l) => l.selected)?.text.includes(` ${label} `); i++) p.handle("down");
}

test("creating a group needs a name, two members and a leader", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b"), session("c")]);
	assert.equal(p.mode(), "list");
	assert.ok(texts(p).some((t) => t.includes("+ 新建组")));
	press(p, "enter", ...typed("alpha"), "enter");
	assert.equal(p.mode(), "edit");
	to(p, "a");
	assert.deepEqual(press(p, "space", "enter"), { kind: "none" });
	assert.equal(p.notice(), "组至少要有 2 个成员");
	to(p, "b");
	press(p, "space");
	assert.deepEqual(press(p, "enter"), { kind: "none" });
	assert.match(p.notice() ?? "", /要指定一个 leader/);
	const saved = press(p, "l", "enter");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.equal(saved.expectedRev, 0);
	assert.deepEqual(saved.roster.groups.alpha, { leader: "b", members: [m("a"), m("b")] });
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("a bad or taken group name is refused", () => {
	const roster: Roster = { v: 1, rev: 3, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	press(p, "down", "enter", ...typed("Bad Name"), "enter");
	assert.equal(p.mode(), "naming");
	assert.match(p.notice() ?? "", /组名只能用字母、数字、_、-/);
	for (let i = 0; i < 8; i++) p.handle("backspace");
	press(p, ...typed("alpha"), "enter");
	assert.equal(p.mode(), "naming");
	assert.equal(p.notice(), "已经有组 alpha");
	press(p, "escape");
	assert.equal(p.mode(), "list");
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
	press(p, "enter");
	assert.equal(p.mode(), "edit");
	assert.ok(texts(p).some((t) => t.includes(" b ") && t.includes("在 beta")));
	to(p, "b");
	const saved = press(p, "space", "enter");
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
	press(p, "enter");
	to(p, "b");
	assert.deepEqual(press(p, "space", "enter"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta 只剩 1 个成员，先改 beta/);
	// Moving beta's leader away leaves beta without one.
	to(p, "b");
	press(p, "space");
	to(p, "d");
	assert.deepEqual(press(p, "space", "enter"), { kind: "none" });
	assert.match(p.notice() ?? "", /beta/);
});

test("dissolving needs d twice", () => {
	const roster: Roster = { v: 1, rev: 1, groups: { alpha: { leader: "a", members: [m("a"), m("b")] } } };
	const p = panel(roster, [session("a"), session("b")]);
	assert.deepEqual(press(p, "d"), { kind: "none" });
	assert.match(p.notice() ?? "", /解散 alpha？再按 d 确认/);
	assert.deepEqual(press(p, "down", "d"), { kind: "none" });
	const saved = press(p, "up", "d", "d");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups, {});
	assert.deepEqual(saved.clear, ["alpha"]);
});

test("unchanged members keep their since", () => {
	const roster: Roster = { v: 1, rev: 6, groups: { alpha: { leader: "a", members: [m("a", 2), m("b", 4)] } } };
	const p = panel(roster, [session("a"), session("b"), session("c")]);
	press(p, "enter");
	to(p, "c");
	const saved = press(p, "space", "enter");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha?.members, [m("a", 2), m("b", 4), m("c", 7)]);
});

test("a replaced session is labelled and can still be ticked", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("old-b", { state: "exited", replacedBy: "b" }), session("e", { legacy: true })]);
	press(p, "enter", ...typed("alpha"), "enter");
	assert.ok(texts(p).some((t) => t.includes("old-b") && t.includes("已被 b 接替")));
	assert.ok(texts(p).some((t) => t.includes(" e ") && t.includes("◌ 旧版，需重启")));
	to(p, "a");
	press(p, "l");
	to(p, "old-b");
	const saved = press(p, "space", "enter");
	assert.equal(saved.kind, "save");
});

test("escape leaves edit for the list, and the list for the chat", () => {
	const p = panel(EMPTY_ROSTER, [session("a"), session("b")]);
	press(p, "enter", ...typed("x1"), "enter");
	assert.equal(p.mode(), "edit");
	press(p, "escape");
	assert.equal(p.mode(), "list");
	assert.deepEqual(press(p, "escape"), { kind: "close" });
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
	press(p, "down", "enter");
	assert.match(texts(p)[0] ?? "", /编辑组 beta/);
	to(p, "x1");
	const saved = press(p, "space", "enter");
	assert.equal(saved.kind, "save");
	if (saved.kind !== "save") return;
	assert.deepEqual(saved.roster.groups.alpha, { leader: "a", members: [m("a"), m("x2", 2)] });
	assert.deepEqual(saved.roster.groups.beta, { leader: "b", members: [m("b"), m("c"), m("x1", 2)] });
	// What readers will make of it is exactly what was saved.
	assert.deepEqual(validateRoster(saved.roster), saved.roster);
});
