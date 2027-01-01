/**
 * The shared marks file: `${XDG_STATE_HOME:-~/.local/state}/pi-chains/accounts.json`, one file for
 * every pi session on the Mac, whatever its agent folder. It is a JSON object whose "accounts"
 * holds each used-up provider, when it resets and when it was last tried,
 * { "accounts": { "codex-a": { "resetsAt": "...", "triedAt": "..." } } }, whose "planned" holds
 * each account past its watched window's threshold, when that window resets and the reading
 * that marked it, { "planned": { "codex-a": { "resetsAt": "...", "utilization": 95 } } } (a weekly
 * mark also names its window, { "windowId": "weekly" }; a five-hour mark carries none and reads
 * as the five-hour window it is), whose "unavailable"
 * holds each login and model its provider refused as does-not-exist or lack-access, with when
 * the seat was last tried, { "unavailable": { "test/alpha": { "triedAt": "..." } } }, and whose
 * "seatTurns" counts the sessions that have started on a seat. A mark with no triedAt was
 * written before triedAt existed, and counts as tried long ago. A write replaces the file in one
 * move, so another session never reads half of it, and keeps any other fields in it. Every change
 * goes through the one locked update below (take the lock beside the file, read it, apply the
 * change, write only when the content differs, release the lock), so open sessions cannot lose
 * each other's marks by writing at the same moment, and a change that changes nothing does not
 * rewrite the file.
 *
 * A mark is per account, not per model (GLOSSARY.md, `Account`): models on one account share
 * its limit. The exceptions are OpenCode Go and Token Harbor logins, which each have two limits:
 * OpenCode Go's paid Go limit and the free-model limit, whose models' ids end in "-free", and
 * Token Harbor's Pass allowance and the free allowance for models whose ids end in ":free".
 * A free model's used-up mark and retry are kept under "<account>:free", and the paid meter's
 * planned marks never reach it, so a paid-limit mark leaves the free models available and a
 * free-limit mark leaves the paid ones. Which limit a model draws on is usage-limits' to say
 * (lib/chain/usage-limits.ts); this part only stores the mark under the key it is given. When a
 * request fails because the account has run out, seat choice marks that account used up here,
 * with the reset time the provider's message gives or twenty minutes when it gives none
 * (pi-chains-c9r: a Codex seat answered again 20 minutes after its mark). The mark also
 * carries whether that time was given or guessed ("resetSource") and why the login was
 * refused ("reason": window, credits or spending_cap), when the refusal described them;
 * a mark without them reads as a given time, and an older pi-chains ignores them. An
 * expired mark no longer holds its login back, but it stays in the file until a request
 * answers on that login, so a planned mark — the refusal's own windows, an earlier
 * answer's, or the usage reader's saved reading, whenever written — cannot hold the login
 * back past the time the refusal gave (pi-chains-okq.28.5).
 *
 * A mark also records when the account was last tried. A used-up account whose mark is at least
 * RETRY_AFTER old is due a retry: the first request that reaches it claims the retry by writing
 * its triedAt to now before the request goes out, so other sessions skip it for RETRY_AFTER. A
 * request that answers removes the mark. One that runs out again marks the account afresh. So a
 * plan upgrade or an early reset is noticed within RETRY_AFTER, with no step from the person.
 *
 * A seat whose provider refuses its model as does-not-exist or lack-access is marked unavailable
 * here, in this file's own "unavailable" map beside the used-up marks and with the time the seat
 * was last tried. Fifteen minutes after the seat was last tried it comes back through the same
 * retry shape a used-up account uses: the first request that reaches it writes its try time to
 * this file before the request goes out, claiming the probe, so every other session keeps
 * skipping the seat while the claim stands; a successful probe removes the mark and later
 * sessions use the seat again, and a failed probe leaves the seat marked with the claimed try
 * time, due again fifteen minutes after that try. Restarting pi does not clear a mark, and
 * editing the Chains file does not clear one either.
 *
 * Beside the file, this part captures a session's mode, id and selected model
 * from a live ctx as plain values (CapturedContext and the helpers below it), for work that
 * runs after that ctx has gone stale — a late usage reading, a timer firing — so it still
 * names its session and never throws.
 */
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { acquireFileLock, errorMessage, isObject, readJsonObject, writeFileInOneMove } from "../files.mjs";
import type { JsonObject } from "../files.mjs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { reportOnce } from "./reporting.js";
import type { ResetSource, UsageLimitReason } from "./usage-limits.js";

/**
 * When an account's usage comes back, and when a session last tried it, in epoch
 * milliseconds, and whether the reset time was given by the provider or guessed and why
 * the login was refused, when the mark carries them. A mark written before those fields
 * existed carries neither and reads as a given time, as it did when it was written.
 */
export type Mark = { resetsAt: number; triedAt?: number; resetSource?: ResetSource; reason?: UsageLimitReason };

/** One used-up mark as the shared file stores it, with the times as ISO strings. */
type StoredMark = { resetsAt: string; triedAt: string; resetSource?: ResetSource; reason?: UsageLimitReason };

export type Marks = Record<string, Mark>;

/** An account past its watched window's move threshold: when the window resets, the reading in percent that marked it, and "weekly" where the weekly window marked it (absent on a five-hour mark — including one written before the field existed — which reads as the five-hour window). */
export type PlannedMark = { resetsAt: number; utilization?: number; windowId?: string };

/** When a seat its provider refused was last tried, in epoch milliseconds. An unavailable mark carries no reset time, because the provider names none. */
export type UnavailableMark = { triedAt?: number };

export type UnavailableMarks = Record<string, UnavailableMark>;

export type PlannedMarks = Record<string, PlannedMark>;

/** The shared accounts file: the used-up marks, the planned marks, the unavailable marks and the seat turns, plus any fields a later version keeps. */
export type SharedFile = JsonObject;

/** A retry a session claimed: its account, and the triedAt it wrote to the shared file. seatKey is set when the claim also covers a marked seat's probe, naming that seat by login and model. */
export type Claim = { account: string; triedAt: number; seatKey?: string };

/**
 * The mode and session id read from a handler's ctx while it is still live, held as plain values
 * because the ctx may be stale by the time they are used: a usage reading applied when its fetch
 * arrives, after the session was disposed, when any use of that ctx throws. These never throw,
 * so a late reading may still write its planned mark — it belongs to the account, not the session.
 */
export type CapturedContext = { mode: ExtensionContext["mode"] | undefined; session: string | null };

/** The session a log line names, when the context names one. */
export const sessionIdOf = (ctx: ExtensionContext): string | null => {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return null;
	}
};

/** The model a handler's ctx names, or undefined when none is selected or the ctx has gone stale. */
export const selectedModelOf = (ctx: ExtensionContext): ExtensionContext["model"] => {
	try {
		return ctx.model;
	} catch {
		return undefined;
	}
};

/**
 * The mode a handler's ctx names, read while it is live: once pi has disposed the session the
 * same access throws its stale-ctx error, so anything that runs after that (a late usage
 * reading) must hold this plain value instead of the ctx.
 */
export const modeOf = (ctx: ExtensionContext): ExtensionContext["mode"] | undefined => {
	try {
		return ctx.mode;
	} catch {
		return undefined;
	}
};

/** The mode and session id a handler's ctx names, read while it is live, as plain values that stay readable after the ctx goes stale. */
export const capturedOf = (ctx: ExtensionContext): CapturedContext => ({ mode: modeOf(ctx), session: sessionIdOf(ctx) });

/** The key a pane's per-session state is filed under: its session id, or none. */
export const sessionKeyOf = (ctx: ExtensionContext): string => sessionIdOf(ctx) ?? "";

/**
 * How long a used-up account is skipped after it was last tried. Fifteen minutes: a plan upgrade or an
 * early reset is noticed within that time, and a trial that runs out again waits as long before the next.
 * Not a setting: the Human chose the number.
 */
export const RETRY_AFTER = 15 * 60 * 1000;

/** The Mac's used-up account marks: one file for every pi session, whatever its agent folder. */
export const accountsPath = (): string =>
	join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pi-chains", "accounts.json");

/** Read the accounts file's unparsed contents, so a write keeps any other fields in it. */
export const readAccountsFile = (mode?: ExtensionContext["mode"]): SharedFile => {
	const read = readJsonObject(accountsPath());

	if (!("problem" in read)) {return read.file;}

	reportOnce(`chains: ${read.problem}; treating every account as having usage`, mode);

	return {};
};

/**
 * One account's mark from the file, or undefined when the value is not a readable reset time. A mark
 * whose triedAt is missing or unreadable has no triedAt, so it counts as tried long ago.
 */
const readMark = (value: unknown): Mark | undefined => {
	if (!isObject(value) || typeof value.resetsAt !== "string") {return undefined;}

	const resetsAt = Date.parse(value.resetsAt);

	if (!Number.isFinite(resetsAt)) {return undefined;}

	const triedAt = typeof value.triedAt === "string" ? Date.parse(value.triedAt) : Number.NaN;
	const mark: Mark = { resetsAt, triedAt: Number.isFinite(triedAt) ? triedAt : undefined };

	if (value.resetSource === "given" || value.resetSource === "guessed") {mark.resetSource = value.resetSource;}

	if (value.reason === "window" || value.reason === "credits" || value.reason === "spending_cap") {mark.reason = value.reason;}

	return mark;
};

export const marksOf = (file: SharedFile) => {
	const marks: Marks = {};

	if (isObject(file.accounts)) {
		for (const [account, value] of Object.entries(file.accounts)) {
			const mark = readMark(value);

			if (mark !== undefined) {marks[account] = mark;}
		}
	}

	return marks;
};

export const isUsedUp = (marks: Marks, account: string, now: number): boolean =>
	marks[account] !== undefined && marks[account].resetsAt > now;

/** One account's planned mark from the file, or undefined when the value is not a readable reset time. */
const readPlannedMark = (value: unknown): PlannedMark | undefined => {
	if (!isObject(value) || typeof value.resetsAt !== "string") {return undefined;}

	const resetsAt = Date.parse(value.resetsAt);

	if (!Number.isFinite(resetsAt)) {return undefined;}

	const utilization = typeof value.utilization === "number" && Number.isFinite(value.utilization) ? value.utilization : undefined;
	const windowId = value.windowId === "five_hour" || value.windowId === "weekly" ? value.windowId : undefined;
	const mark: PlannedMark = { resetsAt };

	if (utilization !== undefined) {mark.utilization = utilization;}

	if (windowId !== undefined) {mark.windowId = windowId;}

	return mark;
};

export const plannedMarksOf = (file: SharedFile) => {
	const planned: PlannedMarks = {};

	if (isObject(file.planned)) {
		for (const [account, value] of Object.entries(file.planned)) {
			const mark = readPlannedMark(value);

			if (mark !== undefined) {planned[account] = mark;}
		}
	}

	return planned;
};

/** One seat's unavailable mark from the file, or undefined when the value is not a readable mark. A mark whose triedAt is missing or unreadable has no triedAt, so it counts as tried long ago. */
const readUnavailableMark = (value: unknown): UnavailableMark | undefined => {
	if (!isObject(value)) {return undefined;}

	const triedAt = typeof value.triedAt === "string" ? Date.parse(value.triedAt) : Number.NaN;

	return Number.isFinite(triedAt) ? { triedAt } : {};
};

export const unavailableMarksOf = (file: SharedFile) => {
	const unavailable: UnavailableMarks = {};

	if (isObject(file.unavailable)) {
		for (const [key, value] of Object.entries(file.unavailable)) {
			const mark = readUnavailableMark(value);

			if (mark !== undefined) {unavailable[key] = mark;}
		}
	}

	return unavailable;
};

/** The watched window a planned mark came from, in the words a planned-move note and a held-back line use: "weekly" where the mark names the weekly window, otherwise the five-hour one (the absent field's meaning). The one place that choice is worded, so the note and the line cannot disagree. */
export const plannedWindowLabelOf = (windowId: string | undefined): string => (windowId === "weekly" ? "weekly" : "five-hour");

/** Whether an account carries a planned mark whose watched window has not yet reset. */
export const isPlanned = (planned: PlannedMarks, account: string, now: number): boolean =>
	planned[account] !== undefined && planned[account].resetsAt > now;

/** Whether a mark was last tried at least RETRY_AFTER ago, or carries no readable try time and so counts as tried long ago. */
export const isTriedLongAgo = (triedAt: number | undefined, now: number): boolean => triedAt === undefined || now - triedAt >= RETRY_AFTER;

/** Whether a used-up account is due a retry: it has not been tried in the last RETRY_AFTER. */
export const isDue = (marks: Marks, account: string, now: number): boolean => {
	const mark = marks[account];

	if (mark === undefined || mark.resetsAt <= now) {return false;}

	return isTriedLongAgo(mark.triedAt, now);
};

/** Whether a request may go to an account now: it has usage, or it is used up but due a retry. */
export const isAvailable = (marks: Marks, account: string, now: number): boolean =>
	!isUsedUp(marks, account, now) || isDue(marks, account, now);

/** How long a writer waits for the shared file's lock before writing its change without it, so a held lock never holds a request back for long. */
const SHARED_FILE_LOCK_WAIT_MS = 2000;

/** How old the shared file's lock must be before a writer takes it as left by a dead process. */
const SHARED_FILE_LOCK_STALE_MS = 10_000;

/**
 * Change the shared file in turn: take the lock in the folder beside it (waiting at most
 * SHARED_FILE_LOCK_WAIT_MS, and taking over a lock older than SHARED_FILE_LOCK_STALE_MS),
 * read the file, apply the change to that reading, write the result in one move only when
 * its content differs from the reading, and release the lock. When the lock is not had in
 * time, or cannot be made, the change is still applied to a fresh reading and written
 * without it, and the other holder's lock is left alone. The folder holding the file is
 * made first, so the lock can be taken on a Mac whose pi-chains folder does not exist yet.
 * The result apply returns is this function's result; a write that fails throws after the
 * lock is released, so each caller reports it as it did when it wrote the file itself.
 */
const updateSharedFile = <Result>(apply: (file: SharedFile) => { file: SharedFile; result: Result }, mode?: ExtensionContext["mode"]): Result => {
	const path = accountsPath();
	const lockPath = `${path}.lock`;

	// A folder or lock that cannot be made leaves the change to the unlocked path below, where a
	// write that truly cannot be made fails as it did before, and a change needing no write keeps
	// its old quiet answer instead of failing on the lock alone.
	let locked: boolean;

	try {
		mkdirSync(dirname(path), { recursive: true });
		locked = acquireFileLock(lockPath, SHARED_FILE_LOCK_WAIT_MS, SHARED_FILE_LOCK_STALE_MS);
	} catch {
		locked = false;
	}

	try {
		const file = readAccountsFile(mode);
		const before = JSON.stringify(file);
		const { file: next, result } = apply(file);

		if (JSON.stringify(next) !== before) {
			writeFileInOneMove(path, `${JSON.stringify(next, null, 2)}\n`);
		}

		return result;
	} finally {
		if (locked) {rmSync(lockPath, { recursive: true, force: true });}
	}
};

/**
 * Mark one account used up until one refusal description's reset time, keeping the other
 * accounts and fields and dropping only marks it cannot read. An expired mark stays in
 * the file until a request answers on its login, whether or not a planned mark stands
 * for it at this moment, so that login is still tried at the time its refusal gave even
 * when a full reading arrives afterwards. The request that ran out was a try, so
 * the mark's triedAt is now and the next retry waits RETRY_AFTER. Whether the time was
 * given or guessed and why the login was refused ride on the mark when the description
 * carries them, so another pane words the held-back login the same way; an older
 * pi-chains ignores those fields.
 */
export const markUsedUp = (account: string, refusal: { resetsAt: number; resetSource?: ResetSource; reason?: UsageLimitReason }, mode?: ExtensionContext["mode"]): void => {
	updateSharedFile((file) => {
		const accounts = isObject(file.accounts) ? { ...file.accounts } : {};
		const now = Date.now();

		for (const [key, value] of Object.entries(accounts)) {
			const mark = readMark(value);

			if (mark === undefined) {delete accounts[key];}
		}

		const stored: StoredMark = {
			resetsAt: new Date(refusal.resetsAt).toISOString(),
			triedAt: new Date(now).toISOString(),
		};

		if (refusal.resetSource !== undefined) {stored.resetSource = refusal.resetSource;}

		if (refusal.reason !== undefined) {stored.reason = refusal.reason;}

		accounts[account] = stored;

		return { file: { ...file, accounts }, result: undefined };
	}, mode);
};

/**
 * Mark one seat unavailable, keeping the other marks and fields. A seat with no mark, or with a
 * mark carrying no readable try time, gets the time its refusal settled as its triedAt: that
 * request was a try. A seat already marked with a try time keeps that triedAt, because a probe
 * claim wrote that time before the probe request went out, and a probe that fails with the same
 * refusal wording must leave the claimed try time standing: the seat is due again RETRY_AFTER
 * after the claim, not after its settlement.
 */
export const markUnavailable = (key: string, mode?: ExtensionContext["mode"]): void => {
	updateSharedFile((file) => {
		const unavailable = isObject(file.unavailable) ? { ...file.unavailable } : {};
		const existing = readUnavailableMark(unavailable[key]);

		unavailable[key] = { triedAt: new Date(existing?.triedAt ?? Date.now()).toISOString() };

		return { file: { ...file, unavailable }, result: undefined };
	}, mode);
};

/** Remove one account's mark, keeping the other accounts and fields: a request that answered proves usage. */
export const clearMark = (account: string, mode?: ExtensionContext["mode"]): boolean =>
	updateSharedFile((file) => {
		if (!isObject(file.accounts) || file.accounts[account] === undefined) {return { file, result: false };}

		const accounts = { ...file.accounts };
		delete accounts[account];

		return { file: { ...file, accounts }, result: true };
	}, mode);

/** Remove one seat's unavailable mark, keeping the other marks and fields: a request that answered proves the model is usable again. Returns whether a mark was removed, so the caller logs the clearing once. */
export const clearUnavailableMark = (key: string, mode?: ExtensionContext["mode"]): boolean =>
	updateSharedFile((file) => {
		if (!isObject(file.unavailable) || file.unavailable[key] === undefined) {return { file, result: false };}

		const unavailable = { ...file.unavailable };
		delete unavailable[key];

		return { file: { ...file, unavailable }, result: true };
	}, mode);

/**
 * Write one account's planned mark, keeping the other accounts, fields and planned marks and dropping
 * planned marks whose reset time has passed. Returns whether the account had no live planned mark
 * already, so the caller logs a mark being set once, not on every reading past the threshold.
 */
export const setPlannedMark = (account: string, resetsAt: number, utilization: number, mode?: ExtensionContext["mode"], windowId?: string): boolean =>
	updateSharedFile((file) => {
		const planned = isObject(file.planned) ? { ...file.planned } : {};
		const now = Date.now();

		const existing = readPlannedMark(planned[account]);
		const wasPlanned = existing !== undefined && existing.resetsAt > now;

		for (const [key, value] of Object.entries(planned)) {
			const mark = readPlannedMark(value);

			if (mark === undefined || mark.resetsAt <= now) {delete planned[key];}
		}

		// Only a weekly mark names its window: the five-hour window is the default every reader of
		// the file already assumes, so a five-hour mark keeps the shape it always had.
		planned[account] =
			windowId === "weekly"
				? { resetsAt: new Date(resetsAt).toISOString(), utilization, windowId }
				: { resetsAt: new Date(resetsAt).toISOString(), utilization };

		return { file: { ...file, planned }, result: !wasPlanned };
	}, mode);

/**
 * Remove one account's planned mark, keeping everything else. Returns whether a live planned mark was
 * there to clear, so the caller logs a clearing once. A mark whose reset time has passed is already
 * cleared in effect — the router logs and drops it when it first finds it expired, before any
 * reading from that account can arrive — so this removes its entry without a line of its own.
 */
export const clearPlannedMark = (account: string, mode?: ExtensionContext["mode"]): boolean =>
	updateSharedFile((file) => {
		if (!isObject(file.planned) || file.planned[account] === undefined) {return { file, result: false };}

		const wasPlanned = isPlanned(plannedMarksOf(file), account, Date.now());
		const planned = { ...file.planned };
		delete planned[account];

		return { file: { ...file, planned }, result: wasPlanned };
	}, mode);

/**
 * Remove the planned marks whose reset time has passed, among the accounts named, keeping everything
 * else. Returns each expired mark with its account, so the caller writes one planned_mark_cleared
 * routing line per mark. The entries leave the shared file here, so no later session finds them
 * again and logs a second line for the same expiry.
 */
export const clearExpiredPlannedMarks = (
	accounts: ReadonlySet<string>,
	mode?: ExtensionContext["mode"],
): Array<{ account: string; mark: PlannedMark }> =>
	updateSharedFile((file) => {
		if (!isObject(file.planned)) {return { file, result: [] };}

		const now = Date.now();
		const planned = { ...file.planned };
		const expired: Array<{ account: string; mark: PlannedMark }> = [];

		for (const account of accounts) {
			const mark = readPlannedMark(planned[account]);

			if (mark !== undefined && mark.resetsAt <= now) {
				expired.push({ account, mark });
				delete planned[account];
			}
		}

		if (expired.length === 0) {return { file, result: expired };}

		return { file: { ...file, planned }, result: expired };
	}, mode);

/**
 * Claim a retry of a due account: its mark's triedAt becomes now, so the sessions that read the file
 * next skip the account for RETRY_AFTER. A write that fails is reported and the request still goes,
 * which costs one extra trial and never a session's work: the same trade takeTurn makes.
 */
export const claimRetry = (account: string, now: number, mode?: ExtensionContext["mode"]): Claim | undefined => {
	try {
		return updateSharedFile((file) => {
			const accounts = isObject(file.accounts) ? file.accounts : {};
			const mark = accounts[account];

			if (!isObject(mark)) {return { file, result: undefined };}

			return {
				file: { ...file, accounts: { ...accounts, [account]: { ...mark, triedAt: new Date(now).toISOString() } } },
				result: { account, triedAt: now },
			};
		}, mode);
	} catch (error) {
		reportOnce(`chains: cannot claim a retry of ${account} in ${accountsPath()}: ${errorMessage(error)}`, mode);

		return undefined;
	}
};

/**
 * Claim a due probe of a marked seat: its mark's triedAt becomes now before the request goes out, so
 * the sessions that read the file next skip the seat for RETRY_AFTER, and a failed probe leaves the
 * claimed try time standing. Returns whether the claim was written. A write that fails is reported
 * and the request still goes, as for a claimed retry. */
export const claimUnavailableRetry = (key: string, now: number, mode?: ExtensionContext["mode"]): boolean => {
	try {
		return updateSharedFile((file) => {
			const unavailable = isObject(file.unavailable) ? file.unavailable : {};
			const mark = unavailable[key];

			if (!isObject(mark)) {return { file, result: false };}

			return {
				file: { ...file, unavailable: { ...unavailable, [key]: { ...mark, triedAt: new Date(now).toISOString() } } },
				result: true,
			};
		}, mode);
	} catch (error) {
		reportOnce(`chains: cannot claim a probe of ${key} in ${accountsPath()}: ${errorMessage(error)}`, mode);

		return false;
	}
};

/** A turn, or a count of turns, as the shared file and the branch store it: a whole number from zero. */
export const readTurn = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

/**
 * The Mac's count of sessions that started on a seat, and this session's turn at them. The
 * count lives in the shared file so sessions in different processes take turns; a session's
 * turn is the count's value before its own, and two seats give alternate turns. The locked
 * update hands each session the next turn in turn; a write that fails, or one made without
 * the lock after waiting in vain for it, can still leave two sessions on the same turn,
 * which costs a turn's evenness and never a session's work.
 */
export const takeTurn = (mode?: ExtensionContext["mode"]): number => {
	// Captured as the change runs, so a failed write still returns the turn read under the lock;
	// a completed update's result is that same turn.
	let turns = 0;

	try {
		turns = updateSharedFile((file) => {
			turns = readTurn(file.seatTurns) ?? 0;

			return { file: { ...file, seatTurns: turns + 1 }, result: turns };
		}, mode);
	} catch (error) {
		reportOnce(`chains: cannot write the seat turns to ${accountsPath()}: ${errorMessage(error)}`, mode);
	}

	return turns;
};

/**
 * The seat turn the next session to reach a seat group would take, read from the shared file
 * without taking it: the preview a fresh pane shows is the choice the router will make when
 * the request goes out, and taking the turn early would spend it on a pane that may never
 * send the request — the router still takes its own turn, and stores it on the branch, when
 * it routes. A session that starts between this peek and that route takes the intervening
 * turn instead, so the preview can name the other seat; the text corrects itself when the
 * router sends the request, to the seat it chose.
 */
export const peekSeatTurn = (mode: ExtensionContext["mode"] | undefined): number => readTurn(readAccountsFile(mode).seatTurns) ?? 0;
