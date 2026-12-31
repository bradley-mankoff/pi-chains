/**
 * Running another program from the usage reader: the one way a provider part runs a
 * program (the Keychain's `security`, a key given as a shell command, `agy` and
 * `muse`). The program gets no input, a time limit and a cap on its output; when
 * the limit passes, the program and everything it started are ended. A caller may
 * add environment values for the run alone (such as a maker's no-auto-update
 * switch); they ride over the process's own environment, never replacing it.
 * Running one never blocks the process that asked: the promise settles when the
 * program ends, times out or cannot start, and this function never throws. It
 * settles at the time limit whatever the pipes do — a descendant that left the
 * program's process group while holding an output pipe cannot hold the run past
 * the limit — and shortly after the program exits, without waiting for a
 * background child still holding a pipe to finish: its answer is kept, and what
 * the group still holds is ended. A descendant in its own group is beyond the
 * group's reach either way; settling at the limit is what bounds the run then.
 *
 * Both output streams come back, each capped: standard output for the caller to
 * read as it understands it, and standard error only so a caller can tell what a
 * failed run meant (above all, that it asked the person to sign in) without ever
 * showing or saving what the program printed. This runner shows neither.
 *
 * This module is plain JavaScript with JSDoc types and imports only Node's own
 * modules, so it runs under plain Node with no build.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** How long a program may run by default, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 5000;

/**
 * The first of the given places that stands as a runnable program file, or
 * undefined when none does: the fixed places a maker's program is looked for,
 * never the shell's PATH, which a login-started app does not have. A place
 * holding a folder or a file that may not be run is passed over.
 *
 * @param {Array<string>} candidates the places to try, in order
 * @returns {string | undefined}
 */
export const executableOf = (candidates) => {
	for (const candidate of candidates) {
		try {
			accessSync(candidate, constants.X_OK);

			if (statSync(candidate).isFile()) {
				return candidate;
			}
		} catch {
			// Not there, or not runnable: the next place is tried.
		}
	}

	return undefined;
};

/**
 * Where a maker's program may be found, in order: the stand-in place a test
 * names when it sets the given environment variable, else the fixed places it
 * is installed — `~/.local/bin` first (the maker's installer), then
 * `/opt/homebrew/bin` (Homebrew). Never the shell's PATH, which an app started
 * at login does not have.
 *
 * @param {Record<string, string | undefined>} env the environment to look in
 * @param {string} envName the variable naming a stand-in place, where a test sets one
 * @param {string} name the program's own name in those places
 * @returns {Array<string>}
 */
export const programCandidates = (env, envName, name) => {
	const standIn = env[envName];

	if (standIn !== undefined && standIn.length > 0) {
		return [standIn];
	}

	return [join(env.HOME || homedir(), ".local", "bin", name), `/opt/homebrew/bin/${name}`];
};

/** The most of either output stream kept from a program, in bytes. A program printing more is cut off. */
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;

/** How long a maker's usage program (`agy usage --json`, `muse usage --json`) may run by default, in milliseconds: inside the reader core's stale age for a check lock (30 seconds), with room to save the reading, so a waiting caller never takes the lock over while this check still runs. A caller's pinned limit replaces it. */
const USAGE_PROGRAM_TIMEOUT_MS = 20_000;

/** How long to keep collecting a program's output after it exits, in milliseconds: long enough for the last of its pipe to arrive, short enough that a background child holding the pipe cannot hold the run. */
const EXIT_DRAIN_MS = 250;

/**
 * Run one program to its end, its time limit or the output cap, whichever comes first.
 * Standard input is closed at once, so a program waiting on it ends instead of hanging.
 * On POSIX the program runs in its own process group, and a timeout ends the whole
 * group, so nothing in the group outlives the limit. The promise settles at the
 * limit even if something outside the group still holds an output pipe, and
 * shortly after the program exits even if a background child in the group still
 * holds one (that child is ended then); the output collected by settling is the
 * run's answer.
 *
 * @param {string} command the program to run, by path or by name
 * @param {Array<string>} args its arguments
 * @param {{ timeoutMs?: number, maxOutputBytes?: number, env?: Record<string, string>, cwd?: string, signal?: AbortSignal }} [options] the time limit,
 *   the output cap, environment values added for this run alone over the process's own environment, the folder to run in, and a signal that ends the run and its whole process group at once when aborted
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, timedOut?: boolean, problem?: string, aborted?: boolean }>} the exit status and
 *   trimmed output of both streams, or why the program could not run at all
 */
export const runProgram = async (command, args, options = {}) => {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

	return await new Promise((resolve) => {
		let settled = false;
		let timedOut = false;
		let aborted = false;
		let chunks = [];
		let keptBytes = 0;
		let errorChunks = [];
		let keptErrorBytes = 0;
		let child;
		let exitStatus;
		let drainTimer;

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

		/** Stop the run at once, for a caller aborting it: the whole group ends and the run settles with what was collected so far. */
		const stopRun = () => {
			aborted = true;
			endGroup();
			settle(undefined);
		};

		/** Settle the run once, with the output collected so far. Settling releases the output pipes, so nothing holding one can keep this process — or the caller awaiting the run — waiting past the settle. */
		const settle = (status, problemText) => {
			if (settled) {
				return;
			}

			settled = true;
			clearTimeout(timer);

			options.signal?.removeEventListener("abort", stopRun);

			if (drainTimer !== undefined) {
				clearTimeout(drainTimer);
			}

			child?.stdout?.destroy();
			child?.stderr?.destroy();

			const stdout = Buffer.concat(chunks).toString("utf8").trim();
			const stderr = Buffer.concat(errorChunks).toString("utf8").trim();

			chunks = [];
			errorChunks = [];

			const result = { status: status ?? exitStatus ?? null, stdout, stderr };

			if (aborted) {
				result.aborted = true;
				result.problem = `${command} was stopped`;
			} else if (timedOut) {
				result.timedOut = true;
				result.problem = `${command} timed out`;
			} else if (problemText !== undefined) {
				result.problem = problemText;
			}

			resolve(result);
		};

		// At the limit the run settles at once, whatever the pipes still hold: a descendant in its own group holding a pipe would otherwise keep the caller waiting far past the limit.
		const timer = setTimeout(() => {
			timedOut = true;
			endGroup();
			settle(undefined);
		}, timeoutMs);

		// A caller stopping the run ends the whole group at once and settles with what was
		// collected so far, instead of at the time limit.
		if (options.signal?.aborted) {
			aborted = true;
			settle(null);

			return;
		}

		options.signal?.addEventListener("abort", stopRun, { once: true });

		try {
			child = spawn(command, args, {
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, ...options.env },
				cwd: options.cwd,
			});
		} catch {
			settle(null, `${command} could not be started`);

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
		// Standard error is kept capped beside standard output, for the caller to read as it understands a run; it is never shown or saved from here.
		child.stderr.on("data", (chunk) => {
			if (keptErrorBytes < maxOutputBytes) {
				const kept = chunk.subarray(0, maxOutputBytes - keptErrorBytes);

				errorChunks.push(kept);
				keptErrorBytes += kept.length;
			}
		});

		child.on("error", () => {
			settle(null, `${command} could not be started`);
		});
		child.on("exit", (status) => {
			exitStatus = status;
			// The program is gone; keep collecting its last pipe output only briefly. A background child still holding the pipe must not hold the run, so at the drain's end what the group still holds is ended and the run settles with the program's own exit status and output.
			drainTimer = setTimeout(() => {
				endGroup();
				settle(status);
			}, EXIT_DRAIN_MS);
		});
		child.on("close", (status) => {
			settle(status);
		});
	});
};

/**
 * Run a maker's own usage program once (`agy usage --json`, `muse usage --json`): the first standing place among the candidates, in a private temporary working folder removed afterwards (never the caller's folder, where a pi session's project files lie), with no input, the run's environment additions, and the usage programs' time limit unless the caller pinned one. What the program prints comes back as runProgram returns it, for the caller to read as it understands a run; this helper shows and saves neither stream.
 *
 * @param {{ env: Record<string, string | undefined>, timeoutMs?: number, signal?: AbortSignal }} context what a provider part is given, for its pinned time limit and stop signal where it has them
 * @param {Array<string>} candidates where the program may be found, in order
 * @param {Record<string, string>} env environment values added for this run alone
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, timedOut?: boolean, problem?: string, missing?: boolean }>} the run's outcome, or `missing` where no candidate stands as a runnable program
 */
export const runUsageProgram = async (context, candidates, env) => {
	const program = executableOf(candidates);

	if (program === undefined) {
		return { status: null, stdout: "", stderr: "", missing: true };
	}

	let workingDir;

	try {
		workingDir = mkdtempSync(join(tmpdir(), "pi-chains-usage-"));
	} catch {
		return { status: null, stdout: "", stderr: "", problem: "no working folder could be made" };
	}

	try {
		return await runProgram(program, ["usage", "--json"], {
			timeoutMs: context.timeoutMs ?? USAGE_PROGRAM_TIMEOUT_MS,
			env,
			cwd: workingDir,
			signal: context.signal,
		});
	} finally {
		try {
			rmSync(workingDir, { recursive: true, force: true });
		} catch {
			// A child the run left writing in the folder defeats its removal (and may outlive the run outside the program's group). Removing the folder must never throw away the run's answer, so a failed cleanup is left behind rather than reported.
		}
	}
};
