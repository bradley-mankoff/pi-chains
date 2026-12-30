/**
 * A stand-in for a person navigating the session tree: `/branchsummary` navigates to the
 * conversation's first user message with summarization, exactly as the tree selector's
 * summarize choice does, and `/treefirst` navigates to the conversation's first answer
 * without a summary. Pi makes the summary itself for `/branchsummary` unless another
 * extension supplies one, and a completed `/branchsummary` navigation ends with the branch
 * summary entry on the new branch; `/treefirst` navigates without a summary.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function branchSummary(pi: ExtensionAPI): void {
	pi.registerCommand("branchsummary", {
		description: "Navigate to the first user message, summarizing the branch left behind",
		handler: async (_args, ctx) => {
			const target = ctx.sessionManager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user");

			if (!target) {
				ctx.ui.notify("no user message to navigate to", "error");

				return;
			}

			const result = await ctx.navigateTree(target.id, { summarize: true });

			ctx.ui.notify(result.cancelled ? "branch summary cancelled" : "branch summary done", "info");
		},
	});
	pi.registerCommand("treefirst", {
		description: "Navigate to the first answer, without summarizing the branch left behind",
		handler: async (_args, ctx) => {
			const target = ctx.sessionManager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "assistant");

			if (!target) {
				ctx.ui.notify("no answer to navigate to", "error");

				return;
			}

			const result = await ctx.navigateTree(target.id, { summarize: false });

			ctx.ui.notify(result.cancelled ? "tree move cancelled" : "tree move done", "info");
		},
	});
}
