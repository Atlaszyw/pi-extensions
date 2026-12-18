import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	truncateToWidth,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

import { clickOf, drawRow, measure } from "./draw.ts";
import { flow, type Hit, type Seg } from "./layout.ts";

export type DockSide = "left" | "right";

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
	left?: DockEntry;
	right?: DockEntry;
}

type DockAction = { side: DockSide; action: unknown };

const STATE = Symbol.for("pi-tui-kit.dock");
const WIDGET_KEY = "tui-kit-dock";

function stateOf(): DockState {
	const g = globalThis as unknown as Record<symbol, DockState | undefined>;
	let state = g[STATE];
	if (!state) {
		state = { mounted: false };
		g[STATE] = state;
	}
	return state;
}

function rowSegs(segs: Seg<DockAction>[]): Seg<DockAction>[] {
	const out: Seg<DockAction>[] = [];
	segs.forEach((seg, i) => {
		if (i > 0) out.push({ text: "  " });
		out.push(seg);
	});
	return out;
}

function widthOf(segs: readonly Seg<DockAction>[]): number {
	return segs.reduce((n, s) => n + measure(s.text), 0);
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
		const left = this.state.left?.item;
		const right = this.state.right?.item;
		if (this.tui.mode !== "fullscreen") {
			const notes = [left?.mouseOnly, right?.mouseOnly].filter((n): n is string => typeof n === "string" && n.length > 0);
			if (notes.length === 0) return [];
			return [truncateToWidth(this.theme.fg("dim", ` ${notes.join(" · ")}`), width, "…")];
		}
		const leftSegs = left ? tag(left.segs(), "left") : [];
		const rightSegs = right ? tag(right.segs(), "right") : [];
		if (leftSegs.length === 0 && rightSegs.length === 0) return [];
		const inner = Math.max(1, width - 2);
		const leftRow = rowSegs(leftSegs);
		const rightRow = rowSegs(rightSegs);
		const lw = widthOf(leftRow);
		const rw = widthOf(rightRow);

		if (leftSegs.length > 0 && rightSegs.length > 0 && lw + 2 + rw <= inner) {
			const rightCol = width - 1 - rw;
			const leftText = drawRow(this.theme, leftRow, 0, 1, rightCol, this.hits);
			const rightText = drawRow(this.theme, rightRow, 0, rightCol, width, this.hits);
			const gap = Math.max(2, rightCol - (1 + lw));
			return [truncateToWidth(` ${leftText}${" ".repeat(gap)}${rightText} `, width, "…")];
		}
		if (rightSegs.length === 0 && lw <= inner) {
			return [truncateToWidth(` ${drawRow(this.theme, leftRow, 0, 1, width, this.hits)}`, width, "…")];
		}
		if (leftSegs.length === 0 && rw <= inner) {
			const rightCol = width - 1 - rw;
			const rightText = drawRow(this.theme, rightRow, 0, rightCol, width, this.hits);
			return [truncateToWidth(`${" ".repeat(Math.max(0, rightCol))}${rightText} `, width, "…")];
		}
		const rows = flow([...leftSegs, ...rightSegs], inner, measure);
		return rows.map((row, i) => truncateToWidth(` ${drawRow(this.theme, row, i, 1, width, this.hits)}`, width, "…"));
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return clickOf(this.hits, event, (hit) => {
			const item = this.state[hit.side]?.item;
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
	const any = !!(state.left || state.right);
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
			const existing = state[side];
			if (item === undefined) {
				if (existing?.owner !== owner) return;
				delete state[side];
			} else {
				state.ui = ui;
				state[side] = { item: item as DockItem<any>, owner };
			}
			sync(state);
		},
	};
}
