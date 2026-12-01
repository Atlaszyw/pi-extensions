/**
 * Real-API smoke test: main conversation on one provider and compaction on another,
 * through a real pi process, using the credentials in your pi agent dir.
 *
 * Runs in a throwaway agent dir whose auth.json / models.json are symlinks to the real
 * ones (no key is copied), so your sessions and settings are not touched.
 *
 * Usage:
 *   node test/real-deepseek.mjs [--main deepseek/deepseek-flash] [--compact deepseek-anthropic/deepseek-v4-flash]
 *                               [--source-agent-dir ~/.pi/agent]
 */
import { existsSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { startPi } from "./harness.mjs";

const { values } = parseArgs({
	options: {
		main: { type: "string", default: "deepseek/deepseek-flash" },
		compact: { type: "string", default: "deepseek-anthropic/deepseek-v4-flash" },
		"source-agent-dir": {
			type: "string",
			default: process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"),
		},
	},
});

const agentDir = mkdtempSync(join(tmpdir(), "cm-real-agent-"));
const workDir = mkdtempSync(join(tmpdir(), "cm-real-work-"));
for (const file of ["auth.json", "models.json"]) {
	const source = join(values["source-agent-dir"], file);
	if (existsSync(source)) symlinkSync(source, join(agentDir, file));
}
// Keep almost nothing verbatim so a two-turn conversation has something to summarize.
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));

console.log(`main model:       ${values.main}`);
console.log(`compaction model: ${values.compact}`);

const pi = startPi({
	agentDir,
	workDir,
	model: values.main,
	args: ["--thinking", "off", "--compaction-model", values.compact],
	timeoutMs: 180000,
});

let failed = false;
try {
	await pi.prompt("用一句话介绍一下 Rust 的所有权。");
	await pi.prompt("再用一句话说说借用检查器。");
	const errors = pi.assistantErrors();
	if (errors.length > 0) throw new Error(`主模型请求失败：\n  ${errors.join("\n  ")}`);
	const answeredBy = [
		...new Set(
			pi.events
				.filter((m) => m.type === "message_end" && m.message?.role === "assistant")
				.map((m) => `${m.message.provider}/${m.message.model}`),
		),
	];
	console.log(`对话回复来自:     ${answeredBy.join(", ")}`);
	if (answeredBy.length !== 1 || answeredBy[0] !== values.main) {
		throw new Error(`对话没有只走 ${values.main}`);
	}

	const res = await pi.send({ type: "compact" });
	if (!res.success) throw new Error(`compact 失败：${res.error ?? JSON.stringify(res)}`);
	const { details = {}, summary, usage } = res.data;

	console.log("\n--- 扩展通知 ---");
	for (const n of pi.notifications()) console.log(n);
	console.log("\n--- 结果 ---");
	console.log(`compactionModel: ${details.compactionModel ?? "(未设置：走了 pi 默认，即主模型)"}`);
	console.log(`usage: input=${usage?.input} output=${usage?.output}`);
	console.log(`summary 开头:\n${summary.slice(0, 400)}`);

	if (details.compactionModel !== values.compact.replace(/:[a-z]+$/, "")) {
		failed = true;
		console.error(`\n✖ 压缩没有使用 ${values.compact}`);
	} else {
		console.log(`\n✔ 主对话走 ${values.main}，压缩走 ${details.compactionModel}`);
	}
} catch (err) {
	failed = true;
	console.error(`\n✖ ${err.message}`);
	for (const n of pi.notifications()) console.error(`  通知: ${n}`);
} finally {
	await pi.stop();
}
process.exit(failed ? 1 : 0);
