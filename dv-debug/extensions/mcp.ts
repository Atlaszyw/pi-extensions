// Registers the dv-debug MCP server (fsdbq, objq, covq and fsdbrc as tools) for every
// session. Set DV_DEBUG_MCP=0 to leave it out. An mcp.json entry named
// "dv-debug" takes precedence, e.g. to run the server on another host over ssh.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "mcp", "dv-debug-mcp");

export default function (pi: ExtensionAPI) {
	if (process.env.DV_DEBUG_MCP === "0") return;
	pi.registerMcpServer("dv-debug", {
		command: launcher,
		// Tools load through tool_search when a debug session needs them.
		exposure: "deferred",
		// fsdbq sends progress while a long query runs; this caps a silent one.
		timeout: 600,
		description:
			"Simulation debug: FSDB waveform queries (fsdb_*), class objects without a license (obj_*), VCS coverage database queries (cov_*), Verdi signal.rc views (fsdb_rc)",
	});
}
