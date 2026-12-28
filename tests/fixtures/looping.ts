/**
 * A stand-in extension that loops on purpose, for the tests that prove a looping pi is
 * stopped when its test run ends (pi-chains-okq.26.1).
 *
 * Loaded through the same launch helpers as every other fixture, in the last place, so
 * pi has started normally before it is called. It first appends one JSON line with its own
 * pid and its parent's to the file CHAINS_TEST_LOOP_READY_FILE names, so a test can find
 * and kill each process by pid. Then it loops for ever on its main thread, as a pi caught
 * in a tight loop does: it gets back to neither signal handling nor closed pipes, so only
 * SIGKILL stops it.
 */
import { appendFileSync } from "node:fs";

export default function loopingPi(): void {
	const readyFile = process.env.CHAINS_TEST_LOOP_READY_FILE;

	if (readyFile) {appendFileSync(readyFile, `${JSON.stringify({ pid: process.pid, ppid: process.ppid })}\n`);}

	while (true) {
		// Stuck on purpose, burning one core until SIGKILL stops the process.
	}
}
