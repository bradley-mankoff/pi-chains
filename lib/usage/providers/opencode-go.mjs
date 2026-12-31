/**
 * The OpenCode Go provider part of the usage reader: one login for each pi login whose
 * models use OpenCode Go's base URL (https://opencode.ai/inference/go/), or which pi
 * names `opencode-go` itself, checked against OpenCode Go's usage service with that
 * login's own key, found where pi finds it. The window an early move watches is the rolling
 * five-hour one, declared here as a fact of the provider.
 *
 * Which address: pi-chains asked https://opencode.ai/inference/go/v1/usage and
 * the menu-bar app asked https://opencode.ai/zen/go/v1/usage. Both answer the same service —
 * an unauthenticated probe of each returns the identical 401 AuthError body, both
 * codebases parse the identical reply (`usage` holding `rolling`, `weekly` and
 * `monthly` meters of `percent` and `resetsAt`), and a signed-in comparison with one
 * key on 2026-12-29 returned identical percents and resets from both (rolling 0%,
 * weekly 1%, monthly 96%). This reader uses the documented one,
 * https://opencode.ai/inference/go/v1/usage, the address OpenCode's own Go
 * documentation names and the one pi-chains already used, beside the model base URLs
 * its logins actually run on. The address comes from
 * PI_CHAINS_OPENCODE_GO_USAGE_URL when set (a stand-in service in tests).
 *
 * The key is only ever read, never refreshed, changed or written, and is resolved the
 * way pi reads the forms it stores a key in (see lib/usage/api-key.mjs, the one resolver
 * every key provider shares, in pi's order: its stored credential, then its model-list
 * `apiKey`, then the `OPENCODE_API_KEY` environment variable for the built-in login pi
 * names `opencode-go`): itself with `$NAME`/`${NAME}` references interpolated (a stored
 * `env` object supplying them first), or a `!command` whose trimmed output is the key. No key is
 * signed out; a key command that
 * fails or times out is a failed check, reported as that command's failure and never as
 * a missing key. A login's id is the pi login named `opencode-go`'s own name always, and
 * `opencode-go:<pi login name>` for every other login, whether it stands alone or beside
 * others: adding a second login never renames the first, so its saved numbers, its
 * history and any wait its provider named keep counting under the id they were saved
 * under. All three meters are reported — rolling as five_hour, then weekly and
 * monthly — although an early move watches only the rolling one. A meter the reply
 * omits is simply not in the answer.
 */
import { keyProblemOutcome, resolveLoginKey } from "../api-key.mjs";
import { isObject } from "../../files.mjs";

/** OpenCode Go's documented usage address: its rolling, weekly and monthly meters for one key. */
const DEFAULT_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

/** The base URL prefix OpenCode Go models run under: the base URL decides, never a login's name. */
const OPENCODE_GO_BASE_URL_PREFIX = "https://opencode.ai/inference/go/";

/** The environment variable that is itself the built-in OpenCode Go login's key. */
const ENV_KEY_NAME = "OPENCODE_API_KEY";

/** The reply's meter fields and the schema ids they print under, in display order. */
const WINDOWS = [
	["rolling", "five_hour"],
	["weekly", "weekly"],
	["monthly", "monthly"],
];

/**
 * One meter of the reply's `usage` as a reading, or undefined when the meter holds no
 * readable percent. A meter with no reset time the reply gives is kept with its reset
 * unknown, as in the Claude part.
 */
const windowOf = (usage, [meterId, id]) => {
	const meter = isObject(usage) ? usage[meterId] : undefined;

	if (!isObject(meter) || typeof meter.percent !== "number" || !Number.isFinite(meter.percent)) {
		return undefined;
	}

	const parsed = typeof meter.resetsAt === "string" ? Date.parse(meter.resetsAt) : Number.NaN;

	return { id, percentUsed: meter.percent, resetsAt: Number.isFinite(parsed) ? parsed : null };
};

/** The OpenCode Go provider part: one login per pi login on its base URL, watched by the rolling window. */
export const openCodeGoProvider = {
	id: "opencode-go",
	watchWindowId: "five_hour",
	answersCarryUsage: false,

	findLogins: async (context) => {
		const names = new Set();

		// A key standing anywhere pi reads one is enough: a login-file entry, or a
		// model-list `apiKey` where no login-file entry stands.
		const hasKeyStanding = (name) => context.authByName.has(name) || context.modelProviders.get(name)?.apiKey !== undefined;

		for (const [name, baseUrls] of context.baseUrlsByProvider) {
			if (hasKeyStanding(name) && [...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX))) {
				names.add(name);
			}
		}

		const envKey = context.env[ENV_KEY_NAME];

		if (hasKeyStanding("opencode-go") || (envKey !== undefined && envKey.length > 0)) {
			names.add("opencode-go");
		}

		const sorted = [...names].sort((left, right) => left.localeCompare(right));

		const logins = sorted.map((name) => ({
			id: name === "opencode-go" ? "opencode-go" : `opencode-go:${name}`,
			piLogins: [name],
			name,
		}));

		// A pi login on this base URL with no key standing anywhere pi reads one stands
		// as an account-only login (pi-chains-okq.24.14 review): the reader neither
		// reports nor checks it — but a caller asking by its pi login name is answered
		// for it, so the account keeps the name it had before the extension asked the
		// reader (its footer showed usage unknown). Giving it a login-file entry or a
		// model-list `apiKey` makes it a reported login in the usual way, under the same id.
		const accountNames = new Set();

		for (const [name, baseUrls] of context.baseUrlsByProvider) {
			if (!names.has(name) && [...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX))) {
				accountNames.add(name);
			}
		}

		for (const name of [...accountNames].sort((left, right) => left.localeCompare(right))) {
			logins.push({ id: name === "opencode-go" ? "opencode-go" : `opencode-go:${name}`, piLogins: [name], name, accountOnly: true });
		}

		return logins;
	},

	check: async (login, context) => {
		const resolved = await resolveLoginKey(context, login.name ?? "", { envName: ENV_KEY_NAME });
		const problem = keyProblemOutcome(resolved, "OpenCode Go", "no OpenCode Go key in pi's auth.json, model list or environment");

		if (problem !== undefined) {
			return problem;
		}

		const key = resolved.key;

		const url = context.env.PI_CHAINS_OPENCODE_GO_USAGE_URL || DEFAULT_USAGE_URL;

		const fetched = await context.fetchJson(url, {
			Authorization: `Bearer ${key}`,
			Accept: "application/json",
		});

		if (!("body" in fetched)) {
			return fetched;
		}

		const usage = isObject(fetched.body) ? fetched.body.usage : undefined;

		const windows = WINDOWS.flatMap((spec) => {
			const window = windowOf(usage, spec);

			return window === undefined ? [] : [window];
		});

		if (windows.length === 0) {
			return { state: "failed", reason: "the OpenCode Go reply had no usage windows" };
		}

		return { state: "good", windows };
	},
};
