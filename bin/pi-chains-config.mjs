#!/usr/bin/env node
/**
 * pi-chains-config: the Mac's Chains and move-at percents as bar-config/1 settings,
 * for the Factory's status page to show and change with no agent in between
 * (pi-chains-okq.8.3).
 *
 *   pi-chains-config get [--project <owner/repo or folder>] [--agent-dir <folder>]...
 *   pi-chains-config set [--project <owner/repo or folder>] [--agent-dir <folder>]... < set-document
 *
 * get prints { schema: "bar-config/1", source: "pi-chains", title, fields }:
 * one "roles" entries field (group "Chains"), one "chain.<role>" entries field
 * per role (model choice, thinking choice, seats choices, fast toggle) and one
 * "moveAt.<login>" number field per signed-in login (group "Move to the next
 * login at", 1 to 100 percent). An entry's model is named "provider/model", as
 * a plain Chains entry names it; its seats are empty for a plain entry (the
 * model's own provider serves it) and the ordered logins for a seat group.
 *
 * set reads { schema, values } on standard input, any subset of the fields.
 * It checks every value against what this Mac can run, then either writes the
 * whole Chains file atomically (keys it does not manage are kept), exits 0 and
 * prints the new get document, or changes nothing, exits 1 and prints
 * { schema, error: { field, text } } with one plain sentence naming the field.
 *
 * The Chains file is PI_CHAINS_FILE when it names an existing file, else
 * chains.json in the first given pi folder (the default pi folder when none
 * is given), as the extension reads it: a PI_CHAINS_FILE that names no file
 * is a pane's copy that does not exist yet, never the shared file.
 *
 * With --project <owner/repo or folder>, the program works on one project's
 * effective Chains instead: the Mac's roles with the project's file (beside
 * the Mac's Chains file after resolving links, at
 * chains-projects/<owner>/<repo>.json or chains-projects/<folder>.json, as
 * the extension finds it) in their place. get --project shows that effective
 * Chains and no move-at fields, since move-at percents are Mac-only. set
 * --project checks its values as a Mac set does, then writes only the roles
 * whose new value differs from the Mac's into the project file: a role set
 * back to the Mac's value leaves the file, a role removed for the project is
 * written as an empty list, and a project file left with no roles is
 * deleted, so the project follows the Mac for every role it did not change.
 * A --project name that is not one folder or an owner/repo pair, or would
 * leave the chains-projects folder, is refused before anything is read or
 * written. Two project changes no project file can say are refused the
 * same way, changing nothing: reordering the roles, since their order
 * follows the Mac's (the roles field), and keeping a role with an empty
 * chain the project sets for itself, since an empty list in a project file
 * removes the role (its chain.<role> field) — removing the name from roles
 * removes the role. An empty chain inherited unchanged from the Mac is not
 * refused: it is left out of the project file, so the project keeps
 * following the Mac for that role.
 * A successful set --project prints the document recomputed from the
 * minimal project file just written, merged over the Mac's, so it is the
 * next get --project. The project file is read by the extension's rules:
 * a role whose value is not a valid Chain removes that role for the
 * project, exactly as a session treats it, instead of falling back to
 * the Mac's role.
 *
 * What this Mac can run comes from the pi folders given (--agent-dir,
 * repeatable; default pi's agent folder, PI_CODING_AGENT_DIR when set and
 * ~/.pi/agent otherwise). A session started in a pi folder writes that
 * folder's registered-model list to registered-models.json there — every model
 * pi registers in the folder whose provider has configured auth there, by
 * provider, model id and API, no credential in it — so a model an extension
 * registers at run time (as claude-bridge does: its claude models appear in
 * neither models.json nor models-store.json) is named there, and stays named
 * after the last role naming it moves off it.
 * When every given folder has such a list, model choices are only the models
 * every folder's list names, each named "provider/model" as the Chains file
 * names it, and a model the Chains file names that no list holds (a hand-typed
 * typo included) is no longer a choice, though get still shows the stored
 * value. A folder with no list yet — no session has started there since the
 * extension began writing lists — falls back to what this program read
 * before: its models.json custom providers and models-store.json catalogues,
 * but only from providers that folder can run — one with a login in that
 * folder's auth.json, or one its models.json configures with its own apiKey
 * — so a catalogue model of a provider nobody signed in for is not offered,
 * and every model the Chains file itself already names counts as a choice.
 * Seat choices and move-at fields are the logins signed in across those
 * folders, read from auth.json by provider name only. A credential is never
 * copied into a field, printed or written: auth.json values and any apiKey in
 * models.json are ignored outright, and the registered-model list carries
 * none to ignore.
 *
 * A seat group (seats naming more than one login) is stored as the bare model
 * with its seats, and the extension rejects a seat group whose bare model
 * carries a slash, so set refuses such a combination and get never offers a
 * stored one as a model choice; the same model as a plain entry stands.
 * Sending a get document straight back changes nothing it need not: a
 * moveAt value equal to a login's provider default, with no stored value, is
 * not written as an explicit threshold, and a stored fast switch on a model
 * whose API no pi folder's files name is accepted back unchanged, as get
 * showed it.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const SCHEMA = "bar-config/1";
const SOURCE = "pi-chains";
const TITLE = "Chains";

// The thinking levels a Chain entry may use, matching extensions/chains.ts:
// pi's levels through xhigh, and max, which this Mac's Chains already use.
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// The APIs that take a service tier: fast is refused on every other model.
const TIER_APIS = new Set(["openai-codex-responses", "openai-responses"]);

// A login's default move-at percent follows the API its models speak, as in
// extensions/chains.ts: Claude logins 95, Codex logins 90, OpenCode Go 95 by
// its base URL. A login on no known API keeps 95, the commonest default.
const CLAUDE_APIS = new Set(["anthropic-messages", "claude-bridge"]);
const CODEX_API = "openai-codex-responses";
const OPENCODE_GO_BASE_URL_PREFIX = "https://opencode.ai/inference/go/";
const FALLBACK_MOVE_AT = 95;

// The Chains file's reserved top-level key: move thresholds, never a role.
const RESERVED_KEY = "accounts";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value) => (typeof value === "string" ? value : undefined);

/** Whether a value is a move-at percent: a number from 1 to 100, as the Chains file stores it. */
const isPercent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 100;

/**
 * Assign one own data property, so a role or login named "__proto__" is stored
 * in the file as itself instead of setting the object's prototype and vanishing.
 */
const setOwn = (object, key, value) => {
	Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
};

/**
 * Read one JSON file as an object. A missing file reads as an empty object, as
 * the extension reads a Chains file before its first copy exists; any other
 * problem — unreadable, invalid JSON, not an object — comes back as the reason.
 */
const readJsonObject = (path) => {
	let text;

	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (isObject(error) && error.code === "ENOENT") {
			return { file: {} };
		}

		return { problem: true };
	}

	try {
		const parsed = JSON.parse(text);

		return isObject(parsed) ? { file: parsed } : { problem: true };
	} catch {
		return { problem: true };
	}
};

/**
 * One pi folder's part of what this Mac can run: its models by "provider/model"
 * with the API each speaks — its registered-model list where one stands, else
 * the models its models files name from providers this folder can run (a
 * login in its auth.json, or its own apiKey in its models.json) — and whether
 * a readable list stands there;
 * its providers' APIs and base URLs (for move-at defaults),
 * and its signed-in logins by name only. The values inside auth.json and any
 * apiKey inside models.json are credentials; this reads the names and model
 * rows and never copies a credential anywhere.
 */
const folderKnowledge = (dir) => {
	const models = new Map();
	const providerApis = new Map();
	const providerBaseUrls = new Map();

	const noteProvider = (provider, api, baseUrl) => {
		if (!providerApis.has(provider)) {
			providerApis.set(provider, new Set());
			providerBaseUrls.set(provider, new Set());
		}

		if (api !== undefined) {
			providerApis.get(provider).add(api);
		}

		if (baseUrl !== undefined) {
			providerBaseUrls.get(provider).add(baseUrl);
		}
	};

	// Which providers this folder can run, by name only: signed in here, or
	// carrying its own apiKey in models.json. The fallback below offers no
	// model of any other provider, as a registered-model list offers none:
	// pi registers a whole catalogue whether or not anyone signed in for it.
	// Only the presence of a login or a key is read, never its value.
	const auth = readJsonObject(join(dir, "auth.json"));
	const logins = "problem" in auth ? [] : Object.keys(auth.file);
	const modelsFile = readJsonObject(join(dir, "models.json"));

	const configuredProviders =
		!("problem" in modelsFile) && isObject(modelsFile.file.providers) ? modelsFile.file.providers : {};

	const providersWithApiKey = new Set(
		Object.entries(configuredProviders)
			.filter(([, config]) => isObject(config) && typeof config.apiKey === "string" && config.apiKey.length > 0)
			.map(([provider]) => provider),
	);

	const canRunProvider = (provider) => logins.includes(provider) || providersWithApiKey.has(provider);

	const noteModel = (provider, model, providerApi, providerBaseUrl) => {
		if (!isObject(model)) {
			return;
		}

		const id = asString(model.id);

		if (id === undefined || id.length === 0 || !provider) {
			return;
		}

		const api = asString(model.api) ?? providerApi;
		const baseUrl = asString(model.baseUrl) ?? providerBaseUrl;

		noteProvider(provider, api, baseUrl);

		if (canRunProvider(provider)) {
			models.set(`${provider}/${id}`, api);
		}
	};

	for (const [provider, config] of Object.entries(configuredProviders)) {
		if (!isObject(config)) {
			continue;
		}

		const providerApi = asString(config.api);
		const providerBaseUrl = asString(config.baseUrl);

		noteProvider(provider, providerApi, providerBaseUrl);

		if (Array.isArray(config.models)) {
			for (const model of config.models) {
				noteModel(provider, model, providerApi, providerBaseUrl);
			}
		}
	}

	const modelsStore = readJsonObject(join(dir, "models-store.json"));

	if (!("problem" in modelsStore)) {
		for (const [storedProvider, entry] of Object.entries(modelsStore.file)) {
			if (!isObject(entry) || !Array.isArray(entry.models)) {
				continue;
			}

			for (const model of entry.models) {
				if (isObject(model)) {
					noteModel(asString(model.provider) ?? storedProvider, model, undefined, undefined);
				}
			}
		}
	}

	// The folder's registered-model list: the models pi registered in the folder
	// when a session last started there (or its chain models were registered
	// again), by provider, model id and API. Where a readable list stands it is
	// what this folder knows — a provider an extension registers appears in
	// neither models file yet is listed here — and where none stands yet (no
	// list, an unreadable one, or one holding no models array) the folder falls
	// back to the models its files name, returned as no list at all. The chain
	// roles are pi-chains' own virtual models and never a choice, listed or not.
	let registeredModels;
	const registeredList = readJsonObject(join(dir, "registered-models.json"));

	if (!("problem" in registeredList) && Array.isArray(registeredList.file.models)) {
		registeredModels = new Map();

		for (const entry of registeredList.file.models) {
			if (!isObject(entry)) {
				continue;
			}

			const provider = asString(entry.provider);
			const id = asString(entry.id);

			if (provider === undefined || provider.length === 0 || provider === "chain" || id === undefined || id.length === 0) {
				continue;
			}

			const api = asString(entry.api);

			noteProvider(provider, api, undefined);
			registeredModels.set(`${provider}/${id}`, api);
		}
	}

	return { models: registeredModels ?? models, hasRegisteredModelList: registeredModels !== undefined, providerApis, providerBaseUrls, logins };
};

/**
 * Every model the Chains file itself names, as "provider/model": a plain
 * entry's model as written, and a seat group's bare model under each of its
 * seats. A provider an extension registers appears in no models file, yet a
 * model here is one this Mac already runs, so it belongs among the choices
 * beside the models the folders' files list. A stored seat group whose bare
 * model carries a slash is one no pane can run, so it adds no choice: not the
 * bare model, and not that model under any of its seats.
 */
const chainsModels = (file) => {
	const named = new Set();

	for (const [key, value] of Object.entries(file)) {
		if (key === RESERVED_KEY || !Array.isArray(value)) {
			continue;
		}

		for (const raw of value) {
			if (!isObject(raw)) {
				continue;
			}

			const model = asString(raw.model);

			if (model === undefined || model.length === 0) {
				continue;
			}

			if (model.includes("/")) {
				if (!(Array.isArray(raw.seats) && raw.seats.length > 0)) {
					named.add(model);
				}

				continue;
			}

			if (Array.isArray(raw.seats)) {
				for (const seat of raw.seats) {
					if (typeof seat === "string" && seat.length > 0) {
						named.add(`${seat}/${model}`);
					}
				}
			}
		}
	}

	return named;
};

/**
 * What every given pi folder offers together: the models every folder knows
 * (with an API), the logins signed in across the folders, and each login's
 * default move-at percent from what its providers' models speak. A folder
 * knows its registered-model list where one stands, and its models files
 * where none stands yet, so the intersection runs over whichever each folder
 * has. Every model the Chains file names is a choice beside those — unless
 * every given folder has a list, in which case a chains-only model is no
 * longer a choice and only the intersection stands.
 */
const discover = (agentDirs, file) => {
	const folders = agentDirs.map(folderKnowledge);
	const everyFolderHasList = folders.length > 0 && folders.every((folder) => folder.hasRegisteredModelList);
	const modelApis = new Map();

	for (const qualified of folders[0]?.models.keys() ?? []) {
		if (!folders.every((folder) => folder.models.has(qualified))) {
			continue;
		}

		const api = folders.map((folder) => folder.models.get(qualified)).find((candidate) => candidate !== undefined);

		modelApis.set(qualified, api);
	}

	if (!everyFolderHasList) {
		for (const qualified of chainsModels(file)) {
			if (!modelApis.has(qualified)) {
				modelApis.set(qualified, undefined);
			}
		}
	}

	const loginSet = new Set(folders.flatMap((folder) => folder.logins));
	const logins = [...loginSet].sort((left, right) => left.localeCompare(right));
	const modelChoices = [...modelApis.keys()].sort((left, right) => left.localeCompare(right));

	const defaultMoveAt = (login) => {
		const apis = new Set(folders.flatMap((folder) => [...(folder.providerApis.get(login) ?? [])]));
		const baseUrls = new Set(folders.flatMap((folder) => [...(folder.providerBaseUrls.get(login) ?? [])]));

		if ([...baseUrls].some((baseUrl) => baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX))) {
			return 95;
		}

		if (apis.has(CODEX_API)) {
			return 90;
		}

		if ([...apis].some((api) => CLAUDE_APIS.has(api))) {
			return 95;
		}

		return FALLBACK_MOVE_AT;
	};

	return { modelApis, modelChoices, logins, defaultMoveAt };
};

/** A role of the Chains file: any top-level key but the reserved one whose value is its Chain list. */
const managedRoles = (file) =>
	Object.keys(file).filter((key) => key !== RESERVED_KEY && Array.isArray(file[key]));

/** The file's move thresholds as stored, when they are an object; anything else names none. */
const storedThresholds = (file) => (isObject(file[RESERVED_KEY]) ? file[RESERVED_KEY] : {});

/**
 * One stored Chain entry as a get entry shows it. A plain entry's model already
 * reads "provider/model" and its seats show empty, meaning its own provider; a
 * seat group's bare model takes its first seat as the provider, so the model
 * value is always one of the choices.
 */
const entryAsShown = (raw) => {
	if (!isObject(raw)) {
		return { model: "", thinking: "", seats: [], fast: false };
	}

	const model = asString(raw.model) ?? "";
	let shownModel = model;
	let seats = [];

	if (Array.isArray(raw.seats)) {
		seats = raw.seats.filter((seat) => typeof seat === "string");

		if (!model.includes("/") && seats.length > 0) {
			shownModel = `${seats[0]}/${model}`;
		}
	}

	return {
		model: shownModel,
		thinking: asString(raw.thinking) ?? "",
		seats,
		fast: raw.fast === true,
	};
};

/** The entry fields every "chain.<role>" field carries, built from what this Mac can run. */
const chainEntryFields = (discovery) => [
	{
		id: "model",
		name: "Model",
		kind: "choice",
		choices: discovery.modelChoices.map((id) => ({ id, text: id })),
	},
	{
		id: "thinking",
		name: "Thinking",
		kind: "choice",
		choices: THINKING_LEVELS.map((id) => ({ id, text: id })),
	},
	{
		id: "seats",
		name: "Seats",
		kind: "choices",
		choices: discovery.logins.map((id) => ({ id, text: id })),
	},
	{ id: "fast", name: "Fast", kind: "toggle" },
];

/** The get document for one Chains file content and one discovery of what this Mac can run. Project scope shows no move-at fields, since those stay Mac-only. */
const getDocument = (file, discovery, projectScope = false) => {
	const thresholds = storedThresholds(file);

	const fields = [
		{
			id: "roles",
			name: "Roles",
			kind: "entries",
			group: "Chains",
			entryFields: [{ id: "name", name: "Name", kind: "text" }],
			value: managedRoles(file).map((name) => ({ name })),
		},
	];

	for (const role of managedRoles(file)) {
		fields.push({
			id: `chain.${role}`,
			name: role,
			kind: "entries",
			group: "Chains",
			entryFields: chainEntryFields(discovery),
			value: file[role].map(entryAsShown),
		});
	}

	for (const login of projectScope ? [] : discovery.logins) {
		const stored = thresholds[login];
		const value = isPercent(stored) ? stored : discovery.defaultMoveAt(login);

		fields.push({
			id: `moveAt.${login}`,
			name: login,
			kind: "number",
			group: "Move to the next login at",
			min: 1,
			max: 100,
			unit: "percent",
			value,
		});
	}

	return { schema: SCHEMA, source: SOURCE, title: TITLE, fields };
};

/** Print one JSON document on standard output. */
const print = (document) => {
	process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
};

/** Refuse: print the refusal document and exit 1, having changed nothing. */
const refuse = (field, text) => {
	print({ schema: SCHEMA, error: { field, text } });
	process.exit(1);
};

/** The Chains file to work on: PI_CHAINS_FILE when it names an existing file, else chains.json in the first pi folder. */
const chainsPath = (agentDirs) => {
	const override = process.env.PI_CHAINS_FILE;

	return override && existsSync(override) ? override : join(agentDirs[0], "chains.json");
};

/**
 * The folder the Mac's Chains file lives in, after resolving links, as the
 * extension resolves it: every pi folder linked to one Mac file shares the
 * project files beside it. A file not there yet resolves through its folder.
 */
const chainsFileDir = (path) => {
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
const isPathSegment = (value) => value.length > 0 && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\");

/**
 * The project file for a --project name, beside the Mac's Chains file after
 * resolving links: chains-projects/<owner>/<repo>.json for an owner/repo
 * name, chains-projects/<folder>.json for one folder name, as the extension
 * finds a project's file. Undefined when the name is neither, or any segment
 * would leave the chains-projects folder, so such a name is refused.
 */
const projectChainsPath = (macPath, project) => {
	const segments = project.split("/");

	if ((segments.length !== 1 && segments.length !== 2) || !segments.every(isPathSegment)) {
		return undefined;
	}

	const projectsDir = join(chainsFileDir(macPath), "chains-projects");

	return segments.length === 2 ? join(projectsDir, segments[0], `${segments[1]}.json`) : join(projectsDir, `${segments[0]}.json`);
};

/**
 * One stored entry as the extension reads it, in the form the Chains file
 * stores: a plain entry as written, a seat group as its bare model with its
 * seats, and a fast switch only when it is true (false and a non-boolean
 * fast both run at the normal tier). Undefined when the entry is not one a
 * session can run, by the extension's readEntry rules.
 */
const canonicalStoredEntry = (raw) => {
	if (!isObject(raw)) {
		return undefined;
	}

	const model = asString(raw.model);
	const thinking = asString(raw.thinking);

	if (model === undefined || thinking === undefined || !THINKING_LEVELS.includes(thinking)) {
		return undefined;
	}

	if (raw.seats === undefined) {
		const slash = model.indexOf("/");

		if (slash <= 0 || slash === model.length - 1) {
			return undefined;
		}

		return raw.fast === true ? { model, thinking, fast: true } : { model, thinking };
	}

	if (model.includes("/") || !Array.isArray(raw.seats)) {
		return undefined;
	}

	const named = raw.seats.filter((seat) => typeof seat === "string" && seat.length > 0);
	const unique = [...new Set(named)];

	if (unique.length < 2 || unique.length !== raw.seats.length) {
		return undefined;
	}

	return raw.fast === true ? { model, thinking, seats: unique, fast: true } : { model, thinking, seats: unique };
};

/** One stored Chain in canonical stored form, or undefined when the extension would not run it as a Chain: not a non-empty list, or an entry among them it cannot read. */
const canonicalValidChain = (value) => {
	if (!Array.isArray(value) || value.length === 0) {
		return undefined;
	}

	const entries = value.map(canonicalStoredEntry);

	return entries.some((entry) => entry === undefined) ? undefined : entries;
};

/**
 * The effective Chains file for one project scope, read as the extension
 * reads one: the Mac's file with the project's roles in their place — a
 * valid project role replacing the Mac's whole, an empty project list
 * removing the role, a malformed project role (not a valid Chain)
 * removing it too, exactly as the extension takes a malformed role's
 * Mac entries away rather than falling back to them, and a role only the
 * project names added after the Mac's. The project's reserved "accounts"
 * key is ignored, as the extension ignores it.
 */
const effectiveChainsFile = (macFile, projectFile) => {
	const effective = { ...macFile };

	for (const [role, value] of Object.entries(projectFile)) {
		if (role === RESERVED_KEY) {
			continue;
		}

		const chain = canonicalValidChain(value);

		if (chain === undefined) {
			delete effective[role];
		} else {
			setOwn(effective, role, chain);
		}
	}

	return effective;
};

/** Whether two JSON values are the same value, key by key and entry by entry in order. */
const jsonEqual = (left, right) => {
	if (left === right) {
		return true;
	}

	if (Array.isArray(left) && Array.isArray(right)) {
		return left.length === right.length && left.every((value, index) => jsonEqual(value, right[index]));
	}

	if (isObject(left) && isObject(right)) {
		const leftKeys = Object.keys(left);

		return (
			leftKeys.length === Object.keys(right).length &&
			leftKeys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]))
		);
	}

	return false;
};

/** One stored Chain as get shows it, entry by entry: the form both sides of a Mac comparison take. */
const shownChain = (value) => value.map(entryAsShown);

/** Whether two stored Chains are the same as get shows them, entry by entry. */
const shownChainsEqual = (left, right) =>
	Array.isArray(left) && Array.isArray(right) && jsonEqual(shownChain(left), shownChain(right));

/**
 * The project file content for one effective Chains: only the roles whose
 * value differs from the Mac's, in the Mac's role order with project-only
 * roles after them. Values are compared as get shows them, on both sides,
 * so a Mac entry stored with an explicit fast false matches the same entry
 * sent back without one — a representation-only difference writes nothing,
 * and the role keeps following later Mac changes. A role the effective
 * Chains no longer name but the Mac's do is written as an empty list, which
 * removes it for the project; a role only the project named and no longer
 * names is simply dropped. Roles written keep their canonical stored form
 * when they are a Chain a session can run.
 */
const minimalProjectFile = (macFile, effectiveFile) => {
	const macRoles = managedRoles(macFile);
	const effectiveRoles = managedRoles(effectiveFile);
	const ordered = [...macRoles, ...effectiveRoles.filter((role) => !macRoles.includes(role))];
	const project = {};

	for (const role of ordered) {
		const inMac = macRoles.includes(role);
		const inEffective = effectiveRoles.includes(role);

		if (inEffective && inMac && shownChainsEqual(effectiveFile[role], macFile[role])) {
			continue;
		}

		setOwn(project, role, inEffective ? (canonicalValidChain(effectiveFile[role]) ?? effectiveFile[role]) : []);
	}

	return project;
};

/** The default pi folder: PI_CODING_AGENT_DIR when set, else ~/.pi/agent, as the extension reads it. */
const defaultAgentDir = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");

/** Parse the command line: get or set, with repeatable --agent-dir flags and at most one --project flag wherever they stand. */
const parseArgs = (argv) => {
	let command;
	let project;
	const agentDirs = [];

	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];

		if (arg === "--agent-dir") {
			const dir = argv[++index];

			if (dir === undefined) {
				return { problem: "The --agent-dir flag needs a folder after it." };
			}

			agentDirs.push(dir);
		} else if (arg.startsWith("--agent-dir=")) {
			agentDirs.push(arg.slice("--agent-dir=".length));
		} else if (arg === "--project" || arg.startsWith("--project=")) {
			const name = arg === "--project" ? argv[++index] : arg.slice("--project=".length);

			if (name === undefined) {
				return { problem: "The --project flag needs an owner/repo or a folder name after it." };
			}

			if (project !== undefined) {
				return { problem: "The --project flag is given more than once, and it names one project." };
			}

			project = name;
		} else if (command === undefined && !arg.startsWith("-")) {
			command = arg;
		} else {
			return { problem: `This program takes get or set, --agent-dir folders and a --project name; it does not take ${arg}.` };
		}
	}

	if (command !== "get" && command !== "set") {
		return { problem: "This program takes get to print the settings or set to change them." };
	}

	return { command, agentDirs: agentDirs.length > 0 ? agentDirs : [defaultAgentDir()], project };
};

/**
 * Validate one set entry against the choices, returning the sentence that
 * refuses it or the file entry it becomes. A seat group is stored as the bare
 * model with its seats, as the Chains file writes it, and is refused unless
 * every seat login serves that model, and a seat group whose bare model
 * carries a slash is refused outright, since the extension rejects it and no
 * pane can run it; fast is checked against the API of every seat's model, not
 * only the named provider's, except that a stored fast switch sent back
 * exactly as get showed it stands when no pi folder's files name that
 * model's API. Empty seats (or the model's own provider alone) store as a
 * plain entry naming "provider/model".
 */
const convertEntry = (raw, role, index, discovery, storedShownEntries = []) => {
	const field = `chain.${role}`;
	const where = `entry ${index + 1} of the ${field} field`;

	if (!isObject(raw)) {
		return { refusal: `The ${where} is not an entry with a model, a thinking level, seats and a fast switch.` };
	}

	for (const key of Object.keys(raw)) {
		if (!["model", "thinking", "seats", "fast"].includes(key)) {
			return { refusal: `The ${where} carries ${key}, which this field does not offer.` };
		}
	}

	const model = asString(raw.model);

	if (model === undefined || !discovery.modelApis.has(model)) {
		return { refusal: `The ${where} names the model ${JSON.stringify(raw.model)}, which is not a model every pi folder on this Mac knows.` };
	}

	const thinking = asString(raw.thinking);

	if (raw.thinking === undefined) {
		return { refusal: `The ${where} names no thinking level; a Chain entry needs one of ${THINKING_LEVELS.join(", ")}.` };
	}

	if (thinking === undefined || !THINKING_LEVELS.includes(thinking)) {
		return { refusal: `The ${where} names the thinking level ${JSON.stringify(raw.thinking)}, which pi-chains does not offer.` };
	}

	const seats = raw.seats === undefined ? [] : raw.seats;

	if (!Array.isArray(seats) || seats.some((seat) => typeof seat !== "string")) {
		return { refusal: `The seats of the ${where} are not a list of logins.` };
	}

	for (const seat of seats) {
		if (!discovery.logins.includes(seat)) {
			return { refusal: `The ${where} names the login ${seat}, which is not signed in on this Mac.` };
		}
	}

	if (new Set(seats).size !== seats.length) {
		return { refusal: `The seats of the ${where} repeat a login.` };
	}

	const slash = model.indexOf("/");
	const provider = model.slice(0, slash);
	const bareModel = model.slice(slash + 1);

	if (seats.length === 1 && seats[0] !== provider) {
		return { refusal: `The ${where} lists one seat login that is not the model's own provider, so it would name no usable Chain entry.` };
	}

	if (seats.length > 1 && bareModel.includes("/")) {
		return {
			refusal: `The ${where} names the model ${model} with seats, but a seat group's bare model carries no slash, so no pane can run it as a seat group.`,
		};
	}

	if (seats.length > 1) {
		for (const seat of seats) {
			if (!discovery.modelApis.has(`${seat}/${bareModel}`)) {
				return { refusal: `The ${where} names the login ${seat}, which does not serve the model ${bareModel}.` };
			}
		}
	}

	const fast = raw.fast === undefined ? false : raw.fast;

	if (typeof fast !== "boolean") {
		return { refusal: `The fast switch of the ${where} is not true or false.` };
	}

	if (fast) {
		const served = seats.length > 1 ? seats.map((seat) => `${seat}/${bareModel}`) : [model];
		const sentSeats = Array.isArray(raw.seats) ? raw.seats : [];

		const storedEntryUnchanged = storedShownEntries.some(
			(entry) =>
				entry.model === model &&
				entry.thinking === thinking &&
				entry.fast === true &&
				entry.seats.length === sentSeats.length &&
				entry.seats.every((seat, seatIndex) => seat === sentSeats[seatIndex]),
		);

		for (const qualified of served) {
			const api = discovery.modelApis.get(qualified);

			if (!TIER_APIS.has(api) && !(api === undefined && storedEntryUnchanged)) {
				return { refusal: `The ${where} turns fast on for ${qualified}, whose API has no service tier.` };
			}
		}
	}

	const entry =
		seats.length === 0 || seats.length === 1 ? { model, thinking } : { model: bareModel, thinking, seats: [...seats] };

	if (fast) {
		entry.fast = true;
	}

	return { entry };
};

/** Refuse a set document on the roles field, with the one sentence that names it. */
const rolesRefusal = (text) => ({ refusalField: "roles", refusalText: text });

/**
 * Validate a set document and build the Chains file it writes, or refuse with
 * the field and sentence that name the first bad value. Keys the program does
 * not manage, and roles a set does not touch, are kept exactly as stored. In
 * project scope the file is the project's effective Chains and move-at fields
 * are not offered, so a moveAt value is refused like any unoffered field.
 */
const applySet = (file, discovery, values, macFile) => {
	// The Mac's file is given only in project scope, where the file worked on
	// is the effective Chains. Move-at fields stay Mac-only, so project scope
	// offers no login one.
	const projectScope = macFile !== undefined;
	const offeredMoveAtLogins = projectScope ? [] : discovery.logins;
	const currentRoles = managedRoles(file);
	let finalRoles = currentRoles;

	if (values.roles !== undefined) {
		if (!Array.isArray(values.roles)) {
			return rolesRefusal("The roles field is not a list of role names.");
		}

		const names = [];

		for (const entry of values.roles) {
			if (!isObject(entry) || Object.keys(entry).some((key) => key !== "name") || asString(entry.name) === undefined) {
				return rolesRefusal("Each entry of the roles field is a name, and nothing beside it.");
			}

			if (entry.name.trim().length === 0) {
				return rolesRefusal("The roles field has an empty role name.");
			}

			if (entry.name === RESERVED_KEY) {
				return rolesRefusal('The roles field names "accounts", which is reserved for the move-at percents and is never a role.');
			}

			if (names.includes(entry.name)) {
				return rolesRefusal(`The roles field repeats the role name ${entry.name}.`);
			}

			names.push(entry.name);
		}

		finalRoles = names;
	}

	// In project scope the merger puts the Mac's roles in the Mac's order and
	// project-only roles after them, so any other order cannot be written:
	// refuse it rather than print an order the next get will not show.
	if (projectScope && values.roles !== undefined) {
		const macRoles = managedRoles(macFile);

		const expectedRoles = [
			...macRoles.filter((role) => finalRoles.includes(role)),
			...finalRoles.filter((role) => !macRoles.includes(role)),
		];

		if (!jsonEqual(expectedRoles, finalRoles)) {
			return rolesRefusal("The roles field reorders the roles, but in project scope their order follows the Mac's roles.");
		}
	}

	for (const key of Object.keys(values)) {
		if (key === "roles") {
			continue;
		}

		if (key.startsWith("chain.") && finalRoles.includes(key.slice("chain.".length))) {
			continue;
		}

		if (key.startsWith("moveAt.") && offeredMoveAtLogins.includes(key.slice("moveAt.".length))) {
			continue;
		}

		return {
			refusalField: key,
			refusalText: `The ${key} field is not one pi-chains-config offers for this Mac.`,
		};
	}

	const convertedChains = new Map();

	for (const role of finalRoles) {
		const field = `chain.${role}`;

		if (values[field] === undefined) {
			continue;
		}

		if (!Array.isArray(values[field])) {
			return { refusalField: field, refusalText: `The ${field} field is not a list of Chain entries.` };
		}

		const entries = [];
		const storedShownEntries = Array.isArray(file[role]) ? file[role].map(entryAsShown) : [];

		for (const [index, raw] of values[field].entries()) {
			const converted = convertEntry(raw, role, index, discovery, storedShownEntries);

			if ("refusal" in converted) {
				return { refusalField: field, refusalText: converted.refusal };
			}

			entries.push(converted.entry);
		}

		convertedChains.set(role, entries);
	}

	// In project scope an empty list in the project file removes the role, so
	// a role the set keeps may not carry an empty chain: refuse it, naming
	// its chain field, instead of printing a role the next get drops.
	// Removing the name from roles is how a role is removed. A role the set
	// does not mention keeps whatever chain it already has. The one exception
	// is an empty chain the role inherits unchanged from the Mac: the person
	// never set it for the project, minimalProjectFile leaves such a role out
	// of the project file, and the project keeps following the Mac when the
	// Mac fills that role in. Compared as get shows both sides, as
	// minimalProjectFile compares them, so a representation-only difference
	// (an explicit fast false, say) still counts as unchanged.
	if (projectScope) {
		for (const role of finalRoles) {
			const field = `chain.${role}`;
			const chain = convertedChains.get(role) ?? file[role];
			const macChain = macFile[role];

			const inheritedFromMacUnchanged = shownChainsEqual(chain, macChain);

			const offered = values[field] !== undefined || values.roles !== undefined;

			if (offered && !inheritedFromMacUnchanged && (!Array.isArray(chain) || chain.length === 0)) {
				return {
					refusalField: field,
					refusalText: `The ${field} field has an empty chain for a role it keeps, but an empty list in a project file removes that role, so take the role out of the roles field to remove it.`,
				};
			}
		}
	}

	for (const login of offeredMoveAtLogins) {
		const field = `moveAt.${login}`;

		if (values[field] === undefined) {
			continue;
		}

		const percent = values[field];

		if (!isPercent(percent)) {
			return {
				refusalField: field,
				refusalText: `The ${field} field is ${JSON.stringify(percent)}, which is not a percent from 1 to 100.`,
			};
		}
	}

	const result = { ...file };

	if (values.roles !== undefined) {
		const kept = new Map(currentRoles.filter((role) => finalRoles.includes(role)).map((role) => [role, file[role]]));

		for (const role of currentRoles) {
			delete result[role];
		}

		for (const role of finalRoles) {
			setOwn(result, role, convertedChains.get(role) ?? kept.get(role) ?? []);
		}
	}

	for (const [role, entries] of convertedChains) {
		setOwn(result, role, entries);
	}

	const moveAtLogins = offeredMoveAtLogins.filter((login) => values[`moveAt.${login}`] !== undefined);

	if (moveAtLogins.length > 0) {
		const stored = storedThresholds(file);
		const thresholds = { ...stored };

		for (const login of moveAtLogins) {
			const percent = values[`moveAt.${login}`];
			const hasStored = isPercent(stored[login]);

			if (!hasStored && percent === discovery.defaultMoveAt(login)) {
				delete thresholds[login];
			} else {
				setOwn(thresholds, login, percent);
			}
		}

		if (Object.keys(thresholds).length > 0) {
			result[RESERVED_KEY] = thresholds;
		} else {
			delete result[RESERVED_KEY];
		}
	}

	return { file: result };
};

/**
 * Write the whole Chains file atomically: a temporary file beside it, renamed
 * over it in one move, so no reader sees half of it. When the path is a link
 * to the one shared file, the link's target is replaced and the link stands.
 */
const writeChainsFile = (path, file) => {
	const target = existsSync(path) ? realpathSync(path) : path;
	const dir = dirname(target);

	mkdirSync(dir, { recursive: true });

	const temp = join(dir, `.${basename(target)}.${process.pid}.tmp`);

	writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`);
	renameSync(temp, target);
};

const main = () => {
	const parsed = parseArgs(process.argv.slice(2));

	if ("problem" in parsed) {
		refuse(null, parsed.problem);
	}

	const path = chainsPath(parsed.agentDirs);
	const read = readJsonObject(path);

	if ("problem" in read) {
		refuse(null, "The Chains file is not a JSON object this program can read.");
	}

	// In project scope the file worked on is the project's effective Chains:
	// the Mac's file with the project file's roles in their place. The Mac's
	// file itself is read again for the minimal-diff write below and is never
	// written in this scope.
	let projectPath;
	let effectiveFile = read.file;

	if (parsed.project !== undefined) {
		projectPath = projectChainsPath(path, parsed.project);

		if (projectPath === undefined) {
			refuse(
				null,
				`The --project name ${JSON.stringify(parsed.project)} is not an owner/repo or a folder name, so no project file can be found for it.`,
			);
		}

		const projectRead = readJsonObject(projectPath);

		if ("problem" in projectRead) {
			refuse(null, "The project's Chains file is not a JSON object this program can read.");
		}

		effectiveFile = effectiveChainsFile(read.file, projectRead.file);
	}

	const inProjectScope = projectPath !== undefined;
	const discovery = discover(parsed.agentDirs, effectiveFile);

	if (parsed.command === "get") {
		print(getDocument(effectiveFile, discovery, inProjectScope));

		return;
	}

	let input;

	try {
		input = JSON.parse(readFileSync(0, "utf8"));
	} catch {
		refuse(null, "The set input on standard input is not a bar-config/1 document with values.");
	}

	if (!isObject(input) || input.schema !== SCHEMA || !isObject(input.values)) {
		refuse(null, "The set input on standard input is not a bar-config/1 document with values.");
	}

	const applied = applySet(effectiveFile, discovery, input.values, inProjectScope ? read.file : undefined);

	if ("refusalField" in applied) {
		refuse(applied.refusalField, applied.refusalText);
	}

	// In project scope the printed document is recomputed from the minimal
	// project file just written, merged over the Mac's by the same merger
	// get uses, so a successful set prints exactly the next get --project.
	let printedFile = applied.file;
	let printedDiscovery = discovery;

	try {
		if (!inProjectScope) {
			writeChainsFile(path, applied.file);
		} else {
			const minimal = minimalProjectFile(read.file, applied.file);

			if (Object.keys(minimal).length === 0) {
				rmSync(projectPath, { force: true });
			} else {
				writeChainsFile(projectPath, minimal);
			}

			printedFile = effectiveChainsFile(read.file, minimal);
			printedDiscovery = discover(parsed.agentDirs, printedFile);
		}
	} catch {
		refuse(null, "The Chains file could not be written, so nothing was changed.");
	}

	print(getDocument(printedFile, printedDiscovery, inProjectScope));
};

main();
