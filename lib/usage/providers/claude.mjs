/**
 * The Claude provider part of the usage reader: one login for the one subscription the
 * pi logins `anthropic` and `claude-bridge` share, checked against Anthropic's OAuth
 * usage address. The window an early move watches is the five-hour one, declared here
 * as a fact of the provider, never read off one reply.
 *
 * Credentials are only ever read, never refreshed, changed or written: pi's `anthropic`
 * login in auth.json (its access token and expiry), and Claude Code's Keychain item
 * "Claude Code-credentials" read through the system's `security` tool (its access token,
 * expiry and subscription type). Whichever token has not expired is used, pi's first —
 * the same choice the menu-bar app makes, and for the same reason: pi refreshes its own login
 * when it talks to Claude directly, Claude Code refreshes its Keychain item when it
 * runs, and a reader that refreshed either token it does not own could sign its owner
 * out. With no unexpired token the login is signed out and no request is made. The
 * plan is the Keychain item's subscription type where it gives one; pi's login records
 * none, so a check that used pi's token alone may carry the plan the last good check
 * saved.
 *
 * The address comes from PI_CHAINS_CLAUDE_USAGE_URL when set (a stand-in service in
 * tests), else Anthropic's. A window the reply omits or leaves null — a plan that does
 * not have it — is simply not in the answer; the other codenamed fields it carries are
 * ignored. Window ids in the schema: five_hour, weekly (the reply's seven_day, named
 * as the schema names the weekly window), seven_day_opus and seven_day_sonnet.
 */
import { isObject } from "../../files.mjs";

/** Anthropic's OAuth usage address: the subscription limits a Claude token may read. */
const DEFAULT_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

/** The Keychain item Claude Code keeps its OAuth credentials in. */
const KEYCHAIN_SERVICE = "Claude Code-credentials";

/** The pi login names that stand for this one subscription, in the order they are shown. */
const PI_LOGINS = ["anthropic", "claude-bridge"];

/** The reply's window fields and the schema ids they print under, in display order. */
const WINDOWS = [
	["five_hour", "five_hour"],
	["seven_day", "weekly"],
	["seven_day_opus", "seven_day_opus"],
	["seven_day_sonnet", "seven_day_sonnet"],
];

/**
 * Claude Code's saved credentials from the Keychain item, read through `security`:
 * its access token, expiry in epoch milliseconds and subscription type, each only
 * where the item gives one. Undefined when the item cannot be read or holds none of
 * it — pi's own login may still serve the check.
 */
const keychainCredentials = async (context) => {
	const program = context.env.PI_CHAINS_SECURITY_PROGRAM || "/usr/bin/security";
	const run = await context.runProgram(program, ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], { timeoutMs: 5000 });

	if (run.status !== 0 || run.stdout.length === 0) {
		return undefined;
	}

	let parsed;

	try {
		parsed = JSON.parse(run.stdout);
	} catch {
		return undefined;
	}

	if (!isObject(parsed) || !isObject(parsed.claudeAiOauth)) {
		return undefined;
	}

	const { accessToken, expiresAt, subscriptionType } = parsed.claudeAiOauth;

	return {
		accessToken: typeof accessToken === "string" && accessToken.length > 0 ? accessToken : undefined,
		expiresAt: typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt : undefined,
		subscriptionType: typeof subscriptionType === "string" && subscriptionType.length > 0 ? subscriptionType : undefined,
	};
};

/**
 * One of the reply's windows as a reading, or undefined when the plan does not have it
 * or its utilization cannot be read. A window with no reset time the provider gives
 * (resets_at null, as Anthropic sends after a reset before a new window opens) is kept
 * with its reset unknown: at 0% used it is still the window a person asks about.
 */
const windowOf = (reply, [replyId, id]) => {
	const window = isObject(reply) ? reply[replyId] : undefined;

	if (!isObject(window) || typeof window.utilization !== "number" || !Number.isFinite(window.utilization)) {
		return undefined;
	}

	const parsed = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : Number.NaN;

	return { id, percentUsed: window.utilization, resetsAt: Number.isFinite(parsed) ? parsed : null };
};

/** The Claude provider part: one login, watched by its five-hour window. */
export const claudeProvider = {
	id: "claude",
	watchWindowId: "five_hour",

	findLogins: async (context) => {
		// Both names stand for the one subscription and are always reported together:
		// pi-claude-bridge needs no auth.json entry of its own (it registers its provider
		// at run time and signs in through Claude Code), so a folder may know the
		// subscription through either name's auth.json entry or through either provider
		// named in its registered-models.json.
		const known = PI_LOGINS.some((name) => context.authByName.has(name) || context.registeredProviders.has(name));

		return known ? [{ id: "claude", piLogins: [...PI_LOGINS] }] : [];
	},

	check: async (login, context) => {
		const piEntry = context.authByName.get("anthropic");
		const keychain = await keychainCredentials(context);

		const candidates = [
			{
				// pi's access token read as it stands: pi resolves environment references
				// only on a credential's key, never on an OAuth login's access token.
				token: typeof piEntry?.access === "string" && piEntry.access.length > 0 ? piEntry.access : undefined,
				expiresAt: typeof piEntry?.expires === "number" && Number.isFinite(piEntry.expires) ? piEntry.expires : undefined,
			},
			{ token: keychain?.accessToken, expiresAt: keychain?.expiresAt },
		];

		const token = candidates.find((candidate) => candidate.token !== undefined && (candidate.expiresAt ?? Number.POSITIVE_INFINITY) > context.now())?.token;

		if (token === undefined) {
			return { state: "signed-out", reason: "no unexpired Claude token in pi or Claude Code" };
		}

		const url = context.env.PI_CHAINS_CLAUDE_USAGE_URL || DEFAULT_USAGE_URL;

		const fetched = await context.fetchJson(url, {
			Authorization: `Bearer ${token}`,
			"anthropic-beta": "oauth-2025-04-20",
		});

		if (!("body" in fetched)) {
			return fetched;
		}

		const windows = WINDOWS.flatMap((spec) => {
			const window = windowOf(fetched.body, spec);

			return window === undefined ? [] : [window];
		});

		if (windows.length === 0) {
			return { state: "failed", reason: "the Claude reply had no usage windows" };
		}

		const outcome = { state: "good", windows };

		if (keychain?.subscriptionType !== undefined) {
			outcome.plan = keychain.subscriptionType;
		}

		return outcome;
	},
};
