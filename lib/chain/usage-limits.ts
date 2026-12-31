/**
 * Reading usage limits from failures: whether a provider's refusal means a login is used up,
 * when its usage comes back, which limit a model draws on, and Token Harbor's spent allowance.
 * One description of a refusal (usageLimitDescription) says when the login is tried again,
 * whether that time was given by the provider or guessed here, and why it was refused, from
 * the error text and, for a Codex refusal event, the reset time, windows and raw reason the
 * event itself carries (codexRefusalOf): every place that marks, logs or words a refusal
 * uses that one description, for every provider.
 *
 * A seat whose provider refuses its model with the exact wording model '<id>' does not exist or
 * you lack access, case-insensitively and naming that seat's own model where an id is present,
 * is no ordinary failure: the shared marks file marks that one login and model unavailable.
 * A refusal naming a different model, any other wording and every ordinary failure mark no seat
 * unavailable. On a Token Harbor seat its model-not-in-plan code keeps precedence over this
 * classification, and its spent-allowance check keeps its own, so such a refusal gains no
 * unavailable mark.
 *
 * A Token Harbor login is known by its models' base URL starting with
 * https://tokenharbor.ai/, never by its name. Token Harbor does not document the wording of
 * its refusal when a Pass's allowance is spent, so when a request on one of its logins fails
 * pi-chains reads Token Harbor's free allowance check (GET
 * https://tokenharbor.ai/api/cli/free-tier with the login's key): plan_exhausted says the Pass
 * allowance is spent, exhausted the separate free allowance for models whose id ends in
 * ":free", and reset_at when both come back. If the allowance the failed model draws on is
 * spent, that allowance alone is marked used up until reset_at and the Chain falls to its next
 * seat or entry as for any usage limit; otherwise, or when the check cannot be read, a refusal
 * in the observed does-not-exist or lack-access wording marks that login and model unavailable,
 * and any other failure stays an ordinary one. The check is made only after a failed request,
 * never for the footer or on a timer: the footer reads Token Harbor's weekly use from usage-bar's
 * file, as it does for every login usage-bar covers. A refusal whose code model_not_in_plan marks
 * nothing, because the Pass is fine: the Chain falls to its next seat or entry, one plain line
 * says the model is not included in the person's Token Harbor plan (once per model per
 * process), and that model on that login is skipped for the rest of the process, until the
 * Chains file changes or pi restarts. Token Harbor's two 402 refusals are told apart by their
 * code, never by their shared status.
 */
import { OPENCODE_GO_BASE_URL_PREFIX } from "../chains-rules.mjs";
import { isObject } from "../files.mjs";

/** The wall clock a time zone shows at an instant, in pieces. */
type ZoneParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/**
 * How far ahead an account is marked when its usage-limit message names no reset time. Twenty minutes:
 * Bead pi-chains-c9r saw a Codex seat marked for the one-hour default answer again 20 minutes later,
 * so an hour outlived the outage by 40 minutes. The 15-minute retry (RETRY_AFTER) still probes sooner.
 */
export const DEFAULT_RESET = 20 * 60 * 1000;

/** Token Harbor's base URL prefix: a Token Harbor login is known by its models' base URL, never by its name. */
export const TOKEN_HARBOR_BASE_URL_PREFIX = "https://tokenharbor.ai/";

/** Token Harbor's free allowance check: read-only and free, called only after a failed request on one of its logins. */
const TOKEN_HARBOR_ALLOWANCE_URL = "https://tokenharbor.ai/api/cli/free-tier";

/** How long Token Harbor's allowance check may take before it is dropped: a slow check never holds a turn past this. */
const TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS = 5000;

/** Token Harbor's refusal code for a model the person's Pass does not include. Its other 402 refusal, a spent Pass, is told apart by its own code, never by the shared status. */
export const TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE = "model_not_in_plan";

/**
 * The code Token Harbor's refusal names in its JSON body, read by pattern so the body's nesting
 * does not matter. Undefined when the body names none. The HTTP status is never read: both of
 * Token Harbor's refusals are 402.
 */
export const tokenHarborErrorCode = (message: string): string | undefined => /"code"\s*:\s*"([^"]+)"/.exec(message)?.[1];

/**
 * Whether a refusal is the observed muse-sdk wording for a model the login cannot use: model
 * '<id>' does not exist or you lack access, case-insensitively. Where the wording carries an id,
 * the id must name this seat's own model; a refusal naming a different model, and every other
 * wording, is not this refusal and stays an ordinary failure. No other provider's wording is
 * classified here.
 */
export const isUnavailableRefusal = (message: string, model: string): boolean => {
	const match = /model\s+(?:'([^']+)'\s+)?does not exist or you lack access/i.exec(message);

	return match !== null && (match[1] === undefined || match[1].toLowerCase() === model.toLowerCase());
};

/**
 * The final usage-limit messages the providers send (tests/fixtures/usage-limits.json has the
 * recorded ones and where they came from). A rate-limit warning such as Claude's
 * "Claude subscription rate limit reached (five_hour) — resets at 7:30:00 PM" is not here:
 * the bridge sends it before the account is used up, and pi retries it normally.
 */
const USAGE_LIMIT_MESSAGES: Array<RegExp> = [
	// Codex's "The usage limit has been reached", and OpenCode Go's "Monthly usage limit reached".
	/usage limit/i,
	// claude-bridge's final message.
	/quota exceeded/i,
	/spend limit/i,
	// The Antigravity bridge's final message when the Gemini plan's weekly quota runs out. agy
	// also sends a bare RESOURCE_EXHAUSTED for problems that are not the person's quota, which
	// stays an ordinary failure: only this wording names a quota that ran out.
	/Antigravity quota exhausted/i,
	// Meta's Muse Code plan, reached through pi-muse-subscription: its 5-hour and weekly
	// allowances are one account-wide quota. The bridge passes Meta's text on as the request's
	// error message, with the reset as an ISO time in the text when it names one; a plain
	// "Rate limit exceeded." and the bridge's "Muse Code is not signed in" stay ordinary failures.
	/Subscription quota exhausted/i,
	// The error types in pi-ai's NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN, and the
	// available-balance text its comment names for OpenCode Go's rolling and weekly limits.
	/GoUsageLimitError|FreeUsageLimitError|available balance/i,
];

/** The suffix of the key a login's free-model limit is marked under, for OpenCode Go and Token Harbor alike. */
const FREE_LIMIT_SUFFIX = ":free";

/** Whether a limit key is a login's free-model limit, the ":free" key, rather than the login's own. */
export const isFreeLimitKey = (key: string): boolean => key.endsWith(FREE_LIMIT_SUFFIX);

/** What the limit key needs of pi's model registry: the base URL of an account's model. */
export type ModelLookup = { find(provider: string, id: string): { baseUrl?: string } | undefined };

/**
 * The key a model's usage limit is marked under. Every account has one limit for all its models, so
 * its key is its name; OpenCode Go and Token Harbor each have two, the paid (or Pass) limit and the
 * free-model limit, so their free models are marked under "<account>:free" and leave the paid key
 * alone, and the paid models leave the free key alone. A login's kind is its models' base URL,
 * never its name: OpenCode Go's free models' ids end in "-free", Token Harbor's in ":free".
 */
export const limitKeyOf = (registry: ModelLookup, account: string, model: string): string => {
	const baseUrl = registry.find(account, model)?.baseUrl ?? "";

	const freeModel =
		(baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX) && model.endsWith("-free")) ||
		(baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX) && model.endsWith(FREE_LIMIT_SUFFIX));

	return freeModel ? `${account}${FREE_LIMIT_SUFFIX}` : account;
};

/** A limit key in words: an account's name, or "<account>'s free-model limit" for its ":free" key, which is no account. */
export const limitLabel = (key: string): string => (isFreeLimitKey(key) ? `${key.slice(0, -FREE_LIMIT_SUFFIX.length)}'s free-model limit` : key);

/** The wall clock a time zone shows at an instant, in pieces. */
const zoneParts = (date: Date, timeZone: string): ZoneParts => {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	}).formatToParts(date);

	const part = (type: string): number => Number(parts.find((piece) => piece.type === type)?.value);

	return {
		year: part("year"),
		month: part("month"),
		day: part("day"),
		hour: part("hour"),
		minute: part("minute"),
		second: part("second"),
	};
};

/** How far the zone's clock is from UTC at an instant, in milliseconds. */
const zoneOffset = (date: Date, timeZone: string): number => {
	const parts = zoneParts(date, timeZone);

	return (
		Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) -
		Math.floor(date.getTime() / 1000) * 1000
	);
};

/** The instant at which the zone's clock reads this wall time. */
const zonedTime = (year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date => {
	const wall = Date.UTC(year, month - 1, day, hour, minute);
	let at = wall - zoneOffset(new Date(wall), timeZone);
	// A second pass lands the right side of a daylight-saving change.
	at = wall - zoneOffset(new Date(at), timeZone);

	return new Date(at);
};

/**
 * The time zone a message names in parentheses, when it names a real one, else this Mac's
 * zone: a parenthesis with a slash in it is not necessarily a time zone.
 */
const zoneOf = (message: string): string => {
	const local = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
	const named = /\(([A-Za-z]+\/[A-Za-z_+-]+)\)/.exec(message)?.[1];

	if (!named) {return local;}

	try {
		new Intl.DateTimeFormat("en-US", { timeZone: named });

		return named;
	} catch {
		return local;
	}
};

/** One letter of a reset length, d, h, m or s, in milliseconds. */
const unitMs = (unit: string): number => {
	switch (unit.toLowerCase()) {
		case "d": return 86_400_000;
		case "h": return 3_600_000;
		case "m": return 60_000;
		default: return 1000;
	}
};

/**
 * The length a message says usage comes back in, "resets in 1d 4h", "resets in 16h 9m" or
 * Antigravity's run-together "resets in 153h38m14s", in milliseconds: days, hours, minutes and
 * seconds in any combination. Undefined when it names none.
 */
const resetLengthOf = (message: string): number | undefined => {
	const named = /resets?\s+in\s+((?:\d+\s*[dhms](?![a-z])\s*)+)/i.exec(message)?.[1];

	if (!named) {return undefined;}

	let total = 0;

	for (const part of named.matchAll(/(\d+)\s*([dhms])(?![a-z])/gi)) {
		total += Number(part[1]) * unitMs(part[2]);
	}

	return total;
};

/**
 * The length pi's own Codex wording names, "Try again in ~29 min.", "try again in 12s": one
 * number and one unit (m/min/minutes, s/sec/seconds, h/hour/hours), in milliseconds.
 * Undefined when it names none.
 */
const tryAgainLengthOf = (message: string): number | undefined => {
	const match = /try again in\s*~?\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|seconds?|secs?|s|hours?|h)\b/i.exec(message);

	if (!match) {return undefined;}

	const value = Number(match[1]);
	const unit = match[2].toLowerCase();

	return unit.startsWith("h") ? value * 3_600_000 : unit.startsWith("s") ? value * 1000 : value * 60_000;
};

/**
 * When usage comes back, when the provider's message names a time: an ISO time, a length
 * usage resets in, pi's "Try again in ~N min." length, or a clock time in the zone the
 * message names. Undefined when it names none, so the caller can tell a given time from
 * the DEFAULT_RESET guess.
 */
const resetNamedIn = (message: string, now: number): number | undefined => {
	// An ISO time in the text is exact, so it wins: Muse Code's refusal names its reset this way
	// ("Your usage window resets at 2026-12-20T19:36:00.000Z."), since its structured reset field
	// never reaches pi through the bridge.
	const iso = /resets?\s+at\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\b/i.exec(message)?.[1];

	if (iso !== undefined) {
		const at = Date.parse(iso);

		if (Number.isFinite(at)) {return at;}
	}

	const length = resetLengthOf(message);

	if (length !== undefined) {return now + length;}

	const tryAgain = tryAgainLengthOf(message);

	if (tryAgain !== undefined) {return now + tryAgain;}

	const clock = /resets?(?:\s+at)?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)/i.exec(message);

	if (!clock) {return undefined;}

	const timeZone = zoneOf(message);
	const today = zoneParts(new Date(now), timeZone);
	const hour = (Number(clock[1]) % 12) + (clock[3].toLowerCase() === "pm" ? 12 : 0);
	const minute = Number(clock[2]);
	let at = zonedTime(today.year, today.month, today.day, hour, minute, timeZone);

	if (at.getTime() <= now) {at = zonedTime(today.year, today.month, today.day + 1, hour, minute, timeZone);}

	return at.getTime();
};

/** Why a provider refused a request, as pi-chains names it: a spent window, a workspace out of credits, or a workspace at its spending cap. */
export type UsageLimitReason = "window" | "credits" | "spending_cap";

/** Whether a mark's reset time was given by the provider or guessed by pi-chains (DEFAULT_RESET). */
export type ResetSource = "given" | "guessed";

/** One description of a refusal: when the login is tried again, whether that time was given or guessed, why it was refused, and the provider's raw reason name where it gave one. */
export type UsageLimitDescription = {
	resetsAt: number;
	resetSource: ResetSource;
	reason: UsageLimitReason | undefined;
	rawReason: string | undefined;
};

/** One usage window a refusal reports: how much of it is spent, in percent, and when it resets, where it names a reset time. */
export type RefusalWindow = { percent: number; resetsAt: number | undefined };

/**
 * The reason pi-chains makes of a provider's raw reason name: Codex's rate-limit-reached
 * types name a spent window (rate_limit_reached), a workspace out of credits
 * (workspace_owner_credits_depleted, workspace_member_credits_depleted) or a workspace at
 * its spending cap (workspace_owner_usage_limit_reached,
 * workspace_member_usage_limit_reached); its spend-limit and credit error codes name the
 * same two. A name pi-chains does not know is a spent window, so a new word from a
 * provider never stops a Chain. Undefined when the provider gave no raw name.
 */
export const usageLimitReasonOf = (rawReason: string | undefined): UsageLimitReason | undefined => {
	if (rawReason === undefined) {return undefined;}

	if (rawReason === "workspace_owner_credits_depleted" || rawReason === "workspace_member_credits_depleted" || rawReason === "credit_balance_exhausted" || rawReason === "insufficient_quota") {return "credits";}

	if (rawReason === "workspace_owner_usage_limit_reached" || rawReason === "workspace_member_usage_limit_reached" || rawReason === "spend_limit_reached") {return "spending_cap";}

	return "window";
};

/**
 * One refusal described: when the login is tried again, whether the time was given or
 * guessed, and why. The time is chosen from the most exact source to the least: the reset
 * time in the refusal itself; else the reset of a window the same refusal reports as
 * full (100 percent or more) and names a reset for, the latest when several full windows
 * name one; else a time the error text names; else DEFAULT_RESET from now, a guess. A
 * time that is not ahead of now — pi's own "Try again in ~0 min." when a reset is seconds
 * away, or a resets_at this Mac's clock has passed — is no hold at all: the mark would be
 * expired as written and the same login refused again and again, so such a time falls
 * through to the next source like a time never named. A workspace out of credits or at its
 * spending cap is not held back by a window, so it always takes the guess, even when the
 * refusal also names a window's reset.
 */
export const usageLimitDescription = (input: {
	message: string;
	now: number;
	resetsAt?: number;
	windows?: ReadonlyArray<RefusalWindow>;
	rawReason?: string;
}): UsageLimitDescription => {
	const rawReason = input.rawReason?.trim() || undefined;
	const reason = usageLimitReasonOf(rawReason);

	if (reason === "credits" || reason === "spending_cap") {
		return { resetsAt: input.now + DEFAULT_RESET, resetSource: "guessed", reason, rawReason };
	}

	if (input.resetsAt !== undefined && Number.isFinite(input.resetsAt) && input.resetsAt > input.now) {
		return { resetsAt: input.resetsAt, resetSource: "given", reason, rawReason };
	}

	const fullResetsAt = (input.windows ?? [])
		.filter((window): window is RefusalWindow & { resetsAt: number } => window.percent >= 100 && window.resetsAt !== undefined && window.resetsAt > input.now)
		.reduce<number | undefined>((latest, window) => (latest === undefined || window.resetsAt > latest ? window.resetsAt : latest), undefined);

	if (fullResetsAt !== undefined) {return { resetsAt: fullResetsAt, resetSource: "given", reason, rawReason };}

	const named = resetNamedIn(input.message, input.now);

	if (named !== undefined && named > input.now) {return { resetsAt: named, resetSource: "given", reason, rawReason };}

	return { resetsAt: input.now + DEFAULT_RESET, resetSource: "guessed", reason, rawReason };
};

/** A header set by lower-case name, because header names arrive in any case. */
export const headersByLowerCaseName = (headers: Record<string, string>): Record<string, string> =>
	Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

/** The raw reason name a header or an error body carries, where it carries a readable one: an empty value is no name. */
const rawReasonNameOf = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** The provider's raw reason name a header set carries: Codex's x-codex-rate-limit-reached-type, where it sends one. */
export const rawReasonOfHeaders = (headers: Record<string, string>): string | undefined =>
	rawReasonNameOf(headersByLowerCaseName(headers)["x-codex-rate-limit-reached-type"]);

/** What a Codex refusal event carries that a refusal description needs: its reset time, its headers, and its raw reason name and reason. */
export type CodexRefusal = {
	resetsAt: number | undefined;
	status: number;
	headers: Record<string, string>;
	rawReason: string | undefined;
	reason: UsageLimitReason | undefined;
};

/** An epoch time in milliseconds, from the epoch seconds (or milliseconds already) a provider names. Undefined for anything but a positive number. */
export const epochMsOf = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value > 10_000_000_000 ? value : value * 1000) : undefined;

/**
 * A Codex refusal event as the published client reads it (tests/fixtures/codex-refusal.json
 * says where the shape came from): a wrapped error event, { type: "error", status,
 * error: { type, code, message, resets_at, ... }, headers }, or a failed response,
 * { type: "response.failed", response: { error, ... } }, with the rate-limit headers
 * beside the error or inside it. Undefined for any other event, and for an error event
 * with no nested error object, which carries nothing pi-chains cannot read in the error
 * text. Header values are the strings a header carries, as the published client converts
 * JSON header values. The event itself is never kept: only these fields leave this reader.
 */
export const codexRefusalOf = (data: unknown, now: number): CodexRefusal | undefined => {
	if (!isObject(data) || typeof data.type !== "string") {return undefined;}

	let error: unknown;
	let besideHeaders: unknown;

	if (data.type === "error") {
		error = data.error;
		besideHeaders = data.headers;
	} else if (data.type === "response.failed" && isObject(data.response)) {
		error = data.response.error;
		besideHeaders = data.response.headers;
	} else {
		return undefined;
	}

	if (!isObject(error)) {return undefined;}

	const headers: Record<string, string> = {};

	for (const source of [error.headers, besideHeaders]) {
		if (!isObject(source)) {continue;}

		for (const [name, value] of Object.entries(source)) {
			if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {headers[name] = String(value);}
		}
	}

	let resetsAt = epochMsOf(error.resets_at);

	if (resetsAt === undefined && typeof error.resets_in_seconds === "number" && Number.isFinite(error.resets_in_seconds) && error.resets_in_seconds >= 0) {
		resetsAt = now + Math.round(error.resets_in_seconds * 1000);
	}

	// The raw reason name, most specific first: the rate-limit-reached-type header, else
	// the error body's code, else its type (the plain published shape names only
	// type: "usage_limit_reached"). A name pi-chains does not know is kept as the raw
	// name and read as a full window, so the next odd refusal can be explained from the log.
	const rawReason = rawReasonOfHeaders(headers) ?? rawReasonNameOf(error.code) ?? rawReasonNameOf(error.type);
	const status = typeof data.status === "number" && Number.isFinite(data.status) ? data.status : 429;

	return { resetsAt, status, headers, rawReason, reason: usageLimitReasonOf(rawReason) };
};

export const isUsageLimit = (message: string): boolean => USAGE_LIMIT_MESSAGES.some((pattern) => pattern.test(message));

/** Token Harbor's allowance check as read: whether the Pass allowance and the free allowance are spent, and when both reset. */
export type TokenHarborAllowance = { planExhausted: boolean; freeExhausted: boolean; resetAt: number | undefined };

/**
 * One answer of Token Harbor's allowance check: its two spent flags and reset time, each read only
 * when it has the documented shape (a true flag is spent, an unreadable reset time is undefined).
 * Undefined when the answer is not a JSON object at all.
 */
const readTokenHarborAllowance = (payload: unknown): TokenHarborAllowance | undefined => {
	if (!isObject(payload)) {return undefined;}

	const resetAt = typeof payload.reset_at === "string" ? Date.parse(payload.reset_at) : Number.NaN;

	return {
		planExhausted: payload.plan_exhausted === true,
		freeExhausted: payload.exhausted === true,
		resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
	};
};

/**
 * Token Harbor's free allowance check, fetched with the login's own key: GET
 * https://tokenharbor.ai/api/cli/free-tier answers with plan_exhausted (the Pass allowance is
 * spent), exhausted (the free allowance, for models whose id ends in ":free", is spent) and
 * reset_at, when both come back. Undefined when the key cannot be had, the fetch fails or times
 * out, or the answer cannot be read: the caller then treats the failure as an ordinary one,
 * exactly as it does when both allowances have room. It bounds itself with
 * TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS, so a caller just awaits it. It reads no ctx: the key lookup
 * is the caller's, started while its ctx is live.
 */
export const fetchTokenHarborAllowance = async (apiKeyLookup: Promise<string | undefined>): Promise<TokenHarborAllowance | undefined> => {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS);

	try {
		const apiKey = await apiKeyLookup;

		if (!apiKey) {return undefined;}

		const response = await fetch(TOKEN_HARBOR_ALLOWANCE_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: controller.signal,
		});

		if (!response.ok) {return undefined;}

		return readTokenHarborAllowance(await response.json());
	} catch {
		return undefined;
	} finally {
		clearTimeout(timeout);
	}
};
