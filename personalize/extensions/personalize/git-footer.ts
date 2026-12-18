import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export interface FooterStatusSource {
	key: string;
	text(): string | undefined;
	style(text: string): string;
}

const HOOK = Symbol.for("pi-personalize.footer-status");
const PATCHED = Symbol.for("pi-personalize.footer-status.patched");
const ORIGINAL = Symbol.for("pi-personalize.footer-status.original");

type Method = (this: unknown, ...args: unknown[]) => unknown;

interface Hook {
	source?: FooterStatusSource;
}

interface FooterLike {
	footerData?: { getExtensionStatuses?: () => ReadonlyMap<string, string> };
}

interface FooterProto {
	render?: unknown;
	[PATCHED]?: true;
	[ORIGINAL]?: Method;
}

function sanitize(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

function relocate(source: FooterStatusSource, footer: FooterLike, lines: string[], width: number): string[] {
	const raw = source.text();
	const statuses = footer.footerData?.getExtensionStatuses?.();
	if (!raw || !statuses || !statuses.has(source.key)) return lines;

	const rest = [...statuses.entries()]
		.filter(([key]) => key !== source.key)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, text]) => sanitize(text));
	if (lines.length >= 3) {
		if (rest.length === 0) lines.splice(2, 1);
		else lines[2] = truncateToWidth(rest.join(" "), width, "...");
	}

	const styled = source.style(raw);
	const statusWidth = visibleWidth(styled);
	if (statusWidth >= width) {
		lines[0] = truncateToWidth(styled, width, "");
		return lines;
	}
	const left = truncateToWidth(lines[0] ?? "", Math.max(0, width - statusWidth - 1), "…");
	const padding = " ".repeat(Math.max(1, width - visibleWidth(left) - statusWidth));
	lines[0] = left + padding + styled;
	return lines;
}

export function installFooterStatus(Footer: { prototype: object }, source: FooterStatusSource | undefined): boolean {
	const g = globalThis as unknown as Record<symbol, Hook | undefined>;
	const proto = Footer.prototype as FooterProto;
	if (!proto[PATCHED]) {
		const original = proto.render;
		if (typeof original !== "function") return false;
		proto[ORIGINAL] = original as Method;
		proto.render = function (this: FooterLike, ...args: unknown[]) {
			const h = g[HOOK];
			const out = proto[ORIGINAL]!.apply(this, args) as string[];
			if (!h?.source || !Array.isArray(out) || typeof args[0] !== "number") return out;
			try {
				return relocate(h.source, this, out, args[0]);
			} catch {
				return out;
			}
		};
		proto[PATCHED] = true;
	}
	g[HOOK] = { source };
	return true;
}
