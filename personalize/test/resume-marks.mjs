/**
 * The /resume window marks against pi's real SessionSelectorComponent: a session open in another
 * pi gets a dot, the header counts it, Enter on it keeps the window open and says where it runs,
 * and installing twice (a /reload) wraps pi's method once.
 *
 * pi is taken from its managed install (<agentDir>/install/releases/<current-version>), or from
 * PI_PACKAGES_DIR (a directory holding @earendil-works/pi-coding-agent and pi-tui).
 *
 * Run: node test/resume-marks.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

function packagesDir() {
	if (process.env.PI_PACKAGES_DIR) return process.env.PI_PACKAGES_DIR;
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	const version = readFileSync(join(agentDir, "install", "current-version"), "utf8").trim();
	return join(agentDir, "install", "releases", version, "node_modules");
}

const entries = {
	"@earendil-works/pi-coding-agent": join(packagesDir(), "@earendil-works", "pi-coding-agent", "dist", "index.js"),
	"@earendil-works/pi-tui": join(packagesDir(), "@earendil-works", "pi-tui", "dist", "index.js"),
};
for (const file of Object.values(entries)) assert.ok(existsSync(file), `${file} not found; set PI_PACKAGES_DIR`);
const map = Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, pathToFileURL(v).href]));
registerHooks({
	resolve: (spec, ctx, next) => (map[spec] ? { url: map[spec], shortCircuit: true } : next(spec, ctx)),
});

const { SessionSelectorComponent, initTheme } = await import("@earendil-works/pi-coding-agent");
// Only a type in pi's entry point; the window needs the app's bindings, as pi's own --resume picker sets them.
const { KeybindingsManager } = await import(
	pathToFileURL(join(packagesDir(), "@earendil-works", "pi-coding-agent", "dist", "core", "keybindings.js")).href
);
const { setKeybindings } = await import("@earendil-works/pi-tui");
const { installResumeMarks } = await import("../extensions/personalize/resume-marks.ts");

initTheme("dark");
const keybindings = KeybindingsManager.create();
setKeybindings(keybindings);

const ENTER = "\r";
const DOWN = "\x1b[B";
const strip = (s) => s.replace(/\x1b\[[0-9;:]*m/g, "");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const dir = mkdtempSync(join(tmpdir(), "resume-marks-"));
const pathA = join(dir, "a.jsonl");
const pathB = join(dir, "b.jsonl");
writeFileSync(pathA, "");
writeFileSync(pathB, "");

function info(path, firstMessage, minutesAgo) {
	const when = new Date(Date.now() - minutesAgo * 60_000);
	return { path, id: firstMessage, cwd: dir, created: when, modified: when, messageCount: 3, firstMessage, allMessagesText: firstMessage };
}
const sessions = [info(pathA, "alpha", 1), info(pathB, "beta", 5)];

const running = [
	{ v: 1, host: "node07", pid: 42, sessionFile: pathA, cwd: "/w", startedAt: "2026-12-13T00:00:00.000Z", beat: 3 },
];
const source = { scan: async () => running, selfHost: "here", mark: (s) => s, muted: (s) => s };

/** A selector over the two sessions; resolves once the list and the scan have both arrived. */
async function open() {
	const selected = [];
	const selector = new SessionSelectorComponent(
		async () => sessions,
		async () => sessions,
		(path) => selected.push(path),
		() => {},
		() => {},
		() => {},
		{ keybindings, showRenameHint: false },
	);
	const view = () => strip(selector.render(100).join("\n"));
	for (let i = 0; i < 40 && !view().includes("beta"); i++) await sleep(10);
	await sleep(20); // the scan settles after the list
	return { selector, selected, view };
}

const lineWith = (view, word) => view.split("\n").find((l) => l.includes(word)) ?? "";

test("a running session gets a dot, the header counts it", async () => {
	assert.equal(installResumeMarks(SessionSelectorComponent, source), true);
	const { view } = await open();
	const v = view();
	assert.match(lineWith(v, "alpha"), /● alpha/);
	assert.doesNotMatch(lineWith(v, "beta"), /●/);
	assert.ok(v.includes("● open in another pi (1); resuming is blocked"), v);
});

test("enter on a running session keeps the window and says where", async () => {
	installResumeMarks(SessionSelectorComponent, source);
	const { selector, selected, view } = await open();
	selector.handleInput(ENTER);
	assert.deepEqual(selected, []);
	assert.ok(view().includes("Not resumed: this session is open in another pi: pid 42 on node07"), view());
	selector.handleInput(DOWN);
	selector.handleInput(ENTER);
	assert.deepEqual(selected, [pathB]);
});

test("installing twice wraps once", async () => {
	installResumeMarks(SessionSelectorComponent, source);
	const wrapped = SessionSelectorComponent.prototype.buildBaseLayout;
	installResumeMarks(SessionSelectorComponent, source);
	assert.equal(SessionSelectorComponent.prototype.buildBaseLayout, wrapped);
	const { view } = await open();
	assert.equal(lineWith(view(), "alpha").split("●").length - 1, 1);
});

test("no source, no marks", async () => {
	installResumeMarks(SessionSelectorComponent, undefined);
	const { selector, selected, view } = await open();
	assert.doesNotMatch(view(), /●|open in another pi/);
	selector.handleInput(ENTER);
	assert.deepEqual(selected, [pathA]);
});

test("a /reload hands the window to the newest code", async () => {
	// A second module instance, as jiti loads one on every /reload; its header text is changed.
	const src = join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "personalize");
	const copy = mkdtempSync(join(tmpdir(), "resume-marks-v2-"));
	writeFileSync(join(copy, "open-registry.ts"), readFileSync(join(src, "open-registry.ts")));
	const code = readFileSync(join(src, "resume-marks.ts"), "utf8");
	assert.equal(code.split("resuming is blocked").length, 2, "the header text occurs once");
	writeFileSync(join(copy, "resume-marks.ts"), code.replace("resuming is blocked", "resuming is blocked v2"));
	const v2 = await import(pathToFileURL(join(copy, "resume-marks.ts")).href);

	installResumeMarks(SessionSelectorComponent, source);
	v2.installResumeMarks(SessionSelectorComponent, source);
	const { view } = await open();
	assert.ok(view().includes("resuming is blocked v2"), view());
	assert.equal(lineWith(view(), "alpha").split("●").length - 1, 1);
});
