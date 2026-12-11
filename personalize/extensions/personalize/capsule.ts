/**
 * Feature: bracket labels drawn as capsules, everywhere in pi's TUI — buttons such as [群聊] and
 * [后台进程], message labels such as [skill] and [compaction], notices such as
 * "[compaction-model] …". capsule-render.ts decides which brackets count and how they look.
 *
 * The rewrite runs on finished screen lines, in pi-tui's last per-line pass (applyLineResets on
 * the base of TuiAltScreen and TuiMainScreen), so it reaches what pi and every extension draw,
 * in both TUI modes, without them knowing. It keeps every column in place, so mouse hit regions
 * still line up; copying text from the chat in fullscreen mode still gives the brackets, as pi
 * copies from the lines before this pass.
 *
 * Settings (first match wins):
 *   1. Environment   PI_CAPSULE=off | on | round | half | block
 *   2. Settings file "capsule": { "enabled": true, "style": "round" } in personalize.json, set with /capsule
 *   3. Default       on, round
 *
 * Styles: round uses the Nerd Font / Powerline caps U+E0B6 and U+E0B4 and needs such a font;
 * half uses ▐ ▌ and block plain colored spaces, which every font has.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { TuiAltScreen } from "@earendil-works/pi-tui";

import { type CapsuleOptions, CapsuleRenderer } from "./capsule-render.ts";
import { CAPSULE_STYLES, type CapsuleStyle, isCapsuleStyle, type SettingsStore } from "./settings.ts";

const NAME = "capsule";
const ENV_VAR = "PI_CAPSULE";
const DEFAULT_STYLE: CapsuleStyle = "round";
/** Fallback colors when no theme is at hand: violet and gray. */
const FALLBACK = { accent: "38;5;141", muted: "38;5;245" };

const STYLE_LABEL: Record<CapsuleStyle, string> = {
	round: "round：圆角胶囊（需要 Nerd Font）",
	half: "half：半块边，任何字体都能显示",
	block: "block：纯色块",
};
const OFF_WORDS = new Set(["off", "0", "false", "no", "none"]);
const ON_WORDS = new Set(["on", "1", "true", "yes"]);

// ---------------------------------------------------------------- the hook into pi-tui

interface Renderable {
	requestRender(force?: boolean): void;
}

/** Shared across reloads of this extension, so pi-tui is patched once and the newest code wins. */
interface Hook {
	original: (this: unknown, lines: string[]) => string[];
	renderer?: CapsuleRenderer;
	last?: WeakRef<Renderable>;
}

const HOOK = Symbol.for("pi-personalize.capsule");

function installHook(): Hook | undefined {
	const g = globalThis as unknown as Record<symbol, Hook | undefined>;
	const existing = g[HOOK];
	if (existing) return existing;
	const base = Object.getPrototypeOf(TuiAltScreen.prototype) as { applyLineResets?: unknown } | null;
	const original = base?.applyLineResets;
	if (!base || typeof original !== "function") return undefined;
	const hook: Hook = { original: original as Hook["original"] };
	base.applyLineResets = function (this: Renderable, lines: string[]): string[] {
		const h = g[HOOK] ?? hook;
		h.last = new WeakRef(this);
		const r = h.renderer;
		if (r) for (let i = 0; i < lines.length; i++) lines[i] = r.line(lines[i] ?? "");
		return h.original.call(this, lines);
	};
	g[HOOK] = hook;
	return hook;
}

/** SGR parameters of the first escape in a theme's ANSI string. */
function sgrOf(ansi: string | undefined): string | undefined {
	const m = ansi && /\x1b\[([\d;:]*)m/.exec(ansi);
	return m ? m[1] : undefined;
}

// ---------------------------------------------------------------- the feature

type Effective = { enabled: boolean; style: CapsuleStyle; source: "env" | "config" | "default" };

export function registerCapsule(pi: ExtensionAPI, store: SettingsStore) {
	let colors = { ...FALLBACK };

	function effective(): Effective {
		const env = process.env[ENV_VAR]?.trim().toLowerCase();
		let saved: { enabled?: boolean; style?: CapsuleStyle } = {};
		try {
			saved = store.load().capsule ?? {};
		} catch {
			saved = {}; // reported by the command
		}
		const savedStyle = saved.style ?? DEFAULT_STYLE;
		if (env) {
			if (OFF_WORDS.has(env)) return { enabled: false, style: savedStyle, source: "env" };
			if (isCapsuleStyle(env)) return { enabled: true, style: env, source: "env" };
			if (ON_WORDS.has(env)) return { enabled: true, style: savedStyle, source: "env" };
		}
		const fromFile = saved.enabled !== undefined || saved.style !== undefined;
		return { enabled: saved.enabled ?? true, style: savedStyle, source: fromFile ? "config" : "default" };
	}

	function readTheme(ctx: ExtensionContext) {
		try {
			const theme = ctx.ui.theme;
			colors = {
				accent: sgrOf(theme.getFgAnsi("accent")) ?? FALLBACK.accent,
				muted: sgrOf(theme.getFgAnsi("muted")) ?? FALLBACK.muted,
			};
		} catch {
			colors = { ...FALLBACK };
		}
	}

	/** Turn the rewrite on or off for this process and redraw the screen. */
	function apply(): boolean {
		const hook = installHook();
		if (!hook) return false;
		const { enabled, style } = effective();
		const opts: CapsuleOptions = { style, ...colors };
		if (enabled) {
			if (hook.renderer) hook.renderer.setOptions(opts);
			else hook.renderer = new CapsuleRenderer(opts);
		} else {
			hook.renderer = undefined;
		}
		hook.last?.deref()?.requestRender(true);
		return true;
	}

	function describe(): string {
		const { enabled, style, source } = effective();
		const where = source === "env" ? `${ENV_VAR} 环境变量` : source === "config" ? "personalize.json" : "默认";
		let note = "";
		try {
			store.load();
		} catch (err) {
			note = `\n设置文件无效：${(err as Error).message}`;
		}
		return `胶囊标签：${enabled ? `开，${style}` : "关"}（来源：${where}）${note}`;
	}

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		readTheme(ctx);
		if (!apply() && effective().enabled) {
			ctx.ui.notify(`[${NAME}] 这个 pi 版本的 TUI 没有可挂接的渲染步骤，胶囊标签不生效`, "warning");
		}
	});

	pi.on("session_shutdown", async () => {
		const hook = (globalThis as unknown as Record<symbol, Hook | undefined>)[HOOK];
		if (hook) hook.renderer = undefined;
	});

	pi.registerCommand(NAME, {
		description: "胶囊标签：/capsule [on | off | round | half | block | status]",
		getArgumentCompletions: (prefix: string) => {
			const items = ["on", "off", ...CAPSULE_STYLES, "status"]
				.filter((v) => v.startsWith(prefix.trim()))
				.map((v) => ({ value: v, label: v }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "status" || (!arg && !ctx.hasUI)) {
				ctx.ui.notify(describe(), "info");
				return;
			}

			let patch: { enabled?: boolean; style?: CapsuleStyle };
			if (!arg) {
				const off = "关闭：保留方括号";
				const choice = await ctx.ui.select("方括号标签怎么显示？", [...CAPSULE_STYLES.map((s) => STYLE_LABEL[s]), off]);
				if (choice === undefined) return;
				const style = CAPSULE_STYLES.find((s) => STYLE_LABEL[s] === choice);
				patch = style ? { enabled: true, style } : { enabled: false };
			} else if (OFF_WORDS.has(arg)) {
				patch = { enabled: false };
			} else if (ON_WORDS.has(arg)) {
				patch = { enabled: true };
			} else if (isCapsuleStyle(arg)) {
				patch = { enabled: true, style: arg };
			} else {
				ctx.ui.notify(`[${NAME}] 不认识 ${arg}：可用 on、off、${CAPSULE_STYLES.join("、")}、status`, "error");
				return;
			}

			try {
				const saved = store.load().capsule ?? {};
				store.update({ capsule: { ...saved, ...patch } });
			} catch (err) {
				ctx.ui.notify(`[${NAME}] 写入 ${store.file()} 失败：${(err as Error).message}`, "error");
				return;
			}
			if (ctx.mode === "tui") {
				readTheme(ctx);
				apply();
			}
			const shadow = effective().source === "env" ? `\n注意：当前被 ${ENV_VAR} 环境变量覆盖，保存的设置暂不生效` : "";
			ctx.ui.notify(`已保存。${describe()}${shadow}`, "info");
		},
	});

}
