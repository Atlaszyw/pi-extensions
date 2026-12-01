#!/usr/bin/env node
/**
 * Register DeepSeek's Anthropic-compatible endpoint in pi as `deepseek-anthropic`,
 * reusing the key of the built-in `deepseek` provider from auth.json.
 *
 *   <agentDir>/auth.json    deepseek            read only: the key you stored (pi /login or by hand)
 *   <agentDir>/models.json  deepseek-anthropic  written: https://api.deepseek.com/anthropic, same key as a string
 *
 * Re-run after changing the key in auth.json. models.json is written with mode 0600
 * because it then holds the key. Other providers in models.json are left untouched.
 *
 * Usage: node scripts/setup-deepseek.mjs [--agent-dir DIR]
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		"agent-dir": { type: "string", default: process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent") },
	},
});
const agentDir = values["agent-dir"];

function readJson(file) {
	if (!existsSync(file)) return {};
	const text = readFileSync(file, "utf8").trim();
	return text ? JSON.parse(text) : {};
}

const authFile = join(agentDir, "auth.json");
const key = readJson(authFile).deepseek?.key;
if (typeof key !== "string" || !key) {
	console.error(`No "deepseek" key in ${authFile}. Add one first, e.g. with /login in pi.`);
	process.exit(1);
}

// Costs/limits are copied from pi's built-in DeepSeek catalog (USD per 1M tokens).
const modelsFile = join(agentDir, "models.json");
const models = readJson(modelsFile);
models.$schema ??= "https://pi.dev/schemas/models.schema.json";
models.providers ??= {};
models.providers["deepseek-anthropic"] = {
	name: "DeepSeek (Anthropic API)",
	baseUrl: "https://api.deepseek.com/anthropic",
	api: "anthropic-messages",
	apiKey: key,
	models: [
		{
			id: "deepseek-v4-flash",
			name: "DeepSeek V4 Flash (Anthropic API)",
			reasoning: false,
			input: ["text"],
			cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
			contextWindow: 1000000,
			maxTokens: 384000,
		},
		{
			id: "deepseek-v4-pro",
			name: "DeepSeek V4 Pro (Anthropic API)",
			reasoning: false,
			input: ["text"],
			cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
			contextWindow: 1000000,
			maxTokens: 384000,
		},
	],
};
writeFileSync(modelsFile, `${JSON.stringify(models, null, 2)}\n`, { mode: 0o600 });
chmodSync(modelsFile, 0o600);

console.log(`models.json -> ${modelsFile} (deepseek-anthropic, key from auth.json deepseek)`);
