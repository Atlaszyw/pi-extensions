/**
 * Floating windows and the bar of buttons under the input box, as every extension here draws them.
 *
 * A floating window sits over the session (see FLOAT_OVERLAY) in a rounded frame: its title and
 * [Close] in the top edge, what the last click or key did, or else the keys that work now, in the
 * bottom edge. It is driven by the mouse and, while it has the keyboard, by the keys of one table
 * (keys.ts): each screen declares its keys, and the same declaration writes the hint. No key of the
 * window reaches the session under it. A window leaves when [Close] or Esc on its outermost screen
 * closes it, and steps aside (closes, with a notice) when something else in pi takes the keyboard,
 * such as a question of the session underneath. Esc in a session interrupts its running turn, so
 * the Esc presses that follow an Esc that closed a window are swallowed for a moment.
 *
 * pi hands the mouse over in fullscreen mode only; the bar under the input box says so otherwise,
 * and the windows are opened from it, so they open only in fullscreen mode.
 */

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type Focusable,
	type KeyId,
	matchesKey,
	truncateToWidth,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

import { type BodyLine, clickOf, drawRow, frame, measure, type Notice, noticeText } from "./draw.ts";
import { dispatchKey, hintText, KEY_TABLE, type KeyGroup, type KeySource } from "./keys.ts";
import { FLOAT_OVERLAY, floatRows, flow, FRAME_MIN, type Hit, type Seg } from "./layout.ts";

export type CloseHow = "key" | "click";

/** What a window gets from openFloating. */
export interface WindowDeps {
	tui: TUI;
	theme: Theme;
	keys: KeySource;
	close(how: CloseHow): void;
}

/** What a window shows now: its title, the rows inside the frame, and their click regions. */
export interface Screen<A> {
	title: string;
	body: BodyLine[];
	/** Rows from the first body row (0), columns from the first column inside the frame (0). */
	hits: Hit<A>[];
}

type Click<A> = { close: true } | { act: A };

/** Set by openFloating only: what happens when the window loses the keyboard or is disposed. */
const WIRING = Symbol("wiring");

interface Wiring {
	focusLost(): void;
	dispose(): void;
}

export abstract class FloatingWindow<A> implements Component, Focusable {
	/** Fullscreen viewport keys (PgUp, PgDn) come here instead of scrolling the session under the window. */
	readonly capturesViewportInput = true;
	protected readonly tui: TUI;
	protected readonly theme: Theme;
	/** What the last click or key did; the bottom edge shows it until the next click or key. */
	protected notice: Notice | undefined;
	// ES private fields: a subclass's own fields of the same names cannot overwrite them.
	readonly #deps: WindowDeps;
	#clicks: Hit<Click<A>>[] = [];
	#focused = false;
	/** The last render had no room for the screen, only [Close]: keys then only close the window. */
	#tiny = false;
	[WIRING]: Wiring | undefined;

	constructor(deps: WindowDeps) {
		this.#deps = deps;
		this.tui = deps.tui;
		this.theme = deps.theme;
	}

	/** What to draw inside a frame `inner` columns wide with `rows` rows. */
	protected abstract screen(inner: number, rows: number): Screen<A>;
	/** The keys that work now, in hint order (the one with back goes first anyway). */
	protected abstract keys(): KeyGroup[];
	/** A click on one of the screen's regions; `clicks` is 2 for a double click. */
	protected abstract act(action: A, clicks: number): void;
	/** The wheel, anywhere over the window. */
	protected wheel(_delta: number): void {}
	/** A key no declared action took: an input box takes it; by default nothing does. */
	protected otherKey(_data: string): void {}
	/** The notice to show; a window may add its own. */
	protected noticeNow(): Notice | undefined {
		return this.notice;
	}
	/** The window got or lost the keyboard. */
	protected onFocus(_focused: boolean): void {}

	protected close(how: CloseHow): void {
		this.#deps.close(how);
	}

	get focused(): boolean {
		return this.#focused;
	}

	set focused(value: boolean) {
		const lost = this.#focused && !value;
		this.#focused = value;
		this.onFocus(value);
		if (lost) this[WIRING]?.focusLost();
	}

	invalidate(): void {}

	render(width: number): string[] {
		const rows = floatRows(this.tui.terminal.rows > 0 ? this.tui.terminal.rows : 24);
		const room = width >= FRAME_MIN.width && rows >= FRAME_MIN.height;
		this.#tiny = !room;
		const screen: Screen<A> = room ? this.screen(width - 2, rows - 2) : { title: "", body: [], hits: [] };
		const notice = this.noticeNow();
		const bottom = notice ? noticeText(this.theme, notice) : this.theme.fg("dim", hintText(this.keys(), this.#deps.keys));
		const framed = frame(this.theme, width, rows, { title: screen.title, body: screen.body, bottom });
		const inset = framed.inset;
		this.#clicks = [
			{ ...framed.close, action: { close: true } },
			// A row the frame cuts off is not on screen: its regions would land on the bottom edge.
			...screen.hits.filter((h) => h.row < rows - 2).map((h) => ({
				row: h.row + inset,
				start: h.start + inset,
				end: Math.min(h.end + inset, width - inset),
				action: { act: h.action },
			})),
		];
		return framed.lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel" && event.wheelDelta) {
			this.notice = undefined;
			this.wheel(event.wheelDelta);
			return { handled: true };
		}
		return clickOf(this.#clicks, event, (click, e) => {
			this.notice = undefined;
			if ("close" in click) this.close("click");
			else this.act(click.act, e.clickCount ?? 1);
		});
	}

	handleInput(data: string): void {
		this.notice = undefined;
		// Too small to show anything: nothing typed may act on a screen no one can see. Esc closes.
		if (this.#tiny) {
			if (this.#deps.keys.matches(data, KEY_TABLE.back)) this.close("key");
			return;
		}
		if (!dispatchKey(data, this.keys(), this.#deps.keys)) this.otherKey(data);
		this.tui.requestRender();
	}

	dispose(): void {
		this[WIRING]?.dispose();
	}
}

export interface FloatingOptions {
	/** The notice when the window steps aside because something else in pi took the keyboard. */
	steppedAside: string;
	/** Called once when the window is gone: closed, or removed by pi (reload, a session switch). */
	onClosed?: () => void;
}

/**
 * Opens a floating window over the session and resolves when it closes. pi disposes the window
 * after it closes, and also on reload or a session switch without closing it (the promise then
 * stays pending): onClosed covers both.
 */
export function openFloating(
	ui: ExtensionUIContext,
	opts: FloatingOptions,
	build: (deps: WindowDeps) => FloatingWindow<unknown>,
): Promise<void> {
	return ui.custom<void>(
		(tui, theme, keybindings, done) => {
			let closing = false;
			let disposed = false;
			const close = (how: CloseHow) => {
				if (closing) return;
				closing = true;
				if (how === "key") guardEscape(ui);
				done(undefined);
			};
			const win = build({ tui, theme, keys: piKeySource(keybindings), close });
			win[WIRING] = {
				// Not from inside pi's focus change: closing moves the focus again.
				focusLost: () => {
					setTimeout(() => {
						if (closing) return;
						close("click");
						try {
							ui.notify(opts.steppedAside, "info");
						} catch {
							// The session is being replaced.
						}
					}, 0);
				},
				dispose: () => {
					closing = true;
					if (disposed) return;
					disposed = true;
					opts.onClosed?.();
				},
			};
			return win;
		},
		{ overlay: true, overlayOptions: { ...FLOAT_OVERLAY } },
	);
}

/**
 * How long after an Esc closed a window more Esc presses are swallowed (each one swallowed extends
 * it). Longer than the delay before a held key starts repeating (500-660 ms on Linux desktops).
 */
export const ESC_GUARD_MS = 1000;

/**
 * Swallows the Esc presses right after an Esc closed a window, so a held or repeated Esc does not
 * reach the session (where it would interrupt the running turn). Other keys pass at once.
 */
export function guardEscape(ui: Pick<ExtensionUIContext, "onTerminalInput">, now: () => number = Date.now): void {
	let until = now() + ESC_GUARD_MS;
	let timer: NodeJS.Timeout | undefined;
	let off: (() => void) | undefined;
	const stop = () => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		off?.();
		off = undefined;
	};
	const arm = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(stop, Math.max(0, until - now()));
		timer.unref?.();
	};
	off = ui.onTerminalInput((data) => {
		if (now() >= until) {
			stop();
			return undefined;
		}
		if (!matchesKey(data, "escape")) return undefined;
		until = now() + ESC_GUARD_MS;
		arm();
		return { consume: true };
	});
	arm();
}

/** pi's keybindings, as far as the windows use them. */
interface PiKeys {
	matches(data: string, keybinding: string): boolean;
	getKeys(keybinding: string): readonly string[];
}

/** Keys from pi: pi's key names through its keybindings (rebinding included), fixed keys as pi-tui reads them. */
export function piKeySource(kb: PiKeys): KeySource {
	return {
		matches: (data, b) => (b.pi ? kb.matches(data, b.pi) : b.keys.some((k) => matchesKey(data, k as KeyId))),
		keys: (b) => (b.pi ? [...kb.getKeys(b.pi)] : b.keys),
	};
}

/**
 * One row of buttons under the input box (or above it). It never takes the keyboard. In regular
 * mode, where the terminal keeps the mouse, it says what works with the mouse instead.
 */
export class ButtonBar<A> implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly opts: { segs(): Seg<A>[]; act(action: A): void; mouseOnly: string; onDispose?(): void };
	private hits: Hit<A>[] = [];

	constructor(tui: TUI, theme: Theme, opts: { segs(): Seg<A>[]; act(action: A): void; mouseOnly: string; onDispose?(): void }) {
		this.tui = tui;
		this.theme = theme;
		this.opts = opts;
	}

	invalidate(): void {}

	render(width: number): string[] {
		this.hits = [];
		// pi passes a handle that follows the renderer, so a switch of mode in /settings shows here.
		if (this.tui.mode !== "fullscreen") return [truncateToWidth(this.theme.fg("dim", ` ${this.opts.mouseOnly}`), width, "…")];
		const row = flow(this.opts.segs(), Math.max(1, width - 1), measure)[0] ?? [];
		return [truncateToWidth(` ${drawRow(this.theme, row, 0, 1, width, this.hits)}`, width, "…")];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return clickOf(this.hits, event, (action) => this.opts.act(action));
	}

	dispose(): void {
		this.opts.onDispose?.();
	}
}
