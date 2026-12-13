/**
 * Which lines of a code file are comments, and whether a change adds some. Pure: no pi imports,
 * so it can be unit-tested with plain `node --test`.
 *
 * The language comes from the file's extension (or name, for Makefile and the like). A file is
 * scanned once from its start, skipping string literals, so a `//` in a URL or a `#` in `$#` is
 * not taken for a comment; a backslash escapes the next character also outside strings (so the
 * `\//` of a regex literal is not a comment); shell heredoc bodies are data. This is a line
 * scanner, not a parser: rare constructs can fool it. Lint, type-checker, formatter, synthesis
 * and coverage directives and functional "magic comments" (`# noqa`, `// eslint-disable`,
 * `// synthesis translate_off`, `/// <reference …/>`, …) and a first-line shebang are not comments.
 */
import { basename, extname } from "node:path";

export interface CommentSyntax {
	line: string[];
	block: [open: string, close: string][];
	/** Opening quotes; a quote closes with itself. Longer ones (triple quotes) first. */
	quotes: string[];
	/** `#` starts a comment only at the line start or after a blank (shell's `$#`, `${#a}`). */
	hashNeedsSpace?: boolean;
	/** A triple-quoted string with only blanks before it on its line, outside brackets, is a docstring, a comment. */
	docstrings?: boolean;
	/** `<<EOF` … `EOF` bodies are data (shells). */
	heredocs?: boolean;
}

export interface CommentLine {
	/** 1-based; 0 when the line number is not known. */
	line: number;
	/** The comment text on that line, trimmed. */
	comment: string;
	/** The whole line, trimmed. */
	source: string;
}

const SLASH_BLOCK: [string, string] = ["/*", "*/"];

const C_LIKE: CommentSyntax = { line: ["//"], block: [SLASH_BLOCK], quotes: ['"', "'"] };
const JS: CommentSyntax = { line: ["//"], block: [SLASH_BLOCK], quotes: ['"', "'", "`"] };
const DOUBLE_ONLY: CommentSyntax = { line: ["//"], block: [SLASH_BLOCK], quotes: ['"'] };
const CSS: CommentSyntax = { line: [], block: [SLASH_BLOCK], quotes: ['"', "'"] };
const PYTHON: CommentSyntax = { line: ["#"], block: [], quotes: ['"""', "'''", '"', "'"], docstrings: true };
const HASH: CommentSyntax = { line: ["#"], block: [], quotes: ['"', "'"], hashNeedsSpace: true };
const SHELL: CommentSyntax = { ...HASH, heredocs: true };
const LUA: CommentSyntax = { line: ["--"], block: [["--[[", "]]"]], quotes: ['"', "'"] };
const SQL: CommentSyntax = { line: ["--"], block: [SLASH_BLOCK], quotes: ["'", '"'] };
const HASKELL: CommentSyntax = { line: ["--"], block: [["{-", "-}"]], quotes: ['"'] };
const DASH: CommentSyntax = { line: ["--"], block: [], quotes: ['"'] };
const MARKUP: CommentSyntax = { line: [], block: [["<!--", "-->"]], quotes: [] };
const LISP: CommentSyntax = { line: [";"], block: [], quotes: ['"'] };
const INI: CommentSyntax = { line: [";", "#"], block: [], quotes: [], hashNeedsSpace: true };

const BY_EXTENSION: Record<string, CommentSyntax> = {};
const add = (syntax: CommentSyntax, extensions: string) => {
	for (const ext of extensions.split(" ")) BY_EXTENSION[ext] = syntax;
};
add(C_LIKE, "c h cc cpp cxx hpp hh hxx ino m mm java kt kts scala groovy gradle cs dart zig php proto sol scss less");
add(JS, "js jsx mjs cjs ts tsx mts cts go");
add(DOUBLE_ONLY, "rs swift sv svh v vh");
add(CSS, "css");
add(PYTHON, "py pyi");
add(SHELL, "sh bash zsh ksh");
add(HASH, "fish rb pl pm r tcl mk cmake yaml yml toml nix ex exs jl ps1 conf cfg awk dockerfile");
add(LUA, "lua");
add(SQL, "sql");
add(HASKELL, "hs elm");
add(DASH, "vhd vhdl ada adb ads");
add(MARKUP, "html htm xml xhtml svg xsd xsl");
add(LISP, "el clj cljs scm lisp");
add(INI, "ini");

const BY_NAME: Record<string, CommentSyntax> = {
	Makefile: HASH,
	makefile: HASH,
	GNUmakefile: HASH,
	Dockerfile: HASH,
	"CMakeLists.txt": HASH,
};

export function syntaxFor(path: string): CommentSyntax | undefined {
	const name = basename(path);
	return BY_NAME[name] ?? BY_EXTENSION[extname(name).slice(1).toLowerCase()];
}

/** Comment markers stripped before a comment is checked for being a directive. */
const MARKER = /^(?:\/\/[/!]?|\/\*+|#+|--(?:\[\[)?|;+|<!--|\{-|"""|''')\s*/;
/** Directives recognized by the comment's text after its marker. */
const DIRECTIVE = new RegExp(
	`^(?:${[
		"-\\*-",
		"(?:noqa|NOQA)\\b",
		"ruff:",
		"nosec\\b",
		"type:\\s*ignore\\b",
		"pylint:",
		"pyright:",
		"mypy:",
		"fmt:\\s*(?:off|on|skip)\\b",
		"isort:",
		"eslint(?:-disable|-enable|-env)?(?:-next-line|-line)?\\b",
		"prettier-ignore\\b",
		"@ts-",
		"(?:istanbul|c8) ignore\\b",
		"biome-ignore\\b",
		"<reference\\b",
		"[#@]__PURE__",
		"webpack[A-Z]\\w*:",
		"fallthrough\\b",
		"\\+build\\b",
		"nolint\\b",
		"NOLINT",
		"clang-format\\s+(?:off|on)\\b",
		"frozen_string_literal:",
		"rubocop:",
		"shellcheck\\s",
		"synopsys\\b",
		"synthesis\\b",
		"pragma\\b",
		"verilator\\b",
		"cadence\\b",
		"coverage\\s+(?:off|on)\\b",
		"VCS\\b",
		"spyglass\\b",
		"verilog_(?:lint|format):",
		"lint_(?:off|on|checking)\\b",
		"SPDX-License-Identifier:",
		"#?(?:end)?region\\b",
	].join("|")})`,
);
/** Directives that depend on their exact spelling, recognized on the raw comment: Go's //go: and //export, Haskell pragmas. */
const RAW_DIRECTIVE = /^(?:\/\/(?:go:\w|export\s|line\s)|\{-#)/;

function isDirective(comment: string, row: number, source: string): boolean {
	if (row === 0 && source.startsWith("#!")) return true;
	return RAW_DIRECTIVE.test(comment) || DIRECTIVE.test(comment.replace(MARKER, ""));
}

const HEREDOC = /^<<-?\s*\\?(["']?)([A-Za-z_][\w.-]*)\1/;

type Carry =
	| { kind: "block"; close: string }
	| { kind: "string"; close: string; multiline: boolean }
	| { kind: "heredoc"; end: string };

export function commentLines(text: string, syntax: CommentSyntax): CommentLine[] {
	const blocks = [...syntax.block].sort((a, b) => b[0].length - a[0].length);
	const out: CommentLine[] = [];
	let carry: Carry | undefined;
	/** Open brackets in code, for telling a docstring from a triple-quoted value. */
	let depth = 0;
	const rows = text.replace(/\r\n?/g, "\n").split("\n");
	rows.forEach((line, row) => {
		if (carry?.kind === "heredoc") {
			if (line.trim() === carry.end) carry = undefined;
			return;
		}
		const parts: string[] = [];
		let heredocEnd: string | undefined;
		let i = 0;
		/** Collect a block comment's text from `from` (its opening or the line start) to its close. */
		const inBlock = (from: number, searchFrom: number, close: string) => {
			const end = line.indexOf(close, searchFrom);
			if (end < 0) {
				parts.push(line.slice(from));
				carry = { kind: "block", close };
				i = line.length;
			} else {
				parts.push(line.slice(from, end + close.length));
				carry = undefined;
				i = end + close.length;
			}
		};
		while (i <= line.length) {
			if (carry?.kind === "block") {
				inBlock(i, i, carry.close);
				if (carry) break;
				continue;
			}
			if (carry?.kind === "string") {
				const close = carry.close;
				let j = i;
				let closed = false;
				while (j < line.length) {
					if (line[j] === "\\") {
						j += 2;
						continue;
					}
					if (line.startsWith(close, j)) {
						j += close.length;
						closed = true;
						break;
					}
					j++;
				}
				i = Math.min(j, line.length);
				if (closed) carry = undefined;
				if (!closed) break;
				continue;
			}
			if (i >= line.length) break;
			const ch = line[i];
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (syntax.heredocs && line.startsWith("<<", i)) {
				if (line[i + 2] === "<") {
					i += 3;
					continue;
				}
				const m = HEREDOC.exec(line.slice(i));
				if (m) {
					heredocEnd ??= m[2];
					i += m[0].length;
					continue;
				}
			}
			const block = blocks.find(([open]) => line.startsWith(open, i));
			if (block) {
				inBlock(i, i + block[0].length, block[1]);
				continue;
			}
			const lineMarker = syntax.line.find(
				(m) => line.startsWith(m, i) && (m !== "#" || !syntax.hashNeedsSpace || i === 0 || /\s/.test(line[i - 1] ?? "")),
			);
			if (lineMarker) {
				parts.push(line.slice(i));
				break;
			}
			const quote = syntax.quotes.find((q) => line.startsWith(q, i));
			if (quote) {
				if (syntax.docstrings && quote.length === 3 && depth === 0 && line.slice(0, i).trim() === "") {
					inBlock(i, i + 3, quote);
					continue;
				}
				carry = { kind: "string", close: quote, multiline: quote.length === 3 || quote === "`" };
				i += quote.length;
				continue;
			}
			if (ch === "(" || ch === "[" || ch === "{") depth++;
			else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
			i++;
		}
		if (carry?.kind === "string" && !carry.multiline) carry = undefined;
		if (heredocEnd !== undefined && carry === undefined) carry = { kind: "heredoc", end: heredocEnd };
		if (parts.length === 0) return;
		const comment = parts.join(" ").trim();
		const source = line.trim();
		if (!isDirective(comment, row, source)) out.push({ line: row + 1, comment, source });
	});
	return out;
}

/** Apply edits the way pi's edit tool matches them: each against the original, unique, not overlapping. */
export function applyEdits(original: string, edits: readonly { oldText: string; newText: string }[]): string | undefined {
	const lf = (s: string) => s.replace(/\r\n?/g, "\n");
	const text = lf(original);
	const spans: { start: number; end: number; newText: string }[] = [];
	for (const edit of edits) {
		const oldText = lf(edit.oldText);
		if (!oldText) return undefined;
		const start = text.indexOf(oldText);
		if (start < 0 || text.indexOf(oldText, start + 1) >= 0) return undefined;
		spans.push({ start, end: start + oldText.length, newText: lf(edit.newText) });
	}
	spans.sort((a, b) => a.start - b.start);
	let out = "";
	let at = 0;
	for (const span of spans) {
		if (span.start < at) return undefined;
		out += text.slice(at, span.start) + span.newText;
		at = span.end;
	}
	return out + text.slice(at);
}

/** The comment lines `after` adds to `before` (undefined: a new file), or [] when it has no more than before. */
export function addedComments(before: string | undefined, after: string, syntax: CommentSyntax): CommentLine[] {
	const now = commentLines(after, syntax);
	const was = before === undefined ? [] : commentLines(before, syntax);
	if (now.length <= was.length) return [];
	const left = new Map<string, number>();
	for (const c of was) left.set(c.comment, (left.get(c.comment) ?? 0) + 1);
	return now.filter((c) => {
		const n = left.get(c.comment) ?? 0;
		if (n === 0) return true;
		left.set(c.comment, n - 1);
		return false;
	});
}

export type Change =
	| { kind: "edit"; edits: readonly { oldText: string; newText: string }[] }
	| { kind: "write"; content: string };

/** The comment lines a change to `path` adds; [] for files that are not code, or nothing added. */
export function judgeChange(path: string, original: string | undefined, change: Change): CommentLine[] {
	const syntax = syntaxFor(path);
	if (!syntax) return [];
	if (change.kind === "write") return addedComments(original, change.content, syntax);
	if (original === undefined) return []; // pi reports the missing file itself
	const after = applyEdits(original, change.edits);
	if (after !== undefined) return addedComments(original, after, syntax);
	// pi may still match these texts loosely; compare the edit's own texts, without line numbers.
	const join = (key: "oldText" | "newText") => change.edits.map((e) => e[key]).join("\n");
	return addedComments(join("oldText"), join("newText"), syntax).map((c) => ({ ...c, line: 0 }));
}
