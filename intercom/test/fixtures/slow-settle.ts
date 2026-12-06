// Another extension whose agent_settled handler awaits something (a status write, a notification).
export default function slowSettle(pi: any): void {
	pi.on("agent_settled", async () => {
		await new Promise((resolve) => setTimeout(resolve, 4000));
	});
}
