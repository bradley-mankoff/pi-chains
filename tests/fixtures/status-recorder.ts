/**
 * The interface a Chains test reads footer statuses through: an extension that wraps the
 * session's `ctx.ui.setStatus` and appends every call, as one JSON line per call, to the
 * file CHAINS_TEST_STATUS_LOG names, before passing the call on to pi unchanged.
 *
 * pi hands every extension in a session the same UI context object, so wrapping its
 * setStatus at session start — before any answer arrives — records the statuses the
 * Chains extension publishes exactly as a footer add-on would receive them, without the
 * test reading inside the extension. A cleared status is recorded with a null text.
 */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function statusRecorder(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		const path = process.env.CHAINS_TEST_STATUS_LOG;

		if (!path) {return;}

		const ui = ctx.ui;
		const original = ui.setStatus.bind(ui);

		ui.setStatus = (key: string, text: string | undefined) => {
			appendFileSync(path, `${JSON.stringify({ key, text: text ?? null })}\n`);
			original(key, text);
		};
	});
}
