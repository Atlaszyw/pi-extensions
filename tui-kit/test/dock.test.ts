import assert from "node:assert/strict";
import { test } from "node:test";

const skip = process.env.TUI_KIT_PI ? false : "pi not found (set PI_NODE_MODULES)";
const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const ev = (type: string, x: number, y: number) => ({ type, x, y, button: "left" }) as never;

function fakeTui(mode = "fullscreen") {
	return {
		terminal: { rows: 30 },
		mode,
		renders: 0,
		requestRender() {
			this.renders++;
		},
	};
}

function fakeUi(tui: ReturnType<typeof fakeTui>) {
	const calls: { key: string; content: unknown }[] = [];
	const ui = {
		setWidget(key: string, content: unknown) {
			calls.push({ key, content });
			},
	};
	return { ui, calls };
}

test("dock places left and right items on one row, right after left, each clickable", { skip }, async () => {
	const { dock } = await import("../dock.ts");
	const layout = await import("../layout.ts");
	const tui = fakeTui();
	const { ui, calls } = fakeUi(tui);
	const acted: string[] = [];
	let widget: { render(w: number): string[]; handleMouse(e: never): unknown; dispose?(): void } | undefined;
	ui.setWidget = (key: string, content: unknown) => {
		calls.push({ key, content });
		if (typeof content === "function") widget?.dispose?.();
		widget = typeof content === "function" ? (content as (t: unknown, th: unknown) => typeof widget)(tui, theme) : undefined;
	};
	const left = dock(ui as never, "left");
	const right = dock(ui as never, "right");
	try {
		left.set({
			segs: () => [layout.button("Group chat", "open")],
			act: (a: string) => acted.push(`L:${a}`),
			mouseOnly: "chat mouse",
		});
		right.set({
			segs: () => [layout.button("Processes", "open"), layout.label("1 running")],
			act: (a: string) => acted.push(`R:${a}`),
			mouseOnly: "proc mouse",
		});
		assert.ok(widget, "the dock widget is mounted");
		const lines = widget!.render(60).map(plain);
		assert.equal(lines.length, 1);
		assert.equal(lines[0], " [Group chat]  [Processes]  1 running");
		const processCol = lines[0].indexOf("[Processes]");
		assert.notEqual(processCol, -1);
		assert.deepEqual(widget!.handleMouse(ev("click", processCol + 1, 0)), { handled: true });
		assert.deepEqual(widget!.handleMouse(ev("click", 2, 0)), { handled: true });
		assert.deepEqual(acted, ["R:open", "L:open"]);
	} finally {
		left.set(undefined);
		right.set(undefined);
	}
});

test("dock keeps both sides on one line and truncates a narrow row", { skip }, async () => {
	const { dock } = await import("../dock.ts");
	const layout = await import("../layout.ts");
	const tui = fakeTui();
	const { ui } = fakeUi(tui);
	let widget: { render(w: number): string[]; handleMouse(e: never): unknown; dispose?(): void } | undefined;
	ui.setWidget = (_key: string, content: unknown) => {
		if (typeof content === "function") widget?.dispose?.();
		widget = typeof content === "function" ? (content as (t: unknown, th: unknown) => typeof widget)(tui, theme) : undefined;
	};
	const left = dock(ui as never, "left");
	const right = dock(ui as never, "right");
	const acted: string[] = [];
	try {
		right.set({
			segs: () => [layout.button("Processes", "open")],
			act: (a: string) => acted.push(`R:${a}`),
			mouseOnly: "proc mouse",
		});
		const solo = widget!.render(40).map(plain)[0];
		assert.equal(solo, " [Processes]");

		left.set({
			segs: () => [layout.button("Group chat", "open")],
			act: (a: string) => acted.push(`L:${a}`),
			mouseOnly: "chat mouse",
		});
		const wide = widget!.render(40).map(plain);
		assert.equal(wide.length, 1);
		assert.equal(wide[0], " [Group chat]  [Processes]");
		const col = wide[0].indexOf("[Processes]");
		assert.deepEqual(widget!.handleMouse(ev("click", col + 1, 0)), { handled: true });
		assert.deepEqual(acted, ["R:open"]);

		const narrow = widget!.render(20).map(plain);
		assert.equal(narrow.length, 1);
		assert.ok(narrow[0].length <= 20, narrow[0]);
		assert.ok(narrow[0].startsWith(" [Group chat]"), narrow[0]);

		tui.mode = "inline";
		const note = widget!.render(80).map(plain)[0];
		assert.ok(note.includes("chat mouse") && note.includes("proc mouse"), note);
		assert.equal(widget!.handleMouse(ev("click", 2, 0)), undefined);
	} finally {
		left.set(undefined);
		right.set(undefined);
	}
});

test("dock mounts once, requests a render on updates, and unmounts when both sides clear", { skip }, async () => {
	const { dock } = await import("../dock.ts");
	const layout = await import("../layout.ts");
	const tui = fakeTui();
	const calls: unknown[] = [];
	const ui = {
		setWidget(_key: string, content: unknown) {
			calls.push(content);
			if (typeof content === "function") (content as (t: unknown, th: unknown) => unknown)(tui, theme);
		},
	};
	const left = dock(ui as never, "left");
	const right = dock(ui as never, "right");
	const item = { segs: () => [layout.button("A", "a")], act: () => {}, mouseOnly: "m" };
	left.set(item);
	assert.equal(calls.length, 1);
	assert.equal(typeof calls[0], "function");
	right.set(item);
	assert.equal(calls.length, 1);
	assert.ok(tui.renders >= 1);
	left.set(undefined);
	assert.equal(calls.length, 1);
	right.set(undefined);
	assert.equal(calls.length, 2);
	assert.equal(calls[1], undefined);
});

test("dock supports additional named slots after left and right", { skip }, async () => {
	const { dock } = await import("../dock.ts");
	const layout = await import("../layout.ts");
	const tui = fakeTui();
	const { ui } = fakeUi(tui);
	let widget: { render(w: number): string[]; handleMouse(e: never): unknown; dispose?(): void } | undefined;
	ui.setWidget = (_key: string, content: unknown) => {
		if (typeof content === "function") widget?.dispose?.();
		widget = typeof content === "function" ? (content as (t: unknown, th: unknown) => typeof widget)(tui, theme) : undefined;
	};
	const left = dock(ui as never, "left");
	const right = dock(ui as never, "right");
	const goal = dock(ui as never, "goal");
	const acted: string[] = [];
	try {
		goal.set({
			segs: () => [layout.button("Goal", "open")],
			act: (a: string) => acted.push(`G:${a}`),
			mouseOnly: "goal mouse",
		});
		left.set({
			segs: () => [layout.button("Group chat", "open")],
			act: (a: string) => acted.push(`L:${a}`),
			mouseOnly: "chat mouse",
		});
		right.set({
			segs: () => [layout.button("Processes", "open")],
			act: (a: string) => acted.push(`R:${a}`),
			mouseOnly: "proc mouse",
		});
		const line = widget!.render(80).map(plain)[0];
		assert.equal(line, " [Group chat]  [Processes]  [Goal]");
		const goalCol = line.indexOf("[Goal]");
		assert.deepEqual(widget!.handleMouse(ev("click", goalCol + 1, 0)), { handled: true });
		assert.deepEqual(acted, ["G:open"]);
	} finally {
		left.set(undefined);
		right.set(undefined);
		goal.set(undefined);
	}
});
