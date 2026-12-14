/**
 * The /resume window shows which sessions are open in another pi, and does not resume them.
 *
 * pi exports the window (SessionSelectorComponent) but offers no hook into it, so this wraps the
 * method every window calls while it is built, buildBaseLayout, and changes that one window:
 *
 *   - its list's row prefix gets a dot for a session open elsewhere,
 *   - its header gets a line saying how many there are,
 *   - its list's onSelect refuses such a session and says where it runs; the window stays open.
 *
 * The wrapper is installed once per process and kept across /reload; what it does to a window
 * (attach) and the MarkSource come from the newest install, so a /reload hands windows to new code.
 * Without the internals it expects (another pi version) a window is left as pi built it.
 * The scan runs when a window opens and again on a later frame once its result is 3 s old.
 */
import { truncateToWidth } from "@earendil-works/pi-tui";

import { describeWhere, type OpenEntry, sessionKey } from "./open-registry.ts";

export interface MarkSource {
	/** Sessions open in other running pi; undefined when that could not be found out. */
	scan(): Promise<OpenEntry[] | undefined>;
	selfHost: string;
	/** Colors the dot. */
	mark(text: string): string;
	muted(text: string): string;
}

const HOOK = Symbol.for("pi-personalize.resume-marks");
const ATTACHED = Symbol.for("pi-personalize.resume-marks.attached");
const STALE_MS = 3000;

type Method = (this: unknown, ...args: unknown[]) => unknown;

interface Hook {
	original: Method;
	source?: MarkSource;
	attach?: (selector: SelectorLike, source: MarkSource) => void;
}

/** The parts of pi's window this relies on; all checked before use. */
interface ListLike {
	buildTreePrefix?: (node: { session?: { path?: unknown } }) => string;
	allSessions?: unknown;
	onSelect?: (path: string) => void;
}
interface HeaderLike {
	render?: (width: number) => string[];
	setStatusMessage?: (msg: { type: "error" | "info"; message: string }, autoHideMs?: number) => void;
}
interface SelectorLike {
	sessionList?: ListLike;
	header?: HeaderLike;
	requestRender?: () => void;
	[ATTACHED]?: true;
}

export function installResumeMarks(Selector: { prototype: object }, source: MarkSource | undefined): boolean {
	const g = globalThis as unknown as Record<symbol, Hook | undefined>;
	let hook = g[HOOK];
	if (!hook) {
		const proto = Selector.prototype as { buildBaseLayout?: unknown };
		const original = proto.buildBaseLayout;
		if (typeof original !== "function") return false;
		const created: Hook = { original: original as Method };
		proto.buildBaseLayout = function (this: SelectorLike, ...args: unknown[]) {
			const h = g[HOOK] ?? created;
			const out = h.original.apply(this, args);
			if (h.source && h.attach && !this[ATTACHED]) {
				try {
					h.attach(this, h.source);
				} catch (err) {
					console.error(`[open-sessions] /resume marks left out: ${(err as Error).stack ?? err}`);
				}
			}
			return out;
		};
		g[HOOK] = hook = created;
	}
	hook.source = source;
	hook.attach = attach;
	return true;
}

function attach(selector: SelectorLike, source: MarkSource) {
	const list = selector.sessionList;
	const header = selector.header;
	if (!list || !header) return;
	const prefix = list.buildTreePrefix;
	const headerRender = header.render;
	if (typeof prefix !== "function" || typeof headerRender !== "function") return;
	selector[ATTACHED] = true;

	const keys = new Map<string, string>();
	const keyOf = (path: string) => {
		let key = keys.get(path);
		if (key === undefined) keys.set(path, (key = sessionKey(path)));
		return key;
	};
	let running = new Map<string, OpenEntry>();
	let scannedAt = 0;
	let pending = false;
	const runningAt = (path: unknown) => (typeof path === "string" && running.size > 0 ? running.get(keyOf(path)) : undefined);
	const rerender = () => selector.requestRender?.();

	const refresh = () => {
		if (pending) return;
		pending = true;
		source.scan().then(
			(found) => {
				if (found) running = new Map(found.map((e) => [keyOf(e.sessionFile), e]));
				scannedAt = Date.now();
				pending = false;
				rerender();
			},
			() => {
				scannedAt = Date.now();
				pending = false;
			},
		);
	};

	list.buildTreePrefix = function (node) {
		const text = prefix.call(this, node);
		if (Date.now() - scannedAt > STALE_MS) refresh();
		return runningAt(node?.session?.path) ? text + source.mark("● ") : text;
	};

	header.render = function (width: number) {
		const lines = headerRender.call(this, width);
		if (running.size === 0) return lines;
		const all = list.allSessions;
		const n = Array.isArray(all)
			? all.filter((s) => runningAt((s as { path?: unknown } | undefined)?.path)).length
			: running.size;
		if (n > 0 && lines.length > 0) {
			lines.splice(1, 0, truncateToWidth(source.mark("●") + source.muted(` open in another pi (${n}); resuming is blocked`), width));
		}
		return lines;
	};

	// pi assigns onSelect after building the layout, so take it through a setter.
	let chosen = list.onSelect;
	const guarded = (path: string) => {
		const entry = runningAt(path);
		if (!entry) return chosen?.(path);
		header.setStatusMessage?.(
			{ type: "error", message: `Not resumed: this session is open in another pi: ${describeWhere(entry, source.selfHost)}` },
			4000,
		);
		rerender();
	};
	Object.defineProperty(list, "onSelect", {
		configurable: true,
		enumerable: true,
		get: () => guarded,
		set: (fn: ((path: string) => void) | undefined) => {
			chosen = fn;
		},
	});

	refresh();
}
