import assert from "node:assert/strict";
import { test } from "node:test";

import {
	addedComments,
	applyEdits,
	commentLines,
	judgeChange,
	syntaxFor,
} from "../extensions/personalize/comment-scan.ts";

const lines = (name: string, text: string) => commentLines(text, syntaxFor(name)!).map((c) => c.line);

test("JS: a // in a string or a template literal is not a comment", () => {
	const found = commentLines('const u = "http://x"; // real', syntaxFor("a.js")!);
	assert.deepEqual(
		found.map((c) => [c.line, c.comment]),
		[[1, "// real"]],
	);
	assert.deepEqual(lines("a.ts", "const t = `a // b`;"), []);
});

test("a block comment counts on every line it spans", () => {
	assert.deepEqual(lines("a.c", "/* a\n b\n */\nx();"), [1, 2, 3]);
});

test("SystemVerilog: sized literals and strings are not comments", () => {
	assert.deepEqual(lines("a.sv", "assign a = 8'hFF; // c"), [1]);
	assert.deepEqual(lines("a.sv", '$display("// no");'), []);
});

test("Rust: lifetimes are not strings; /// doc comments are comments", () => {
	assert.deepEqual(lines("a.rs", "fn f<'a>(x: &'a str) {}"), []);
	assert.deepEqual(lines("a.rs", "/// doc"), [1]);
});

test("shell: # starts a comment only at line start or after a blank", () => {
	assert.deepEqual(lines("a.sh", "echo $# ${#arr[@]} a#b"), []);
	assert.deepEqual(lines("a.sh", "echo hi # c"), [1]);
	assert.deepEqual(lines("a.sh", "# full"), [1]);
});

test("Python: a docstring is a comment, a triple-quoted value and a # in a string are not", () => {
	const text = 'def f():\n    """doc\n    more\n    """\n    x = """not doc"""\n    s = "#no"';
	assert.deepEqual(lines("a.py", text), [2, 3, 4]);
});

test("directives are not comments", () => {
	assert.deepEqual(lines("a.py", "#!/usr/bin/env python3\nx = 1"), []);
	assert.deepEqual(lines("a.py", "x = 1  # noqa: E501"), []);
	assert.deepEqual(lines("a.ts", "// eslint-disable-next-line\nx();"), []);
	assert.deepEqual(lines("a.sv", "// synopsys translate_off"), []);
	assert.deepEqual(lines("a.py", "# -*- coding: utf-8 -*-"), []);
	assert.deepEqual(lines("a.ts", "// @ts-expect-error"), []);
});

test("HTML, Lua and SQL comments", () => {
	assert.deepEqual(lines("a.html", "<p>a</p> <!-- c -->"), [1]);
	assert.deepEqual(lines("a.lua", "--[[ a\n b ]]\nx = 1 -- c"), [1, 2, 3]);
	assert.deepEqual(lines("a.sql", "select '--no' -- c"), [1]);
});

test("syntaxFor: code files by extension or name, everything else none", () => {
	for (const name of ["a/b.ts", "Makefile", "X.PY", "dir/Dockerfile", "rtl/top.sv"]) assert.ok(syntaxFor(name), name);
	for (const name of ["x.md", "x.json", "notes.txt", "noext"]) assert.equal(syntaxFor(name), undefined, name);
});

test("applyEdits: each edit against the original, CRLF tolerated, ambiguous or missing text refused", () => {
	assert.equal(
		applyEdits("a\nb\nc\n", [
			{ oldText: "a", newText: "A" },
			{ oldText: "c", newText: "C" },
		]),
		"A\nb\nC\n",
	);
	assert.equal(applyEdits("a\r\nb\r\n", [{ oldText: "a\nb", newText: "x" }]), "x\n");
	assert.equal(applyEdits("a\nb\n", [{ oldText: "z", newText: "y" }]), undefined);
	assert.equal(applyEdits("a\na\n", [{ oldText: "a", newText: "y" }]), undefined);
});

test("addedComments: rewording or removing is fine, a new line is reported with its line number", () => {
	const py = syntaxFor("a.py")!;
	assert.deepEqual(addedComments("# old\nx = 1\n", "# new\nx = 1\n", py), []);
	assert.deepEqual(addedComments("# old\nx = 1\n", "x = 1\n", py), []);
	const added = addedComments("x = 1\n", "# why\nx = 1\n", py);
	assert.deepEqual(
		added.map((c) => [c.line, c.source]),
		[[1, "# why"]],
	);
	assert.equal(addedComments(undefined, "x = 1  # c\n", py).length, 1);
	assert.equal(addedComments("# same\nx = 1\n", "# same\nx = 1\n# same\n", py).length, 1);
});

test("judgeChange: non-code files pass; edits and writes of code are judged", () => {
	assert.deepEqual(judgeChange("x.md", "a\n", { kind: "write", content: "a\n<!-- c -->\n" }), []);
	assert.equal(
		judgeChange("a.py", "x = 1\n", { kind: "edit", edits: [{ oldText: "x = 1", newText: "# c\nx = 1" }] }).length,
		1,
	);
	assert.equal(
		judgeChange("a.ts", "let x = 1;\n", { kind: "edit", edits: [{ oldText: "let  x = 1;", newText: "// c\nlet x = 2;" }] }).length,
		1,
		"text that does not match the file falls back to comparing the edit's own texts",
	);
	assert.deepEqual(
		judgeChange("a.ts", "let x = 1;\n", { kind: "edit", edits: [{ oldText: "let  x = 1;", newText: "let x = 2;" }] }),
		[],
	);
	assert.deepEqual(judgeChange("a.ts", undefined, { kind: "edit", edits: [{ oldText: "a", newText: "// c" }] }), []);
	assert.equal(judgeChange("new.ts", undefined, { kind: "write", content: "// c\nexport const a = 1;\n" }).length, 1);
});

test("JS/TS: an escaped slash in a regex literal is not a comment", () => {
	assert.deepEqual(lines("a.ts", 'const r = p.replace(/^\\//, "");'), []);
	assert.deepEqual(lines("a.ts", "const parts = s.split(/\\//);"), []);
	assert.deepEqual(lines("a.js", "const url = /^https?:\\/\\//;"), []);
});

test("Python: a triple-quoted string inside brackets is a value, not a docstring", () => {
	const dedent = 'def test_parse():\n    src = textwrap.dedent(\n        """\\\n        a = 1\n        """\n    )';
	assert.deepEqual(lines("a.py", dedent), []);
	assert.deepEqual(lines("a.py", 'cur.execute(\n    """SELECT 1"""\n)'), []);
	assert.deepEqual(lines("a.py", 'def f():\n    """Doc."""\n    return 1'), [2]);
});

test("HDL, magic and lint directives are not comments", () => {
	for (const [name, text] of [
		["a.sv", "// synthesis translate_off"],
		["a.sv", "// coverage off"],
		["a.sv", "//VCS coverage off"],
		["a.sv", "// spyglass disable_block W123"],
		["a.sv", "// verilog_lint: waive line-length"],
		["a.vhd", "-- synthesis translate_off"],
		["a.ts", '/// <reference types="node" />'],
		["a.rb", "# frozen_string_literal: true"],
		["a.hs", "{-# LANGUAGE GADTs #-}"],
		["a.go", "// +build linux"],
		["a.go", "//export Foo"],
		["a.c", "case 1: /* fallthrough */"],
		["a.py", "# ruff: noqa"],
		["a.py", "x = 1  # NOQA"],
		["a.py", "x = run(cmd)  # nosec"],
		["a.sol", "// SPDX-License-Identifier: MIT"],
		["a.js", "const a = /*#__PURE__*/ f();"],
		["a.js", 'import(/* webpackChunkName: "x" */ "./x");'],
	]) {
		assert.deepEqual(lines(name, text), [], `${name}: ${text}`);
	}
});

test("directive words must stand alone", () => {
	assert.deepEqual(lines("a.ts", "// regional settings"), [1]);
	assert.deepEqual(lines("a.py", "# pragmatic choice"), [1]);
	assert.deepEqual(lines("a.go", "// export the value"), [1]);
});

test("shell: a heredoc body is data, not code", () => {
	const text = "cat > run.sh <<'EOF'\n#!/bin/bash\nvcs -f files.f # flags\nEOF\necho done # c";
	assert.deepEqual(lines("a.sh", text), [5]);
	assert.deepEqual(lines("a.sh", "cat <<-EOF\n\t# not a comment\n\tEOF\n# real"), [4]);
	assert.deepEqual(lines("a.sh", 'cat <<"END" > x.c\n#include <stdio.h>\nEND'), []);
	assert.deepEqual(lines("a.sh", 'cat <<< "x" # c'), [1]);
});
