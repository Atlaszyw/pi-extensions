/**
 * Feature: sessions open in another pi are not resumed. Every pi records the session it has open
 * in <agentDir>/open-sessions/ (open-registry.ts) and keeps the record fresh with a heartbeat.
 *
 *   - /resume (and anything else that switches to a stored session) is refused when the target is
 *     open in another running pi: two pi writing one session file interleave its entries.
 *   - The /resume window marks such sessions with a dot and does not resume them (resume-marks.ts).
 *   - Starting on such a session (pi -c, pi -r, pi --session) cannot be refused, as pi picks the
 *     session before extensions load; it is warned about as soon as the session is open.
 *
 * Registration runs in every mode, since a pi in RPC or print mode writes its session file too.
 */
import { hostname } from "node:os";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { SessionSelectorComponent } from "@earendil-works/pi-coding-agent";

import {
	describeWhere,
	findRunning,
	freshMs,
	heartbeatMs,
	type OpenEntry,
	procStartOf,
	removeEntry,
	scanRunning,
	type Self,
	withTimeout,
	writeEntry,
} from "./open-registry.ts";
import { installResumeMarks } from "./resume-marks.ts";

const TAG = "[open-sessions]";
/** How long a check may take before a resume goes ahead unchecked. */
const SCAN_TIMEOUT_MS = 2000;
/** How long exit waits for the record to be removed. */
const REMOVE_TIMEOUT_MS = 1000;

const STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();
/** Lets pi on this host tell this process from a later one that got the same pid. */
const PROC_START = procStartOf(process.pid);

function zellijOf(env: NodeJS.ProcessEnv): OpenEntry["zellij"] {
	const session = env.ZELLIJ_SESSION_NAME;
	if (!session) return undefined;
	return { session, ...(env.ZELLIJ_PANE_ID ? { pane: env.ZELLIJ_PANE_ID } : {}) };
}

export function registerOpenSessions(pi: ExtensionAPI, dir: () => string) {
	const self: Self = { host: hostname(), pid: process.pid };
	let heartbeat: ReturnType<typeof setInterval> | undefined;

	/** Other running pi and the sessions they have open; undefined when the directory could not be read in time. */
	const scanOthers = (): Promise<OpenEntry[] | undefined> =>
		withTimeout(scanRunning(dir(), self, freshMs(heartbeatMs(process.env))), SCAN_TIMEOUT_MS).catch(() => undefined);

	function stopHeartbeat() {
		if (heartbeat) clearInterval(heartbeat);
		heartbeat = undefined;
	}

	pi.on("session_start", async (event, ctx) => {
		stopHeartbeat();
		if (ctx.mode === "tui") {
			const ui = ctx.ui;
			installResumeMarks(SessionSelectorComponent, {
				scan: scanOthers,
				selfHost: self.host,
				mark: (s) => ui.theme.fg("success", s),
				muted: (s) => ui.theme.fg("muted", s),
			});
		}
		const sessionFile = ctx.sessionManager.getSessionFile();
		if (!sessionFile) {
			await withTimeout(removeEntry(dir(), self), REMOVE_TIMEOUT_MS).catch(() => {});
			return;
		}
		const zellij = zellijOf(process.env);
		const entry: OpenEntry = {
			v: 1,
			host: self.host,
			pid: self.pid,
			sessionFile,
			cwd: ctx.cwd,
			startedAt: STARTED_AT,
			beat: 0,
			...(zellij ? { zellij } : {}),
			...(PROC_START ? { procStart: PROC_START } : {}),
		};
		void writeEntry(dir(), entry).catch(() => {});
		heartbeat = setInterval(() => {
			entry.beat++;
			void writeEntry(dir(), entry).catch(() => {});
		}, heartbeatMs(process.env));
		heartbeat.unref();

		if (event.reason === "startup" || event.reason === "resume") {
			const hit = findRunning((await scanOthers()) ?? [], sessionFile);
			if (hit) {
				ctx.ui.notify(
					`${TAG} this session is also open in another pi: ${describeWhere(hit, self.host)}. Two pi writing one session file garble it; quit one of them.`,
					"warning",
				);
			}
		}
	});

	pi.on("session_shutdown", async () => {
		stopHeartbeat();
		installResumeMarks(SessionSelectorComponent, undefined);
		await withTimeout(removeEntry(dir(), self), REMOVE_TIMEOUT_MS).catch(() => {});
	});

	pi.on("session_before_switch", async (event, ctx) => {
		if (event.reason !== "resume" || !event.targetSessionFile) return;
		const running = await scanOthers();
		if (!running) {
			ctx.ui.notify(`${TAG} the registry did not load within 2 s; did not check whether this session is open in another pi`, "warning");
			return;
		}
		const hit = findRunning(running, event.targetSessionFile);
		if (!hit) return;
		ctx.ui.notify(
			`${TAG} not resumed: this session is open in another pi: ${describeWhere(hit, self.host)}. Two pi writing one session file garble it; quit that one, then resume.`,
			"error",
		);
		return { cancel: true };
	});
}
