/**
 * Drawing with pi's theme: segment styles in the theme's colours, the rounded frame every floating
 * window has (its title and [Close] in the top edge, a notice or the key hint in the bottom edge),
 * text from other processes made safe to print, and the mouse handling shared by every clickable
 * thing (a press on a region is claimed, so pi turns the release into a click there instead of
 * starting a text selection).
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";

import { FRAME_MIN, type Hit, type Measure, place, type Seg } from "./layout.ts";

/** Display columns as the terminal counts them. */
export const measure: Measure = visibleWidth;

/** `text` in a segment style's colours. */
export function paint(theme: Theme, style: Seg<unknown>["style"], text: string): string {
	if (style === undefined || style === "plain") return text;
	if (typeof style === "function") return style(text);
	switch (style) {
		case "button":
			return theme.fg("accent", text);
		case "buttonWarn":
			return theme.fg("warning", text);
		case "strong":
			return theme.bold(theme.fg("accent", text));
		case "alert":
			return theme.bold(theme.fg("warning", text));
		default:
			return theme.fg(style, text);
	}
}

/** One row of segments drawn from column `col`; their click regions (cut at column `limit`) go into `hits`. */
export function drawRow<A>(theme: Theme, segs: Seg<A>[], row: number, col: number, limit: number, hits: Hit<A>[]): string {
	hits.push(...place(segs, row, col, limit, measure));
	return segs.map((s) => paint(theme, s.style, s.text)).join("");
}

/** What the last click or key did, shown in the bottom edge until the next one. */
export interface Notice {
	text: string;
	tone: "info" | "problem";
}

export function noticeText(theme: Theme, notice: Notice): string {
	return theme.fg(notice.tone === "problem" ? "warning" : "accent", notice.text);
}

/** A row inside a frame: text, or a rule across it (`├─ caption ──┤`). */
export type BodyLine = string | { rule: string };

export interface Framed {
	lines: string[];
	/** Columns and rows the frame takes on the left and the top: where the body starts. */
	inset: 0 | 1;
	close: Hit<"close">;
}

const CLOSE = "[Close]";

/**
 * A window `width` × `height`: `╭─ title ── [Close] ─╮`, the body between `│ │` (cut or padded to
 * the inside, rules as `├─ … ─┤`), and `╰─ bottom ──╯`. Smaller than FRAME_MIN, only [Close] is
 * drawn: the way out is always there.
 */
export function frame(theme: Theme, width: number, height: number, part: { title: string; body: BodyLine[]; bottom: string }): Framed {
	const closeWidth = measure(CLOSE);
	if (width < FRAME_MIN.width || height < FRAME_MIN.height) {
		return {
			lines: [truncateToWidth(theme.fg("accent", CLOSE), width, "")],
			inset: 0,
			close: { row: 0, start: 0, end: Math.min(closeWidth, width), action: "close" },
		};
	}
	const inner = width - 2;
	const edge = (text: string) => theme.fg("border", text);
	const title = truncateToWidth(part.title, Math.max(0, width - closeWidth - 9), "…");
	const fill = Math.max(1, width - 3 - measure(title) - 1 - 1 - closeWidth - 3);
	const start = 3 + measure(title) + 1 + fill + 1;
	const top = `${edge("╭─ ")}${title}${edge(` ${"─".repeat(fill)} `)}${theme.fg("accent", CLOSE)}${edge(" ─╮")}`;

	const rule = (left: string, text: string, right: string) => {
		const fit = text ? truncateToWidth(text, Math.max(0, inner - 3), "…") : "";
		const head = fit ? `${edge("─ ")}${fit}${edge(" ")}` : "";
		return `${edge(left)}${head}${edge("─".repeat(Math.max(0, inner - measure(head))))}${edge(right)}`;
	};
	const side = (line: string) => {
		const cut = measure(line) > inner ? truncateToWidth(line, inner, "…") : line;
		return `${edge("│")}${cut}${" ".repeat(Math.max(0, inner - measure(cut)))}${edge("│")}`;
	};

	const rows = height - 2;
	const body = part.body.slice(0, rows).map((line) => (typeof line === "string" ? side(line) : rule("├", line.rule, "┤")));
	while (body.length < rows) body.push(side(""));
	return {
		lines: [top, ...body, rule("╰", part.bottom, "╯")],
		inset: 1,
		close: { row: 0, start, end: start + closeWidth, action: "close" },
	};
}

/** Text written by other processes: no escape sequences or control characters reach the terminal. */
export function clean(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => cleanLabel(line))
		.join("\n");
}

/** One line of text written by other processes, made safe to print. */
export function cleanLabel(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text));
}

/**
 * The left button over the regions in `hits`: a press is claimed (so pi turns the release into a
 * click here instead of starting a text selection), a click acts. Anything else is not ours.
 */
export function clickOf<A>(
	hits: readonly Hit<A>[],
	event: TuiMouseEvent,
	act: (action: A, event: TuiMouseEvent) => void,
): TuiMouseEventResult | undefined {
	if (event.button !== "left") return undefined;
	const hit = hits.find((h) => h.row === event.y && event.x >= h.start && event.x < h.end);
	if (hit === undefined) return undefined;
	if (event.type === "press") return { handled: true, render: false };
	if (event.type !== "click") return undefined;
	act(hit.action, event);
	return { handled: true };
}
