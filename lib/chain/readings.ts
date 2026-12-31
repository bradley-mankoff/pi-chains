/**
 * Usage readings: how much of one login's windows is spent, and when each window resets,
 * taken from the usage reader (lib/usage/reader.mjs), which this extension calls as a
 * module in its own process. The reader is the one source of usage numbers: it is the only
 * part of pi-chains that asks a provider for usage or runs a maker's own usage program,
 * and this part holds no usage service's address and reads no other program's saved file.
 *
 * An account can also carry a planned mark, which means its watched window (its five-hour
 * window for most logins, its week for a weekly-watched one) is nearly spent rather than
 * spent. Every Claude answer reports that window through pi's
 * after_provider_response event, and a Codex answer over HTTP does too: Claude through
 * pi-claude-bridge's anthropic-ratelimit-unified headers (5h-utilization as a fraction,
 * 5h-reset), Codex through its x-codex primary and secondary headers, where the 5-hour
 * window is the one whose length is 300 minutes, never the one in a named position. A Codex
 * refusal event carries those same headers beside its error instead of in a response;
 * codexWindowsOf reads either set, so a refusal's full windows are read the same way. A Codex
 * answer over pi's normal connection reports no HTTP response at all; beside the answer it
 * sends a codex.rate_limits stream event (the shape OpenAI's published client reads in
 * codex-rs/codex-api), and codexRateLimitsHeadersOf turns its windows into those same
 * headers, so its readings go through the one path below exactly as an HTTP answer's do:
 * they are handed to the usage reader and saved there, a window is known by its length,
 * and the five-hour reading is applied to the planned mark as the reader's saved reading
 * for the account then confirms it.
 *
 * An answer whose login's provider part declares that its answers carry no usage numbers
 * this part can read — OpenCode Go, Muse Code, Gemini, Token Harbor and OpenRouter today,
 * any stand-in or future provider part tomorrow — starts one background ask of the
 * reader for that account, on a successful answer only. The reader's answer names the pi
 * logins behind each of its logins, so this part finds an account's login by its pi login
 * name (or, where a part declares the API its models speak and a folder names the login
 * otherwise, by that API) and reads the declaration from there: no table in this part
 * turns an account, API or base URL into a reader login or into whether the reader
 * checks it (pi-chains-okq.24.14). What stays here is only what this part reads from
 * answers themselves, Claude's and Codex's header and event shapes above.
 * The ask runs beside the answer: pi awaits this event before the answer streams, and awaiting a check would delay every
 * answer by a provider round trip, hang the turn outright if the provider stalled, and
 * hold Escape up. So the handler returns at once, the reader checks in this process under
 * its own timing rules and locks, and the reading is applied and the footer status
 * redrawn when the ask settles. Session shutdown stops the reader's open checks
 * (abortOpenUsageChecks, re-exported below), so a finished session is never held open by
 * one, and a reading that arrives after its session was disposed never crashes the process:
 * only plain captured values (mode, session id, the publisher) are held past the handler.
 *
 * Before choosing where a request goes, this part also reads the reader's saved answer
 * (applySavedReaderReadings, called at session start, on a model switch, at a new message,
 * at a settle, in the router and once a minute from a pane with a screen, idle or busy, so
 * its footer never shows a number more than about a minute old): that ask never waits for a
 * check — it applies the numbers the reader has already saved, from an earlier check or an
 * earlier answer in any session,
 * and beside the work it starts a due check for a login whose part declares `checkOnAsk`
 * (its answers may never reach this part: Muse Code and Gemini today) and for a login held
 * back by a planned mark — already standing, or set by the saved number this very ask applies — so a
 * session with no screen learns Muse Code's usage during its first answer instead of at
 * its settle, when shutdown would stop the check before it saved anything, and a held login
 * can be let back by the later good check that reads lower. When such a check lands, its
 * reading is applied and the footer status redrawn then, not at the next message. A
 * watched-window number at or above its threshold sets the
 * account's planned mark however old it is, until its window resets (the mark's own reset
 * time) or a later good reading below the threshold clears it; an old low number — one
 * checked more than a minute ago, when the reader would check again — clears nothing and
 * starts nothing. A reading never replaces one already applied here with a newer check
 * time than its own, so an answer's fresh numbers are not overwritten by an earlier check
 * whose save landed after them.
 *
 * A watched-window reading is handed on, through the callback its caller passes in, to early
 * moves (lib/chain/early-moves.ts), which sets or clears the account's planned mark from it
 * against its threshold; this part records the reading itself and publishes nothing, and
 * every caller of the callback path republishes the footer's usage status afterwards.
 * The unwatched window never writes a planned mark in this part: a weekly number on a
 * five-hour login and a five-hour number on a weekly login are footer numbers only, and a
 * monthly one is never watched.
 */
import { CLAUDE_APIS, CODEX_API, defaultMoveAtPercent } from "../chains-rules.mjs";
import { isObject } from "../files.mjs";
import { getUsage, saveAnswerReadings } from "../usage/reader.mjs";
import type { DocumentLogin, UsageDocument } from "../usage/reader.mjs";
import type { JsonObject } from "../files.mjs";
import type { CapturedContext } from "./shared-file.js";
import { epochMsOf, headersByLowerCaseName } from "./usage-limits.js";
import type { TokenHarborAllowance } from "./usage-limits.js";
import type { ServiceTier } from "./routing-log.js";

/** Stop the usage reader's open checks in this process: re-exported so the extension's shutdown wiring names the readings part, as it did for its own fetches before the reader. */
export { abortOpenUsageChecks } from "../usage/reader.mjs";

/** Each account's move threshold in percent, from the Chains file's reserved "accounts" key: accounts it does not name keep their provider's default. */
export type MoveThresholds = Record<string, number>;

/** Who one reading is attributed to: the role it was routed for (or "hand-picked"), its account and its model. */
export type ReadingAttribution = { role: string; account: string; model: string };

/** The routed request one provider answer came from, as far as its readings need: the attribution, plus the API, provider and base URL that decide where its readings come from. */
export type RoutedAnswer = ReadingAttribution & { api: string; provider: string; baseUrl: string };

/** The request the router last sent, as far as its answer's readings and tier need: the attribution, the API and base URL, and the tier it goes out at, if any. */
export type RoutedRequest = RoutedAnswer & { serviceTier: ServiceTier | undefined };

/** The request the router last sent, kept where the response handler can attribute a reading to it. */
export type LastRoutedHolder = { current: RoutedRequest | undefined };

/**
 * One usage window's reading: how much of the window is spent, in percent, when it resets and
 * when that number was obtained (`checkedAt`: an answer's time where it came with an answer, a
 * check's time where the reader checked it, kept with the number when a later check fails).
 * `givenResetsAt` is the reset time the provider actually gave (null where it gave none), for
 * saving the reading beside a check's: `resetsAt` alone cannot say so, because where the
 * provider gives none it stands one window out for the footer and the planned move, an
 * invented time that must never be saved as the provider's own. The footer shows a reading's
 * age past three minutes from `checkedAt` (lib/chain/footer.ts), so every reading carries it.
 */
export type WindowReading = { percent: number; resetsAt: number; givenResetsAt: number | null; checkedAt: number };

/**
 * One watched-window reading: a window reading plus `threshold`, the planned-move percent it
 * is judged against, and `windowId`, the window it came from (`five_hour` or `weekly`, as the
 * login's provider part declares). Only the watched window's reading writes a planned mark.
 */
export type WatchedReading = WindowReading & { threshold: number; windowId: string };

/**
 * One weekly (7-day) reading: a window reading read so the footer status can show whichever
 * window is more used. It carries a move `threshold` only where the login's provider part
 * declares the weekly window the watched one, and only then does it write a planned mark.
 */
export type WeeklyReading = WindowReading & { threshold?: number };

/** Both windows one provider answer (or usage check) reports, each read on its own so either can be absent without losing the other. */
export type AnswerReadings = { fiveHour: WatchedReading | undefined; weekly: WeeklyReading | undefined };

/** ANSI escapes for the status text: a fg color by band, gray for unknown, and the reset that ends either. Orange has no standard ANSI code, so it takes the 256-color palette's. */
export const ANSI_RESET = "\u001b[0m";
export const ANSI_GREEN = "\u001b[32m";
export const ANSI_ORANGE = "\u001b[38;5;208m";
export const ANSI_RED = "\u001b[31m";
export const ANSI_GRAY = "\u001b[90m";


/** The reported length of the 5-hour window, in minutes, by which Codex names it. */
const FIVE_HOUR_WINDOW_MINUTES = 300;

/** How far ahead a 5-hour reading without a readable reset time puts the reset: one window from the reading. */
const FIVE_HOUR_MS = FIVE_HOUR_WINDOW_MINUTES * 60 * 1000;

/** The reported length of the 7-day (weekly) window, in minutes, by which Codex names it. */
const WEEKLY_WINDOW_MINUTES = 10_080;

/** How far ahead a weekly reading without a readable reset time puts the reset: one window from the reading. */
const WEEK_MS = WEEKLY_WINDOW_MINUTES * 60 * 1000;

/** One header's number, by its lower-cased name: header names arrive in any case. */
const headerNumber = (headers: Record<string, string>, name: string): number | undefined => {
	const value = headers[name];

	if (value === undefined) {return undefined;}

	const number = Number(value);

	return Number.isFinite(number) ? number : undefined;
};

/**
 * The reset time a value names, where it names a readable one: epoch seconds (or epoch
 * milliseconds, or a date string). Undefined where it names none, so a caller that must
 * not invent a reset — a refusal's full windows — can tell the two apart.
 */
const resetNamedOf = (value: unknown): number | undefined => {
	const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;

	const epoch = epochMsOf(number);

	if (epoch !== undefined) {return epoch;}

	if (typeof value === "string") {
		const parsed = Date.parse(value);

		if (Number.isFinite(parsed)) {return parsed;}
	}

	return undefined;
};

/**
 * When a window resets, from the value a provider sends for it — a header, for Claude and
 * Codex, or a usage meter, for OpenCode Go: the time it names, else one window from the
 * reading (`windowMs`, the five-hour window by default, a week for a weekly reading).
 */
const resetOf = (value: unknown, now: number, windowMs: number = FIVE_HOUR_MS): number => resetNamedOf(value) ?? now + windowMs;

/**
 * A Claude unified utilization header as a percent spent: the share used the provider
 * sends, times 100 at every size — 1.02 is 102 percent used, a login past full, never
 * 1.02 percent. The fraction times 100 is rounded back to the decimal the provider
 * sent: in binary floating point 0.07 * 100 is 7.000000000000001, and saving that beside
 * a check's exact 7 would add a false history line at every such percent (and print the
 * error back).
 *
 * What was found when this stopped guessing past 1: no captured answer header in this
 * repo is a percent — every header its tests send is a fraction (0.42, 0.95 and the
 * like). The one percent-form utilization the repo holds is in the OAuth usage reply a
 * check reads (`tests/fixtures/claude-usage.json`: 61.0), a different source the Claude
 * provider part reads as a percent itself; it is not an answer header, so it decides
 * nothing here.
 */
const claudePercentOf = (utilization: number): number => Number((utilization * 100).toFixed(10));

/** One Codex window a header set reports, whichever slot carries it: how much of it is spent, in percent, when it resets where it names a reset time, and its length in minutes where it names one. */
export type CodexWindow = { percent: number; resetsAt: number | undefined; windowMinutes: number | undefined };

/**
 * The Codex windows a header set reports, in its primary and secondary slots, each read on
 * its own: the percent spent, the length and the reset the headers name. A window with no
 * readable percent is absent, as in an answer's readings. This is the one reading of
 * Codex's windows: an answer's headers over HTTP and a refusal event's headers (which the
 * event carries beside its error, in place of response headers) both turn into these
 * windows here, and a window is known by its length, never by its slot. A window naming no
 * readable reset carries no reset time: an answer's reading then puts the reset one window
 * out, as it always has, but a refusal's full windows are read only where the refusal
 * really names a reset, never at an invented one.
 */
export const codexWindowsOf = (rawHeaders: Record<string, string>): Array<CodexWindow> => {
	const headers = headersByLowerCaseName(rawHeaders);
	const windows: Array<CodexWindow> = [];

	for (const slot of ["primary", "secondary"]) {
		const percent = headerNumber(headers, `x-codex-${slot}-used-percent`);

		if (percent === undefined) {continue;}

		windows.push({ percent, resetsAt: resetNamedOf(headers[`x-codex-${slot}-reset-at`]), windowMinutes: headerNumber(headers, `x-codex-${slot}-window-minutes`) });
	}

	return windows;
};

/**
 * The metered limit a rate_limits event names, normalised as the published client
 * normalises a limit id (trimmed, lower-cased, hyphens as underscores): its
 * metered_limit_name where it names one, else its limit_name, else the default "codex".
 * Undefined where the first named value is not a string, so an event whose limit cannot
 * be read is not taken for the default one's.
 */
const meteredLimitOf = (data: JsonObject): string | undefined => {
	for (const field of ["metered_limit_name", "limit_name"]) {
		const value = data[field];

		if (value === undefined || value === null) {continue;}

		return typeof value === "string" ? value.trim().toLowerCase().replaceAll("-", "_") : undefined;
	}

	return "codex";
};

/**
 * The headers a Codex rate_limits stream event reports, turned into the x-codex primary and
 * secondary headers above so the event's windows are read exactly as an HTTP answer's are:
 * by length through codexWindowsOf, into the planned marks and the footer status. The
 * event's shape is the published client's
 * (openai/codex, codex-rs/codex-api/src/rate_limits.rs: a codex.rate_limits event whose
 * rate_limits names primary and secondary windows, each with used_percent, window_minutes
 * and reset_at in epoch seconds, and whose metered_limit_name or limit_name names the
 * limit the windows meter; tests/fixtures/codex-rate-limits.json says so). Only the
 * default `codex` limit's windows are the login's own usage, exactly as over HTTP only
 * the x-codex-* headers are: an event metering a separate limit (a codex_bengalfox
 * event, for one model) names no headers here, so it changes nothing. Each window
 * is read on its own: a window that is missing, or whose used_percent is not a finite
 * number, names no header, and a window_minutes or reset_at that is not a finite number
 * names none either, so codexWindowsOf leaves that window unclassified or unread as it does
 * for a header set that omits them. Undefined when the event is no rate_limits event or
 * carries no usable window, so an event beside an answer that pi-chains cannot read changes
 * nothing and breaks no answer. Nothing else of the event is kept: its plan type and
 * credits are no reading pi-chains uses.
 */
export const codexRateLimitsHeadersOf = (data: unknown): Record<string, string> | undefined => {
	if (!isObject(data) || data.type !== "codex.rate_limits") {return undefined;}

	if (meteredLimitOf(data) !== "codex") {return undefined;}

	const details = data.rate_limits;

	if (!isObject(details)) {return undefined;}

	const headers: Record<string, string> = {};

	for (const slot of ["primary", "secondary"]) {
		const window = details[slot];

		if (!isObject(window)) {continue;}

		const { used_percent: usedPercent, window_minutes: windowMinutes, reset_at: resetAt } = window;

		if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) {continue;}

		headers[`x-codex-${slot}-used-percent`] = String(usedPercent);

		if (typeof windowMinutes === "number" && Number.isFinite(windowMinutes)) {headers[`x-codex-${slot}-window-minutes`] = String(windowMinutes);}

		if (typeof resetAt === "number" && Number.isFinite(resetAt)) {headers[`x-codex-${slot}-reset-at`] = String(resetAt);}
	}

	return Object.keys(headers).length > 0 ? headers : undefined;
};

/**
 * Both window readings in one provider answer, each read on its own so either can be absent
 * without losing the other: the 5-hour reading, which carries the account's planned-move
 * threshold, and the weekly (7-day) reading, read only for the footer status's choice between
 * the two windows and never driving a planned move. The API decides which headers mean what
 * and which provider's default threshold the 5-hour reading carries, never the account's name
 * — the account's own entry under "accounts" overrides that default: Claude accounts speak a
 * Claude API (anthropic-messages, or claude-bridge through pi-claude-bridge) and report each
 * window's utilization as a fraction in its unified headers; Codex accounts speak the Codex
 * API and report each window as a percent with its length, the 5-hour window being the
 * 300-minute one and the weekly one the 10,080-minute one, in either slot, found by length
 * and never by slot alone. Another API reports neither window.
 */
const readingsFromAnswerHeaders = (
	api: string,
	account: string,
	moveThresholds: MoveThresholds,
	rawHeaders: Record<string, string>,
	now: number,
): AnswerReadings => {
	// The account's own threshold when "accounts" names it; each branch below falls back to its provider's default.
	const accountThreshold = moveThresholds[account];

	if (CLAUDE_APIS.has(api)) {
		const headers = headersByLowerCaseName(rawHeaders);
		const threshold = accountThreshold ?? defaultMoveAtPercent([api], []);
		const fiveHourUtilization = headerNumber(headers, "anthropic-ratelimit-unified-5h-utilization");
		const weeklyUtilization = headerNumber(headers, "anthropic-ratelimit-unified-7d-utilization");

		return {
			fiveHour: fiveHourUtilization === undefined ? undefined : { percent: claudePercentOf(fiveHourUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-5h-reset"], now), givenResetsAt: resetNamedOf(headers["anthropic-ratelimit-unified-5h-reset"]) ?? null, checkedAt: now, threshold, windowId: "five_hour" },
			weekly: weeklyUtilization === undefined ? undefined : { percent: claudePercentOf(weeklyUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-7d-reset"], now, WEEK_MS), givenResetsAt: resetNamedOf(headers["anthropic-ratelimit-unified-7d-reset"]) ?? null, checkedAt: now },
		};
	}

	if (api === CODEX_API) {
		let fiveHour: WatchedReading | undefined;
		let weekly: WeeklyReading | undefined;

		// An answer's reading carries a reset time even where the headers name none: one
		// window out, as it always has. A refusal's windows take no such default (see
		// codexWindowsOf), so only a reset the refusal really names can hold a login back.
		for (const window of codexWindowsOf(rawHeaders)) {
			if (window.windowMinutes === FIVE_HOUR_WINDOW_MINUTES) {fiveHour = { percent: window.percent, resetsAt: window.resetsAt ?? now + FIVE_HOUR_MS, givenResetsAt: window.resetsAt ?? null, checkedAt: now, threshold: accountThreshold ?? defaultMoveAtPercent([api], []), windowId: "five_hour" };}

			if (window.windowMinutes === WEEKLY_WINDOW_MINUTES) {weekly = { percent: window.percent, resetsAt: window.resetsAt ?? now + WEEK_MS, givenResetsAt: window.resetsAt ?? null, checkedAt: now };}
		}

		return { fiveHour, weekly };
	}

	return { fiveHour: undefined, weekly: undefined };
};

/**
 * Each account's latest five-hour reading in this pi process, keyed by account: its answers'
 * headers and the usage reader's saved and checked numbers, whichever was checked latest
 * (fiveHourReadingOf). Beside each map stands the check time of the reading it holds, so a
 * reading from the reader never replaces a newer one already applied here.
 */
const fiveHourReadings = new Map<string, WatchedReading>();

/** Each account's latest weekly reading in this pi process, keyed by account, from the same sources as the five-hour one (weeklyReadingOf). */
const weeklyReadings = new Map<string, WeeklyReading>();

/** When each account's recorded five-hour reading was checked, in epoch milliseconds, keyed by account. */
const fiveHourSeenAt = new Map<string, number>();

/** When each account's recorded weekly reading was checked, in epoch milliseconds, keyed by account. */
const weeklySeenAt = new Map<string, number>();

/**
 * Record one answer's readings as its account's latest in this pi process, each window on its
 * own, so either can be absent without losing the other, checked at the answer's time.
 */
const recordAnswerReadings = (readings: AnswerReadings, account: string, now: number): void => {
	if (readings.fiveHour !== undefined) {
		fiveHourReadings.set(account, readings.fiveHour);
		fiveHourSeenAt.set(account, now);
	}

	if (readings.weekly !== undefined) {
		weeklyReadings.set(account, readings.weekly);
		weeklySeenAt.set(account, now);
	}
};

/** Applying one watched-window reading to its account's planned mark: early moves' set-or-clear, passed in by the caller so this part records readings without importing early moves (which imports this part's reading types). */
export type ApplyPlannedMark = (reading: WatchedReading, attribution: ReadingAttribution, captured: CapturedContext) => void;

/** How old a saved reading may be and still clear a planned mark, in milliseconds: the reader's own minute, after which the next ask checks the login again. */
const READER_FRESH_MS = 60_000;

/** How long a Token Harbor allowance ask from a failed request may wait for the reader's check, in milliseconds: as long as the direct allowance check it replaces took. */
const TOKEN_HARBOR_ALLOWANCE_WAIT_MS = 5000;

/**
 * The five-hour reading an account's footer status and planned move use: the latest applied
 * here, from its answers' headers or from the usage reader. A reading whose reset time has
 * passed is still returned; the caller reads it as unknown.
 */
export const fiveHourReadingOf = (account: string): WatchedReading | undefined => fiveHourReadings.get(account);

/**
 * The weekly reading an account's footer status uses, from the same sources as the five-hour
 * one. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
export const weeklyReadingOf = (account: string): WeeklyReading | undefined => weeklyReadings.get(account);

/**
 * One account to ask the usage reader about: the account this extension knows it by (a pi
 * login name, as the reader's answer names the pi logins behind each of its logins), the
 * API its models speak (carried beside the account name so the reader can answer for a
 * login a folder names otherwise, where its provider part declares that API), the base URL
 * its models use (carried so the default move percent is decided by the same
 * defaultMoveAtPercent the settings program uses, OpenCode Go by base URL included), its own move
 * threshold from the Chains file's "accounts" key (undefined when that file names none, so
 * the default is decided from the reader login's watched window when its answer is applied),
 * who its readings are attributed to when they write a planned mark, and
 * whether a caller that knows the login is held back by a standing planned mark asks for
 * a due check beside the work. Built by the callers that know the account's models (the
 * router, the footer prediction, an answer's own attribution); whether an ask starts a
 * due check for any other reason is decided from the reader's own answer in
 * applySavedReaderReadings, never from a table here.
 */
export type ReaderLoginQuery = {
	account: string;
	api: string;
	baseUrl: string;
	/** The account's own move threshold from "accounts", or undefined when the Chains file names none for it. */
	threshold: number | undefined;
	attribution: ReadingAttribution;
	startCheck: boolean;
};

/**
 * The reader query for one account: its own pi login name and the API its models speak,
 * its threshold and its attribution. No account name, API or base URL is turned into a
 * reader login id here; the reader answers by pi login name and by the API a provider
 * part declares, and this part then finds the login in that answer by pi login name
 * (readerLoginOf) — so a provider added to the reader is
 * asked about exactly as the ones there are, and a third-party login whose models speak
 * the Anthropic API is no more Claude than its name is, because Claude's login answers
 * to `anthropic` and `claude-bridge` only. Precision is kept the same way it always was,
 * on the finding side: a provider match alone never takes a login, so one login's
 * numbers are never applied to another login of the same provider.
 *
 * `startCheck` starts false: a caller that knows the login is held back by a planned mark
 * standing in the shared file sets it, so the held login gets the later good check that
 * ends its hold even while no answer runs on it. The other reasons an ask starts a due
 * check — a login whose answers may never reach this part, and a login the saved number
 * this ask applies holds back — are read off the reader's answer in
 * applySavedReaderReadings.
 */
export const readerQueryForAccount = (account: string, api: string, baseUrl: string, threshold: number | undefined, attribution: ReadingAttribution): ReaderLoginQuery => ({
	account,
	api,
	baseUrl,
	threshold,
	attribution,
	startCheck: false,
});

/**
 * The login in a reader document answering to one query: the login whose pi login names
 * include the account, else — where no login answers to the name — the login whose
 * provider part declares the API the account's models speak, and only where a single
 * login in the answer declares that API: with several, the account is not known to be
 * any one of them, and a login the reader does not know gets no numbers at all. A
 * provider match alone never takes a login, so one login's numbers are never applied to
 * another login of the same provider.
 */
const readerLoginOf = (document: UsageDocument, query: ReaderLoginQuery): DocumentLogin | undefined => {
	const byPiLogin = document.logins.find((login) => login.piLogins.includes(query.account));

	if (byPiLogin !== undefined || query.api.length === 0) {return byPiLogin;}

	const byApi = document.logins.filter((login) => login.api === query.api);

	return byApi.length === 1 ? byApi[0] : undefined;
};

/**
 * One reader window as a reading here: its percent used, the time that number was checked,
 * the reset time the provider gave (null where it gave none) and the reset this extension
 * shows, one window out from when the number was checked where the provider gave none, as an
 * answer's reading without a reset has always stood. A window whose checked time does not
 * read stands checked now, as its invented reset already did.
 */
const readerWindowReadingOf = (window: DocumentLogin["windows"][number], windowMs: number): WindowReading => {
	const givenResetsAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
	const checkedAt = Date.parse(window.checkedAt);
	const obtainedAt = Number.isFinite(checkedAt) ? checkedAt : Date.now();

	return {
		percent: window.percentUsed,
		resetsAt: givenResetsAt ?? obtainedAt + windowMs,
		givenResetsAt,
		checkedAt: obtainedAt,
	};
};

/**
 * Apply one reader login's saved numbers for one account: each window becomes the account's
 * latest reading of its window here unless a newer-checked reading was already applied, and
 * the watched window's planned mark applies through the caller's callback. Which window is
 * watched is the login's provider part declaration (`login.watchWindowId`), never read off
 * this reply: a five-hour login's weekly number and a weekly login's five-hour number are
 * recorded for the footer alone and write no mark, so a window briefly missing from one
 * reply never turns a five-hour login into a weekly-only one. The threshold is the account's
 * own from "accounts" when the query carries one, else the default for the watched window
 * (98 for the week). A watched number at or above the threshold sets the mark however old it
 * is (its window's reset time ends it), while a low number clears the mark only when it was
 * checked within the reader's minute: an old low number starts nothing and clears nothing,
 * so a login held back by a high number is not let back early by a stale low one while
 * checks fail. A window already reset writes no mark. The check state the reader reports
 * changes none of this: a failed check keeps its last good numbers with their own times, and
 * those times decide, exactly as a good check's do. Returns whether either window's reading
 * changed from the one already applied here — in its percent, its reset or the time it was
 * checked, the last because a good check that reads the same numbers again still ends the
 * age the footer shows for them — so a caller waiting on a check redraws the footer only then.
 */
const applyReaderLogin = (login: DocumentLogin, query: ReaderLoginQuery, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, now: number): boolean => {
	let changed = false;
	const threshold = query.threshold ?? defaultMoveAtPercent([query.api], [query.baseUrl], login.watchWindowId);
	const fiveWindow = login.windows.find((window) => window.id === "five_hour");

	if (fiveWindow !== undefined) {
		const checkedAt = Date.parse(fiveWindow.checkedAt);
		const seenAt = fiveHourSeenAt.get(query.account);

		if (Number.isFinite(checkedAt) && (seenAt === undefined || checkedAt >= seenAt)) {
			const reading = readerWindowReadingOf(fiveWindow, FIVE_HOUR_MS);
			const previous = fiveHourReadings.get(query.account);

			fiveHourReadings.set(query.account, { ...reading, threshold, windowId: "five_hour" });
			fiveHourSeenAt.set(query.account, checkedAt);

			if (previous === undefined || previous.percent !== reading.percent || previous.resetsAt !== reading.resetsAt || previous.checkedAt !== reading.checkedAt) {changed = true;}

			if (login.watchWindowId === "five_hour" && reading.resetsAt > now && (reading.percent >= threshold || now - checkedAt <= READER_FRESH_MS)) {
				applyPlannedMark({ ...reading, threshold, windowId: "five_hour" }, query.attribution, captured);
			}
		}
	}

	const weeklyWindow = login.windows.find((window) => window.id === "weekly");

	if (weeklyWindow !== undefined) {
		const checkedAt = Date.parse(weeklyWindow.checkedAt);
		const seenAt = weeklySeenAt.get(query.account);

		if (Number.isFinite(checkedAt) && (seenAt === undefined || checkedAt >= seenAt)) {
			const reading = readerWindowReadingOf(weeklyWindow, WEEK_MS);
			const previous = weeklyReadings.get(query.account);

			weeklyReadings.set(query.account, login.watchWindowId === "weekly" ? { ...reading, threshold } : reading);
			weeklySeenAt.set(query.account, checkedAt);

			if (previous === undefined || previous.percent !== reading.percent || previous.resetsAt !== reading.resetsAt || previous.checkedAt !== reading.checkedAt) {changed = true;}

			if (login.watchWindowId === "weekly" && reading.resetsAt > now && (reading.percent >= threshold || now - checkedAt <= READER_FRESH_MS)) {
				applyPlannedMark({ ...reading, threshold, windowId: "weekly" }, query.attribution, captured);
			}
		}
	}

	return changed;
};

/**
 * Whether each account's login carries usage numbers in its answers, as the reader's
 * answers have declared it in this process, by account: read off every document this
 * part applies, so recording an answer decides whether to ask the reader beside it from
 * what the reader itself said, with no provider named here. An account no reader login
 * answered to stands as carrying them (true): its answers are read for Claude's and
 * Codex's header shapes as every other account's are, and an account the reader does not
 * know asks it in vain in any case. Provider parts do not change within a process, so a
 * declaration learned from one answer stands for the next.
 */
const answersCarryUsageByAccount = new Map<string, boolean>();

/**
 * The accounts a reader login has answered to in this process, by the account asked about,
 * whose login watches a window this footer's text can show (five_hour or weekly — a
 * balance-only login such as OpenRouter's never names a hand-picked account, as it never
 * did named in this part): learned from every document this part applies (and the Token
 * Harbor allowance ask), beside the declaration above. A bookkeeping set only — it names
 * no provider: a hand-picked model's account is its provider exactly when its provider
 * is in here (the reader knows a login for it), or when its models speak a Claude or
 * Codex API whose answers this part reads itself (handPickedAccountOf).
 */
const readerKnownAccounts = new Set<string>();

/**
 * Apply a reader document's numbers for the accounts asked about, each through
 * applyReaderLogin, returning whether any account's reading changed: a follow-up that
 * waited for a check redraws the footer only then, so a check that lands with no new
 * numbers (signed out, or the same numbers again) republishes nothing. Each match also
 * records what the login's part declared about its answers (see above), matched or not.
 */
const applyReaderDocument = (document: UsageDocument, queries: Array<ReaderLoginQuery>, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, now: number): boolean => {
	let changed = false;

	for (const query of queries) {
		const login = readerLoginOf(document, query);

		answersCarryUsageByAccount.set(query.account, login?.answersCarryUsage ?? true);

		if (login !== undefined && (login.watchWindowId === "five_hour" || login.watchWindowId === "weekly")) {readerKnownAccounts.add(query.account);}

		if (login !== undefined && applyReaderLogin(login, query, captured, applyPlannedMark, now)) {changed = true;}
	}

	return changed;
};

/** The reader ask for the queries given: their pi login names and spoken APIs, deduplicated. */
const readerAskOf = (queries: Array<ReaderLoginQuery>, wait: boolean, startChecks: boolean) =>
	getUsage({
		piLogins: [...new Set(queries.map((query) => query.account))],
		apis: [...new Set(queries.flatMap((query) => (query.api.length > 0 ? [query.api] : [])))],
		wait,
		startChecks,
	});

/**
 * The flagged queries whose due check is still running in this process for one session
 * and account, beside a follow-up already waiting for it to land: an ask that finds its
 * account's follow-up there starts no second one, and the waiting follow-up applies the
 * landed reading and redraws the footer for the session that asked.
 */
const readerFollowUps = new Set<string>();

/**
 * Follow up the due checks an ask started, in the background: wait for them in this
 * process (the reader shares one check per login between askers), then apply the landed
 * reading and redraw the footer through publishStatus, in whatever session then holds
 * the account. A check that never answers settles at its own limit or when session
 * shutdown stops the reader's open checks, never holding the asker up meanwhile.
 */
const followUpReaderChecks = (queries: Array<ReaderLoginQuery>, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, publishStatus: (() => void) | undefined): void => {
	const fresh = queries.filter((query) => !readerFollowUps.has(`${captured.session ?? ""}\u0000${query.account}`));

	if (fresh.length === 0) {return;}

	for (const query of fresh) {readerFollowUps.add(`${captured.session ?? ""}\u0000${query.account}`);}

	void (async () => {
		try {
			const document = await readerAskOf(fresh, true, true);

			if (applyReaderDocument(document, fresh, captured, applyPlannedMark, Date.now())) {publishStatus?.();}
		} catch {
			return;
		} finally {
			for (const query of fresh) {readerFollowUps.delete(`${captured.session ?? ""}\u0000${query.account}`);}
		}
	})();
};

/**
 * Ask the usage reader for the accounts asked about and apply its saved answer: the reader
 * answers from its saved numbers at once, so choosing where a request goes never waits on
 * a provider. Beside that answer, a due check starts without waiting for every login that
 * needs one started at an ask: a login whose part declares `checkOnAsk` (its answers may
 * never reach this part, so only an ask at session start, in the router or at a settle can
 * start its check in time to save before a session with no screen ends), a login a caller
 * knows is held back by a standing planned mark, and a login the saved number this very
 * ask applies holds back at or above its threshold — so a held login is checked again when
 * a session asks, and let back by the later good check that reads lower. A caller that asks
 * on a pane's minute timer passes `startDueChecks` instead: every login asked about then
 * gets the due check the reader itself decides (its numbers more than a minute old, or its
 * last good check more than five minutes old with five minutes gone since its last attempt),
 * so an idle pane's numbers stay current while the reader's own timing rules and per-login
 * lock keep every pane on one check a minute between them. A follow-up waits
 * for that check in the background to apply its reading and redraw the footer when it
 * lands (publishStatus, where the caller gives one); the one caller that asks on a timer
 * passes `waitForChecks` instead, so its ask applies each login's reading as that login's
 * check lands (shared with any other process checking the same login meanwhile) and
 * settles when they all have, and the timer can time its next ask from the shown landing,
 * never from the ask's start — a slow seat nobody is showing therefore never delays the
 * shown login's new number. A reader that cannot answer — a
 * damaged login file it told us about, thrown by its module — applies nothing and throws
 * nothing into the session: its last saved numbers simply stand unapplied, and the marks
 * already in the shared file carry their own meaning.
 */
export const applySavedReaderReadings = async (
	queries: Array<ReaderLoginQuery>,
	captured: CapturedContext,
	applyPlannedMark: ApplyPlannedMark,
	options: { publishStatus?: () => void; startDueChecks?: boolean; waitForChecks?: boolean } = {},
): Promise<void> => {
	if (queries.length === 0) {return;}

	let document: UsageDocument;

	try {
		document = await readerAskOf(queries, false, false);
	} catch {
		return;
	}

	applyReaderDocument(document, queries, captured, applyPlannedMark, Date.now());

	const flagged = queries.filter((query) => {
		if (options.startDueChecks === true || query.startCheck || readerLoginOf(document, query)?.checkOnAsk === true) {return true;}

		// The login held back by the number this ask just applied: its watched window's
		// reading, at or above the threshold that reading was judged against.
		const held =
			readerLoginOf(document, query)?.watchWindowId === "weekly" ? weeklyReadings.get(query.account) : fiveHourReadings.get(query.account);

		return held !== undefined && held.threshold !== undefined && held.resetsAt > Date.now() && held.percent >= held.threshold;
	});

	if (flagged.length === 0) {return;}

	try {
		await readerAskOf(flagged, false, true);
	} catch {
		return;
	}

	if (options.waitForChecks === true) {
		// Each flagged login's waited ask on its own, applied as it lands: the checks run
		// together in the reader as they did, but a slow or stalled seat that nobody is
		// showing no longer holds back the shown login's reading behind it. One login's
		// failed ask applies nothing and stops none of the others landing.
		await Promise.all(flagged.map(async (query) => {
			try {
				const document = await readerAskOf([query], true, true);

				if (applyReaderDocument(document, [query], captured, applyPlannedMark, Date.now())) {options.publishStatus?.();}
			} catch {
				return;
			}
		}));

		return;
	}

	followUpReaderChecks(flagged, captured, applyPlannedMark, options.publishStatus);
};

/**
 * Ask the usage reader for one account and wait for its check in the background: the ask
 * runs beside the answer that started it (this function returns at once), and when it
 * settles the reading is applied — its planned mark written, its footer status redrawn
 * through publishStatus — in whatever session then holds the account. The reader throttles
 * the check itself (its timing rules, shared between askers), so answers in a tool loop
 * do not each spend one. A check that never answers settles at its own limit or when
 * session shutdown stops the reader's open checks, never holding the answer, the request
 * or Escape up meanwhile.
 */
const askReaderInBackground = (query: ReaderLoginQuery, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, publishStatus: () => void): void => {
	void (async () => {
		let document: UsageDocument;

		try {
			document = await readerAskOf([query], true, true);
		} catch {
			return;
		}

		applyReaderDocument(document, [query], captured, applyPlannedMark, Date.now());
		publishStatus();
	})();
};

/**
 * Which allowance is spent on a Token Harbor login, asked of the usage reader now: the one
 * place this extension waits for a check, for at most TOKEN_HARBOR_ALLOWANCE_WAIT_MS, as
 * its own allowance check waited before the reader held the check. The reader checks the
 * login again regardless of age and answers with its Pass (weekly) percent, the Pass's own
 * spent flag apart from it, and its free allowance apart from it; the Pass allowance is
 * spent at 100 percent used or where its reply said so below that. Undefined when
 * the reader's check did not land a good reading in time — no login answering to the
 * account, a failed or signed-out check, or a check still running at the limit — so the
 * caller treats the failure exactly as it did when the allowance check itself could not
 * be read. Only that login's own fresh good check counts: numbers saved by an earlier
 * check are not this ask's answer.
 */
export const tokenHarborAllowanceFromReader = async (account: string): Promise<TokenHarborAllowance | undefined> => {
	const startedAt = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const timedOut = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), TOKEN_HARBOR_ALLOWANCE_WAIT_MS);
	});

	let document: UsageDocument | undefined;

	try {
		document = await Promise.race([getUsage({ piLogins: [account], wait: true, refresh: true, timeoutMs: TOKEN_HARBOR_ALLOWANCE_WAIT_MS }), timedOut]);
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}

	if (document === undefined) {return undefined;}

	const login = document.logins.find((candidate) => candidate.piLogins.includes(account));

	if (login !== undefined) {
		answersCarryUsageByAccount.set(account, login.answersCarryUsage);
		readerKnownAccounts.add(account);
	}

	if (login === undefined || login.check.state !== "good") {return undefined;}

	const checkedAt = login.check.checkedAt === undefined ? Number.NaN : Date.parse(login.check.checkedAt);

	if (!Number.isFinite(checkedAt) || checkedAt < startedAt - 1000) {return undefined;}

	const weekly = login.windows.find((window) => window.id === "weekly");
	const resetText = login.freeAllowance?.resetsAt ?? weekly?.resetsAt ?? null;
	const resetMs = resetText === null ? Number.NaN : Date.parse(resetText);

	return {
		planExhausted: login.planExhausted === true || (weekly !== undefined && weekly.percentUsed >= 100),
		freeExhausted: login.freeAllowance?.spent === true,
		resetAt: Number.isFinite(resetMs) ? resetMs : undefined,
	};
};

/**
 * Apply one answer's own readings for the account the router sent the request to: each becomes
 * that account's latest reading of its window, the five-hour one's planned mark applies (an
 * answer's weekly reading never writes one here: the logins whose answers this part reads
 * from headers watch their five-hour window). `recordProviderResponse` redraws the footer status from
 * both together, so its choice between the windows sees the same answer's two readings at once.
 */
const applyAnswerReadings = (readings: AnswerReadings, attribution: ReadingAttribution, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, now: number): void => {
	recordAnswerReadings(readings, attribution.account, now);

	if (readings.fiveHour !== undefined) {applyPlannedMark(readings.fiveHour, attribution, captured);}
};

/**
 * What recording one provider answer needs: the routed request it came from, its status and
 * headers, the mode and session captured from that ctx, each account's move threshold, the
 * time, and how to redraw the session's footer status. `publishStatus` is called where the
 * footer status would be published from this answer's own readings at once, and again when
 * a background reader ask settles with numbers of its own. `applyPlannedMark` is early
 * moves' set-or-clear for a watched-window reading (lib/chain/early-moves.ts).
 */
export type ProviderResponseDetails = {
	routed: RoutedAnswer;
	headers: Record<string, string>;
	status: number;
	captured: CapturedContext;
	moveThresholds: MoveThresholds;
	now: number;
	publishStatus: () => void;
	applyPlannedMark: ApplyPlannedMark;
};

/** The reader query for one routed account: its pi login name and spoken API, its own threshold from "accounts" (undefined when that file names none, so the reader login's watched window decides the default), and the answer's own attribution. */
const readerQueryOf = (routed: RoutedAnswer, moveThresholds: MoveThresholds): ReaderLoginQuery =>
	readerQueryForAccount(routed.account, routed.api, routed.baseUrl, moveThresholds[routed.account], routed);

/**
 * Record an answer whose login's part carries no readable numbers: on a successful answer
 * ask the reader in the background (see askReaderInBackground) and return at once — pi
 * awaits the response handler before the answer streams, so awaiting the check would
 * delay every answer by a provider round trip and hang the turn outright if the provider
 * stalled. Any other answer simply redraws its status.
 */
const recordReaderCheckedAnswer = (query: ReaderLoginQuery, details: ProviderResponseDetails): void => {
	if (details.status >= 200 && details.status < 300) {
		askReaderInBackground(query, details.captured, details.applyPlannedMark, details.publishStatus);

		return;
	}

	details.publishStatus();
};

/**
 * Record an answer through the header shapes this part reads itself (Claude's unified
 * headers, Codex's windows by length — the one provider knowledge that stays in this
 * part, because it reads the answers): its readings apply at once and are handed to the
 * usage reader and saved there; when the save settles the reader is asked for its saved
 * answer and that reading applies again through the same callback (that ask starts a due
 * check beside it where applySavedReaderReadings flags one — a login held at or above its
 * threshold, for example, whose per-model weekly windows are due), so
 * the numbers the footer and the planned move use are the reader's saved ones and agree
 * with what the reader tells anyone else. An answer carrying no readings — and every
 * answer on any other API — changes nothing, and its status is simply redrawn.
 */
const recordHeaderAnswer = (query: ReaderLoginQuery, details: ProviderResponseDetails): void => {
	const { routed, headers, captured, moveThresholds, now, publishStatus, applyPlannedMark } = details;

	if (!(CLAUDE_APIS.has(routed.api) || routed.api === CODEX_API)) {
		publishStatus();

		return;
	}

	const readings = readingsFromAnswerHeaders(routed.api, routed.account, moveThresholds, headers, now);

	if (readings.fiveHour === undefined && readings.weekly === undefined) {
		// An answer carrying no readings changes nothing, as it did before the reader: its
		// account's numbers are the ones its answers carry, and none arrived with this one.
		publishStatus();

		return;
	}

	applyAnswerReadings(readings, routed, captured, applyPlannedMark, now);
	publishStatus();

	// The numbers this answer carried are handed to the usage reader and saved there as a
	// check's are, whether they arrived in HTTP headers or, for Codex on a WebSocket, in
	// the rate_limits event turned into those headers above: a person asking the reader
	// for this login soon after then sees this answer's numbers at this answer's
	// time and spends no check of their own while its last good check is fresh — a
	// login whose last good check is more than five minutes old still spends one,
	// however steady the answers are (the reader's rule, pi-chains-okq.24.15). The
	// percent saved is the provider's own and
	// the reset is the one it gave (`givenResetsAt`, null where it gave none), never the
	// stand-in resetsAt the footer needs. Saving never throws and waits only briefly for
	// the lock without the answer awaiting it (see saveAnswerReadings), so it neither
	// delays nor fails the answer, in a session with a screen or without one, routed or
	// hand-picked — every answer reaches this branch the same way.
	const windows = [
		...(readings.fiveHour === undefined ? [] : [{ id: "five_hour", percentUsed: readings.fiveHour.percent, resetsAt: readings.fiveHour.givenResetsAt }]),
		...(readings.weekly === undefined ? [] : [{ id: "weekly", percentUsed: readings.weekly.percent, resetsAt: readings.weekly.givenResetsAt }]),
	];

	void saveAnswerReadings({ login: routed.account, windows, now })
		.then(() => applySavedReaderReadings([query], captured, applyPlannedMark))
		.catch(() => undefined);
};

/**
 * Record one provider answer's readings, attributed to the account the router sent that request
 * to (or, for a model picked by hand, to the account that model maps to).
 *
 * Whether the answer's readings come from its headers or from the reader's own checks is
 * the login's provider part's declared fact (`answersCarryUsage`), learned from the
 * reader's answers in this process (answersCarryUsageByAccount) and decided before the
 * header path, never by the API its models happen to speak: a login whose models speak a
 * Claude API but whose part declares no readable numbers still gets its readings only
 * from the reader's check, never from headers those APIs report. Asks in this process
 * (at session start, in the router) learn the declaration beforehand; an answer that
 * arrives before any ask for its account learns it from one saved ask beside the answer,
 * then takes the same branch — the handler still returns at once either way.
 */
export const recordProviderResponse = (details: ProviderResponseDetails): void => {
	const query = readerQueryOf(details.routed, details.moveThresholds);
	const carried = answersCarryUsageByAccount.get(details.routed.account);

	if (carried === false) {
		recordReaderCheckedAnswer(query, details);

		return;
	}

	if (carried === true) {
		recordHeaderAnswer(query, details);

		return;
	}

	void (async () => {
		let login: DocumentLogin | undefined;

		try {
			login = readerLoginOf(await readerAskOf([query], false, false), query);
		} catch {
			login = undefined;
		}

		answersCarryUsageByAccount.set(details.routed.account, login?.answersCarryUsage ?? true);

		if (login !== undefined && (login.watchWindowId === "five_hour" || login.watchWindowId === "weekly")) {readerKnownAccounts.add(details.routed.account);}

		if (login?.answersCarryUsage === false) {
			recordReaderCheckedAnswer(query, details);

			return;
		}

		recordHeaderAnswer(query, details);
	})();
};

/**
 * The account a hand-picked model runs on: its provider, when the usage reader knows a
 * login for that provider whose login watches a five-hour or weekly window (a login
 * answered to its pi login name, or to the API its models speak, in this process —
 * readerKnownAccounts, learned by the ask applyReaderReadingsFor makes before this is
 * read at session start and on a model switch), or when its models speak a Claude or
 * Codex API, whose answers this part reads itself and whose footer therefore names the
 * account whether or not the reader has found the login. A balance-only login the
 * reader knows, such as OpenRouter's, watches neither window and so names no account.
 * No provider is named here: a provider added to the reader is known the same way, by
 * the reader's answer for its pi login name. Undefined otherwise, so the status clears
 * instead of naming an account with no watching login.
 */
export const handPickedAccountOf = (model: { provider: string; api: string; baseUrl?: string }): string | undefined => {
	if (readerKnownAccounts.has(model.provider)) {return model.provider;}

	if (CLAUDE_APIS.has(model.api) || model.api === CODEX_API) {return model.provider;}

	return undefined;
};
