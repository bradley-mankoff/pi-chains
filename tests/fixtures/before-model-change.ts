/**
 * A stand-in listener for pi-cached-compaction on pi's event bus: the small listener a test
 * uses for what the real add-on does not do on demand — record the event a planned move
 * announces, answer it, reject it, or start a compaction that never ends.
 *
 * CHAINS_TEST_BEFORE_MODEL_CHANGE_MODE names what the listener does with each event it hears:
 * "record" answers not compacted at once, "reject" hands back a promise that rejects, "bad-shape"
 * hands back a promise of a value that is not an answer, "never" hands back a promise that never
 * settles, and "hang" starts a real compaction through pi and answers only when that compaction
 * ends — which, with CHAINS_TEST_SUMMARY_HANG set for the test provider, is only when somebody
 * stops it. Each event, and the outcome of a compaction this listener started, is appended as one
 * JSON line to the file CHAINS_TEST_BEFORE_MODEL_CHANGE_LOG names, so a test reads what was
 * announced and which model had answered last while the session still sat on it.
 *
 * In "hang" and "never" modes this fixture also stands in for time: it shortens a timer of five
 * minutes or more to 100 milliseconds and a timer of exactly ten seconds to one second, from
 * outside the Chains extension, so a test does not wait out the real five-minute limit a planned
 * move waits for an answer, nor the real ten-second wait after it. The Chains extension's own
 * two timers are the only ones that long in these sessions, and a compaction unwinding for a
 * short while still settles inside the shortened ten-second wait.
 */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** The channel a planned move announces itself on, as pi-cached-compaction's README describes it. */
const CHANNEL = "cached-compaction:before-model-change";

/** The answer shapes the listener hands back, as the event's contract names them. */
type BeforeModelChangeResult = { compacted: boolean; reason?: string };

/** The event a planned move announces: the session, the real models either side of the move, and how to answer. */
type BeforeModelChangeEvent = {
	sessionId?: string;
	from?: { provider?: string; id?: string };
	to?: { provider?: string; id?: string };
	waitFor?: (promise: Promise<BeforeModelChangeResult>) => void;
};

/** What the listener can do with an event it hears, as the header above describes each. */
const MODES = ["record", "hang", "reject", "bad-shape", "never"] as const;

export type BeforeModelChangeMode = (typeof MODES)[number];

/** What CHAINS_TEST_BEFORE_MODEL_CHANGE_MODE names, or undefined for a mode this fixture does not do. */
const modeOf = (): BeforeModelChangeMode | undefined => MODES.find((mode) => mode === process.env.CHAINS_TEST_BEFORE_MODEL_CHANGE_MODE);

/** Append one JSON line to the listener's log, when the test named a file for it. */
const record = (line: Record<string, unknown>): void => {
	const path = process.env.CHAINS_TEST_BEFORE_MODEL_CHANGE_LOG;

	if (path) {appendFileSync(path, `${JSON.stringify(line)}\n`);}
};

/** The seat that answered last on the listener's live branch, as the provider and model that answered. */
const lastAnswerOf = (ctx: ExtensionContext): { provider: string; model: string } | undefined => {
	try {
		const branch = ctx.sessionManager.getBranch();
		const answered = [...branch].reverse().find((entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason !== "error" && entry.message.stopReason !== "aborted");

		if (answered?.type !== "message" || answered.message.role !== "assistant") {return undefined;}

		return { provider: answered.message.provider, model: answered.message.model };
	} catch {
		return undefined;
	}
};

export default function beforeModelChange(pi: ExtensionAPI): void {
	let liveCtx: ExtensionContext | undefined;

	// The live context is captured at session start and refreshed at each turn, so the event
	// handler can read the branch and start a compaction through the ctx pi handed to a handler
	// that is still live when the event arrives.
	pi.on("session_start", (_event, ctx) => {liveCtx = ctx;});
	pi.on("agent_start", (_event, ctx) => {liveCtx = ctx;});
	pi.on("input", (_event, ctx) => {liveCtx = ctx;});

	if (modeOf() === "hang" || modeOf() === "never") {
		// Stand in for time, from outside the Chains extension: a timer of five minutes or more
		// fires after 100 milliseconds instead, and one of exactly ten seconds after one second,
		// so the limit a planned move waits and the wait after it are shortened without the
		// extension knowing or naming shorter ones.
		const original = setTimeout;

		globalThis.setTimeout = ((handler: TimerHandler, ms?: number, ...args: Array<unknown>) =>
			original(handler as never, typeof ms === "number" && ms >= 5 * 60 * 1000 ? 100 : ms === 10 * 1000 ? 1000 : ms, ...args)) as typeof setTimeout;
	}

	pi.events.on(CHANNEL, (data) => {
		const event = data as BeforeModelChangeEvent;
		const mode = modeOf();

		record({
			kind: "event",
			sessionId: event.sessionId,
			from: event.from,
			to: event.to,
			lastAnswer: liveCtx ? lastAnswerOf(liveCtx) : undefined,
		});

		if (!event.waitFor) {return;}

		if (mode === "record") {
			event.waitFor(Promise.resolve({ compacted: false, reason: "the stand-in listener compacts nothing" }));
		} else if (mode === "reject") {
			event.waitFor(Promise.reject(new Error("the stand-in listener rejects")));
		} else if (mode === "bad-shape") {
			event.waitFor(Promise.resolve({ compacted: "yes" }) as unknown as Promise<BeforeModelChangeResult>);
		} else if (mode === "never") {
			event.waitFor(new Promise<BeforeModelChangeResult>(() => {}));
		} else if (mode === "hang" && liveCtx) {
			// Start a compaction through pi and answer only when pi reports it over: with the
			// test provider hanging its summary request, that is only after the compaction is
			// stopped from outside.
			const ctx = liveCtx;

			event.waitFor(new Promise<BeforeModelChangeResult>((resolve) => {
				ctx.compact({
					onComplete: () => {
						record({ kind: "compaction", outcome: "complete" });
						resolve({ compacted: true });
					},
					onError: (error) => {
						record({ kind: "compaction", outcome: "failed", reason: error.message });
						resolve({ compacted: false, reason: `the compaction failed: ${error.message}` });
					},
				});
			}));
		}
	});
}
