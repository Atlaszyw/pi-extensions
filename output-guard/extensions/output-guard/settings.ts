import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const GUARD_MODES = ["block", "allow"] as const;
export type GuardMode = (typeof GUARD_MODES)[number];

export interface GuardSettings {
	mode?: GuardMode;
}

function readObject(file: string): Record<string, unknown> | undefined {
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

function checkSettings(file: string, data: Record<string, unknown>): GuardSettings {
	const mode = data.mode;
	if (mode === undefined) return {};
	if (!(GUARD_MODES as readonly unknown[]).includes(mode)) {
		throw new Error(`Invalid ${file}: "mode" must be "block" or "allow"`);
	}
	return { mode: mode as GuardMode };
}

export function loadGuardSettings(file: string): GuardSettings {
	const data = readObject(file);
	return data ? checkSettings(file, data) : {};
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

export function updateGuardSettings(file: string, patch: GuardSettings): GuardSettings {
	const raw = readObject(file) ?? {};
	checkSettings(file, raw);
	const next: Record<string, unknown> = { ...raw };
	if ("mode" in patch) {
		if (patch.mode === undefined) delete next.mode;
		else next.mode = patch.mode;
	}
	const settings = checkSettings(file, next);
	writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
	return settings;
}
