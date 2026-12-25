/**
 * Lets the unit tests import pi's packages (@earendil-works/pi-tui, ...) from the pi installed on
 * this machine, as pi itself provides them to extensions: `node --import ./test/pi-modules.mjs`.
 * Looks in $PI_NODE_MODULES, then pi's managed install (${PI_CODING_AGENT_DIR:-~/.pi/agent}/install),
 * then up from the real path of `pi` on PATH. When found, sets TUI_KIT_PI to that node_modules
 * directory; tests that need pi skip themselves when it is not set. Node versions without
 * module.registerHooks use the off-thread hook in pi-resolve-hook.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as nodeModule from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const hasPi = (dir) => !!dir && existsSync(join(dir, "@earendil-works", "pi-tui", "package.json"));

function findPiModules() {
	if (hasPi(process.env.PI_NODE_MODULES)) return process.env.PI_NODE_MODULES;
	const agent = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	try {
		const version = readFileSync(join(agent, "install", "current-version"), "utf8").trim();
		const dir = join(agent, "install", "releases", version, "node_modules");
		if (hasPi(dir)) return dir;
	} catch {
		// No managed install.
	}
	try {
		let dir = dirname(realpathSync(execFileSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).trim()));
		for (let i = 0; i < 8; i++) {
			if (hasPi(join(dir, "node_modules"))) return join(dir, "node_modules");
			dir = dirname(dir);
		}
	} catch {
		// No pi on PATH.
	}
	return undefined;
}

const modules = findPiModules();
if (modules) {
	process.env.TUI_KIT_PI = modules;
	const parentURL = pathToFileURL(join(dirname(modules), "index.js")).href;
	if (nodeModule.registerHooks) {
		nodeModule.registerHooks({
			resolve: (specifier, context, next) =>
				next(specifier, specifier.startsWith("@earendil-works/") || specifier === "typebox" ? { ...context, parentURL } : context),
		});
	} else {
		nodeModule.register("./pi-resolve-hook.mjs", import.meta.url, { data: { parentURL } });
	}
}
