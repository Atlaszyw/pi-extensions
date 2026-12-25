import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	truncateToWidth,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

import { clickOf, drawRow } from "./draw.ts";
import type { Hit, Seg } from "./layout.ts";

export type DockSide = "left" | "right" | (string & {});

export interface DockItem<A = unknown> {
	segs(): Seg<A>[];
	act(action: A): void;
	mouseOnly: string;
}

export interface DockHandle<A = unknown> {
	set(item: DockItem<A> | undefined): void;
}

interface DockEntry {
	item: DockItem<any>;
	owner: object;
}

interface DockState {
	ui?: ExtensionUIContext;
	tui?: TUI;
	widget?: Component;
	mounted: boolean;
	slots: Map<string, DockEntry>;
}

type DockAction = { side: DockSide; action: unknown };

const STATE = Symbol.for("pi-tui-kit.dock");
const WIDGET_KEY = "tui-kit-dock";

function stateOf(): DockState {
	const g = globalThis as unknown as Record<symbol, DockState | undefined>;
	let state = g[STATE];
	if (!state) {
		state = { mounted: false, slots: new Map() };
		g[STATE] = state;
	}
	if (!state.slots) state.slots = new Map();
	return state;
}

function orderedEntries(state: DockState): [string, DockEntry][] {
	const out: [string, DockEntry][] = [];
	const left = state.slots.get("left");
	if (left) out.push(["left", left]);
	const right = state.slots.get("right");
	if (right) out.push(["right", right]);
	for (const [key, entry] of state.slots) {
		if (key !== "left" && key !== "right") out.push([key, entry]);
	}
	return out;
}

function rowSegs(segs: Seg<DockAction>[]): Seg<DockAction>[] {
	const out: Seg<DockAction>[] = [];
	segs.forEach((seg, i) => {
		if (i > 0) out.push({ text: "  " });
		out.push(seg);
	});
	return out;
}

function tag(segs: Seg<unknown>[], side: DockSide): Seg<DockAction>[] {
	return segs.map((seg) => (seg.click === undefined ? { ...seg } : { ...seg, click: { side, action: seg.click } }));
}

class DockWidget implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly state: DockState;
	private hits: Hit<DockAction>[] = [];

	constructor(tui: TUI, theme: Theme, state: DockState) {
		this.tui = tui;
		this.theme = theme;
		this.state = state;
	}

	invalidate(): void {}

	render(width: number): string[] {
		this.hits = [];
		const entries = orderedEntries(this.state);
		if (this.tui.mode !== "fullscreen") {
			const notes = entries
				.map(([, entry]) => entry.item.mouseOnly)
				.filter((n): n is string => typeof n === "string" && n.length > 0);
			if (notes.length === 0) return [];
			return [truncateToWidth(this.theme.fg("dim", ` ${notes.join(" · ")}`), width, "…")];
		}
		const allSegs: Seg<DockAction>[] = [];
		for (const [side, entry] of entries) {
			allSegs.push(...tag(entry.item.segs(), side));
		}
		if (allSegs.length === 0) return [];
		const row = rowSegs(allSegs);
		return [truncateToWidth(` ${drawRow(this.theme, row, 0, 1, width, this.hits)}`, width, "…")];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return clickOf(this.hits, event, (hit) => {
			const item = this.state.slots.get(hit.side)?.item;
			item?.act(hit.action);
		});
	}

	dispose(): void {
		if (this.state.widget === this) {
			this.state.widget = undefined;
			this.state.tui = undefined;
			this.state.mounted = false;
		}
	}
}

function sync(state: DockState): void {
	const ui = state.ui;
	const any = state.slots.size > 0;
	if (!any) {
		if (state.mounted) {
			state.mounted = false;
			state.widget = undefined;
			state.tui = undefined;
			ui?.setWidget(WIDGET_KEY, undefined);
		}
		return;
	}
	if (!ui) return;
	if (!state.mounted) {
		state.mounted = true;
		ui.setWidget(
			WIDGET_KEY,
			(tui, theme) => {
				const widget = new DockWidget(tui, theme, state);
				state.tui = tui;
				state.widget = widget;
				return widget;
			},
			{ placement: "belowEditor" },
		);
	} else {
		state.tui?.requestRender();
	}
}

export function dock<A = unknown>(ui: ExtensionUIContext, side: DockSide): DockHandle<A> {
	const state = stateOf();
	const owner = {};
	return {
		set(item) {
			const existing = state.slots.get(side);
			if (item === undefined) {
				if (existing?.owner !== owner) return;
				state.slots.delete(side);
			} else {
				state.ui = ui;
				state.slots.set(side, { item: item as DockItem<any>, owner });
			}
			sync(state);
		},
	};
}
