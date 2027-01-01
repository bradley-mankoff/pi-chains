#!/usr/bin/env node
/**
 * pi-chains-usage: how much of each login is used, in plain words or as one JSON document.
 *
 *   pi-chains-usage [--json] [--no-wait] [--refresh] [--except <provider>]... [--agent-dir <folder>]... [login ...]
 *
 * With no login named it answers for every login the reader finds — Claude, OpenCode
 * Go, Gemini, Muse Code, every Codex seat, every OpenRouter login and every Token
 * Harbor login. A name may be a login's reader id, its provider, or
 * any pi login name sharing it (`claude`, `anthropic` and `claude-bridge` all ask
 * for Claude). The
 * command waits for any check it starts unless `--no-wait` is given: then it prints
 * the saved numbers at once and leaves the check to a detached copy of itself
 * (`--check-only`, an internal spelling the detached copy runs under), because the
 * process printing the saved answer is about to exit and would take an in-process
 * check with it. Without `--refresh` a login is checked when its numbers are more
 * than a minute old, or when its last good check is more than five minutes old and
 * five minutes have passed since its last check attempt, however recent its last
 * answer is — Claude's weekly limits for one model come only from a check, so steady
 * answers alone would leave them old, and counting from the last good check also
 * finds one no check has reported yet. `--refresh` asks for a
 * check now even when the saved numbers are less than a minute old; a provider that
 * answered "too many requests" is still left alone until the time it named, however
 * it is asked. `--except <provider>` (repeatable) leaves a provider out entirely, by
 * the provider id an answer carries (`claude`, `gemini`, `muse`, and so on): a login of
 * such a provider is neither checked nor listed, whether it was asked for by name or as
 * one of every login, and nothing is asked or run for it — no request, no Keychain read,
 * no `agy` or `muse`, no key command. A provider with no login, or one the reader does
 * not know, is no error. It holds for the detached check `--no-wait` leaves behind.
 * `--agent-dir` names the
 * pi folder(s) holding logins and models files, repeatable; the default is pi's
 * agent folder (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`), as the
 * extension reads it.
 *
 * Plain output names each login, its windows with percent used and reset time, its
 * note and unused resets under its windows where it carries them, and
 * when the numbers were checked; a failed or signed-out last check says so plainly
 * beside the last good numbers it kept. `--json` prints the pi-chains-usage/1
 * document instead (see README.md for every field). A check that fails is data in
 * the answer, not a failure of the command: the command exits 0 whenever it could
 * answer, and refuses only a name no login answers to or a login file that is not
 * valid JSON.
 *
 * The saved numbers live in `${XDG_STATE_HOME:-~/.local/state}/pi-chains/usage.json`,
 * readable only by the person and holding no key or token. Beside it,
 * `usage-history.jsonl` keeps one added line for each changed reading (see
 * "The usage history" in README.md), never trimmed and holding no key, token or
 * account name. Credentials are read at check time from pi's login file and model
 * list and Claude Code's Keychain item, and are never printed or saved; Gemini's and
 * Muse Code's stay with their makers' own programs, which the reader runs for their numbers
 * and whose printed output is never saved or shown.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { findKnownLogins, getUsage } from "../lib/usage/reader.mjs";

const USAGE = `Usage: pi-chains-usage [--json] [--no-wait] [--refresh] [--except <provider>]... [--agent-dir <folder>]... [login ...]`;

/** The title each provider's login carries in plain words, by provider id. */
const TITLES = {
	claude: "Claude",
	codex: "Codex",
	gemini: "Gemini",
	muse: "Muse Code",
	"opencode-go": "OpenCode Go",
	openrouter: "OpenRouter",
	tokenharbor: "Token Harbor",
};

/** The plain-words label of each window id, for ids the reader's providers report. */
const WINDOW_LABELS = {
	five_hour: "five-hour",
	weekly: "weekly",
	monthly: "monthly",
	seven_day_opus: "weekly opus",
	seven_day_sonnet: "weekly sonnet",
};

/**
 * Parse the command line: the flags above, `--agent-dir` repeatable, and the login
 * names asked for. Returns the print problem when a flag is not one of them.
 */
const parseArgs = (argv) => {
	const parsed = { json: false, wait: true, refresh: false, checkOnly: false, agentDirs: [], logins: [], exceptProviders: [] };

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];

		if (arg === "--json") {
			parsed.json = true;
		} else if (arg === "--no-wait") {
			parsed.wait = false;
		} else if (arg === "--refresh") {
			parsed.refresh = true;
		} else if (arg === "--check-only") {
			parsed.checkOnly = true;
		} else if (arg === "--help" || arg === "-h") {
			parsed.help = true;
		} else if (arg === "--except") {
			const provider = argv[index + 1];

			if (provider === undefined) {
				return { problem: "--except needs a provider" };
			}

			parsed.exceptProviders.push(provider);
			index += 1;
		} else if (arg.startsWith("--except=")) {
			const provider = arg.slice("--except=".length);

			if (provider.length === 0) {
				return { problem: "--except needs a provider" };
			}

			parsed.exceptProviders.push(provider);
		} else if (arg === "--agent-dir") {
			const dir = argv[index + 1];

			if (dir === undefined) {
				return { problem: "--agent-dir needs a folder" };
			}

			parsed.agentDirs.push(dir);
			index += 1;
		} else if (arg.startsWith("--agent-dir=")) {
			const dir = arg.slice("--agent-dir=".length);

			if (dir.length === 0) {
				return { problem: "--agent-dir needs a folder" };
			}

			parsed.agentDirs.push(dir);
		} else if (arg.startsWith("-")) {
			return { problem: `unknown option ${arg}` };
		} else {
			parsed.logins.push(arg);
		}
	}

	return parsed;
};

/** The time a run is made at: the pinned test clock when one is set, else the real one. */
const nowOf = () => {
	const pinned = Number(process.env.PI_CHAINS_USAGE_TEST_NOW_MS);

	return Number.isFinite(pinned) && pinned > 0 ? pinned : Date.now();
};

/** Leave a requested check to a detached copy of this command, which waits for it and saves its numbers. */
const spawnBackgroundCheck = (parsed) => {
	const args = [import.meta.filename, "--check-only"];

	if (parsed.refresh) {
		args.push("--refresh");
	}

	for (const provider of parsed.exceptProviders) {
		args.push("--except", provider);
	}

	for (const dir of parsed.agentDirs) {
		args.push("--agent-dir", dir);
	}

	args.push(...parsed.logins);

	spawn(process.execPath, args, { detached: true, stdio: "ignore", env: process.env }).unref();
};

/** A two-digit field of a clock time. */
const padTwo = (value) => String(value).padStart(2, "0");

/** The weekday names a time more than a day away shows, by the day's number, as the footer names them. */
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The month names a time more than a week away shows before its time, by the month's number. */
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** One day, for how far away a shown time is. */
const DAY_MS = 24 * 3_600_000;

/** One week: further than this, a weekday alone no longer says which week, so the date shows. */
const WEEK_MS = 7 * DAY_MS;

/**
 * A time as plain words, against the run's own time: HH:MM within a day, its weekday and
 * time further away (the footer's rule for a reset), and day, month and time further than
 * a week away, where a weekday alone would be ambiguous -- a monthly reset, or numbers
 * kept for days after a long sign-out, must not read as tonight's.
 */
const labelOf = (ms, nowMs) => {
	const date = new Date(ms);
	const time = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
	const distance = Math.abs(ms - nowMs);

	if (distance > WEEK_MS) {
		return `${date.getDate()} ${MONTH_NAMES[date.getMonth()]} ${time}`;
	}

	return distance > DAY_MS ? `${WEEKDAY_NAMES[date.getDay()]} ${time}` : time;
};

/** A percent as plain words: whole when the provider gave a whole one, one decimal otherwise. */
const percentText = (percent) => `${Number(percent.toFixed(1))}%`;

/** One window in plain words: its label, how much is used and when it resets (or that the provider gave no reset). */
const windowLineOf = (window, nowMs) =>
	`  ${WINDOW_LABELS[window.id] ?? window.id.replaceAll("_", " ")}: ${percentText(window.percentUsed)} used · ${
		window.resetsAt === null ? "resets not given" : `resets ${labelOf(Date.parse(window.resetsAt), nowMs)}`
	}`;

/** The plain-words word for a check's state where a sentence needs it. */
const stateWordOf = (state) => (state === "signed-out" ? "signed out" : state);

/** A dollar amount as plain words, to the cent. */
const dollarsText = (amount) => `$${Number(amount).toFixed(2)}`;

/** Provider text as one plain line: a line break in it folds to a space, so it cannot leave the two-space indent every line under a login carries. */
const oneLineOf = (text) => text.replaceAll(/\s*\r?\n\s*/g, " ");

/** Token Harbor's free allowance apart from its Pass window, in plain words: whether it is spent, and when it comes back. */
const freeAllowanceLineOf = (freeAllowance, nowMs) =>
	`  free allowance: ${freeAllowance.spent === true ? "spent" : freeAllowance.spent === false ? "not spent" : "spent unknown"}${
		freeAllowance.percentUsed === null ? "" : ` (${percentText(freeAllowance.percentUsed)} used)`
	} · ${freeAllowance.resetsAt === null ? "resets not given" : `resets ${labelOf(Date.parse(freeAllowance.resetsAt), nowMs)}`}`;

/**
 * One login in plain words: its title, the pi logins sharing it and any plan or
 * account name, its windows (or its balance, for a login paid down, and Token
 * Harbor's free allowance apart from its Pass window), and the state of its last
 * check beside the time its numbers were checked.
 */
const loginLinesOf = (login, nowMs) => {
	const title = TITLES[login.provider] ?? login.provider;

	const header = `${title}${login.piLogins.length > 0 ? ` (${login.piLogins.join(", ")})` : ""}${
		login.plan === null ? "" : ` · plan ${login.plan}`
	}${login.accountName === null ? "" : ` · account ${login.accountName}`}`;

	const lines = [header];
	const stateWord = stateWordOf(login.check.state);

	for (const window of login.windows) {
		lines.push(windowLineOf(window, nowMs));
	}

	if (login.balance !== null) {
		const { remaining, totalCredits } = login.balance;

		lines.push(
			`  balance: ${
				typeof remaining === "number"
					? `${dollarsText(remaining)} left${typeof totalCredits === "number" ? ` of ${dollarsText(totalCredits)}` : ""}`
					: typeof remaining === "string"
						? remaining
						: JSON.stringify(login.balance)
			}`,
		);
	}

	if (login.freeAllowance !== null) {
		lines.push(freeAllowanceLineOf(login.freeAllowance, nowMs));
	}

	// A Codex seat's note (Codex's own words where a limit is reached) and its unused
	// resets, under its windows: each reset with its title and when it expires, as the
	// windows show their resets.
	if (login.note !== null) {
		lines.push(`  note: ${oneLineOf(login.note)}`);
	}

	for (const credit of login.resetCredits) {
		lines.push(
			`  reset: ${oneLineOf(credit.title)} · expires ${
				credit.expiresAt === null ? "not given" : labelOf(Date.parse(credit.expiresAt), nowMs)
			}`,
		);
	}

	if (login.windows.length === 0 && login.balance === null && login.freeAllowance === null) {
		lines.push("  no usage numbers yet");
	}

	// The numbers' own checked time: a window's, a balance's, or the free allowance's,
	// whichever this login reports — kept with the numbers when a later check fails, so
	// a kept balance shows its age exactly as kept windows do.
	const numbersAt = login.windows[0]?.checkedAt ?? login.balance?.checkedAt ?? login.freeAllowance?.checkedAt;

	if (login.check.state === "good") {
		if (numbersAt !== undefined) {
			lines.push(`  checked ${labelOf(Date.parse(numbersAt), nowMs)}`);
		}
	} else if (numbersAt !== undefined) {
		lines.push(
			`  showing numbers checked ${labelOf(Date.parse(numbersAt), nowMs)}; last check ${stateWord}${login.check.checkedAt === undefined ? "" : ` ${labelOf(Date.parse(login.check.checkedAt), nowMs)}`}${
				login.check.reason === undefined ? "" : ` — ${login.check.reason}`
			}`,
		);
	} else {
		lines.push(`  ${stateWord}${login.check.reason === undefined ? "" : ` — ${login.check.reason}`}`);
	}

	return lines;
};

/** The whole plain answer: one block per login, a blank line between them, times labelled against the run's own time. */
const plainTextOf = (document) => {
	const nowMs = Date.parse(document.checkedAt);

	return document.logins.length === 0 ? "no logins found\n" : `${document.logins.map((login) => loginLinesOf(login, nowMs).join("\n")).join("\n\n")}\n`;
};

const main = async () => {
	const parsed = parseArgs(process.argv.slice(2));

	if ("problem" in parsed) {
		process.stderr.write(`pi-chains-usage: ${parsed.problem}\n${USAGE}\n`);

		return 2;
	}

	if (parsed.help === true) {
		process.stdout.write(`${USAGE}\n`);

		return 0;
	}

	const agentDirs = parsed.agentDirs.length > 0 ? parsed.agentDirs : [process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")];
	const now = nowOf();

	// A login file that cannot be read as one JSON object is refused by name: the reader
	// throws that same plain reason from getUsage and findKnownLogins below, and the
	// catch at the foot of this file prints it and exits 1, so a damaged auth.json never
	// reads as "no logins found" to a person or to a module caller.

	if (parsed.logins.length > 0) {
		const known = await findKnownLogins({ agentDirs, now });
		const answerable = new Set(known.flatMap((login) => [login.id, login.provider, ...login.piLogins]));
		const unknown = parsed.logins.filter((name) => !answerable.has(name));

		if (unknown.length > 0) {
			process.stderr.write(`pi-chains-usage: no login named ${unknown.map((name) => `"${name}"`).join(", ")}\n`);

			return 2;
		}
	}

	if (!parsed.wait && !parsed.checkOnly) {
		spawnBackgroundCheck(parsed);
	}

	// The pinned test timeout, like the pinned test clock: only a test sets it.
	const testTimeout = Number(process.env.PI_CHAINS_USAGE_TEST_TIMEOUT_MS);

	const document = await getUsage({
		logins: parsed.logins,
		exceptProviders: parsed.exceptProviders,
		wait: parsed.wait,
		refresh: parsed.refresh,
		startChecks: parsed.checkOnly || parsed.wait,
		agentDirs,
		now,
		timeoutMs: Number.isFinite(testTimeout) && testTimeout > 0 ? testTimeout : undefined,
	});

	if (!parsed.checkOnly) {
		process.stdout.write(parsed.json ? `${JSON.stringify(document, null, 2)}\n` : plainTextOf(document));
	}

	return 0;
};

try {
	process.exitCode = await main();
} catch (error) {
	process.stderr.write(`pi-chains-usage: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
}
