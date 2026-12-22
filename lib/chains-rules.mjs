/**
 * The Chains rules both halves of pi-chains use: the extension in
 * extensions/chains.ts and the settings program in bin/pi-chains-config.mjs.
 *
 * One copy of each rule lives here, so the two readers cannot drift apart:
 * the thinking levels an entry may use, the APIs and their default move-at
 * percents, the APIs that take a service tier, reading one JSON object from
 * a file, naming one folder beside others, the project file a name resolves
 * to beside the Mac's Chains file, reading one Chain entry, parsing a
 * Chains file's roles with their problems and warnings, and merging a
 * project's Chains over the Mac's. This module is plain JavaScript with
 * JSDoc types, so the settings program runs it with plain node 22 and no
 * flags, and pi's extension loader loads it from the extension. It uses only
 * node built-ins, so installing pi-chains with no devDependencies loses
 * nothing here.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** The Chains file's reserved top-level key: move thresholds by account, never a role. */
export const ACCOUNTS_KEY = "accounts";

/**
 * The thinking levels a Chain entry may use, copied from pi-ai's
 * ModelThinkingLevel rather than imported: it lives in the package's
 * providers/model-schema subpath, not its root, and an extension that fails
 * to load breaks every node of a Run. A pi upgrade that adds a level must
 * add it here too.
 */
export const THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** Whether a string names a thinking level the Chains file may use: membership in THINKING_LEVELS. */
const isThinkingLevel = (value) => THINKING_LEVELS.some((level) => level === value);

/**
 * The APIs a Claude account's models use. Built-in Anthropic models use
 * anthropic-messages; an account through pi-claude-bridge uses claude-bridge,
 * because the bridge registers its models under that API name and rebuilds
 * the Anthropic rate-limit headers itself. Both report the same unified
 * 5h-utilization and 5h-reset headers.
 */
export const ANTHROPIC_API = "anthropic-messages";
export const CLAUDE_BRIDGE_API = "claude-bridge";
export const CLAUDE_APIS = new Set([ANTHROPIC_API, CLAUDE_BRIDGE_API]);

/** The API a Codex account's models use. */
export const CODEX_API = "openai-codex-responses";

/**
 * The API Meta's Muse Code plan reaches pi through: the bridge pi-muse-subscription registers
 * the provider muse-sdk with it and the base URL muse-code-sdk://local. A Muse Code login is
 * known by this API, never by its name, and Meta offers no usage endpoint for it.
 */
export const MUSE_CODE_API = "muse-code-sdk";

/** The other API that takes a service tier: Codex fast mode is the priority tier on either. */
export const OPENAI_RESPONSES_API = "openai-responses";
export const TIER_APIS = new Set([CODEX_API, OPENAI_RESPONSES_API]);

/**
 * OpenCode Go accounts are known by their models' base URL. The base URL
 * decides, never the account's name or the API its models use, since
 * OpenCode Go models speak several APIs and a Mac may register more than one
 * OpenCode Go account, each under its own provider name.
 */
export const OPENCODE_GO_BASE_URL_PREFIX = "https://opencode.ai/inference/go/";

/**
 * The default move-at percents: 95 for a Claude account (the $100/month
 * plan), 90 for a Codex account (the $20 to $25/month and business plans),
 * 95 for OpenCode Go (the $10/month plan), and 95 for an account on no known
 * API. An account's own entry under "accounts" overrides its default.
 */
export const CLAUDE_MOVE_THRESHOLD = 95;
export const CODEX_MOVE_THRESHOLD = 90;
export const OPENCODE_GO_MOVE_THRESHOLD = 95;
export const FALLBACK_MOVE_AT = 95;

/**
 * One account's default move-at percent, from the APIs its models speak and
 * the base URLs they use: OpenCode Go by base URL first, then Codex, then
 * Claude, then the fallback.
 *
 * @param {Iterable<string>} apis the APIs the account's models are known to use
 * @param {Iterable<string>} baseUrls the base URLs the account's models are known to use
 * @returns {number} the default percent of the account's 5-hour window at which sessions leave it on purpose
 */
export const defaultMoveAtPercent = (apis, baseUrls) => {
	if ([...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX))) {
		return OPENCODE_GO_MOVE_THRESHOLD;
	}

	const apiSet = new Set(apis);

	if (apiSet.has(CODEX_API)) {
		return CODEX_MOVE_THRESHOLD;
	}

	if ([...apiSet].some((api) => CLAUDE_APIS.has(api))) {
		return CLAUDE_MOVE_THRESHOLD;
	}

	return FALLBACK_MOVE_AT;
};

/** Whether a value is a plain JSON object: an object that is neither null nor an array. */
export const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is a move-at percent: a number from 1 to 100, as the Chains file stores it. */
export const isPercent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 100;

/**
 * Assign one own data property, so a role or account named "__proto__" is
 * stored in the file as itself instead of setting the object's prototype and
 * vanishing.
 */
export const setOwn = (object, key, value) => {
	Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
};

/** What a caught value reports: an Error's message, else the value written out. */
export const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Read one JSON file as an object, or the reason it is not one. A missing
 * file is an empty object: before a Mac has the file, it runs on its
 * defaults.
 *
 * @param {string} path the file to read
 * @returns {{ file: Record<string, unknown> } | { problem: string }} the object, or why there is none
 */
export const readJsonObject = (path) => {
	let text;

	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (isObject(error) && error.code === "ENOENT") {
			return { file: {} };
		}

		return { problem: `cannot read ${path}: ${errorMessage(error)}` };
	}

	let parsed;

	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { problem: `${path} is not valid JSON: ${errorMessage(error)}` };
	}

	return isObject(parsed) ? { file: parsed } : { problem: `${path} must be a JSON object` };
};

/**
 * The folder the Mac's Chains file lives in, after resolving links: every pi
 * folder linked to one Mac file shares the project files beside it. A file
 * not there yet resolves through its folder's link, and a folder not there
 * either stays as named.
 */
export const chainsFileDir = (path) => {
	try {
		return dirname(realpathSync(path));
	} catch {
		try {
			return dirname(realpathSync(dirname(path)));
		} catch {
			return dirname(path);
		}
	}
};

/** Whether a string can name one folder or file beside others: non-empty, and neither a dot segment nor a separator. */
export const isPathSegment = (value) =>
	value.length > 0 && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\");

/**
 * The owner and repo a git origin names, when it names them as owner/repo: an
 * https, ssh or scp-style remote of exactly that shape — two path segments,
 * with any ".git" suffix off the repo. A local path, three or more segments,
 * or any other shape names no owner/repo, and the caller falls back to the
 * checkout folder's name, so a nested group's first two segments can never
 * collide with a real owner/repo project's file.
 */
export const ownerRepoOfOrigin = (origin) => {
	let pathPart;

	if (origin.includes("://")) {
		try {
			const url = new URL(origin);

			if (url.protocol === "file:") {
				return undefined;
			}

			pathPart = url.pathname;
		} catch {
			return undefined;
		}
	} else if (/^[^/@:\s]+@[^/:\s]+:/.test(origin)) {
		pathPart = origin.slice(origin.indexOf(":") + 1);
	} else if (origin.startsWith("/") || origin.startsWith(".") || origin.startsWith("~") || origin.includes("\\")) {
		return undefined;
	} else if (origin.includes(":")) {
		pathPart = origin.slice(origin.indexOf(":") + 1);
	} else {
		pathPart = origin;
	}

	const segments = pathPart.split("/").filter((segment) => segment.length > 0);

	if (segments.length !== 2) {
		return undefined;
	}

	const owner = segments[0];
	const repoSegment = segments[1];
	const repo = repoSegment.endsWith(".git") && repoSegment.length > 4 ? repoSegment.slice(0, -4) : repoSegment;

	if (!isPathSegment(owner) || !isPathSegment(repo)) {
		return undefined;
	}

	return { owner, repo };
};

/**
 * The project file beside the Mac's Chains file, after resolving links:
 * chains-projects/<owner>/<repo>.json for two path segments, or
 * chains-projects/<folder>.json for one. Undefined when the segments are
 * not one folder or an owner/repo pair, or any segment would leave the
 * chains-projects folder.
 *
 * @param {string} macPath the Mac's Chains file
 * @param {Array<string>} segments one folder name, or an owner and a repo
 * @returns {string | undefined} the project file, when the segments name one
 */
export const projectChainsPath = (macPath, segments) => {
	if ((segments.length !== 1 && segments.length !== 2) || !segments.every(isPathSegment)) {
		return undefined;
	}

	const projectsDir = join(chainsFileDir(macPath), "chains-projects");

	return segments.length === 2 ? join(projectsDir, segments[0], `${segments[1]}.json`) : join(projectsDir, `${segments[0]}.json`);
};

/**
 * Read one entry of a Chains file. A plain entry splits its "provider/model"
 * and rejects an empty side; a seat group names the one model and the seats
 * that share it, so its model carries no provider and is never empty. A
 * seats list with exactly one login reads as the plain entry naming that
 * login: the entry read here names its model bare and its seats in full,
 * so a plain entry's one seat is its provider either way. An optional
 * boolean "fast" rides on either entry; a "fast" that is not a boolean
 * comes back beside the entry, written out, so the caller can report it,
 * and leaves the entry at the normal tier, so the role it sits in still
 * registers.
 *
 * @typedef {{ model: string, thinking: string, seats: Array<string>, fast?: boolean }} ChainEntry
 * @param {unknown} value the stored entry
 * @returns {{ entry: ChainEntry, nonBooleanFast: string | undefined } | undefined} the entry read, when the value is one
 */
export const readEntry = (value) => {
	if (!isObject(value)) {
		return undefined;
	}

	const { model, thinking, seats, fast } = value;

	if (typeof model !== "string" || typeof thinking !== "string") {
		return undefined;
	}

	if (!isThinkingLevel(thinking)) {
		return undefined;
	}

	const nonBooleanFast = fast !== undefined && typeof fast !== "boolean" ? JSON.stringify(fast) : undefined;
	const fastValue = typeof fast === "boolean" ? fast : undefined;

	let entry;

	if (seats === undefined) {
		const slash = model.indexOf("/");

		if (slash <= 0 || slash === model.length - 1) {
			return undefined;
		}

		entry = {
			seats: [model.slice(0, slash)],
			model: model.slice(slash + 1),
			thinking,
		};
	} else {
		if (model.length === 0 || model.includes("/") || !Array.isArray(seats)) {
			return undefined;
		}

		const named = seats.filter((seat) => typeof seat === "string" && seat.length > 0);
		const unique = [...new Set(named)];

		if (unique.length === 0 || unique.length !== seats.length) {
			return undefined;
		}

		entry = { seats: unique, model, thinking };
	}

	if (fastValue !== undefined) {
		entry.fast = fastValue;
	}

	return { entry, nonBooleanFast };
};

/** How a Chain entry is written, as the problems below name it. */
const ENTRY_FORMAT = `{model: "provider/model", thinking: one of ${THINKING_LEVELS.join(", ")}} or {model: "model", thinking: one of ${THINKING_LEVELS.join(", ")}, seats: ["account", ...]}`;

/**
 * Read one role's stored Chain: its valid entries beside its warnings, or the
 * one problem that keeps it from being a Chain a session can run at all. An
 * entry that is not a valid Chain entry is skipped with one warning naming the
 * role and the entry number, and the valid entries after it still run in
 * order; only when no valid entry remains does the Chain fail with its
 * problem. A non-boolean "fast" on a kept entry is a warning beside the
 * entries, never a reason the Chain fails, and a warning read before a
 * skipped entry stays beside the kept entries, never discarded. The role,
 * when one is given, names the problems and warnings, without any file
 * prefix: each caller adds its file's name where it reports them. A caller
 * that reports neither (canonicalStoredChain) passes no role.
 */
const readStoredChain = (role, value) => {
	const namedRole = role === undefined ? "this Chain" : `"${role}"`;

	if (!Array.isArray(value) || value.length === 0) {
		return { problem: `${namedRole} is not a non-empty list; a Chain is a list of ${ENTRY_FORMAT}`, warnings: [] };
	}

	const entries = [];
	const warnings = [];

	for (const [index, item] of value.entries()) {
		const read = readEntry(item);

		if (read === undefined) {
			warnings.push(`entry ${index + 1} of ${namedRole} is skipped because it is not ${ENTRY_FORMAT}`);
			continue;
		}

		entries.push(read.entry);

		if (read.nonBooleanFast !== undefined) {
			const shown = read.entry.seats.length === 1 ? `${read.entry.seats[0]}/${read.entry.model}` : read.entry.model;

			warnings.push(
				`entry ${index + 1} of ${namedRole} for ${shown} gives "fast" the value ${read.nonBooleanFast}; a fast setting is true or false \u2014 remove fast from this entry or set it to true or false`,
			);
		}
	}

	if (entries.length === 0) {
		return { problem: `${namedRole} has no valid entry; a Chain is a list of ${ENTRY_FORMAT}`, warnings };
	}

	return { entries, warnings };
};

/**
 * One entry in the form the Chains file stores: a plain entry as
 * "provider/model" with no seats, a seat group as its bare model with its
 * seats, and a fast switch only when it is true (false and a non-boolean
 * fast both run at the normal tier).
 */
const storedEntryOf = (entry) => {
	const stored =
		entry.seats.length === 1 ? { model: `${entry.seats[0]}/${entry.model}`, thinking: entry.thinking } : { model: entry.model, thinking: entry.thinking, seats: [...entry.seats] };

	if (entry.fast === true) {
		stored.fast = true;
	}

	return stored;
};

/** One stored Chain in canonical stored form: its valid entries only, canonicalised, or undefined when no valid entry remains. No caller reports its problems, so it names no role. */
export const canonicalStoredChain = (value) => {
	const read = readStoredChain(undefined, value);

	return "problem" in read ? undefined : read.entries.map(storedEntryOf);
};

/**
 * The effective Chains for one project: the Mac's Chains with the project's
 * overrides in their place — a project role replacing the Mac's whole, an
 * empty project list removing the role, a malformed project role taking the
 * Mac's entries away with it, and a role only the project names added. Every
 * role the effective files name rides beside the chains as
 * `effectiveRoles`, so a caller can tell a role removed from the effective
 * set from one still named there. A Mac role with an empty list stays empty
 * unless the project names that role: the project's entries, removal or
 * malformed entry supersede the Mac's empty list whole.
 *
 * @typedef {{ chains: Record<string, Array<ChainEntry>>, emptyRoles: Array<string>, namedRoles: Array<string> }} MacChains
 * @typedef {{ chains: Record<string, Array<ChainEntry>>, removals: Array<string>, malformedRoles: Array<string>, namedRoles: Array<string> }} ProjectChains
 * @typedef {{ chains: Record<string, Array<ChainEntry>>, emptyRoles: Array<string>, effectiveRoles: Array<string> }} EffectiveChains
 */
export const mergeProjectChains = (mac, project) => {
	if (project === undefined) {
		return { chains: { ...mac.chains }, emptyRoles: mac.emptyRoles, effectiveRoles: mac.namedRoles };
	}

	const chains = { ...mac.chains };

	for (const role of [...project.removals, ...project.malformedRoles]) {
		delete chains[role];
	}

	for (const [role, entries] of Object.entries(project.chains)) {
		setOwn(chains, role, entries);
	}

	const removals = new Set(project.removals);
	const roles = new Set(mac.namedRoles);

	for (const role of project.namedRoles) {
		if (!removals.has(role)) {
			roles.add(role);
		}
	}

	for (const role of removals) {
		roles.delete(role);
	}

	const emptyRoles = mac.emptyRoles.filter((role) => !project.namedRoles.includes(role));

	return { chains, emptyRoles, effectiveRoles: [...roles] };
};

/**
 * Parse one stored Chains file's roles: the one place deciding what a
 * role's value means, for the extension and the settings program alike.
 * The reserved "accounts" key is not a role and is skipped whole.
 *
 * `projectScope` says whose file it is, and an empty list means opposite
 * things in the two files: empty in the Mac's file, the role has no
 * entries yet (`emptyRoles`, and it reports nothing); empty in a project
 * file, the role is removed for the project (`removals`). Any other value
 * that is not a non-empty list, or a list with no readable entry in it, is
 * a malformed role: it names no chain, rides beside its problem in
 * `problems`, and — for a project file — takes the Mac's entries away with
 * it in the merge (see mergeProjectChains). A list holding both readable
 * and unreadable entries reads as the readable ones, in order, each
 * unreadable one skipped with a warning in `warnings`. A role that does
 * read as a Chain stands in `chains`, beside any warnings its entries
 * produced in `warnings`, which never stop it registering. `namedRoles` is
 * every role the file names,
 * malformed and empty ones included. Problems and warnings carry no file
 * prefix; each caller adds its file's name where it reports them.
 *
 * @param {Record<string, unknown>} file one stored Chains file as an object
 * @param {boolean} projectScope whether the file is a project's, not the Mac's
 * @returns {{ chains: Record<string, Array<ChainEntry>>, emptyRoles: Array<string>, removals: Array<string>, malformedRoles: Array<string>, namedRoles: Array<string>, problems: Array<string>, warnings: Array<string> }} the roles parsed, with the problems and warnings that say what was wrong with them
 */
export const parseStoredChains = (file, projectScope) => {
	const chains = {};
	const emptyRoles = [];
	const removals = [];
	const malformedRoles = [];
	const namedRoles = [];
	const problems = [];
	const warnings = [];

	for (const [role, value] of Object.entries(file)) {
		if (role === ACCOUNTS_KEY) {
			continue;
		}

		namedRoles.push(role);

		if (Array.isArray(value) && value.length === 0) {
			if (projectScope) {
				removals.push(role);
			} else {
				emptyRoles.push(role);
			}

			continue;
		}

		const chain = readStoredChain(role, value);

		if ("problem" in chain) {
			problems.push(chain.problem);
			warnings.push(...chain.warnings);
			malformedRoles.push(role);
			continue;
		}

		setOwn(chains, role, chain.entries);
		warnings.push(...chain.warnings);
	}

	return { chains, emptyRoles, removals, malformedRoles, namedRoles, problems, warnings };
};

/**
 * The effective Chains file for one project scope, as stored: the Mac's file
 * with the project's roles in their place, merged by the same merge the
 * extension merges parsed Chains by. Keys the merge does not manage — the
 * Mac's "accounts", its malformed or unmanaged roles the project does not
 * name — are kept exactly as stored. A project role the merge drops (an
 * empty list, or a Chain with no valid entry) removes the Mac's role; a
 * project role with valid entries is written in canonical stored form,
 * its invalid entries skipped.
 */
export const effectiveChainsFile = (macFile, projectFile) => {
	const mac = parseStoredChains(macFile, false);
	const project = parseStoredChains(projectFile, true);
	const merged = mergeProjectChains(mac, project);
	const effective = { ...macFile };

	for (const role of project.namedRoles) {
		if (Object.hasOwn(merged.chains, role)) {
			setOwn(effective, role, merged.chains[role].map(storedEntryOf));
		} else {
			delete effective[role];
		}
	}

	return effective;
};
