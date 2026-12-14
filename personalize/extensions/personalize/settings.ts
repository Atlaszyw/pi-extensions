/**
 * The personalize package's one settings file, `<agentDir>/personalize.json`. Pure: no pi
 * imports, so it can be unit-tested with plain `node --test`.
 *
 *   {
 *     "compactionModel": "provider/model[:thinking]",
 *     "comments": "block"
 *   }
 *
 * Keys this version does not know are kept as they are, such as "capsule" from versions that drew
 * bracket labels as capsules.
 *
 * Older versions kept the compaction model in `<agentDir>/compaction-model.json` as
 * `{ "model": ... }`. That file is still read when personalize.json does not name a model, and
 * the first save folds it in and deletes it, so a later reset cannot bring the old value back.
 * A legacy file that cannot be read is ignored, and left in place for the user to look at.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const COMMENT_MODES = ["block", "allow"] as const;
export type CommentMode = (typeof COMMENT_MODES)[number];

export interface Settings {
	/** `provider/model[:thinking]`; absent means "use the conversation model" (pi default). */
	compactionModel?: string;
	/** Whether edits that add comments to code are rejected; absent means block. */
	comments?: CommentMode;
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
	const comments = data.comments;
	if (comments !== undefined) {
		if (!(COMMENT_MODES as readonly unknown[]).includes(comments)) {
			throw new Error(`Invalid ${file}: "comments" must be "block" or "allow"`);
		}
		out.comments = comments as CommentMode;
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

let writeSeq = 0;

function writeAtomic(file: string, text: string): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${++writeSeq}.tmp`;
	try {
		writeFileSync(tmp, text);
		renameSync(tmp, file);
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

/**
 * Change some settings and keep the rest, keys this version does not know included. `undefined`
 * in the patch removes a key. The legacy file's model is folded in first, then the legacy file goes.
 */
export function updateSettings(file: string, patch: Settings, legacyFile?: string): Settings {
	const raw = readJsonObject(file) ?? {};
	const current = checkSettings(file, raw);
	if (current.compactionModel === undefined) {
		const legacy = readLegacy(legacyFile).model;
		if (legacy) current.compactionModel = legacy;
	}
	const next: Record<string, unknown> = { ...raw };

	if (current.compactionModel !== undefined) next.compactionModel = current.compactionModel;
	if ("compactionModel" in patch) {
		if (patch.compactionModel?.trim()) next.compactionModel = patch.compactionModel.trim();
		else delete next.compactionModel;
	}
	if ("comments" in patch) {
		if (patch.comments === undefined) delete next.comments;
		else next.comments = patch.comments;
	}

	const settings = checkSettings(file, next);
	writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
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
