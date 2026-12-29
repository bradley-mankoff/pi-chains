/**
 * The one way pi-chains reads a JSON file, replaces a file in one move and takes a lock on a
 * file: every part of pi-chains that reads or writes state files goes through here, so no reader
 * ever sees half a file and no two writers lose each other's lines.
 *
 * This module is plain JavaScript with JSDoc types and imports only Node's own modules, so the
 * settings program and the usage reader run it under plain Node with no build, and pi's
 * extension loader loads it from the extension.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Whether a value is a plain JSON object: an object that is neither null nor an array. */
export const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** What a caught value reports: an Error's message, else the value written out. */
export const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Read one JSON file as an object, or the reason it is not one. A missing
 * file is an empty object: before a Mac has the file, it runs on its
 * defaults.
 *
 * @param {string} path the file to read
 * @returns {{ file: Record<string, unknown> } | { problem: string }} the object, or why there is none
 */
export const readJsonObject = (path) => {
	let text;

	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (isObject(error) && error.code === "ENOENT") {
			return { file: {} };
		}

		return { problem: `cannot read ${path}: ${errorMessage(error)}` };
	}

	let parsed;

	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { problem: `${path} is not valid JSON: ${errorMessage(error)}` };
	}

	return isObject(parsed) ? { file: parsed } : { problem: `${path} must be a JSON object` };
};

/** Write text to a file in one move: a temporary file beside it, renamed over it, so no reader sees half of it. */
export const writeFileInOneMove = (path, text) => {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;

	writeFileSync(temp, text);
	renameSync(temp, path);
};

/**
 * Take a lock beside a file, a folder only one writer can create, waiting while another process
 * holds it and taking a lock left by a process that died. `waitMs` is how long to wait before
 * giving up, `staleMs` is how old a lock must be before it counts as abandoned and is removed.
 * Returns false when the lock is never taken in time: the caller decides what to do without it.
 *
 * @param {string} lockPath the folder to create as the lock
 * @param {number} waitMs how long to wait for the lock before giving up
 * @param {number} staleMs how old a lock must be before it is taken as abandoned
 * @returns {boolean} whether the lock was taken
 */
export const acquireFileLock = (lockPath, waitMs, staleMs) => {
	const deadline = Date.now() + waitMs;

	for (;;) {
		try {
			mkdirSync(lockPath);

			return true;
		} catch (error) {
			if (!isObject(error) || error.code !== "EEXIST") {throw error;}
		}

		try {
			if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
				rmSync(lockPath, { recursive: true, force: true });
				continue;
			}
		} catch {
			// The holder released the lock between the failed create and this look; the wait below retries.
		}

		if (Date.now() >= deadline) {return false;}

		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
	}
};
