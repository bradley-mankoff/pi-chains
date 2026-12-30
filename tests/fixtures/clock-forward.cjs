/**
 * A stand-in for time passing, for a test whose session must wait out a long timer.
 *
 * Node loads this file with --require before pi's own code runs, through the NODE_OPTIONS
 * the test helpers set when a test names it. The extension's timed resume arms one timer
 * for a login's reset time; at twenty minutes that wait is real time no test can spend.
 * So when code in this pi process arms a timer more than ten minutes out (and under
 * thirty, so no other long timer is mistaken for it), the clock jumps forward by that
 * timer's delay and the timer fires almost at once, as it does when its time comes: a
 * clock that checks "has the reset time come yet" now reads it as come, and marks whose
 * reset the jump passes read as expired, exactly as after the wait. Every shorter timer
 * runs on the real clock unchanged. The jump is this pi process's alone; nothing outside
 * it sees a moved clock.
 */
"use strict";

const realNow = Date.now;
const realSetTimeout = globalThis.setTimeout;

let jumpMs = 0;

Date.now = () => realNow() + jumpMs;

globalThis.setTimeout = (callback, delay, ...args) => {
	if (typeof delay === "number" && delay > 600_000 && delay < 1_800_000) {
		jumpMs += delay;

		return realSetTimeout(callback, 100, ...args);
	}

	return realSetTimeout(callback, delay, ...args);
};
