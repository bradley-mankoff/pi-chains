/**
 * Reading one API key the way pi resolves a stored config value (its
 * `resolveConfigValue`): a value starting with `!` is a shell command whose trimmed
 * output is the key; any other value is a literal with `$NAME` and `${NAME}`
 * environment references interpolated wherever they stand in it (`$$` and `$!` are a
 * literal `$` and `!`, and a reference with no value makes the whole value missing).
 * A stored credential's own `env` object supplies its variables before the process
 * environment, as pi passes it. A plain string is a literal — pi has no bare-name
 * environment form, and neither has this resolver.
 *
 * Which value a login's key is taken from is pi's order for a provider: its stored
 * `auth.json` credential first, then its `apiKey` from pi's model list, then —
 * where the provider has one — its own environment variable, which a provider
 * part passes only for the built-in login (`opencode-go` or `openrouter` only
 * — each such variable is the key of its own built-in login alone, never of
 * any other login) — see resolveLoginKey,
 * the one lookup every key provider shares. A stored credential's
 * api key is its `key`, or its `access` where pi's provider auth converts an oauth
 * credential's access into the api key it spends (OpenRouter's browser sign-in
 * stores its permanent key exactly there).
 *
 * The ways a key can be missing are told apart, because they are told to the person
 * differently: no key stands there (or a variable it names is unset), a key command
 * that ran and failed, and a key command that ran past its limit — pi allows a key
 * command ten seconds, and so does this resolver unless the caller pinned a shorter
 * limit. Only the first is a missing key. A key is only ever read here, never
 * refreshed, changed, printed or saved, and no command's own output or complaint
 * reaches a reason: the caller names its provider in this reader's own words.
 *
 * This module is plain JavaScript with JSDoc types. It imports only `isObject` from
 * lib/files.mjs, and is handed the program runner through its context.
 */
import { isObject } from "../files.mjs";

/** How long a key command may run, in milliseconds: pi's own limit for one. The caller's pinned limit where one was given replaces it, as for every program run. */
const KEY_COMMAND_TIMEOUT_MS = 10_000;

/** A whole environment variable name, as pi requires between `${` and `}`. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The environment variable name a `$` may be followed by, at the head of the rest of a value. */
const ENV_NAME_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * One key as pi reads a stored value, told apart by how it could not be had: the key
 * itself, no key (none stands there, or a variable it names is unset or empty), the
 * key command failed (it ended without giving a key), or the key command timed out.
 *
 * @typedef {{ key: string } | { problem: "missing" | "command-failed" | "command-timed-out" }} ResolvedKey
 */

/** Whether a stored value is a usable raw key string: a non-empty string, in whichever form pi stores it. */
export const rawKeyOf = (value) => (typeof value === "string" && value.length > 0 ? value : undefined);

/**
 * One login entry's raw key as pi spends it: its `key`, or its `access` where the
 * entry holds no key (an oauth credential whose access pi's provider auth converts
 * to the api key, as OpenRouter's sign-in stores one). Undefined where it holds neither.
 */
export const entryKeyOf = (entry) => (isObject(entry) ? (rawKeyOf(entry.key) ?? rawKeyOf(entry.access)) : undefined);

/** One login entry's own `env` object, where it stands one: its string values, which supply its key's variables before the process environment. */
export const entryEnvOf = (entry) => {
	if (!isObject(entry) || !isObject(entry.env)) {
		return undefined;
	}

	return Object.fromEntries(Object.entries(entry.env).filter(([, value]) => typeof value === "string"));
};

/**
 * A stored value with its environment references interpolated the way pi interpolates
 * them, or undefined when a reference has no value (in the entry's own `env` first,
 * then the given environment; an empty value counts as no value, as pi reads it).
 * A value starting with `!` is a command, not a template: callers handle that form
 * first, and this function is never handed one.
 *
 * @param {string} raw the stored value, not a command
 * @param {Record<string, string | undefined>} env the process environment
 * @param {Record<string, string>} [entryEnv] the stored credential's own env object
 * @returns {string | undefined}
 */
export const templateValueOf = (raw, env, entryEnv) => {
	const lookup = (name) => {
		const fromEntry = entryEnv?.[name];

		if (fromEntry !== undefined && fromEntry.length > 0) {
			return fromEntry;
		}

		const fromEnv = env[name];

		return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : undefined;
	};

	let resolved = "";
	let index = 0;

	while (index < raw.length) {
		const dollar = raw.indexOf("$", index);

		if (dollar < 0) {
			resolved += raw.slice(index);
			break;
		}

		resolved += raw.slice(index, dollar);

		const next = raw[dollar + 1];

		if (next === "$" || next === "!") {
			resolved += next;
			index = dollar + 2;
			continue;
		}

		if (next === "{") {
			const end = raw.indexOf("}", dollar + 2);

			if (end < 0) {
				resolved += "$";
				index = dollar + 1;
				continue;
			}

			const name = raw.slice(dollar + 2, end);

			if (ENV_NAME.test(name)) {
				const value = lookup(name);

				if (value === undefined) {
					return undefined;
				}

				resolved += value;
			} else {
				resolved += raw.slice(dollar, end + 1);
			}

			index = end + 1;
			continue;
		}

		const match = ENV_NAME_PREFIX.exec(raw.slice(dollar + 1));

		if (match !== null) {
			const value = lookup(match[0]);

			if (value === undefined) {
				return undefined;
			}

			resolved += value;
			index = dollar + 1 + match[0].length;
			continue;
		}

		resolved += "$";
		index = dollar + 1;
	}

	return resolved;
};

/**
 * Resolve one raw key value the way pi resolves a stored config value: a leading
 * `!` runs the rest as a shell command through the one program runner and its
 * trimmed output is the key; anything else is interpolated as a template (see above).
 *
 * @param {unknown} raw the value as stored: text, a template, or a `!command`
 * @param {{ env: Record<string, string | undefined>, runProgram: Function, timeoutMs?: number }} context what a provider part is given
 * @param {{ entryEnv?: Record<string, string> }} [options] the stored credential's own env object, where the value came from one
 * @returns {Promise<ResolvedKey>}
 */
export const resolveApiKey = async (raw, context, options = {}) => {
	const stored = rawKeyOf(raw);

	if (stored === undefined) {
		return { problem: "missing" };
	}

	if (stored.startsWith("!")) {
		const run = await context.runProgram("/bin/sh", ["-c", stored.slice(1)], { timeoutMs: context.timeoutMs ?? KEY_COMMAND_TIMEOUT_MS });

		if ("timedOut" in run && run.timedOut === true) {
			return { problem: "command-timed-out" };
		}

		const output = run.status === 0 ? run.stdout.trim() : "";

		return output.length > 0 ? { key: output } : { problem: "command-failed" };
	}

	const resolved = templateValueOf(stored, context.env, options.entryEnv);

	return resolved === undefined || resolved.length === 0 ? { problem: "missing" } : { key: resolved };
};

/**
 * One login's key, resolved as pi reads it from wherever it stands for that login, in
 * pi's order: its stored auth.json credential (its key or access, with its own `env`
 * object), then its model-list `apiKey`, then the provider's environment variable
 * where the caller names one. Finding which value stands where reads no key value
 * beyond the stored text itself; a command is run only when the login is checked.
 *
 * @param {{ env: Record<string, string | undefined>, runProgram: Function, timeoutMs?: number, authByName: Map<string, Record<string, unknown>>, modelProviders: Map<string, { apiKey: string | undefined }> }} context what a provider part is given
 * @param {string} name the pi login name whose key is wanted
 * @param {{ envName?: string }} [options] the provider's own environment variable, spent only where nothing is stored
 * @returns {Promise<ResolvedKey>}
 */
export const resolveLoginKey = async (context, name, options = {}) => {
	const entry = context.authByName.get(name);
	const raw = entryKeyOf(entry);

	if (raw !== undefined) {
		return await resolveApiKey(raw, context, { entryEnv: entryEnvOf(entry) });
	}

	const fromModels = context.modelProviders.get(name)?.apiKey;

	if (fromModels !== undefined) {
		return await resolveApiKey(fromModels, context);
	}

	if (options.envName !== undefined) {
		const fromEnv = context.env[options.envName];

		if (fromEnv !== undefined && fromEnv.length > 0) {
			return { key: fromEnv };
		}
	}

	return { problem: "missing" };
};

/**
 * The base URLs a login uses, as they decide whether the login is a provider's at all:
 * the base URL pi's model list (`models.json`) gives the provider itself, where it
 * gives one — the first pi folder's entry, as folderKnowledge in lib/usage/reader.mjs
 * keeps it in `modelProviders` — and otherwise every address known for that login
 * (`baseUrlsByProvider`, from its models, the registered list and pi's stored
 * catalogue). The model list's address alone decides where it stands one, because the
 * stored catalogue still lists a provider's own address for a login that the model
 * list sends elsewhere — and a key must never follow the catalogue to a service the
 * login does not use. An empty array means no address is known for the login.
 *
 * @param {{ modelProviders: Map<string, { baseUrl: string | undefined }>, baseUrlsByProvider: Map<string, Set<string>> }} context what a provider part is given
 * @param {string} name the pi login name whose addresses are wanted
 * @returns {Array<string>}
 */
export const baseUrlsOfLogin = (context, name) => {
	const fromModels = context.modelProviders.get(name)?.baseUrl;

	if (fromModels !== undefined) {
		return [fromModels];
	}

	return [...(context.baseUrlsByProvider.get(name) ?? [])];
};

/**
 * The check outcome a key that could not be had earns, in the caller's provider's own
 * words: a missing key signs the login out, while a key command that failed or timed out
 * is a failed check — the command, not the sign-in, is what is wrong.
 *
 * @param {ResolvedKey} resolved one resolved key's outcome, where a problem stands
 * @param {string} providerLabel the provider's plain name, such as "Token Harbor"
 * @param {string} missingReason the plain reason for no key standing there
 * @returns {{ state: "signed-out" | "failed", reason: string } | undefined} the outcome, or undefined where the key was had
 */
export const keyProblemOutcome = (resolved, providerLabel, missingReason) => {
	if (!("problem" in resolved)) {
		return undefined;
	}

	if (resolved.problem === "missing") {
		return { state: "signed-out", reason: missingReason };
	}

	return {
		state: "failed",
		reason:
			resolved.problem === "command-timed-out"
				? `the ${providerLabel} key command did not answer in time`
				: `the ${providerLabel} key command failed`,
	};
};
