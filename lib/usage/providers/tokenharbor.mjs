/**
 * The Token Harbor provider part of the usage reader: one login for each Token Harbor
 * provider in pi's model list, checked against Token Harbor's allowance address with that
 * login's own key. A login shows its weekly Pass allowance — the percent of the Pass used
 * and when it resets — and apart from it, whether the separate free allowance for models
 * whose id ends in `:free` is spent, with the time that allowance comes back: the one
 * `reset_at` the allowance answer gives for both. The plan name the reply gives (`plan_name`)
 * is the login's plan, as the menu-bar app showed it as the card's subtitle. The window an early
 * move watches is the weekly Pass one, declared here as a fact of the provider.
 *
 * A Token Harbor login is known by its models' base URL starting with
 * `https://tokenharbor.ai/`, never by its name, in pi's model list (its models.json, and
 * any model list pi keeps beside it) — so a lookalike address that merely starts alike is
 * not one, and a second login under another name works the same. A provider with no key
 * standing anywhere pi reads one is left out of the reported logins, as the menu-bar app
 * left it out: it is no sign-in on this Mac. One pi registered at run time with no key
 * standing anywhere is still found as an account-only login (pi-chains-okq.24.14: the
 * Chain extension names a hand-picked Token Harbor model by it, showing usage unknown;
 * the reader neither reports nor checks it). Finding a login reads no key and runs no program.
 *
 * The key is found the way pi finds it, in pi's order: its stored login-file credential
 * first, then the model list's `apiKey` — each read as pi reads a stored value (a literal
 * with `$NAME`/`${NAME}` references interpolated, a stored `env` object supplying its
 * variables first, or a `!command` whose output is the key). The key is only ever read,
 * never refreshed, changed or written, and never reaches an output or the saved file; one
 * login's refused or unreadable key is that login's own signed-out or failed check. The
 * address comes from PI_CHAINS_TOKEN_HARBOR_USAGE_URL when set (a stand-in service in
 * tests), else Token Harbor's allowance address.
 *
 * The free allowance's percent used (`used_pct`), where the reply gives one, rides beside
 * its spent flag so the history can keep it as it keeps a window's percent; the printed
 * entry shows the spent flag itself, apart from the Pass percent. The Pass's own spent
 * flag (`plan_exhausted`), where the reply gives one, rides beside the Pass window the
 * same way, so a spent Pass is told even where its percent reads below 100. A reply with
 * no readable Pass percent is a failed check.
 */
import { entryKeyOf, keyProblemOutcome, resolveLoginKey } from "../api-key.mjs";
import { isObject } from "../../files.mjs";
import { resetMsOf } from "../reset-time.mjs";

/** Token Harbor's allowance address: the Pass's percent used, whether each allowance is spent, and when both reset. */
const DEFAULT_USAGE_URL = "https://tokenharbor.ai/api/cli/free-tier";

/** The base URL prefix Token Harbor models run under: the base URL decides, never a login's name. */
const TOKEN_HARBOR_BASE_URL_PREFIX = "https://tokenharbor.ai/";

/** The Token Harbor provider part: one login per Token Harbor provider in pi's model lists, watched by its weekly Pass window. */
export const tokenHarborProvider = {
	id: "tokenharbor",
	watchWindowId: "weekly",
	answersCarryUsage: false,

	findLogins: async (context) => {
		const names = new Set();

		const hasKeySource = (name) =>
			entryKeyOf(context.authByName.get(name)) !== undefined || context.modelProviders.get(name)?.apiKey !== undefined;

		for (const [name, modelEntry] of context.modelProviders) {
			if (modelEntry.baseUrl?.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX) === true && hasKeySource(name)) {
				names.add(name);
			}
		}

		for (const [name, baseUrls] of context.baseUrlsByProvider) {
			if ([...baseUrls].some((baseUrl) => baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) && hasKeySource(name)) {
				names.add(name);
			}
		}

		const sorted = [...names].sort((left, right) => left.localeCompare(right));

		const logins = sorted.map((name) => ({ id: `tokenharbor:${name}`, piLogins: [name], name }));

		// A provider pi registered at run time on this base URL, with no key standing
		// anywhere, stands as an account-only login beside the reported ones (see the
		// header): named for a hand-picked model's footer, never reported or checked.
		const accountNames = [...context.registeredProviders]
			.filter(
				(name) =>
					!names.has(name) &&
					[...(context.baseUrlsByProvider.get(name) ?? [])].some((baseUrl) => baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)),
			)
			.sort((left, right) => left.localeCompare(right));

		for (const name of accountNames) {
			logins.push({ id: `tokenharbor:${name}`, piLogins: [name], name, accountOnly: true });
		}

		return logins;
	},

	check: async (login, context) => {
		const resolved = await resolveLoginKey(context, login.name ?? "");
		const problem = keyProblemOutcome(resolved, "Token Harbor", "no Token Harbor key in pi's auth.json or model list");

		if (problem !== undefined) {
			return problem;
		}

		const url = context.env.PI_CHAINS_TOKEN_HARBOR_USAGE_URL || DEFAULT_USAGE_URL;

		const fetched = await context.fetchJson(url, {
			Authorization: `Bearer ${resolved.key}`,
			Accept: "application/json",
		});

		if (!("body" in fetched)) {
			return fetched;
		}

		if (!isObject(fetched.body) || typeof fetched.body.plan_used_pct !== "number" || !Number.isFinite(fetched.body.plan_used_pct)) {
			return { state: "failed", reason: "the Token Harbor reply had no Pass allowance" };
		}

		const resetsAt = resetMsOf(fetched.body.reset_at);
		const spent = fetched.body.exhausted === true ? true : fetched.body.exhausted === false ? false : null;

		const freePercent =
			typeof fetched.body.used_pct === "number" && Number.isFinite(fetched.body.used_pct) ? fetched.body.used_pct : null;

		const outcome = {
			state: "good",
			windows: [{ id: "weekly", percentUsed: fetched.body.plan_used_pct, resetsAt }],
			planExhausted: fetched.body.plan_exhausted === true ? true : fetched.body.plan_exhausted === false ? false : null,
			freeAllowance: { spent, percentUsed: freePercent, resetsAt },
		};

		const planName = typeof fetched.body.plan_name === "string" ? fetched.body.plan_name.trim() : "";

		if (planName.length > 0) {
			outcome.plan = planName;
		}

		return outcome;
	},
};
