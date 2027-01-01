/**
 * The OpenRouter provider part of the usage reader: one login for each OpenRouter key pi
 * holds, checked against OpenRouter's credits address with that login's own key. OpenRouter
 * is paid down, so a login reports a balance instead of windows: what is left of what was
 * bought, in dollars. The window an early move watches is declared
 * here as the balance itself — there is no window to watch — so a caller reading
 * `watchWindowId` is told `balance` and looks at the balance instead.
 *
 * A login counts as OpenRouter's in either of two ways. Its own stored key in pi's
 * login file beginning `sk-or-` (once its variables are interpolated, which runs
 * nothing) is OpenRouter's own key, so the login counts whatever its address. Otherwise
 * the address it uses decides: the base URL pi's model list gives the provider itself
 * where it gives one, otherwise every address known for the login (see
 * `baseUrlsOfLogin` in lib/usage/api-key.mjs), which must be OpenRouter's own
 * (https://openrouter.ai, alone or followed by `/` and more). A login sent to another
 * address that way is neither listed nor checked, wherever its key stands in the model
 * list or the environment, even where pi's stored catalogue still lists OpenRouter's
 * own address for it — a missing number costs less than another service's key sent to
 * OpenRouter. The built-in `openrouter` login (including pi's own browser sign-in,
 * whose stored credential's `access` is the permanent key pi spends as its apiKey)
 * counts by its name alone only where no address is known for it. Each counted login
 * needs a key standing somewhere pi reads one. Which key is spent is pi's order: the
 * stored credential first, then the model-list `apiKey`, then — for the built-in login
 * named `openrouter` only — the `OPENROUTER_API_KEY` environment variable, which is
 * that login's key and no other login's. A second login given only as a command,
 * whose name does not say OpenRouter and which has no OpenRouter address, is
 * not recognised: looking
 * for it would mean running every login's command, which finding a login never does.
 * Finding a login runs no program; a key is resolved only when its login is checked.
 * One login's refused or unreadable key is that login's own signed-out or failed
 * check, never another's.
 *
 * The key is only ever read, never refreshed, changed or written, and never reaches an
 * output or the saved file. The address comes from PI_CHAINS_OPENROUTER_USAGE_URL when
 * set (a stand-in service in tests), else OpenRouter's credits address. A reply with no
 * readable credits or usage is a failed check.
 */
import { baseUrlsOfLogin, entryEnvOf, entryKeyOf, keyProblemOutcome, resolveLoginKey, templateValueOf } from "../api-key.mjs";
import { isObject } from "../../files.mjs";

/** OpenRouter's credits address: one key's bought credits and spent usage, in dollars. */
const DEFAULT_USAGE_URL = "https://openrouter.ai/api/v1/credits";

/** Whether one base URL is OpenRouter's own: its address alone or followed by `/` and more. */
const isOpenRouterBaseUrl = (baseUrl) => baseUrl === "https://openrouter.ai" || baseUrl.startsWith("https://openrouter.ai/");

/** The environment variable that is itself the built-in OpenRouter login's key. */
const ENV_KEY_NAME = "OPENROUTER_API_KEY";

/** Whether a login's own stored key in pi's login file begins `sk-or-`: a literal key (or a sign-in's access), or a template resolving to one — resolving a template runs nothing, and a command is not run to find out, so a command key never counts this way. */
const storedKeyIsOpenRouter = (name, context) => {
	const entry = context.authByName.get(name);
	const raw = entryKeyOf(entry);

	if (raw === undefined) {
		return false;
	}

	return raw.startsWith("sk-or-") || (!raw.startsWith("!") && templateValueOf(raw, context.env, entryEnvOf(entry))?.startsWith("sk-or-") === true);
};

/** The OpenRouter provider part: one login per OpenRouter key pi holds, watched by its balance. */
export const openRouterProvider = {
	id: "openrouter",
	watchWindowId: "balance",
	answersCarryUsage: false,

	findLogins: async (context) => {
		const envKey = context.env[ENV_KEY_NAME];
		const hasEnvKey = envKey !== undefined && envKey.length > 0;

		const candidates = new Set([...context.baseUrlsByProvider.keys(), ...context.modelProviders.keys(), ...context.authByName.keys()]);

		if (hasEnvKey) {
			candidates.add("openrouter");
		}

		const names = new Set();

		for (const name of candidates) {
			const baseUrls = baseUrlsOfLogin(context, name);

			const counts =
				storedKeyIsOpenRouter(name, context) ||
				(baseUrls.length > 0 ? baseUrls.some(isOpenRouterBaseUrl) : name === "openrouter");

			if (!counts) {
				continue;
			}

			const hasKeyStanding =
				entryKeyOf(context.authByName.get(name)) !== undefined ||
				context.modelProviders.get(name)?.apiKey !== undefined ||
				(name === "openrouter" && hasEnvKey);

			if (hasKeyStanding) {
				names.add(name);
			}
		}

		const sorted = [...names].sort((left, right) => left.localeCompare(right));

		return sorted.map((name) => ({ id: `openrouter:${name}`, piLogins: [name], name }));
	},

	check: async (login, context) => {
		const name = login.name ?? "";
		// OPENROUTER_API_KEY is the built-in login's key only: no other login is ever
		// checked with it.
		const resolved = await resolveLoginKey(context, name, name === "openrouter" ? { envName: ENV_KEY_NAME } : {});
		const problem = keyProblemOutcome(resolved, "OpenRouter", "no OpenRouter key in pi's auth.json or model list");

		if (problem !== undefined) {
			return problem;
		}

		const url = context.env.PI_CHAINS_OPENROUTER_USAGE_URL || DEFAULT_USAGE_URL;

		const fetched = await context.fetchJson(url, {
			Authorization: `Bearer ${resolved.key}`,
			Accept: "application/json",
		});

		if (!("body" in fetched)) {
			return fetched;
		}

		const data = isObject(fetched.body) ? fetched.body.data : undefined;

		if (
			!isObject(data) ||
			typeof data.total_credits !== "number" ||
			!Number.isFinite(data.total_credits) ||
			typeof data.total_usage !== "number" ||
			!Number.isFinite(data.total_usage)
		) {
			return { state: "failed", reason: "the OpenRouter reply had no balance" };
		}

		return {
			state: "good",
			windows: [],
			balance: {
				remaining: data.total_credits - data.total_usage,
				totalCredits: data.total_credits,
				totalUsage: data.total_usage,
			},
		};
	},
};
