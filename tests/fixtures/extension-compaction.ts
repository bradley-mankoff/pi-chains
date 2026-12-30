/**
 * An extension making its own compaction summary, as pi-cached-compaction does: at
 * `session_before_compact` it sends the summary request straight to the physical model
 * that answered last in the conversation, outside any router, and hands pi the summary
 * as the compaction. CHAINS_TEST_EXTENSION_COMPACTION_MODE=cancel makes it cancel the
 * compaction instead, as an extension refusing the summary would.
 * CHAINS_TEST_EXTENSION_COMPACTION_MODE=fail makes it send its summary request and then
 * return undefined, discarding the answer, as an attempt that got no usable summary does:
 * pi then makes the summary itself.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function extensionCompaction(pi: ExtensionAPI): void {
	pi.on("session_before_compact", async (event, ctx) => {
		if (process.env.CHAINS_TEST_EXTENSION_COMPACTION_MODE === "cancel") {return { cancel: true };}

		const answered = [...event.branchEntries].reverse().find(
			(entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason !== "error" && entry.message.stopReason !== "aborted",
		);

		if (!answered || answered.type !== "message" || answered.message.role !== "assistant") {return undefined;}

		const model = ctx.modelRegistry.find(answered.message.provider, answered.message.model);

		if (!model) {return undefined;}

		const response = await ctx.modelRegistry.streamSimple(model, {
			messages: [{ role: "user", content: "Summarize this conversation for compaction.", timestamp: Date.now() }],
		}).result();

		if (process.env.CHAINS_TEST_EXTENSION_COMPACTION_MODE === "fail") {return undefined;}

		if (response.stopReason !== "stop" && response.stopReason !== "toolUse") {return undefined;}

		const summary = response.content.map((block) => block.type === "text" ? block.text : "").join("").trim();

		if (!summary) {return undefined;}

		return { compaction: { summary, firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } };
	});
}
