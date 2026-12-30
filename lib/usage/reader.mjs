/**
 * The usage reader's core: it finds every login the provider parts know, answers from the
 * saved numbers at once, and checks a login only when its numbers are more than a minute
 * old (or the caller asks for a check now), sharing one check between every caller that
 * asks at the same time, in this process or in many. The command in
 * bin/pi-chains-usage.mjs is a thin caller of getUsage; the Chain extension will call
 * getUsage in its own process and never wait.
 *
 * The one saved file is `${XDG_STATE_HOME:-~/.local/state}/pi-chains/usage.json`, readable
 * only by the person (0600) and holding no key or token: credentials are read from pi's
 * login files and the Keychain at check time and never written here or printed. Saving a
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
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireFileLock, errorMessage, isObject, readJsonObject, writeFileInOneMove } from "../files.mjs";
import { claudeProvider } from "./providers/claude.mjs";
import { openCodeGoProvider } from "./providers/opencode-go.mjs";
import { runProgram } from "./run-program.mjs";

/**
 * One usage window's reading, as a provider part reports it: the window's id, how much of
 * it is used in percent (0 to 100, exactly as the provider gave it) and when it resets, in
 * epoch milliseconds.
 *
 * @typedef {{ id: string, percentUsed: number, resetsAt: number | null }} WindowReading
 */

/**
 * One check's outcome, as a provider part reports it: a good check's new readings, a
 * signed-out login's plain reason, or a failed check's plain reason. A good check may
 * carry a balance instead of windows (a login that is paid down; no provider part fills
 * it yet). `retryAfterMs` and `receivedAt` are set only by the core's HTTP half, for a
 * "too many requests" reply: the wait it named, counted from when the reply arrived.
 *
 * @typedef {{ state: "good", plan?: string, accountName?: string, windows?: Array<WindowReading>, balance?: Record<string, unknown> } | { state: "signed-out" | "failed", reason: string, retryAfterMs?: number, receivedAt?: number }} CheckOutcome
 */

/**
 * What a provider part fetches with: one GET whose outcome is already in the reader's
 * words — the parsed body on a 200, signed out on a refused credential (401 or 403), a
 * failure with a plain reason otherwise, and for a "too many requests" reply the wait it
 * named (five minutes when it named none). A response body is never carried into a
 * reason, so no credential or provider text reaches the saved file or an output.
 *
 * @typedef {(url: string, headers: Record<string, string>) => Promise<{ body: unknown } | { state: "signed-out" | "failed", reason: string, retryAfterMs?: number, receivedAt?: number }>} FetchJson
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
 * @property {Record<string, string | undefined>} env the process environment
 * @property {Map<string, Record<string, unknown>>} authByName pi's login entries by pi login name, first folder winning
 * @property {Map<string, Set<string>>} baseUrlsByProvider the model base URLs each pi login's models use
 * @property {Set<string>} registeredProviders the provider names in the folders' registered-models.json lists, where a run-time-registered provider (one needing no auth.json entry, like pi-claude-bridge's) stands
 * @property {FetchJson} fetchJson the shared HTTP half described above
 * @property {(command: string, args: Array<string>, options?: { timeoutMs?: number }) => Promise<{ status: number | null, stdout: string, problem?: string }>} runProgram the one way to run another program
 */

/**
 * One provider part: it finds its logins in pi's folders, checks one of them, and declares
 * the window an early move watches, as a fact of the provider — never read off one reply,
 * so a window briefly missing from a reply never turns a five-hour login into a
 * weekly-only one. The core holds no provider's name; a new provider is one new module
 * of this shape in the list below.
 *
 * @typedef {object} ProviderPart
 * @property {string} id the provider name the schema carries
 * @property {string} watchWindowId the window id an early move watches
 * @property {(context: ProviderContext) => Promise<Array<{ id: string, piLogins: Array<string>, name?: string }>>} findLogins
 * @property {(login: { id: string, piLogins: Array<string>, name?: string }, context: ProviderContext) => Promise<CheckOutcome>} check
 */

/** The provider parts this reader knows, in the order their logins are printed. */
const PROVIDERS = [claudeProvider, openCodeGoProvider];

/** The schema name the printed document carries. */
const SCHEMA = "pi-chains-usage/1";

/** How old the saved numbers may be before a caller that asks triggers a new check, in milliseconds. */
const FRESH_MS = 60_000;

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

/**
 * Whether a login needs a check: never checked, its numbers more than a minute old, or
 * the caller asked for a check now. A login
 * inside the wait its provider named needs none of these — no request reaches it until
 * that time is up, however it is asked for.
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

	if (lastCheckedAt === undefined) {
		return true;
	}

	return now - lastCheckedAt > FRESH_MS;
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

/** Take the saved file's lock, polling briefly: the write it guards takes milliseconds, so this settles at once in practice. */
const takeSaveLock = async (lockPath) => {
	const deadline = Date.now() + SAVE_LOCK_WAIT_MS;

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
 * Save one check's outcome for one login: the one way any reading reaches the saved file.
 * A good check replaces the windows (and plan or account name where the provider gave
 * new ones) with their own time; a failed or signed-out check keeps the last good
 * numbers and their time, and records only the new state, its reason and time, and any
 * park the provider named. The whole file is replaced in one move under a short lock,
 * owner-only, holding no key or token.
 */
const saveReading = async (stateDir, login, outcome, attemptTime) => {
	const lockPath = join(stateDir, "usage.json.lock");
	const lockToken = await takeSaveLock(lockPath);

	if (lockToken === undefined) {
		throw new Error(`could not take the lock beside ${join(stateDir, "usage.json")}`);
	}

	try {
		const state = readSavedState(stateDir);
		const previous = savedEntryOf(state, login.id) ?? {};

		const base = {
			...previous,
			provider: login.provider.id,
			piLogins: login.raw.piLogins,
			watchWindowId: login.provider.watchWindowId,
			lastCheckedAt: attemptTime,
		};

		const entry =
			outcome.state === "good"
				? {
						...base,
						windows: outcome.windows ?? [],
						balance: outcome.balance ?? null,
						plan: outcome.plan ?? previous.plan ?? null,
						accountName: outcome.accountName ?? previous.accountName ?? null,
						windowsCheckedAt: attemptTime,
						nextCheckAfter: null,
						check: { state: "good", checkedAt: attemptTime },
					}
				: {
						...base,
						// The named wait extends the once-a-minute rule, never shortens it: a
						// wait named shorter than a minute (even zero) still parks for the
						// minute, counted from when the reply arrived. A reply naming no
						// wait at all was already given five minutes in fetchJsonOf.
						nextCheckAfter:
							outcome.retryAfterMs === undefined
								? null
								: (outcome.receivedAt ?? attemptTime) + Math.max(outcome.retryAfterMs, FRESH_MS),
						check: { state: outcome.state, checkedAt: attemptTime, reason: outcome.reason },
					};

		writeFileInOneMove(join(stateDir, "usage.json"), `${JSON.stringify({ ...state, logins: { ...state.logins, [login.id]: entry } }, null, 2)}\n`, 0o600);
	} finally {
		releaseLock(lockPath, lockToken);
	}
};

/** The checks in flight in this process, by login id: callers that ask together share one. */
const inFlightChecks = new Map();

/**
 * Check one login under its check lock, or share the check already running here or in
 * another process. A process that finds the lock held starts no check of its own: a
 * caller that chose to wait polls the saved file until the holder's reading lands (its
 * last check time moving past the one this caller started from), and a caller that did
 * not wait simply goes back with the saved numbers. Waiting also watches the lock
 * itself: when it is released or goes stale — its holder died, as a killed terminal or
 * a crash leaves it — the waiter takes the check over. Taking the lock is followed by
 * a fresh look at the saved file, so a process that took it behind a finished check
 * does not check twice. Release deletes the lock only while its owner stamp is still
 * the releaser's, so a holder overtaken as stale cannot delete its successor's lock.
 */
const checkLogin = (login, context, stateDir, wait, refresh, startedFrom) => {
	const sharingKey = `${stateDir}\u0000${login.id}`;
	const sharing = inFlightChecks.get(sharingKey);

	if (sharing !== undefined) {
		return wait ? sharing : Promise.resolve();
	}

	const running = (async () => {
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

				const entry = savedEntryOf(readSavedState(stateDir), login.id);

				if (finiteNumber(entry?.lastCheckedAt) !== startedFrom) {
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
			if (finiteNumber(current?.lastCheckedAt) !== startedFrom && finiteNumber(current?.lastCheckedAt) !== undefined) {
				return;
			}

			if (!refresh && !needsCheck(current, context.now(), false)) {
				return;
			}

			let outcome;

			try {
				outcome = await login.provider.check(login.raw, context);
			} catch (error) {
				outcome = { state: "failed", reason: `the check failed unexpectedly: ${errorMessage(error)}` };
			}

			// Stamped when the check finishes, not when the run began: a check that
			// waited for a lock, then took over a dead holder's, counts from when it
			// actually ran, and a named wait counts from the reply's arrival.
			await saveReading(stateDir, login, outcome, context.now());
		} finally {
			releaseLock(lockPath, lockToken);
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
	const fetchJson = async (url, headers) => {
		const controller = new AbortController();
		let timedOut = false;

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

			return { body };
		} catch {
			clearTimeout(timer);

			return { state: "failed", reason: timedOut ? "the provider did not answer in time" : "the provider's reply was not JSON" };
		}
	};

	return fetchJson;
};

/**
 * What the given pi folders know: every login entry in their auth.json (by pi login
 * name, the first folder winning), every model base URL each login's models use, from
 * models.json and models-store.json, and the provider names in registered-models.json
 * (the models available in the folder when a pi session last ran there; a provider an
 * extension registers at run time stands there though it may hold no auth.json entry).
 * Only names and base URLs are kept beside the entries themselves, in memory; a
 * credential value from these files is never printed, saved or carried anywhere else.
 */
const folderKnowledge = (agentDirs) => {
	const authByName = new Map();
	const baseUrlsByProvider = new Map();
	const registeredProviders = new Set();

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

		if (!("problem" in auth)) {
			for (const [name, entry] of Object.entries(auth.file)) {
				if (isObject(entry) && !authByName.has(name)) {
					authByName.set(name, entry);
				}
			}
		}

		const modelsFile = readJsonObject(join(dir, "models.json"));

		if (!("problem" in modelsFile) && isObject(modelsFile.file.providers)) {
			for (const [name, config] of Object.entries(modelsFile.file.providers)) {
				if (!isObject(config)) {
					continue;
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

	return { authByName, baseUrlsByProvider, registeredProviders };
};

/** One login's printed part, built from what was found and what the saved file holds for it. */
const documentLoginOf = (login, entry) => {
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
					checkedAt: new Date(windowsCheckedAt ?? 0).toISOString(),
				}))
		: [];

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
		windows,
		balance: isObject(entry?.balance) ? entry.balance : null,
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

	const agentDirs =
		options.agentDirs !== undefined && options.agentDirs.length > 0
			? options.agentDirs
			: [env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")];

	const stateDir = options.stateDir ?? stateDirOf(env);
	const { authByName, baseUrlsByProvider, registeredProviders } = folderKnowledge(agentDirs);

	const context = {
		now,
		env,
		authByName,
		baseUrlsByProvider,
		registeredProviders,
		fetchJson: fetchJsonOf(options.fetchImpl ?? fetch, options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, now),
		runProgram,
	};

	const discovered = [];

	for (const provider of PROVIDERS) {
		for (const raw of await provider.findLogins(context)) {
			discovered.push({ provider, id: raw.id, raw });
		}
	}

	return { context, discovered, stateDir, now, startedAt: baseNow ?? realStart };
};

/**
 * Answer for the asked-for logins (all of them by default): the saved numbers at once,
 * checking each asked-for login whose numbers are more than a minute old, or every one
 * when `refresh` asks for a check now. `wait` (the default) waits for those checks to
 * land; without it this returns the saved answer while the checks run on in this process
 * — for a caller that stays alive, like the Chain extension; a one-shot caller that
 * exits spawns its own background check instead (see bin/pi-chains-usage.mjs). Names in
 * `logins` match a login's id, its provider, or any pi login name sharing it.
 *
 * @param {{ logins?: Array<string>, wait?: boolean, refresh?: boolean, startChecks?: boolean, agentDirs?: Array<string>, stateDir?: string, env?: Record<string, string | undefined>, now?: number, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ schema: string, checkedAt: string, logins: Array<{ id: string, provider: string, piLogins: Array<string>, plan: string | null, accountName: string | null, watchWindowId: string, windows: Array<{ id: string, percentUsed: number, resetsAt: string | null, checkedAt: string }>, balance: Record<string, unknown> | null, check: { state: string, checkedAt?: string, reason?: string } }> }>} the pi-chains-usage/1 document
 */
export const getUsage = async (options = {}) => {
	const wait = options.wait ?? true;
	const refresh = options.refresh ?? false;
	const { context, discovered, stateDir, now, startedAt } = await discover(options);
	const asked = options.logins ?? [];

	const selected =
		asked.length === 0
			? discovered
			: discovered.filter(
					(login) =>
						asked.includes(login.id) || asked.includes(login.provider.id) || login.raw.piLogins.some((name) => asked.includes(name)),
				);

	const before = readSavedState(stateDir);
	const due = selected.filter((login) => needsCheck(savedEntryOf(before, login.id), now(), refresh));

	if ((options.startChecks ?? true) && due.length > 0) {
		mkdirSync(stateDir, { recursive: true });

		await Promise.all(
			due.map((login) =>
				checkLogin(login, context, stateDir, wait, refresh, finiteNumber(savedEntryOf(before, login.id)?.lastCheckedAt)),
			),
		);
	}

	const after = readSavedState(stateDir);

	return {
		schema: SCHEMA,
		checkedAt: new Date(startedAt).toISOString(),
		logins: selected.map((login) => documentLoginOf(login, savedEntryOf(after, login.id))),
	};
};

/**
 * Every login the reader can find in the given pi folders, as its id, provider and pi login
 * names, without checking anything: for a caller that takes login names (the command) to
 * refuse a name none of them answers to.
 *
 * @param {{ agentDirs?: Array<string>, env?: Record<string, string | undefined>, now?: number }} [options]
 * @returns {Promise<Array<{ id: string, provider: string, piLogins: Array<string> }>>}
 */
export const findKnownLogins = async (options = {}) => {
	const { discovered } = await discover(options);

	return discovered.map((login) => ({ id: login.id, provider: login.provider.id, piLogins: login.raw.piLogins }));
};
