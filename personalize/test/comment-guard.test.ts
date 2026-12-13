import assert from "node:assert/strict";
import { test } from "node:test";

import { rejection } from "../extensions/personalize/comment-guard.ts";

test("rejection: lists the lines and gives the model a way out of a misjudged line", () => {
	const text = rejection("edit", "a.ts", [{ line: 2, comment: "// x", source: "f(); // x" }]);
	assert.match(text, /^personalize: edit of a\.ts rejected: it adds 1 comment line\(s\):\n {2}L2: f\(\); \/\/ x\n/);
	assert.match(text, /If a listed line is code rather than a comment, do not change it to satisfy this check; tell the user, who can run \/comments allow\./);
});
