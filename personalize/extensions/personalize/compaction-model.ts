/**
 * Feature: run pi's context compaction with a provider/model of your choice.
 *
 * pi normally summarizes with the current conversation model. This extension hooks
 * `session_before_compact` and calls pi's own `compact()` with another model, so the
 * summary format, split-turn handling and file tracking stay identical to the default.
 *
 * Selection (first match wins):
 *   1. CLI flag            pi --compaction-model provider/model[:thinking]
 *   2. Environment         PI_COMPACTION_MODEL=provider/model[:thinking]
 *   3. Settings file       "compactionModel" in <agentDir>/personalize.json, set with /compaction-model
 *   4. Nothing set         pi's default (conversation model)
 *
 * If the chosen model is missing, has no credentials, or its request fails, the
 * extension warns and lets pi fall back to the default compaction.
 */
import type { ExtensionAPI, ExtensionContext, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { compact } from "@earendil-works/pi-coding-agent";

import {
	collectPreviousFileLists,
	formatModelRef,
	type ModelRef,
	parseModelRef,
	resolveModelSpec,
	type SpecSource,
	supportedThinkingLevels,
	type ThinkingLevel,
} from "./model-ref.ts";
import type { SettingsStore } from "./settings.ts";

const NAME = "compaction-model";
const ENV_VAR = "PI_COMPACTION_MODEL";
/** Summaries rarely benefit from reasoning; keep them cheap unless a level is given. */
const DEFAULT_THINKING: ThinkingLevel = "off";
const FOLLOW_LABEL = "(follow the conversation model / pi default)";
const RESET_WORDS = new Set(["default", "reset", "off", "none", "clear"]);

const SOURCE_LABEL: Record<SpecSource, string> = {
	flag: `--${NAME} flag`,
	env: `${ENV_VAR} environment variable`,
	config: "personalize.json",
	default: "not set",
};

type Model = NonNullable<ExtensionContext["model"]>;
export type Preparation = Parameters<typeof compact>[0];
export type CompactionResult = Awaited<ReturnType<typeof compact>>;
type RequestAuth = { apiKey?: string; headers?: Record<string, string>; baseUrl?: string; env?: Record<string, string> };

export interface CompactionSummarizer {
	summarize(preparation: Preparation, ctx: ExtensionContext, signal?: AbortSignal): Promise<CompactionResult>;
}

async function runCompact(
	ctx: ExtensionContext,
	preparation: Preparation,
	model: Model,
	auth: RequestAuth,
	ref: ModelRef | undefined,
	signal: AbortSignal | undefined,
	customInstructions?: string,
): Promise<{ result: CompactionResult; label: string; thinkingLevel: ThinkingLevel }> {
	const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;
	const wanted = ref?.thinkingLevel ?? DEFAULT_THINKING;
	const thinkingLevel = supportedThinkingLevels(model).includes(wanted) ? wanted : "off";
	const label = formatModelRef({ provider: model.provider, modelId: model.id });
	const result = await compact(
		preparation,
		requestModel,
		auth.apiKey,
		auth.headers,
		customInstructions,
		signal,
		thinkingLevel,
		(m, context, options) => ctx.modelRegistry.streamSimple(m, context, options),
		auth.env,
	);
	return { result, label, thinkingLevel };
}

export type ReadyCompactionHook = (event: SessionBeforeCompactEvent, ctx: ExtensionContext) => Promise<CompactionResult | undefined>;

export function registerCompactionModel(pi: ExtensionAPI, store: SettingsStore, takeReady?: ReadyCompactionHook): CompactionSummarizer {
	/** Model refs offered by argument completion; refreshed whenever we see a context. */
	let completionRefs: string[] = [];

	pi.registerFlag(NAME, {
		description: "Model used for context compaction, as provider/model[:thinking]",
		type: "string",
	});

	function readConfiguredSpec(): string | undefined {
		return store.load().compactionModel;
	}

	function currentSpec(): { spec: string | undefined; source: SpecSource } {
		let config: string | undefined;
		try {
			config = readConfiguredSpec();
		} catch {
			config = undefined; // reported by describeState / the command
		}
		return resolveModelSpec({ flag: pi.getFlag(NAME), env: process.env[ENV_VAR], config });
	}

	type Resolved = { ok: true; ref: ModelRef; model: Model } | { ok: false; error: string };

	function resolve(ctx: ExtensionContext, spec: string): Resolved {
		let ref: ModelRef;
		try {
			ref = parseModelRef(spec);
		} catch (err) {
			return { ok: false, error: (err as Error).message };
		}
		const model = ctx.modelRegistry.find(ref.provider, ref.modelId);
		if (!model) return { ok: false, error: `no model ${ref.provider}/${ref.modelId}` };
		return { ok: true, ref, model };
	}

	function refreshCompletions(ctx: ExtensionContext) {
		completionRefs = ctx.modelRegistry.getAvailable().map((m) => `${m.provider}/${m.id}`);
	}

	function updateStatus(ctx: ExtensionContext) {
		const { spec } = currentSpec();
		ctx.ui.setStatus(NAME, spec ? `compact: ${spec}` : undefined);
	}

	function describeState(ctx: ExtensionContext): string {
		let configNote = "";
		try {
			readConfiguredSpec();
		} catch (err) {
			configNote = `\nInvalid settings file: ${(err as Error).message}`;
		}
		const { spec, source } = currentSpec();
		if (!spec) return `Compaction model: follows the conversation model (pi default)${configNote}`;
		const resolved = resolve(ctx, spec);
		const health = resolved.ok ? "" : `\n⚠ ${resolved.error}; compaction falls back to pi's default`;
		return `Compaction model: ${spec} (from ${SOURCE_LABEL[source]})${health}${configNote}`;
	}

	pi.on("session_start", async (_event, ctx) => {
		refreshCompletions(ctx);
		updateStatus(ctx);
		const { spec } = currentSpec();
		if (!spec) return;
		const resolved = resolve(ctx, spec);
		if (!resolved.ok) {
			ctx.ui.notify(`[${NAME}] ${resolved.error}; compaction will fall back to pi's default`, "warning");
		} else if (!ctx.modelRegistry.hasConfiguredAuth(resolved.model)) {
			ctx.ui.notify(`[${NAME}] ${spec} has no usable credentials; compaction will fall back to pi's default`, "warning");
		}
	});

	pi.on("session_before_compact", async (event, ctx) => {
		if (takeReady) {
			const ready = await takeReady(event, ctx);
			if (ready) return { compaction: ready };
		}
		const { spec } = currentSpec();
		if (!spec) return; // nothing configured: pi default

		const resolved = resolve(ctx, spec);
		if (!resolved.ok) {
			ctx.ui.notify(`[${NAME}] ${resolved.error}; using pi's default compaction`, "warning");
			return;
		}
		const { ref, model } = resolved;

		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
		if (!auth.ok) {
			ctx.ui.notify(`[${NAME}] ${spec} credentials unavailable (${auth.error}); using pi's default compaction`, "warning");
			return;
		}

		// Carry file lists from our own previous summary (pi skips hook-made ones).
		const { preparation } = event;
		const previous = collectPreviousFileLists(event.branchEntries);
		const fileOps = {
			read: new Set([...preparation.fileOps.read, ...previous.readFiles]),
			written: new Set(preparation.fileOps.written),
			edited: new Set([...preparation.fileOps.edited, ...previous.modifiedFiles]),
		};

		const label = formatModelRef({ provider: model.provider, modelId: model.id });
		ctx.ui.notify(`[${NAME}] summarizing with ${label} (${event.reason})…`, "info");

		try {
			const { result, thinkingLevel } = await runCompact(
				ctx,
				{ ...preparation, fileOps },
				model,
				auth,
				ref,
				event.signal,
				event.customInstructions,
			);
			return {
				compaction: {
					...result,
					details: { ...(result.details as object), compactionModel: label, thinkingLevel },
				},
			};
		} catch (err) {
			if (event.signal.aborted) return { cancel: true };
			ctx.ui.notify(`[${NAME}] ${label} compaction failed: ${(err as Error).message}; using pi's default compaction`, "error");
			return;
		}
	});

	pi.registerCommand(NAME, {
		description: "Choose the model for compaction: /compaction-model [provider/model[:thinking] | default | status]",
		getArgumentCompletions: (prefix: string) => {
			const items = ["default", "status", ...completionRefs]
				.filter((v) => v.startsWith(prefix.trim()))
				.map((v) => ({ value: v, label: v }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			refreshCompletions(ctx);
			const arg = args.trim();

			if (arg === "status" || (!arg && !ctx.hasUI)) {
				ctx.ui.notify(describeState(ctx), "info");
				return;
			}

			let next: string | undefined;
			if (!arg) {
				const picked = await pickInteractively(ctx);
				if (picked === null) return; // cancelled
				next = picked;
			} else if (RESET_WORDS.has(arg.toLowerCase())) {
				next = undefined;
			} else {
				const resolved = resolve(ctx, arg);
				if (!resolved.ok) {
					ctx.ui.notify(`[${NAME}] ${resolved.error}`, "error");
					return;
				}
				const level = resolved.ref.thinkingLevel;
				if (level && !supportedThinkingLevels(resolved.model).includes(level)) {
					const allowed = supportedThinkingLevels(resolved.model).join(", ");
					ctx.ui.notify(`[${NAME}] ${arg} does not support thinking level ${level} (choices: ${allowed})`, "error");
					return;
				}
				if (!ctx.modelRegistry.hasConfiguredAuth(resolved.model)) {
					ctx.ui.notify(`[${NAME}] note: ${resolved.ref.provider} has no credentials configured yet`, "warning");
				}
				next = formatModelRef(resolved.ref);
			}

			try {
				store.update({ compactionModel: next });
			} catch (err) {
				ctx.ui.notify(`[${NAME}] writing ${store.file()} failed: ${(err as Error).message}`, "error");
				return;
			}
			updateStatus(ctx);
			const { source } = currentSpec();
			const shadow =
				source === "flag" || source === "env" ? `\nNote: the ${SOURCE_LABEL[source]} overrides it, so the saved setting does not apply yet` : "";
			ctx.ui.notify(`Saved. ${describeState(ctx)}${shadow}`, "info");
		},
	});

	/** Returns the new spec, undefined for "follow conversation model", or null if cancelled. */
	async function pickInteractively(ctx: ExtensionContext): Promise<string | undefined | null> {
		const models = ctx.modelRegistry.getAvailable();
		const choice = await ctx.ui.select("Which model should compaction use?", [
			FOLLOW_LABEL,
			...models.map((m) => `${m.provider}/${m.id}`),
		]);
		if (choice === undefined) return null;
		if (choice === FOLLOW_LABEL) return undefined;
		const model = models.find((m) => `${m.provider}/${m.id}` === choice);
		const levels = model ? supportedThinkingLevels(model) : ["off"];
		if (levels.length <= 1) return choice;
		const level = await ctx.ui.select(`Thinking level for ${choice} (off is usually enough for summaries)`, levels);
		if (level === undefined) return null;
		return level === DEFAULT_THINKING ? choice : `${choice}:${level}`;
	}

	async function summarize(preparation: Preparation, ctx: ExtensionContext, signal?: AbortSignal): Promise<CompactionResult> {
		const { spec } = currentSpec();
		if (spec) {
			const resolved = resolve(ctx, spec);
			if (!resolved.ok) {
				ctx.ui.notify(`[${NAME}] ${resolved.error}; using pi's default compaction`, "warning");
			} else {
				const auth = await ctx.modelRegistry.getApiKeyAndHeaders(resolved.model);
				if (!auth.ok) {
					ctx.ui.notify(`[${NAME}] ${spec} credentials unavailable (${auth.error}); using pi's default compaction`, "warning");
				} else {
					try {
						const { result, label, thinkingLevel } = await runCompact(ctx, preparation, resolved.model, auth, resolved.ref, signal);
						return { ...result, details: { ...(result.details as object), compactionModel: label, thinkingLevel } };
					} catch (err) {
						if (signal?.aborted) throw err;
						ctx.ui.notify(`[${NAME}] ${spec} compaction failed: ${(err as Error).message}; using pi's default compaction`, "error");
					}
				}
			}
		}
		const conversation = ctx.model;
		if (!conversation) throw new Error("no conversation model selected");
		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(conversation);
		if (!auth.ok) throw new Error(`credentials unavailable (${auth.error})`);
		const { result } = await runCompact(ctx, preparation, conversation, auth, undefined, signal);
		return result;
	}

	return { summarize };
}
