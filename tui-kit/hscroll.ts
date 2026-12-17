/**
 * Horizontal scrolling (the process panel's [◀] [▶] and ←→): how far a step moves, how far right is worth going, and a
 * line seen from an offset. Column math only, with the width and slice functions passed in
 * (pi-tui's visibleWidth and sliceByColumn in a window), so it runs without pi in tests.
 */

export interface Columns {
	/** Display width of plain text. */
	width(text: string): number;
	/** The columns [start, start + length) of plain text. */
	slice(text: string, start: number, length: number): string;
}

/** Columns ←/→ move in a view `view` columns wide: a third of it, at least 8. */
export function hStep(view: number): number {
	return Math.max(8, Math.floor(view / 3));
}

/** What a scrolled line starts with: `←+N ` (N columns cut on the left), nothing at 0. */
export function hMarker(offset: number): string {
	return offset > 0 ? `←+${offset} ` : "";
}

/** The smallest offset that shows the end of a line `longest` columns wide, its marker included; 0 if it fits. */
export function maxOffset(longest: number, view: number, cols: Columns): number {
	let o = longest - view;
	if (o <= 0) return 0;
	// The marker grows with the offset's digits: settle it.
	for (let i = 0; i < 3; i++) o = longest - view + cols.width(hMarker(o));
	return o;
}

/** `text` seen from column `offset` in a view `view` columns wide: the marker, then what fits after it. */
export function hWindow(text: string, offset: number, view: number, cols: Columns): string {
	const marker = hMarker(offset);
	return marker + cols.slice(text, offset, Math.max(0, view - cols.width(marker)));
}
