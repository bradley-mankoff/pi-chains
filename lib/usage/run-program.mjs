/**
 * Running another program from the usage reader: the one way a provider part runs a
 * program (the Keychain's `security`, a key given as a shell command, and later
 * `agy` and `muse`). The program gets no input, a time limit and a cap on its
 * output; when the limit passes, the program and everything it started are ended.
 * Running one never blocks the process that asked: the promise settles when the
 * program ends, times out or cannot start, and this function never throws.
 *
 * This module is plain JavaScript with JSDoc types and imports only Node's own
 * modules, so it runs under plain Node with no build.
 */
import { spawn } from "node:child_process";

/** How long a program may run by default, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 5000;

/** The most standard output kept from a program, in bytes. A program printing more is cut off. */
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;

/**
 * Run one program to its end, its time limit or the output cap, whichever comes first.
 * Standard input is closed at once, so a program waiting on it ends instead of hanging.
 * On POSIX the program runs in its own process group, and a timeout ends the whole
 * group, so nothing the program started outlives the limit.
 *
 * @param {string} command the program to run, by path or by name
 * @param {Array<string>} args its arguments
 * @param {{ timeoutMs?: number, maxOutputBytes?: number }} [options] the time limit and output cap
 * @returns {Promise<{ status: number | null, stdout: string, problem?: string }>} the exit status and
 *   trimmed standard output, or why the program could not run at all
 */
export const runProgram = async (command, args, options = {}) => {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

	return await new Promise((resolve) => {
		let settled = false;
		let timedOut = false;
		let chunks = [];
		let keptBytes = 0;
		let child;

		const endGroup = () => {
			if (child.pid === undefined) {
				child.kill("SIGKILL");

				return;
			}

			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
		};

		const timer = setTimeout(() => {
			timedOut = true;
			endGroup();
		}, timeoutMs);

		const settle = (result) => {
			if (settled) {
				return;
			}

			settled = true;
			clearTimeout(timer);
			resolve(result);
		};

		try {
			child = spawn(command, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
		} catch {
			settle({ status: null, stdout: "", problem: `${command} could not be started` });

			return;
		}

		child.stdout.on("data", (chunk) => {
			if (keptBytes < maxOutputBytes) {
				const kept = chunk.subarray(0, maxOutputBytes - keptBytes);

				chunks.push(kept);
				keptBytes += kept.length;
			}

			if (keptBytes >= maxOutputBytes) {
				endGroup();
			}
		});
		// Standard error is read and dropped: a program's own complaint never reaches a caller.
		child.stderr.on("data", () => {});

		child.on("error", () => {
			settle({ status: null, stdout: "", problem: `${command} could not be started` });
		});
		child.on("close", (status) => {
			const stdout = Buffer.concat(chunks).toString("utf8").trim();

			chunks = [];

			const result = { status, stdout };

			if (timedOut) {
				result.problem = `${command} timed out`;
			}

			settle(result);
		});
	});
};
