/**
 * An extension that, inside its own `session_before_compact` handler, makes a direct
 * request to another Chain role (chain/scout through the model registry) and then lets
 * pi make the summary itself. The direct request routes while the compaction is being
 * announced, before pi routes its own summary request.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function directInBeforeCompact(pi: ExtensionAPI): void {
	pi.on("session_before_compact", async (_event, ctx) => {
		const model = ctx.modelRegistry.find("chain", "scout");

		if (model) {
			await ctx.modelRegistry.streamSimple(model, {
				messages: [{ role: "user", content: "say hello", timestamp: Date.now() }],
			}).result();
		}

		return undefined;
	});
}
