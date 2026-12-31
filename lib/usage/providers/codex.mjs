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
		const fetched = await context.fetchJson(url, headers);

		if (!("body" in fetched)) {
			return fetched;
		}

		const rateLimit = isObject(fetched.body) ? fetched.body.rate_limit : undefined;

		if (!isObject(rateLimit)) {
			return { state: "failed", reason: "the Codex reply had no usage windows" };
		}

		// Each length is looked up across both slots: the slot a reply puts a window in
		// never decides which window it is.
		const windows = WINDOWS.flatMap(([seconds, id]) => {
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
		});

		if (windows.length === 0) {
			return { state: "failed", reason: "the Codex reply had no usage windows" };
		}

		const outcome = { state: "good", windows };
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
