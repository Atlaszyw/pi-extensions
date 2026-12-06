/** Unit test of the group chat runtime's session restore (plain node, no pi): node --test test/groupchat.test.ts */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { GroupChat, GROUP_MESSAGE_TYPE, GROUP_STATE_ENTRY, type GroupHost } from "../extensions/intercom/groupchat.ts";

test("restore ignores group names that are not valid", () => {
	const root = mkdtempSync(join(tmpdir(), "intercom-groupchat-"));
	try {
		const selfId = "self-1";
		const host = {
			root,
			selfId,
			print: false,
			idle: () => false,
			noteWake: () => {},
			stopped: () => false,
			peers: () => [],
			saveGroups: async () => {},
			refreshStatus: () => {},
			notify: () => {},
			reportError: () => {},
		} as unknown as GroupHost;
		const chat = new GroupChat(host, {
			pollMs: 1000,
			timing: { quietMs: 300, maxWaitMs: 1500, wakeGapMs: 2000, maxWakes: 3 },
		});
		const join = (group: string) => ({
			type: "custom",
			customType: GROUP_STATE_ENTRY,
			data: { v: 1, sid: selfId, op: "join", group, seen: [] },
		});
		chat.restore([
			join("../sessions"),
			join("Design"),
			join("#ops"),
			join(" team"),
			join("design"),
			{
				type: "custom_message",
				customType: GROUP_MESSAGE_TYPE,
				details: { v: 1, sid: selfId, seen: { "../sessions": ["x"] }, summary: "" },
			},
		]);
		assert.deepEqual(chat.joined(), ["design"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
