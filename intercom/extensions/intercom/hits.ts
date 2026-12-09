/**
 * Click regions of the chat window: where on the screen each clickable piece was drawn, so a
 * mouse click can be mapped back to what it is for. Plain node; the caller passes the width
 * function (pi-tui's visibleWidth in the window), so wide characters count as the terminal does.
 */

export interface Hit<A> {
	row: number;
	/** First column, 0-based. */
	start: number;
	/** One past the last column. */
	end: number;
	action: A;
}

/**
 * The regions of one line of segments drawn at `row`, starting at column `indent`. Whatever lies
 * past `width` (the line is cut there) is not clickable.
 */
export function lineHits<A>(
	row: number,
	indent: number,
	segments: { text: string; click?: A }[],
	width: number,
	measure: (text: string) => number,
): Hit<A>[] {
	const out: Hit<A>[] = [];
	let col = indent;
	for (const seg of segments) {
		const start = col;
		col += measure(seg.text);
		if (seg.click === undefined || start >= width) continue;
		out.push({ row, start, end: Math.min(col, width), action: seg.click });
	}
	return out;
}

export function hitAt<A>(hits: Hit<A>[], x: number, y: number): A | undefined {
	return hits.find((h) => h.row === y && x >= h.start && x < h.end)?.action;
}
