/**
 * personalize — a home for small pi customizations, one feature per module, sharing one settings
 * file, <agentDir>/personalize.json.
 *
 *   compaction-model.ts   compaction runs on a provider/model of your choice   /compaction-model
 *   capsule.ts            bracket labels ([群聊], [skill], …) drawn as capsules /capsule
 *
 * A new feature is a module exporting register<Feature>(pi, store), called below.
 */
import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { registerCapsule } from "./capsule.ts";
import { registerCompactionModel } from "./compaction-model.ts";
import { fileStore } from "./settings.ts";

export default function personalize(pi: ExtensionAPI) {
	const store = fileStore(
		() => join(getAgentDir(), "personalize.json"),
		// Where the compaction model was kept before this package was personalize.
		() => join(getAgentDir(), "compaction-model.json"),
	);
	registerCompactionModel(pi, store);
	registerCapsule(pi, store);
}
