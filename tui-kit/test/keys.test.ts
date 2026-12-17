/** Unit tests of the key table (plain node, no pi): node --test test/keys.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";

import { dispatchKey, hintText, INPUT_NEWLINE, INPUT_SUBMIT, keyLabel, keysLabel, KEY_TABLE, type KeySource } from "../keys.ts";

/** pi's key names with their default keys; a key arrives as its own name. */
const PI: Record<string, string[]> = {
	"tui.select.up": ["up"],
	"tui.select.down": ["down"],
	"tui.select.pageUp": ["pageUp"],
	"tui.select.pageDown": ["pageDown"],
	"tui.altScreen.top": ["ctrl+home"],
	"tui.altScreen.bottom": ["ctrl+end"],
	"tui.select.confirm": ["enter"],
	"tui.input.tab": ["tab"],
	"tui.input.submit": ["enter"],
	"tui.input.newLine": ["shift+enter", "ctrl+j"],
};
const src: KeySource = {
	keys: (b) => (b.pi ? PI[b.pi] : b.keys),
	matches: (d, b) => (b.pi ? PI[b.pi] : b.keys).includes(d),
};
const f = () => {};

test("a declared action runs, an undeclared key is not handled", () => {
	const ran: string[] = [];
	const groups = [
		{ label: "close", on: { back: () => ran.push("back") } },
		{ label: "select", on: { up: () => ran.push("up"), down: () => ran.push("down") } },
	];
	assert.equal(dispatchKey("escape", groups, src), true);
	assert.equal(dispatchKey("down", groups, src), true);
	assert.equal(dispatchKey("ctrl+c", groups, src), false);
	assert.equal(dispatchKey("tab", groups, src), false);
	assert.deepEqual(ran, ["back", "down"]);
});

test("hint-only entries are shown but never matched", () => {
	const groups = [{ label: "send", hint: INPUT_SUBMIT }];
	assert.equal(dispatchKey("enter", groups, src), false);
	assert.equal(hintText(groups, src), "Enter send");
});

test("the hint lists what is declared, back first, keys combined", () => {
	assert.equal(
		hintText(
			[
				{ label: "select", on: { up: f, down: f } },
				{ label: "close", on: { back: f } },
				{ label: "log", on: { confirm: f } },
				{ label: "page", on: { pageUp: f, pageDown: f } },
				{ label: "first/last", on: { top: f, bottom: f } },
				{ label: "scroll", on: { left: f, right: f } },
				{ label: "tab", on: { nextTab: f, prevTab: f } },
				{ label: "new line", hint: INPUT_NEWLINE },
				{ label: "unused" },
				{ label: "empty", on: {} },
			],
			src,
		),
		"Esc close · ↑↓ select · Enter log · PgUp/PgDn page · Ctrl+Home/End first/last · ←→ scroll · Tab/Shift+Tab tab · Shift+Enter new line",
	);
});

test("a group's keys follow the table's order, whatever order they were declared in", () => {
	assert.equal(hintText([{ label: "select", on: { down: f, up: f } }], src), "↑↓ select");
});

test("a key the user rebound in pi is the one that matches and shows", () => {
	PI["tui.select.pageUp"] = ["ctrl+u"];
	try {
		const ran: string[] = [];
		const groups = [{ label: "page", on: { pageUp: () => ran.push("u") } }];
		assert.equal(dispatchKey("pageUp", groups, src), false);
		assert.equal(dispatchKey("ctrl+u", groups, src), true);
		assert.deepEqual(ran, ["u"]);
		assert.equal(hintText(groups, src), "Ctrl+U page");
	} finally {
		PI["tui.select.pageUp"] = ["pageUp"];
	}
});

test("Esc is a fixed key and Ctrl+C is bound to nothing", () => {
	assert.deepEqual(KEY_TABLE.back, { keys: ["escape"] });
	for (const b of Object.values(KEY_TABLE)) assert.ok(!src.keys(b).includes("ctrl+c"));
});

test("keyLabel and keysLabel", () => {
	assert.deepEqual(
		["escape", "enter", "tab", "shift+tab", "pageUp", "pageDown", "ctrl+home", "up", "down", "left", "right", "shift+enter", "ctrl+u"].map(keyLabel),
		["Esc", "Enter", "Tab", "Shift+Tab", "PgUp", "PgDn", "Ctrl+Home", "↑", "↓", "←", "→", "Shift+Enter", "Ctrl+U"],
	);
	assert.equal(keysLabel(["up", "down"]), "↑↓");
	assert.equal(keysLabel(["left", "right"]), "←→");
	assert.equal(keysLabel(["ctrl+home", "ctrl+end"]), "Ctrl+Home/End");
	assert.equal(keysLabel(["pageUp", "pageDown"]), "PgUp/PgDn");
	assert.equal(keysLabel(["tab", "shift+tab"]), "Tab/Shift+Tab");
	assert.equal(keysLabel(["escape"]), "Esc");
	assert.equal(keysLabel([]), "");
});
