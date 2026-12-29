/**
 * A stand-in listener for pi-chains on pi's event bus: a small listener that records what it
 * hears on the pi-chains:serving channel, so a test can see which login, model and thinking
 * level each routed request went to, and when the announcement came.
 *
 * Each event is appended as one JSON line to the file CHAINS_TEST_SERVING_LOG names: the
 * event's own fields beside a kind, and requestsLogged, how many requests the fixture
 * provider had logged in CHAINS_TEST_LOG when the event arrived. The provider logs a request
 * when that request reaches it, after the router has chosen the seat, so an announcement
 * made as its request goes out arrives with that seat's own request not yet counted, while
 * one made only after the answer has ended counts it. A test can therefore tell the two
 * apart by the count, for a seat that answered and for one that only failed alike.
 * CHAINS_TEST_SERVING_MODE=throw records the event and then throws, for a test whose
 * listener fails.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The channel pi-chains announces a routed seat on. */
const CHANNEL = "pi-chains:serving";

/** What this listener does with each event it hears: record it, or record it and fail. */
const MODES = ["record", "throw"] as const;

export type ServingListenerMode = (typeof MODES)[number];

/** What CHAINS_TEST_SERVING_MODE names, or "record" when it names nothing this fixture does. */
const modeOf = (): ServingListenerMode => MODES.find((mode) => mode === process.env.CHAINS_TEST_SERVING_MODE) ?? "record";

/** How many requests the fixture provider had logged when this is called, from the file CHAINS_TEST_LOG names; none logged yet counts as zero. */
const requestsLoggedOf = (): number => {
	const path = process.env.CHAINS_TEST_LOG;

	if (!path || !existsSync(path)) {return 0;}

	try {
		return readFileSync(path, "utf8").split("\n").filter(Boolean).length;
	} catch {
		return 0;
	}
};

export default function servingRecorder(pi: ExtensionAPI): void {
	const mode = modeOf();

	pi.events.on(CHANNEL, (data) => {
		const path = process.env.CHAINS_TEST_SERVING_LOG;
		const event = data as Record<string, unknown>;

		if (path) {
			appendFileSync(path, `${JSON.stringify({ kind: "event", ...event, requestsLogged: requestsLoggedOf() })}\n`);
		}

		if (mode === "throw") {throw new Error("the stand-in serving listener fails");}
	});
}
