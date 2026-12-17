/** Unit tests of floating windows (needs pi's pi-tui, see pi-modules.mjs): npm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { KeyGroup } from "../keys.ts";

const skip = process.env.TUI_KIT_PI ? false : "pi not found (set PI_NODE_MODULES)";
const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const ESC = "\x1b";
const DOWN = "\x1b[B";
const CTRL_C = "\x03";

function fakeTui(rows = 30, mode = "fullscreen") {
	return { terminal: { rows }, mode, renders: 0, requestRender() { this.renders++; } };
}

/** A window with a [A] button on its first row, Esc to close and ↓ to note "down". */
async function testWindow(rows = 30) {
	const w = await import("../window.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const log: string[] = [];
	const tui = fakeTui(rows);
	class TestWindow extends w.FloatingWindow<string> {
		screens = 0;
		protected screen() {
			this.screens++;
			return { title: "Test", body: ["[A] go", "second"], hits: [{ row: 0, start: 0, end: 3, action: "a" }] };
		}
		protected keys(): KeyGroup[] {
			return [
				{ label: "next", on: { down: () => log.push("down") } },
				{ label: "close", on: { back: () => this.close("key") } },
			];
		}
		protected act(action: string, clicks: number) {
			log.push(`act ${action} ${clicks}`);
		}
		protected otherKey(data: string) {
			log.push(`other ${JSON.stringify(data)}`);
		}
		say(text: string) {
			this.notice = { text, tone: "problem" };
		}
	}
	const win = new TestWindow({
		tui: tui as never,
		theme,
		keys: w.piKeySource(tuiMod.getKeybindings()),
		close: (how) => log.push(`close ${how}`),
	});
	return { win, log, tui, w };
}

const ev = (type: string, x: number, y: number, extra: object = {}) => ({ type, x, y, button: "left", ...extra }) as never;

test("render: frame, body, and the key hint in the bottom edge", { skip }, async () => {
	const { win } = await testWindow();
	const lines = win.render(40).map(plain);
	assert.equal(lines.length, 25);
	assert.ok(lines[0].startsWith("╭─ Test "));
	assert.ok(lines[0].endsWith("[Close] ─╮"));
	assert.ok(lines[1].startsWith("│[A] go"));
	assert.ok(lines[24].startsWith("╰─ Esc close · ↓ next "), lines[24]);
	assert.equal(win.capturesViewportInput, true);
});

test("a click on [A] acts, a click on [Close] closes by click, presses are claimed", { skip }, async () => {
	const { win, log } = await testWindow();
	win.render(40);
	assert.deepEqual(win.handleMouse(ev("press", 2, 1)), { handled: true, render: false });
	assert.deepEqual(win.handleMouse(ev("click", 2, 1, { clickCount: 2 })), { handled: true });
	assert.equal(win.handleMouse(ev("click", 10, 2)), undefined, "the second body row has nothing to click");
	assert.deepEqual(win.handleMouse(ev("click", 31, 0)), { handled: true });
	assert.deepEqual(log, ["act a 2", "close click"]);
});

test("keys: a declared key acts, others go to otherKey, Ctrl+C does nothing", { skip }, async () => {
	const { win, log, tui } = await testWindow();
	win.render(40);
	win.handleInput(DOWN);
	win.handleInput(CTRL_C);
	win.handleInput("x");
	win.handleInput(ESC);
	assert.deepEqual(log, ["down", `other "\\u0003"`, `other "x"`, "close key"]);
	assert.equal(tui.renders, 4);
});

test("a notice replaces the hint until the next key or click", { skip }, async () => {
	const { win } = await testWindow();
	win.say("Not sent: nobody");
	assert.ok(plain(win.render(40)[24]).startsWith("╰─ Not sent: nobody "));
	win.handleInput("x");
	assert.ok(plain(win.render(40)[24]).startsWith("╰─ Esc close"));
	win.say("again");
	win.render(40);
	win.handleMouse(ev("click", 10, 2));
	assert.ok(plain(win.render(40)[24]).startsWith("╰─ again"), "a click on nothing leaves it");
	win.handleMouse(ev("click", 2, 1));
	assert.ok(plain(win.render(40)[24]).startsWith("╰─ Esc close"), "a click on something clears it");
});

test("a tiny window still closes on Esc", { skip }, async () => {
	const { win, log } = await testWindow(8);
	assert.deepEqual(win.render(40).map(plain), ["[Close]"]);
	assert.equal(win.screens, 0, "nothing else is drawn");
	win.handleInput(ESC);
	assert.deepEqual(log, ["close key"]);
	win.handleMouse(ev("click", 3, 0));
	assert.deepEqual(log, ["close key", "close click"]);
});

test("the wheel goes to wheel(), wherever it is", { skip }, async () => {
	const w = await import("../window.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const wheels: number[] = [];
	class Wheely extends w.FloatingWindow<never> {
		protected screen() { return { title: "W", body: [], hits: [] }; }
		protected keys() { return []; }
		protected act() {}
		protected wheel(delta: number) { wheels.push(delta); }
	}
	const win = new Wheely({ tui: fakeTui() as never, theme, keys: w.piKeySource(tuiMod.getKeybindings()), close: () => {} });
	win.render(40);
	assert.deepEqual(win.handleMouse(ev("wheel", 5, 5, { wheelDelta: -3 })), { handled: true });
	assert.deepEqual(wheels, [-3]);
});

function fakeUi() {
	const calls: string[] = [];
	const handlers: ((data: string) => unknown)[] = [];
	let factoryResult: unknown;
	let resolve!: () => void;
	const ui = {
		custom(factory: (...a: unknown[]) => unknown, options: { overlay: boolean; overlayOptions: unknown }) {
			calls.push(`custom ${JSON.stringify(options)}`);
			return new Promise<void>((ok) => {
				resolve = ok;
				factoryResult = factory(fakeTui(), theme, { matches: () => false, getKeys: () => [] }, () => {
					calls.push("done");
					ok();
				});
			});
		},
		notify(text: string, level: string) {
			calls.push(`notify ${level} ${text}`);
		},
		onTerminalInput(h: (data: string) => unknown) {
			handlers.push(h);
			calls.push("listen");
			return () => calls.push("unlisten");
		},
	};
	return { ui, calls, handlers, win: () => factoryResult as { focused: boolean; dispose(): void; handleInput(d: string): void; render(w: number): string[] }, resolve: () => resolve() };
}

test("openFloating: an overlay at the shared size; Esc closes and guards; onClosed once", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, calls, handlers } = fakeUi();
	let closed = 0;
	let deps: { close(how: string): void } | undefined;
	class Win extends w.FloatingWindow<never> {
		protected screen() { return { title: "W", body: [], hits: [] }; }
		protected keys() { return []; }
		protected act() {}
	}
	const opened = w.openFloating(ui as never, { steppedAside: "Stepped aside", onClosed: () => closed++ }, (d) => {
		deps = d;
		return new Win(d);
	});
	assert.equal(calls[0], `custom ${JSON.stringify({ overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "85%", margin: 1 } })}`);
	deps!.close("key");
	deps!.close("key");
	await opened;
	assert.deepEqual(calls.slice(1), ["listen", "done"]);
	assert.equal(handlers.length, 1);
	assert.equal(closed, 0, "onClosed waits for pi to dispose the window");
});

test("openFloating: focus lost steps aside with a notice; dispose calls onClosed once", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, calls, win } = fakeUi();
	let closed = 0;
	class Win extends w.FloatingWindow<never> {
		protected screen() { return { title: "W", body: [], hits: [] }; }
		protected keys() { return []; }
		protected act() {}
	}
	const opened = w.openFloating(ui as never, { steppedAside: "Stepped aside", onClosed: () => closed++ }, (d) => new Win(d));
	win().focused = true;
	win().focused = false;
	assert.ok(!calls.includes("done"), "not from inside pi's focus change");
	await sleep(5);
	await opened;
	assert.deepEqual(calls.slice(1), ["done", "notify info Stepped aside"]);
	assert.ok(!calls.includes("listen"), "no Esc guard after a click or a step aside");
	win().dispose();
	win().dispose();
	assert.equal(closed, 1);
});

test("openFloating: no step aside once the window is closing", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, calls, win } = fakeUi();
	class Win extends w.FloatingWindow<never> {
		protected screen() { return { title: "W", body: [], hits: [] }; }
		protected keys() { return []; }
		protected act() {}
	}
	const opened = w.openFloating(ui as never, { steppedAside: "Stepped aside" }, (d) => new Win(d));
	win().focused = true;
	win().dispose();
	win().focused = false;
	await sleep(5);
	assert.ok(!calls.some((c) => c.startsWith("notify")));
	void opened;
});

test("the Esc guard slides while Esc repeats and lets other keys through", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, calls, handlers } = fakeUi();
	let now = 0;
	w.guardEscape(ui as never, () => now);
	const h = handlers[0];
	now = 300;
	assert.deepEqual(h(ESC), { consume: true });
	now = 650;
	assert.deepEqual(h(ESC), { consume: true });
	now = 700;
	assert.equal(h("a"), undefined);
	now = 1049;
	assert.deepEqual(h(ESC), { consume: true });
	now = 1049 + w.ESC_GUARD_MS;
	assert.equal(h(ESC), undefined);
	assert.ok(calls.includes("unlisten"));
});

test("the Esc guard swallows kitty-encoded Escape", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, handlers } = fakeUi();
	let now = 0;
	w.guardEscape(ui as never, () => now);
	now = 100;
	assert.deepEqual(handlers[0]("\x1b[27u"), { consume: true });
});

test("piKeySource matches kitty-encoded Escape, and pi's names through pi's keybindings", { skip }, async () => {
	const w = await import("../window.ts");
	const keys = await import("../keys.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const src = w.piKeySource(tuiMod.getKeybindings());
	assert.equal(src.matches("\x1b[27u", keys.KEY_TABLE.back), true);
	assert.equal(src.matches(ESC, keys.KEY_TABLE.back), true);
	assert.equal(src.matches(CTRL_C, keys.KEY_TABLE.back), false);
	assert.equal(src.matches("\x1b[6~", keys.KEY_TABLE.pageDown), true);
	assert.deepEqual(src.keys(keys.KEY_TABLE.pageDown), ["pageDown"]);
	assert.deepEqual(src.keys(keys.KEY_TABLE.prevTab), ["shift+tab"]);
	assert.equal(src.matches("\x1b[Z", keys.KEY_TABLE.prevTab), true);
});

test("ButtonBar: buttons in fullscreen, the mouse-only sentence otherwise", { skip }, async () => {
	const w = await import("../window.ts");
	const layout = await import("../layout.ts");
	const tui = fakeTui();
	const acted: string[] = [];
	let disposed = 0;
	const bar = new w.ButtonBar<string>(tui as never, theme, {
		segs: () => [layout.button("Group chat", "open"), layout.label("2 running")],
		act: (a) => acted.push(a),
		mouseOnly: "Works with the mouse, in fullscreen mode",
		onDispose: () => disposed++,
	});
	assert.deepEqual(bar.render(60).map(plain), [" [Group chat]  2 running"]);
	assert.deepEqual(bar.handleMouse(ev("press", 1, 0)), { handled: true, render: false });
	assert.deepEqual(bar.handleMouse(ev("click", 12, 0)), { handled: true });
	assert.equal(bar.handleMouse(ev("click", 14, 0)), undefined);
	assert.deepEqual(acted, ["open"]);
	tui.mode = "inline";
	assert.deepEqual(bar.render(60).map(plain), [" Works with the mouse, in fullscreen mode"]);
	assert.equal(bar.handleMouse(ev("click", 2, 0)), undefined, "nothing to click then");
	bar.dispose();
	assert.equal(disposed, 1);
});

test("a subclass's own fields named like the base's do not break it", { skip }, async () => {
	const w = await import("../window.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const log: string[] = [];
	class Clash extends w.FloatingWindow<never> {
		deps = { mine: true };
		clicks = 0;
		isFocused = "no";
		protected screen() { return { title: "C", body: [], hits: [] }; }
		protected keys() { return [{ label: "close", on: { back: () => this.close("key") } }]; }
		protected act() {}
	}
	const win = new Clash({ tui: fakeTui() as never, theme, keys: w.piKeySource(tuiMod.getKeybindings()), close: (how) => log.push(how) });
	win.render(40);
	win.handleInput(ESC);
	win.handleMouse(ev("click", 31, 0));
	assert.deepEqual(log, ["key", "click"]);
});

test("the Esc guard outlasts the keyboard's delay before a held Esc repeats", { skip }, async () => {
	const w = await import("../window.ts");
	const { ui, handlers } = fakeUi();
	let now = 0;
	w.guardEscape(ui as never, () => now);
	// Linux desktops wait 500-660 ms before the first repeat of a held key.
	now = 700;
	assert.deepEqual(handlers[0](ESC), { consume: true });
});

test("a tiny window swallows every key, and Esc closes it from any screen", { skip }, async () => {
	const w = await import("../window.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const log: string[] = [];
	class Inner extends w.FloatingWindow<never> {
		protected screen() { return { title: "I", body: [], hits: [] }; }
		// An inner screen: Esc goes back, Enter does something.
		protected keys() { return [{ label: "back", on: { back: () => log.push("back"), confirm: () => log.push("confirm") } }]; }
		protected act() {}
		protected otherKey(data: string) { log.push(`other ${data}`); }
	}
	const win = new Inner({ tui: fakeTui(8) as never, theme, keys: w.piKeySource(tuiMod.getKeybindings()), close: (how) => log.push(`close ${how}`) });
	assert.deepEqual(win.render(40).map(plain), ["[Close]"]);
	win.handleInput("h");
	win.handleInput("\r");
	win.handleInput(ESC);
	assert.deepEqual(log, ["close key"]);
});

test("regions on rows the frame cuts off are not clickable", { skip }, async () => {
	const w = await import("../window.ts");
	const tuiMod = await import("@earendil-works/pi-tui");
	const acted: string[] = [];
	class Tall extends w.FloatingWindow<string> {
		// 30 terminal rows: the window is 25 rows, 23 inside; the body asks for 30.
		protected screen() {
			const body = Array.from({ length: 30 }, (_, i) => `row ${i}`);
			return { title: "T", body, hits: body.map((_, i) => ({ row: i, start: 0, end: 5, action: `r${i}` })) };
		}
		protected keys() { return []; }
		protected act(a: string) { acted.push(a); }
	}
	const win = new Tall({ tui: fakeTui(30) as never, theme, keys: w.piKeySource(tuiMod.getKeybindings()), close: () => {} });
	win.render(40);
	assert.equal(win.handleMouse(ev("click", 2, 24)), undefined, "the bottom edge");
	assert.deepEqual(win.handleMouse(ev("click", 2, 23)), { handled: true });
	assert.deepEqual(acted, ["r22"]);
});
