import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function registerExitCommand(pi: ExtensionAPI) {
	pi.registerCommand("exit", {
		description: "Quit Pi (same as /quit)",
		handler: (_args, ctx) => {
			ctx.shutdown();
		},
	});
}
