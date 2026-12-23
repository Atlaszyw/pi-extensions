import assert from "node:assert/strict";
import { test } from "node:test";

import { registerExitCommand } from "../extensions/personalize/exit-command.ts";

test("/exit is registered and shuts pi down like /quit", async () => {
	let registered: { name: string; description?: string; handler: (args: string, ctx: any) => unknown } | undefined;
	const pi = {
		registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: any) => unknown }) {
			registered = { name, ...options };
		},
	};
	registerExitCommand(pi as any);
	assert.equal(registered?.name, "exit");
	assert.match(registered?.description ?? "", /quit/i);

	let shutdowns = 0;
	await registered?.handler("", { shutdown: () => shutdowns++ });
	assert.equal(shutdowns, 1);
});
