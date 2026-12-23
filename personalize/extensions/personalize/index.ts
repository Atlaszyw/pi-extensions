/**
 * personalize — a home for small pi customizations, one feature per module, sharing one settings
 * file, <agentDir>/personalize.json.
 *
 *   compaction-model.ts   compaction runs on a provider/model of your choice   /compaction-model
 *   open-sessions.ts      a session open in another pi is not resumed            (no command)
 *   comment-guard.ts      an edit or write that adds comments to code is rejected  /comments
 *
 * A new feature is a module exporting register<Feature>(pi, store), called below.
 */
import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FooterComponent, getAgentDir } from "@earendil-works/pi-coding-agent";

import { registerCommentGuard } from "./comment-guard.ts";
import { registerCompactionModel } from "./compaction-model.ts";
import { registerEarlyCompaction } from "./early-compaction.ts";
import { registerExitCommand } from "./exit-command.ts";
import { installFooterStatus } from "./git-footer.ts";
import { registerGitStatus } from "./git-status.ts";
import { registerOpenSessions } from "./open-sessions.ts";
import { fileStore } from "./settings.ts";

export default function personalize(pi: ExtensionAPI) {
	const store = fileStore(
		() => join(getAgentDir(), "personalize.json"),
		// Where the compaction model was kept before this package was personalize.
		() => join(getAgentDir(), "compaction-model.json"),
	);
	const early = registerEarlyCompaction(pi);
	const summarizer = registerCompactionModel(pi, store, early.takeReady);
	early.setSummarizer(summarizer);
	registerOpenSessions(pi, () => join(getAgentDir(), "open-sessions"));
	registerCommentGuard(pi, store);
	registerExitCommand(pi);
	const gitStatus = registerGitStatus(pi);
	installFooterStatus(FooterComponent, { key: "git-status", text: gitStatus.text, style: gitStatus.style });
}
