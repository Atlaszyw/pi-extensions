/**
 * compaction-model — run pi's context compaction with a provider/model of your choice.
 *
 * pi normally summarizes with the current conversation model. This extension hooks
 * `session_before_compact` and calls pi's own `compact()` with another model, so the
 * summary format, split-turn handling and file tracking stay identical to the default.
 *
 * Selection (first match wins):
 *   1. CLI flag            pi --compaction-model provider/model[:thinking]
 *   2. Environment         PI_COMPACTION_MODEL=provider/model[:thinking]
 *   3. Config file         <agentDir>/compaction-model.json, set with /compaction-model
 *   4. Nothing set         pi's default (conversation model)
 *
 * If the chosen model is missing, has no credentials, or its request fails, the
 * extension warns and lets pi fall back to the default compaction.
 */
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compact, getAgentDir } from "@earendil-works/pi-coding-agent";

import {
	collectPreviousFileLists,
	formatModelRef,
	loadConfig,
	type ModelRef,
	parseModelRef,
	resolveModelSpec,
	type SpecSource,
	saveConfig,
	supportedThinkingLevels,
	type ThinkingLevel,
} from "./config.ts";

const NAME = "compaction-model";
const ENV_VAR = "PI_COMPACTION_MODEL";
/** Summaries rarely benefit from reasoning; keep them cheap unless a level is given. */
const DEFAULT_THINKING: ThinkingLevel = "off";
const FOLLOW_LABEL = "（跟随当前对话模型 / pi 默认）";
const RESET_WORDS = new Set(["default", "reset", "off", "none", "clear"]);

const SOURCE_LABEL: Record<SpecSource, string> = {
	flag: `--${NAME} 参数`,
	env: `${ENV_VAR} 环境变量`,
	config: "配置文件",
	default: "未设置",
};

type Model = NonNullable<ExtensionContext["model"]>;

export default function compactionModelExtension(pi: ExtensionAPI) {
	const configPath = () => join(getAgentDir(), `${NAME}.json`);
	/** Model refs offered by argument completion; refreshed whenever we see a context. */
	let completionRefs: string[] = [];

	pi.registerFlag(NAME, {
		description: "Model used for context compaction, as provider/model[:thinking]",
		type: "string",
	});

	function readConfiguredSpec(): string | undefined {
		return loadConfig(configPath()).model;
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
		if (!model) return { ok: false, error: `找不到模型 ${ref.provider}/${ref.modelId}` };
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
			configNote = `\n配置文件无效：${(err as Error).message}`;
		}
		const { spec, source } = currentSpec();
		if (!spec) return `压缩模型：跟随当前对话模型（pi 默认）${configNote}`;
		const resolved = resolve(ctx, spec);
		const health = resolved.ok ? "" : `\n⚠ ${resolved.error}，压缩时会回退到 pi 默认`;
		return `压缩模型：${spec}（来源：${SOURCE_LABEL[source]}）${health}${configNote}`;
	}

	pi.on("session_start", async (_event, ctx) => {
		refreshCompletions(ctx);
		updateStatus(ctx);
		const { spec } = currentSpec();
		if (!spec) return;
		const resolved = resolve(ctx, spec);
		if (!resolved.ok) {
			ctx.ui.notify(`[${NAME}] ${resolved.error}，压缩将回退到 pi 默认`, "warning");
		} else if (!ctx.modelRegistry.hasConfiguredAuth(resolved.model)) {
			ctx.ui.notify(`[${NAME}] ${spec} 没有可用凭据，压缩将回退到 pi 默认`, "warning");
		}
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const { spec } = currentSpec();
		if (!spec) return; // nothing configured: pi default

		const resolved = resolve(ctx, spec);
		if (!resolved.ok) {
			ctx.ui.notify(`[${NAME}] ${resolved.error}，改用 pi 默认压缩`, "warning");
			return;
		}
		const { ref, model } = resolved;

		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
		if (!auth.ok) {
			ctx.ui.notify(`[${NAME}] ${spec} 凭据不可用（${auth.error}），改用 pi 默认压缩`, "warning");
			return;
		}
		const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;

		// Clamp the requested level to what this model supports; unsupported → off.
		const wanted = ref.thinkingLevel ?? DEFAULT_THINKING;
		const thinkingLevel = supportedThinkingLevels(model).includes(wanted) ? wanted : "off";

		// Carry file lists from our own previous summary (pi skips hook-made ones).
		const { preparation } = event;
		const previous = collectPreviousFileLists(event.branchEntries);
		const fileOps = {
			read: new Set([...preparation.fileOps.read, ...previous.readFiles]),
			written: new Set(preparation.fileOps.written),
			edited: new Set([...preparation.fileOps.edited, ...previous.modifiedFiles]),
		};

		const label = formatModelRef({ provider: model.provider, modelId: model.id });
		ctx.ui.notify(`[${NAME}] 使用 ${label} 生成压缩摘要（${event.reason}）…`, "info");

		try {
			const result = await compact(
				{ ...preparation, fileOps },
				requestModel,
				auth.apiKey,
				auth.headers,
				event.customInstructions,
				event.signal,
				thinkingLevel,
				// Stream through the registry so extension-registered providers work too.
				(m, context, options) => ctx.modelRegistry.streamSimple(m, context, options),
				auth.env,
			);
			return {
				compaction: {
					...result,
					details: { ...(result.details as object), compactionModel: label, thinkingLevel },
				},
			};
		} catch (err) {
			if (event.signal.aborted) return { cancel: true };
			ctx.ui.notify(`[${NAME}] ${label} 压缩失败：${(err as Error).message}；改用 pi 默认压缩`, "error");
			return;
		}
	});

	pi.registerCommand(NAME, {
		description: "选择压缩所用的模型：/compaction-model [provider/model[:thinking] | default | status]",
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
					ctx.ui.notify(`[${NAME}] ${arg} 不支持思考级别 ${level}（可选：${allowed}）`, "error");
					return;
				}
				if (!ctx.modelRegistry.hasConfiguredAuth(resolved.model)) {
					ctx.ui.notify(`[${NAME}] 注意：${resolved.ref.provider} 目前没有配置凭据`, "warning");
				}
				next = formatModelRef(resolved.ref);
			}

			try {
				saveConfig(configPath(), { model: next });
			} catch (err) {
				ctx.ui.notify(`[${NAME}] 写入 ${configPath()} 失败：${(err as Error).message}`, "error");
				return;
			}
			updateStatus(ctx);
			const { source } = currentSpec();
			const shadow =
				source === "flag" || source === "env" ? `\n注意：当前被 ${SOURCE_LABEL[source]} 覆盖，保存的设置暂不生效` : "";
			ctx.ui.notify(`已保存。${describeState(ctx)}${shadow}`, "info");
		},
	});

	/** Returns the new spec, undefined for "follow conversation model", or null if cancelled. */
	async function pickInteractively(ctx: ExtensionContext): Promise<string | undefined | null> {
		const models = ctx.modelRegistry.getAvailable();
		const choice = await ctx.ui.select("压缩使用哪个模型？", [
			FOLLOW_LABEL,
			...models.map((m) => `${m.provider}/${m.id}`),
		]);
		if (choice === undefined) return null;
		if (choice === FOLLOW_LABEL) return undefined;
		const model = models.find((m) => `${m.provider}/${m.id}` === choice);
		const levels = model ? supportedThinkingLevels(model) : ["off"];
		if (levels.length <= 1) return choice;
		const level = await ctx.ui.select(`${choice} 的思考级别（摘要通常 off 即可）`, levels);
		if (level === undefined) return null;
		return level === DEFAULT_THINKING ? choice : `${choice}:${level}`;
	}
}
