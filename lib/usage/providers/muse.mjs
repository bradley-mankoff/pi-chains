/**
 * The Muse Code provider part of the usage reader: one login for the subscription
 * the pi login `muse-sdk` reaches, read only by running Meta's own
 * `muse usage --json`. This reader never reads the Muse sign-in itself and
 * never calls a Meta address: muse owns its credential, exactly as when it is
 * run by hand.
 *
 * `muse` is found in fixed places, never through the shell's PATH, because a
 * menu bar app started at login has no such PATH: the stand-in place
 * PI_CHAINS_MUSE_PROGRAM when set (tests), else `~/.local/bin/muse` (Meta's
 * installer), then `/opt/homebrew/bin/muse` (Homebrew). The run takes no input
 * and sets MUSE_NO_AUTO_UPDATE (starts no background update) and MUSE_LOGIN=0
 * (never starts a device sign-in), happens in a private temporary folder removed
 * afterwards (never the caller's folder), and is stopped with everything it
 * started when its time limit passes (see run-program.mjs). The login shows when
 * pi knows `muse-sdk` or when muse stands in one of those places: muse never
 * asks pi whether it is signed in, so pi need not name it for Muse Code to be
 * reported — signed out where muse says so.
 *
 * What muse prints is never saved or shown. It is read only inside this check,
 * to tell a signed-out program from an unreadable reply; every reason reported
 * is this reader's own words, and a missing program and a signed-out one are
 * both reported as signed out.
 *
 * The reply shape is the captured one in tests/fixtures/muse-usage.json: under
 * `allowance`, `window` is the five-hour window and `weekly` the weekly one,
 * each with `usedPercent` and `resetsAtMs`, and `tier` names the plan. A null
 * allowance is no sign-in to show. The window an early move watches is the
 * five-hour one, declared here as a fact of the provider.
 */
import { isObject } from "../../files.mjs";
import { executableOf, programCandidates, runUsageProgram } from "../run-program.mjs";

/** The pi login name that stands for this subscription in pi. */
const PI_LOGIN = "muse-sdk";

/** The windows reported, in display order, each with the key under `allowance` that carries it. */
const WINDOWS = [
	["window", "five_hour"],
	["weekly", "weekly"],
];

/** Where muse may be found, in order: the stand-in place a test names, else the fixed places it is installed. Never the shell's PATH. */
const candidatesOf = (context) => programCandidates(context.env, "PI_CHAINS_MUSE_PROGRAM", "muse");

/**
 * One allowance window as a reading, or undefined when it is absent or carries
 * no `usedPercent` (left out, never shown as 0 percent). Used is kept between
 * 0 and 100 percent; a missing or zero `resetsAtMs` means no reset time, with
 * the window kept — as does a reset past the calendar JavaScript can name
 * (8.64e15 ms), which would otherwise break every later rendering of it.
 */
const windowOf = (raw, id) => {
	if (!isObject(raw) || typeof raw.usedPercent !== "number" || !Number.isFinite(raw.usedPercent)) {
		return undefined;
	}

	const resetsAtMs =
		typeof raw.resetsAtMs === "number" && Number.isFinite(raw.resetsAtMs) && raw.resetsAtMs > 0 && raw.resetsAtMs <= 8_640_000_000_000_000 ? raw.resetsAtMs : null;

	return { id, percentUsed: Math.min(Math.max(raw.usedPercent, 0), 100), resetsAt: resetsAtMs };
};

/** The plan name: `allowance.tier` with a leading "Muse Code " removed, where it gives one. */
const planOf = (allowance) => {
	const tier = isObject(allowance) && typeof allowance.tier === "string" ? allowance.tier.trim().replace(/^Muse Code /, "") : "";

	return tier.length > 0 ? tier : undefined;
};

/** Whether a printed output says muse is signed out, read only to tell that case apart; no word of the output reaches a reason or a saved file. */
const isSignedOut = (printed) => {
	const lowered = printed.toLowerCase();

	return lowered.includes("not logged in") || lowered.includes("not signed in");
};

/** The Muse Code provider part: one login, watched by its five-hour window. */
export const museProvider = {
	id: "muse",
	watchWindowId: "five_hour",
	api: "muse-code-sdk",
	answersCarryUsage: false,
	checkOnAsk: true,

	findLogins: async (context) => {
		// The Muse bridge registers its provider at run time, so a folder may know
		// this login through its auth.json entry or through the provider named in
		// its registered-models.json, as Claude's part allows for claude-bridge.
		// But muse itself is the other way a folder knows it: the program installed
		// in a fixed place carries this login whether or not pi names it (a
		// signed-out muse must be reported signed out, not dropped from the answer
		// because a folder stopped naming it), and looking for the program runs
		// nothing. The reader reads no credential of its own either way: muse owns it.
		const known =
			context.authByName.has(PI_LOGIN) || context.registeredProviders.has(PI_LOGIN) || executableOf(candidatesOf(context)) !== undefined;

		if (known) {
			return [{ id: "muse", piLogins: [PI_LOGIN] }];
		}

		// A folder may also name this login by the API its models speak (a bridge registering
		// under another provider name with the muse-code-sdk API): the part declares that API
		// as `api`, and the folders' registered lists say which provider speaks it. Known
		// only that way it stands as an account-only login (pi-chains-okq.24.14): a caller
		// asking by that API is answered for it, so the account keeps the name it had
		// before, while the reader neither reports nor checks it.
		return [...context.providerApis.values()].includes("muse-code-sdk") ? [{ id: "muse", piLogins: [PI_LOGIN], accountOnly: true }] : [];
	},

	check: async (login, context) => {
		const run = await runUsageProgram(context, candidatesOf(context), { MUSE_NO_AUTO_UPDATE: "1", MUSE_LOGIN: "0" });

		if (run.missing === true) {
			return { state: "signed-out", reason: "no muse program found" };
		}

		// Both streams are read together only to tell a signed-out program from an
		// unreadable one; neither is ever carried into a reason or a saved file. A
		// program that printed its complaint and then hung is still signed out:
		// what it said is read before how the run ended is judged.
		const printed = `${run.stdout}\n${run.stderr}`;
		const signedOut = isSignedOut(printed);

		// One choice for every way a run can be unusable: signed out where the program's own wording earned that, failed with the given plain reason otherwise.
		const unusable = (failedReason) =>
			signedOut ? { state: "signed-out", reason: "muse is not signed in" } : { state: "failed", reason: failedReason };

		if (run.timedOut) {
			return unusable("muse did not answer in time");
		}

		if (run.status !== 0) {
			return unusable("muse usage failed");
		}

		let reply;

		try {
			reply = JSON.parse(run.stdout);
		} catch {
			return unusable("muse usage could not be read");
		}

		if (!isObject(reply)) {
			return { state: "failed", reason: "muse usage could not be read" };
		}

		if (reply.allowance === null) {
			return { state: "signed-out", reason: "muse reports no allowance" };
		}

		if (!isObject(reply.allowance)) {
			return { state: "failed", reason: "muse usage could not be read" };
		}

		const windows = WINDOWS.flatMap(([key, id]) => {
			const window = windowOf(reply.allowance[key], id);

			return window === undefined ? [] : [window];
		});

		if (windows.length === 0) {
			return { state: "failed", reason: "the Muse Code reply had no usage windows" };
		}

		const outcome = { state: "good", windows };
		const plan = planOf(reply.allowance);

		if (plan !== undefined) {
			outcome.plan = plan;
		}

		return outcome;
	},
};
