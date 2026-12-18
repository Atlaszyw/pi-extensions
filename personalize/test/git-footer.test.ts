import assert from "node:assert/strict";
import { test } from "node:test";

const skip = process.env.TUI_KIT_PI ? false : "pi not found (set PI_NODE_MODULES)";
const load = async () => import("../extensions/personalize/git-footer.ts");
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("footer status moves to the end of the first line and leaves other statuses on their line", { skip }, async () => {
	const { installFooterStatus } = await load();
	const statuses = new Map<string, string>([
		["compaction-model", "compact: a/b"],
		["git-status", "git: main ✓"],
	]);
	class FakeFooter {
		footerData = { getExtensionStatuses: () => statuses };
		render(_width: number) {
			return ["~/proj (main)", "↑1 ↓2 $0.000 10%", "compact: a/b git: main ✓"];
		}
	}
	const source = { key: "git-status", text: () => "git: main ✓", style: (s: string) => s };
	assert.equal(installFooterStatus(FakeFooter, source), true);
	const lines = new FakeFooter().render(40);
	assert.equal(lines.length, 3);
	assert.equal(plain(lines[2]), "compact: a/b");
	assert.equal(plain(lines[0]), `~/proj (main)${" ".repeat(16)}git: main ✓`);
});

test("footer status only: the status line disappears and small widths truncate the left side", { skip }, async () => {
	const { installFooterStatus } = await load();
	const statuses = new Map<string, string>([["git-status", "git: main ✓"]]);
	class FakeFooter {
		footerData = { getExtensionStatuses: () => statuses };
		render(_width: number) {
			return ["a very long working directory path here (main)", "stats", "git: main ✓"];
		}
	}
	const source = { key: "git-status", text: () => "git: main ✓", style: (s: string) => s };
	installFooterStatus(FakeFooter, source);
	const wide = new FakeFooter().render(50);
	assert.equal(wide.length, 2);
	assert.equal(plain(wide[0]).endsWith("git: main ✓"), true);
	const narrow = new FakeFooter().render(20);
	assert.equal(plain(narrow[0]).length, 20);
	assert.equal(plain(narrow[0]).endsWith(" git: main ✓"), true);
});
