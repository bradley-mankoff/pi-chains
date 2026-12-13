/**
 * The Factory's Notices, as a test stands in for them: an extension whose `/notice` command
 * sends a custom message with triggerTurn while the session is idle, the way the Factory
 * delivers a Notice to a Manager pane. A test drives it through an RPC prompt of `/notice`
 * and reads back which physical model the turn it starts reached.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function notice(pi: ExtensionAPI): void {
	pi.registerCommand("notice", {
		description: "Send a custom message with triggerTurn, as a Factory Notice arrives",
		handler: async () => {
			pi.sendMessage(
				{ customType: "test-notice", content: "A notice, not a new task: carry on with the work.", display: true },
				{ triggerTurn: true },
			);
		},
	});
}
