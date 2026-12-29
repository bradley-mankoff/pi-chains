/**
 * A person picking a model or a thinking level by hand, as a test stands in for it: a
 * `/pickmodel` command that sets the session's model to the one it is given as its argument
 * ("provider/model"), or to the one CHAINS_TEST_PICK_MODEL names when given none, as the
 * /model command and model cycling do, and a `/pickthinking`
 * command that sets the session's thinking level to the one CHAINS_TEST_PICK_THINKING names,
 * as the /think command and level cycling do; each then says so in a notice the TUI driver
 * can wait for. pi shows the switch this extension makes as model_select, and the level
 * change as thinking_level_select, exactly as it shows a person's own, without the test
 * driving pi's selectors by keystrokes.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

type ThinkingLevel = (typeof THINKING_LEVELS)[number];

const isThinkingLevel = (value: string): value is ThinkingLevel => THINKING_LEVELS.some((level) => level === value);

export default function modelSwitch(pi: ExtensionAPI): void {
	pi.registerCommand("pickmodel", {
		description: "Set the session's model to CHAINS_TEST_PICK_MODEL, as picking a model by hand does",
		handler: async (args, ctx) => {
			const spec = args.trim() || (process.env.CHAINS_TEST_PICK_MODEL ?? "");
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

	pi.registerCommand("pickthinking", {
		description: "Set the session's thinking level to CHAINS_TEST_PICK_THINKING, as picking a thinking level by hand does",
		handler: async (_args, ctx) => {
			const level = process.env.CHAINS_TEST_PICK_THINKING ?? "";

			if (!isThinkingLevel(level)) {
				ctx.ui.notify(`no such thinking level ${level}`, "error");

				return;
			}

			pi.setThinkingLevel(level);
			ctx.ui.notify(`picked thinking ${level}`, "info");
		},
	});
}
