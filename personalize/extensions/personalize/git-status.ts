import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const NAME = "git-status";
const REFRESH_INTERVAL_MS = 15_000;
const DEBOUNCE_MS = 300;
const GIT_TIMEOUT_MS = 3000;

export interface GitStatus {
	branch: string;
	initial: boolean;
	ahead: number;
	behind: number;
	staged: number;
	unstaged: number;
	untracked: number;
	conflicted: number;
}

export function parsePorcelainV2(stdout: string): GitStatus | undefined {
	let head: string | undefined;
	let oid = "";
	let ahead = 0;
	let behind = 0;
	let staged = 0;
	let unstaged = 0;
	let untracked = 0;
	let conflicted = 0;

	for (const line of stdout.split("\n")) {
		if (line.startsWith("# branch.head ")) {
			head = line.slice("# branch.head ".length).trim();
		} else if (line.startsWith("# branch.oid ")) {
			oid = line.slice("# branch.oid ".length).trim();
		} else if (line.startsWith("# branch.ab ")) {
			const match = /^\+(\d+) -(\d+)$/.exec(line.slice("# branch.ab ".length).trim());
			if (match) {
				ahead = Number(match[1]);
				behind = Number(match[2]);
			}
		} else if (line.startsWith("? ")) {
			untracked++;
		} else if (line.startsWith("u ")) {
			conflicted++;
		} else if (/^[12] /.test(line)) {
			const index = line[2];
			const worktree = line[3];
			if (index !== ".") staged++;
			if (worktree !== ".") unstaged++;
		}
	}

	if (head === undefined) return undefined;
	const branch = head === "(detached)" ? (oid && oid !== "(initial)" ? `@${oid.slice(0, 7)}` : "@detached") : head;
	return { branch, initial: oid === "(initial)", ahead, behind, staged, unstaged, untracked, conflicted };
}

export function formatGitStatus(status: GitStatus): string {
	const parts = [`git: ${status.branch}${status.initial ? " (no commits)" : ""}`];
	if (status.ahead > 0) parts.push(`↑${status.ahead}`);
	if (status.behind > 0) parts.push(`↓${status.behind}`);
	if (status.conflicted > 0) parts.push(`U${status.conflicted}`);
	if (status.staged > 0) parts.push(`S${status.staged}`);
	if (status.unstaged > 0) parts.push(`M${status.unstaged}`);
	if (status.untracked > 0) parts.push(`?${status.untracked}`);
	if (status.conflicted + status.staged + status.unstaged + status.untracked === 0) parts.push("✓");
	return parts.join(" ");
}

export function registerGitStatus(pi: ExtensionAPI) {
	let ctx: ExtensionContext | undefined;
	let interval: ReturnType<typeof setInterval> | undefined;
	let debounce: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let pending = false;
	let stopped = false;
	let currentText: string | undefined;
	let styleText = (text: string) => text;

	function applyStatus(ui: ExtensionContext["ui"], text: string | undefined) {
		currentText = text;
		ui.setStatus(NAME, text);
	}

	function stopTimers() {
		if (interval) clearInterval(interval);
		interval = undefined;
		if (debounce) clearTimeout(debounce);
		debounce = undefined;
	}

	async function refresh() {
		const current = ctx;
		if (!current || stopped) return;
		if (running) {
			pending = true;
			return;
		}
		running = true;
		try {
			const res = await pi.exec("git", ["status", "--porcelain=v2", "--branch"], {
				cwd: current.cwd,
				timeout: GIT_TIMEOUT_MS,
			});
			if (stopped || ctx !== current) return;
			const status = res.code === 0 ? parsePorcelainV2(res.stdout) : undefined;
			applyStatus(current.ui, status ? formatGitStatus(status) : undefined);
		} catch {
			if (!stopped && ctx === current) applyStatus(current.ui, undefined);
		} finally {
			running = false;
			if (pending && !stopped) {
				pending = false;
				void refresh();
			}
		}
	}

	function schedule() {
		if (stopped) return;
		if (debounce) clearTimeout(debounce);
		debounce = setTimeout(() => {
			debounce = undefined;
			void refresh();
		}, DEBOUNCE_MS);
		debounce.unref();
	}

	pi.on("session_start", async (_event, nextCtx) => {
		stopTimers();
		stopped = false;
		pending = false;
		ctx = nextCtx;
		const theme = nextCtx.ui.theme;
		styleText = theme?.fg ? (text: string) => theme.fg("dim", text) : (text: string) => text;
		await refresh();
		interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
		interval.unref();
	});

	pi.on("tool_result", () => schedule());
	pi.on("turn_end", () => schedule());
	pi.on("agent_settled", () => schedule());
	pi.on("user_bash", () => schedule());

	pi.on("session_shutdown", () => {
		stopped = true;
		pending = false;
		stopTimers();
		currentText = undefined;
		ctx?.ui.setStatus(NAME, undefined);
		ctx = undefined;
	});

	return {
		text: () => currentText,
		style: (text: string) => styleText(text),
	};
}
