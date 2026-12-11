/**
 * Draw bracket labels — `[群聊]`, `[skill]`, `[compaction-model] …` — as capsules, in finished
 * terminal lines. Pure: no pi imports, so it can be unit-tested with plain `node --test`.
 *
 * The rewrite keeps every column where it was: `[` becomes the capsule's left cap, `]` its right
 * cap, and the label stays in between on the capsule's color. Mouse hit regions that extensions
 * computed from the bracketed text therefore still line up.
 *
 * Which brackets count as a label (all must hold):
 *   - the `[` starts a styled run: it has a color, bold or faint of its own, and since the last
 *     SGR change (or the line start) only spaces came before it, or one word and a colon, as in
 *     pi's "Error: [ext] …" and "Warning: [ext] …". Brackets inside running text and in
 *     uncolored code (`a[i]`, `logic [7:0]`) are left alone;
 *   - the label is 1..maxWidth columns, has no brackets, does not start or end with a space, is
 *     not a checkbox (`[x]`), not just numbers and ranges (`[3]`, `[7:0]`), and has none of
 *     " ' ` = ; { } < > $ \ in it;
 *   - before the `[` is the line start, a space, a box-drawing or punctuation character (not a
 *     letter or digit); after the `]` is the line end, a space or punctuation, but not `(` or `[`
 *     (markdown links).
 * Reverse-video and hidden text (a selection, a search match) is never rewritten.
 */
import type { CapsuleStyle } from "./settings.ts";

export interface CapsuleOptions {
	style: CapsuleStyle;
	/** SGR foreground parameters ("35", "38;5;141", "38;2;r;g;b") for bold labels without a color. */
	accent: string;
	/** Same, for faint labels without a color. */
	muted: string;
	/** Longest label, in columns. Default 32. */
	maxWidth?: number;
}

// ---------------------------------------------------------------- tokens

type Token = { esc: string; sgr?: string } | { ch: string; width: number };

const isEsc = (t: Token): t is { esc: string; sgr?: string } => "esc" in t;

/** Rough terminal width of one code point: enough to bound a label's length. */
function cpWidth(cp: number): number {
	if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
	if (cp >= 0x300 && cp <= 0x36f) return 0; // combining marks
	if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0; // ZWJ, variation selectors
	if (
		(cp >= 0x1100 && cp <= 0x115f) ||
		(cp >= 0x2e80 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe30 && cp <= 0xfe4f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	) {
		return 2;
	}
	return 1;
}

/** Split a line into escape sequences and visible code points. */
function tokenize(line: string): Token[] {
	const out: Token[] = [];
	let i = 0;
	while (i < line.length) {
		if (line.charCodeAt(i) === 0x1b) {
			const kind = line[i + 1];
			let end: number;
			if (kind === "[") {
				end = i + 2;
				while (end < line.length) {
					const c = line.charCodeAt(end);
					end++;
					if (c >= 0x40 && c <= 0x7e) break;
				}
				const esc = line.slice(i, end);
				out.push(esc.endsWith("m") ? { esc, sgr: esc.slice(2, -1) } : { esc });
			} else if (kind === "]" || kind === "_" || kind === "P" || kind === "^" || kind === "X") {
				// String sequences (OSC, APC, DCS, PM, SOS) end at BEL or ST.
				end = i + 2;
				while (end < line.length) {
					if (line.charCodeAt(end) === 0x07) {
						end++;
						break;
					}
					if (line.charCodeAt(end) === 0x1b && line[end + 1] === "\\") {
						end += 2;
						break;
					}
					end++;
				}
				out.push({ esc: line.slice(i, end) });
			} else {
				end = Math.min(line.length, i + 2);
				out.push({ esc: line.slice(i, end) });
			}
			i = end;
			continue;
		}
		const cp = line.codePointAt(i) ?? 0;
		const ch = String.fromCodePoint(cp);
		out.push({ ch, width: cpWidth(cp) });
		i += ch.length;
	}
	return out;
}

// ---------------------------------------------------------------- SGR state

interface Sgr {
	fg?: string;
	bg?: string;
	ul?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: string;
	blink?: boolean;
	inverse?: boolean;
	hidden?: boolean;
	strike?: boolean;
}

function applySgr(state: Sgr, params: string): Sgr {
	const s: Sgr = { ...state };
	const parts = params === "" ? ["0"] : params.split(";");
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i] ?? "";
		if (p.includes(":")) {
			// Colon forms: 4:3 (curly underline), 38:2::r:g:b, 38:5:n.
			const head = p.split(":")[0];
			if (head === "4") {
				if (p === "4:0") delete s.underline;
				else s.underline = p;
			} else if (head === "38") s.fg = p;
			else if (head === "48") s.bg = p;
			else if (head === "58") s.ul = p;
			continue;
		}
		const n = p === "" ? 0 : Number(p);
		if (n === 38 || n === 48 || n === 58) {
			const mode = parts[i + 1];
			let value: string | undefined;
			if (mode === "5" && parts[i + 2] !== undefined) {
				value = `${n};5;${parts[i + 2]}`;
				i += 2;
			} else if (mode === "2" && parts[i + 4] !== undefined) {
				value = `${n};2;${parts[i + 2]};${parts[i + 3]};${parts[i + 4]}`;
				i += 4;
			} else {
				i = parts.length; // malformed: ignore the rest, as terminals do
				continue;
			}
			if (n === 38) s.fg = value;
			else if (n === 48) s.bg = value;
			else s.ul = value;
			continue;
		}
		switch (true) {
			case n === 0:
				for (const k of Object.keys(s)) delete s[k as keyof Sgr];
				break;
			case n === 1:
				s.bold = true;
				break;
			case n === 2:
				s.dim = true;
				break;
			case n === 22:
				delete s.bold;
				delete s.dim;
				break;
			case n === 3:
				s.italic = true;
				break;
			case n === 23:
				delete s.italic;
				break;
			case n === 4 || n === 21:
				s.underline = String(n);
				break;
			case n === 24:
				delete s.underline;
				break;
			case n === 5 || n === 6:
				s.blink = true;
				break;
			case n === 25:
				delete s.blink;
				break;
			case n === 7:
				s.inverse = true;
				break;
			case n === 27:
				delete s.inverse;
				break;
			case n === 8:
				s.hidden = true;
				break;
			case n === 28:
				delete s.hidden;
				break;
			case n === 9:
				s.strike = true;
				break;
			case n === 29:
				delete s.strike;
				break;
			case (n >= 30 && n <= 37) || (n >= 90 && n <= 97):
				s.fg = String(n);
				break;
			case n === 39:
				delete s.fg;
				break;
			case (n >= 40 && n <= 47) || (n >= 100 && n <= 107):
				s.bg = String(n);
				break;
			case n === 49:
				delete s.bg;
				break;
			case n === 59:
				delete s.ul;
				break;
		}
	}
	return s;
}

function sgrParams(s: Sgr): string {
	const p: string[] = [];
	if (s.bold) p.push("1");
	if (s.dim) p.push("2");
	if (s.italic) p.push("3");
	if (s.underline) p.push(s.underline);
	if (s.blink) p.push("5");
	if (s.inverse) p.push("7");
	if (s.hidden) p.push("8");
	if (s.strike) p.push("9");
	if (s.fg) p.push(s.fg);
	if (s.bg) p.push(s.bg);
	if (s.ul) p.push(s.ul);
	return p.join(";");
}

// ---------------------------------------------------------------- colors

type Color = { kind: "ansi"; n: number } | { kind: "256"; n: number } | { kind: "rgb"; r: number; g: number; b: number };

/** Parse a foreground parameter string ("35", "95", "38;5;n", "38;2;r;g;b", "38:2::r:g:b"). */
export function parseFg(param: string | undefined): Color | undefined {
	if (!param) return undefined;
	const nums = param.split(/[;:]/).map((v) => (v === "" ? Number.NaN : Number(v)));
	const [head, mode] = nums;
	if (head !== undefined && head >= 30 && head <= 37) return { kind: "ansi", n: head - 30 };
	if (head !== undefined && head >= 90 && head <= 97) return { kind: "ansi", n: head - 90 + 8 };
	if (head === 38 && mode === 5 && nums[2] !== undefined && !Number.isNaN(nums[2])) return { kind: "256", n: nums[2] };
	if (head === 38 && mode === 2) {
		const rgb = nums.slice(2).filter((v) => !Number.isNaN(v)).slice(-3);
		if (rgb.length === 3) return { kind: "rgb", r: rgb[0]!, g: rgb[1]!, b: rgb[2]! };
	}
	return undefined;
}

function fgOf(c: Color): string {
	if (c.kind === "ansi") return String(c.n < 8 ? 30 + c.n : 90 + c.n - 8);
	if (c.kind === "256") return `38;5;${c.n}`;
	return `38;2;${c.r};${c.g};${c.b}`;
}

function bgOf(c: Color): string {
	if (c.kind === "ansi") return String(c.n < 8 ? 40 + c.n : 100 + c.n - 8);
	if (c.kind === "256") return `48;5;${c.n}`;
	return `48;2;${c.r};${c.g};${c.b}`;
}

/** xterm's default palette for the 16 ANSI colors. */
const ANSI_RGB: [number, number, number][] = [
	[0, 0, 0],
	[205, 0, 0],
	[0, 205, 0],
	[205, 205, 0],
	[0, 0, 238],
	[205, 0, 205],
	[0, 205, 205],
	[229, 229, 229],
	[127, 127, 127],
	[255, 0, 0],
	[0, 255, 0],
	[255, 255, 0],
	[92, 92, 255],
	[255, 0, 255],
	[0, 255, 255],
	[255, 255, 255],
];

function rgbOf(c: Color): [number, number, number] {
	if (c.kind === "rgb") return [c.r, c.g, c.b];
	if (c.kind === "ansi") return ANSI_RGB[c.n] ?? [127, 127, 127];
	const n = c.n;
	if (n < 16) return ANSI_RGB[n] ?? [127, 127, 127];
	if (n >= 232) {
		const v = 8 + (n - 232) * 10;
		return [v, v, v];
	}
	const i = n - 16;
	const step = (v: number) => (v === 0 ? 0 : 55 + v * 40);
	return [step(Math.floor(i / 36)), step(Math.floor(i / 6) % 6), step(i % 6)];
}

function luminance([r, g, b]: [number, number, number]): number {
	const lin = (v: number) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Black or white text, whichever reads better on the capsule, in the capsule color's own color space. */
function textOn(c: Color): string {
	const l = luminance(rgbOf(c));
	const dark = (l + 0.05) / 0.05 >= 1.05 / (l + 0.05);
	if (c.kind === "ansi") return dark ? "30" : "97";
	if (c.kind === "256") return dark ? "38;5;16" : "38;5;231";
	return dark ? "38;2;24;24;27" : "38;2;250;250;250";
}

// ---------------------------------------------------------------- matching

const CAPS: Record<CapsuleStyle, [string, string]> = {
	round: ["\u{e0b6}", "\u{e0b4}"], // Nerd Font / Powerline rounded caps
	half: ["▐", "▌"], // ▐ … ▌
	block: [" ", " "],
};

const WORDY = /[\p{L}\p{N}_]/u;
const BAD_BEFORE = /[\])}'"`$@\\/.\-]/;
const BAD_AFTER = /[(\[{'"`=$@\\/\-]/;
const BAD_IN_LABEL = /["'`=;{}<>$\\\t]/;
const NUMERIC = /^[\d\s:,.+\-*/]+$/;
const CHECKBOX = /^[xX✓✔✗*-]$/;
/** What may precede a label in its run: nothing but spaces, or one word and a colon ("Error: "). */
const RUN_START = /^\s*(?:\p{L}+[:：]\s*)?$/u;
const RUN_MAX = 24;

function boundaryBefore(ch: string | undefined): boolean {
	if (ch === undefined || /\s/.test(ch)) return true;
	return !WORDY.test(ch) && !BAD_BEFORE.test(ch);
}

function boundaryAfter(ch: string | undefined): boolean {
	if (ch === undefined || /\s/.test(ch)) return true;
	return !WORDY.test(ch) && !BAD_AFTER.test(ch);
}

function labelOk(label: string, width: number, maxWidth: number): boolean {
	if (width < 1 || width > maxWidth) return false;
	if (label !== label.trim()) return false;
	if (CHECKBOX.test(label) || NUMERIC.test(label) || BAD_IN_LABEL.test(label)) return false;
	return true;
}

const ESC = "\x1b[";

function capsule(label: string, before: Sgr, after: Sgr, opts: CapsuleOptions): string {
	const color = parseFg(before.fg) ?? parseFg(before.dim && !before.bold ? opts.muted : opts.accent);
	if (!color) return "";
	const [left, right] = CAPS[opts.style];
	const outer = before.bg ?? "49";
	const capSgr = `${ESC}0;${fgOf(color)};${outer}m`;
	const body = [bgOf(color), textOn(color)];
	if (before.bold) body.push("1");
	if (before.italic) body.push("3");
	const restore = sgrParams(after);
	const cap = (glyph: string) => (opts.style === "block" ? `${ESC}0;${bgOf(color)}m${glyph}` : `${capSgr}${glyph}`);
	return `${cap(left)}${ESC}0;${body.join(";")}m${label}${cap(right)}${ESC}0m${restore ? `${ESC}${restore}m` : ""}`;
}

/** Rewrite the bracket labels of one terminal line; lines without any are returned as they are. */
export function capsulizeLine(line: string, opts: CapsuleOptions): string {
	// Fast path: a visible "[" and "]" (an ESC before one is a CSI/OSC introducer, not text).
	if (!/(?:^|[^\x1b])\[/.test(line) || !/(?:^|[^\x1b])\]/.test(line)) return line;
	if (line.includes("\x1b_G") || line.includes("\x1b]1337;File=")) return line; // image lines

	const maxWidth = opts.maxWidth ?? 32;
	const tokens = tokenize(line);
	let out = "";
	let state: Sgr = {};
	let run = ""; // what was drawn since the last SGR change (or the line start), up to RUN_MAX
	let prev: string | undefined; // the last visible character
	let changed = false;

	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i]!;
		if (isEsc(t)) {
			if (t.sgr !== undefined) {
				state = applySgr(state, t.sgr);
				run = "";
			}
			out += t.esc;
			continue;
		}

		const styled = (state.fg !== undefined || state.bold || state.dim) && !state.inverse && !state.hidden;
		if (t.ch === "[" && styled && RUN_START.test(run) && boundaryBefore(prev)) {
			const match = findLabel(tokens, i, state);
			if (match && labelOk(match.text, match.width, maxWidth)) {
				const piece = capsule(match.label, state, match.after, opts);
				if (piece) {
					out += piece;
					state = match.after;
					prev = "]";
					run = "]";
					i = match.close;
					changed = true;
					continue;
				}
			}
		}

		out += t.ch;
		prev = t.ch;
		if (run.length <= RUN_MAX) run += t.ch;
	}
	return changed ? out : line;
}

/**
 * The label after the `[` at `open`: its plain text and width, the text to draw (non-SGR escapes
 * such as hyperlinks kept), the index of the `]`, and the SGR state after it.
 */
function findLabel(
	tokens: Token[],
	open: number,
	state: Sgr,
): { text: string; label: string; width: number; close: number; after: Sgr } | undefined {
	let text = "";
	let label = "";
	let width = 0;
	let s = state;
	for (let j = open + 1; j < tokens.length; j++) {
		const t = tokens[j]!;
		if (isEsc(t)) {
			if (t.sgr !== undefined) s = applySgr(s, t.sgr);
			else label += t.esc;
			continue;
		}
		if (t.ch === "[") return undefined;
		if (t.ch === "]") {
			let next: string | undefined;
			for (let k = j + 1; k < tokens.length; k++) {
				const n = tokens[k]!;
				if (!isEsc(n)) {
					next = n.ch;
					break;
				}
			}
			if (!boundaryAfter(next)) return undefined;
			return { text, label, width, close: j, after: s };
		}
		text += t.ch;
		label += t.ch;
		width += t.width;
		if (width > 64) return undefined;
	}
	return undefined;
}

/** A small cache, since most lines are drawn again unchanged on every frame. */
export class CapsuleRenderer {
	private cache = new Map<string, string>();
	private opts: CapsuleOptions;

	constructor(opts: CapsuleOptions) {
		this.opts = opts;
	}

	setOptions(opts: CapsuleOptions): void {
		this.opts = opts;
		this.cache.clear();
	}

	line(line: string): string {
		const hit = this.cache.get(line);
		if (hit !== undefined) return hit;
		const out = capsulizeLine(line, this.opts);
		if (this.cache.size >= 4000) this.cache.clear();
		this.cache.set(line, out);
		return out;
	}
}
