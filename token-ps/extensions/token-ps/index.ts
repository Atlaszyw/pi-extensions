import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { registerTokenPs } from "./extension.ts";

export default function tokenPs(pi: ExtensionAPI) {
	registerTokenPs(pi, () => join(getAgentDir(), "token-ps.json"));
}
