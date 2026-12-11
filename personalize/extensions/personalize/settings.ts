/**
 * The personalize package's one settings file, `<agentDir>/personalize.json`. Pure: no pi
 * imports, so it can be unit-tested with plain `node --test`.
 *
 *   {
 *     "compactionModel": "provider/model[:thinking]",
 *     "capsule": { "enabled": true, "style": "round" }
 *   }
 *
 * Older versions kept the compaction model in `<agentDir>/compaction-model.json` as
 * `{ "model": ... }`. That file is still read when personalize.json does not name a model, and
 * the first save folds it in and deletes it, so a later reset cannot bring the old value back.
 * A legacy file that cannot be read is ignored, and left in place for the user to look at.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const CAPSULE_STYLES = ["round", "half", "block"] as const;
export type CapsuleStyle = (typeof CAPSULE_STYLES)[number];

export interface CapsuleSettings {
	enabled?: boolean;
	style?: CapsuleStyle;
}

export interface Settings {
	/** `provider/model[:thinking]`; absent means "use the conversation model" (pi default). */
	compactionModel?: string;
	capsule?: CapsuleSettings;
}

export function isCapsuleStyle(value: unknown): value is CapsuleStyle {
	return typeof value === "string" && (CAPSULE_STYLES as readonly string[]).includes(value);
}

function readJsonObject(file: string): Record<string, unknown> | undefined {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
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
	return parsed as Record<string, unknown>;
}

function checkSettings(file: string, data: Record<string, unknown>): Settings {
	const out: Settings = {};
	const model = data.compactionModel;
	if (model !== undefined) {
		if (typeof model !== "string") throw new Error(`Invalid ${file}: "compactionModel" must be a string`);
		if (model.trim()) out.compactionModel = model;
	}
	const capsule = data.capsule;
	if (capsule !== undefined) {
		if (typeof capsule !== "object" || capsule === null || Array.isArray(capsule)) {
			throw new Error(`Invalid ${file}: "capsule" must be an object`);
		}
		const { enabled, style } = capsule as Record<string, unknown>;
		if (enabled !== undefined && typeof enabled !== "boolean") {
			throw new Error(`Invalid ${file}: "capsule.enabled" must be true or false`);
		}
		if (style !== undefined && !isCapsuleStyle(style)) {
			throw new Error(`Invalid ${file}: "capsule.style" must be one of ${CAPSULE_STYLES.join(", ")}`);
		}
		out.capsule = { ...(enabled === undefined ? {} : { enabled }), ...(style === undefined ? {} : { style }) };
	}
	return out;
}

/** The legacy file's model; `ok` is false when the file exists but cannot be read. */
function readLegacy(legacyFile: string | undefined): { model?: string; ok: boolean } {
	if (!legacyFile) return { ok: true };
	let data: Record<string, unknown> | undefined;
	try {
		data = readJsonObject(legacyFile);
	} catch {
		return { ok: false };
	}
	const model = data?.model;
	if (model !== undefined && typeof model !== "string") return { ok: false };
	return model?.trim() ? { model, ok: true } : { ok: true };
}

/** Read the settings; a missing file is empty settings. Throws with the file's name when it is malformed. */
export function loadSettings(file: string, legacyFile?: string): Settings {
	const data = readJsonObject(file);
	const settings = data ? checkSettings(file, data) : {};
	if (settings.compactionModel === undefined) {
		const legacy = readLegacy(legacyFile).model;
		if (legacy) settings.compactionModel = legacy;
	}
	return settings;
}

/**
 * Change some settings and keep the rest, keys this version does not know included. `undefined`
 * in the patch removes a key. The legacy file's model is folded in first, then the legacy file goes.
 */
export function updateSettings(file: string, patch: Settings, legacyFile?: string): Settings {
	const raw = readJsonObject(file) ?? {};
	const current = loadSettings(file, legacyFile);
	const next: Record<string, unknown> = { ...raw };

	if (current.compactionModel !== undefined) next.compactionModel = current.compactionModel;
	if ("compactionModel" in patch) {
		if (patch.compactionModel?.trim()) next.compactionModel = patch.compactionModel.trim();
		else delete next.compactionModel;
	}
	if ("capsule" in patch) {
		if (patch.capsule === undefined) delete next.capsule;
		else {
			const merged: Record<string, unknown> = { ...((raw.capsule as object) ?? {}), ...patch.capsule };
			for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
			next.capsule = merged;
		}
	}

	const settings = checkSettings(file, next);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
	if (legacyFile && existsSync(legacyFile) && readLegacy(legacyFile).ok) rmSync(legacyFile, { force: true });
	return settings;
}

/** Where the features read and write their settings; paths are looked up on every call. */
export interface SettingsStore {
	file(): string;
	load(): Settings;
	update(patch: Settings): Settings;
}

export function fileStore(file: () => string, legacyFile?: () => string | undefined): SettingsStore {
	return {
		file,
		load: () => loadSettings(file(), legacyFile?.()),
		update: (patch) => updateSettings(file(), patch, legacyFile?.()),
	};
}
