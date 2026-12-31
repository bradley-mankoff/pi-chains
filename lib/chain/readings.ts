/**
 * Usage readings: how much of one login's windows is spent, and when each window resets,
 * taken from the usage reader (lib/usage/reader.mjs), which this extension calls as a
 * module in its own process. The reader is the one source of usage numbers: it is the only
 * part of pi-chains that asks a provider for usage or runs a maker's own usage program,
 * and this part holds no usage service's address and reads no other program's saved file.
 *
 * An account can also carry a planned mark, which means its five-hour window is nearly spent
 * rather than spent. Every Claude answer reports that window through pi's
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
 * An answer that carries no usage of its own — OpenCode Go (known by its models' base URL,
 * never its name), Muse Code, Gemini, Token Harbor — starts one background ask of the
 * reader for that account, on a successful answer only. The ask runs beside the answer:
 * pi awaits this event before the answer streams, and awaiting a check would delay every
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
 * at a settle and in the router): that ask never waits for a check — it applies the numbers
 * the reader has already saved, from an earlier check or an earlier answer in any session,
 * and beside the work it starts a due check for an account whose answers never reach this
 * part (Muse Code, Antigravity) and for a login already held back by a planned mark, so a
 * session with no screen learns Muse Code's usage during its first answer instead of at
 * its settle, when shutdown would stop the check before it saved anything, and a held login
 * can be let back by the later good check that reads lower. When such a check lands, its
 * reading is applied and the footer status redrawn then, not at the next message. A
 * five-hour number at or above its threshold sets the
 * account's planned mark however old it is, until its window resets (the mark's own reset
 * time) or a later good reading below the threshold clears it; an old low number — one
 * checked more than a minute ago, when the reader would check again — clears nothing and
 * starts nothing. A reading never replaces one already applied here with a newer check
 * time than its own, so an answer's fresh numbers are not overwritten by an earlier check
 * whose save landed after them.
 *
 * A five-hour reading is handed on, through the callback its caller passes in, to early
 * moves (lib/chain/early-moves.ts), which sets or clears the account's planned mark from it
 * against its threshold; this part records the reading itself and publishes nothing, and
 * every caller of the callback path republishes the footer's usage status afterwards.
 * Weekly and monthly windows never write a planned mark in this part.
 */
import { ANTHROPIC_API, CLAUDE_APIS, CLAUDE_BRIDGE_API, CODEX_API, MUSE_CODE_API, OPENCODE_GO_BASE_URL_PREFIX, defaultMoveAtPercent } from "../chains-rules.mjs";
import { isObject } from "../files.mjs";
import { getUsage, saveAnswerReadings } from "../usage/reader.mjs";
import type { DocumentLogin, UsageDocument } from "../usage/reader.mjs";
import type { JsonObject } from "../files.mjs";
import type { CapturedContext } from "./shared-file.js";
import { TOKEN_HARBOR_BASE_URL_PREFIX, epochMsOf, headersByLowerCaseName } from "./usage-limits.js";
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
 * One usage window's reading: how much of the window is spent, in percent, and when it resets.
 * `givenResetsAt` is the reset time the provider actually gave (null where it gave none), for
 * saving the reading beside a check's: `resetsAt` alone cannot say so, because where the
 * provider gives none it stands one window out for the footer and the planned move, an
 * invented time that must never be saved as the provider's own.
 */
export type WindowReading = { percent: number; resetsAt: number; givenResetsAt: number | null };

/**
 * One 5-hour reading: a window reading plus `threshold`, the planned-move percent it is judged
 * against. Planned moves keep following the five-hour window alone.
 */
export type FiveHourReading = WindowReading & { threshold: number };

/**
 * One weekly (7-day) reading: a window reading with no move threshold. It never writes a
 * planned mark and is read only so the footer status can show whichever window is more used.
 */
export type WeeklyReading = WindowReading;

/** Both windows one provider answer (or usage check) reports, each read on its own so either can be absent without losing the other. */
export type AnswerReadings = { fiveHour: FiveHourReading | undefined; weekly: WeeklyReading | undefined };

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
			fiveHour: fiveHourUtilization === undefined ? undefined : { percent: claudePercentOf(fiveHourUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-5h-reset"], now), givenResetsAt: resetNamedOf(headers["anthropic-ratelimit-unified-5h-reset"]) ?? null, threshold },
			weekly: weeklyUtilization === undefined ? undefined : { percent: claudePercentOf(weeklyUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-7d-reset"], now, WEEK_MS), givenResetsAt: resetNamedOf(headers["anthropic-ratelimit-unified-7d-reset"]) ?? null },
		};
	}

	if (api === CODEX_API) {
		let fiveHour: FiveHourReading | undefined;
		let weekly: WeeklyReading | undefined;

		// An answer's reading carries a reset time even where the headers name none: one
		// window out, as it always has. A refusal's windows take no such default (see
		// codexWindowsOf), so only a reset the refusal really names can hold a login back.
		for (const window of codexWindowsOf(rawHeaders)) {
			if (window.windowMinutes === FIVE_HOUR_WINDOW_MINUTES) {fiveHour = { percent: window.percent, resetsAt: window.resetsAt ?? now + FIVE_HOUR_MS, givenResetsAt: window.resetsAt ?? null, threshold: accountThreshold ?? defaultMoveAtPercent([api], []) };}

			if (window.windowMinutes === WEEKLY_WINDOW_MINUTES) {weekly = { percent: window.percent, resetsAt: window.resetsAt ?? now + WEEK_MS, givenResetsAt: window.resetsAt ?? null };}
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
const fiveHourReadings = new Map<string, FiveHourReading>();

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

/** Applying one five-hour reading to its account's planned mark: early moves' set-or-clear, passed in by the caller so this part records readings without importing early moves (which imports this part's reading types). */
export type ApplyPlannedMark = (reading: FiveHourReading, attribution: ReadingAttribution, captured: CapturedContext) => void;

/** How old a saved reading may be and still clear a planned mark, in milliseconds: the reader's own minute, after which the next ask checks the login again. */
const READER_FRESH_MS = 60_000;

/** How long a Token Harbor allowance ask from a failed request may wait for the reader's check, in milliseconds: as long as the direct allowance check it replaces took. */
const TOKEN_HARBOR_ALLOWANCE_WAIT_MS = 5000;

/**
 * The five-hour reading an account's footer status and planned move use: the latest applied
 * here, from its answers' headers or from the usage reader. A reading whose reset time has
 * passed is still returned; the caller reads it as unknown.
 */
export const fiveHourReadingOf = (account: string): FiveHourReading | undefined => fiveHourReadings.get(account);

/**
 * The weekly reading an account's footer status uses, from the same sources as the five-hour
 * one. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
export const weeklyReadingOf = (account: string): WeeklyReading | undefined => weeklyReadings.get(account);

/**
 * One account to ask the usage reader about: the account this extension knows it by, how
 * to name its login to the reader (exact reader ids where the account's kind determines
 * them, else the account's own name, which the reader matches against its logins' pi
 * login names), its move threshold, who its readings are attributed to when they write a
 * planned mark, and whether an ask for it starts a due check beside the work (see
 * readerQueryForAccount). Built by the callers that know the account's models (the
 * router, the footer prediction, an answer's own attribution).
 */
export type ReaderLoginQuery = {
	account: string;
	loginIds: Array<string>;
	logins: Array<string>;
	threshold: number;
	attribution: ReadingAttribution;
	startCheck: boolean;
};

/**
 * The reader query for one account, named the way the reader knows its login precisely.
 * Precision matters: the reader answers a name its ids, providers and pi login names
 * match, so asking by an account named as its provider ("opencode-go", "tokenharbor")
 * would answer for every login of that provider and check them all, when only this
 * account was asked about. So the kinds whose reader login is one per Mac or one per pi
 * login are asked by exact reader id: Muse Code by its API (the one `muse` login,
 * whatever the account is called), an OpenCode Go or Token Harbor login by its models'
 * base URL, the one Claude login only for its own pi names (`anthropic`,
 * `claude-bridge` — a third-party login whose models merely speak the Anthropic API is
 * no more Claude than its name is, and Claude's numbers are never applied to it),
 * Antigravity as the `gemini` login it is, and a Codex seat by its name. Every other
 * account is asked by its own name, which the reader matches to the login whose pi
 * login names include it (see readerLoginOf, which never takes a provider match).
 *
 * `startCheck` stands where a due check must start at an ask rather than at an answer:
 * a Muse Code or Antigravity account, whose answers may never reach this part (their
 * bridges report no response), so only an ask at session start, in the router or at a
 * settle can start its check in time to save before a session with no screen ends. A
 * caller that knows the login is held back by a planned mark sets it too, so the held
 * login gets the later good check that ends its hold even while no answer runs on it.
 */
export const readerQueryForAccount = (
	account: string,
	provider: string,
	api: string,
	baseUrl: string,
	threshold: number,
	attribution: ReadingAttribution,
): ReaderLoginQuery => {
	const antigravity = account === "antigravity" || provider === "antigravity";
	let loginIds: Array<string> = [];
	let logins: Array<string> = [];

	if (api === MUSE_CODE_API) {
		loginIds = ["muse"];
	} else if (baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX)) {
		loginIds = [account === "opencode-go" ? "opencode-go" : `opencode-go:${account}`];
	} else if (baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) {
		loginIds = [`tokenharbor:${account}`];
	} else if (account === "anthropic" || account === "claude-bridge" || provider === "anthropic" || provider === "claude-bridge") {
		loginIds = ["claude"];
	} else if (antigravity) {
		loginIds = ["gemini"];
	} else if (api === CODEX_API) {
		loginIds = [`codex:${account}`];
	} else {
		logins = [account];
	}

	return { account, loginIds, logins, threshold, attribution, startCheck: api === MUSE_CODE_API || antigravity };
};

/**
 * The login in a reader document answering to one query: by exact reader id where the
 * query named ids, else the login whose pi login names include the account (or whose id
 * is the name asked under). A provider match alone never takes a login, so one login's
 * numbers are never applied to another login of the same provider.
 */
const readerLoginOf = (document: UsageDocument, query: ReaderLoginQuery): DocumentLogin | undefined =>
	document.logins.find((login) => query.loginIds.includes(login.id)) ??
	document.logins.find((login) => query.logins.includes(login.id) || login.piLogins.includes(query.account));

/**
 * One reader window as a reading here: its percent used, the reset time the provider gave
 * (null where it gave none) and the reset this extension shows, one window out from when
 * the number was checked where the provider gave none, as an answer's reading without a
 * reset has always stood.
 */
const readerWindowReadingOf = (window: DocumentLogin["windows"][number], windowMs: number): WindowReading => {
	const givenResetsAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
	const checkedAt = Date.parse(window.checkedAt);

	return {
		percent: window.percentUsed,
		resetsAt: givenResetsAt ?? (Number.isFinite(checkedAt) ? checkedAt + windowMs : Date.now() + windowMs),
		givenResetsAt,
	};
};

/**
 * Apply one reader login's saved numbers for one account: each window becomes the account's
 * latest reading of its window here unless a newer-checked reading was already applied, and
 * the five-hour one's planned mark applies through the caller's callback. A five-hour number
 * at or above the threshold sets the mark however old it is (its window's reset time ends
 * it), while a low number clears the mark only when it was checked within the reader's
 * minute: an old low number starts nothing and clears nothing, so a login held back by a
 * high number is not let back early by a stale low one while checks fail. A window already
 * reset writes no mark. The check state the reader reports changes none of this: a failed
 * check keeps its last good numbers with their own times, and those times decide, exactly
 * as a good check's do. Returns whether either window's reading changed from the one
 * already applied here, so a caller waiting on a check redraws the footer only then.
 */
const applyReaderLogin = (login: DocumentLogin, query: ReaderLoginQuery, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, now: number): boolean => {
	let changed = false;
	const fiveWindow = login.windows.find((window) => window.id === "five_hour");

	if (fiveWindow !== undefined) {
		const checkedAt = Date.parse(fiveWindow.checkedAt);
		const seenAt = fiveHourSeenAt.get(query.account);

		if (Number.isFinite(checkedAt) && (seenAt === undefined || checkedAt >= seenAt)) {
			const reading = readerWindowReadingOf(fiveWindow, FIVE_HOUR_MS);
			const previous = fiveHourReadings.get(query.account);

			fiveHourReadings.set(query.account, { ...reading, threshold: query.threshold });
			fiveHourSeenAt.set(query.account, checkedAt);

			if (previous === undefined || previous.percent !== reading.percent || previous.resetsAt !== reading.resetsAt) {changed = true;}

			if (reading.resetsAt > now && (reading.percent >= query.threshold || now - checkedAt <= READER_FRESH_MS)) {
				applyPlannedMark({ ...reading, threshold: query.threshold }, query.attribution, captured);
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

			weeklyReadings.set(query.account, reading);
			weeklySeenAt.set(query.account, checkedAt);

			if (previous === undefined || previous.percent !== reading.percent || previous.resetsAt !== reading.resetsAt) {changed = true;}
		}
	}

	return changed;
};

/**
 * Apply a reader document's numbers for the accounts asked about, each through
 * applyReaderLogin, returning whether any account's reading changed: a follow-up that
 * waited for a check redraws the footer only then, so a check that lands with no new
 * numbers (signed out, or the same numbers again) republishes nothing.
 */
const applyReaderDocument = (document: UsageDocument, queries: Array<ReaderLoginQuery>, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark, now: number): boolean => {
	let changed = false;

	for (const query of queries) {
		const login = readerLoginOf(document, query);

		if (login !== undefined && applyReaderLogin(login, query, captured, applyPlannedMark, now)) {changed = true;}
	}

	return changed;
};

/** The reader ask for the queries given: exact ids and names, deduplicated. */
const readerAskOf = (queries: Array<ReaderLoginQuery>, wait: boolean, startChecks: boolean) =>
	getUsage({
		loginIds: [...new Set(queries.flatMap((query) => query.loginIds))],
		logins: [...new Set(queries.flatMap((query) => query.logins))],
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
 * a provider. Beside that answer, a due check starts without waiting for every query
 * flagged to start one (readerQueryForAccount: Muse Code and Antigravity, whose answers
 * never reach this part, and a login a caller knows is held back), and a follow-up waits
 * for that check in the background to apply its reading and redraw the footer when it
 * lands (publishStatus, where the caller gives one). A reader that cannot answer — a
 * damaged login file it told us about, thrown by its module — applies nothing and throws
 * nothing into the session: its last saved numbers simply stand unapplied, and the marks
 * already in the shared file carry their own meaning.
 */
export const applySavedReaderReadings = async (
	queries: Array<ReaderLoginQuery>,
	captured: CapturedContext,
	applyPlannedMark: ApplyPlannedMark,
	options: { publishStatus?: () => void } = {},
): Promise<void> => {
	if (queries.length === 0) {return;}

	let document: UsageDocument;

	try {
		document = await readerAskOf(queries, false, false);
	} catch {
		return;
	}

	applyReaderDocument(document, queries, captured, applyPlannedMark, Date.now());

	const flagged = queries.filter((query) => query.startCheck);

	if (flagged.length === 0) {return;}

	try {
		await readerAskOf(flagged, false, true);
	} catch {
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
		document = await Promise.race([getUsage({ loginIds: [`tokenharbor:${account}`], wait: true, refresh: true, timeoutMs: TOKEN_HARBOR_ALLOWANCE_WAIT_MS }), timedOut]);
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}

	if (document === undefined) {return undefined;}

	const login = document.logins.find((candidate) => candidate.piLogins.includes(account) || candidate.id === `tokenharbor:${account}`);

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
 * that account's latest reading of its window, the five-hour one's planned mark applies (a
 * weekly reading never writes one). `recordProviderResponse` redraws the footer status from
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
 * moves' set-or-clear for a five-hour reading (lib/chain/early-moves.ts).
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

/** The reader query for one routed account: the names the reader knows it by, its threshold, and the answer's own attribution. */
const readerQueryOf = (routed: RoutedAnswer, moveThresholds: MoveThresholds): ReaderLoginQuery =>
	readerQueryForAccount(
		routed.account,
		routed.provider,
		routed.api,
		routed.baseUrl,
		moveThresholds[routed.account] ?? defaultMoveAtPercent([routed.api], [routed.baseUrl]),
		routed,
	);

/**
 * Whether an account's readings come from the usage reader's own checks rather than its
 * answers' headers: OpenCode Go and Token Harbor by their models' base URL, Muse Code by
 * its API, and Antigravity by its provider name. These accounts' answers carry no usage
 * headers this part reads, so a successful answer asks the reader for the account.
 */
const isReaderCheckedAccount = (routed: RoutedAnswer): boolean =>
	routed.baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX) ||
	routed.baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX) ||
	routed.api === MUSE_CODE_API ||
	routed.provider === "antigravity" ||
	routed.account === "antigravity";

/**
 * Record one provider answer's readings, attributed to the account the router sent that request
 * to (or, for a model picked by hand, to the account that model maps to).
 *
 * A Claude or Codex answer's own header readings apply at once, as they always have, and are
 * handed to the usage reader and saved there; when the save settles the reader is asked for
 * its saved answer (starting no check) and that reading applies again through the same
 * callback, so the numbers the footer and the planned move use are the reader's saved ones
 * and agree with what the reader tells anyone else. A Claude or Codex answer carrying no
 * readings changes nothing. An account the reader checks itself (isReaderCheckedAccount,
 * decided before the header path, by base URL or API) gets no
 * reading from its headers here: a successful answer asks the reader in the background (see
 * askReaderInBackground) and this function returns at once — pi awaits the response handler
 * before the answer streams, so awaiting the check would delay every answer by a provider
 * round trip and hang the turn outright if the provider stalled. Every other account's
 * reading changes nothing and its status is simply redrawn.
 */
export const recordProviderResponse = (details: ProviderResponseDetails): void => {
	const { routed, headers, status, captured, moveThresholds, now, publishStatus, applyPlannedMark } = details;
	const query = readerQueryOf(routed, moveThresholds);

	// An account the reader checks itself comes first, by its models' base URL or API, never
	// by the API its models happen to speak: an OpenCode Go login's models may speak a
	// Claude API, and its readings still come only from the reader's check, never from
	// headers those APIs report.
	if (isReaderCheckedAccount(routed)) {
		if (status >= 200 && status < 300) {
			askReaderInBackground(query, captured, applyPlannedMark, publishStatus);

			return;
		}

		publishStatus();

		return;
	}

	if (CLAUDE_APIS.has(routed.api) || routed.api === CODEX_API) {
		const readings = readingsFromAnswerHeaders(routed.api, routed.account, moveThresholds, headers, now);

		if (readings.fiveHour !== undefined || readings.weekly !== undefined) {
			applyAnswerReadings(readings, routed, captured, applyPlannedMark, now);
			publishStatus();

			// The numbers this answer carried are handed to the usage reader and saved there as a
			// check's are, whether they arrived in HTTP headers or, for Codex on a WebSocket, in
			// the rate_limits event turned into those headers above: a person asking the reader
			// for this login soon after then sees this answer's numbers at this answer's
			// time and spends no check of their own while every window is fresh — a window
			// the answer did not carry and that is more than five minutes old still spends
			// one (the reader's rule, pi-chains-okq.24.13). The percent saved is the
			// provider's own and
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

			return;
		}

		// An answer carrying no readings changes nothing, as it did before the reader: its
		// account's numbers are the ones its answers carry, and none arrived with this one.
		publishStatus();

		return;
	}

	publishStatus();
};

/**
 * The account a hand-picked model runs on: its provider, when pi-chains can map the model to an
 * account — a Claude or Codex API (the accounts whose answers carry 5-hour readings), a Muse
 * Code API, an OpenCode Go or Token Harbor base URL (their accounts are known by that URL,
 * never by name), or Antigravity. The last three are read only through the usage reader, so
 * their usage shows once the reader has checked them. Undefined for any
 * other model, so the status clears instead of naming an account pi-chains knows nothing about.
 */
export const handPickedAccountOf = (model: { provider: string; api: string; baseUrl?: string }): string | undefined => {
	if (model.provider === "antigravity") {return model.provider;}

	if (model.api === ANTHROPIC_API || model.api === CLAUDE_BRIDGE_API || model.api === CODEX_API || model.api === MUSE_CODE_API) {return model.provider;}

	const baseUrl = model.baseUrl ?? "";

	if (baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX)) {return model.provider;}

	if (baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) {return model.provider;}

	return undefined;
};
