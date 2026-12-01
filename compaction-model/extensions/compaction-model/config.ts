/**
 * Pure helpers for the compaction-model extension: no pi imports, so they can be
 * unit-tested with plain `node --test`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface ModelRef {
	provider: string;
	modelId: string;
	/** Thinking level for the summarization request; undefined means the extension default. */
	thinkingLevel?: ThinkingLevel;
}

const FORMAT_HINT = 'expected "provider/model" or "provider/model:<thinking>"';

function isThinkingLevel(value: string): value is ThinkingLevel {
	return (THINKING_LEVELS as readonly string[]).includes(value);
}

/**
 * Parse `provider/model[:thinking]`. The model id may contain further slashes
 * (OpenRouter style) and colons (Ollama style); a trailing `:x` is only taken as a
 * thinking level when `x` is a known level.
 */
export function parseModelRef(input: string): ModelRef {
	let rest = input.trim();
	let thinkingLevel: ThinkingLevel | undefined;
	const colon = rest.lastIndexOf(":");
	if (colon !== -1) {
		const suffix = rest.slice(colon + 1);
		if (isThinkingLevel(suffix)) {
			thinkingLevel = suffix;
			rest = rest.slice(0, colon);
		}
	}
	const slash = rest.indexOf("/");
	const provider = slash === -1 ? "" : rest.slice(0, slash);
	const modelId = slash === -1 ? "" : rest.slice(slash + 1);
	if (!provider || !modelId) {
		throw new Error(`Invalid model reference ${JSON.stringify(input)}: ${FORMAT_HINT}`);
	}
	return { provider, modelId, thinkingLevel };
}

export function formatModelRef(ref: ModelRef): string {
	const base = `${ref.provider}/${ref.modelId}`;
	return ref.thinkingLevel ? `${base}:${ref.thinkingLevel}` : base;
}

/** On-disk schema of `<agentDir>/compaction-model.json`. */
export interface StoredConfig {
	/** `provider/model[:thinking]`; absent means "use the conversation model" (pi default). */
	model?: string;
}

export function loadConfig(file: string): StoredConfig {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw err;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (err) {
		throw new Error(`Cannot parse ${file}: ${(err as Error).message}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Cannot parse ${file}: expected a JSON object`);
	}
	const model = (parsed as Record<string, unknown>).model;
	if (model !== undefined && typeof model !== "string") {
		throw new Error(`Invalid ${file}: "model" must be a string`);
	}
	return model === undefined ? {} : { model };
}

export function saveConfig(file: string, config: StoredConfig): void {
	mkdirSync(dirname(file), { recursive: true });
	const data: StoredConfig = config.model ? { model: config.model } : {};
	writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

export type SpecSource = "flag" | "env" | "config" | "default";

/** Pick the effective model spec: CLI flag > environment variable > config file > pi default. */
export function resolveModelSpec(inputs: { flag?: unknown; env?: unknown; config?: unknown }): {
	spec: string | undefined;
	source: SpecSource;
} {
	const candidates: [SpecSource, unknown][] = [
		["flag", inputs.flag],
		["env", inputs.env],
		["config", inputs.config],
	];
	for (const [source, value] of candidates) {
		if (typeof value === "string" && value.trim()) return { spec: value.trim(), source };
	}
	return { spec: undefined, source: "default" };
}

/**
 * Thinking levels pi would offer for a model, following models.json semantics:
 * off..high are on unless mapped to null; xhigh/max are opt-in via a string mapping.
 */
export function supportedThinkingLevels(model: {
	reasoning?: boolean;
	thinkingLevelMap?: Record<string, string | null | undefined>;
}): ThinkingLevel[] {
	if (!model.reasoning) return ["off"];
	const map = model.thinkingLevelMap ?? {};
	const levels: ThinkingLevel[] = ["off"];
	for (const level of ["minimal", "low", "medium", "high"] as const) {
		if (map[level] !== null) levels.push(level);
	}
	for (const level of ["xhigh", "max"] as const) {
		if (typeof map[level] === "string") levels.push(level);
	}
	return levels;
}

export interface FileLists {
	readFiles: string[];
	modifiedFiles: string[];
}

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/**
 * pi only carries read/modified file lists forward from *pi-generated* compactions
 * (`fromHook !== true`). Summaries this extension writes are hook-generated, so we
 * recover their lists ourselves from the latest compaction on the branch.
 */
export function collectPreviousFileLists(branchEntries: readonly unknown[]): FileLists {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i] as { type?: unknown; fromHook?: unknown; details?: unknown } | null;
		if (entry?.type !== "compaction") continue;
		if (entry.fromHook !== true) break;
		const details = (entry.details ?? {}) as Record<string, unknown>;
		return { readFiles: stringsOf(details.readFiles), modifiedFiles: stringsOf(details.modifiedFiles) };
	}
	return { readFiles: [], modifiedFiles: [] };
}
