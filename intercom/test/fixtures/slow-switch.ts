// Another extension whose session_before_switch handler takes a while (a save, a confirm dialog).
export default function slowSwitch(pi: any): void {
	pi.on("session_before_switch", async () => {
		await new Promise((resolve) => setTimeout(resolve, 2000));
	});
}
