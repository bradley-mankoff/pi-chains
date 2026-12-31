/**
 * A pane kept busy on purpose, for the test that a busy pane still makes its minute ask
 * (pi-chains-okq.24.7): an extension that sends itself user messages on an interval from
 * session start, each queued as a follow-up turn like a person (or an agent's tool loop)
 * sending again as soon as the last answer lands. CHAINS_TEST_BUSY_MESSAGES names how many
 * to send; CHAINS_TEST_BUSY_INTERVAL_MS how far apart (one second by default), each well
 * under the shortened minute the test runs, so routed requests keep arriving while the
 * pane's minute timer falls due.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function busyMessages(pi: ExtensionAPI): void {
	pi.on("session_start", () => {
		const count = Number(process.env.CHAINS_TEST_BUSY_MESSAGES ?? 0);
		const intervalMs = Number(process.env.CHAINS_TEST_BUSY_INTERVAL_MS ?? 0) || 1000;

		if (!(count > 0)) {return;}

		let sent = 0;
		const timer = setInterval(() => {
			if (sent++ >= count) {
				clearInterval(timer);

				return;
			}

			pi.sendUserMessage("say hello", { deliverAs: "followUp" });
		}, intervalMs);

		timer.unref();
	});
}
