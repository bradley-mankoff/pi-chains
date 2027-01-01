/**
 * The Codex provider part of the usage reader: one login for each ChatGPT seat pi holds —
 * the built-in `openai-codex` login and every `codex-<name>` login a seats extension adds —
 * checked against ChatGPT's backend usage address with that seat's own access token. The
 * menu-bar app read these seats the same way, from the same login file; this part answers
 * in its place, with the numbers it showed: the five-hour and weekly windows, the plan the
 * reply names, and the seat's email as its account name.
 *
 * A seat is known by its pi login name alone (`openai-codex`, or a name starting
 * `codex-`), never by what its token holds. The token is only ever read, never refreshed,
 * changed or written: refreshing it here would rotate pi's own refresh token and could
 * sign pi out, so an expired seat is signed out and no request is made for it. The seat's
 * account id from pi's entry, where it stands one, rides as ChatGPT-Account-Id, as
 * the menu-bar app sent it. The address comes from PI_CHAINS_CODEX_USAGE_URL when set (a stand-in
 * service in tests), else ChatGPT's.
 *
 * Beside the usage request, with the same headers, a check also reads the address that lists
 * the seat's banked resets — a GET of it, and only ever a GET of that listing address, because
 * the address under it that spends one must never be asked. Only resets whose status is
 * available are carried (with no title, a reset is called "Reset"); the reader keeps them
 * with the windows, drops those past their expiry and orders them soonest first. The usage
 * reply is the reading, stamped when it arrives: the listing, asked beside it, is given at
 * most a second after that reply to land and is then stopped and carries nothing, so a
 * listing that fails, hangs or is refused delays this answer by at most that second, never
 * re-dates the reading, leaves the last known resets saved and parks nothing. The seat's
 * note is Codex's own words from the usage reply: its upsell description where it gives one,
 * else "Limit reached." where the reply says the limit is reached, else none. Where the
 * reply names no window that can be identified by its length — the upsell reply whose
 * windows carry no length at all, for instance — the check still fails for want of windows
 * and the last saved windows stand, but the note and any resets that land beside it are
 * carried all the same, just when the person needs them.
 *
 * A window is known by its length, never by its position in the reply: the window whose
 * `limit_window_seconds` is 18000 (five hours) prints as `five_hour`, and the one whose
 * length is 604800 (a week) as `weekly`, whichever slot the reply lists each in. A length
 * nobody knows is left out rather than guessed at, and a window with no readable percent
 * or reset time is kept or left out on its percent alone, its reset unknown. The window an
 * early move watches is the five-hour one, declared here as a fact of the provider.
 *
 * The account name is the seat's email from the profile claim of its own access token —
 * pi stores no email — read where the token carries one in the shape a JWT carries it,
 * and left unknown where it does not, as the menu-bar app left it to the login name. No token,
 * JWT payload or account id ever reaches an output or the saved file; the email is the
 * account name the schema carries for this seat.
 */
import { isObject } from "../../files.mjs";
import { resetMsOf } from "../reset-time.mjs";

/** ChatGPT's backend usage address: one seat's rate-limit windows for its access token. */
const DEFAULT_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

/** ChatGPT's address listing a seat's banked resets: read with a GET beside the usage request, and never asked in any other way. */
const DEFAULT_RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";

/** How long, after the usage reply lands, the resets listing beside it is given to land before it is stopped and carries nothing. */
const RESETS_GRACE_MS = 1000;

/** What the listing's race settles with where the grace ran out first. */
const RESETS_TIMED_OUT = Symbol("resets listing given up on");

/** The window lengths Codex reports, in seconds, and the schema ids they print under, in display order: five hours, then a week. */
const WINDOWS = [
	[18_000, "five_hour"],
	[604_800, "weekly"],
];

/** The email a seat's access token carries in its JWT profile claim, or undefined when the token is no readable JWT or holds none. */
const emailOf = (token) => {
	if (typeof token !== "string") {
		return undefined;
	}

	const payload = token.split(".")[1];

	if (payload === undefined || payload.length === 0) {
		return undefined;
	}

	let claims;

	try {
		const base64 = payload.replaceAll("-", "+").replaceAll("_", "/");
		const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);

		claims = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
	} catch {
		return undefined;
	}

	if (!isObject(claims)) {
		return undefined;
	}

	const profile = claims["https://api.openai.com/profile"];

	if (!isObject(profile) || typeof profile.email !== "string" || profile.email.length === 0) {
		return undefined;
	}

	return profile.email;
};

/**
 * One resets listing reply as banked resets — each available entry's title as it stands
 * (empty where the entry carries none; the reader names those "Reset") and expiry in epoch
 * milliseconds, or null where it gives none — or undefined where the reply holds no credits
 * list at all, so a listing that cannot be read carries no resets and the last known ones
 * stand. Nothing else from an entry (its id above all) is carried.
 */
const resetCreditsOf = (body) => {
	if (!isObject(body) || !Array.isArray(body.credits)) {
		return undefined;
	}

	const credits = [];

	for (const credit of body.credits) {
		if (!isObject(credit) || credit.status !== "available") {
			continue;
		}

		credits.push({
			title: typeof credit.title === "string" ? credit.title : "",
			expiresAt: resetMsOf(credit.expires_at),
		});
	}

	return credits;
};

/**
 * The seat's note from its usage reply: the upsell description where the reply gives a
 * non-empty one, else "Limit reached." where the reply says the limit is reached, else
 * null. Shared reading with the menu-bar app, which shows the same words.
 */
const noteOf = (body, rateLimit) => {
	const upsell = isObject(body) ? body.rate_limit_upsell : undefined;
	const description = isObject(upsell) ? upsell.description : undefined;

	if (typeof description === "string" && description.trim().length > 0) {
		return description;
	}

	return isObject(rateLimit) && rateLimit.limit_reached === true ? "Limit reached." : null;
};

/** The Codex provider part: one login per ChatGPT seat in pi's login file, watched by its five-hour window. */
export const codexProvider = {
	id: "codex",
	watchWindowId: "five_hour",

	findLogins: async (context) => {
		const names = [...context.authByName.keys()]
			.filter((name) => name === "openai-codex" || name.startsWith("codex-"))
			.sort((left, right) => left.localeCompare(right));

		return names.map((name) => ({ id: `codex:${name}`, piLogins: [name], name }));
	},

	check: async (login, context) => {
		const entry = context.authByName.get(login.name ?? "");
		const token = typeof entry?.access === "string" && entry.access.length > 0 ? entry.access : undefined;

		if (token === undefined) {
			return { state: "signed-out", reason: "no Codex token in pi's auth.json" };
		}

		const expires = typeof entry?.expires === "number" && Number.isFinite(entry.expires) ? entry.expires : undefined;

		if (expires !== undefined && expires <= context.now()) {
			return { state: "signed-out", reason: "the Codex token has expired" };
		}

		const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };

		if (typeof entry?.accountId === "string" && entry.accountId.length > 0) {
			headers["ChatGPT-Account-Id"] = entry.accountId;
		}

		const url = context.env.PI_CHAINS_CODEX_USAGE_URL || DEFAULT_USAGE_URL;
		const resetsUrl = context.env.PI_CHAINS_CODEX_RESET_CREDITS_URL || DEFAULT_RESET_CREDITS_URL;

		// The resets listing is asked beside the usage request with the same headers, under
		// a stop signal of this check's own: where the usage request itself fails it is
		// stopped at once, and where that reply lands it is given at most RESETS_GRACE_MS
		// to land beside it (below) and stopped then — even where the reply names no
		// window that can be identified, so its note and any landed resets are carried.
		// Its outcome — failed,
		// refused ("too many requests" included), unanswered or stopped — is never the
		// check's outcome: only a listing that answers carries resets, anything else leaves
		// the last known ones saved and parks nothing.
		const resetsController = new AbortController();
		const resetsPromise = context.fetchJson(resetsUrl, headers, resetsController.signal);
		const fetched = await context.fetchJson(url, headers);

		if (!("body" in fetched)) {
			resetsController.abort();

			return fetched;
		}

		const rateLimit = isObject(fetched.body) ? fetched.body.rate_limit : undefined;

		// Each length is looked up across both slots: the slot a reply puts a window in
		// never decides which window it is. A reply whose windows carry no length at all
		// — usage-bar's upsell reply — names no window here and is never placed by slot.
		const windows = isObject(rateLimit)
			? WINDOWS.flatMap(([seconds, id]) => {
					for (const slot of ["primary_window", "secondary_window"]) {
						const window = rateLimit[slot];

						if (!isObject(window) || window.limit_window_seconds !== seconds) {
							continue;
						}

						if (typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)) {
							return [];
						}

						return [{ id, percentUsed: window.used_percent, resetsAt: resetMsOf(window.reset_at) }];
					}

					return [];
				})
			: [];

		// The reading is stamped when the usage reply arrived, not when this check
		// finishes: the listing, asked beside that reply, gets at most the grace to land
		// after it, and is stopped where it has not, so a slow or hung listing neither
		// holds the answer back beyond the grace, nor re-dates the numbers (an answer
		// saved meanwhile keeps its newer percent), nor holds the next check back. The
		// grace is given even where no window could be named below, so the note and any
		// resets that land are carried from that reply too.
		const receivedAt =
			typeof fetched.receivedAt === "number" && Number.isFinite(fetched.receivedAt) ? fetched.receivedAt : context.now();

		let resetsTimer;

		const givenUp = new Promise((resolve) => {
			resetsTimer = setTimeout(() => resolve(RESETS_TIMED_OUT), RESETS_GRACE_MS);
		});

		const resetsFetched = await Promise.race([resetsPromise, givenUp]);

		clearTimeout(resetsTimer);

		let landedResetCredits;

		if (resetsFetched === RESETS_TIMED_OUT) {
			resetsController.abort();
		} else if ("body" in resetsFetched) {
			landedResetCredits = resetCreditsOf(resetsFetched.body);
		}

		if (windows.length === 0) {
			// No window can be named, so the check fails for want of windows and the last
			// saved windows stand beside it in the reader; the note from this reply and
			// any resets that landed beside it ride on the failure and replace the saved
			// ones there, so "out of credits" is never lost on this reply.
			const failed = { state: "failed", reason: "the Codex reply had no usage windows", note: noteOf(fetched.body, rateLimit), receivedAt };

			if (landedResetCredits !== undefined) {
				failed.resetCredits = landedResetCredits;
			}

			return failed;
		}

		const outcome = { state: "good", windows, note: noteOf(fetched.body, rateLimit), receivedAt };

		if (landedResetCredits !== undefined) {
			outcome.resetCredits = landedResetCredits;
		}

		const planType = isObject(fetched.body) ? fetched.body.plan_type : undefined;

		if (typeof planType === "string" && planType.trim().length > 0) {
			outcome.plan = planType.trim();
		}

		const email = emailOf(token);

		if (email !== undefined) {
			outcome.accountName = email;
		}

		return outcome;
	},
};
