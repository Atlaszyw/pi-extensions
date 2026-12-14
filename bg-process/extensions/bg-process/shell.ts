/** Shell command checks: a command that backgrounds itself or sends its output elsewhere than the log. */
/** Words after which the next word is again in command position. */
const PREFIX_WORDS = new Set([
	"sudo", "exec", "time", "command", "env", "nice", "!",
	"if", "elif", "then", "else", "while", "until", "do",
]);

/**
 * Why a bash command would leave something running in the background, or undefined.
 * Detects an unquoted control operator `&` (not `&&`, `>&`, `&>`, `|&`), also inside an
 * unquoted `$( )`, and the words nohup / setsid / disown in command position. A command
 * that also runs `wait` or uses `$!` manages its jobs itself and is allowed. Quotes
 * (with `$( )` nested in double quotes), comments, heredoc bodies, `${ }`, `$(( ))` and
 * `(( ))` are skipped.
 */
export function detectShellBackground(command: string): string | undefined {
	const { found } = scanShell(command);
	if (found.has("wait") || found.has("$!")) return undefined;
	for (const w of ["nohup", "setsid", "disown"]) if (found.has(w)) return `\`${w}\``;
	if (found.has("&")) return "a trailing `&`";
	return undefined;
}

/**
 * Files a bash command sends its stdout to by redirection, as written (quotes kept), each
 * once, in order: `>`, `>>`, `>|`, `1>`, `1>>`, `&>`, `&>>` outside quotes, `$( )`, heredoc
 * bodies, comments and arithmetic (a `( )` subshell counts). `/dev/null`, fd duplications
 * (`>&2`, `2>&1`) and other fds (`2>`, `3>`) are left out.
 */
export function detectOutputRedirect(command: string): string[] {
	return scanShell(command).redirects;
}

/**
 * What keeps a command's output from bg-process: `files` it sends stdout or stderr to by
 * redirection (as detectOutputRedirect, plus `2>` / `2>>`), each once, in order, and whether
 * it runs `tail` in command position (`| tail -5`, `tail -f log`, `/usr/bin/tail`), outside
 * quotes, `$( )`, heredoc bodies and comments.
 */
export function detectDivertedOutput(command: string): { files: string[]; tail: boolean } {
	const { diverted, tail } = scanShell(command);
	return { files: diverted, tail };
}

/**
 * One pass over a bash command: `found` holds the background markers detectShellBackground
 * judges (`&`, nohup, setsid, disown, wait, `$!`), `redirects` the stdout redirect targets.
 */
function scanShell(command: string): { found: Set<string>; redirects: string[]; diverted: string[]; tail: boolean } {
	const s = command;
	const n = s.length;
	const found = new Set<string>();
	const redirects: string[] = [];
	/** Files stdout or stderr go to. */
	const diverted: string[] = [];
	let tail = false;

	const skipSingle = (i: number) => {
		const end = s.indexOf("'", i + 1);
		return end === -1 ? n : end + 1;
	};
	const skipBacktick = (i: number) => {
		let j = i + 1;
		while (j < n && s[j] !== "`") j += s[j] === "\\" ? 2 : 1;
		return j + 1;
	};
	/** From the first of two opening parens (`((` or the `(` of `$((`) to after `))`. */
	const skipArith = (i: number) => {
		let depth = 0;
		for (let j = i; j < n; j++) {
			if (s[j] === "(") depth++;
			else if (s[j] === ")" && --depth === 0) return j + 1;
		}
		return n;
	};
	/** From the `{` of `${` to after its `}`. */
	const skipBrace = (i: number): number => {
		let depth = 0;
		let j = i;
		while (j < n) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === "'") j = skipSingle(j);
			else if (c === '"') j = skipDouble(j);
			else {
				if (c === "{") depth++;
				else if (c === "}" && --depth === 0) return j + 1;
				j++;
			}
		}
		return n;
	};
	/** A double-quoted string; `$( )`, `${ }` and backticks inside it are skipped, not analyzed. */
	const skipDouble = (i: number): number => {
		let j = i + 1;
		while (j < n) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === '"') return j + 1;
			else if (c === "`") j = skipBacktick(j);
			else if (c === "$" && s.startsWith("$((", j)) j = skipArith(j + 1);
			else if (c === "$" && s[j + 1] === "(") j = scan(j + 2, true, false);
			else if (c === "$" && s[j + 1] === "{") j = skipBrace(j + 1);
			else {
				if (c === "$" && s[j + 1] === "!") found.add("$!");
				j++;
			}
		}
		return n;
	};
	/** `<<DELIM`, `<<-'END-OF-FILE'`, `<<\EOF`, … at i: the delimiter and where it ends. */
	const readHeredoc = (i: number) => {
		let j = i + 2;
		const strip = s[j] === "-";
		if (strip) j++;
		while (s[j] === " " || s[j] === "\t") j++;
		let delim = "";
		while (j < n && !/[\s;&|<>()]/.test(s[j])) {
			const c = s[j];
			if (c === "'" || c === '"') {
				const end = s.indexOf(c, j + 1);
				delim += s.slice(j + 1, end === -1 ? n : end);
				j = end === -1 ? n : end + 1;
			} else if (c === "\\") {
				delim += s[j + 1] ?? "";
				j += 2;
			} else {
				delim += c;
				j++;
			}
		}
		return { delim, strip, end: j };
	};

	/** The word a redirect writes to, from i (blanks first): where it ends and its text as written. */
	const readTarget = (i: number) => {
		let j = i;
		while (s[j] === " " || s[j] === "\t") j++;
		const from = j;
		while (j < n && !/[\s;&|<>()]/.test(s[j])) {
			const c = s[j];
			if (c === "\\") j += 2;
			else if (c === "'") j = skipSingle(j);
			else if (c === '"') j = skipDouble(j);
			else if (c === "`") j = skipBacktick(j);
			else if (c === "$" && s[j + 1] === "(") j = scan(j + 2, true, false);
			else if (c === "$" && s[j + 1] === "{") j = skipBrace(j + 1);
			else j++;
		}
		return { end: Math.min(j, n), target: s.slice(from, Math.min(j, n)) };
	};

	/**
	 * Shell words and operators from i; inside `$( )` (inParen) it returns after the
	 * closing paren. With record false nothing found counts (quoted substitutions).
	 * Redirects count only outside `$( )`, whose output is captured.
	 */
	function scan(start: number, inParen: boolean, record: boolean): number {
		let i = start;
		let word = "";
		let commandPos = true;
		let parens = 0;
		/** Inside [[ ]], where > compares strings. */
		let inTest = false;
		const heredocs: { delim: string; strip: boolean }[] = [];
		const note = (what: string) => {
			if (record || what === "$!" || what === "wait") found.add(what);
		};
		const pushWord = () => {
			if (word) {
				if (commandPos && word === "[[") inTest = true;
				else if (word === "]]") inTest = false;
				if (commandPos && ["nohup", "setsid", "disown", "wait"].includes(word)) note(word);
				if (commandPos && !inParen && record && (word === "tail" || word.endsWith("/tail"))) tail = true;
				commandPos = PREFIX_WORDS.has(word) || (commandPos && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
			}
			word = "";
		};
		/** An output redirect whose operator ends before i: of stdout ("out", also &> and >& file), stderr ("err") or another fd. */
		const redirect = (i: number, fd: "out" | "err" | "other"): number => {
			let from = i;
			if (s[i] === "&") {
				// fd duplication (>&2, 2>&1, >&-): no file; `>& file` sends stdout and stderr to a file
				const dup = /^[ \t]*(?:\d+|-)(?=[\s;&|<>()]|$)/.exec(s.slice(i + 1));
				if (dup) return i + 1 + dup[0].length;
				from = i + 1;
			}
			const { end, target } = readTarget(from);
			// Devices (/dev/null, /dev/stderr, /dev/tty …) are not files the output is lost in.
			const device = /^["']?\/dev\//.test(target);
			if (fd !== "other" && !inParen && !inTest && target && !device) {
				if (fd === "out" && !redirects.includes(target)) redirects.push(target);
				if (!diverted.includes(target)) diverted.push(target);
			}
			return end;
		};
		while (i < n) {
			const c = s[i];
			if (c === "\\") {
				word += s.slice(i, i + 2);
				i += 2;
			} else if (c === "'") {
				i = skipSingle(i);
				word += "''";
			} else if (c === '"') {
				i = skipDouble(i);
				word += '""';
			} else if (c === "`") {
				i = skipBacktick(i);
				word += "``";
			} else if (c === "#" && !word) {
				const end = s.indexOf("\n", i);
				i = end === -1 ? n : end;
			} else if (c === "$" && s.startsWith("$((", i)) {
				i = skipArith(i + 1);
				word += "$(())";
			} else if (c === "$" && s[i + 1] === "(") {
				i = scan(i + 2, true, record);
				word += "$()";
			} else if (c === "$" && s[i + 1] === "{") {
				i = skipBrace(i + 1);
				word += "${}";
			} else if (c === "$" && s[i + 1] === "!") {
				note("$!");
				word += "$!";
				i += 2;
			} else if (c === "(" && s[i + 1] === "(" && !word && commandPos) {
				i = skipArith(i); // (( arithmetic ))
				word = "(())";
			} else if (c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
				const h = readHeredoc(i);
				if (h.delim) heredocs.push({ delim: h.delim, strip: h.strip });
				word += s.slice(i, h.end);
				i = h.end;
			} else if (c === "\n") {
				pushWord();
				commandPos = true;
				i++;
				// Skip pending heredoc bodies, each up to its terminator line.
				for (const h of heredocs.splice(0)) {
					while (i < n) {
						const nl = s.indexOf("\n", i);
						let line = s.slice(i, nl === -1 ? n : nl).replace(/\r$/, "");
						if (h.strip) line = line.replace(/^\t+/, "");
						i = nl === -1 ? n : nl + 1;
						if (line === h.delim) break;
					}
				}
			} else if (c === ">" && s[i + 1] !== "(" && !word.endsWith("<") && !inTest) {
				// > >> >| with an optional fd before it (a word of digits only: 2>, 1>>, or {name}>)
				const fd = /^\d+$/.test(word) ? word : /\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(s.slice(0, i)) ? "{}" : undefined;
				if (fd) word = "";
				else pushWord();
				let j = i + 1;
				if (s[j] === ">" || s[j] === "|") j++;
				i = redirect(j, fd === undefined || fd === "1" ? "out" : fd === "2" ? "err" : "other");
			} else if (c === "&" && s[i + 1] === ">") {
				// &> &>>: stdout and stderr
				pushWord();
				let j = i + 2;
				if (s[j] === ">") j++;
				i = redirect(j, "out");
			} else if (c === "&") {
				const prev = s[i - 1];
				const next = s[i + 1];
				if (next === "&") {
					pushWord();
					commandPos = true;
					i += 2;
				} else if (prev === "|") {
					i++; // |& is a pipe (of stdout and stderr): what follows is in command position
				} else if (next === ">" || prev === ">" || prev === "<") {
					word += c;
					i++;
				} else {
					pushWord();
					note("&");
					commandPos = true;
					i++;
				}
			} else if (c === "(") {
				pushWord();
				parens++;
				commandPos = true;
				i++;
			} else if (c === ")") {
				pushWord();
				i++;
				if (inParen && parens === 0) return i;
				parens = Math.max(0, parens - 1);
				commandPos = true;
			} else if (c === ";" || c === "|" || c === "{" || c === "}") {
				pushWord();
				commandPos = true;
				i++;
			} else if (c === " " || c === "\t") {
				pushWord();
				i++;
			} else {
				word += c;
				i++;
			}
		}
		pushWord();
		return n;
	}

	scan(0, false, true);
	return { found, redirects, diverted, tail };
}
