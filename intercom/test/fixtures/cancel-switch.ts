// Another extension that refuses every session switch (as a "discard this session?" dialog answered no would).
export default function cancelSwitch(pi: any): void {
	pi.on("session_before_switch", async () => ({ cancel: true }));
}
