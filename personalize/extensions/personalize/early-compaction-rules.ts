export function shouldCompactEarly(tokens: number | null | undefined, contextWindow: number, keepRecentTokens: number): boolean {
	if (typeof tokens !== "number" || !Number.isFinite(tokens)) return false;
	if (!Number.isFinite(contextWindow) || contextWindow <= 0) return false;
	if (!Number.isFinite(keepRecentTokens) || keepRecentTokens <= 0) return false;
	return tokens >= contextWindow - keepRecentTokens;
}
