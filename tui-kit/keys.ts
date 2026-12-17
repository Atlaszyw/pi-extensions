/**
 * The keys of the floating windows, one table for every window of every extension here. A window
 * declares, for the screen it shows now, which actions work and what each does (KeyGroup); the
 * same declaration matches the keys and writes the hint in the window's bottom edge, so the hint
 * never lists a key that does nothing. Plain node: the keys come from a KeySource (pi's
 * keybindings in the windows, see window.ts), so this runs without pi in tests.
 *
 * Where pi has a key name that fits, the action uses it, so a key the user rebound in pi works
 * here too. Esc is fixed: pi's "tui.select.cancel" also holds Ctrl+C, and Ctrl+C must stay bound
 * to nothing in a window (pressed twice in the session under it, it would end the session).
 * Nothing here uses a key zellij takes for itself (Ctrl+G, P, T, N, S, O, H, Q, Alt combinations).
 */

export type KeyAction =
	| "back"
	| "up"
	| "down"
	| "pageUp"
	| "pageDown"
	| "top"
	| "bottom"
	| "confirm"
	| "nextTab"
	| "prevTab"
	| "left"
	| "right";

/** A pi key name when one fits; otherwise the keys themselves (pi-tui key ids), also shown when pi has none. */
export interface Binding {
	pi?: string;
	keys: string[];
}

/** Every action's keys. The order here is the order of a group's keys in the hint. */
export const KEY_TABLE: Readonly<Record<KeyAction, Binding>> = {
	back: { keys: ["escape"] },
	up: { pi: "tui.select.up", keys: ["up"] },
	down: { pi: "tui.select.down", keys: ["down"] },
	pageUp: { pi: "tui.select.pageUp", keys: ["pageUp"] },
	pageDown: { pi: "tui.select.pageDown", keys: ["pageDown"] },
	top: { pi: "tui.altScreen.top", keys: ["ctrl+home"] },
	bottom: { pi: "tui.altScreen.bottom", keys: ["ctrl+end"] },
	confirm: { pi: "tui.select.confirm", keys: ["enter"] },
	nextTab: { pi: "tui.input.tab", keys: ["tab"] },
	prevTab: { keys: ["shift+tab"] },
	left: { keys: ["left"] },
	right: { keys: ["right"] },
};

const ORDER = Object.keys(KEY_TABLE) as KeyAction[];

/** An input box's own keys, for the hint only: the box handles them. */
export const INPUT_SUBMIT: Binding = { pi: "tui.input.submit", keys: ["enter"] };
export const INPUT_NEWLINE: Binding = { pi: "tui.input.newLine", keys: ["shift+enter"] };

/** Where keys come from: matching what the terminal sent, and the keys to show. */
export interface KeySource {
	matches(data: string, binding: Binding): boolean;
	keys(binding: Binding): string[];
}

/**
 * One entry of a screen's keys: the actions that work now, under one label in the hint
 * ("↑↓ select"), or a hint-only entry for a key an input box handles itself ("Enter send").
 */
export interface KeyGroup {
	label: string;
	on?: Partial<Record<KeyAction, () => void>>;
	hint?: Binding;
}

function actionsOf(group: KeyGroup): KeyAction[] {
	const on = group.on;
	return on ? ORDER.filter((a) => on[a] !== undefined) : [];
}

/** Runs the first declared action `data` is a key of; false when none is (the key is not the window's). */
export function dispatchKey(data: string, groups: readonly KeyGroup[], src: KeySource): boolean {
	for (const group of groups) {
		for (const action of actionsOf(group)) {
			if (!src.matches(data, KEY_TABLE[action])) continue;
			group.on?.[action]?.();
			return true;
		}
	}
	return false;
}

/** The bottom edge's hint: "Esc close · ↑↓ select · …", the group with back first. */
export function hintText(groups: readonly KeyGroup[], src: KeySource): string {
	const backFirst = [...groups.filter((g) => g.on?.back), ...groups.filter((g) => !g.on?.back)];
	const items: string[] = [];
	for (const group of backFirst) {
		const keys = group.hint ? [src.keys(group.hint)[0]] : actionsOf(group).map((a) => src.keys(KEY_TABLE[a])[0]);
		const shown = keysLabel(keys.filter((k): k is string => k !== undefined));
		if (shown) items.push(`${shown} ${group.label}`);
	}
	return items.join(" · ");
}

const NAMES: Record<string, string> = {
	escape: "Esc",
	pageUp: "PgUp",
	pageDown: "PgDn",
	up: "↑",
	down: "↓",
	left: "←",
	right: "→",
};

/** How a pi-tui key id reads: "escape" → "Esc", "ctrl+home" → "Ctrl+Home", "up" → "↑". */
export function keyLabel(key: string): string {
	return key
		.split("+")
		.map((part) => NAMES[part] ?? `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
		.join("+");
}

const ARROWS = new Set(["up", "down", "left", "right"]);

/** Several keys of one entry: arrows side by side ("↑↓"), a shared modifier once ("Ctrl+Home/End"), else "/". */
export function keysLabel(keys: string[]): string {
	if (keys.length === 0) return "";
	if (keys.every((k) => ARROWS.has(k))) return keys.map(keyLabel).join("");
	const mod = keys[0].includes("+") ? keys[0].slice(0, keys[0].lastIndexOf("+") + 1) : "";
	if (keys.length > 1 && mod && keys.every((k) => k.startsWith(mod) && !k.slice(mod.length).includes("+"))) {
		return `${keyLabel(keys[0])}${keys.slice(1).map((k) => `/${keyLabel(k.slice(mod.length))}`).join("")}`;
	}
	return keys.map(keyLabel).join("/");
}
