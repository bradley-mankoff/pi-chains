/**
 * Reporting a problem once: one plain line per distinct problem in this pi process, never a
 * stopped session.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

// One report per process, so a broken file does not fill a Run's log on every request.
const reported = new Set<string>();

/**
 * Report a problem once, unless the session runs in the TUI: a mid-session stderr write lands
 * where the cursor is, over the input box, until the next render wipes it, while the
 * display:true chat message already tells the TUI user. Print, json and rpc keep stderr, their
 * only channel. A skipped TUI report is not marked, so a later session in another mode still
 * reports it.
 */
export const reportOnce = (problem: string, mode?: ExtensionContext["mode"]): void => {
	if (mode === "tui") {return;}

	if (reported.has(problem)) {return;}

	reported.add(problem);
	console.error(problem);
};

/**
 * Report a problem where the session can see it: a warning line in the pane in the TUI,
 * where a mid-session stderr write would land over the input box, and stderr in print,
 * json and rpc sessions.
 */
export const reportWarning = (problem: string, ctx: ExtensionContext): void => {
	if (ctx.mode === "tui") {
		try {
			ctx.ui.notify(problem, "warning");
		} catch {
			// A report that cannot be shown never stops the request.
		}

		return;
	}

	console.error(problem);
};
