// Smoke test of the pi extension with a stand-in for pi: node --experimental-strip-types --no-warnings test/test_extension.mjs
import { strict as assert } from "node:assert";
import { delimiter, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = await import(new URL("../extensions/dv-tools.ts", import.meta.url));
delete process.env.DV_TOOLS;
process.env.PATH = "/usr/bin:/bin"; // the test's own PATH: a pi shell already has dv-tools/bin on it
delete process.env.DV_TOOLS_MCP;
delete process.env.DV_DEBUG_MCP;

const calls = [];
mod.default({ registerMcpServer: (name, cfg) => calls.push([name, cfg]) });
assert.equal(calls.length, 1);
assert.equal(calls[0][0], "dv-tools");
assert.equal(calls[0][1].command, join(pkg, "mcp", "dv-tools-mcp"));
assert.equal(process.env.DV_TOOLS, pkg);
assert.equal(process.env.PATH.split(delimiter)[0], join(pkg, "bin"));

mod.default({ registerMcpServer: () => {} }); // a second load adds bin/ once
assert.equal(process.env.PATH.split(delimiter).filter((p) => p === join(pkg, "bin")).length, 1);

process.env.PATH = ["/first", join(pkg, "bin"), "/usr/bin"].join(delimiter); // already there, not first: left as is
mod.default({ registerMcpServer: () => {} });
assert.equal(process.env.PATH, ["/first", join(pkg, "bin"), "/usr/bin"].join(delimiter));

process.env.DV_TOOLS = "/elsewhere"; // a DV_TOOLS the user set wins
mod.default({ registerMcpServer: () => {} });
assert.equal(process.env.DV_TOOLS, "/elsewhere");

for (const off of ["DV_TOOLS_MCP", "DV_DEBUG_MCP"]) {
	process.env[off] = "0";
	const none = [];
	mod.default({ registerMcpServer: (name) => none.push(name) });
	assert.equal(none.length, 0, off);
	delete process.env[off];
}
console.log("ok");
