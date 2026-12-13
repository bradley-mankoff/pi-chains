/**
 * A person picking a model by hand, as a test stands in for it: a `/pickmodel`
 * command that sets the session's model to the one CHAINS_TEST_PICK_MODEL names
 * ("provider/model"), as the /model command and model cycling do, and then says
 * so in a notice the TUI driver can wait for. pi shows the switch this
 * extension makes as model_select, exactly as it shows a person's own switch,
 * without the test driving pi's model selector by keystrokes.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function modelSwitch(pi: ExtensionAPI): void {
	pi.registerCommand("pickmodel", {
		description: "Set the session's model to CHAINS_TEST_PICK_MODEL, as picking a model by hand does",
		handler: async (_args, ctx) => {
			const spec = process.env.CHAINS_TEST_PICK_MODEL ?? "";
			const slash = spec.indexOf("/");
			const model = slash > 0 ? ctx.modelRegistry.find(spec.slice(0, slash), spec.slice(slash + 1)) : undefined;

			if (!model) {
				ctx.ui.notify(`no such model ${spec}`, "error");

				return;
			}

			await pi.setModel(model);
			ctx.ui.notify(`picked ${spec}`, "info");
		},
	});
}
