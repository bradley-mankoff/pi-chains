/**
 * Chains and role registration: reading the Chains files, and registering one virtual
 * model per role whose route sends each request to a seat.
 *
 * A Chain is the ordered list of models one role runs on, each with its thinking level
 * (GLOSSARY.md, fac-qpv.1). This part reads the Chains file from PI_CHAINS_FILE when it
 * names an existing file, else from pi's agent folder, <agent dir>/chains.json, and registers
 * one virtual model per role under the "chain" provider, such as chain/pm, chain/spec-review,
 * chain/work and chain/scout. Pi records the virtual model as the session's selection and the
 * physical model on every assistant message, so a session shows which model actually answered.
 * The route registered for a role keeps the holders the router reads at each request, asks seat
 * choice (lib/chain/seat-choice.ts) where the request goes, and is the one place a routed
 * serving seat is announced, described below.
 *
 * A project can override some of the Mac's roles without touching the Mac's Chains file. Beside
 * that file — after resolving links, so every pi folder linked to one Mac file shares the same
 * project files — a project's file at chains-projects/<owner>/<repo>.json (for a git origin that
 * names owner/repo) or chains-projects/<folder>.json (named by the main checkout's folder, when
 * the origin names no owner/repo) holds only the roles it overrides, in the Chains file's shape: such a
 * role replaces the Mac's role of the same name whole. An empty list removes the role for the
 * project. A role only the project names is added for it. A session finds its project from
 * its working folder's git origin, so a project's Manager, its Epic Managers' worktrees and its
 * Runs' clones all use the same file. A session outside any git repo uses the Mac's Chains alone.
 * Move-at percents stay Mac-only: a project's "accounts" key, if it has one, is ignored. Edits
 * to the project file are re-read at the session's next request, as edits to the Mac's file are.
 *
 * When a session starts in a pi folder, and again when a re-read of the Chains files registers
 * or unregisters a chain role, this part writes that folder's registered-model list to
 * registered-models.json in the folder (pi's agent folder, as above): every model pi has
 * registered there whose provider has configured auth in that folder, by provider, model id,
 * the API it speaks and its base URL where it names one, the chain roles themselves excluded,
 * and no credential in it. A model object can carry provider headers. Only those four fields
 * are ever written.
 * pi-chains-config offers the models every given folder's list names, which is how a model an
 * extension registers at run time (such as pi-claude-bridge's) becomes a choice there even
 * though no models file names it, and stays one after the last role naming it moves off it. A
 * folder with no list yet — no session has started there since this writing began — is read by
 * pi-chains-config from its models files instead, offering only the providers that folder can
 * run (an account in its auth.json, or its own apiKey in its models.json), as a list would. A
 * failed write is reported once and never stops the session.
 *
 * Every role's model is registered when pi loads this extension, and the entries behind a
 * registered role live in a holder the router reads at each request: before routing, this part
 * checks the Chains files' modification times and sizes against their last reads, and when
 * either changed it reads and validates the files again and replaces each registered role's
 * entries in its holder. An edit (a reordered Chain, a changed model, thinking level or seat
 * list) reaches every live pane at its next request, Run nodes included, with no /reload. When
 * a re-read changes the set of roles — from either file — it registers each added role's model
 * and unregisters each removed role's through pi's virtual-model registration, which pi
 * applies at once after start-up. A new role is usable within seconds. A removed role leaves
 * the model list. A session already on a removed role fails its next request with a message
 * naming the role. Registration after start-up can fail where Archon shares one loaded
 * extension between a Run's nodes and an earlier node's disposed session has invalidated pi's
 * runtime. A re-read updates every holder and the move thresholds first, and only then
 * registers or unregisters each role in its own try: a failure there is reported once naming
 * the role and saying /reload or a new session makes it usable, and never stops the rest of
 * the same save from taking effect. A role named with an empty list in the Mac's file registers
 * no model until entries appear. A role the edit empties leaves the same way as a removed one. A
 * file that fails validation keeps the last good entries for every role and is reported once per
 * change, as a malformed file is at load. A validated re-read that changed the role list
 * records that in its chains_reloaded routing line. The one pi.* call a re-read makes is the
 * (un)registration above, and the timed resume is sent by its timer callback, not by a handler.
 *
 * A seat whose model this pi folder does not have can take no request: the seat choice passes
 * it over, and this part's route shows a warning naming the file the entry came from, the role
 * and the entry, once per read of the Chains file, so the mistake is visible without stopping
 * the session.
 *
 * Beside the footer texts, this part announces the serving seat on pi's event bus, on the
 * channel pi-chains:serving, at the moment the router sends a request to a seat and before the
 * answer arrives, so another extension can know which login is serving a session while its
 * answer is still being written. The announcement carries exactly five fields, all text:
 * sessionId (pi's id for the session), role (the Chain role as the Chains file writes it),
 * login (the seat's provider name as the Chains file writes it, such as claude-bridge), model
 * (the model's id with no provider in front of it) and thinking (the thinking level of the
 * Chain entry in use), read from the same serving-seat record the footer texts are published
 * from. It goes out when that record was empty or a prediction, or when the role, login, model
 * or thinking level differs from the seat it held: a session's first request, the first after a
 * reload or a session switch, a fall to another seat in the middle of a turn, a climb back up
 * the Chain and a return from a hand-picked model or another role each announce once, and a
 * turn that falls through several seats announces each one as its request goes out, the last
 * seat tried staying announced when every seat fails. A retry or another request on the same
 * seat announces nothing. The seat predicted for a pane that has not sent a message yet is
 * never announced, and neither is a hand-picked model nor a direct request another extension
 * makes for a role the session is not on. Terminal, print, JSON and RPC sessions all announce,
 * though the footer texts are published only in a terminal. With no readable session id nothing
 * is announced, and a listener that fails never stops or changes a request.
 *
 * A conversation summary that gets through proves its login works, as an ordinary answer does,
 * so it clears the used-up and unavailable marks of the login and model that served it, each
 * clearing writing its usual routing line, and the person's next message goes through on that
 * login. For a summary pi makes itself — a compaction or a branch summary — that is the seat the
 * Chain chose for the summary request, remembered for this session when the router routes that
 * direct request, or the hand-picked model selected when pi announced the summary when no Chain
 * was involved, which pi sends its summary to itself. For one an extension makes, the request
 * goes outside the router to the physical model that answered last in the conversation being
 * summarized, as pi-cached-compaction sends its summary there, so that seat is remembered for
 * this session when pi announces the compaction or the tree navigation. Which maker a summary
 * had decides which of those seats is cleared, so a login that served nothing is never cleared
 * in its place. Which selection counts for a compaction and for a branch summary is stated
 * once, at SummaryCandidates below. A summary that fails or is cancelled clears nothing, and a
 * tree navigation with no summary entry clears nothing. The remembered seat is keyed by
 * session, so sessions sharing one process never clear each other's logins, and the clearing
 * works from the remembered login and model themselves, so switching model before or during a
 * summary — to a hand-picked model, or to a role that does not list the seat that served it —
 * never leaves that login marked.
 *
 * A broken file never stops a session: this part reports it and the session keeps the model it
 * was going to use. A Mac with no file has no role to select until one is there.
 *
 * The file is a JSON object from a role to its Chain:
 *
 *   {
 *     "accounts": { "codex-a": 98, "claude-bridge": 97 },
 *     "pm": [
 *       { "model": "claude-bridge/claude-opus-5-5", "thinking": "medium" },
 *       { "model": "gpt-6.1-sol", "thinking": "high", "seats": ["codex-a", "codex-b"] }
 *     ]
 *   }
 *
 * "accounts" is reserved and is therefore never a role: it maps each account to the percent of its
 * watched window at which sessions leave it on purpose, a number from 1 to 100, for accounts on
 * bigger plans that can run closer to their limit. An account it does not name keeps its provider's
 * default (Claude 95, Codex 90, OpenCode Go 95, and 98 of the week where the usage reader says its
 * provider part watches the weekly window). An invalid value is reported like a malformed
 * role, that account gets its default, and no role is unregistered and no session is stopped by it.
 *
 * An entry may also carry "fast": true or false, plain or seat-group alike, to choose the
 * service tier of the requests this part routes to it. True sends a Codex request (one on the
 * openai-codex-responses or openai-responses API) at the priority tier, and any other routed
 * request to such a model carries no service_tier at all, even one another add-on set. The
 * Chains file decides the tier of every routed request. A model picked by hand outside a role
 * keeps its payload untouched. Seat choice (lib/chain/seat-choice.ts) applies that tier by
 * rewriting the payload in pi's before_provider_request event, because a route cannot carry
 * one; it applies only to the payload of the request the router chose last. A "fast" that is not true or false, or true on
 * an entry whose API has no tier, warns once per read of the Chains file, naming the Chains
 * file, the role and the entry's model and saying to remove fast from that entry. Neither
 * unregisters a role and both run at the normal tier. A routed request sent at the priority
 * tier names "serviceTier": "priority" on its routing line.
 *
 * An entry's model is "provider/model", the provider first, so a model id may itself contain
 * slashes. An entry with "seats" names the model alone, because every seat serves it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type {
	ExtensionAPI,
	ExtensionContext,
	SessionBeforeCompactEvent,
	SessionBeforeTreeEvent,
	SessionCompactEvent,
	SessionTreeEvent,
} from "@earendil-works/pi-coding-agent";
import {
	ACCOUNTS_KEY,
	isPercent,
	isPathSegment,
	mergeProjectChains,
	ownerRepoOfOrigin,
	parseStoredChains,
	projectChainsPath,
} from "../chains-rules.mjs";
import type { ParsedStoredChains } from "../chains-rules.mjs";
import { errorMessage, isObject, readJsonObject, writeFileInOneMove } from "../files.mjs";
import {
	accountsPath,
	capturedOf,
	clearExpiredPlannedMarks,
	marksOf,
	modeOf,
	plannedMarksOf,
	readAccountsFile,
	selectedModelOf,
	sessionIdOf,
	sessionKeyOf,
	unavailableMarksOf,
} from "./shared-file.js";
import type { CapturedContext } from "./shared-file.js";
import { isUsageLimit } from "./usage-limits.js";
import { applySavedReaderReadings, handPickedAccountOf, readerQueryForAccount } from "./readings.js";
import type { ApplyPlannedMark, LastRoutedHolder, MoveThresholds, ReaderLoginQuery } from "./readings.js";
import {
	clearServingSeat,
	publishModelStatus,
	publishUsageStatus,
	registerUsageStatusPublisher,
	replaceServingSeat,
	usageStatusPublisherOf,
} from "./footer.js";
import type { ServingSeat, UsageStatusRefresh } from "./footer.js";
import { logRoutingEvent } from "./routing-log.js";
import type { RoutingEventDetails } from "./routing-log.js";
import { reportOnce, reportWarning } from "./reporting.js";
import {
	accountAt,
	announceMarkedUnavailableSeats,
	branchOf,
	claimChosenSeat,
	chooseRouteSeat,
	clearMarksOfSeat,
	clearNotInPlanSeats,
	hasModel,
	latestSuccessfulAnswerOf,
	nextChainSeat,
	limitAt,
	routingSeatOf,
	seatRefOf,
	sessionSeatTurnOf,
	serviceTierOf,
	usedUpMessage,
} from "./seat-choice.js";
import type { Chain, ChainHolder, ChainsHolders, RouterState, SeatRef } from "./seat-choice.js";

export type Chains = Record<string, Chain>;

/**
 * One read of the Chains file: the Chains by role, each account's move threshold from "accounts",
 * the report for each malformed role or accounts entry, every role the file names, malformed
 * ones included, and the roles it names with an empty list — a role with no entries yet, which
 * registers no model and reports nothing — or the problem that kept the whole file from being
 * read as one JSON object.
 */
type ChainsRead =
	| { chains: Chains; emptyRoles: Array<string>; errors: Array<string>; moveThresholds: MoveThresholds; namedRoles: Array<string> }
	| { problem: string };

/** When the Chains file last changed, as its path, modification time and size name it. */
type ChainsFileStamp = { path: string; mtimeMs: number; size: number };

/**
 * One read of a project's Chains file: the roles it overrides beside the Mac's, the roles it
 * removes with an empty list, the roles whose own entry is malformed (so a re-read keeps their
 * holders instead of falling back to the Mac's entries), the report for each malformed role, and
 * every role the file names, removed ones included — or the problem that kept the whole file
 * from being read as one JSON object.
 */
type ProjectChainsRead =
	| { chains: Chains; errors: Array<string>; removals: Array<string>; malformedRoles: Array<string>; namedRoles: Array<string> }
	| { problem: string };

/**
 * One project's usable Chains: one read of its project file that a session can run on, beside
 * the path it was read from, so the file a role's entries came from travels with the Chains
 * themselves. A project file that cannot be read as one JSON object has no usable form here;
 * the problem is reported where the read happens (see normalisedProjectChains).
 */
type ProjectChains = {
	path: string;
	chains: Chains;
	errors: Array<string>;
	removals: Array<string>;
	malformedRoles: Array<string>;
	namedRoles: Array<string>;
};

/** The two Chains files a session reads: the Mac's file, and its project's usable Chains when it has one. */
type ChainsFiles = { macPath: string; project: ProjectChains | undefined };

/** Where a session's project is found from: its working folder, the project file that folder resolves to, and that file's stamp as last read. */
type ProjectLocation = { cwd: string; path: string | undefined; stamp: ChainsFileStamp | undefined };

/**
 * The live Chains: the holders a re-read replaces in place, each account's move threshold (mutated in
 * place, so the response handler holds the same object), the stamp of the Mac's Chains file as last
 * read, where the session's project is found from (its folder, its project file and that file's
 * stamp as last read, grouped as one location), and the
 * misplaced-"fast" warnings already shown for the files as last read, which a re-read clears,
 * and the file each role's current entries came from (the Mac's or its project's), so a warning
 * about an entry names the file holding that entry. It also holds the extension API and the last
 * routed request a re-read needs to register a role the edit added, because registration after
 * start-up is applied by pi at once.
 */
export type LiveChains = {
	pi: ExtensionAPI;
	/** Early moves' planned-mark application, wired in by the extension entry (which alone can import early moves without a cycle) for the router's reader ask. */
	applyPlannedMark?: ApplyPlannedMark;
	lastRouted: LastRoutedHolder;
	holders: ChainsHolders;
	sources: Record<string, string>;
	moveThresholds: MoveThresholds;
	stamp: ChainsFileStamp;
	project: ProjectLocation;
	fastWarnings: Set<string>;
	missingModelWarnings: Set<string>;
};

/**
 * How long one git command that finds a session's project may run before its answer is dropped
 * and the Mac's Chains stand alone. The command runs synchronously (spawnSync), so a slow git
 * blocks the caller for up to this long per call: finding a project makes up to three calls at
 * session load, and only again when the session's working folder changes.
 */
const GIT_COMMAND_TIMEOUT_MS = 5000;

/**
 * The Chains file: PI_CHAINS_FILE when it names an existing file, else pi's agent folder,
 * PI_CODING_AGENT_DIR when set and ~/.pi/agent otherwise. A PI_CHAINS_FILE that names no
 * file falls through to the agent folder, so a pane before its first copy still runs on the
 * Mac-wide Chains; any other problem with the PI_CHAINS_FILE file is reported with that
 * path and registers nothing from the agent folder.
 */
const chainsPath = (): string => {
	const overridePath = process.env.PI_CHAINS_FILE;

	if (overridePath && existsSync(overridePath)) {return overridePath;}

	return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "chains.json");
};

/** What one git command in a working folder printed, trimmed, or undefined when git is unavailable, the folder is in no repo, or the command failed. */
const gitText = (cwd: string, args: Array<string>): string | undefined => {
	try {
		const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: GIT_COMMAND_TIMEOUT_MS });

		if (result.status !== 0) {return undefined;}

		const text = result.stdout.trim();

		return text.length > 0 ? text : undefined;
	} catch {
		return undefined;
	}
};

/**
 * The project file for the project a working folder belongs to, beside the Mac's Chains file:
 * chains-projects/<owner>/<repo>.json when the repo's git origin names owner/repo, else
 * chains-projects/<folder>.json named by the main checkout's folder — a linked worktree's common
 * folder, never the worktree's own — so a project's Manager, its Epic Managers' worktrees and its
 * Runs' clones all find the same file. Undefined outside any git repo, where the Mac's Chains stand alone.
 */
const findProjectChainsPath = (cwd: string): string | undefined => {
	const top = gitText(cwd, ["rev-parse", "--show-toplevel"]);

	if (top === undefined) {return undefined;}

	const origin = gitText(cwd, ["remote", "get-url", "origin"]);
	const ownerRepo = origin !== undefined ? ownerRepoOfOrigin(origin) : undefined;

	if (ownerRepo !== undefined) {return projectChainsPath(chainsPath(), [ownerRepo.owner, ownerRepo.repo]);}

	const common = gitText(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const folder = common !== undefined && basename(common) === ".git" ? basename(dirname(common)) : basename(top);

	if (!isPathSegment(folder)) {return undefined;}

	return projectChainsPath(chainsPath(), [folder]);
};

/** The reports a shared parse produced, each prefixed with the file it came from: its problems first, then its warnings. */
const reportsWithPath = (path: string, parsed: ParsedStoredChains): Array<string> => [
	...parsed.problems.map((problem) => `chains: ${path} ${problem}`),
	...parsed.warnings.map((warning) => `chains: ${path} ${warning}`),
];

/**
 * Read the Mac's Chains file: its Chains, its empty roles and its move thresholds, beside the
 * report for each malformed role, accounts entry or misplaced "fast". The roles themselves are
 * parsed by parseStoredChains in the shared module (lib/chains-rules.mjs), which both this
 * extension and the settings program read them by, so a value means the same thing in both. What
 * this read adds is the Mac's own reserve: "accounts" is never a role there either, its bad
 * entries are reported like a malformed role's and that account keeps its provider's default,
 * and every role still registers.
 */
const readChains = (path: string): ChainsRead => {
	const read = readJsonObject(path);

	if ("problem" in read) {return { problem: read.problem };}

	const parsed = parseStoredChains(read.file, false);
	const moveThresholds: MoveThresholds = {};
	const errors: Array<string> = [];

	if (ACCOUNTS_KEY in read.file) {
		const accounts = read.file[ACCOUNTS_KEY];

		if (!isObject(accounts)) {
			errors.push(`chains: ${path} "accounts" is not an object mapping each login to its move threshold in percent, a number from 1 to 100`);
		} else {
			for (const [account, threshold] of Object.entries(accounts)) {
				if (!isPercent(threshold)) {
					errors.push(`chains: ${path} "accounts" gives "${account}" the threshold ${JSON.stringify(threshold)}; a move threshold is a number from 1 to 100`);
					continue;
				}

				moveThresholds[account] = threshold;
			}
		}
	}

	errors.push(...reportsWithPath(path, parsed));

	return { chains: parsed.chains, emptyRoles: parsed.emptyRoles, errors, moveThresholds, namedRoles: parsed.namedRoles };
};

/**
 * Read a project's Chains file by the same shared parsing, in project scope: a role with a
 * non-empty list replaces the Mac's role of the same name whole, an empty list removes that role
 * for the project, and a malformed role is reported beside the others, which stand. Move-at
 * percents stay Mac-only, so a project's reserved "accounts" key is ignored whole, as the
 * shared parsing skips it.
 */
const readProjectChains = (path: string): ProjectChainsRead => {
	const read = readJsonObject(path);

	if ("problem" in read) {return { problem: read.problem };}

	const parsed = parseStoredChains(read.file, true);
	const errors = reportsWithPath(path, parsed);

	return { chains: parsed.chains, errors, removals: parsed.removals, malformedRoles: parsed.malformedRoles, namedRoles: parsed.namedRoles };
};

/**
 * One project file normalised at its read, in exactly one of three shapes a caller branches
 * on once: a usable project, carrying the reports its read produced on its own `errors` (its
 * malformed roles and warnings); an unreadable file, naming the problem that kept it from
 * being read as one JSON object; or no project file at all. Nothing is inferred from an absent
 * project or a reports list: an unreadable file says so in its `kind`, as its problem says why.
 */
type NormalisedProjectChains =
	| { kind: "usable"; project: ProjectChains }
	| { kind: "unreadable"; problem: string }
	| { kind: "none" };

/**
 * One project file read once into its usable form, or unreadable when it cannot be read as one
 * JSON object, or none when the session has no project file.
 */
const normalisedProjectChains = (path: string | undefined): NormalisedProjectChains => {
	if (path === undefined) {return { kind: "none" };}

	const read = readProjectChains(path);

	if ("problem" in read) {return { kind: "unreadable", problem: read.problem };}

	return { kind: "usable", project: { path, ...read } };
};

/** The file a role's effective entries came from: its project's file when the project overrides that role with a valid Chain, else the Mac's. */
const sourceOfRole = (role: string, files: ChainsFiles): string =>
	files.project !== undefined && role in files.project.chains ? files.project.path : files.macPath;

/** Whether two file stamps name the same unchanged file, a missing project file counting as no stamp. */
const stampsEqual = (a: ChainsFileStamp | undefined, b: ChainsFileStamp | undefined): boolean =>
	a?.path === b?.path && a?.mtimeMs === b?.mtimeMs && a?.size === b?.size;

/** The Chains file's stamp: its path, modification time and size, with -1 for the time and size when the file is not there. */
const stampOfChainsFile = (path: string): ChainsFileStamp => {
	try {
		const stats = statSync(path);

		return { path, mtimeMs: stats.mtimeMs, size: stats.size };
	} catch {
		return { path, mtimeMs: -1, size: -1 };
	}
};

/**
 * The live Chains at load: the Mac's file as read now, its project's usable Chains when the
 * session's working folder has one, every role's holder and source file, each account's move
 * threshold from "accounts", and the reports for every malformed role, project role or
 * accounts entry, which the caller shows once at load. A Mac file that cannot be read as one
 * JSON object registers nothing from the agent folder, as a re-read keeps the last good
 * entries. The session's project comes from its working folder at load, where no handler's
 * ctx is at hand yet; a re-read recomputes it from the handler's ctx if that folder changes.
 */
export const loadLiveChains = (pi: ExtensionAPI) => {
	const path = chainsPath();
	const read = readChains(path);
	const initialProjectPath = findProjectChainsPath(process.cwd());
	const normalisedProject = normalisedProjectChains(initialProjectPath);

	const project = normalisedProject.kind === "usable" ? normalisedProject.project : undefined;

	const projectErrors =
		normalisedProject.kind === "usable"
			? normalisedProject.project.errors
			: normalisedProject.kind === "unreadable"
				? [`chains: ${normalisedProject.problem}`]
				: [];

	const files: ChainsFiles = { macPath: path, project };

	const chains: Chains = "problem" in read ? {} : mergeProjectChains(read, project).chains;

	const errors: Array<string> = "problem" in read ? [`chains: ${read.problem}`] : [...read.errors, ...projectErrors];

	const moveThresholds: MoveThresholds = "problem" in read ? {} : read.moveThresholds;

	const holders: ChainsHolders = Object.fromEntries(
		Object.entries(chains).map(([role, entries]): [string, ChainHolder] => [role, { entries }]),
	);

	const sources: Record<string, string> = Object.fromEntries(
		Object.keys(chains).map((role): [string, string] => [role, sourceOfRole(role, files)]),
	);

	const lastRouted: LastRoutedHolder = { current: undefined };

	const live: LiveChains = {
		pi,
		lastRouted,
		holders,
		sources,
		moveThresholds,
		stamp: stampOfChainsFile(path),
		project: {
			cwd: process.cwd(),
			path: initialProjectPath,
			stamp: initialProjectPath === undefined ? undefined : stampOfChainsFile(initialProjectPath),
		},
		fastWarnings: new Set<string>(),
		missingModelWarnings: new Set<string>(),
	};

	return { live, errors };
};

/** One model in a folder's registered-model list, as written here: provider, id, API and base URL where the model names them, and never a credential. */
type ListedModel = { provider: string; id: string; api?: string; baseUrl?: string };

/**
 * Write this pi folder's registered-model list, registered-models.json in pi's agent folder:
 * every available model pi has registered there — getAvailable(), the models whose provider
 * has configured auth in this folder — by provider, model id, API and base URL where the model
 * names one, deduplicated and sorted,
 * the chain roles excluded because they are pi-chains' own virtual models, never a physical
 * model a Chain entry can name. Pi's whole built-in catalogue is registered whether or not
 * anyone is signed in for a provider, so listing getAll() would offer about seventeen hundred
 * models no pane in this folder can reach; an extension's provider with a configured account
 * (pi-claude-bridge's, say) stays listed. Only those fields leave the registry — provider,
 * model id, API and base URL where the model names one: a model object can carry provider
 * headers, and a credential is never written. The base URL stands
 * beside them so the usage reader can find a run-time-registered login known by its address.
 * The list is written to a
 * temporary file beside it and renamed over it in one move, so no reader sees half of it. A failure
 * to read the registry or write the file is reported once and never stops the session: the
 * settings program falls back to the folder's models files while no list stands there.
 */
export const writeRegisteredModels = (ctx: ExtensionContext): void => {
	const path = join(getAgentDir(), "registered-models.json");

	try {
		const listed = new Map<string, ListedModel>();

		for (const model of ctx.modelRegistry.getAvailable()) {
			if (typeof model.provider !== "string" || model.provider.length === 0 || model.provider === "chain") {continue;}

			if (typeof model.id !== "string" || model.id.length === 0) {continue;}

			const qualified = `${model.provider}/${model.id}`;

			if (!listed.has(qualified)) {
				const entry: ListedModel = { provider: model.provider, id: model.id };

				if (typeof model.api === "string" && model.api.length > 0) {entry.api = model.api;}

				if (typeof model.baseUrl === "string" && model.baseUrl.length > 0) {entry.baseUrl = model.baseUrl;}

				listed.set(qualified, entry);
			}
		}

		const models = [...listed.values()].sort((left, right) => `${left.provider}/${left.id}`.localeCompare(`${right.provider}/${right.id}`));

		writeFileInOneMove(path, `${JSON.stringify({ models }, null, 2)}\n`);
	} catch (error) {
		reportOnce(`chains: cannot write the registered-model list ${path}: ${errorMessage(error)}`, ctx.mode);
	}
};

/**
 * Re-read the Chains files when either changed since the last read, and replace each registered
 * role's entries in its holder with the effective entries: the Mac's Chains with the project's
 * overrides in their place. Called at each route (and before a planned move is worked out, which
 * runs just before the route it prepares for). When the re-read changes the set of roles — a role
 * added, removed, or emptied in the Mac's file, from either file — each added role is registered
 * and each removed role unregistered through pi's virtual-model registration, which pi applies
 * at once after start-up, so the change reaches running sessions with no /reload; the
 * chains_reloaded line records it in its reason. The holders (an added role's included) and
 * the move thresholds are replaced before any registration is attempted, and each registration
 * or unregistration runs in its own try: registration can fail after start-up because Archon
 * shares one loaded extension between the nodes of a Run, and disposing an earlier node's
 * session invalidates pi's runtime (AgentSession.dispose calls _extensionRunner.invalidate,
 * after which assertActive throws on every pi.* call), so one role's failure is reported once
 * naming the role and saying /reload or a new session makes it usable, while the rest of the
 * same save — edited entries, new thresholds, other roles' registrations and removals — still
 * takes effect. A file that fails validation as a whole keeps
 * the last good entries for every role; a role whose own entry is malformed likewise keeps its
 * holder, while the valid roles still replace theirs. Each outcome is reported once per change,
 * not once per request: the stamps are taken before the read, so later requests see no change
 * until a file changes again. A validated re-read writes one chains_reloaded line. A failure to
 * re-read at all never stops the request. The project is found from the session's working
 * folder, recomputed only when that folder changes.
 */
export const refreshChainsIfChanged = (live: LiveChains, ctx: ExtensionContext, role: string): void => {
	const captured = capturedOf(ctx);
	const path = chainsPath();

	if (ctx.cwd !== live.project.cwd) {
		live.project = { cwd: ctx.cwd, path: findProjectChainsPath(ctx.cwd), stamp: undefined };
	}

	const projectPath = live.project.path;
	const stamp = stampOfChainsFile(path);
	const projectStamp = projectPath === undefined ? undefined : stampOfChainsFile(projectPath);

	if (stampsEqual(stamp, live.stamp) && stampsEqual(projectStamp, live.project.stamp)) {return;}

	live.stamp = stamp;
	live.project = { ...live.project, stamp: projectStamp };

	// A changed Chains file may have fixed the model or the seat list, so every not-in-plan
	// seat is eligible again. The line already shown for one is not repeated (notInPlanAnnounced).
	clearNotInPlanSeats();

	// Once per change, the way a malformed file is reported at load.

	try {
		const read = readChains(path);

		if ("problem" in read) {
			reportWarning(`chains: ${read.problem}`, ctx);

			return;
		}

		const normalisedProject = normalisedProjectChains(projectPath);

		if (normalisedProject.kind === "unreadable") {
			reportWarning(`chains: ${normalisedProject.problem}`, ctx);

			return;
		}

		const project = normalisedProject.kind === "usable" ? normalisedProject.project : undefined;
		const files: ChainsFiles = { macPath: path, project };
		const effective = mergeProjectChains(read, project);

		// A misplaced "fast" on an API with no tier warns once per read, at the entry's first
		// route after the read, so a re-read clears the warnings already shown: a mistake still
		// in the file warns again on the next route, and one the edit removed stays silent. A
		// non-boolean "fast" needs no clearing here, because it travels through read.errors and
		// is reported with every re-read.
		live.fastWarnings.clear();
		live.missingModelWarnings.clear();

		// Added comes from the valid Chains, so a malformed new role is reported as malformed and
		// nothing else; removed comes from every role the effective files name, so a role still
		// named there, malformed or not, keeps its last good entries — except a role the files
		// now name with an empty list, which has no entries any more and leaves like a removed one.
		const added = Object.keys(effective.chains).filter((name) => !(name in live.holders));
		const removed = Object.keys(live.holders).filter((name) => !effective.effectiveRoles.includes(name) || effective.emptyRoles.includes(name));

		// Every holder and the move thresholds first, registrations second: an added role is
		// given its holder here, and only the registrations below can fail, so a failure cannot
		// leave holders after the added role on their old entries, keep the old thresholds, or
		// keep a removed role routing — the stamps above have already advanced, and no later
		// request would re-read this save.
		for (const [name, entries] of Object.entries(effective.chains)) {
			const holder = live.holders[name];

			live.sources[name] = sourceOfRole(name, files);

			if (holder) {
				holder.entries = entries;
			} else {
				live.holders[name] = { entries };
			}
		}

		for (const account of Object.keys(live.moveThresholds)) {delete live.moveThresholds[account];}

		Object.assign(live.moveThresholds, read.moveThresholds);

		for (const error of read.errors) {reportWarning(error, ctx);}

		if (normalisedProject.kind === "usable") {
			for (const error of normalisedProject.project.errors) {reportWarning(error, ctx);}
		}

		// Each added role is registered now, through pi's virtual-model registration, which pi
		// applies at once after start-up: the model appears in this session's list and routes
		// through the holder created above, with no /reload. Registration can fail here even
		// though it succeeded at load: Archon shares one loaded extension between the nodes of
		// a Run, and disposing an earlier node's session invalidates pi's runtime
		// (AgentSession.dispose calls _extensionRunner.invalidate, after which pi's assertActive
		// throws on every pi.* call), so a later node's re-read throws on registration. Each
		// role therefore registers in its own try, and a failure is reported once naming the
		// role; its holder above stands ready for the /reload or new session that registers it
		// for real, and no other role's registration waits on it.
		const reportRegistrationFailure = (verb: string, name: string, error: unknown, remedy: string): void => {
			reportWarning(
				`chains: cannot ${verb} role "${name}" (${errorMessage(error)}); run /reload or start a new session ${remedy}`,
				ctx,
			);
		};

		for (const name of added) {
			try {
				register(live, name, live.holders[name]);
			} catch (error) {
				reportRegistrationFailure("register", name, error, `to make role "${name}" usable`);
			}
		}

		// A role the edit removed leaves routing at once: its holder goes first, so no route
		// reads its last good entries again even when unregistration then fails, and its model
		// is unregistered in its own try, for the same stale-runtime reason as above. A session
		// already on it fails its next request naming the role (the router throws when its own
		// role was removed in this re-read; pi's dispatch names the unregistered model after it).
		for (const name of removed) {
			delete live.holders[name];
			delete live.sources[name];

			try {
				live.pi.unregisterVirtualModel("chain", name);
			} catch (error) {
				reportRegistrationFailure("unregister", name, error, `so role "${name}" leaves the model list`);
			}
		}

		const changes = [
			...added.map((name) => `adds role "${name}"`),
			...removed.map((name) => `removes role "${name}"`),
		].join(" and ");

		const reloadDetails: RoutingEventDetails = { event: "chains_reloaded", role, ...captured, from: null, to: null };

		if (changes.length > 0) {reloadDetails.reason = changes;}

		logRoutingEvent(reloadDetails);

		// The chain models were registered or unregistered again, so the folder's
		// registered-model list is written afresh, as at session start.
		if (changes.length > 0) {writeRegisteredModels(ctx);}
	} catch (error) {
		reportWarning(`chains: cannot re-read ${path}: ${errorMessage(error)}; keeping the last good Chains`, ctx);
	}
};

/**
 * One seat a conversation summary in flight may be served by, as plain values (role, login
 * and model). Which candidate serves a summary depends on who made it, which the successful
 * summary's event names: for one an extension made, it is the seat that answered last in
 * the conversation being summarized, where an extension sends its summary outside the
 * router; for one pi made, it is the seat the Chain chose for the summary's direct request,
 * or, when no Chain was involved, the hand-picked model selected when pi announced the
 * summary, which pi sends its summary to itself. The successful summary's handler clears
 * from the chosen candidate's values themselves, whatever model is selected by then, so
 * only that session's serving seat is cleared, and a failed or cancelled summary drops all
 * candidates without clearing anything.
 */
type SummarySeat = { role: string; login: string; model: string };

/**
 * The seats one summary in flight may be served by, by maker: answered last, hand-picked at
 * announcement, and routed by the Chain. Which maker a summary had is named by its successful
 * summary's event, and only the matching candidate is cleared, from its own login and model,
 * whatever is selected by then; a failed or cancelled summary drops all candidates.
 *
 * Which selection counts differs, because pi reads its summary model at different times. For
 * a compaction pi settles the model before it announces the compaction, so the role selected
 * at the announcement is the one a routed request is matched against (`announcedRole`), and
 * a hand-picked model selected then is the `selected` candidate. That selection is not always
 * the branch's last `model_change` entry: pi writes no entry for `--model` on a resumed
 * session, a tree move can leave the latest entry on the branch left behind, and pi never
 * repairs a physical-to-physical change. The live selection therefore stands in, unless a
 * switch during the announcement appended a `model_change` beyond the announcement event's
 * branch entries — then the selection before the first such switch is used, recorded from
 * that switch's `model_select` previousModel, with the event's last `model_change` entry as
 * a fallback when no switch was recorded. For a branch summary pi reads its model only after
 * the tree handlers have answered, so there the live selection at routing time is the one
 * matched, `announcedRole` stays unused, and the `selected` candidate is the hand-picked
 * model selected when pi-chains' handler runs. `announcement` names which pi announcement
 * is in flight.
 */
type SummaryCandidates = {
	answered?: SummarySeat;
	selected?: SummarySeat;
	routed?: SummarySeat;
	announcement?: "compaction" | "tree";
	announcedRole?: string;
};

const summarySeats = new Map<string, SummaryCandidates>();

/**
 * Per session, what was selected before each switch, keyed by how many `model_change`
 * entries the session's branch held just after that switch: pi appends the switch's entry
 * before it emits `model_select`, whose previousModel is the selection before it. A
 * compaction announcement compares its snapshot's count against the live branch's, so the
 * first switch during the announcement is the first recording past the snapshot's count.
 */
const selectionBeforeSwitch = new Map<string, Map<number, { provider: string; id: string }>>();

/**
 * The selection a branch's last model_change entry names, which a resume with `--model` or
 * a tree move can leave stale (see SummaryCandidates for when it is used). Undefined when
 * the branch names no selection.
 */
const latestSelectionOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>) => {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "model_change") {continue;}

		return { provider: entry.provider, id: entry.modelId };
	}

	return undefined;
};

/** How many model_change entries a branch holds. */
const modelChangeCountOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>): number => {
	let count = 0;

	for (const entry of branch) {
		if (entry.type === "model_change") {count++;}
	}

	return count;
};

/**
 * When a switch during a compaction announcement settled a different selection than the
 * live one, that settled selection (see SummaryCandidates for which selection counts);
 * undefined while nothing was switched, so the caller keeps the live selection.
 * Recordings at or before the event's count are dropped: their switches predate this
 * announcement.
 */
const announcedSelectionOf = (
	ctx: ExtensionContext,
	branchEntries: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>,
): { provider: string; id: string } | undefined => {
	const key = sessionKeyOf(ctx);
	const snapshotCount = modelChangeCountOf(branchEntries);
	const recorded = selectionBeforeSwitch.get(key);

	if (recorded) {
		for (const count of recorded.keys()) {
			if (count <= snapshotCount) {recorded.delete(count);}
		}

		if (recorded.size === 0) {selectionBeforeSwitch.delete(key);}
	}

	const branch = branchOf(ctx);

	if (!branch || modelChangeCountOf(branch) <= snapshotCount) {return undefined;}

	for (const previous of recorded?.values() ?? []) {
		return previous;
	}

	return latestSelectionOf(branchEntries);
};

/**
 * The role a summary seat is named under: the selected role when it lists that seat, else
 * the first role that does, else the selected role or "hand-picked". The clearing itself
 * needs only the login and model.
 */
const roleOfSummarySeat = (
	holders: ChainsHolders,
	selected: { provider: string; id: string } | undefined,
	login: string,
	model: string,
): string => {
	const seat = { provider: login, model };
	const selectedHolder = selected?.provider === "chain" ? holders[selected.id] : undefined;

	if (selected?.provider === "chain" && selectedHolder && seatRefOf(selectedHolder.entries, seat)) {return selected.id;}

	const containing = Object.entries(holders).find(([, holder]) => seatRefOf(holder.entries, seat) !== undefined)?.[0];

	if (containing !== undefined) {return containing;}

	return selected?.provider === "chain" ? selected.id : "hand-picked";
};

/**
 * Remember this session's candidate summary seats when pi announces a compaction or a tree
 * navigation. The answered candidate is the last answer in the conversation being
 * summarized, by its own login and model, whatever model is selected now — a hand-picked
 * physical model, or another role that does not list the seat that answered last, remembers
 * it the same way. The selected candidate is a hand-picked physical model itself, which pi
 * sends its own summary to when no Chain is involved. A summary pi makes on a Chain role
 * adds the routed candidate at the router (see the direct request there). Neither candidate
 * alone decides anything: the successful summary's event names its maker, and only the
 * matching candidate is cleared. For a compaction, `announced` stands in for the live
 * selection when a switch during the announcement settled it (see SummaryCandidates); a
 * tree navigation passes no `announced` and keeps the live selection.
 */
const rememberSummarySeat = (
	ctx: ExtensionContext,
	holders: ChainsHolders,
	answered: ReturnType<typeof latestSuccessfulAnswerOf>,
	announcement: "compaction" | "tree",
	announced?: { provider: string; id: string },
): void => {
	const key = sessionKeyOf(ctx);
	const liveSelection = selectedModelOf(ctx);

	const selected = announcement === "compaction" && announced ? announced : liveSelection;
	const candidates: SummaryCandidates = { announcement };

	if (answered) {
		candidates.answered = { role: roleOfSummarySeat(holders, selected, answered.provider, answered.model), login: answered.provider, model: answered.model };
	}

	if (selected && selected.provider !== "chain") {
		candidates.selected = { role: roleOfSummarySeat(holders, selected, selected.provider, selected.id), login: selected.provider, model: selected.id };
	}

	if (announcement === "compaction" && selected?.provider === "chain") {
		candidates.announcedRole = selected.id;
	}

	if (candidates.answered || candidates.selected || candidates.announcedRole) {
		summarySeats.set(key, candidates);
	} else {
		summarySeats.delete(key);
	}
};

/**
 * A summary got through: clear its serving seat's marks, as an ordinary answer does, and
 * forget every candidate. An extension's summary was served by the seat that answered last,
 * whatever else was routed since; a summary pi made was served by the seat the Chain chose,
 * or by the hand-picked model selected at its announcement when no Chain was involved. The
 * clearing works from the candidate's login and model themselves, not from whatever model
 * is selected by then, so switching model before or during the summary leaves nothing held
 * back. The memory is this session's own, so sessions sharing one process clear only their
 * own login.
 */
const clearSummarySeatMarks = (ctx: ExtensionContext, fromExtension: boolean): void => {
	const key = sessionKeyOf(ctx);
	const held = summarySeats.get(key);

	summarySeats.delete(key);

	if (!held) {return;}

	const seat = fromExtension ? held.answered : (held.routed ?? held.selected);

	if (seat) {clearMarksOfSeat(ctx, seat.role, seat.login, seat.model);}
};

/** After a compaction: a summary that got through clears its serving seat's marks. */
export const onSessionCompact = (event: SessionCompactEvent, ctx: ExtensionContext): void => {
	clearSummarySeatMarks(ctx, event.fromExtension);
};

/** Before a compaction: remember the candidate seats, and the announced selection when a switch during the announcement settled it (see announcedSelectionOf). */
export const onSessionBeforeCompact = (event: SessionBeforeCompactEvent, ctx: ExtensionContext, holders: ChainsHolders): void => {
	rememberSummarySeat(ctx, holders, latestSuccessfulAnswerOf(event.branchEntries), "compaction", announcedSelectionOf(ctx, event.branchEntries));
};

/**
 * Before tree navigation: remember the seat an extension's branch summary would go to, for
 * the navigation's end to clear. The branch being left behind is the conversation summarized;
 * when it holds no successful answer, the answer last in the whole branch stands in.
 */
export const onSessionBeforeTree = (event: SessionBeforeTreeEvent, ctx: ExtensionContext, holders: ChainsHolders): void => {
	const branch = branchOf(ctx);
	const answered = latestSuccessfulAnswerOf(event.preparation.entriesToSummarize) ?? (branch ? latestSuccessfulAnswerOf(branch) : undefined);

	rememberSummarySeat(ctx, holders, answered, "tree");
};

/**
 * After a tree navigation: a branch summary that landed clears its seat's marks; a
 * navigation with no summary clears nothing. Recorded switch selections are dropped too:
 * their model_change counts belonged to the branch left behind.
 */
export const onSessionTree = (event: SessionTreeEvent, ctx: ExtensionContext): void => {
	selectionBeforeSwitch.delete(sessionKeyOf(ctx));

	if (!event.summaryEntry) {
		summarySeats.delete(sessionKeyOf(ctx));

		return;
	}

	clearSummarySeatMarks(ctx, event.fromExtension === true);
};

/** After a compaction failed: drop every candidate seat, clearing nothing. */
export const onSessionCompactFailed = (ctx: ExtensionContext): void => {
	summarySeats.delete(sessionKeyOf(ctx));
};

/** Forget one session's summary candidates and its recorded switch selections: at session shutdown. */
export const forgetSessionSummaries = (sessionKey: string): void => {
	summarySeats.delete(sessionKey);
	selectionBeforeSwitch.delete(sessionKey);
};

/**
 * Remember what was selected before one model switch, keyed by how many `model_change`
 * entries the session's branch held just after it: pi appends the switch's entry before it
 * emits `model_select`, whose previousModel is the selection before it. A compaction
 * announcement compares its snapshot's count against the live branch's, so the first switch
 * during the announcement is the first recording past the snapshot's count.
 */
export const rememberSelectionBeforeSwitch = (
	ctx: ExtensionContext,
	previousModel: { provider: string; id: string } | undefined,
): void => {
	if (!previousModel) {return;}

	const branch = branchOf(ctx);

	if (!branch) {return;}

	const key = sessionKeyOf(ctx);
	let recorded = selectionBeforeSwitch.get(key);

	if (!recorded) {
		recorded = new Map();
		selectionBeforeSwitch.set(key, recorded);
	}

	recorded.set(modelChangeCountOf(branch), { provider: previousModel.provider, id: previousModel.id });
};

/**
 * Remember one direct request's chosen seat as this session's routed summary candidate,
 * when it is for the role this session is on. The first routed seat stands: pi resolves a
 * summary's model once, and a later direct request in this session while the summary is in
 * flight must not replace it. Which role counts as this session's own is stated at
 * SummaryCandidates: the announced role for a compaction in flight, the live selection
 * otherwise. A direct request for this session's own role that is no summary leaves the
 * same memory behind, which the next summary's announcement overwrites before anything
 * clears from it.
 */
const rememberRoutedSeat = (ctx: ExtensionContext, role: string, account: string, model: string): void => {
	const key = sessionKeyOf(ctx);
	const held = summarySeats.get(key);
	const selected = selectedModelOf(ctx);

	const onSummaryRole = held?.announcement === "compaction"
		? role === held.announcedRole
		: selected?.provider === "chain" && selected.id === role;

	if (onSummaryRole && !held?.routed) {
		summarySeats.set(key, { ...held, routed: { role, login: account, model } });
	}
};

/** The accounts a planned mark currently holds back, from the shared marks file: an ask for one of them starts its due check beside the work, so a later good check can end its hold while no answer runs on it. */
const heldAccountsOf = (ctx: ExtensionContext): Set<string> => new Set(Object.keys(plannedMarksOf(readAccountsFile(capturedOf(ctx).mode))));

/**
 * The usage-reader queries for one role's seats, one per account (its first seat's model
 * names its attribution). A held account's query starts its due check at the ask, as a
 * Muse Code or Antigravity account's does (its part declares `checkOnAsk`).
 */
const readerQueriesForEntries = (ctx: ExtensionContext, entries: Chain, role: string, moveThresholds: MoveThresholds) => {
	const queries: Array<ReaderLoginQuery> = [];
	const held = heldAccountsOf(ctx);
	const seen = new Set<string>();

	for (const entry of entries) {
		for (const account of entry.seats) {
			if (seen.has(account)) {continue;}

			seen.add(account);

			const model = ctx.modelRegistry.find(account, entry.model);
			const api = typeof model?.api === "string" ? model.api : "";
			const baseUrl = typeof model?.baseUrl === "string" ? model.baseUrl : "";

			const query = readerQueryForAccount(account, api, baseUrl, moveThresholds[account], { role, account, model: entry.model });

			if (held.has(account)) {query.startCheck = true;}

			queries.push(query);
		}
	}

	return queries;
};

/**
 * Ask the usage reader for the accounts of the model this session is on — a Chain role's
 * seats, or one hand-picked model's account — and apply its saved answer (see
 * applySavedReaderReadings in lib/chain/readings.ts): the saved numbers at once, never
 * waiting for a check, with a due check started beside the work for a Muse Code or
 * Antigravity account and for a held login, whose reading applies and redraws the footer
 * when it lands. Called before a predicted seat is worked out, before a planned move is
 * prepared, and in the router before it chooses, so every choice is made on the reader's
 * latest saved numbers. It never throws. The queries it asked about are returned, so the
 * caller that publishes the footer can hand them to the pane's minute timer (below): a Chain
 * role's queries name every seat's account, whichever login ends up serving the pane.
 */
export const applyReaderReadingsFor = async (
	ctx: ExtensionContext,
	live: LiveChains,
	applyPlannedMark: ApplyPlannedMark,
	selectedModel?: ExtensionContext["model"],
): Promise<Array<ReaderLoginQuery>> => {
	const model = selectedModel ?? selectedModelOf(ctx);

	if (!model) {return [];}

	const captured = capturedOf(ctx);
	let queries: Array<ReaderLoginQuery>;

	if (model.provider === "chain") {
		refreshChainsIfChanged(live, ctx, model.id);

		const entries = live.holders[model.id]?.entries;

		if (!entries) {return [];}

		queries = readerQueriesForEntries(ctx, entries, model.id, live.moveThresholds);
	} else {
		// A hand-picked model's provider is asked about whether or not it is known yet: the
		// reader's answer decides (handPickedAccountOf, read after this ask at session start
		// and on a model switch), so a provider added to the reader needs no table here.
		const account = model.provider;

		const api = typeof model.api === "string" ? model.api : "";
		const baseUrl = typeof model.baseUrl === "string" ? model.baseUrl : "";

		const query = readerQueryForAccount(account, api, baseUrl, live.moveThresholds[account], { role: "hand-picked", account, model: model.id });

		if (heldAccountsOf(ctx).has(account)) {query.startCheck = true;}

		queries = [query];
	}

	await applySavedReaderReadings(queries, captured, applyPlannedMark, { publishStatus: () => publishUsageStatus(captured.session ?? "") });

	return queries;
};

/**
 * The minute ask for a pane with a screen, as a callback for the footer part's timer: for
 * the queries given, with a due check started for each (the reader decides due and shares
 * one check a minute for each login between every pane asking), waited on until it lands,
 * then a republish, which redraws only when the text — number, reset or a stale number's
 * age — actually changed. The queries and captured mode are plain values taken while a ctx
 * is live, so the ask still works when the timer fires between events. Handed out at
 * session start and on a model switch by publishCurrentFooterStatuses (below) and renewed
 * by the router whenever it registers a seat, with the queries of the Chain as it then
 * stands; the footer part replaces the callback without restarting a running timer, so a
 * busy pane still asks on its minute.
 */
const footerRefreshOf = (
	queries: Array<ReaderLoginQuery>,
	captured: CapturedContext,
	sessionKey: string,
	applyPlannedMark: ApplyPlannedMark,
): UsageStatusRefresh => async (): Promise<void> => {
	await applySavedReaderReadings(queries, captured, applyPlannedMark, {
		publishStatus: () => publishUsageStatus(sessionKey),
		startDueChecks: true,
		waitForChecks: true,
	});
	publishUsageStatus(sessionKey);
};

/**
 * Publish both of one session's footer texts for the model it is using now, at once and before
 * any request, from the one serving-seat record. Session start and a model switch call it, and
 * both begin the record afresh: any earlier seat is cleared, and for a Chain role the seat its
 * next request would go to (the seat its latest answer came from, climbed from as the router
 * climbs) is predicted and stored as predicted. When no seat may take a request the record
 * stays empty and the usage text clears with it, so the model text shows the role alone. For a
 * hand-picked model the usage account is its provider, when the usage reader knows a login
 * for it whose login watches a five-hour or weekly window (or its models speak a Claude or
 * Codex API this part reads itself), and the usage text clears when it does not — as it
 * does for a balance-only login the reader knows, such as OpenRouter's, which watches
 * neither window. A session with a screen is also given its minute timer here: the callback
 * registered with the footer part asks the reader once a minute for the accounts asked about
 * here (starting each login's due check, which the reader throttles and shares between panes,
 * and waiting for it to land), applies what it saved or landed, and republishes, so an idle
 * pane's number stays at most about a minute old with the login still the serving seat's; the
 * router renews that callback with the queries of the Chain as it stands whenever it registers
 * a seat, so an edit to the Chains file in the open pane is followed from the next request,
 * as the edit itself is; a session with no screen is given no timer. The publisher is captured from this live ctx
 * and publishes only in TUI mode, so a reading applied later through the same publisher (a
 * usage-reader ask settling) still finds the session's current account. It never throws.
 */
export const publishCurrentFooterStatuses = async (
	ctx: ExtensionContext,
	live: LiveChains,
	applyPlannedMark: ApplyPlannedMark,
	selectedModel?: ExtensionContext["model"],
): Promise<void> => {
	const model = selectedModel ?? selectedModelOf(ctx);

	const captured = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	clearServingSeat(sessionKey);

	// The usage reader's saved numbers may have moved since this process last applied them:
	// their planned marks apply before the account the Chain would route to is worked out.
	const queries = await applyReaderReadingsFor(ctx, live, applyPlannedMark, model);

	// The session may have shut down during that ask (a /new while the saved file was read):
	// its mode no longer reads, and registering now would arm a minute timer for a session
	// that is gone, which nothing would clear. A disposed session publishes nothing more.
	if (modeOf(ctx) === undefined) {return;}

	let account: string | undefined;

	if (model?.provider === "chain") {
		refreshChainsIfChanged(live, ctx, model.id);

		const entries = live.holders[model.id]?.entries;

		if (entries && entries.length > 0) {
			const file = readAccountsFile(captured.mode);
			const branch = branchOf(ctx);
			const answered = branch ? latestSuccessfulAnswerOf(branch) : undefined;
			const previous = answered ? seatRefOf(entries, answered) : undefined;
			const chosen = nextChainSeat(ctx.modelRegistry, entries, marksOf(file), plannedMarksOf(file), unavailableMarksOf(file), previous, sessionSeatTurnOf(ctx, model.id), captured.mode);

			if (chosen) {
				const { model: seatModel, thinking } = entries[chosen.entry];

				account = accountAt(entries, chosen);
				replaceServingSeat(sessionKey, { role: model.id, login: account, model: seatModel, thinking, predicted: true });
			}
		}
	} else if (model) {
		account = handPickedAccountOf(model);
	}

	// The minute ask for a pane with a screen (footerRefreshOf, above): for the accounts
	// this publish asked about. When the router next registers a seat it renews it with
	// the queries of the Chain as it then stands (below), so an edit to the Chains file
	// in the open pane is followed to the login the pane then shows, without restarting
	// the running timer.
	const refreshFooter = captured.mode === "tui" && queries.length > 0 ? footerRefreshOf(queries, captured, sessionKey, applyPlannedMark) : null;

	registerUsageStatusPublisher(sessionKey, account, usageStatusPublisherOf(ctx, captured), refreshFooter);
	publishModelStatus(ctx);
	publishUsageStatus(sessionKey);
};

/** The channel on pi's event bus a routed request announces its serving seat on, for another extension that needs the login, model and thinking level a session's request goes to while its answer is still arriving. */
const SERVING_CHANNEL = "pi-chains:serving";

export const register = (live: LiveChains, role: string, holder: ChainHolder): void => {

	live.pi.registerVirtualModel<RouterState>({
		provider: "chain",
		id: role,
		// The role names the model, so the Chains file stays the one place the roles are listed.
		name: `Chain: ${role}`,
		// The role offers only off: the virtual thinking level has no referent, because the router
		// ignores it and returns the Chain entry thinking for the physical request instead.
		thinkingLevels: ["off"],
		async route(request, ctx) {
			refreshChainsIfChanged(live, ctx, role);

			// This re-read may have removed this very role and unregistered it: the request
			// fails naming the role instead of running on the holder's last good entries.
			if (live.holders[role] !== holder) {
				throw new Error(
					`chain/${role} was removed from the Chains file: role "${role}" is gone, so this request cannot run on it; choose another model`,
				);
			}

			const entries = holder.entries;
			// The file this role's entries came from, so a warning about an entry names the file
			// holding it — the project's file for a role it overrides, the Mac's otherwise.
			const sourcePath = live.sources[role] ?? chainsPath();

			// Before choosing where this request goes, the usage reader's saved numbers apply:
			// a login another session's check or answer left at its percent is held back here
			// even though this session has had no answer of its own on it. The ask never waits
			// for a check, so a stalled provider cannot delay this request; beside it, a due
			// check starts for a login whose answers never reach the readings part (Muse
			// Code, Antigravity) and for a held login, and its reading applies when it lands.
			if (live.applyPlannedMark) {
				const queries = readerQueriesForEntries(ctx, entries, role, live.moveThresholds);
				const captured = capturedOf(ctx);

				await applySavedReaderReadings(queries, captured, live.applyPlannedMark, { publishStatus: () => publishUsageStatus(captured.session ?? "") });
			}

			const runnable = (at: SeatRef): boolean => hasModel(ctx.modelRegistry, entries, at);

			const missingModelMessage = (at: SeatRef): string =>
				`chains: ${sourcePath} gives "${role}" the model ${accountAt(entries, at)}/${entries[at.entry].model}, which this Mac does not have; add that provider's login or name another model`;

			// A seat whose model this folder lacks is one no request can take, so the choice below skips
			// it and the request moves on to the next seat or entry. The mistake is still shown, once per
			// read of the Chains file rather than on every request, so fixing the file is enough.
			for (const [entry, item] of entries.entries()) {
				for (const [seat, account] of item.seats.entries()) {
					const at = { entry, seat };

					if (runnable(at)) {continue;}

					const key = `${role}\u0000${entry}\u0000${seat}\u0000${account}\u0000${item.model}`;

					if (live.missingModelWarnings.has(key)) {continue;}

					live.missingModelWarnings.add(key);
					reportWarning(missingModelMessage(at), ctx);
				}
			}

			const now = Date.now();
			const file = readAccountsFile(ctx.mode);
			const marks = marksOf(file);
			const planned = plannedMarksOf(file);
			const unavailable = unavailableMarksOf(file);

			// A planned mark whose reset time has passed is cleared when the router first finds it
			// expired: its entry leaves the shared file and one planned_mark_cleared line is logged,
			// as for a clearing by a later reading. A failed write never stops the request.
			try {
				const chainAccounts = new Set(entries.flatMap((entry) => entry.seats));

				for (const { account, mark } of clearExpiredPlannedMarks(chainAccounts, ctx.mode)) {
					const entryIndex = entries.findIndex((entry) => entry.seats.includes(account));

					const seat = routingSeatOf(entries, { entry: entryIndex, seat: entries[entryIndex].seats.indexOf(account) });

					const details: RoutingEventDetails = {
						event: "planned_mark_cleared",
						role,
						...capturedOf(ctx),
						from: seat,
						to: seat,
						resetsAt: mark.resetsAt,
					};

					if (mark.utilization !== undefined) {details.utilization = mark.utilization;}

					logRoutingEvent(details);
				}
			} catch (error) {
				reportOnce(`chains: cannot clear expired planned marks in ${accountsPath()}: ${errorMessage(error)}`, ctx.mode);
			}

			// The model that answered last, or the one a retry failed on. Staying on it keeps the
			// prompt cache, and a retry on the session's first request keeps the seat it started on.
			const last = (request.reason === "retry" ? request.failed?.model : undefined) ?? request.previous?.model;

			const { chosen, climbFrom, passedOver, previous, turn, taken, claim } = chooseRouteSeat({
				entries,
				registry: ctx.modelRegistry,
				reason: request.reason,
				answered: last ? { provider: last.provider, model: last.id } : undefined,
				state: request.state,
				mode: ctx.mode,
				now,
				marks,
				planned,
				unavailable,
			});

			if (chosen === undefined) {
				announceMarkedUnavailableSeats(ctx, role, entries, unavailable, undefined);
				const seats = entries.flatMap((entry, index) => entry.seats.map((_, seat): SeatRef => ({ entry: index, seat })));
				const firstMissing = seats.find((at) => !runnable(at));

				// A Chain with nothing this folder can run is reported plainly, as before; one whose
				// runnable entries are all used up keeps the used-up message.
				if (firstMissing !== undefined && !seats.some((at) => runnable(at))) {throw new Error(missingModelMessage(firstMissing));}

				throw new Error(usedUpMessage(role, ctx.modelRegistry, entries, marks, planned, unavailable, now));
			}

			const entry = entries[chosen.entry];
			const account = accountAt(entries, chosen);
			const model = ctx.modelRegistry.find(account, entry.model);

			if (!model) {throw new Error(missingModelMessage(chosen));}

			// The entry's tier, decided here where the model's API is known from the registry: a
			// fast entry on an API with no tier warns once per Chains file read, at its first route
			// after that read, and runs at the normal tier, so a setting that cannot work never
			// passes silently and no role is lost.
			const serviceTier = serviceTierOf(entry, model.api);

			if (entry.fast === true && serviceTier === undefined) {
				const key = `${role}\u0000${chosen.entry}\u0000${entry.model}`;

				if (!live.fastWarnings.has(key)) {
					live.fastWarnings.add(key);

					const problem = `chains: ${sourcePath} gives "${role}" fast: true on ${account}/${entry.model}, whose API ${model.api} has no service tier; remove fast from this entry`;

					reportWarning(problem, ctx);
				}
			}

			// The account this request goes to, so its answer's 5-hour reading can be attributed to it,
			// and its models' base URL, which is how an OpenCode Go account is known.
			live.lastRouted.current = { role, account, model: entry.model, api: model.api, provider: model.provider, baseUrl: model.baseUrl ?? "", serviceTier };

			if (request.reason === "direct") {rememberRoutedSeat(ctx, role, account, entry.model);}

			// The one place a routed serving seat is written, replacing any prediction: the router
			// has chosen the seat and the request has not gone out, so both footer texts change
			// now, whether or not the login's provider ever reports its response. The record is
			// written in every mode; only the publishing is terminal-only. A direct request an
			// extension makes for a role the session is not on leaves the record and both texts
			// untouched, so the footer keeps describing the pane's own model. Neither publishing
			// function throws, so a status that cannot be published never stops the request.
			// The same write announces the seat on pi's event bus, before the request goes out,
			// when it differs from the record it replaces: that record was empty, was a prediction
			// (session start, a reload and every model or role selection leave one, or nothing),
			// or names another role, login, model or thinking level. A retry or a further request
			// on the seat already recorded therefore announces nothing, and a return from a
			// hand-picked model or another role announces again even on the same seat. With no
			// readable session id nothing is announced, and a listener that fails never stops or
			// changes the request.
			const selected = selectedModelOf(ctx);

			if (selected?.provider === "chain" && selected.id === role) {
				const sessionId = sessionIdOf(ctx);
				const sessionKey = sessionId ?? "";
				const servingSeat: ServingSeat = { role, login: account, model: entry.model, thinking: entry.thinking, predicted: false };
				const previousServing = replaceServingSeat(sessionKey, servingSeat);

				if (
					sessionId &&
					(previousServing === undefined ||
						previousServing.predicted ||
						previousServing.role !== servingSeat.role ||
						previousServing.login !== servingSeat.login ||
						previousServing.model !== servingSeat.model ||
						previousServing.thinking !== servingSeat.thinking)
				) {
					try {
						live.pi.events.emit(SERVING_CHANNEL, {
							sessionId,
							role: servingSeat.role,
							login: servingSeat.login,
							model: servingSeat.model,
							thinking: servingSeat.thinking,
						});
					} catch {
						// Pi already catches a failing listener and reports it without letting it reach
						// the emit. The emit itself throws once pi's runtime is invalidated, as when
						// Archon shares one loaded extension between a Run's nodes and disposes an
						// earlier node's session; pi has then dropped that runtime's listeners too, so
						// the announcement is lost and the request goes out as usual.
					}
				}

				publishModelStatus(ctx);

				// Renew the pane's minute timer with this request's Chain as it stands now:
				// the entries above are the re-read file's, so a login the edit brought in (or
				// took out) is the one the timer asks about from here, and the login this
				// request is serving is among them. The queries and captured mode are plain
				// values taken while this ctx is live, as at session start (above).
				const capturedNow = capturedOf(ctx);
				const tickQueries = readerQueriesForEntries(ctx, entries, role, live.moveThresholds);
				const tickApplyPlannedMark = live.applyPlannedMark;

				const refreshFooter = capturedNow.mode === "tui" && tickApplyPlannedMark ? footerRefreshOf(tickQueries, capturedNow, sessionKey, tickApplyPlannedMark) : undefined;

				registerUsageStatusPublisher(sessionKey, account, usageStatusPublisherOf(ctx, capturedNow), refreshFooter);
				publishUsageStatus(sessionKey);
			}

			// A climb back to a higher entry, where this route chose to go.
			if (climbFrom) {
				logRoutingEvent({ event: "climb_back", role, ...capturedOf(ctx), from: routingSeatOf(entries, climbFrom), to: routingSeatOf(entries, chosen), reason: request.reason, serviceTier });
			}

			// A continuation whose last assistant message failed is the request a fall moved to this seat:
			// agent_before_settle continued the session here, and this route chose where it went. A pi
			// retry is not a fall, and a climb on any non-retry request is logged only as a climb, not
			// also as a fall naming the higher entry it climbed to.
			if (request.reason === "continuation" && !climbFrom) {
				const failed = [...request.messages].reverse().find((message) => message.role === "assistant");

				if (failed && failed.role === "assistant" && failed.stopReason === "error" && failed.errorMessage) {
					const left = seatRefOf(entries, failed);

					if (left && (left.entry !== chosen.entry || left.seat !== chosen.seat)) {
						const usageLimit = isUsageLimit(failed.errorMessage);

						const details: RoutingEventDetails = {
							event: usageLimit ? "fall_after_usage_limit" : "fall_after_error",
							role,
							...capturedOf(ctx),
							from: routingSeatOf(entries, left),
							to: routingSeatOf(entries, chosen),
							serviceTier,
						};

						const leftAccount = limitAt(ctx.modelRegistry, entries, left);

						if (usageLimit && marks[leftAccount]) {details.resetsAt = marks[leftAccount].resetsAt;}

						logRoutingEvent(details);
					}
				}
			}

			// A due account is claimed before the request goes out, so the sessions that read the file next skip
			// it for RETRY_AFTER. A marked seat this request takes as its due probe is claimed the same way, so
			// every other session keeps skipping it while the claim stands.
			const claimed = claimChosenSeat(entries, ctx.modelRegistry, chosen, marks, unavailable, now, ctx.mode);

			if (claimed !== undefined) {
				logRoutingEvent({
					event: "retry_probe",
					role,
					...capturedOf(ctx),
					from: previous ? routingSeatOf(entries, previous) : null,
					to: routingSeatOf(entries, chosen),
					serviceTier,
				});
			}

			announceMarkedUnavailableSeats(ctx, role, entries, unavailable, chosen, passedOver);

			// Store the turn and the claim only when this request takes them: every later request of the session
			// reads them back from the branch, and a request that already had them leaves the state alone.
			const state =
				claimed !== undefined || (turn !== undefined && turn !== taken) ? { turn, claim: claimed ?? claim } : undefined;

			return { model, thinkingLevel: entry.thinking, state };
		},
	});
};
