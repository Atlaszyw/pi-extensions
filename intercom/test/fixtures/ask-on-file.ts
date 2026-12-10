// Another extension that asks the user a question once the file ask-now appears in the working
// folder (checked every 200 ms), then shows which answer was picked.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

export default function askOnFile(pi: any): void {
	pi.on("session_start", (_event: unknown, ctx: any) => {
		if (!ctx.hasUI) return;
		const trigger = join(ctx.cwd, "ask-now");
		const timer = setInterval(() => {
			if (!existsSync(trigger)) return;
			rmSync(trigger, { force: true });
			void ctx.ui.select("ASK-FROM-SESSION", ["PICK-ONE", "PICK-TWO"]).then((picked: string | undefined) => {
				ctx.ui.notify(`PICKED-${picked ?? "NOTHING"}`, "info");
			});
		}, 200);
		timer.unref();
		pi.on("session_shutdown", () => clearInterval(timer));
	});
}
