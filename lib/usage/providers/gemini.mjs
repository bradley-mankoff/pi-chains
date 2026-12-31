/**
 * The Gemini provider part of the usage reader: one login for the subscription the
 * pi login `antigravity` reaches, read only by running Google's own `agy usage
 * --json` (agreed 2026-12-23, and the only way this reader reads Gemini). The
 * reader never contacts a Google address, never reads what agy keeps (no file,
 * no Keychain item) and never presents itself as Google's app: agy owns its
 * credential, exactly as when it is run by hand.
 *
 * `agy` is found in fixed places, never through the shell's PATH, because a
 * menu bar app started at login has no such PATH: the stand-in place
 * PI_CHAINS_AGY_PROGRAM when set (tests), else `~/.local/bin/agy` (Google's
 * installer), then `/opt/homebrew/bin/agy` (Homebrew). The run takes no input,
 * sets AGY_CLI_DISABLE_AUTO_UPDATE so it starts no update, happens in a private
 * temporary folder removed afterwards (never the caller's folder), and is stopped
 * with everything it started when its time limit passes (see run-program.mjs).
 * The login shows when pi knows `antigravity` or when agy stands in one of those
 * places: agy never asks pi whether it is signed in, so pi need not name it for
 * Gemini to be reported — signed out where agy says so.
 *
 * What agy prints is never saved or shown. It is read only inside this check, to
 * tell a signed-out program (and one asking for account verification, which on
 * 2026-12-29 printed a personal sign-in link) from an unreadable reply; every
 * reason reported is this reader's own words, and a missing program, a
 * signed-out one and a verifying one are all reported as signed out.
 *
 * The reply shape is the captured one in tests/fixtures/agy-usage.json: under
 * `command.data.groups`, the group named for Gemini models holds buckets whose
 * `remaining_fraction` gives what is left of each window and whose `reset_time`
 * gives when it resets. The window an early move watches is declared weekly
 * here: the captured reply carries only the weekly bucket, so weekly is the
 * watch until agy starts reporting a five-hour one — a change made in this
 * declaration, in code, never read off one reply, so a bucket briefly missing
 * from one reply cannot turn the watched window around.
 */
import { isObject } from "../../files.mjs";
import { executableOf, programCandidates, runUsageProgram } from "../run-program.mjs";

/** The pi login name that stands for this subscription in pi. */
const PI_LOGIN = "antigravity";

/** The windows reported, in display order, each with the `window` spellings agy may use for it in a bucket. */
const WINDOWS = [
	["five_hour", ["five_hour", "5h"]],
	["weekly", ["weekly"]],
];

/** Words in a program's printed output that mean it wants the person to verify the Google account (see signedOutReasonOf for why the wording is matched this tightly). */
const VERIFICATION_PHRASES = ["account verification", "verification is required", "verification required", "verify your account", "verify the account"];

/**
 * Words in a program's printed output that mean there is no Gemini sign-in to read usage
 * for. Account verification, a missing usage command and an API-key sign-in are told
 * apart before these, so each gets its own plain reason. The bare "authentication
 * required" stands here now — with "is" and without it — because a transport or proxy
 * failure is told apart before any of these words are matched (see signedOutReasonOf):
 * a proxy answering 407 says "Proxy Authentication Required" and one answering 511
 * says "Network Authentication Required", inside a Go transport error, and both stay
 * a failed check, while agy itself saying authentication is required means the person
 * owes the sign-in. "not logged in" stands here beside "not signed in": both word the
 * same missing sign-in.
 */
const SIGNED_OUT_PHRASES = [
	"not signed in",
	"signed out",
	"sign in",
	"sign-in",
	"signin",
	"unauthenticated",
	"not authenticated",
	"authentication required",
	"authentication is required",
	"not logged in",
];

/**
 * Shapes of wording that mean the program tells the person to sign in by running it —
 * "run agy login first", "must run it to log in", "run the login command" — matched only
 * after a transport failure has been told apart, so the same instruction inside a
 * network error stays a failed check.
 */
const RUN_TO_LOGIN_PATTERNS = [/\brun\b[^\n]{0,60}\blog\s?in\b/];

/** Words that mean this agy has no usage command to run (too old an agy), told apart so the reason says that instead of naming a missing sign-in. */
const NO_USAGE_COMMAND_PHRASES = ["unknown flag", "unknown shorthand flag", "unknown command", "no such command"];

/** Words that mean agy is signed in with an API key, for which it offers no usage command; told apart so the reason says that instead of naming a missing sign-in. */
const API_KEY_PHRASES = ["api key", "api-key", "api_key", "apikey"];

/**
 * Shapes of Go transport failure in a program's printed output: a request's own
 * error (`Post "<address>": <network error>`, as an eligibility check that could not
 * reach its service, or a proxy wanting its own login, is worded), the captive-portal
 * text of HTTP 511 ("Network Authentication Required", which carries the sign-in words
 * with no proxy anywhere near it), a TLS or dial failure, or a refused, unresolvable
 * or unreachable network. Such output is a failed check however it is worded —
 * including when it says "authentication required" about a proxy — so it is told apart
 * from sign-in wording before any of that wording is matched.
 */
const TRANSPORT_ERROR_PATTERNS = [
	/\b(?:post|get|put|head|delete|patch)\s+"[^"]*"\s*:/,
	/\btls:/,
	/\bx509:/,
	/\bdial tcp\b/,
	/\b(?:read|write) tcp\b/,
	/tls handshake/,
	/handshake timeout/,
	/connection refused/,
	/connection reset by peer/,
	/connection timed out/,
	/no such host/,
	/server misbehaving/,
	/i\/o timeout/,
	/deadline exceeded/,
	/network is unreachable/,
	/no route to host/,
	/network authentication required/,
];

/** Where agy may be found, in order: the stand-in place a test names, else the fixed places it is installed. Never the shell's PATH. */
const candidatesOf = (context) => programCandidates(context.env, "PI_CHAINS_AGY_PROGRAM", "agy");

/**
 * The window id a bucket names by its `window` field alone, or undefined for a
 * value nobody knows (left out, never shown as 0 percent). Spellings are read
 * case-insensitively with hyphens and spaces as underscores, as agy's own
 * captions vary (`five-hour`, `5h`).
 */
const windowIdOf = (bucket) => {
	if (!isObject(bucket) || typeof bucket.window !== "string") {
		return undefined;
	}

	const normalized = bucket.window.trim().toLowerCase().replaceAll(/[- ]+/g, "_");
	const spec = WINDOWS.find(([, spellings]) => spellings.includes(normalized));

	return spec?.[0];
};

/**
 * One bucket as a reading, or undefined when it is disabled or carries no usable
 * remaining fraction. Used is one minus what remains, kept between 0 and 100
 * percent; a reset time at the Unix epoch is agy's sentinel for an untouched
 * bucket and reads as no reset time, with the window kept.
 */
const windowOf = (bucket, id) => {
	if (!isObject(bucket) || bucket.disabled === true) {
		return undefined;
	}

	if (typeof bucket.remaining_fraction !== "number" || !Number.isFinite(bucket.remaining_fraction)) {
		return undefined;
	}

	const percentUsed = Number(Math.min(Math.max((1 - bucket.remaining_fraction) * 100, 0), 100).toFixed(6));
	const parsed = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : Number.NaN;

	// A reset past the calendar JavaScript can name (8.64e15 ms) would break every later rendering of it, so it reads as no reset time, with the window kept.
	return { id, percentUsed, resetsAt: Number.isFinite(parsed) && parsed > 0 && parsed <= 8_640_000_000_000_000 ? parsed : null };
};

/** The plan name agy reports at the root of its output (`plan_tier`), where it reports one; the captured reply reports none. */
const planOf = (reply) => {
	const tier = isObject(reply) ? reply.plan_tier : undefined;

	return typeof tier === "string" && tier.trim().length > 0 ? tier.trim() : undefined;
};

/**
 * The signed-out reason a printed output earns, in this reader's own words, or
 * undefined when it earns none: a transport failure earns none whatever else the
 * output says, and so does output that says none of: the program is signed out,
 * the account wants verifying, there is no usage command, or the sign-in is an
 * API key. The output itself is only read here, to tell the cases apart; no word
 * of it reaches a reason, the saved file or an output.
 */
const signedOutReasonOf = (printed) => {
	const lowered = printed.toLowerCase();

	// A transport failure first: loose sign-in words appear in network errors (a proxy's "Proxy Authentication Required", a TLS failure's "failed to verify"), and all of those are failed checks, never a sign-in the person owes Google.
	if (TRANSPORT_ERROR_PATTERNS.some((pattern) => pattern.test(lowered))) {
		return undefined;
	}

	// A proxy named at all is the network's own login, never the person's Google sign-in:
	// a bare "Proxy Authentication Required" (407) with no transport shape around it is
	// still a failed check, however it is worded (511's text is a transport shape above),
	// and the same words inside one stay failed by the rule above.
	if (lowered.includes("proxy")) {
		return undefined;
	}

	// The verification wording itself — the account's, as captured ("Account verification is required") and as agy words it ("verify your account"). Never the bare letters of "verify": Go words every TLS failure "tls: failed to verify certificate", and a network at fault is a failed check, not an account the person must verify.
	if (VERIFICATION_PHRASES.some((phrase) => lowered.includes(phrase))) {
		return "agy wants the account verified";
	}

	if (NO_USAGE_COMMAND_PHRASES.some((phrase) => lowered.includes(phrase))) {
		return "this agy has no usage command";
	}

	if (API_KEY_PHRASES.some((phrase) => lowered.includes(phrase))) {
		return "agy has no usage for an API-key sign-in";
	}

	return SIGNED_OUT_PHRASES.some((phrase) => lowered.includes(phrase)) || RUN_TO_LOGIN_PATTERNS.some((pattern) => pattern.test(lowered))
		? "agy is not signed in"
		: undefined;
};

/** The Gemini provider part: one login, watched by its weekly window. */
export const geminiProvider = {
	id: "gemini",
	watchWindowId: "weekly",
	answersCarryUsage: false,
	checkOnAsk: true,

	findLogins: async (context) => {
		// The antigravity bridge registers its provider at run time and signs in
		// through agy, so a folder may know this login through its auth.json entry
		// or through the provider named in its registered-models.json, as Claude's
		// part allows for claude-bridge. But agy itself is the other way a folder
		// knows it: the program installed in a fixed place carries this login
		// whether or not pi names it (a signed-out agy must be reported signed out,
		// not dropped from the answer), and looking for the program runs nothing.
		// The reader reads no credential of its own either way: agy owns it.
		const known =
			context.authByName.has(PI_LOGIN) || context.registeredProviders.has(PI_LOGIN) || executableOf(candidatesOf(context)) !== undefined;

		return known ? [{ id: "gemini", piLogins: [PI_LOGIN] }] : [];
	},

	check: async (login, context) => {
		const run = await runUsageProgram(context, candidatesOf(context), { AGY_CLI_DISABLE_AUTO_UPDATE: "true" });

		if (run.missing === true) {
			return { state: "signed-out", reason: "no agy program found" };
		}

		// Both streams are read together only to tell a signed-out program from an
		// unreadable one; neither is ever carried into a reason or a saved file. A
		// program that printed its demand and then hung is still signed out: what
		// it said is read before how the run ended is judged.
		const printed = `${run.stdout}\n${run.stderr}`;
		const signedOut = signedOutReasonOf(printed);

		// One choice for every way a run can be unusable: signed out where the program's own wording earned that reason, failed with the given plain reason otherwise.
		const unusable = (failedReason) =>
			signedOut === undefined ? { state: "failed", reason: failedReason } : { state: "signed-out", reason: signedOut };

		if (run.timedOut) {
			return unusable("agy did not answer in time");
		}

		if (run.status !== 0) {
			return unusable("agy usage failed");
		}

		let reply;

		try {
			reply = JSON.parse(run.stdout);
		} catch {
			return unusable("agy usage could not be read");
		}

		if (!isObject(reply) || (typeof reply.status === "string" && reply.status.toUpperCase() !== "SUCCESS")) {
			return unusable("agy usage could not be read");
		}

		const groups = isObject(reply.command) && isObject(reply.command.data) && Array.isArray(reply.command.data.groups) ? reply.command.data.groups : undefined;

		if (groups === undefined) {
			return unusable("agy usage could not be read");
		}

		// Only the group Google names for Gemini models is read; every other group
		// (such as "Claude and GPT Models") is ignored.
		const group = groups.find((candidate) => {
			const name = isObject(candidate) && typeof candidate.name === "string" ? candidate.name.trim().toLowerCase() : "";

			return name === "gemini" || name === "gemini models";
		});

		if (group === undefined) {
			return { state: "signed-out", reason: "agy reports no Gemini sign-in" };
		}

		const buckets = isObject(group) && Array.isArray(group.buckets) ? group.buckets : [];

		const windows = WINDOWS.flatMap(([id]) => {
			const bucket = buckets.find((candidate) => windowIdOf(candidate) === id);
			const window = bucket === undefined ? undefined : windowOf(bucket, id);

			return window === undefined ? [] : [window];
		});

		if (windows.length === 0) {
			return { state: "failed", reason: "the Gemini reply had no usage windows" };
		}

		const outcome = { state: "good", windows };
		const plan = planOf(reply);

		if (plan !== undefined) {
			outcome.plan = plan;
		}

		return outcome;
	},
};
