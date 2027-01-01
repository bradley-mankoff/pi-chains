/**
 * The usage reader's core: it finds every login the provider parts know, answers from the
 * saved numbers at once, and checks a login only when its numbers are more than a minute
 * old, when its last good check is more than five minutes old however recent its last
 * answer is and five minutes have passed since its last check attempt, or when the
 * caller asks for a check now, sharing one check between every caller that asks at the
 * same time, in this process or in many. The command in
 * bin/pi-chains-usage.mjs is a thin caller of getUsage; the Chain extension calls
 * getUsage in its own process and never waits for a check, and calls
 * abortOpenUsageChecks when a session shuts down so a check still open in that
 * process is stopped at once instead of holding the process open.
 *
 * The saved file is `${XDG_STATE_HOME:-~/.local/state}/pi-chains/usage.json`, readable
 * only by the person (0600) and holding no key or token: credentials are read from pi's
 * login files, its model list and the Keychain at check time and never written here or
 * printed. Beside it, `usage-history.jsonl` in the same folder is only ever added to, one
 * line for each changed reading (a window, a balance, or Token Harbor's free allowance),
 * so what a token truly costs on each subscription can be worked out later; it is as
 * private, and holds no key, token or account name either. A Codex seat's banked resets
 * and note ride beside its windows in the saved entry and in the answer; they add no
 * history line, and a check or answer that brings none leaves them as they were. Saving a
 * reading goes through saveReading alone, under a short lock, and replaces the file in one
 * move, so no reader sees half of it. A check runs under a lock of its own for each login;
 * a process that finds that lock held starts no check of its own, and a caller that chose
 * to wait looks at the saved file again until the check ends, instead of blocking.
 *
 * A failed or signed-out check keeps the last good numbers with their own time and records
 * only the state and reason of the last check; a "too many requests" reply additionally
 * parks the login until the time it named (five minutes when it names none), and no caller
 * — not even one asking for a check now — asks that provider again before then.
 *
 * This module is plain JavaScript with JSDoc types. It imports only Node's own modules,
 * lib/files.mjs and its own folder: never pi and never the Chain extension, so the command
 * runs under plain Node with no build.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireFileLock, errorMessage, isObject, readJsonObject, writeFileInOneMove } from "../files.mjs";
import { claudeProvider } from "./providers/claude.mjs";
import { codexProvider } from "./providers/codex.mjs";
import { geminiProvider } from "./providers/gemini.mjs";
import { museProvider } from "./providers/muse.mjs";
import { openCodeGoProvider } from "./providers/opencode-go.mjs";
import { openRouterProvider } from "./providers/openrouter.mjs";
import { tokenHarborProvider } from "./providers/tokenharbor.mjs";
import { runProgram } from "./run-program.mjs";

/**
 * One usage window's reading, as a provider part reports it: the window's id, how much of
 * it is used in percent (0 to 100, exactly as the provider gave it) and when it resets, in
 * epoch milliseconds.
 *
 * @typedef {{ id: string, percentUsed: number, resetsAt: number | null }} WindowReading
 */

/**
 * One line of the usage history: one window reading that was new — first read, or its
 * number, reset time or the login's plan changed — as this reader keeps it forever. Times
 * are ISO strings. `previousPercentLastSeenAt` is the last time the number before this one
 * was still seen (that window's own last-seen time in the saved entry), or null when there
 * was no number before it, so an unchanged stretch and a stretch when nobody looked can be
 * told apart. A balance line (`windowId` "balance") and Token Harbor's free allowance
 * line (`windowId` "free") are kept the same way, with no percent of their own to name:
 * a balance line's `percentUsed` and `resetsAt` are null and it carries the balance's
 * dollar amounts, and a free line carries whether the free allowance is spent beside
 * the percent used the reply gave for it, where it gave one.
 *
 * @typedef {{ checkedAt: string, loginId: string, piLogins: Array<string>, plan: string | null, windowId: string, percentUsed: number | null, resetsAt: string | null, source: "check" | "answer", previousPercentLastSeenAt: string | null, balanceRemaining?: number, balanceTotalCredits?: number, balanceTotalUsage?: number, freeSpent?: boolean | null }} HistoryLine
 */

/**
 * One check's outcome, as a provider part reports it: a good check's new readings, a
 * signed-out login's plain reason, or a failed check's plain reason. A good check may
 * carry a balance instead of windows (a login that is paid down: its dollars left, bought
 * and spent), and Token Harbor's good check carries its free allowance apart from its
 * weekly Pass window (whether it is spent, the percent used where the reply gave one, and
 * when it comes back). A Codex seat's good check may also carry its banked resets (each
 * one's title and expiry in epoch milliseconds or null) and its note (Codex's own words
 * where a limit is reached, else null): a check that carries either replaces the saved
 * one, a check or answer that carries neither leaves the saved ones standing — a resets
 * listing that failed carries none, so the last known resets stay — and neither adds a
 * history line. A failed Codex check may carry them too, where its reply named no window
 * that could be identified: the note and any resets that landed beside that reply replace
 * the saved ones while the last saved windows stand beside the failure. A good or failed outcome
 * may carry `receivedAt`: when the reply its readings came
 * from arrived, by the run's clock. The core stamps such a reading at that time instead
 * of when the check finished, so a provider that asked a second address beside the first
 * and gave up on it neither re-dates the reading — an answer saved meanwhile, with a
 * newer percent, would otherwise be overwritten by this older one — nor holds the next
 * check back by the time spent giving up. For a failed outcome that stamp is the failed
 * check's time, throttling the next check from the reply's arrival. `retryAfterMs` on a
 * failed outcome is set only by the core's HTTP half, for a "too many requests" reply:
 * the wait it named, counted from when the reply arrived.
 *
 * @typedef {{ state: "good", plan?: string, accountName?: string, windows?: Array<WindowReading>, balance?: { remaining: number, totalCredits: number, totalUsage: number }, planExhausted?: boolean | null, freeAllowance?: { spent: boolean | null, percentUsed: number | null, resetsAt: number | null }, resetCredits?: Array<{ title: string, expiresAt: number | null }>, note?: string | null, receivedAt?: number } | { state: "signed-out" | "failed", reason: string, retryAfterMs?: number, receivedAt?: number, resetCredits?: Array<{ title: string, expiresAt: number | null }>, note?: string | null }} CheckOutcome
 */

/**
 * What a provider part fetches with: one GET whose outcome is already in the reader's
 * words — the parsed body on a 200, signed out on a refused credential (401 or 403), a
 * failure with a plain reason otherwise, and for a "too many requests" reply the wait it
 * named (five minutes when it named none). A body carries `receivedAt`, when its reply
 * arrived by the run's clock, for a provider part to stamp its reading by. A response
 * body is never carried into a reason, so no credential or provider text reaches the
 * saved file or an output. Its optional third parameter is a stop signal for this
 * fetch: a part may pass its own beside the check's, the core joins the two where it
 * gives one, and either one ending ends the fetch.
 *
 * @typedef {(url: string, headers: Record<string, string>, signal?: AbortSignal) => Promise<{ body: unknown, receivedAt?: number } | { state: "signed-out" | "failed", reason: string, retryAfterMs?: number, receivedAt?: number }>} FetchJson
 */

/**
 * What a provider part is given: the clock, the environment, pi's login entries and
 * model base URLs by pi login name (credentials stay in memory here and are never saved or
 * printed), the shared HTTP half, and the one way to run another program. The clock is a
 * function, read when the check runs: a caller-supplied time (a test's pinned clock) counts
 * forward from the real time the run began, so waiting for a lock or a slow reply moves the
 * stamp with it instead of backdating the check to when the run started.
 *
 * @typedef {object} ProviderContext
 * @property {() => number} now the current time in epoch milliseconds, read when asked
 * @property {() => number} saveNow the current time in epoch milliseconds read at the moment a reading is saved, for judging saved stamps against (see saveReading): the same clock as `now`, read later, unless a test pins the saving moment separately (PI_CHAINS_USAGE_TEST_SAVE_NOW_MS) so a reading's own time and the time it is saved can differ as they do when a save waits on the lock
 * @property {Record<string, string | undefined>} env the process environment
 * @property {Map<string, Record<string, unknown>>} authByName pi's login entries by pi login name, first folder winning
 * @property {Map<string, Set<string>>} baseUrlsByProvider the model base URLs each pi login's models use
 * @property {Map<string, { baseUrl: string | undefined, apiKey: string | undefined }>} modelProviders the providers pi's model-list files (models.json) configure, by pi login name: each one's own base URL and raw apiKey where it stands one (the key itself, unresolved, exactly as stored; a provider entry is never carried anywhere else)
 * @property {Set<string>} registeredProviders the provider names in the folders' registered-models.json lists, where a run-time-registered provider (one needing no auth.json entry, like pi-claude-bridge's) stands
 * @property {Map<string, string>} providerApis the API each such registered provider's models speak, by pi login name, where the list names one: a part whose login is known by its API finds it there though a folder names the provider otherwise
 * @property {FetchJson} fetchJson the shared HTTP half described above
 * @property {(command: string, args: Array<string>, options?: { timeoutMs?: number, env?: Record<string, string>, cwd?: string, signal?: AbortSignal }) => Promise<{ status: number | null, stdout: string, stderr: string, timedOut?: boolean, problem?: string, aborted?: boolean }>} runProgram the one way to run another program
 * @property {AbortSignal} [signal] stops the check this context belongs to when aborted (a caller shutting down): fetches and program runs made for the check end, and the check saves nothing
 * @property {number | undefined} timeoutMs the caller's time limit in milliseconds where one was given (a test's pinned limit), replacing a provider part's own limit for a program run or a fetch
 */

/**
 * One provider part: it finds its logins in pi's folders, checks one of them, and declares
 * the window an early move watches, as a fact of the provider — never read off one reply,
 * so a window briefly missing from a reply never turns a five-hour login into a
 * weekly-only one. The core holds no provider's name; a new provider is one new module
 * of this shape in the list below.
 *
 * A part also declares the two facts a caller acting on answers needs, passed on in the
 * printed document so no caller lists providers itself (pi-chains-okq.24.14): whether its
 * answers carry usage numbers a caller can read (`answersCarryUsage`, true where a part
 * is silent, as Claude's and Codex's are — false where only a check reads the numbers),
 * and whether a check has to be asked for when a caller asks, because its answers may
 * never reach a caller at all (`checkOnAsk`, true for a bridge that reports no response).
 * A part whose models speak one API its logins are known by, where a pi folder may name
 * that login otherwise, declares it as `api`; a caller asking by that API is answered
 * for this provider's logins.
 *
 * @typedef {object} ProviderPart
 * @property {string} id the provider name the schema carries
 * @property {string} watchWindowId the window id an early move watches
 * @property {string} [api] the API this provider's models speak, where its logins are known by it
 * @property {boolean} [answersCarryUsage] whether its answers carry usage numbers (true where undeclared)
 * @property {boolean} [checkOnAsk] whether an ask should start a due check because its answers may never reach the asker (false where undeclared)
 * @property {(context: ProviderContext) => Promise<Array<{ id: string, piLogins: Array<string>, name?: string, accountOnly?: boolean }>>} findLogins
 * @property {(login: { id: string, piLogins: Array<string>, name?: string }, context: ProviderContext) => Promise<CheckOutcome>} check
 */

/** The provider parts this reader knows, in the order their logins are printed. */
const PROVIDERS = [claudeProvider, openCodeGoProvider, geminiProvider, museProvider, codexProvider, openRouterProvider, tokenHarborProvider];

/** Whether a value is a provider part of the shape above: the test a module named for extra providers is held to. */
const isProviderPart = (value) =>
	isObject(value) &&
	typeof value.id === "string" &&
	typeof value.watchWindowId === "string" &&
	typeof value.findLogins === "function" &&
	typeof value.check === "function";

/**
 * The extra provider parts a test names by module file (PI_CHAINS_USAGE_EXTRA_PROVIDERS,
 * comma-separated absolute paths), loaded beside the built-in parts in the order named:
 * every exported value of the right shape, skipping a part whose id a built-in part or an
 * earlier extra already carries. A stand-in program's place is given by environment the
 * same way; a file that cannot be loaded is skipped, so a wrong path never fails every
 * ask — the built-in parts still answer, and a test naming a stand-in part sees its
 * absence in what the answer holds.
 */
const extraProvidersOf = async (env) => {
	const named = (env.PI_CHAINS_USAGE_EXTRA_PROVIDERS ?? "").split(",").map((path) => path.trim()).filter((path) => path.length > 0);
	const seen = new Set(PROVIDERS.map((provider) => provider.id));
	const extras = [];

	for (const path of named) {
		let loaded;

		try {
			loaded = await import(pathToFileURL(path).href);
		} catch {
			continue;
		}

		for (const value of Object.values(loaded)) {
			if (isProviderPart(value) && !seen.has(value.id)) {
				seen.add(value.id);
				extras.push(value);
			}
		}
	}

	return extras;
};

/** The schema name the printed document carries. */
const SCHEMA = "pi-chains-usage/1";

/** How old the saved numbers may be before a caller that asks triggers a new check, in milliseconds. */
const FRESH_MS = 60_000;

/**
 * How old a login's last good check may be before a caller that asks triggers a new
 * check, in milliseconds, however recent the login's last answer is. Claude's weekly
 * limits for one model (`seven_day_opus` and `seven_day_sonnet`) never come with an
 * answer, so answers arriving less than a minute apart would otherwise leave those
 * numbers old for as long as the work goes on, beside current ones — and a limit that
 * is not saved yet, or that the last good check gave as absent, has no saved number
 * whose age could ever come due, so counting from the last good check is what finds
 * it. Counted also from the last check attempt (`lastCheckAttemptAt` in the saved
 * entry, stamped by checks alone, never by an answer): a failed or signed-out check
 * leaves the last good check's old time standing, so without the attempt the login
 * would be due on every ask until a check succeeds. With it, a check asked for by
 * this rule is asked for at most once in five minutes however the provider answers.
 * The last good check's time is the saved entry's `windowsCheckedAt`: a good check
 * moves it, and where no good check has landed yet a first good answer stamps it,
 * counting as the first good reading until a check does.
 */
const LAST_GOOD_CHECK_STALE_MS = 5 * 60_000;

/** How long a provider fetch may run before it is given up on, in milliseconds. */
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/** How long a "too many requests" reply parks a login when it names no wait, in milliseconds. */
const DEFAULT_RETRY_AFTER_MS = 5 * 60_000;

/** How old a login's check lock may be before it counts as abandoned by a dead process, in milliseconds. */
const CHECK_LOCK_STALE_MS = 30_000;

/** How long a caller that chose to wait looks at the saved file for another process's check to land, in milliseconds. */
const WAIT_FOR_CHECK_MS = 45_000;

/** How long saving one reading waits for the file's lock, in milliseconds. The write itself takes milliseconds. */
const SAVE_LOCK_WAIT_MS = 10_000;

/**
 * How long saving an answer's readings waits for the file's lock, in milliseconds: long
 * enough for the writers queued ahead of it (each write takes milliseconds) to finish,
 * short enough that a stuck lock never holds a print-mode session's exit up noticeably.
 * The caller does not await the save, so the answer itself waits for none of it.
 */
const ANSWER_SAVE_LOCK_WAIT_MS = 1000;

/**
 * A reset time that shifts by at most this between two readings is not a change: providers
 * name the same window's end a few seconds apart from reply to reply, and a line for that
 * would bury every real change. A shift past it counts, unless the window stayed at 0
 * percent used and the reset only moved later — OpenCode Go names a new reset on every
 * reply while its five-hour window is unused, which would otherwise add a line a minute.
 */
const RESET_SHIFT_IGNORED_MS = 10_000;

/** The folder the saved readings live in: the one accountsPath already uses. */
const stateDirOf = (env) => join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pi-chains");

/** The full saved state, loosely read: a missing or unreadable file is an empty state. */
const readSavedState = (stateDir) => {
	const read = readJsonObject(join(stateDir, "usage.json"));

	if ("problem" in read || !isObject(read.file.logins)) {
		return { logins: {} };
	}

	return { ...read.file, logins: read.file.logins };
};

/** One login's saved entry from a saved state, or undefined when it has none that reads as an object. */
const savedEntryOf = (state, loginId) => {
	const entry = state.logins[loginId];

	return isObject(entry) ? entry : undefined;
};

/** A finite number from a saved field, or undefined when the field holds none. */
const finiteNumber = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Whether a saved stamp lies ahead of the given clock time, so it counts as no time: no reading already saved can be stamped later than the clock at the moment this saving happens, so a stamp ahead of that clock was left by a clock that ran ahead and was set back. */
const isAheadOfClock = (stamp, time) => stamp !== undefined && stamp > time;

/**
 * Whether a login needs a check: never checked, its numbers more than a minute old, its
 * last good check more than five minutes old however recent its last answer is and five
 * minutes gone since the last check attempt (see LAST_GOOD_CHECK_STALE_MS), or the
 * caller asked for a check now. A login inside the wait its provider named needs none
 * of these — no request reaches it until that time is up, however it is asked for. The
 * last good check's time is the entry's windows time, or its last-checked time where
 * it keeps none, as the printed answer reads it, and an older entry with no
 * check-attempt time is due on its old last good check at once, stamping the attempt
 * by checking. A saved time ahead of now counts as no time: a last-checked time so
 * stamped reads as never checked, and a last good check or attempt so stamped is
 * due at once, so the next good reading replaces what a clock that ran ahead left
 * behind.
 */
const needsCheck = (entry, now, refresh) => {
	const parkedUntil = finiteNumber(entry?.nextCheckAfter);

	if (parkedUntil !== undefined && now < parkedUntil) {
		return false;
	}

	if (refresh) {
		return true;
	}

	const lastCheckedAt = finiteNumber(entry?.lastCheckedAt);

	if (lastCheckedAt === undefined || isAheadOfClock(lastCheckedAt, now)) {
		return true;
	}

	if (now - lastCheckedAt > FRESH_MS) {
		return true;
	}

	const lastGoodCheckAt = finiteNumber(entry?.windowsCheckedAt) ?? lastCheckedAt;

	if (!isAheadOfClock(lastGoodCheckAt, now) && now - lastGoodCheckAt <= LAST_GOOD_CHECK_STALE_MS) {
		return false;
	}

	// Counted from the last check attempt, which an answer never moves: after a failed
	// check the last good check keeps its old time, and this holds the next check this
	// rule asks for off for five minutes however often the login is asked meanwhile.
	const lastCheckAttemptAt = finiteNumber(entry?.lastCheckAttemptAt);

	return lastCheckAttemptAt === undefined || isAheadOfClock(lastCheckAttemptAt, now) || now - lastCheckAttemptAt > LAST_GOOD_CHECK_STALE_MS;
};

/** Sleep without blocking the process: a caller that waits for another process's check polls instead of holding the thread. */
const sleep = (ms) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms);
	});

/**
 * Take a lock without waiting (waitMs 0), stamped with this holder's token: the token
 * string when taken, undefined when another process holds it and it is not abandoned
 * (older than `staleMs`, when acquireFileLock takes it as a dead holder's). The stamp is
 * what makes release safe: a holder whose lock was taken as stale while it was still
 * running must not delete the next holder's lock when it finishes.
 */
const tryTakeLock = (lockPath, staleMs) => {
	if (!acquireFileLock(lockPath, 0, staleMs)) {
		return undefined;
	}

	const token = randomUUID();

	try {
		writeFileSync(join(lockPath, "owner"), token);
	} catch {
		// The stamp is a release guard, not the lock itself: a lock with no stamp is
		// left for the stale age to clear rather than released blind.
	}

	return token;
};

/** Release a lock only while its stamp is still this holder's token. */
const releaseLock = (lockPath, token) => {
	let stamp;

	try {
		stamp = readFileSync(join(lockPath, "owner"), "utf8");
	} catch {
		return;
	}

	if (stamp === token) {
		rmSync(lockPath, { recursive: true, force: true });
	}
};

/** Take the saved file's lock, polling briefly until `waitMs` is up: the write it guards takes milliseconds, so this settles at once in practice, and a caller saving an answer waits only the bounded time its caller chose. */
const takeSaveLock = async (lockPath, waitMs = SAVE_LOCK_WAIT_MS) => {
	const deadline = Date.now() + waitMs;

	for (;;) {
		const token = tryTakeLock(lockPath, 10_000);

		if (token !== undefined) {
			return token;
		}

		if (Date.now() >= deadline) {
			return undefined;
		}

		await sleep(10);
	}
};

/** The check lock's folder for one login: inside the state folder, its id with characters a path cannot hold replaced. */
const checkLockPath = (stateDir, loginId) => join(stateDir, `${loginId.replaceAll(/[^A-Za-z0-9._-]/g, "_")}.check.lock`);

/**
 * Each window's last reading and the time it was last seen, by window id, from a saved
 * entry: its `lastSeenWindows` where it keeps them, and before those, its `windows` at
 * their checked time (the shape saved before last-seen memories were kept, which still
 * tells when each of those numbers was seen). A window a reply omitted keeps its entry
 * here even though it is absent from the latest `windows` and from the printed answer:
 * briefly missing from one reply must not turn its return into a first reading, and the
 * login's own windows-checked time cannot serve as its last-seen time, because that moves
 * on with checks that never saw the window.
 */
const lastSeenByIdOf = (entry, saveTime) => {
	const byId = new Map();
	const windowsCheckedAt = finiteNumber(entry.windowsCheckedAt);

	/**
	 * Note one remembered window that reads as a reading, seen at the given time. A
	 * sighting stamped ahead of the saving clock (saveTime, where given) counts as no
	 * time: it is not noted, and it removes any earlier note for the same window, so
	 * a fallback note from `windows` cannot stand with the future sighting's number
	 * at the fallback's time.
	 */
	const note = (window, seenAt) => {
		if (
			isObject(window) &&
			typeof window.id === "string" &&
			finiteNumber(window.percentUsed) !== undefined &&
			(window.resetsAt === null || finiteNumber(window.resetsAt) !== undefined) &&
			seenAt !== undefined
		) {
			if (saveTime !== undefined && seenAt > saveTime) {
				byId.delete(window.id);

				return;
			}

			byId.set(window.id, {
				percentUsed: finiteNumber(window.percentUsed),
				resetsAt: window.resetsAt === null ? null : finiteNumber(window.resetsAt),
				seenAt,
			});
		}
	};

	if (Array.isArray(entry.windows)) {
		for (const window of entry.windows) {
			note(window, windowsCheckedAt);
		}
	}

	if (Array.isArray(entry.lastSeenWindows)) {
		for (const window of entry.lastSeenWindows) {
			note(window, isObject(window) ? finiteNumber(window.seenAt) : undefined);
		}
	}

	return byId;
};

/**
 * The `lastSeenWindows` a new saved entry carries after one good reading: every window
 * last seen before — whether or not this reply carried it — with this reading's windows
 * seen at its time. Beside `windows`, this is what remembers a briefly missing window:
 * a window a check omits stays out of `windows` while it is missing, and one an answer
 * does not carry stays in `windows` at its own time (see mergedSavedWindows). Only the
 * windows the caller kept are passed here (see saveReading): an older reading's window
 * moves no last-seen time back.
 */
const mergedLastSeenWindows = (previous, windows, attemptTime, saveTime) => {
	const byId = lastSeenByIdOf(previous, saveTime);

	for (const window of windows) {
		byId.set(window.id, { percentUsed: window.percentUsed, resetsAt: window.resetsAt, seenAt: attemptTime });
	}

	return [...byId.entries()].map(([id, seen]) => ({ id, ...seen }));
};

/**
 * One login's saved windows as they read in its saved entry: each window that reads as a
 * reading, with the time its own number was obtained where the entry keeps one. Kept
 * beside `lastSeenWindows` so an answer, which carries only some windows, can keep the
 * rest at their own times instead of stamping them with its own.
 */
const savedWindowsOf = (previous) => {
	if (!Array.isArray(previous.windows)) {
		return [];
	}

	const windows = [];

	for (const window of previous.windows) {
		if (!isObject(window) || typeof window.id !== "string" || window.id.length === 0) {
			continue;
		}

		const percentUsed = finiteNumber(window.percentUsed);
		const resetsAt = window.resetsAt === null ? null : finiteNumber(window.resetsAt);

		if (percentUsed === undefined || resetsAt === undefined) {
			continue;
		}

		const saved = { id: window.id, percentUsed, resetsAt };
		const checkedAt = finiteNumber(window.checkedAt);

		if (checkedAt !== undefined) {saved.checkedAt = checkedAt;}

		windows.push(saved);
	}

	return windows;
};

/** One window as the saved entry keeps it, stamped with when its number was obtained. */
const stampedWindowOf = (window, checkedAt) => ({ id: window.id, percentUsed: window.percentUsed, resetsAt: window.resetsAt, checkedAt });

/**
 * The newest time the saved entry knows a window's number was obtained: its saved
 * window's own time (the login's windows time, or its last-checked time before that,
 * where the window carries none), or the time that window was last seen where the entry
 * remembers one — whichever is later. Undefined where the entry knows no such time, so
 * a window first read is never older than anything.
 */
const windowSeenAtOf = (previous, windowId) => {
	const fallbackCheckedAt = finiteNumber(previous.windowsCheckedAt) ?? finiteNumber(previous.lastCheckedAt);
	const saved = savedWindowsOf(previous).find((window) => window.id === windowId);
	// The login's windows time stands in only for a saved window that carries no time of
	// its own: a window never saved was not seen at that time.
	const savedTime = saved === undefined ? undefined : (saved.checkedAt ?? fallbackCheckedAt);
	const lastSeenTime = lastSeenByIdOf(previous).get(windowId)?.seenAt;

	if (savedTime === undefined) {
		return lastSeenTime;
	}

	return lastSeenTime === undefined ? savedTime : Math.max(lastSeenTime, savedTime);
};

/**
 * Whether a reading's window is older than the saved reading of the same window, by
 * their stamps: two panes on one login can get their answers together and save them in
 * either order (an answer saves in the background), and a check's stamp is taken when
 * its reply lands, before its save waits on the saved file's lock, so an answer
 * stamped later can save first and an older check must not then replace it. A reading
 * at the very time the saved one was obtained is not older, so the same reading saved
 * twice still lands. A saved stamp ahead of the saving clock (saveTime, read under
 * the lock when this reading is saved) counts as no time instead, so this reading is
 * not older than it and replaces it: a reading already saved when this one saves was
 * stamped no later than that clock, so only a stamp left by a clock that ran ahead
 * and was set back can lie ahead of it, however little. Judges checks and answers
 * alike; saveReading drops older windows once, under the lock, before every merge below.
 */
const isOlderThanSavedWindow = (previous, window, attemptTime, saveTime) => {
	const seenAt = windowSeenAtOf(previous, window.id);

	return seenAt !== undefined && attemptTime < seenAt && seenAt <= saveTime;
};

/**
 * The `windows` a new saved entry carries after one good reading, each stamped with its
 * own time. A check's reply is the whole reading, so its windows are the saved ones, at
 * the check's time. An answer's readings are partial — a provider may send only one of
 * its windows with an answer — so the windows it carries take its time and every other
 * saved window stays, with the time its own number was obtained (its stamped time, or
 * the login's windows time before stamps were kept). Order is the saved order, with
 * windows the answer newly carries appended in the order it carried them. Every
 * window this reading carried is passed here, in its own order, beside
 * `staleSavedById`: the saved readings (undefined where the saved entry has none),
 * by window id, for any windows dropped as older than the saved reading of the same
 * window (see isOlderThanSavedWindow). Those saved readings stay in `windows` at
 * their own times either way: for an answer, the saved loop below keeps them and
 * the dropped windows it carried are not taken as carried; for a check, each takes
 * its place in the check's order where the older window stood, because a check
 * otherwise replaces the saved windows whole and the newer reading would vanish
 * rather than stand — and appended at the end it would move out of the check's
 * order and let the login be dated by the wrong window that follows it.
 */
const mergedSavedWindows = (previous, windows, attemptTime, source, staleSavedById) => {
	const fallbackCheckedAt = finiteNumber(previous.windowsCheckedAt) ?? finiteNumber(previous.lastCheckedAt);

	if (source !== "answer") {
		return windows.flatMap((window) => {
			if (!staleSavedById.has(window.id)) {
				return [stampedWindowOf(window, attemptTime)];
			}

			// A dropped window stands with its saved reading where it has one, and
			// adds nothing where it has none.
			const saved = staleSavedById.get(window.id);

			return saved === undefined ? [] : [stampedWindowOf(saved, saved.checkedAt ?? fallbackCheckedAt)];
		});
	}

	const carriedById = new Map(windows.filter((window) => !staleSavedById.has(window.id)).map((window) => [window.id, window]));
	const merged = [];

	for (const saved of savedWindowsOf(previous)) {
		const carried = carriedById.get(saved.id);

		if (carried !== undefined) {
			merged.push(stampedWindowOf(carried, attemptTime));
			carriedById.delete(saved.id);
		} else {
			merged.push(stampedWindowOf(saved, saved.checkedAt ?? fallbackCheckedAt));
		}
	}

	for (const carried of carriedById.values()) {
		merged.push(stampedWindowOf(carried, attemptTime));
	}

	return merged;
};

/** Whether a window's reset time changed enough to be worth a history line (see RESET_SHIFT_IGNORED_MS). */
const resetIsChanged = (previousWindow, window) => {
	if (previousWindow.resetsAt === null || window.resetsAt === null) {
		return previousWindow.resetsAt !== window.resetsAt;
	}

	const shift = window.resetsAt - previousWindow.resetsAt;

	if (Math.abs(shift) <= RESET_SHIFT_IGNORED_MS) {
		return false;
	}

	return !(shift > 0 && previousWindow.percentUsed === 0 && window.percentUsed === 0);
};

/** One balance as dollars, where its three amounts all read as numbers, or undefined when the balance holds none that reads. */
const balanceOf = (value) => {
	if (!isObject(value)) {
		return undefined;
	}

	const remaining = finiteNumber(value.remaining);
	const totalCredits = finiteNumber(value.totalCredits);
	const totalUsage = finiteNumber(value.totalUsage);

	return remaining === undefined || totalCredits === undefined || totalUsage === undefined ? undefined : { remaining, totalCredits, totalUsage };
};

/**
 * One free allowance as its spent flag, the percent used where the reply gave one and
 * its reset time in epoch milliseconds, or undefined when the value is no allowance at
 * all. A spent flag the value does not read as a boolean stands as unknown (null), and
 * a percent or reset it does not give stands as null, never a guessed number.
 */
const freeAllowanceOf = (value) => {
	if (!isObject(value)) {
		return undefined;
	}

	const resetsAt = value.resetsAt === null ? null : finiteNumber(value.resetsAt);

	return resetsAt === undefined && value.resetsAt !== null
		? undefined
		: {
				spent: value.spent === true ? true : value.spent === false ? false : null,
				percentUsed: finiteNumber(value.percentUsed) ?? null,
				resetsAt,
		};
};

/** One note as the saved entry and the answer hold it: the text where a non-empty string stands, else null. */
const noteTextOf = (value) => (typeof value === "string" && value.length > 0 ? value : null);

/**
 * One login's banked resets as the saved entry and the answer hold them: only each
 * reset's title ("Reset" where none reads) and expiry in epoch milliseconds (or null),
 * soonest expiry first and those with no expiry last. Where a time is given (a check's
 * stamp when saving, the answer's time when printing), a reset whose expiry has passed
 * by it is left out; without one, every reset that reads stands. Undefined where the
 * value is no list at all, so a reading carrying no resets is told from one carrying an
 * empty list.
 */
const resetCreditsOf = (value, atMs) => {
	if (!Array.isArray(value)) {
		return undefined;
	}

	const credits = [];

	for (const credit of value) {
		if (!isObject(credit)) {
			continue;
		}

		const expiresAt = credit.expiresAt === null ? null : (finiteNumber(credit.expiresAt) ?? null);

		if (atMs !== undefined && expiresAt !== null && expiresAt <= atMs) {
			continue;
		}

		credits.push({
			title: typeof credit.title === "string" && credit.title.trim().length > 0 ? credit.title : "Reset",
			expiresAt,
		});
	}

	credits.sort((left, right) => {
		if (left.expiresAt === null && right.expiresAt === null) {
			return 0;
		}

		if (left.expiresAt === null) {
			return 1;
		}

		if (right.expiresAt === null) {
			return -1;
		}

		return left.expiresAt - right.expiresAt;
	});

	return credits;
};

/** One remembered balance that reads as dollars, seen at the given time. */
const balanceSeenOf = (balance, seenAt) => {
	const dollars = balanceOf(balance);

	return dollars === undefined || seenAt === undefined ? undefined : { ...dollars, seenAt };
};

/**
 * A saved entry's last-seen balance and the time it was last seen, where it keeps one:
 * its `lastSeenBalance` where it keeps that, and before that, its `balance` at its
 * windows-checked time (the shape saved before a balance memory was kept). A balance
 * a reply omits keeps its memory here even though it is absent from the latest
 * `balance`, as a briefly missing window does beside `windows`.
 */
const lastSeenBalanceOf = (entry) =>
	balanceSeenOf(entry.lastSeenBalance, isObject(entry.lastSeenBalance) ? finiteNumber(entry.lastSeenBalance.seenAt) : undefined) ??
	balanceSeenOf(entry.balance, finiteNumber(entry.windowsCheckedAt));

/** One remembered free allowance that reads as one, seen at the given time. */
const freeAllowanceSeenOf = (allowance, seenAt) => {
	const normalized = freeAllowanceOf(allowance);

	return normalized === undefined || seenAt === undefined ? undefined : { ...normalized, seenAt };
};

/**
 * A saved entry's last-seen free allowance and the time it was last seen, where it
 * keeps one: its `lastSeenFreeAllowance` where it keeps that, and before that, its
 * `freeAllowance` at its windows-checked time. The allowance is read the same way
 * a balance is: spent flag, percent used where the reply gave one, and reset time.
 */
const lastSeenFreeAllowanceOf = (entry) =>
	freeAllowanceSeenOf(entry.lastSeenFreeAllowance, isObject(entry.lastSeenFreeAllowance) ? finiteNumber(entry.lastSeenFreeAllowance.seenAt) : undefined) ??
	freeAllowanceSeenOf(entry.freeAllowance, finiteNumber(entry.windowsCheckedAt));

/**
 * The history lines one good reading adds, against the login's saved entry: one for a
 * window first read, and one for each whose number, reset time (by the rule above) or the
 * login's plan changed. Each window is compared with its own last-seen reading (see
 * lastSeenByIdOf), so a window briefly missing from a reply is compared with the number
 * it last showed, at the time it last showed it — not with nothing. A balance the
 * outcome carries is compared with the login's last-seen balance the same way, and a free
 * allowance with its last-seen one (its spent flag, its percent used and its reset time),
 * each adding its own line when it first reads or changes. The reader works this
 * out from the saved readings; it never reads the history file to answer a caller.
 *
 * @param {{ id: string, raw: { piLogins: Array<string> } }} login
 * @param {Record<string, unknown>} previous the login's saved entry, or an empty object
 * @param {{ windows?: Array<WindowReading>, balance?: { remaining: number, totalCredits: number, totalUsage: number }, freeAllowance?: { spent: boolean | null, percentUsed: number | null, resetsAt: number | null } }} outcome a good check's outcome
 * @param {string | null} plan the plan the new saved entry carries
 * @param {number} attemptTime when the reading was made, in epoch milliseconds
 * @param {"check" | "answer"} source where the reading came from
 * @param {number} saveTime when the reading is saved, in epoch milliseconds: a previous sighting stamped ahead of it counts as no time
 * @returns {Array<HistoryLine>}
 */
const historyLinesOf = (login, previous, outcome, plan, attemptTime, source, saveTime) => {
	const planChanged = plan !== (typeof previous.plan === "string" ? previous.plan : null);
	// A previous sighting stamped ahead of the saving clock counts as no time here
	// too: the line it earns names no previous sighting, never one in the future.
	const previousById = lastSeenByIdOf(previous, saveTime);
	const lines = [];

	for (const window of outcome.windows ?? []) {
		const previousWindow = previousById.get(window.id);

		if (
			previousWindow !== undefined &&
			!planChanged &&
			previousWindow.percentUsed === window.percentUsed &&
			!resetIsChanged(previousWindow, window)
		) {
			continue;
		}

		lines.push({
			checkedAt: new Date(attemptTime).toISOString(),
			loginId: login.id,
			piLogins: login.raw.piLogins,
			plan,
			windowId: window.id,
			percentUsed: window.percentUsed,
			resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(),
			source,
			previousPercentLastSeenAt: previousWindow === undefined ? null : new Date(previousWindow.seenAt).toISOString(),
		});
	}

	const outcomeBalance = balanceOf(outcome.balance);

	if (outcomeBalance !== undefined) {
		const { remaining, totalCredits, totalUsage } = outcomeBalance;
		const seenBalance = lastSeenBalanceOf(previous);
		const previousBalance = seenBalance !== undefined && seenBalance.seenAt <= saveTime ? seenBalance : undefined;

		const unchanged =
			previousBalance !== undefined &&
			!planChanged &&
			previousBalance.remaining === remaining &&
			previousBalance.totalCredits === totalCredits &&
			previousBalance.totalUsage === totalUsage;

		if (!unchanged) {
			lines.push({
				checkedAt: new Date(attemptTime).toISOString(),
				loginId: login.id,
				piLogins: login.raw.piLogins,
				plan,
				windowId: "balance",
				percentUsed: null,
				resetsAt: null,
				source,
				previousPercentLastSeenAt: previousBalance === undefined ? null : new Date(previousBalance.seenAt).toISOString(),
				balanceRemaining: remaining,
				balanceTotalCredits: totalCredits,
				balanceTotalUsage: totalUsage,
			});
		}
	}

	const currentFree = freeAllowanceOf(outcome.freeAllowance);

	if (currentFree !== undefined) {
		const current = currentFree;
		const seenFree = lastSeenFreeAllowanceOf(previous);
		const previousFree = seenFree !== undefined && seenFree.seenAt <= saveTime ? seenFree : undefined;

		const unchanged =
			previousFree !== undefined &&
			!planChanged &&
			previousFree.spent === current.spent &&
			previousFree.percentUsed === current.percentUsed &&
			!resetIsChanged(previousFree, current);

		if (!unchanged) {
			lines.push({
				checkedAt: new Date(attemptTime).toISOString(),
				loginId: login.id,
				piLogins: login.raw.piLogins,
				plan,
				windowId: "free",
				percentUsed: current.percentUsed,
				resetsAt: current.resetsAt === null ? null : new Date(current.resetsAt).toISOString(),
				source,
				previousPercentLastSeenAt: previousFree === undefined ? null : new Date(previousFree.seenAt).toISOString(),
				freeSpent: current.spent,
			});
		}
	}

	return lines;
};

/**
 * Save one check's outcome for one login: the one way any reading reaches the saved file
 * or the history beside it, whether it came from a check or from an answer. A good check
 * replaces the windows (and plan or account name where the provider gave new ones) with
 * their own time, keeps every window's last-seen reading beside them in
 * `lastSeenWindows`, and a balance or free allowance it carries is remembered the same
 * way in `lastSeenBalance` and `lastSeenFreeAllowance` beside the latest `balance` and
 * `freeAllowance` (the printed answer still reads `windows` alone, so a window this
 * reply omitted stays absent from it), and adds the history lines its changes earn. A
 * Codex seat's banked resets and note, where a reading carries them — a good reading, or
 * a failed one whose reply named no identifiable window — replace the saved ones with
 * their own (only a reset's title and expiry are kept); where it carries
 * neither — an answer, another provider, or a resets listing that failed — the saved
 * ones stand, and neither ever adds a history line. A reading from an answer is
 * partial where a check's is whole: it updates the windows it
 * carries and keeps the others at their own times, keeps any balance or free allowance
 * beside them, and keeps a wait the provider named that is still running, because an
 * answer says nothing about the usage address that wait protects. A failed or signed-out
 * check keeps the last good numbers and their time, adds no history line, and records
 * only the new state, its reason and time, and any park the provider named. A window
 * older than the saved one of the same window changes nothing at all — not the saved
 * number, not the last-seen memory, not the history, and not the login's last-checked
 * time, which never moves backwards however late an older reading is saved; the older
 * windows are dropped once below, under the lock, before the saved windows, the
 * last-seen memory and the history are worked out. The history is appended first,
 * still under the lock, so the history and the saved numbers are decided from the
 * same previous entry; a history that cannot be written is skipped
 * rather than failing the reading — the saved numbers and the caller's answer stand.
 * The whole saved file is replaced in one move under a short lock, owner-only, holding
 * no key or token; the history is only ever appended to and is owner-only too.
 */
const saveReading = async (stateDir, login, outcome, attemptTime, source, lockWaitMs = SAVE_LOCK_WAIT_MS, saveNow = () => attemptTime) => {
	const lockPath = join(stateDir, "usage.json.lock");
	const lockToken = await takeSaveLock(lockPath, lockWaitMs);

	if (lockToken === undefined) {
		throw new Error(`could not take the lock beside ${join(stateDir, "usage.json")}`);
	}

	try {
		// The saving clock, read now that the lock is held: a reading saved out of order
		// (its save waiting on this lock while a newer answer saved first) is judged
		// against the time its save actually happens, not its own earlier stamp.
		const saveTime = saveNow();
		const state = readSavedState(stateDir);
		const previous = savedEntryOf(state, login.id) ?? {};

		// A saved time ahead of the saving clock counts as no time (a clock that ran
		// ahead and was set back), so it is set aside here and this reading's own time
		// stands in its place below wherever the saved entry's times would otherwise
		// carry over.
		const usablePreviousTime = (stamp) => {
			const time = finiteNumber(stamp);

			return time === undefined || isAheadOfClock(time, saveTime) ? undefined : time;
		};

		// The login's last-checked time never moves backwards: an older reading saved
		// after a newer one (two panes answering together) must not make the login look
		// unchecked since the newer reading, or the next ask would check it again at once.
		const previousLastCheckedAt = usablePreviousTime(previous.lastCheckedAt);
		const lastCheckedAt = previousLastCheckedAt === undefined ? attemptTime : Math.max(previousLastCheckedAt, attemptTime);
		// When its last check was attempted, stamped by checks alone (good, failed or
		// signed-out alike): an answer never moves it, so it alone throttles the
		// five-minute last-good-check rule after a failure (see LAST_GOOD_CHECK_STALE_MS).
		// It never moves backwards either, as the last-checked time above.
		const previousLastCheckAttemptAt = usablePreviousTime(previous.lastCheckAttemptAt);
		const previousWindowsCheckedAt = usablePreviousTime(previous.windowsCheckedAt);

		const lastCheckAttemptAt =
			source === "check" ? Math.max(attemptTime, previousLastCheckAttemptAt ?? attemptTime) : (previousLastCheckAttemptAt ?? null);

		const base = {
			...previous,
			provider: login.provider.id,
			piLogins: login.raw.piLogins,
			watchWindowId: login.provider.watchWindowId,
			lastCheckedAt,
			lastCheckAttemptAt,
		};

		// A good outcome's balance and free allowance, read as the dollars and spent flag
		// they are: what this reading carries replaces the saved balance and free
		// allowance, and sight of either moves its last-seen memory to this reading's
		// time, as a sighted window's does in `lastSeenWindows`. A good outcome carrying
		// neither leaves both memories where they were, so a balance or allowance a
		// later reply shows again unchanged adds no false first-reading line. An answer
		// carries neither (its logins report windows), so it keeps the saved ones beside
		// the windows it does not carry, and keeps any wait still running (below).
		const goodBalance = outcome.state === "good" ? balanceOf(outcome.balance) : undefined;
		const goodFree = outcome.state === "good" ? freeAllowanceOf(outcome.freeAllowance) : undefined;
		// Token Harbor's Pass spent flag, carried beside its weekly window as the free
		// allowance's spent flag is beside it: a check's flag replaces the saved one, an
		// answer (which carries none) keeps it, and a login whose provider gives none
		// reads null.
		const goodPlanExhausted = outcome.state === "good" && (outcome.planExhausted === true || outcome.planExhausted === false) ? outcome.planExhausted : undefined;
		// A Codex seat's banked resets and note, where this reading carries them: the
		// resets as they stand at this reading's time (those past their expiry left out,
		// soonest first, only title and expiry kept), the note as text or null. A failed
		// Codex check whose reply named no identifiable window carries them too, and
		// they replace the saved ones below while its last saved windows stand. Where a
		// reading carries neither — an answer, another provider's check, or a Codex check
		// whose resets listing failed — the saved ones stand below, so neither a failed
		// check nor an answer bringing new percents clears them, and neither field ever
		// earns a history line (historyLinesOf reads windows, balances and allowances alone).
		const carriedResetCredits = resetCreditsOf(outcome.resetCredits, attemptTime);

		const carriedNote = outcome.note !== undefined ? noteTextOf(outcome.note) : undefined;

		const isAnswer = source === "answer";

		// This reading's windows, kept or dropped here once, under the lock, against the
		// saved entry just read: a window older than the saved one of the same window
		// (see isOlderThanSavedWindow) never replaces the newer reading, adds no history
		// line and moves no last-seen time back, whether it came from an answer saved out
		// of order in the background or from a check whose stamp predates a saved answer
		// (its save waited on this lock while the answer saved first). The dropped
		// windows' saved readings stand in `windows` at their own times (see
		// mergedSavedWindows); a dropped window with no saved reading adds nothing.
		const carriedWindows = outcome.state === "good" ? (outcome.windows ?? []) : [];
		const savedWindows = savedWindowsOf(previous);
		const keptWindows = [];
		const staleSavedById = new Map();

		for (const window of carriedWindows) {
			if (!isOlderThanSavedWindow(previous, window, attemptTime, saveTime)) {
				keptWindows.push(window);
				continue;
			}

			// Every dropped window is noted, with its saved reading where it has one
			// (undefined where the saved entry remembers the window only in its
			// last-seen memory): see mergedSavedWindows.
			staleSavedById.set(window.id, savedWindows.find((candidate) => candidate.id === window.id));
		}

		const entry =
			outcome.state === "good"
				? {
						...base,
						windows: mergedSavedWindows(previous, carriedWindows, attemptTime, source, staleSavedById),
						lastSeenWindows: mergedLastSeenWindows(previous, keptWindows, attemptTime, saveTime),
						balance: goodBalance ?? (isAnswer ? (balanceOf(previous.balance) ?? null) : null),
						lastSeenBalance: goodBalance === undefined ? (lastSeenBalanceOf(previous) ?? null) : { ...goodBalance, seenAt: attemptTime },
						planExhausted: goodPlanExhausted ?? (isAnswer ? (previous.planExhausted === true ? true : previous.planExhausted === false ? false : null) : null),
						freeAllowance: goodFree ?? (isAnswer ? (freeAllowanceOf(previous.freeAllowance) ?? null) : null),
						resetCredits: carriedResetCredits ?? (resetCreditsOf(previous.resetCredits) ?? []),
						// A note this reading carries replaces the saved one even where it is null
						// (no note), so presence — not nullishness — decides here.
						note: carriedNote !== undefined ? carriedNote : noteTextOf(previous.note),
						lastSeenFreeAllowance: goodFree === undefined ? (lastSeenFreeAllowanceOf(previous) ?? null) : { ...goodFree, seenAt: attemptTime },
						plan: outcome.plan ?? previous.plan ?? null,
						accountName: outcome.accountName ?? previous.accountName ?? null,
						// The windows' own time: a check's, at its time (never backdated past the
						// windows time already saved, as above); an answer's kept windows keep
						// the time their numbers were obtained, so only a first answer (no
						// windows time saved yet) stamps the login at the answer's time.
						windowsCheckedAt: isAnswer ? (previousWindowsCheckedAt ?? attemptTime) : Math.max(attemptTime, previousWindowsCheckedAt ?? attemptTime),
						// An answer cancels no wait the provider named for its usage address:
						// that address is left alone until the named time however the login is asked.
						nextCheckAfter: isAnswer ? (finiteNumber(previous.nextCheckAfter) ?? null) : null,
						check: { state: "good", checkedAt: lastCheckedAt },
					}
				: {
						...base,
						// Banked resets and a note this failed reading carries (a Codex reply
						// that named no identifiable window) replace the saved ones; the last
						// saved windows and their time stand in `...base` beside them.
						resetCredits: carriedResetCredits ?? (resetCreditsOf(previous.resetCredits) ?? []),
						note: carriedNote !== undefined ? carriedNote : noteTextOf(previous.note),
						// The named wait extends the reader's timing rules, never shortens them: a
						// wait named shorter than a minute (even zero) still parks for the
						// minute, counted from when the reply arrived. A reply naming no
						// wait at all was already given five minutes in fetchJsonOf.
						nextCheckAfter:
							outcome.retryAfterMs === undefined
								? null
								: (outcome.receivedAt ?? attemptTime) + Math.max(outcome.retryAfterMs, FRESH_MS),
						check: { state: outcome.state, checkedAt: lastCheckedAt, reason: outcome.reason },
					};

		if (outcome.state === "good") {
			const lines = historyLinesOf(login, previous, { ...outcome, windows: keptWindows }, typeof entry.plan === "string" ? entry.plan : null, attemptTime, source, saveTime);

			if (lines.length > 0) {
				try {
					mkdirSync(stateDir, { recursive: true });
					appendFileSync(join(stateDir, "usage-history.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, {
						encoding: "utf8",
						mode: 0o600,
					});
				} catch {
					// A history that cannot be written never fails the reading it records:
					// the saved numbers below still stand, and the next changed reading
					// is compared against them as usual.
				}
			}
		}

		writeFileInOneMove(join(stateDir, "usage.json"), `${JSON.stringify({ ...state, logins: { ...state.logins, [login.id]: entry } }, null, 2)}\n`, 0o600);
	} finally {
		releaseLock(lockPath, lockToken);
	}
};

/** The checks in flight in this process, by login id: callers that ask together share one. */
const inFlightChecks = new Map();

/**
 * The stop signals of the checks open in this process, one per check: aborting one ends its
 * fetches and program runs, and the check then saves nothing, so stopping a check never
 * writes a failure over the last good numbers. A check another caller shares is stopped with
 * the rest; its next ask starts a fresh one.
 */
const openCheckControllers = new Set();

/**
 * Stop every usage check still open in this process, at once: the fetches and program runs
 * they are waiting on end, their callers settle with the saved numbers they already had, and
 * nothing is saved for a stopped check. For a caller that stays alive for many unrelated
 * checks (the Chain extension) to call when its session shuts down, so a stalled provider
 * cannot hold a finished session's process open until the check's own time limit. Checks
 * asked for afterwards start afresh and are not stopped by an earlier call.
 *
 * @returns {void}
 */
export const abortOpenUsageChecks = () => {
	for (const controller of openCheckControllers) {
		controller.abort();
	}
};

/**
 * Check one login under its check lock, or share the check already running here or in
 * another process. A process that finds the lock held starts no check of its own: a
 * caller that chose to wait polls the saved file until the holder's check lands (its
 * last check attempt moving past the one this caller started from — an answer landing
 * meanwhile moves no attempt time, so it never ends the wait early with the check's
 * windows still old), and a caller that did not wait simply goes back with the saved
 * numbers. Waiting also watches the lock
 * itself: when it is released or goes stale — its holder died, as a killed terminal or
 * a crash leaves it — the waiter takes the check over. Taking the lock is followed by
 * a fresh look at the saved file, so a process that took it behind a finished check
 * does not check twice. Release deletes the lock only while its owner stamp is still
 * the releaser's, so a holder overtaken as stale cannot delete its successor's lock.
 */
const checkLogin = (login, context, stateDir, wait, refresh, attemptStartedFrom) => {
	const sharingKey = `${stateDir}\u0000${login.id}`;
	const sharing = inFlightChecks.get(sharingKey);

	if (sharing !== undefined) {
		return wait ? sharing : Promise.resolve();
	}

	const running = (async () => {
		const controller = new AbortController();

		openCheckControllers.add(controller);

		// This check's own context: its stop signal rides on the fetches and program runs it
		// makes, so abortOpenUsageChecks ends exactly the work this check is waiting on. A
		// signal a provider part gives its own fetch — to give up on a beside request, say —
		// rides beside it: either stopping ends that fetch.
		const checkContext = {
			...context,
			signal: controller.signal,
			fetchJson: (url, headers, signal) => {
				if (signal === undefined || signal === controller.signal) {
					return context.fetchJson(url, headers, controller.signal);
				}

				if (typeof AbortSignal.any === "function") {
					return context.fetchJson(url, headers, AbortSignal.any([controller.signal, signal]));
				}

				const combined = new AbortController();

				if (controller.signal.aborted || signal.aborted) {
					combined.abort();
				} else {
					const link = () => combined.abort();

					controller.signal.addEventListener("abort", link, { once: true });
					signal.addEventListener("abort", link, { once: true });
				}

				return context.fetchJson(url, headers, combined.signal);
			},
			runProgram: (command, args, options = {}) => context.runProgram(command, args, { ...options, signal: controller.signal }),
		};

		try {
			const lockPath = checkLockPath(stateDir, login.id);
			let lockToken = tryTakeLock(lockPath, CHECK_LOCK_STALE_MS);

			if (lockToken === undefined) {
				if (!wait) {
					return;
				}

				// Another process holds the lock. Wait for its reading to land in the saved
				// file — or for the lock itself to be released or go stale (its holder died:
				// a killed terminal, a crash), and then take the check over under the lock.
				// A holder can also end without saving, when it finds another process has
				// just checked; the fresh look under the lock below then stands its reading.
				const deadline = Date.now() + WAIT_FOR_CHECK_MS;

				while (lockToken === undefined && Date.now() < deadline) {
					await sleep(75);

					if (controller.signal.aborted) {
						return;
					}

					const entry = savedEntryOf(readSavedState(stateDir), login.id);

					if (finiteNumber(entry?.lastCheckAttemptAt) !== attemptStartedFrom) {
						return;
					}

					lockToken = tryTakeLock(lockPath, CHECK_LOCK_STALE_MS);
				}

				if (lockToken === undefined) {
					return;
				}
			}

			try {
				const current = savedEntryOf(readSavedState(stateDir), login.id);

				// Another process checked while this one waited for the lock: its reading stands.
				// Keyed on the attempt time, as the wait above: an answer saved meanwhile is
				// no check and ends neither the wait nor this look.
				if (finiteNumber(current?.lastCheckAttemptAt) !== attemptStartedFrom && finiteNumber(current?.lastCheckAttemptAt) !== undefined) {
					return;
				}

				if (!refresh && !needsCheck(current, context.now(), false)) {
					return;
				}

				let outcome;

				try {
					outcome = await login.provider.check(login.raw, checkContext);
				} catch (error) {
					outcome = { state: "failed", reason: `the check failed unexpectedly: ${errorMessage(error)}` };
				}

				// A stopped check saves nothing: its caller is shutting down, and a failure
				// written for a stop nobody asked the provider about would stand in the saved
				// file as the last check and hold the next ask off for a minute.
				if (controller.signal.aborted) {
					return;
				}

				// The reading is stamped when the check finishes, not when the run began: a
				// check that waited for a lock, then took over a dead holder's, counts from
				// when it actually ran, and a named wait counts from the reply's arrival.
				// An outcome that carries when its reply arrived is stamped then instead,
				// however long the check spent afterwards on anything beside that reply, so
				// the wait neither re-dates the numbers nor holds the next check back. A
				// failed outcome's stamp is its check time, so this holds for it too. It is
				// saved against the saving clock read under the save lock, which may be later
				// than this stamp by its wait there.
				const receivedAt = finiteNumber(outcome.receivedAt);

				const stamp = receivedAt !== undefined && receivedAt <= context.now() ? receivedAt : context.now();

				await saveReading(stateDir, login, outcome, stamp, "check", SAVE_LOCK_WAIT_MS, context.saveNow);
			} finally {
				releaseLock(lockPath, lockToken);
			}
		} finally {
			openCheckControllers.delete(controller);
		}
	})();

	inFlightChecks.set(sharingKey, running);
	running.then(
		() => inFlightChecks.delete(sharingKey),
		() => inFlightChecks.delete(sharingKey),
	);

	return wait ? running : Promise.resolve();
};

/**
 * The shared HTTP half: one GET with a time limit, its outcome already in the reader's
 * words. A refused credential (401 or 403) is signed out; a "too many requests" reply
 * carries the wait it named in its Retry-After header (seconds, or a date), or five
 * minutes when it names none; any other non-200, an unanswered fetch and a body that is
 * not JSON are plain failures. No reason ever carries a response body.
 */
const fetchJsonOf = (fetchImpl, timeoutMs, now) => {
	const fetchJson = async (url, headers, signal) => {
		if (signal?.aborted) {
			return { state: "failed", reason: "the provider could not be reached" };
		}

		const controller = new AbortController();
		let timedOut = false;

		// A caller stopping the check (abortOpenUsageChecks) ends this fetch with it, at
		// once, instead of at this fetch's own time limit.
		signal?.addEventListener("abort", () => controller.abort(), { once: true });

		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);

		let response;

		try {
			response = await fetchImpl(url, { headers, signal: controller.signal });
		} catch {
			clearTimeout(timer);

			return { state: "failed", reason: timedOut ? "the provider did not answer in time" : "the provider could not be reached" };
		}

		const { status } = response;

		if (status === 401 || status === 403) {
			clearTimeout(timer);

			return { state: "signed-out", reason: `the provider refused the credential (HTTP ${status})` };
		}

		if (status === 429) {
			// Counted from when the reply arrives, by the run's clock: a check that
			// waited before it ran parks from its own reply, not from the run's start.
			const receivedAt = now();
			const named = response.headers.get("retry-after")?.trim();
			let retryAfterMs = DEFAULT_RETRY_AFTER_MS;

			if (named !== undefined && named !== "") {
				if (/^\d+$/.test(named)) {
					retryAfterMs = Number(named) * 1000;
				} else {
					const at = Date.parse(named);

					if (Number.isFinite(at) && at > receivedAt) {
						retryAfterMs = at - receivedAt;
					}
				}
			}

			clearTimeout(timer);

			return { state: "failed", reason: "too many requests (HTTP 429)", retryAfterMs, receivedAt };
		}

		if (!response.ok) {
			clearTimeout(timer);

			return { state: "failed", reason: `the provider answered HTTP ${status}` };
		}

		// The time limit covers the body as well as the headers: a connection that
		// drops mid-reply is given up on at the limit, not waited on forever.
		try {
			const body = await response.json();

			clearTimeout(timer);

			return { body, receivedAt: now() };
		} catch {
			clearTimeout(timer);

			return { state: "failed", reason: timedOut ? "the provider did not answer in time" : "the provider's reply was not JSON" };
		}
	};

	return fetchJson;
};

/**
 * What the given pi folders know: every login entry in their auth.json (by pi login
 * name, the first folder winning; a file that is not one JSON object throws its plain
 * reason), every model base URL each login's models use, from models.json,
 * models-store.json and registered-models.json, and the provider names in
 * registered-models.json (the models available in the folder when a pi session last ran
 * there; a provider an extension registers at run time stands there though it may hold no
 * auth.json entry).
 * Only names and base URLs are kept beside the entries themselves, in memory; a
 * credential value from these files is never printed, saved or carried anywhere else.
 */
const folderKnowledge = (agentDirs) => {
	const authByName = new Map();
	const baseUrlsByProvider = new Map();
	const modelProviders = new Map();
	const registeredProviders = new Set();
	const providerApis = new Map();

	const noteBaseUrl = (name, baseUrl) => {
		if (typeof baseUrl !== "string" || baseUrl.length === 0) {
			return;
		}

		if (!baseUrlsByProvider.has(name)) {
			baseUrlsByProvider.set(name, new Set());
		}

		baseUrlsByProvider.get(name).add(baseUrl);
	};

	for (const dir of agentDirs) {
		const auth = readJsonObject(join(dir, "auth.json"));

		// A login file that is not one JSON object is told to the caller, never read as
		// "no logins": the command refuses it by name, and a module caller must hear the
		// same plain reason instead of an empty answer. A folder with no login file yet
		// reads as an empty object, as pi reads it (see readJsonObject).
		if ("problem" in auth) {
			throw new Error(auth.problem);
		}

		for (const [name, entry] of Object.entries(auth.file)) {
			if (isObject(entry) && !authByName.has(name)) {
				authByName.set(name, entry);
			}
		}

		const modelsFile = readJsonObject(join(dir, "models.json"));

		if (!("problem" in modelsFile) && isObject(modelsFile.file.providers)) {
			for (const [name, config] of Object.entries(modelsFile.file.providers)) {
				if (!isObject(config)) {
					continue;
				}

				// The model list's own provider entry beside the base URLs it contributes:
				// its base URL and raw apiKey, kept only in memory for a provider part whose
				// login is known by its model-list address (Token Harbor), whose key may
				// stand in the model list (OpenRouter), or — for OpenCode Go and OpenRouter —
				// whose base URL decides whether the login counts as that provider's at all:
				// where models.json gives the provider a base URL, that address alone is
				// the one the login uses, so a login sent elsewhere counts as neither and
				// is neither listed nor checked. The first folder's entry for a name
				// wins, as its login entry does. Only the entry itself is kept, and a key
				// value in it is read at check time and never printed or saved.
				if (!modelProviders.has(name)) {
					modelProviders.set(name, {
						baseUrl: typeof config.baseUrl === "string" && config.baseUrl.length > 0 ? config.baseUrl : undefined,
						apiKey: typeof config.apiKey === "string" && config.apiKey.length > 0 ? config.apiKey : undefined,
					});
				}

				noteBaseUrl(name, config.baseUrl);

				if (Array.isArray(config.models)) {
					for (const model of config.models) {
						if (isObject(model)) {
							noteBaseUrl(name, model.baseUrl);
						}
					}
				}
			}
		}

		const registeredList = readJsonObject(join(dir, "registered-models.json"));

		if (!("problem" in registeredList) && Array.isArray(registeredList.file.models)) {
			for (const entry of registeredList.file.models) {
				if (isObject(entry) && typeof entry.provider === "string" && entry.provider.length > 0) {
					registeredProviders.add(entry.provider);

					if (typeof entry.api === "string" && entry.api.length > 0 && !providerApis.has(entry.provider)) {
						providerApis.set(entry.provider, entry.api);
					}

					// The base URL a run-time-registered provider's models run under, where
					// the list names one: a login known by its address (OpenCode Go, Token
					// Harbor) is found by it though no model-list file names the provider.
					noteBaseUrl(entry.provider, entry.baseUrl);
				}
			}
		}

		const modelsStore = readJsonObject(join(dir, "models-store.json"));

		if (!("problem" in modelsStore)) {
			for (const [name, entry] of Object.entries(modelsStore.file)) {
				if (!isObject(entry) || !Array.isArray(entry.models)) {
					continue;
				}

				for (const model of entry.models) {
					if (isObject(model)) {
						noteBaseUrl(name, model.baseUrl);
					}
				}
			}
		}
	}

	return { authByName, baseUrlsByProvider, modelProviders, registeredProviders, providerApis };
};

/**
 * One login's printed part, built from what was found and what the saved file holds for
 * it, as the answer made at `answerTime` (the run's start, the answer's own `checkedAt`).
 */
const documentLoginOf = (login, entry, answerTime) => {
	// An account-only login reads as no numbers however old a saved entry under its id
	// stands: it exists to name the account, never to report or check the login.
	if (login.raw.accountOnly === true) {entry = undefined;}

	const windowsCheckedAt = finiteNumber(entry?.windowsCheckedAt) ?? finiteNumber(entry?.lastCheckedAt);

	// A window whose reset the provider did not give (resetsAt null in the saved
	// entry, as after a reset before a new window opens) stays in the answer with
	// its reset unknown, rather than vanishing: it is still a window that is used.
	const windows = Array.isArray(entry?.windows)
		? entry.windows
				.filter(
					(window) =>
						isObject(window) &&
						typeof window.id === "string" &&
						finiteNumber(window.percentUsed) !== undefined &&
						(window.resetsAt === null || finiteNumber(window.resetsAt) !== undefined),
				)
				.map((window) => ({
					id: window.id,
					percentUsed: finiteNumber(window.percentUsed),
					resetsAt: window.resetsAt === null ? null : new Date(finiteNumber(window.resetsAt)).toISOString(),
					checkedAt: new Date(finiteNumber(window.checkedAt) ?? windowsCheckedAt ?? 0).toISOString(),
				}))
		: [];

	// A balance carries the time it was checked beside its dollars, as a window carries
	// its own: the last good check's time, kept with the balance when a later check
	// fails, so its age shows. A saved balance that reads as no dollars is no balance.
	const savedBalance = balanceOf(entry?.balance);

	let balance = null;

	if (savedBalance !== undefined) {
		balance = { ...savedBalance };

		if (windowsCheckedAt !== undefined) {
			balance.checkedAt = new Date(windowsCheckedAt).toISOString();
		}
	}

	// Token Harbor's free allowance apart from its Pass window: whether it is spent, the
	// percent used where the reply gave one, when it comes back, and the time it was
	// checked — the last good check's time, kept with it when a later check fails.
	const savedFree = freeAllowanceOf(entry?.freeAllowance);

	let freeAllowance = null;

	if (savedFree !== undefined) {
		freeAllowance = {
			...savedFree,
			resetsAt: savedFree.resetsAt === null ? null : new Date(savedFree.resetsAt).toISOString(),
		};

		if (windowsCheckedAt !== undefined) {
			freeAllowance.checkedAt = new Date(windowsCheckedAt).toISOString();
		}
	}

	// The banked resets as they stand when this answer is made: a saved reset whose expiry
	// has passed by then is no longer listed, and the rest stand soonest expiry first with
	// those of no expiry last. The note is the saved text, or null where none stands.
	const resetCredits = (resetCreditsOf(entry?.resetCredits, answerTime) ?? []).map((credit) => ({
		title: credit.title,
		expiresAt: credit.expiresAt === null ? null : new Date(credit.expiresAt).toISOString(),
	}));

	const note = noteTextOf(entry?.note);

	const check = isObject(entry?.check) && typeof entry.check.state === "string" ? entry.check : undefined;
	const checkCheckedAt = finiteNumber(check?.checkedAt);
	let checkOut;

	if (check === undefined) {
		checkOut = { state: "failed", reason: "not checked yet" };
	} else {
		checkOut = { state: check.state };

		if (checkCheckedAt !== undefined) {
			checkOut.checkedAt = new Date(checkCheckedAt).toISOString();
		}

		if (typeof check.reason === "string") {
			checkOut.reason = check.reason;
		}
	}

	return {
		id: login.id,
		provider: login.provider.id,
		piLogins: login.raw.piLogins,
		plan: typeof entry?.plan === "string" ? entry.plan : null,
		accountName: typeof entry?.accountName === "string" ? entry.accountName : null,
		watchWindowId: login.provider.watchWindowId,
		api: typeof login.provider.api === "string" ? login.provider.api : null,
		answersCarryUsage: login.provider.answersCarryUsage !== false,
		checkOnAsk: login.provider.checkOnAsk === true,
		windows,
		balance,
		planExhausted: entry?.planExhausted === true ? true : entry?.planExhausted === false ? false : null,
		freeAllowance,
		resetCredits,
		note,
		check: checkOut,
	};
};

/**
 * The setup both entry points share: the pi folders asked about (the given ones, else
 * the default pi folder), what those folders know (folderKnowledge), the provider
 * context built from it, and every login the provider parts find there. Finding logins
 * reads no provider and runs no program; only a check does.
 */
const discover = async (options) => {
	const env = options.env ?? process.env;
	const baseNow = options.now;
	const realStart = Date.now();

	// The clock a check reads: the real clock, or a caller-supplied time (a test's
	// pinned clock) counting forward from the real time this run began, so time spent
	// waiting for a lock or a slow reply moves stamps with it.
	const now = () => (baseNow === undefined ? Date.now() : baseNow + (Date.now() - realStart));

	// The saving clock: the same clock read at saving time, unless a test pins the
	// saving moment separately, so a test imitating a check whose save waits while a
	// newer answer saves first can stamp the reading at its landing and save it after
	// that answer, as happens in life. Only that test sets the pin.
	const pinnedSaveNow = Number(env.PI_CHAINS_USAGE_TEST_SAVE_NOW_MS);
	const saveBaseNow = Number.isFinite(pinnedSaveNow) && pinnedSaveNow > 0 ? pinnedSaveNow : baseNow;
	const saveNow = () => (saveBaseNow === undefined ? Date.now() : saveBaseNow + (Date.now() - realStart));

	const agentDirs =
		options.agentDirs !== undefined && options.agentDirs.length > 0
			? options.agentDirs
			: [env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")];

	const stateDir = options.stateDir ?? stateDirOf(env);
	const { authByName, baseUrlsByProvider, modelProviders, registeredProviders, providerApis } = folderKnowledge(agentDirs);

	const context = {
		now,
		saveNow,
		env,
		authByName,
		baseUrlsByProvider,
		modelProviders,
		registeredProviders,
		providerApis,
		fetchJson: fetchJsonOf(options.fetchImpl ?? fetch, options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, now),
		runProgram,
		timeoutMs: options.timeoutMs,
	};

	const discovered = [];

	for (const provider of [...PROVIDERS, ...(await extraProvidersOf(env))]) {
		for (const raw of await provider.findLogins(context)) {
			discovered.push({ provider, id: raw.id, raw });
		}
	}

	return { context, discovered, stateDir, now, startedAt: baseNow ?? realStart };
};

/**
 * Answer for the asked-for logins (all of them by default): the saved numbers at once,
 * checking each asked-for login whose numbers are more than a minute old or whose last
 * good check is more than five minutes old and five minutes gone since its last check
 * attempt, or every one when `refresh` asks for a check now. `wait` (the default)
 * waits for those checks to
 * land; without it this returns the saved answer while the checks run on in this process
 * — for a caller that stays alive, like the Chain extension; a one-shot caller that
 * exits spawns its own background check instead (see bin/pi-chains-usage.mjs). Names in
 * `logins` match a login's id, its provider, or any pi login name sharing it;
 * `apis` selects every login whose provider part declares that API, for a caller whose
 * account is known by the API its models speak rather than by a pi login name.
 * `piLogins` selects by exact pi login name only — no provider match beside it — for a
 * caller that must check one login whose pi login name is also its provider's name
 * (`opencode-go`, `tokenharbor`), where asking by the name would answer for every login
 * of that provider, as the command by design does. The Chain extension asks this way.
 * `exceptProviders` leaves providers out entirely, by the provider id an answer carries:
 * a login of such a provider is neither checked nor listed, however it was asked for, and
 * no provider part of it is checked — no request, no Keychain read, no vendor program and
 * no key command runs for it. A provider with no login, or one no provider part knows, is
 * no error and changes nothing.
 *
 * @param {{ logins?: Array<string>, apis?: Array<string>, piLogins?: Array<string>, exceptProviders?: Array<string>, wait?: boolean, refresh?: boolean, startChecks?: boolean, agentDirs?: Array<string>, stateDir?: string, env?: Record<string, string | undefined>, now?: number, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ schema: string, checkedAt: string, logins: Array<{ id: string, provider: string, piLogins: Array<string>, plan: string | null, accountName: string | null, watchWindowId: string, api: string | null, answersCarryUsage: boolean, checkOnAsk: boolean, windows: Array<{ id: string, percentUsed: number, resetsAt: string | null, checkedAt: string }>, balance: { remaining: number, totalCredits: number, totalUsage: number, checkedAt?: string } | null, planExhausted: boolean | null, freeAllowance: { spent: boolean | null, percentUsed: number | null, resetsAt: string | null, checkedAt?: string } | null, resetCredits: Array<{ title: string, expiresAt: string | null }>, note: string | null, check: { state: string, checkedAt?: string, reason?: string } }> }>} the pi-chains-usage/1 document
 */
export const getUsage = async (options = {}) => {
	const wait = options.wait ?? true;
	const refresh = options.refresh ?? false;
	const { context, discovered, stateDir, now, startedAt } = await discover(options);
	const asked = options.logins ?? [];
	const askedApis = options.apis ?? [];
	const askedPiLogins = options.piLogins ?? [];
	const exceptedProviders = new Set(options.exceptProviders ?? []);

	// A provider left out contributes no login to select from, so none of its logins is
	// checked (the due list below comes from the selected ones) or listed.
	const eligible = discovered.filter((login) => !exceptedProviders.has(login.provider.id));

	const selected =
		asked.length === 0 && askedApis.length === 0 && askedPiLogins.length === 0
			? eligible.filter((login) => login.raw.accountOnly !== true)
			: eligible.filter((login) => {
					const byApi = typeof login.provider.api === "string" && askedApis.includes(login.provider.api);
					const byPiLogin = login.raw.piLogins.some((name) => askedPiLogins.includes(name));

					// An account-only login answers only to an exact piLogins/apis ask, never to names.
					if (login.raw.accountOnly === true) {
						return asked.length === 0 && (byApi || byPiLogin);
					}

					return (
						asked.includes(login.id) ||
						asked.includes(login.provider.id) ||
						login.raw.piLogins.some((name) => asked.includes(name)) ||
						byApi ||
						byPiLogin
					);
				});

	const before = readSavedState(stateDir);
	const due = selected.filter((login) => login.raw.accountOnly !== true && needsCheck(savedEntryOf(before, login.id), now(), refresh));

	if ((options.startChecks ?? true) && due.length > 0) {
		mkdirSync(stateDir, { recursive: true });

		await Promise.all(
			due.map((login) =>
				checkLogin(login, context, stateDir, wait, refresh, finiteNumber(savedEntryOf(before, login.id)?.lastCheckAttemptAt)),
			),
		);
	}

	const after = readSavedState(stateDir);

	return {
		schema: SCHEMA,
		checkedAt: new Date(startedAt).toISOString(),
		logins: selected.map((login) => documentLoginOf(login, savedEntryOf(after, login.id), startedAt)),
	};
};

/**
 * Every login the reader can find and reports in the given pi folders, as its id, provider
 * and pi login names, without checking anything (account-only logins excluded, as the
 * command never lists them): for a caller that takes login names (the command) to
 * refuse a name none of them answers to.
 *
 * @param {{ agentDirs?: Array<string>, env?: Record<string, string | undefined>, now?: number }} [options]
 * @returns {Promise<Array<{ id: string, provider: string, piLogins: Array<string> }>>}
 */
export const findKnownLogins = async (options = {}) => {
	const { discovered } = await discover(options);

	return discovered
		.filter((login) => login.raw.accountOnly !== true)
		.map((login) => ({ id: login.id, provider: login.provider.id, piLogins: login.raw.piLogins }));
};

/**
 * Save the usage numbers one provider answer carried for one login, as a check's are
 * saved: through saveReading alone, under the saved file's lock, with the history
 * lines their changes earn marked "answer". The login is named as the caller knows it —
 * a reader id (`claude`, `codex:codex-a`) or any pi login name sharing the usage
 * (`claude-bridge`, `codex-a`) — and one no discovered login answers to saves nothing.
 * The windows are the caller's typed readings (its only caller builds them from a
 * provider answer's own numbers), taken as they stand.
 *
 * This is the Chain extension's way of handing the numbers an answer already carried to
 * the reader (Claude's headers, Codex's headers over HTTP, and Codex's rate_limits event
 * on a WebSocket, turned into the same readings before they reach here). It never throws
 * and waits only briefly for the lock (ANSWER_SAVE_LOCK_WAIT_MS, with an asynchronous
 * sleep, so the answer itself — whose caller does not await this — is never delayed by
 * it): a saved file that cannot be written fails at once, writers queued ahead of it
 * clear in milliseconds, and a login the reader cannot find saves nothing. The reading
 * is partial where a check's is whole (see saveReading): it updates the windows it
 * carries at the answer's time, keeps the others at their own times, and cancels no
 * wait a provider named. The saved reading carries the answer's own time as the login's
 * last-checked time, so the numbers answers carry rarely need a check of their own —
 * the login is still checked once its last good check is more than five minutes old
 * and five minutes have passed since the last check attempt, however steady the
 * answers are, which is also what finds a window no answer carries (Claude's weekly
 * limits for one model) that no check has reported yet or reported as absent.
 *
 * @param {{ login: string, windows: Array<WindowReading>, agentDirs?: Array<string>, stateDir?: string, env?: Record<string, string | undefined>, now?: number }} options
 * @returns {Promise<void>}
 */
export const saveAnswerReadings = async (options = {}) => {
	try {
		if (typeof options.login !== "string" || options.login.length === 0 || !Array.isArray(options.windows) || options.windows.length === 0) {
			return;
		}

		const { context, discovered, stateDir } = await discover(options);

		const login = discovered.find(
			(entry) => entry.raw.accountOnly !== true && (entry.id === options.login || entry.raw.piLogins.includes(options.login)),
		);

		if (login === undefined) {
			return;
		}

		mkdirSync(stateDir, { recursive: true });
		await saveReading(stateDir, login, { state: "good", windows: options.windows }, finiteNumber(options.now) ?? Date.now(), "answer", ANSWER_SAVE_LOCK_WAIT_MS, context.saveNow);
	} catch {
		// An answer's numbers that cannot be saved never fail or delay the answer:
		// they are simply not saved, and a later answer or check saves as usual.
		return;
	}
};
