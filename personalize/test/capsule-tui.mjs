/**
 * The capsule feature against pi's real pi-tui: the hook reaches what TuiMainScreen and
 * TuiAltScreen write to the terminal, keeps pi's own column count, turns off again, and patches
 * pi-tui only once across reloads. The terminal is a fake that records what pi-tui writes.
 *
 * pi-tui is taken from pi's managed install (<agentDir>/install/releases/<current-version>), or
 * from PI_PACKAGES_DIR (a directory holding @earendil-works/pi-tui).
 *
 * Run: node test/capsule-tui.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

function packagesDir() {
	if (process.env.PI_PACKAGES_DIR) return process.env.PI_PACKAGES_DIR;
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	const version = readFileSync(join(agentDir, "install", "current-version"), "utf8").trim();
	return join(agentDir, "install", "releases", version, "node_modules");
}

const tuiEntry = join(packagesDir(), "@earendil-works", "pi-tui", "dist", "index.js");
assert.ok(existsSync(tuiEntry), `pi-tui not found at ${tuiEntry}; set PI_PACKAGES_DIR`);
const map = { "@earendil-works/pi-tui": pathToFileURL(tuiEntry).href };
registerHooks({
	resolve: (spec, ctx, next) => (map[spec] ? { url: map[spec], shortCircuit: true } : next(spec, ctx)),
});

const { Text, TuiAltScreen, TuiMainScreen, visibleWidth } = await import("@earendil-works/pi-tui");
const { registerCapsule } = await import("../extensions/personalize/capsule.ts");

const L = "\u{e0b6}";
const R = "\u{e0b4}";
const VIOLET = "\x1b[38;2;180;140;250m";
const LINE = ` ${VIOLET}[群聊]\x1b[39m  ${VIOLET}[后台进程]\x1b[39m  \x1b[2m[compaction-model] 你好\x1b[22m`;

function fakeTerminal(columns = 80, rows = 12) {
	const term = {
		out: "",
		columns,
		rows,
		kittyProtocolActive: false,
		start() {},
		stop() {},
		async drainInput() {},
		write(data) {
			term.out += data;
		},
		moveBy() {},
		hideCursor() {},
		showCursor() {},
		clearLine() {},
		clearFromCursor() {},
		clearScreen() {},
		setTitle() {},
		setProgress() {},
		setProgramStatus() {},
	};
	return term;
}

/** A fake ExtensionAPI and context, with settings kept in memory. */
function loadFeature(initial = {}) {
	const handlers = {};
	const commands = {};
	const notes = [];
	let settings = { ...initial };
	const theme = { accent: VIOLET };
	const pi = {
		on: (event, fn) => (handlers[event] = fn),
		registerCommand: (name, def) => (commands[name] = def),
	};
	const store = {
		file: () => "(memory)",
		load: () => settings,
		update: (patch) => (settings = { ...settings, ...patch }),
	};
	const ctx = {
		mode: "tui",
		hasUI: true,
		ui: {
			theme: { getFgAnsi: (token) => (token === "accent" ? theme.accent : "\x1b[38;2;140;140;150m") },
			notify: (message) => notes.push(message),
			select: async () => undefined,
		},
	};
	registerCapsule(pi, store);
	return { handlers, commands, notes, ctx, theme, settings: () => settings };
}

const frame = () => new Promise((ok) => setTimeout(ok, 60));
/** What the terminal shows: escape sequences removed. */
const shown = (out) => out.replace(/\x1b\[[\d;:?]*[ -\/]*[@-~]/g, "").replace(/\x1b[\]_P^X][\s\S]*?(?:\x07|\x1b\\)/g, "");

async function renderWith(Tui, feature) {
	const term = fakeTerminal();
	const tui = new Tui(term, false);
	tui.addChild(new Text(LINE, 0, 0));
	tui.start();
	await feature.handlers.session_start({}, feature.ctx);
	term.out = "";
	tui.requestRender(true);
	await frame();
	return { tui, term };
}

for (const [name, Tui] of [
	["main screen", TuiMainScreen],
	["fullscreen", TuiAltScreen],
]) {
	test(`${name}: labels reach the terminal as capsules, with pi's column count unchanged`, async () => {
		const feature = loadFeature();
		const { tui, term } = await renderWith(Tui, feature);
		try {
			const text = shown(term.out);
			assert.ok(text.includes(` ${L}群聊${R}  ${L}后台进程${R}  ${L}compaction-model${R} 你好`), JSON.stringify(text));
			assert.ok(!text.includes("["));
			// pi's own record of the frame (lines as written) against the component's untouched output.
			const drawn = (tui.previousScreen ?? tui.previousLines)[0];
			const plain = new Text(LINE, 0, 0).render(term.columns)[0];
			assert.ok(drawn.includes(L) && !plain.includes(L));
			assert.equal(visibleWidth(drawn), visibleWidth(plain));

			// Off: the next frame has the brackets back.
			await feature.commands.capsule.handler("off", feature.ctx);
			term.out = "";
			tui.requestRender(true);
			await frame();
			assert.ok(shown(term.out).includes(" [群聊]  [后台进程]  [compaction-model] 你好"), JSON.stringify(shown(term.out)));
			assert.ok(!term.out.includes(L));
			assert.deepEqual(feature.settings().capsule, { enabled: false });
		} finally {
			await feature.handlers.session_shutdown?.({}, feature.ctx);
			tui.stop();
		}
	});
}

test("half style, and the setting comes from the store", async () => {
	const feature = loadFeature({ capsule: { style: "half" } });
	const { tui, term } = await renderWith(TuiMainScreen, feature);
	try {
		assert.ok(shown(term.out).includes("▐群聊▌  ▐后台进程▌"), JSON.stringify(shown(term.out)));
	} finally {
		await feature.handlers.session_shutdown({}, feature.ctx);
		tui.stop();
	}
});

test("a theme switch recolors labels without a color of their own on the next frame", async () => {
	const feature = loadFeature();
	const term = fakeTerminal();
	const tui = new TuiMainScreen(term, false);
	tui.addChild(new Text(" \x1b[1m[skill]\x1b[22m name", 0, 0));
	tui.start();
	try {
		await feature.handlers.session_start({}, feature.ctx);
		tui.requestRender(true);
		await frame();
		assert.ok(tui.previousLines[0].includes("48;2;180;140;250"), JSON.stringify(tui.previousLines[0]));
		feature.theme.accent = "\x1b[38;2;40;160;90m";
		tui.requestRender(true);
		await frame();
		assert.ok(tui.previousLines[0].includes("48;2;40;160;90"), JSON.stringify(tui.previousLines[0]));
	} finally {
		await feature.handlers.session_shutdown({}, feature.ctx);
		tui.stop();
	}
});

test("PI_CAPSULE=off wins over the store", async () => {
	process.env.PI_CAPSULE = "off";
	const feature = loadFeature({ capsule: { enabled: true } });
	try {
		const { tui, term } = await renderWith(TuiMainScreen, feature);
		assert.ok(shown(term.out).includes("[群聊]"));
		await feature.handlers.session_shutdown({}, feature.ctx);
		tui.stop();
	} finally {
		delete process.env.PI_CAPSULE;
	}
});

test("pi-tui is patched once across reloads, and shutdown stops the rewrite", async () => {
	const base = Object.getPrototypeOf(TuiAltScreen.prototype);
	const first = loadFeature();
	await first.handlers.session_start({}, first.ctx);
	const patched = base.applyLineResets;
	const second = loadFeature();
	await second.handlers.session_start({}, second.ctx);
	assert.equal(base.applyLineResets, patched);

	await second.handlers.session_shutdown({}, second.ctx);
	const lines = base.applyLineResets.call({}, [LINE]);
	assert.ok(lines[0].includes("[群聊]"));
});
