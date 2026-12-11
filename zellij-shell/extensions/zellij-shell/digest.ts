/**
 * Key-output digest for the zellij-shell extension (copied from bg-process): what the model sees of a long process
 * output. Each line is classified as it arrives (error / warning / summary) into a KeyIndex
 * that covers the whole run, not only the lines still in memory; lines that differ only in
 * numbers are grouped. digest() renders the key lines with their log line numbers, then the
 * last lines, within a character budget. People see the full output in the monitor and the panel.
 *
 * Pure code, no imports, so `node --test` can test it without pi.
 */

export type KeyKind = "error" | "warning" | "summary";

/** One output line; n is its line number in the log file (none for an unfinished last line). */
export interface OutLine {
	stream: "stdout" | "stderr";
	text: string;
	n?: number;
}

export type NumLine = OutLine & { n: number };

/** Counts and end-of-run reports: "3 failed, 10 passed", "Errors: 0", "UVM_ERROR :    0", "BUILD SUCCESS". */
const SUMMARY = new RegExp(
	[
		String.raw`\b\d+\s+(?:passed|passing|failed|failing|failures?|errors?|warnings?|tests?|skipped|succeeded|pending)\b`,
		String.raw`\b(?:passed|failed|failures|errors|warnings|tests|total|skipped)\s*[:=]\s*\d+`,
		String.raw`\bUVM_(?:INFO|WARNING|ERROR|FATAL)\s*:\s*\d+`,
		String.raw`\b(?:BUILD|TESTS?)\s+(?:SUCCESS(?:FUL)?|PASSED|FAILED|FAILURE)\b`,
		String.raw`\bUVM Report Summary\b`,
		String.raw`S i m u l a t i o n\s+R e p o r t`,
		String.raw`\$finish\b`,
		String.raw`\bsimulation (?:complete|completed|finished|ended)\b`,
		String.raw`\b(?:finished|completed|done|compiled|built)\b.*\bin\s+[\d.]+\s*(?:ms|s|sec|secs|seconds|m|min|minutes)\b`,
		String.raw`\b(?:listening on|ready in|server (?:is )?running|local:\s+https?://)`,
	].join("|"),
	"i",
);

/** Unambiguous error markers of compilers, runtimes, make, npm, EDA tools (VCS, Xcelium, Questa, Verilator, UVM). */
const ERROR = new RegExp(
	[
		String.raw`\berror\b`,
		String.raw`\bfatal\b`,
		String.raw`\bpanic(?:ked)?\b`,
		String.raw`\btraceback\b`,
		String.raw`\bexception\b`,
		String.raw`\bsegmentation fault\b`,
		String.raw`\bcore dumped\b`,
		String.raw`\bundefined reference\b`,
		String.raw`\bUVM_(?:ERROR|FATAL)\b`,
		String.raw`^\s*\*[EF],`,
		String.raw`\bnpm ERR!`,
	].join("|"),
	"i",
);

/** TypeError, AssertionError, NullPointerException… (case matters: not "terror"). */
const ERROR_CLASS = /\b[A-Z][A-Za-z]*(?:Error|Exception)\b/;

const WARNING = /\bwarn(?:ing)?\b|^\s*\*W,|\bUVM_WARNING\b|\bdeprecat(?:ed|ion)\b/i;

/** Weaker failure words, checked after warnings: "warning: could not …" stays a warning. */
const FAILURE = new RegExp(
	[
		String.raw`\bfail(?:s|ed|ure|ing)?\b`,
		String.raw`\bmismatch(?:es|ed)?\b`,
		String.raw`\bcannot\b`,
		String.raw`\bcan't\b`,
		String.raw`\bcould not\b`,
		String.raw`\bunable to\b`,
		String.raw`\bno such file\b`,
		String.raw`\bnot found\b`,
		String.raw`\bpermission denied\b`,
		String.raw`\btimed out\b`,
		String.raw`\bOffending\b`,
		String.raw`\baborted\b`,
		String.raw`\bkilled\b`,
		String.raw`\bout of memory\b`,
	].join("|"),
	"i",
);

/** What a line is to someone reading the output for problems and results, if anything. */
export function classifyLine(text: string): KeyKind | undefined {
	if (text.length < 3) return undefined;
	if (SUMMARY.test(text)) return "summary";
	if (ERROR.test(text) || ERROR_CLASS.test(text)) return "error";
	if (WARNING.test(text)) return "warning";
	if (FAILURE.test(text)) return "error";
	return undefined;
}

/** A line with numbers, hex values and spacing evened out: lines of one shape are grouped. */
export function lineShape(text: string): string {
	return text
		.replace(/0x[0-9a-f]+|\b[0-9a-f]{8,}\b|\d+(?:\.\d+)?/gi, "#")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}

export interface KeyGroup {
	kind: KeyKind;
	/** First and latest line of this shape. */
	first: NumLine;
	last: NumLine;
	count: number;
}

/** Groups kept per kind; errors and warnings keep the first ones, summaries the latest. */
export const GROUP_CAP: Record<KeyKind, number> = { error: 300, warning: 200, summary: 100 };
/** Characters of a line kept in a group. */
const KEPT_CHARS = 600;

/** Key lines of a whole run, grouped by shape. */
export class KeyIndex {
	readonly groups: Record<KeyKind, Map<string, KeyGroup>> = {
		error: new Map(),
		warning: new Map(),
		summary: new Map(),
	};
	/** Lines of each kind. */
	readonly lines: Record<KeyKind, number> = { error: 0, warning: 0, summary: 0 };
	/** Lines of a new shape that found no room (GROUP_CAP). */
	readonly unindexed: Record<KeyKind, number> = { error: 0, warning: 0, summary: 0 };

	/** Classify line number n and index it; returns its kind. */
	add(n: number, line: OutLine): KeyKind | undefined {
		const kind = classifyLine(line.text);
		if (!kind) return undefined;
		this.lines[kind]++;
		const map = this.groups[kind];
		const shape = lineShape(line.text);
		const at: NumLine = {
			stream: line.stream,
			text: line.text.length > KEPT_CHARS ? `${line.text.slice(0, KEPT_CHARS)} …` : line.text,
			n,
		};
		const g = map.get(shape);
		if (g) {
			g.count++;
			g.last = at;
			if (kind === "summary") {
				map.delete(shape); // most recent last
				map.set(shape, g);
			}
			return kind;
		}
		if (map.size >= GROUP_CAP[kind]) {
			if (kind !== "summary") {
				this.unindexed[kind]++;
				return kind;
			}
			const oldest = map.keys().next().value;
			if (oldest !== undefined) map.delete(oldest);
		}
		map.set(shape, { kind, first: at, last: at, count: 1 });
		return kind;
	}
}

// ---------------------------------------------------------------- rendering

/** One line for the model: cut to max characters, stderr marked with "[err] " (unless mark is false). */
export function formatLine(l: OutLine, max: number, mark = true): string {
	const text = l.text.length > max ? `${l.text.slice(0, max)} …` : l.text;
	return mark && l.stream === "stderr" ? `[err] ${text}` : text;
}

/**
 * The newest lines that fit in maxChars (oldest first), and how many of the given lines did
 * not fit. For raw views (explicit tail, grep, write) so they cannot flood the context either.
 */
export function capLines(
	lines: OutLine[],
	maxChars: number,
	lineChars: number,
	mark = true,
): { text: string; cut: number } {
	const out: string[] = [];
	let used = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const s = formatLine(lines[i], lineChars, mark);
		if (out.length && used + s.length + 1 > maxChars) return { text: out.reverse().join("\n"), cut: i + 1 };
		out.push(s);
		used += s.length + 1;
	}
	return { text: out.reverse().join("\n"), cut: 0 };
}

export interface DigestOptions {
	/** Most characters of the digest. */
	budget: number;
	/** Last lines shown after the key lines. */
	tail: number;
	/** Output of at most this many lines (and about the budget in size) is shown whole. */
	whole: number;
	/** Characters of one line in the digest (default 300). */
	lineChars?: number;
}

export interface DigestSource {
	/** Complete lines so far (the number of the last one). */
	total: number;
	/** Only the lines after this one are digested (default 0: all); keys must cover only those. */
	from?: number;
	/** The latest lines, oldest first: at least max(tail, whole + 1) of them when there are that many. */
	recent: OutLine[];
	keys: KeyIndex;
}

/** Characters of one line when the output is shown whole. */
const WHOLE_LINE_CHARS = 500;
/** Key line groups considered: the first and last error kinds, the first warnings, the latest summaries. */
const SHOWN = { errorHead: 8, errorTail: 4, warning: 4, summary: 5 };

interface Item {
	section: "error" | "warning" | "summary" | "tail";
	/** Line number, for the order inside the section. */
	n: number;
	/** The log line number of a tail line (none for an unfinished line). */
	num?: number;
	text: string;
	/** Lower comes into the budget first. */
	prio: number;
}

/**
 * Short output as it is; long output as a digest: error, warning and summary lines (grouped,
 * numbered as in the log file) and the last lines, at most opts.budget characters.
 */
export function digest(src: DigestSource, opts: DigestOptions): { text: string; whole: boolean } {
	const { recent, keys } = src;
	if (!recent.length) return { text: "", whole: true };
	const lineChars = opts.lineChars ?? 300;
	const from = src.from ?? 0;
	const firstN = recent.find((l) => l.n !== undefined)?.n ?? src.total + 1;
	if ((firstN === from + 1 || src.total === from) && recent.length <= opts.whole) {
		const text = recent.map((l) => formatLine(l, WHOLE_LINE_CHARS)).join("\n");
		if (text.length <= opts.budget * 1.5) return { text, whole: true };
	}

	const tail = recent.slice(-Math.max(1, opts.tail));
	const tailStart = tail.find((l) => l.n !== undefined)?.n ?? src.total + 1;
	const items: Item[] = [];
	const omitted = { error: 0, warning: 0, summary: 0 };
	const keyLine = (l: NumLine, suffix = "") => `L${l.n} ${formatLine(l, lineChars)}${suffix}`;

	// Errors: the first kinds (usually the cause) and the last ones (usually the end of it).
	const errors = [...keys.groups.error.values()].filter((g) => g.first.n < tailStart).sort((a, b) => a.first.n - b.first.n);
	errors.forEach((g, i) => {
		const fromEnd = errors.length - 1 - i;
		if (i >= SHOWN.errorHead && fromEnd >= SHOWN.errorTail) {
			omitted.error++;
			return;
		}
		const more = g.count > 1 ? `  [×${g.count}, last L${g.last.n}]` : "";
		items.push({ section: "error", n: g.first.n, text: keyLine(g.first, more), prio: i < 3 ? 1 : fromEnd < 2 ? 2 : 5 });
	});

	const warnings = [...keys.groups.warning.values()].filter((g) => g.first.n < tailStart).sort((a, b) => a.first.n - b.first.n);
	warnings.forEach((g, i) => {
		if (i >= SHOWN.warning) {
			omitted.warning++;
			return;
		}
		const more = g.count > 1 ? `  [×${g.count}]` : "";
		items.push({ section: "warning", n: g.first.n, text: keyLine(g.first, more), prio: i < 2 ? 4 : 7 });
	});

	// Summaries: the latest of each shape (progress counters, totals).
	const summaries = [...keys.groups.summary.values()].filter((g) => g.last.n < tailStart).sort((a, b) => b.last.n - a.last.n);
	summaries.forEach((g, i) => {
		if (i >= SHOWN.summary) {
			omitted.summary++;
			return;
		}
		items.push({ section: "summary", n: g.last.n, text: keyLine(g.last), prio: i < 2 ? 2 : 6 });
	});

	// The end of the output, newest first so that what fits stays contiguous.
	tail.forEach((l, i) => {
		const fromEnd = tail.length - 1 - i;
		items.push({
			section: "tail",
			n: l.n ?? src.total + 1,
			num: l.n,
			text: formatLine(l, lineChars),
			prio: (fromEnd < 3 ? 0 : 3) + fromEnd / 1000,
		});
	});

	const counts = (["error", "warning"] as const)
		.filter((k) => keys.lines[k] > 0)
		.map((k) => `${keys.lines[k]} ${k} line${keys.lines[k] > 1 ? "s" : ""}`);
	const what = from > 0 ? `${src.total - from} new lines (L${from + 1}-${src.total})` : `${src.total} lines`;
	const head = `[digest of ${what}: ${counts.length ? counts.join(", ") : "no error or warning lines"}; L<n> = line n of the log]`;
	const kinds = (k: "error" | "warning") => {
		const n = keys.groups[k].size;
		return `${n} kind${n === 1 ? "" : "s"}`;
	};
	const sections = [
		["error", `errors (${kinds("error")})`],
		["warning", `warnings (${kinds("warning")})`],
		["summary", "summary lines"],
	] as const;
	const render = (taken: Set<Item>): string => {
		const pick = (name: Item["section"]) =>
			items.filter((i) => i.section === name && taken.has(i)).sort((a, b) => a.n - b.n);
		const out = [head];
		for (const [name, title] of sections) {
			const shown = pick(name);
			const left = omitted[name] + items.filter((i) => i.section === name && !taken.has(i)).length;
			const unindexed = name === "summary" ? 0 : keys.unindexed[name];
			if (!shown.length && !left && !unindexed) continue;
			out.push(`${title}:`, ...shown.map((i) => i.text));
			if (left || unindexed) {
				const parts: string[] = [];
				if (left) parts.push(`${left} more kind${left > 1 ? "s" : ""}`);
				if (unindexed) parts.push(`${unindexed} lines of further kinds`);
				out.push(`… ${parts.join(" and ")} not shown (use output with grep, or read the log)`);
			}
		}
		const end = pick("tail");
		const nums = end.map((i) => i.num).filter((n) => n !== undefined);
		const range = nums.length ? ` (L${nums[0]}-${nums.at(-1)})` : "";
		out.push(`last ${end.length} line${end.length === 1 ? "" : "s"}${range}:`, ...end.map((i) => i.text));
		return out.join("\n");
	};

	// Take items by priority while they fit (the tail only from its end, so it stays
	// contiguous), then drop the least important until the headers and notes fit as well.
	const order = [...items].sort((a, b) => a.prio - b.prio);
	const taken = new Set<Item>();
	let room = opts.budget - head.length;
	let tailOpen = true;
	for (const item of order) {
		const cost = item.text.length + 1;
		if (cost > room || (item.section === "tail" && !tailOpen)) {
			if (item.section === "tail") tailOpen = false;
			continue;
		}
		taken.add(item);
		room -= cost;
	}
	let text = render(taken);
	for (let i = order.length - 1; text.length > opts.budget && i >= 0; i--) {
		if (!taken.has(order[i])) continue;
		taken.delete(order[i]);
		text = render(taken);
	}
	return { text, whole: false };
}
