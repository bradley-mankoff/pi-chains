/**
 * An extension making a direct request, as another add-on does when it asks the model
 * registry for a response outside the session's own turn: a `/direct` command that streams
 * a short request to the Chain role CHAINS_TEST_DIRECT_MODEL names ("chain/<role>") through
 * `ctx.modelRegistry.streamSimple`, and says so in a notice the TUI driver can wait for.
 * The request reaches the router as a direct request, without the session's own model
 * changing, exactly as such an add-on's request would route.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function directRequest(pi: ExtensionAPI): void {
	pi.registerCommand("direct", {
		description: "Send a direct request to a Chain role through the model registry, as another add-on would",
		handler: async (_args, ctx) => {
			const spec = process.env.CHAINS_TEST_DIRECT_MODEL ?? "";
			const slash = spec.indexOf("/");
			const model = slash > 0 ? ctx.modelRegistry.find(spec.slice(0, slash), spec.slice(slash + 1)) : undefined;

			if (!model) {
				ctx.ui.notify(`no such model ${spec}`, "error");

				return;
			}

			try {
				const stream = ctx.modelRegistry.streamSimple(model, {
					messages: [{ role: "user", content: "say hello", timestamp: Date.now() }],
				});
				const message = await stream.result();

				if (message.stopReason === "error") {
					ctx.ui.notify(`direct failed: ${message.errorMessage ?? "unknown error"}`, "error");

					return;
				}

				ctx.ui.notify(`direct answered by ${message.provider}/${message.model}`, "info");
			} catch (error) {
				ctx.ui.notify(`direct failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});
}
