/**
 * The watcher every pi a Chains test starts carries, so no pi outlives its test run.
 *
 * Node loads this file with --require before pi's own code runs, through the NODE_OPTIONS
 * the test helpers set for each pi they start. On pi's main thread it only starts a worker
 * thread, which keeps checking while the main thread is stuck in a tight loop and could run
 * no timer of its own. The worker lives inside the pi process, so it cannot be killed
 * separately from the pi it guards.
 *
 * About four times a second the worker checks that pi's parent is unchanged and that every
 * pid in CHAINS_TEST_RUN_PIDS is alive: the test process that started pi, Node's test
 * runner when that started the test process, and those of any outer test run. When any is
 * gone the worker sends SIGKILL to its own pi, because a pi stuck in a tight loop ignores
 * SIGTERM.
 *
 * The watcher prints nothing and never keeps a finished pi open: the main thread unrefs the
 * worker, while the worker's own timer keeps the worker itself running. A watcher that
 * fails to start leaves pi running as it would without this file.
 *
 * Node also loads this file in every worker thread of pi's, including this one. Only the
 * main thread starts a watcher, and only a worker whose workerData carries the strayPiWatch
 * marker is one, so there is one watcher in each pi.
 */
"use strict";

const { Worker, isMainThread, workerData } = require("node:worker_threads");

/** Whether a pid still names a live process: one this user may not signal is alive too. */
const pidAlive = (pid) => {
	try {
		process.kill(pid, 0);

		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
};

if (isMainThread) {
	const runPids = (process.env.CHAINS_TEST_RUN_PIDS ?? "").split(",").filter(Boolean).map(Number);

	try {
		const watcher = new Worker(__filename, { workerData: { strayPiWatch: true, parentPid: process.ppid, runPids } });

		watcher.on("error", () => {});
		watcher.unref();
	} catch {
		// A pi whose watcher could not start runs as it did before the watcher existed.
	}
} else if (workerData?.strayPiWatch === true) {
	const { parentPid, runPids } = workerData;

	setInterval(() => {
		if (process.ppid !== parentPid || !runPids.every(pidAlive)) {process.kill(process.pid, "SIGKILL");}
	}, 250);
}
