// dv-tools: registers the dv-tools MCP server (fsdbq, covq, objq, fsdbrc and rtlq as tools) for
// every session, and puts the tools' commands on PATH (dv-tools/bin) and the package directory in
// DV_TOOLS for the shell commands pi runs, so skills can call `fsdbq`, `rtlq`, ... by name.
// DV_TOOLS_MCP=0 (or the old DV_DEBUG_MCP=0) leaves the server out. An mcp.json entry named
// "dv-tools" takes precedence, e.g. to run the server on another host over ssh.
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const launcher = join(pkg, "mcp", "dv-tools-mcp");
const bin = join(pkg, "bin");

export default function (pi: ExtensionAPI) {
	// pi's shell commands get a copy of process.env when they start (and subagents inherit it)
	process.env.DV_TOOLS ??= pkg;
	const path = process.env.PATH ?? "";
	if (!path.split(delimiter).includes(bin)) process.env.PATH = path ? bin + delimiter + path : bin;

	if (process.env.DV_TOOLS_MCP === "0" || process.env.DV_DEBUG_MCP === "0") return;
	pi.registerMcpServer("dv-tools", {
		command: launcher,
		// Tools load through tool_search when a session needs them.
		exposure: "deferred",
		// fsdbq sends progress while a long query runs; this caps a silent one.
		timeout: 600,
		description:
			"Simulation debug and RTL queries: FSDB waveforms (fsdb_*), VCD waveforms without Verdi (vcd_*), class objects without a license (obj_*), VCS coverage databases (cov_*), Verdi signal.rc views (fsdb_rc), RTL structure and data flow with slang, no simulation (rtl_*)",
	});
}
