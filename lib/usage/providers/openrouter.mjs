/**
 * The OpenRouter provider part of the usage reader: one login for each OpenRouter key pi
 * holds, checked against OpenRouter's credits address with that login's own key. OpenRouter
 * is paid down, so a login reports a balance instead of windows: what is left of what was
 * bought, in dollars. The window an early move watches is declared
 * here as the balance itself — there is no window to watch — so a caller reading
 * `watchWindowId` is told `balance` and looks at the balance instead.
 *
 * A login is found the way pi finds OpenRouter keys: every pi login holding such a
 * key in pi's login file or model list — the built-in `openrouter` login (including
 * pi's own browser sign-in, whose stored credential's `access` is the permanent key
 * pi spends as its apiKey), any other login whose stored key begins `sk-or-` once
 * its variables are interpolated (resolving a `$NAME` reference runs nothing), and any
 * provider in pi's model lists whose models run at OpenRouter's address — each with a
 * key standing somewhere pi reads one. Which key is spent is pi's order: the stored
 * credential first, then the model-list `apiKey`, then the `OPENROUTER_API_KEY`
 * environment variable (itself the built-in login where nothing is stored). A second
 * login given only as a command, under a name and with no address that say OpenRouter,
 * is not recognised: looking for it would mean running every login's command, which
 * finding a login never does. Finding a login runs no program; a key is resolved only
 * when its login is checked. One login's refused or unreadable key is that login's own
 * signed-out or failed check, never another's.
 *
 * The key is only ever read, never refreshed, changed or written, and never reaches an
 * output or the saved file. The address comes from PI_CHAINS_OPENROUTER_USAGE_URL when
 * set (a stand-in service in tests), else OpenRouter's credits address. A reply with no
 * readable credits or usage is a failed check.
 */
import { entryEnvOf, entryKeyOf, keyProblemOutcome, resolveLoginKey, templateValueOf } from "../api-key.mjs";
import { isObject } from "../../files.mjs";

/** OpenRouter's credits address: one key's bought credits and spent usage, in dollars. */
const DEFAULT_USAGE_URL = "https://openrouter.ai/api/v1/credits";

/** The base URL prefix OpenRouter models run under: the base URL decides, never a login's name alone. */
const OPENROUTER_BASE_URL_PREFIX = "https://openrouter.ai/";

/** The environment variable that is itself the built-in OpenRouter login's key. */
const ENV_KEY_NAME = "OPENROUTER_API_KEY";

/** Whether a pi login name stands for an OpenRouter login on the evidence that needs no key read: its own name, its models' base URL, its model-list entry's address, or a literal key already beginning `sk-or-`. */
const looksLikeOpenRouter = (name, context) => {
	if (name === "openrouter") {
		return true;
	}

	const modelEntry = context.modelProviders.get(name);

	if (modelEntry?.baseUrl?.startsWith(OPENROUTER_BASE_URL_PREFIX) === true) {
		return true;
	}

	if ([...(context.baseUrlsByProvider.get(name) ?? [])].some((baseUrl) => baseUrl.startsWith(OPENROUTER_BASE_URL_PREFIX))) {
		return true;
	}

	const entry = context.authByName.get(name);
	const raw = entryKeyOf(entry);

	if (raw === undefined) {
		return false;
	}

	// A literal key (or a sign-in's access) beginning sk-or- is OpenRouter's. A template
	// resolving to one is too, and resolving it runs nothing; a command is not run to
	// find out, so a command-only alias with no OpenRouter name or address is left out.
	return raw.startsWith("sk-or-") || (!raw.startsWith("!") && templateValueOf(raw, context.env, entryEnvOf(entry))?.startsWith("sk-or-") === true);
};

/** The OpenRouter provider part: one login per OpenRouter key pi holds, watched by its balance. */
export const openRouterProvider = {
	id: "openrouter",
	watchWindowId: "balance",
	answersCarryUsage: false,

	findLogins: async (context) => {
		const names = new Set();

		for (const [name, baseUrls] of context.baseUrlsByProvider) {
			if (
				[...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENROUTER_BASE_URL_PREFIX)) &&
				(entryKeyOf(context.authByName.get(name)) !== undefined || context.modelProviders.get(name)?.apiKey !== undefined)
			) {
				names.add(name);
			}
		}

		for (const [name, modelEntry] of context.modelProviders) {
			if (modelEntry.baseUrl?.startsWith(OPENROUTER_BASE_URL_PREFIX) === true && modelEntry.apiKey !== undefined) {
				names.add(name);
			}
		}

		for (const name of context.authByName.keys()) {
			if (entryKeyOf(context.authByName.get(name)) !== undefined && looksLikeOpenRouter(name, context)) {
				names.add(name);
			}
		}

		const envKey = context.env[ENV_KEY_NAME];

		if (envKey !== undefined && envKey.length > 0) {
			names.add("openrouter");
		}

		const sorted = [...names].sort((left, right) => left.localeCompare(right));

		return sorted.map((name) => ({ id: `openrouter:${name}`, piLogins: [name], name }));
	},

	check: async (login, context) => {
		const resolved = await resolveLoginKey(context, login.name ?? "", { envName: ENV_KEY_NAME });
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
