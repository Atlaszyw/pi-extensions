/**
 * The layout layer of the pi extensions' windows, shared by every extension in this folder: a row
 * is made of segments, each with its text, a style and maybe what a click on it does; rows of
 * segments wrap between segments, and where each clickable segment was drawn is kept so a mouse
 * click can be mapped back to it. Plain node: the width function is passed in (pi-tui's
 * visibleWidth in the windows), so wide characters count as the terminal does, and this runs
 * without pi in tests. Colours are style names here; draw.ts turns them into the theme's.
 */

/** How a segment is drawn, by name; draw.ts maps each to the theme's colours. */
export type SegStyle =
	| "plain"
	| "dim"
	| "muted"
	| "accent"
	| "warning"
	| "error"
	| "success"
	/** A clickable [button]. */
	| "button"
	/** A button whose action cannot be undone, such as stopping a process. */
	| "buttonWarn"
	/** What is chosen or current: a chosen radio button, the tab on screen. */
	| "strong"
	/** Wants attention: a tab with unread news. */
	| "alert";

/** A piece of a row: its text (measured for its columns), how to draw it, and what a click on it does. */
export interface Seg<A> {
	text: string;
	style?: SegStyle | ((text: string) => string);
	click?: A;
}

/** Where a clickable segment was drawn. */
export interface Hit<A> {
	row: number;
	/** First column, 0-based. */
	start: number;
	/** One past the last column. */
	end: number;
	action: A;
}

/** Display columns of plain text. */
export type Measure = (text: string) => number;

export function hitAt<A>(hits: readonly Hit<A>[], x: number, y: number): A | undefined {
	return hits.find((h) => h.row === y && x >= h.start && x < h.end)?.action;
}

/**
 * Segments laid out on rows of `width` columns, `gap` spaces apart, wrapped between segments.
 * Nothing is cut, so everything stays clickable: a segment wider than a row gets a row of its own.
 */
export function flow<A>(items: Seg<A>[], width: number, measure: Measure, gap = 2): Seg<A>[][] {
	const rows: Seg<A>[][] = [];
	let row: Seg<A>[] = [];
	let used = 0;
	for (const item of items) {
		const w = measure(item.text);
		if (row.length > 0 && used + gap + w > width) {
			rows.push(row);
			row = [];
			used = 0;
		}
		if (row.length > 0) {
			row.push({ text: " ".repeat(gap) });
			used += gap;
		}
		row.push(item);
		used += w;
	}
	if (row.length > 0) rows.push(row);
	return rows;
}

/**
 * The click regions of one row of segments drawn at `row` from column `col`. Whatever lies past
 * column `limit` (the row is cut there) is not clickable.
 */
export function place<A>(segs: Seg<A>[], row: number, col: number, limit: number, measure: Measure): Hit<A>[] {
	const out: Hit<A>[] = [];
	let at = col;
	for (const seg of segs) {
		const start = at;
		at += measure(seg.text);
		if (seg.click === undefined || start >= limit) continue;
		out.push({ row, start, end: Math.min(at, limit), action: seg.click });
	}
	return out;
}

export function button<A>(text: string, click: A, warn = false): Seg<A> {
	return { text: `[${text}]`, style: warn ? "buttonWarn" : "button", click };
}

/** One choice of several, `(•) label` when chosen. */
export function radio<A>(text: string, chosen: boolean, click: A): Seg<A> {
	return { text: `${chosen ? "(•)" : "( )"} ${text}`, style: chosen ? "strong" : "muted", click };
}

/** A tab in a tab row: the one on screen, one with unread news, or another. */
export function tab<A>(text: string, state: "current" | "unread" | "other", click: A): Seg<A> {
	return { text, style: state === "current" ? "strong" : state === "unread" ? "alert" : "muted", click };
}

/** Text that is not clickable. */
export function label<A = never>(text: string, style: SegStyle = "dim"): Seg<A> {
	return { text, style };
}

/** Share of the terminal's height a floating window takes. */
const FLOAT_HEIGHT = 0.85;

/**
 * Floating windows sit over the session: centred, 90% of the width, 85% of the height, a free row
 * and column around them, so the session shows at the edges.
 */
export const FLOAT_OVERLAY = { anchor: "center", width: "90%", maxHeight: "85%", margin: 1 } as const;

/**
 * Rows a floating window gets: all pi allows the overlay (it cuts off whatever is past that), so the
 * window keeps its size whatever it shows.
 */
export function floatRows(terminalRows: number): number {
	return Math.max(1, Math.min(Math.floor(terminalRows * FLOAT_HEIGHT), terminalRows - 2 * FLOAT_OVERLAY.margin));
}

/** Smaller than this, a window draws no frame: only its [Close]. */
export const FRAME_MIN = { width: 30, height: 8 } as const;
