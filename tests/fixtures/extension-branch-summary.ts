/**
 * An extension making its own branch summary, as an extension supplying one at
 * `session_before_tree` would: it sends the summary request straight to the physical
 * model that answered last in the entries being summarized, outside any router, and
 * hands pi the summary text.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function extensionBranchSummary(pi: ExtensionAPI): void {
	pi.on("session_before_tree", async (event, ctx) => {
		if (!event.preparation.userWantsSummary) {return undefined;}

		const answered = [...event.preparation.entriesToSummarize].reverse().find(
			(entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason !== "error" && entry.message.stopReason !== "aborted",
		);

		if (!answered || answered.type !== "message" || answered.message.role !== "assistant") {return undefined;}

		const model = ctx.modelRegistry.find(answered.message.provider, answered.message.model);

		if (!model) {return undefined;}

		const response = await ctx.modelRegistry.streamSimple(model, {
			messages: [{ role: "user", content: "Summarize this branch for navigation.", timestamp: Date.now() }],
		}).result();

		if (response.stopReason !== "stop" && response.stopReason !== "toolUse") {return undefined;}

		const summary = response.content.map((block) => block.type === "text" ? block.text : "").join("").trim();

		return summary ? { summary: { summary } } : undefined;
	});
}
