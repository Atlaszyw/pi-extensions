import type { ExtensionAPI, ExtensionContext, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { DEFAULT_COMPACTION_SETTINGS, SettingsManager, estimateTokens, getAgentDir } from "@earendil-works/pi-coding-agent";

import type { CompactionResult, CompactionSummarizer } from "./compaction-model.ts";
import { shouldCompactEarly } from "./early-compaction-rules.ts";

const NAME = "early-compact";
const TAG = `[${NAME}]`;

type Role = string;

interface LooseMessage {
	role: Role;
	content?: unknown;
	summary?: string;
	nestedCalls?: { calls?: { name?: string; arguments?: unknown }[] };
}

interface ProjectedEntry {
	sourceEntry: { id: string; type: string; summary?: string; targetId?: string };
	messages: LooseMessage[];
}

interface FileOps {
	read: Set<string>;
	written: Set<string>;
	edited: Set<string>;
}

interface Preparation {
	firstKeptEntryId: string;
	messagesToSummarize: LooseMessage[];
	turnPrefixMessages: LooseMessage[];
	isSplitTurn: boolean;
	tokensBefore: number;
	previousSummary?: string;
	fileOps: FileOps;
	settings: { enabled: boolean; reserveTokens: number; keepRecentTokens: number };
}

interface CutPoint {
	firstKeptEntryIndex: number;
	turnStartIndex: number;
	isSplitTurn: boolean;
}

interface PendingSummary {
	epoch: number;
	preparedLeafId: string;
	firstKeptEntryId: string;
	previousCompactionId: string | null;
	controller: AbortController;
	done: Promise<void>;
	result?: CompactionResult;
	failed?: boolean;
}

const CUT_POINT_ROLES = new Set(["user", "assistant", "bashExecution", "custom", "branchSummary", "compactionSummary"]);
const TURN_START_ROLES = new Set(["user", "bashExecution", "custom", "branchSummary", "compactionSummary"]);

function isCutPointMessage(message: LooseMessage): boolean {
	return CUT_POINT_ROLES.has(message.role);
}

function isTurnStartMessage(message: LooseMessage): boolean {
	return TURN_START_ROLES.has(message.role);
}

function findCutPointInProjection(entries: ProjectedEntry[], startIndex: number, endIndex: number, keepRecentTokens: number): CutPoint {
	const cutPoints: number[] = [];
	for (let i = startIndex; i < endIndex; i++) {
		const entry = entries[i];
		if (entry.sourceEntry.type !== "compaction" && entry.messages.some(isCutPointMessage)) cutPoints.push(i);
	}
	if (cutPoints.length === 0) return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };

	let accumulated = 0;
	let cutIndex = cutPoints[0];
	for (let i = endIndex - 1; i >= startIndex; i--) {
		const tokens = entries[i].messages.reduce((sum, message) => sum + estimateTokens(message as never), 0);
		if (tokens === 0) continue;
		accumulated += tokens;
		if (accumulated >= keepRecentTokens) {
			cutIndex = cutPoints.find((candidate) => candidate >= i) ?? cutPoints[cutPoints.length - 1];
			break;
		}
	}

	while (cutIndex > startIndex) {
		const previous = entries[cutIndex - 1];
		if (previous.sourceEntry.type === "compaction" || previous.messages.length > 0) break;
		cutIndex--;
	}

	const cutEntry = entries[cutIndex];
	const startsTurn = cutEntry.sourceEntry.type !== "compaction" && cutEntry.messages.some(isTurnStartMessage);
	let turnStartIndex = -1;
	if (!startsTurn) {
		for (let i = cutIndex; i >= startIndex; i--) {
			const entry = entries[i];
			if (entry.sourceEntry.type !== "compaction" && entry.messages.some(isTurnStartMessage)) {
				turnStartIndex = i;
				break;
			}
		}
	}
	return { firstKeptEntryIndex: cutIndex, turnStartIndex, isSplitTurn: !startsTurn && turnStartIndex !== -1 };
}

function visibleMessages(entries: ProjectedEntry[]): LooseMessage[] {
	return entries.flatMap((entry) =>
		entry.sourceEntry.type === "compaction" ? [] : entry.messages.filter((message) => message.role !== "system"),
	);
}

function addFileOp(toolName: unknown, args: unknown, fileOps: FileOps): void {
	const path = (args as { path?: unknown } | null | undefined)?.path;
	if (typeof path !== "string" || !path) return;
	if (toolName === "read") fileOps.read.add(path);
	else if (toolName === "write") fileOps.written.add(path);
	else if (toolName === "edit") fileOps.edited.add(path);
}

function extractFileOps(messages: LooseMessage[], fileOps: FileOps): void {
	for (const message of messages) {
		if (message.role === "toolResult") {
			for (const call of message.nestedCalls?.calls ?? []) addFileOp(call?.name, call?.arguments, fileOps);
			continue;
		}
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content as { type?: unknown; name?: unknown; arguments?: unknown }[]) {
			if (block?.type === "toolCall") addFileOp(block.name, block.arguments, fileOps);
		}
	}
}

function stringsOf(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function mergePreviousFileLists(branchEntries: readonly { type?: string; details?: unknown }[], fileOps: FileOps): void {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry?.type !== "compaction") continue;
		const details = (entry.details ?? {}) as Record<string, unknown>;
		for (const file of stringsOf(details.readFiles)) fileOps.read.add(file);
		for (const file of stringsOf(details.modifiedFiles)) fileOps.edited.add(file);
		break;
	}
}

export function buildEarlyPreparation(
	projectionEntries: readonly ProjectedEntry[],
	branchEntries: readonly { type?: string; details?: unknown }[],
	keepRecentTokens: number,
	reserveTokens: number,
): Preparation | undefined {
	if (branchEntries.length > 0 && branchEntries[branchEntries.length - 1]?.type === "compaction") return undefined;
	const entries = projectionEntries as ProjectedEntry[];
	const previousIndex = entries.findIndex((entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0);
	const previousSummary = previousIndex >= 0 ? entries[previousIndex].sourceEntry.summary : undefined;
	const boundaryStart = previousIndex >= 0 ? previousIndex + 1 : 0;
	const cut = findCutPointInProjection(entries, boundaryStart, entries.length, keepRecentTokens);
	const firstKeptEntryId = entries[cut.firstKeptEntryIndex]?.sourceEntry.id;
	if (!firstKeptEntryId) return undefined;

	const historyEnd = cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex;
	const messagesToSummarize = visibleMessages(entries.slice(boundaryStart, historyEnd));
	const turnPrefixMessages = cut.isSplitTurn ? visibleMessages(entries.slice(cut.turnStartIndex, cut.firstKeptEntryIndex)) : [];
	if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) return undefined;

	const fileOps: FileOps = { read: new Set(), written: new Set(), edited: new Set() };
	extractFileOps(messagesToSummarize, fileOps);
	if (cut.isSplitTurn) extractFileOps(turnPrefixMessages, fileOps);
	mergePreviousFileLists(branchEntries, fileOps);

	const tokensBefore = entries.reduce(
		(sum, entry) => sum + entry.messages.reduce((inner, message) => inner + estimateTokens(message as never), 0),
		0,
	);
	return {
		firstKeptEntryId,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn: cut.isSplitTurn,
		tokensBefore,
		previousSummary,
		fileOps,
		settings: { enabled: true, reserveTokens, keepRecentTokens },
	};
}

function formatTokens(tokens: number): string {
	if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`;
	return String(tokens);
}

function latestCompactionId(branchEntries: readonly { id: string; type: string }[]): string | null {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		if (branchEntries[i]?.type === "compaction") return branchEntries[i].id;
	}
	return null;
}

export function registerEarlyCompaction(pi: ExtensionAPI) {
	let pending: PendingSummary | null = null;
	let summarizer: CompactionSummarizer | undefined;
	let epoch = 0;
	let lastFailureLeafId: string | null = null;
	let warnedSettings = false;

	function readCompactionSettings(ctx: ExtensionContext) {
		try {
			const manager = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
			return manager.getCompactionSettings(ctx.model);
		} catch (err) {
			if (!warnedSettings) {
				warnedSettings = true;
				ctx.ui.notify(`${TAG} ${(err as Error).message}; assuming pi's defaults`, "warning");
			}
			return { ...DEFAULT_COMPACTION_SETTINGS };
		}
	}

	function discardPending(): void {
		if (!pending) return;
		pending.controller.abort();
		pending = null;
	}

	function pendingMatchesBranch(p: PendingSummary, ctx: ExtensionContext): boolean {
		const branch = ctx.sessionManager.getBranch();
		const indexById = new Map<string, number>();
		for (let i = 0; i < branch.length; i++) indexById.set(branch[i].id, i);
		const leafIndex = indexById.get(p.preparedLeafId);
		const firstKeptIndex = indexById.get(p.firstKeptEntryId);
		if (leafIndex === undefined || firstKeptIndex === undefined) return false;
		if (latestCompactionId(branch) !== p.previousCompactionId) return false;
		for (let i = leafIndex + 1; i < branch.length; i++) {
			const entry = branch[i] as { type?: string; targetId?: string };
			if (entry.type !== "context_edit") continue;
			const targetIndex = entry.targetId !== undefined ? indexById.get(entry.targetId) : undefined;
			if (targetIndex !== undefined && targetIndex < firstKeptIndex) return false;
		}
		return true;
	}

	function waitForPending(p: PendingSummary, signal: AbortSignal | undefined): Promise<void> {
		if (p.result || p.failed) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const onAbort = () => {
				p.controller.abort();
				resolve();
			};
			if (signal?.aborted) {
				onAbort();
				return;
			}
			signal?.addEventListener("abort", onAbort, { once: true });
			void p.done.finally(() => {
				signal?.removeEventListener("abort", onAbort);
				resolve();
			});
		});
	}

	function startPending(
		preparation: Preparation,
		previousCompactionId: string | null,
		usageLabel: string,
		ctx: ExtensionContext,
	): void {
		if (!summarizer) return;
		const controller = new AbortController();
		const currentEpoch = epoch;
		const leafId = ctx.sessionManager.getLeafId() ?? "";
		const p: PendingSummary = {
			epoch: currentEpoch,
			preparedLeafId: leafId,
			firstKeptEntryId: preparation.firstKeptEntryId,
			previousCompactionId,
			controller,
			done: Promise.resolve(),
		};
		pending = p;
		ctx.ui.setStatus(NAME, "early-compact: summarizing…");
		ctx.ui.notify(`${TAG} context ${usageLabel}: summarizing in the background; the summary will be applied when pi compacts the context`, "info");
		p.done = (async () => {
			try {
				const result = await summarizer!.summarize(preparation as never, ctx, controller.signal);
				if (epoch !== currentEpoch || controller.signal.aborted) return;
				p.result = result;
				if (pending === p) ctx.ui.setStatus(NAME, undefined);
				ctx.ui.notify(`${TAG} summary ready; it will be applied when pi compacts the context`, "info");
			} catch (err) {
				if (epoch !== currentEpoch || controller.signal.aborted) return;
				p.failed = true;
				lastFailureLeafId = leafId;
				if (pending === p) pending = null;
				ctx.ui.setStatus(NAME, undefined);
				ctx.ui.notify(`${TAG} background summarization failed: ${(err as Error).message}; pi's own compaction still applies`, "warning");
			}
		})();
	}

	async function maybePrepare(event: { outcome?: string }, ctx: ExtensionContext): Promise<void> {
		if (event.outcome !== "completed") return;
		const model = ctx.model;
		if (!model) return;
		const settings = readCompactionSettings(ctx);
		if (!settings.enabled) {
			discardPending();
			return;
		}

		if (pending) {
			if (!pendingMatchesBranch(pending, ctx)) {
				discardPending();
			} else if (!pending.failed) {
				return;
			} else if (lastFailureLeafId === ctx.sessionManager.getLeafId()) {
				return;
			} else {
				discardPending();
			}
		}

		const usage = ctx.getContextUsage();
		if (!usage || usage.tokens === null) return;
		const keepRecentTokens = settings.keepRecentTokens;
		if (!shouldCompactEarly(usage.tokens, usage.contextWindow, keepRecentTokens)) return;
		const leafId = ctx.sessionManager.getLeafId();
		if (lastFailureLeafId !== null && lastFailureLeafId === leafId) return;

		const branchEntries = ctx.sessionManager.getBranch();
		const projection = ctx.sessionManager.buildSessionProjection();
		const preparation = buildEarlyPreparation(
			projection.entries as unknown as ProjectedEntry[],
			branchEntries as unknown as { type?: string; details?: unknown }[],
			keepRecentTokens,
			settings.reserveTokens,
		);
		if (!preparation) return;
		startPending(
			preparation,
			latestCompactionId(branchEntries as unknown as { id: string; type: string }[]),
			`${formatTokens(usage.tokens)}/${formatTokens(usage.contextWindow)}`,
			ctx,
		);
	}

	async function takeReady(event: SessionBeforeCompactEvent, ctx: ExtensionContext): Promise<CompactionResult | undefined> {
		if (event.customInstructions) {
			discardPending();
			return undefined;
		}
		const p = pending;
		if (!p) return undefined;
		if (!p.result && !p.failed) await waitForPending(p, event.signal);
		if (event.signal.aborted || p.failed || !p.result) {
			if (pending === p) pending = null;
			if (!p.result && !p.failed) p.controller.abort();
			return undefined;
		}
		if (event.signal.aborted || !pendingMatchesBranch(p, ctx)) {
			if (pending === p) pending = null;
			return undefined;
		}
		if (pending === p) pending = null;
		const result = p.result;
		return {
			summary: result.summary,
			firstKeptEntryId: result.firstKeptEntryId ?? p.firstKeptEntryId,
			tokensBefore: event.preparation.tokensBefore,
			usage: result.usage,
			details: { ...(result.details as object), earlyCompaction: true },
		};
	}

	pi.on("session_start", async () => {
		epoch++;
		discardPending();
		lastFailureLeafId = null;
		warnedSettings = false;
	});

	pi.on("session_compact", async () => {
		discardPending();
		lastFailureLeafId = null;
	});

	pi.on("session_compact_failed", async () => {
		discardPending();
	});

	pi.on("session_before_switch", async () => {
		discardPending();
	});

	pi.on("session_before_tree", async () => {
		discardPending();
	});

	pi.on("session_shutdown", async () => {
		epoch++;
		discardPending();
	});

	pi.on("turn_end", async (event, ctx) => await maybePrepare(event, ctx));
	pi.on("agent_before_settle", async (event, ctx) => await maybePrepare(event, ctx));

	return {
		setSummarizer(next: CompactionSummarizer): void {
			summarizer = next;
		},
		takeReady,
	};
}
