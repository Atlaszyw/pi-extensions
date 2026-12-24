import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { registerOutputGuard } from "./guard.ts";

export default function outputGuard(pi: ExtensionAPI) {
	registerOutputGuard(pi, () => join(getAgentDir(), "output-guard.json"));
}
