/**
 * One provider reply's reset time, read the few ways providers give it: epoch seconds
 * (or milliseconds, past the year 5138 in seconds), an ISO date string, or a numeric
 * string of either. The one parser the Codex and Token Harbor providers share, so for
 * them the ways a reset can be written are told apart in one place.
 *
 * A time past the largest date JavaScript can name (8.64e15 ms) reads as no reset
 * time, with the window kept: rendering it later would throw, and a reset the
 * calendar cannot name is unknown, never a crash. Null is also the answer for a
 * missing or unreadable value.
 *
 * This module is plain JavaScript with JSDoc types and imports nothing, so it runs
 * under plain Node with no build.
 */

/** The largest time in epoch milliseconds JavaScript's Date can name. */
const MAX_TIME_MS = 8_640_000_000_000_000;

/** One of a number's two readings (epoch seconds, or milliseconds past the year 5138) as epoch milliseconds, or null past the calendar. */
const epochMsOf = (number) => {
	const ms = number > 100_000_000_000 ? Math.round(number) : Math.round(number * 1000);

	return ms > 0 && ms <= MAX_TIME_MS ? ms : null;
};

/**
 * One reset time as epoch milliseconds, or null when the reply gives none that reads.
 *
 * @param {unknown} value the reply's reset field: epoch seconds or milliseconds, or an ISO string
 * @returns {number | null}
 */
export const resetMsOf = (value) => {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return epochMsOf(value);
	}

	if (typeof value === "string" && value.trim().length > 0) {
		const asNumber = Number(value);

		if (Number.isFinite(asNumber) && asNumber > 0) {
			return epochMsOf(asNumber);
		}

		const parsed = Date.parse(value);

		return Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_TIME_MS ? parsed : null;
	}

	return null;
};
