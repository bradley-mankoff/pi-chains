/**
 * The OpenCode Go provider part of the usage reader: one login for each pi login whose
 * models use OpenCode Go's base URL (https://opencode.ai/inference/go/), or which pi
 * names `opencode-go` itself, checked against OpenCode Go's usage service with that
 * login's own key from pi's auth.json. The window an early move watches is the rolling
 * five-hour one, declared here as a fact of the provider.
 *
 * Which address: pi-chains asked https://opencode.ai/inference/go/v1/usage and
 * usage-bar asked https://opencode.ai/zen/go/v1/usage. Both answer the same service —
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
 * The key is only ever read, never refreshed, changed or written. A `key` given as a
 * shell command (pi's `!command` form) is run through the one program runner and its
 * trimmed output is the key. With no key the login is signed out and no request is
 * made. All three meters are reported — rolling as five_hour, then weekly and
 * monthly — although an early move watches only the rolling one. A meter the reply
 * omits is simply not in the answer.
 */
import { isObject } from "../../files.mjs";

/** OpenCode Go's documented usage address: its rolling, weekly and monthly meters for one key. */
const DEFAULT_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

/** The base URL prefix OpenCode Go models run under: the base URL decides, never a login's name. */
const OPENCODE_GO_BASE_URL_PREFIX = "https://opencode.ai/inference/go/";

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

/**
 * One login's key from its pi entry, as pi resolves the forms it stores a key in: the
 * key itself, the value of the environment variable an `$NAME` or `${NAME}` key names
 * (never the reference sent as the key), or the trimmed output of the shell command a
 * `!command` key names, run with no input and a short limit. Undefined when the entry
 * holds no key, the variable is unset, or the command gives none.
 */
const keyOf = async (entry, context) => {
	const key = entry?.key;

	if (typeof key !== "string" || key.length === 0) {
		return undefined;
	}

	const named = /^\$(?:\{([^}]+)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(key);

	if (named !== null) {
		const resolved = context.env[named[1] ?? named[2]];

		return resolved === undefined || resolved.length === 0 ? undefined : resolved;
	}

	if (!key.startsWith("!")) {
		return key;
	}

	const run = await context.runProgram("/bin/sh", ["-c", key.slice(1)], { timeoutMs: 5000 });

	return run.status === 0 && run.stdout.length > 0 ? run.stdout : undefined;
};

/** The OpenCode Go provider part: one login per pi login on its base URL, watched by the rolling window. */
export const openCodeGoProvider = {
	id: "opencode-go",
	watchWindowId: "five_hour",

	findLogins: async (context) => {
		const names = new Set();

		for (const [name, baseUrls] of context.baseUrlsByProvider) {
			if (context.authByName.has(name) && [...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX))) {
				names.add(name);
			}
		}

		if (context.authByName.has("opencode-go")) {
			names.add("opencode-go");
		}

		const sorted = [...names].sort((left, right) => left.localeCompare(right));

		return sorted.map((name) => ({
			id: name === "opencode-go" && sorted.length === 1 ? "opencode-go" : `opencode-go:${name}`,
			piLogins: [name],
			name,
		}));
	},

	check: async (login, context) => {
		const key = await keyOf(context.authByName.get(login.name ?? ""), context);

		if (key === undefined) {
			return { state: "signed-out", reason: "no opencode-go key in pi's auth.json" };
		}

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
