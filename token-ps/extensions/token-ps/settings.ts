import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const TPS_METRICS = ["both", "decode", "e2e"] as const;
export type TpsMetric = (typeof TPS_METRICS)[number];

export interface TpsSettings {
	enabled?: boolean;
	metric?: TpsMetric;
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

function checkSettings(file: string, data: Record<string, unknown>): TpsSettings {
	const result: TpsSettings = {};
	if (data.enabled !== undefined) {
		if (typeof data.enabled !== "boolean") {
			throw new Error(`Invalid ${file}: "enabled" must be a boolean`);
		}
		result.enabled = data.enabled;
	}
	if (data.metric !== undefined) {
		if (!(TPS_METRICS as readonly unknown[]).includes(data.metric)) {
			throw new Error(`Invalid ${file}: "metric" must be "both", "decode", or "e2e"`);
		}
		result.metric = data.metric as TpsMetric;
	}
	return result;
}

export function loadTpsSettings(file: string): TpsSettings {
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

export function updateTpsSettings(file: string, patch: TpsSettings): TpsSettings {
	const raw = readObject(file) ?? {};
	checkSettings(file, raw);
	const next: Record<string, unknown> = { ...raw };
	if ("enabled" in patch) {
		if (patch.enabled === undefined) delete next.enabled;
		else next.enabled = patch.enabled;
	}
	if ("metric" in patch) {
		if (patch.metric === undefined) delete next.metric;
		else next.metric = patch.metric;
	}
	const settings = checkSettings(file, next);
	writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
	return settings;
}
