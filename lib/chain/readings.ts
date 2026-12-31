/**
 * Usage readings: how much of one login's windows is spent, and when each window resets, from
 * the sources pi-chains itself reads in this pi process.
 *
 * An account can also carry a planned mark, which means its 5-hour window is nearly spent rather
 * than spent. Every Claude answer reports that window through pi's after_provider_response
 * event, and a Codex answer over HTTP does too: Claude through pi-claude-bridge's
 * anthropic-ratelimit-unified headers (5h-utilization as a
 * fraction, 5h-reset), Codex through its x-codex primary and secondary headers, where the 5-hour
 * window is the one whose length is 300 minutes, never the one in a named position. A Codex
 * refusal event carries those same headers beside its error instead of in a response;
 * codexWindowsOf reads either set, so a refusal's full windows are read the same way. A Codex
 * answer over pi's normal connection reports no HTTP response at all; beside the answer it
 * sends a codex.rate_limits stream event (the shape OpenAI's published client reads in
 * codex-rs/codex-api), and codexRateLimitsHeadersOf turns its windows into those same
 * headers, so its readings go through the one path below exactly as an HTTP answer's do:
 * usage-bar's file still wins while it is current, and a window is known by its length.
 * OpenCode Go reports no usage in its response headers, and the opencode.allowance field each
 * of its responses carries is only that one request's share of the monthly allowance in
 * dollars, with no cumulative rolling percent and no reset time. It cannot say how much of the 5-hour window is spent across
 * every session on every Mac. Its usage service (GET https://opencode.ai/inference/go/v1/usage)
 * publishes exactly that — a rolling meter of percent spent and resetsAt beside the weekly and
 * monthly ones. An OpenCode Go answer starts one fetch of that service, with the account's own
 * key, and its rolling and weekly meters are read (the monthly one never is): the rolling
 * reading writes the planned mark below, and the weekly one is read only so the footer status
 * can show whichever window is more used. The fetch never blocks the answer: pi awaits this
 * event before the answer streams. The fetch runs beside it with a 5-second timeout, at most
 * once a minute per account. The rolling reading writes the planned mark whenever it arrives,
 * taking effect on the session's next request. A slow or hung service delays nothing, and Escape is
 * never held up by it. Everything the reading needs is captured from the handler's ctx while it
 * is live, session shutdown aborts the fetch, and the chain that applies it cannot throw. A
 * reading that arrives after its session was disposed never crashes the process. The fetch is
 * still the one extra request this reading costs. The service is the only source that gives
 * the rolling percent. An account is an OpenCode Go account by its models' base URL, which
 * starts with https://opencode.ai/inference/go/ (the models on this Mac use /openai/v1,
 * /anthropic, /google/v1beta and /systemone/v1 under it), never by its name or its API, since its
 * models speak several APIs. Such an account is read only through the usage service, never
 * through the Claude or Codex header path. An answer with no reading — no key, a
 * failed fetch, no rolling or weekly meter — changes nothing
 * and reports nothing, as an answer with no usage headers does for Claude and Codex. The one
 * exception is the footer status (lib/chain/footer.ts), which says the account's usage is unknown.
 *
 * A five-hour reading is handed on, through the callback its caller passes in, to early
 * moves (lib/chain/early-moves.ts), which sets or clears the account's planned mark from it
 * against its threshold; this part records the reading itself and publishes nothing, and
 * every caller of the callback path republishes the footer's usage status afterwards.
 * Weekly and monthly windows never write a planned mark, and accounts on other APIs keep
 * today's behaviour. usage-bar's snapshot file takes precedence while it is current and
 * covers the account; otherwise the readings recorded here stand. Its five-hour reading is
 * applied the same way, through that callback.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ANTHROPIC_API, CLAUDE_APIS, CLAUDE_BRIDGE_API, CODEX_API, MUSE_CODE_API, OPENCODE_GO_BASE_URL_PREFIX, defaultMoveAtPercent } from "../chains-rules.mjs";
import { isObject, readJsonObject } from "../files.mjs";
import { saveAnswerReadings } from "../usage/reader.mjs";
import type { JsonObject } from "../files.mjs";
import type { CapturedContext } from "./shared-file.js";
import { TOKEN_HARBOR_BASE_URL_PREFIX, epochMsOf, headersByLowerCaseName } from "./usage-limits.js";
import type { ServiceTier } from "./routing-log.js";

/** Each account's move threshold in percent, from the Chains file's reserved "accounts" key: accounts it does not name keep their provider's default. */
export type MoveThresholds = Record<string, number>;

/** Who one reading is attributed to: the role it was routed for (or "usage-bar" or "hand-picked"), its account and its model. */
export type ReadingAttribution = { role: string; account: string; model: string };

/** The routed request one provider answer came from, as far as its readings need: the attribution, plus the API, provider and base URL that decide where its readings come from. */
export type RoutedAnswer = ReadingAttribution & { api: string; provider: string; baseUrl: string };

/** The request the router last sent, as far as its answer's readings and tier need: the attribution, the API and base URL, and the tier it goes out at, if any. */
export type RoutedRequest = RoutedAnswer & { serviceTier: ServiceTier | undefined };

/** The request the router last sent, kept where the response handler can attribute a reading to it. */
export type LastRoutedHolder = { current: RoutedRequest | undefined };

/**
 * One usage window's reading: how much of the window is spent, in percent, and when it resets.
 * `color` is the ANSI color the footer draws it in when the reading names one, as usage-bar's
 * file does; undefined draws the band the percent falls in. `givenResetsAt` is the reset time
 * the provider actually gave (null where it gave none), for saving the reading beside a
 * check's: `resetsAt` alone cannot say so, because where the provider gives none it stands
 * one window out for the footer and the planned move, an invented time that must never be
 * saved as the provider's own.
 */
export type WindowReading = { percent: number; resetsAt: number; color?: string; givenResetsAt?: number | null };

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

/** How long an OpenCode Go usage fetch may run before it is aborted and its reading dropped: a slow service never delays a session. */
const OPENCODE_GO_USAGE_TIMEOUT_MS = 5000;

/** How often at most one account's usage service is fetched, in this pi process: answers in a tool loop do not each spend a fetch. */
const OPENCODE_GO_USAGE_INTERVAL_MS = 60_000;

/** When each account's usage service was last fetched, in this pi process, keyed by account. */
const openCodeGoUsageFetchedAt = new Map<string, number>();

/**
 * The usage fetches in flight, by the session that started each. Aborted on session shutdown,
 * so a print-mode run whose last answer started a slow fetch exits at once instead of being
 * held open by the fetch's socket (or its stand-in) until the fetch's own timeout, and a
 * reading from a finished session is dropped rather than applied through its stale ctx.
 */
const pendingOpenCodeGoUsageFetches = new Map<string, Set<AbortController>>();

/** Abort one session's usage fetches still in flight: that session is gone, so its fetches are dropped and hold nothing open. */
export const abortPendingOpenCodeGoUsageFetches = (sessionKey: string): void => {
	const pending = pendingOpenCodeGoUsageFetches.get(sessionKey);

	pendingOpenCodeGoUsageFetches.delete(sessionKey);

	if (pending === undefined) {return;}

	for (const controller of pending) {controller.abort();}
};

/**
 * Claim one OpenCode Go usage fetch for an account: true when its last fetch in this pi process
 * was at least OPENCODE_GO_USAGE_INTERVAL_MS ago (or never), recording this fetch as the latest.
 * False says the caller publishes the footer status from the readings it already has instead of
 * fetching again.
 */
const claimOpenCodeGoFetch = (account: string, now: number): boolean => {
	const fetchedAt = openCodeGoUsageFetchedAt.get(account);

	if (fetchedAt !== undefined && now - fetchedAt < OPENCODE_GO_USAGE_INTERVAL_MS) {return false;}

	openCodeGoUsageFetchedAt.set(account, now);

	return true;
};

/**
 * Put one usage fetch in flight under its session and return the cleanup that takes it out: only
 * this fetch's own set, because shutdown may have cleared the map and a newer fetch (a reloaded
 * session) registered a fresh set under the same key.
 */
const trackOpenCodeGoFetch = (sessionKey: string, controller: AbortController): (() => void) => {
	const pending = pendingOpenCodeGoUsageFetches.get(sessionKey) ?? new Set<AbortController>();

	pending.add(controller);
	pendingOpenCodeGoUsageFetches.set(sessionKey, pending);

	return () => {
		pending.delete(controller);

		if (pending.size === 0 && pendingOpenCodeGoUsageFetches.get(sessionKey) === pending) {
			pendingOpenCodeGoUsageFetches.delete(sessionKey);
		}
	};
};

/**
 * OpenCode Go's usage service: the only source that publishes its rolling 5-hour percent spent
 * and reset time across every session on every Mac, beside the weekly and monthly meters.
 */
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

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
 * A Claude unified utilization as a percent spent: a fraction, or already a percent past 1.
 * The fraction times 100 is rounded back to the decimal the provider sent: in binary
 * floating point 0.07 * 100 is 7.000000000000001, and saving that beside a check's exact
 * 7 would add a false history line at every such percent (and print the error back).
 */
const claudePercentOf = (utilization: number): number => (utilization > 1 ? utilization : Number((utilization * 100).toFixed(10)));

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
 * by length through codexWindowsOf, under usage-bar's file precedence, into the planned
 * marks and the footer status. The event's shape is the published client's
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
 * Each account's latest 5-hour reading from pi-chains' own sources in this pi process, keyed by account: the answers' headers and
 * OpenCode Go's usage check. usage-bar's file takes precedence while it is current and covers the account (fiveHourReadingOf).
 */
const fiveHourReadings = new Map<string, FiveHourReading>();

/**
 * Each account's latest weekly reading from pi-chains' own sources in this pi process, keyed by account: the answers' headers and
 * OpenCode Go's usage check. usage-bar's file takes precedence while it is current and covers the account (weeklyReadingOf).
 */
const weeklyReadings = new Map<string, WeeklyReading>();

/**
 * Record one answer's readings as its account's latest in this pi process, each window on its
 * own, so either can be absent without losing the other.
 */
const recordAnswerReadings = (readings: AnswerReadings, account: string): void => {
	if (readings.fiveHour !== undefined) {fiveHourReadings.set(account, readings.fiveHour);}

	if (readings.weekly !== undefined) {weeklyReadings.set(account, readings.weekly);}
};

/** A path's stats, or undefined when nothing is there to stat. */
const statOrUndefined = (path: string) => {
	try {
		return statSync(path);
	} catch {
		return undefined;
	}
};

/**
 * usage-bar's snapshot file, the one reader of account usage on a Mac where usage-bar runs (the bars standard):
 * $XDG_STATE_HOME/bars/usage-bar.json, or ~/.local/state/bars/usage-bar.json when XDG_STATE_HOME is unset.
 */
const usageBarPath = (): string => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "bars", "usage-bar.json");

/**
 * One read of usage-bar's file, identified by its path, modification time and size, so a file that has changed is read again and an
 * unchanged one is not. `madeAt` is when the snapshot was made (its generatedAt, or the file's modification time when it names none),
 * `refreshMs` how often usage-bar refreshes it (undefined when the file names no valid refreshSeconds), `fiveHourByAccount` each
 * account its meters sections cover with that account's five-hour reading, and `weeklyByAccount` the same for its weekly reading.
 */
type UsageBarVersion = { key: string; madeAt: number; refreshMs: number | undefined; fiveHourByAccount: Map<string, FiveHourReading>; weeklyByAccount: Map<string, WeeklyReading> };

/** The file version this process last read, and the key of the version whose readings it last applied to the planned marks. */
type UsageBarState = { version?: UsageBarVersion; appliedKey?: string };

const usageBarState: UsageBarState = {};

/** The ANSI color of each color word usage-bar writes (its severity bands: green, orange, red). A word not listed here draws the band its percent falls in. */
const USAGE_BAR_COLORS = new Map<string, string>([
	["green", ANSI_GREEN],
	["orange", ANSI_ORANGE],
	["red", ANSI_RED],
]);

/** The ANSI color a usage-bar color word names, or undefined when it names none — no word, or a word outside green/orange/red — so the caller falls back to the band the percent falls in. */
const usageBarColorOf = (colorWord: string | undefined): string | undefined => (colorWord === undefined ? undefined : USAGE_BAR_COLORS.get(colorWord));

/**
 * The planned-move threshold a usage-bar section's logins default to, by the kind of login the section is: OpenCode Go's, a Codex seat's
 * (`codex:<pi auth key>`), or a Claude login's. These are the defaults the answers' readings use, so a login reads the same from either source.
 */
const usageBarDefaultThreshold = (sectionId: string): number => {
	if (sectionId === "opencode-go") {return defaultMoveAtPercent([], [OPENCODE_GO_BASE_URL_PREFIX]);}

	if (sectionId.startsWith("codex:")) {return defaultMoveAtPercent([CODEX_API], []);}

	if (sectionId === "claude") {return defaultMoveAtPercent([ANTHROPIC_API], []);}

	return defaultMoveAtPercent([], []);
};

/** One meter item of one section, by its id, as usage-bar writes it: its fraction used, its reset time and its color word. Undefined when the section has none it can read. */
const usageBarMeterOf = (items: Array<unknown>, id: string): { percent: number; resetsAt: number; color: string | undefined } | undefined => {
	const item = items.find((candidate) => isObject(candidate) && candidate.id === id);

	if (!isObject(item)) {return undefined;}

	const { fraction, resetsAt, value } = item;

	if (typeof fraction !== "number" || !Number.isFinite(fraction) || typeof resetsAt !== "string") {return undefined;}

	const resetMs = Date.parse(resetsAt);

	if (!Number.isFinite(resetMs)) {return undefined;}

	return { percent: fraction * 100, resetsAt: resetMs, color: isObject(value) && typeof value.color === "string" ? value.color : undefined };
};

/** One read of usage-bar's file as one version: its five-hour and weekly readings by account. A read that is not bar-snapshot/1 holds none. */
const parseUsageBarFile = (parsed: JsonObject | undefined, key: string, mtimeMs: number): UsageBarVersion => {
	const fiveHourByAccount = new Map<string, FiveHourReading>();
	const weeklyByAccount = new Map<string, WeeklyReading>();

	if (parsed === undefined || parsed.schema !== "bar-snapshot/1" || !Array.isArray(parsed.sections)) {
		return { key, madeAt: mtimeMs, refreshMs: undefined, fiveHourByAccount, weeklyByAccount };
	}

	const generated = typeof parsed.generatedAt === "string" ? Date.parse(parsed.generatedAt) : Number.NaN;
	const refreshSeconds = parsed.refreshSeconds;
	const refreshMs = typeof refreshSeconds === "number" && Number.isFinite(refreshSeconds) && refreshSeconds > 0 ? refreshSeconds * 1000 : undefined;

	for (const section of parsed.sections) {
		if (!isObject(section) || section.kind !== "meters" || !Array.isArray(section.piProviders) || !Array.isArray(section.items)) {continue;}

		const fiveHourMeter = usageBarMeterOf(section.items, "five_hour");
		const weeklyMeter = usageBarMeterOf(section.items, "weekly");

		if (fiveHourMeter === undefined && weeklyMeter === undefined) {continue;}

		const threshold = usageBarDefaultThreshold(typeof section.id === "string" ? section.id : "");

		for (const account of section.piProviders) {
			if (typeof account !== "string") {continue;}

			if (fiveHourMeter !== undefined) {fiveHourByAccount.set(account, { percent: fiveHourMeter.percent, resetsAt: fiveHourMeter.resetsAt, threshold, color: usageBarColorOf(fiveHourMeter.color) });}

			if (weeklyMeter !== undefined) {weeklyByAccount.set(account, { percent: weeklyMeter.percent, resetsAt: weeklyMeter.resetsAt, color: usageBarColorOf(weeklyMeter.color) });}
		}
	}

	return { key, madeAt: Number.isFinite(generated) ? generated : mtimeMs, refreshMs, fiveHourByAccount, weeklyByAccount };
};

/** usage-bar's file now, read again only when its identity changed; undefined when the file is missing. A file that cannot be read as one JSON object is one version holding no readings. */
const usageBarFileNow = (): UsageBarVersion | undefined => {
	const path = usageBarPath();
	const stats = statOrUndefined(path);

	if (stats === undefined) {
		usageBarState.version = undefined;

		return undefined;
	}

	const key = `${path}\u0000${stats.mtimeMs}\u0000${stats.size}`;

	if (usageBarState.version?.key === key) {return usageBarState.version;}

	const read = readJsonObject(path);

	usageBarState.version = parseUsageBarFile("file" in read ? read.file : undefined, key, stats.mtimeMs);

	return usageBarState.version;
};

/**
 * usage-bar's file as one version, while it is current: its age under twice its refreshSeconds, the age
 * measured from its generatedAt. Undefined when the file is missing, is not bar-snapshot/1, or is stale.
 */
const currentUsageBarVersion = (now: number): UsageBarVersion | undefined => {
	const version = usageBarFileNow();

	if (version === undefined || version.refreshMs === undefined) {return undefined;}

	return now - version.madeAt < 2 * version.refreshMs ? version : undefined;
};

/**
 * The five-hour reading an account's footer status and planned move use: usage-bar's while its file is current and covers the account, else
 * pi-chains' own from the answers. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
export const fiveHourReadingOf = (account: string, now: number): FiveHourReading | undefined =>
	currentUsageBarVersion(now)?.fiveHourByAccount.get(account) ?? fiveHourReadings.get(account);

/**
 * The weekly reading an account's footer status uses: usage-bar's while its file is current and covers the account, else
 * pi-chains' own from the answers. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
export const weeklyReadingOf = (account: string, now: number): WeeklyReading | undefined =>
	currentUsageBarVersion(now)?.weeklyByAccount.get(account) ?? weeklyReadings.get(account);

/** Applying one five-hour reading to its account's planned mark: early moves' set-or-clear, passed in by the caller so this part records readings without importing early moves (which imports this part's reading types). */
export type ApplyPlannedMark = (reading: FiveHourReading, attribution: ReadingAttribution, captured: CapturedContext) => void;

/**
 * Apply usage-bar's file to the planned marks: when the file has changed since this process last applied it and is current, each account it
 * covers gets its five-hour reading applied as one of pi-chains' own readings is, so its planned mark follows the file's number. The routing
 * lines name usage-bar as the role. A file that has not changed since its last application changes nothing, so the marks are not rewritten
 * on every session event. Applying a reading redraws no footer: every caller publishes the
 * usage status afterwards.
 */
export const applyUsageBarFile = (captured: CapturedContext, moveThresholds: MoveThresholds, now: number, applyPlannedMark: ApplyPlannedMark): void => {
	const version = usageBarFileNow();

	if (version === undefined || version.key === usageBarState.appliedKey) {return;}

	usageBarState.appliedKey = version.key;

	const fiveHourByAccount = currentUsageBarVersion(now)?.fiveHourByAccount;

	if (fiveHourByAccount === undefined) {return;}

	for (const [account, reading] of fiveHourByAccount) {
		applyPlannedMark({ ...reading, threshold: moveThresholds[account] ?? reading.threshold }, { role: "usage-bar", account, model: "" }, captured);
	}
};

/** One OpenCode Go usage meter (its rolling or its weekly one): its percent spent and its reset time. Undefined when the meter holds no percent. */
const openCodeGoMeter = (meter: unknown, now: number, windowMs: number): WindowReading | undefined => {
	if (!isObject(meter)) {return undefined;}

	const { percent, resetsAt } = meter;

	if (typeof percent !== "number" || !Number.isFinite(percent)) {return undefined;}

	return { percent, resetsAt: resetOf(resetsAt, now, windowMs) };
};

/**
 * An OpenCode Go account's readings from its usage service, fetched with the account's own key:
 * its rolling meter as the five-hour reading (the one that drives planned moves) and its weekly
 * meter as the weekly reading (read only so the footer status can show whichever window is more
 * used); the monthly meter beside them is never read. Each meter is read on its own, so a
 * missing rolling percent still gives the weekly reading and the other way round. Undefined when
 * the service gives no readings at all — no key for the account, or a failed or refused fetch —
 * and a missing reading changes nothing and reports nothing, as an answer with no usage headers
 * does for Claude and Codex.
 *
 * It takes only what the handler captured while its ctx was live — the key lookup already
 * started, the account's threshold, and the fetch's abort signal — never the ctx itself: the fetch
 * may settle after the session was disposed, when any use of that ctx throws pi's stale-ctx
 * error, and that must become no reading, never an unhandled rejection.
 * The signal aborts the fetch at its timeout, and session shutdown aborts it sooner.
 */
const openCodeGoReadings = async (
	apiKeyLookup: Promise<string | undefined>,
	threshold: number,
	now: number,
	signal: AbortSignal,
): Promise<AnswerReadings | undefined> => {
	try {
		const apiKey = await apiKeyLookup;

		if (!apiKey || signal.aborted) {return undefined;}

		const response = await fetch(OPENCODE_GO_USAGE_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal,
		});

		if (!response.ok) {return undefined;}

		const payload: unknown = await response.json();

		if (!isObject(payload)) {return undefined;}

		const { usage } = payload;

		if (!isObject(usage)) {return undefined;}

		const rolling = openCodeGoMeter(usage.rolling, now, FIVE_HOUR_MS);
		const weekly = openCodeGoMeter(usage.weekly, now, WEEK_MS);

		return {
			fiveHour: rolling === undefined ? undefined : { ...rolling, threshold },
			weekly,
		};
	} catch {
		return undefined;
	}
};

/**
 * Apply one answer's own readings for the account the router sent the request to: each becomes
 * that account's latest reading of its window, the five-hour one's planned mark applies (a
 * weekly reading never writes one). `recordProviderResponse` redraws the footer status from
 * both together, so its choice between the windows sees the same answer's two readings at once.
 */
const applyAnswerReadings = (readings: AnswerReadings, attribution: ReadingAttribution, captured: CapturedContext, applyPlannedMark: ApplyPlannedMark): void => {
	recordAnswerReadings(readings, attribution.account);

	if (readings.fiveHour !== undefined) {applyPlannedMark(readings.fiveHour, attribution, captured);}
};

/**
 * What recording one provider answer needs: the routed request it came from, its status and
 * headers, how to start the account's key lookup while the caller's ctx is still live, the
 * mode and session captured from that ctx, each account's move threshold, the time, and how to
 * redraw the session's footer status. `publishStatus` is called exactly where the footer status
 * would be published: on every path except a failed OpenCode Go answer and a fetch that session
 * shutdown aborted, which publish nothing. `applyPlannedMark` is early moves' set-or-clear for a
 * five-hour reading (lib/chain/early-moves.ts).
 */
export type ProviderResponseDetails = {
	routed: RoutedAnswer;
	headers: Record<string, string>;
	status: number;
	apiKeyLookup: () => Promise<string | undefined>;
	captured: CapturedContext;
	moveThresholds: MoveThresholds;
	now: number;
	publishStatus: () => void;
	applyPlannedMark: ApplyPlannedMark;
};

/**
 * Record one provider answer's readings, attributed to the account the router sent that request
 * to (or, for a model picked by hand, to the account that model maps to): each reading becomes
 * that account's latest, the five-hour one's planned mark applies, and `publishStatus` redraws
 * the footer status from both windows together. A successful answer on its own never touches a
 * planned mark: those clear used-up marks, and an account past its threshold answered
 * successfully by definition.
 *
 * usage-bar's file is read first. While it is current and covers this login, its five-hour
 * reading is the one this answer's headers and OpenCode Go's usage check would supply, so the
 * planned move follows the file and no usage check is sent: an answer's headers are still read
 * for a weekly reading when the file names no weekly item for the login, since reading headers
 * that already arrived costs no request.
 *
 * An OpenCode Go account — known by its models' base URL — gets its readings only from its usage
 * service on a successful answer, never from headers its models' APIs report. The fetch starts
 * beside the answer and this function returns at once: pi awaits the response handler before the
 * answer streams, so awaiting the fetch would delay every answer by a service round trip and
 * hang the turn outright if the service stalled. The fetch is throttled to once a minute per
 * account and carries a 5-second timeout on a timer that alone does not hold the process open;
 * session shutdown aborts it at once, so a finished session is never held open by it. The key
 * lookup is started by the caller while its ctx is live and only when the fetch is due, because
 * the reading arrives later, possibly after disposal made the ctx stale. The chain ends in a
 * catch that cannot throw, so a late reading can write its planned mark (it belongs to the
 * account) but never crash the process as an unhandled rejection. Every other account's reading
 * comes from this answer's headers.
 */
export const recordProviderResponse = (details: ProviderResponseDetails): void => {
	const { routed, headers, status, apiKeyLookup, captured, moveThresholds, now, publishStatus, applyPlannedMark } = details;
	const sessionKey = captured.session ?? "";

	applyUsageBarFile(captured, moveThresholds, now, applyPlannedMark);

	const usageBarVersion = currentUsageBarVersion(now);
	const coveredByUsageBar = usageBarVersion?.fiveHourByAccount.has(routed.account) ?? false;
	const weeklyCoveredByUsageBar = usageBarVersion?.weeklyByAccount.has(routed.account) ?? false;

	if (routed.baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX)) {
		if (coveredByUsageBar) {
			publishStatus();

			return;
		}

		if (status < 200 || status >= 300) {return;}

		if (!claimOpenCodeGoFetch(routed.account, now)) {
			publishStatus();

			return;
		}

		const controller = new AbortController();
		const untrackFetch = trackOpenCodeGoFetch(sessionKey, controller);

		const timeout = setTimeout(() => controller.abort(), OPENCODE_GO_USAGE_TIMEOUT_MS);

		timeout.unref();

		const threshold = moveThresholds[routed.account] ?? defaultMoveAtPercent([], [routed.baseUrl]);

		void openCodeGoReadings(apiKeyLookup(), threshold, now, controller.signal)
			.then((readings) => {
				// A fetch aborted by session shutdown drops its readings, even if a stand-in
				// service answers anyway: the next answer fetches again after the interval.
				if (!controller.signal.aborted) {
					if (readings) {applyAnswerReadings(readings, routed, captured, applyPlannedMark);}

					publishStatus();
				}
			})
			.catch(() => undefined)
			.finally(() => {
				clearTimeout(timeout);
				untrackFetch();
			});

		return;
	}

	const readings = readingsFromAnswerHeaders(routed.api, routed.account, moveThresholds, headers, now);

	// The numbers this answer carried are handed to the usage reader and saved there as a
	// check's are, whether they arrived in HTTP headers or, for Codex on a WebSocket, in
	// the rate_limits event turned into those headers above: a person asking the reader
	// for this login within the minute then sees this answer's numbers at this answer's
	// time and spends no check of their own. The percent saved is the provider's own and
	// the reset is the one it gave (`givenResetsAt`, null where it gave none), never the
	// stand-in resetsAt the footer needs. Saving never throws and waits only briefly for
	// the lock without the answer awaiting it (see saveAnswerReadings), so it neither
	// delays nor fails the answer, in a session with a
	// screen or without one, routed or hand-picked — every answer reaches this branch the
	// same way. It changes nothing the early move or the footer reads: those keep taking
	// usage-bar's file while it is current and these readings otherwise, below.
	if (readings.fiveHour !== undefined || readings.weekly !== undefined) {
		const windows = [
			...(readings.fiveHour === undefined ? [] : [{ id: "five_hour", percentUsed: readings.fiveHour.percent, resetsAt: readings.fiveHour.givenResetsAt === undefined ? readings.fiveHour.resetsAt : readings.fiveHour.givenResetsAt }]),
			...(readings.weekly === undefined ? [] : [{ id: "weekly", percentUsed: readings.weekly.percent, resetsAt: readings.weekly.givenResetsAt === undefined ? readings.weekly.resetsAt : readings.weekly.givenResetsAt }]),
		];

		void saveAnswerReadings({ login: routed.account, windows, now });
	}

	if (coveredByUsageBar) {
		// The file's five-hour reading drives the planned move and the footer; this answer's
		// headers supply only a weekly reading the file does not name for this login.
		if (readings.weekly !== undefined && !weeklyCoveredByUsageBar) {weeklyReadings.set(routed.account, readings.weekly);}

		publishStatus();

		return;
	}

	if (readings.fiveHour !== undefined || readings.weekly !== undefined) {applyAnswerReadings(readings, routed, captured, applyPlannedMark);}

	publishStatus();
};

/**
 * The account a hand-picked model runs on: its provider, when pi-chains can map the model to an
 * account — a Claude or Codex API (the accounts whose answers carry 5-hour readings), a Muse
 * Code API (whose plan offers no usage endpoint, so its usage stays unknown), an OpenCode Go or
 * Token Harbor base URL (their accounts are known by that URL, never by name), or Antigravity, whose usage
 * comes from outside pi-chains and is unknown until a reading covers it. Undefined for any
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
