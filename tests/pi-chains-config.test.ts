/**
 * pi-chains-config is the settings program the status page calls, checked at its
 * command-line seam (pi-chains-okq.8): run as a subprocess with a temporary Chains
 * file and temporary pi folders, feeding set documents on standard input and
 * checking the printed document, the exit code and the file on disk.
 *
 * Each temporary pi folder holds the files pi itself keeps there: models.json for
 * custom providers, models-store.json for fetched catalogues and auth.json for
 * sign-ins. The credentials planted in those files are secrets a test must never
 * see in any output of the program.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

const root = join(import.meta.dirname, "..");
const configProgram = join(root, "bin", "pi-chains-config.mjs");

const SECRET_A = "SECRET-MODELS-A";
const SECRET_B = "SECRET-AUTH-B";
const SECRET_CLAUDE = "SECRET-CLAUDE-KEY";
const SECRET_STORE = "SECRET-STORE-TOKEN";

/** One choice in a get document: the id a set value carries and the text the page shows. */
type Choice = { id: string; text: string };

/** One field of a get document, as far as these tests read it. */
type SettingsField = {
	id: string;
	name: string;
	kind: string;
	group?: string;
	unit?: string;
	min?: number;
	max?: number;
	value: unknown;
	choices?: Array<Choice>;
	entryFields?: Array<SettingsField>;
};

/** The get document pi-chains-config prints. */
type GetDocument = { schema: string; source: string; title: string; fields: Array<SettingsField> };

/** The refusal document a bad set prints instead. */
type RefusalDocument = { schema: string; error: { field: string | null; text: string } };

/** One JSON value a test writes to a file or feeds on standard input: the fixtures hold only JSON. */
type JsonValue = string | number | boolean | null | Array<JsonValue> | { [key: string]: JsonValue };

/** One JSON object a test writes or feeds: field values are JSON, never functions. */
type JsonObject = { [key: string]: JsonValue };

/** Whether a value is one JSON object: the documents hold only objects at the top. */
const isJsonObject = (value: unknown): value is object =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is any JSON value at all: a get document's field value is one by construction. */
const isJsonValue = (value: unknown): value is JsonValue =>
	value === null ||
	typeof value === "string" ||
	typeof value === "number" ||
	typeof value === "boolean" ||
	(Array.isArray(value) && value.every(isJsonValue)) ||
	(isJsonObject(value) && Object.values(value).every(isJsonValue));

/** Read a printed document as the record these tests expect, failing the test when it is not one. */
const asRecord = <T>(text: string): T => {
	const value: unknown = JSON.parse(text);

	assert.ok(isJsonObject(value), `expected a JSON object, got: ${text}`);

	return value;
};

/** One temporary Mac for the settings program: a Chains file and two pi folders. */
type Workspace = {
	dir: string;
	chainsFile: string;
	agentDirs: Array<string>;
};

/** The Chains file these tests start from, with a key the program does not manage. */
const initialChains = {
	accounts: { "codex-a": 98 },
	pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
	work: [
		{ model: "sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true },
		{ model: "codex-a/terra", thinking: "max" },
	],
	"future-key": { anything: true },
};

/** Write one pi folder: its providers, catalogue and sign-ins, credentials planted inside. */
const writeAgentFolder = (
	dir: string,
	providers: JsonObject,
	accounts: JsonObject,
): void => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "models.json"), JSON.stringify({ providers }));
	writeFileSync(
		join(dir, "models-store.json"),
		JSON.stringify({
			deepseek: {
				models: [{ id: "deepseek-v4", api: "openai-completions", provider: "deepseek", baseUrl: "https://example.invalid" }],
			},
		}),
	);
	writeFileSync(join(dir, "auth.json"), JSON.stringify(accounts));
};

/** Every workspace folder made in the test now running: makeWorkspace adds its folder as soon as mkdtemp creates it, so a folder from a half-built workspace is removed too, and the hook below removes them all when the test ends, pass or fail. Tests in this file run one at a time, so one set serves every test. */
const liveWorkspaceDirs = new Set<string>();

afterEach(() => {
	for (const dir of liveWorkspaceDirs) {
		rmSync(dir, { recursive: true, force: true });
	}

	liveWorkspaceDirs.clear();
});

/** Make the temporary Mac: two pi folders that agree on most models, and one Chains file. */
const makeWorkspace = (): Workspace => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-config-"));
	liveWorkspaceDirs.add(dir);
	const chainsFile = join(dir, "chains.json");
	const agentA = join(dir, "agent-a");
	const agentB = join(dir, "agent-b");

	writeFileSync(chainsFile, `${JSON.stringify(initialChains, null, 2)}\n`);

	writeAgentFolder(
		agentA,
		{
			"codex-a": {
				api: "openai-codex-responses",
				apiKey: SECRET_A,
				models: [{ id: "sol" }, { id: "terra" }],
			},
			"codex-b": {
				api: "openai-codex-responses",
				models: [{ id: "sol", api: "openai-codex-responses" }],
			},
			"claude-bridge": {
				api: "claude-bridge",
				apiKey: SECRET_CLAUDE,
				models: [{ id: "opus-5-5" }],
			},
			"only-a": {
				api: "openai-responses",
				models: [{ id: "exclusive" }],
			},
		},
		{
			"codex-a": { type: "oauth", access: SECRET_STORE, refresh: SECRET_B },
			"codex-b": { type: "api_key", key: SECRET_B },
			"claude-bridge": { type: "api_key", key: SECRET_CLAUDE },
			"lonely-login": { type: "api_key", key: SECRET_B },
		},
	);

	writeAgentFolder(
		agentB,
		{
			"codex-a": {
				api: "openai-codex-responses",
				apiKey: SECRET_A,
				models: [{ id: "sol" }, { id: "terra" }],
			},
			"codex-b": {
				api: "openai-codex-responses",
				models: [{ id: "sol", api: "openai-codex-responses" }],
			},
			"claude-bridge": {
				api: "claude-bridge",
				models: [{ id: "opus-5-5" }],
			},
		},
		{
			"codex-a": { type: "oauth", access: SECRET_A },
			"codex-b": { type: "api_key", key: SECRET_B },
			"claude-bridge": { type: "api_key", key: SECRET_CLAUDE },
		},
	);

	return { dir, chainsFile, agentDirs: [agentA, agentB] };
};

/** What one run of the settings program printed and left on disk. */
type ConfigRun = { status: number | null; stdout: string; stderr: string; fileText: string };

/** Run pi-chains-config as a subprocess against one workspace, feeding set input when given. */
const runConfig = (
	workspace: Workspace,
	args: Array<string>,
	input?: string,
	chainsFileEnv: string = workspace.chainsFile,
	extraArgs: Array<string> = [],
): ConfigRun => {
	const env = { ...process.env, PI_CHAINS_FILE: chainsFileEnv };

	delete env.PI_CODING_AGENT_DIR;

	// The reader's Gemini login also shows where an agy program stands installed on this Mac:
	// point its program at a place that does not stand, so a folder here knows Gemini only the
	// way the test plants it (an auth entry, or its registered-model list), never from this Mac.
	env.PI_CHAINS_AGY_PROGRAM = join(workspace.dir, "no-agy-program");

	const agentArgs = workspace.agentDirs.flatMap((agentDir) => ["--agent-dir", agentDir]);

	const run = spawnSync(process.execPath, [configProgram, ...args, ...extraArgs, ...agentArgs], {
		encoding: "utf8",
		env,
		input,
	});

	return {
		status: run.status,
		stdout: run.stdout,
		stderr: run.stderr,
		fileText: readFileSync(workspace.chainsFile, "utf8"),
	};
};

/** The get document of one workspace, asserting the run succeeded. */
const getDocument = (workspace: Workspace): GetDocument => {
	const run = runConfig(workspace, ["get"]);

	assert.equal(run.status, 0, run.stdout);

	return asRecord<GetDocument>(run.stdout);
};

/** One field of a get document by id. */
const fieldOf = (document: GetDocument, id: string): SettingsField => {
	const field = document.fields.find((candidate) => candidate.id === id);

	assert.ok(field, `get document has no field ${id}; it has ${document.fields.map((entry) => entry.id).join(", ")}`);

	return field;
};

/** The set document that carries these values on standard input. */
const setInput = (values: JsonObject): string => JSON.stringify({ schema: "bar-config/1", values });

/** Assert one set was refused in one sentence naming its field, leaving the file byte for byte the same. */
const expectRefusal = (workspace: Workspace, values: JsonObject, field: string): void => {
	const before = readFileSync(workspace.chainsFile, "utf8");
	const run = runConfig(workspace, ["set"], setInput(values));

	assert.equal(run.status, 1, run.stdout);

	const refusal = asRecord<RefusalDocument>(run.stdout);

	assert.equal(refusal.schema, "bar-config/1");
	assert.equal(refusal.error.field, field);
	assert.ok(refusal.error.text.endsWith("."), refusal.error.text);
	assert.ok(!refusal.error.text.includes("\n"), refusal.error.text);
	assert.equal(run.fileText, before);
	assertNoSecret(run.stdout);
};

/** Replace both pi folders' providers and sign-ins with three accounts that share one model name. */
const writeSharedSeatProviders = (workspace: Workspace): void => {
	for (const agentDir of workspace.agentDirs) {
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					p: { api: "openai-responses", apiKey: SECRET_A, models: [{ id: "m" }] },
					s1: { api: "openai-codex-responses", models: [{ id: "m" }] },
					s2: { api: "openai-completions", models: [{ id: "m" }] },
				},
			}),
		);
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({
				p: { type: "api_key", key: SECRET_B },
				s1: { type: "api_key", key: SECRET_B },
				s2: { type: "api_key", key: SECRET_B },
			}),
		);
	}
};

/** Give both pi folders two accounts whose providers serve a model whose id carries a slash, as OpenRouter-style ids do. */
const writeSlashModelProviders = (workspace: Workspace): void => {
	for (const agentDir of workspace.agentDirs) {
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					ora: { api: "openai-responses", apiKey: SECRET_A, models: [{ id: "openai/gpt-x" }] },
					orb: { api: "openai-responses", models: [{ id: "openai/gpt-x" }] },
				},
			}),
		);
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({
				ora: { type: "api_key", key: SECRET_B },
				orb: { type: "api_key", key: SECRET_B },
			}),
		);
	}
};

/** The project file a --project name resolves to when the Mac's Chains file sits in the workspace folder. */
const projectFileFor = (workspace: Workspace, project: string): string =>
	join(workspace.dir, "chains-projects", `${project}.json`);

/** Write one project's Chains file beside the Mac's file, as the extension's project files sit. */
const writeProjectFile = (workspace: Workspace, project: string, contents: JsonObject): void => {
	const path = projectFileFor(workspace, project);

	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, `${JSON.stringify(contents, null, 2)}\n`);
};

/** Run pi-chains-config in project scope for one project. */
const runProjectConfig = (workspace: Workspace, args: Array<string>, project: string, input?: string): ConfigRun =>
	runConfig(workspace, args, input, workspace.chainsFile, ["--project", project]);

/** The get --project document of one workspace, asserting the run succeeded. */
const getProjectDocument = (workspace: Workspace, project: string): GetDocument => {
	const run = runProjectConfig(workspace, ["get"], project);

	assert.equal(run.status, 0, run.stdout);

	return asRecord<GetDocument>(run.stdout);
};

/** Every field of one get document as the values of one set document, each shown value checked to be JSON. */
const documentValues = (document: GetDocument) => {
	const values: JsonObject = {};

	for (const field of document.fields) {
		assert.ok(isJsonValue(field.value), `${field.id} shows a value that is not JSON`);
		values[field.id] = field.value;
	}

	return values;
};

/** One project's Chains file as written on disk, or undefined when the project has no file. */
const readProjectFile = (workspace: Workspace, project: string): JsonObject | undefined => {
	const path = projectFileFor(workspace, project);

	if (!existsSync(path)) {
		return undefined;
	}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	assert.ok(isJsonObject(parsed) && !Array.isArray(parsed), "the project file is not a JSON object");

	return parsed;
};

/** Assert no planted credential appears in a piece of output. */
const assertNoSecret = (text: string): void => {
	for (const secret of [SECRET_A, SECRET_B, SECRET_CLAUDE, SECRET_STORE]) {
		assert.ok(!text.includes(secret), `output contains a credential: ${text}`);
	}
};

/** Write one pi folder's registered-model list, as a pi session started in that folder writes it. */
const writeRegisteredList = (agentDir: string, models: Array<{ provider: string; id: string; api: string }>): void => {
	writeFileSync(join(agentDir, "registered-models.json"), `${JSON.stringify({ models }, null, 2)}\n`);
};

/** Every given folder's registered-model list, holding the models both folders' files name plus one only an extension registers. */
const writeRegisteredListsForEveryFolder = (workspace: Workspace): void => {
	const models = [
		{ provider: "claude-bridge", id: "claude-sonnet-5-5", api: "claude-bridge" },
		{ provider: "codex-a", id: "sol", api: "openai-codex-responses" },
		{ provider: "codex-a", id: "terra", api: "openai-codex-responses" },
		{ provider: "codex-b", id: "sol", api: "openai-codex-responses" },
	];

	for (const agentDir of workspace.agentDirs) {
		writeRegisteredList(agentDir, models);
	}
};

/** The model choices a get document offers for one role. */
const modelChoicesOf = (document: GetDocument, role: string): Array<string> =>
	(fieldOf(document, `chain.${role}`).entryFields?.find((entryField) => entryField.id === "model")?.choices ?? []).map((choice) => choice.id);

test("a workspace folder is removed when the test that made it ends", async (t) => {
	let dir = "";

	await t.test("makes a workspace", () => {
		dir = makeWorkspace().dir;

		assert.ok(existsSync(dir));
	});

	assert.ok(!existsSync(dir), `workspace folder still exists: ${dir}`);
});

test("get prints a bar-config/1 document from pi-chains with one field per role and one move-at field per signed-in account, in order", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);

	assert.equal(document.schema, "bar-config/1");
	assert.equal(document.source, "pi-chains");
	assert.deepEqual(
		document.fields.map((field) => field.id),
		[
			"roles",
			"chain.pm",
			"chain.work",
			"moveAt.claude-bridge",
			"moveAt.codex-a",
			"moveAt.codex-b",
			"moveAt.lonely-login",
		],
	);
});

test("get's roles field is an entries field in the Chains group listing the roles in order by name", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const roles = fieldOf(document, "roles");

	assert.equal(roles.kind, "entries");
	assert.equal(roles.group, "Chains");
	assert.deepEqual(roles.entryFields?.map((entryField) => entryField.id), ["name"]);
	assert.deepEqual(roles.value, [{ name: "pm" }, { name: "work" }]);
});

test("get's chain.pm field carries model, thinking, seats and fast entry fields and shows the stored plain entry as written", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const pm = fieldOf(document, "chain.pm");

	assert.equal(pm.kind, "entries");
	assert.equal(pm.group, "Chains");
	assert.deepEqual(
		pm.entryFields?.map((entryField) => [entryField.id, entryField.kind]),
		[
			["model", "choice"],
			["thinking", "choice"],
			["seats", "choices"],
			["fast", "toggle"],
		],
	);
	assert.deepEqual(pm.value, [{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false }]);
});

test("get shows a stored seat-group entry with its first seat as the provider and its ordered seats", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const work = fieldOf(document, "chain.work");

	assert.deepEqual(work.value, [
		{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true },
		{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
	]);
});

test("get shows a bare model with one login in its seats as the plain entry, and set writes it back in that plain form", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
			work: [{ model: "terra", thinking: "high", seats: ["codex-a"] }],
		}, null, 2)}\n`,
	);

	const plainEntry = [{ model: "codex-a/terra", thinking: "high", seats: [], fast: false }];

	assert.deepEqual(fieldOf(getDocument(workspace), "chain.work").value, plainEntry);

	const run = runConfig(workspace, ["set"], setInput({ "chain.work": plainEntry }));

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(JSON.parse(readFileSync(workspace.chainsFile, "utf8")), {
		pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
		work: [{ model: "codex-a/terra", thinking: "high" }],
	});
	assert.deepEqual(fieldOf(getDocument(workspace), "chain.work").value, plainEntry);
});

test("a rewrite through the settings program writes a role's valid entries in canonical stored form and reports each skipped entry by role and entry number", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
			work: [
				{ model: "codex-a/sol", thinking: "turbo" },
				{ model: "terra", thinking: "high", seats: ["codex-a"] },
				{ model: "sol", thinking: "low", seats: ["codex-a", "codex-b"] },
			],
		}, null, 2)}\n`,
	);

	const getRun = runConfig(workspace, ["get"]);

	assert.equal(getRun.status, 0, getRun.stdout + getRun.stderr);
	const document = asRecord<GetDocument>(getRun.stdout);

	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-a/terra", thinking: "high", seats: [], fast: false },
		{ model: "codex-a/sol", thinking: "low", seats: ["codex-a", "codex-b"], fast: false },
	]);
	assert.equal(getRun.stderr.split('entry 1 of "work" is skipped').length - 1, 1, getRun.stderr);

	const values = documentValues(document);

	const run = runConfig(workspace, ["set"], setInput(values));

	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.equal(run.stderr.split('entry 1 of "work" is skipped').length - 1, 1, run.stderr);
	assert.deepEqual(JSON.parse(run.fileText), {
		pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
		work: [
			{ model: "codex-a/terra", thinking: "high" },
			{ model: "sol", thinking: "low", seats: ["codex-a", "codex-b"] },
		],
	});
});

test("get's move-at field is a percent number from 1 to 100 in the move-at group", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const moveAt = fieldOf(document, "moveAt.codex-a");

	assert.equal(moveAt.kind, "number");
	assert.equal(moveAt.group, "Move to the next login at");
	assert.equal(moveAt.min, 1);
	assert.equal(moveAt.max, 100);
	assert.equal(moveAt.unit, "percent");
});

test("get runs under plain node with no flags", () => {
	const workspace = makeWorkspace();
	const env = { ...process.env, PI_CHAINS_FILE: workspace.chainsFile };

	delete env.PI_CODING_AGENT_DIR;
	delete env.NODE_OPTIONS;

	const agentArgs = workspace.agentDirs.flatMap((agentDir) => ["--agent-dir", agentDir]);
	const run = spawnSync("node", [configProgram, "get", ...agentArgs], { encoding: "utf8", env });

	assert.equal(run.status, 0, run.stdout + run.stderr);

	const document = asRecord<GetDocument>(run.stdout);

	assert.equal(document.schema, "bar-config/1");
});

test("get offers only models every given pi folder knows", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const pm = fieldOf(document, "chain.pm");
	const modelField = pm.entryFields?.find((entryField) => entryField.id === "model");

	assert.deepEqual(
		modelField?.choices?.map((choice) => choice.id),
		["claude-bridge/opus-5-5", "codex-a/sol", "codex-a/terra", "codex-b/sol"],
	);
});

test("get's seats choices are the accounts signed in across those folders", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const pm = fieldOf(document, "chain.pm");
	const seatsField = pm.entryFields?.find((entryField) => entryField.id === "seats");

	assert.deepEqual(
		seatsField?.choices?.map((choice) => choice.id),
		["claude-bridge", "codex-a", "codex-b", "lonely-login"],
	);
});

test("get's thinking choices are the thinking levels pi-chains offers", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const pm = fieldOf(document, "chain.pm");
	const thinkingField = pm.entryFields?.find((entryField) => entryField.id === "thinking");

	assert.deepEqual(
		thinkingField?.choices?.map((choice) => choice.id),
		["off", "minimal", "low", "medium", "high", "xhigh", "max"],
	);
});

test("get shows each account's own move-at percent, or its provider's default when the Chains file names none", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);

	assert.equal(fieldOf(document, "moveAt.codex-a").value, 98);
	assert.equal(fieldOf(document, "moveAt.codex-b").value, 90);
	assert.equal(fieldOf(document, "moveAt.claude-bridge").value, 95);
});

test("get gives a login at OpenCode Go's older address, speaking Codex's API, OpenCode Go's default of 95 percent rather than Codex's 90 (pi-chains-okq.30.1)", () => {
	const workspace = makeWorkspace();

	for (const agentDir of workspace.agentDirs) {
		const modelsPath = join(agentDir, "models.json");
		const models = asRecord<JsonObject>(readFileSync(modelsPath, "utf8"));
		const providers = asRecord<JsonObject>(JSON.stringify(models.providers));

		providers["zen-go-old"] = {
			api: "openai-codex-responses",
			baseUrl: "https://opencode.ai/zen/go/v1",
			models: [{ id: "sol" }],
		};
		models.providers = providers;
		writeFileSync(modelsPath, JSON.stringify(models));

		const authPath = join(agentDir, "auth.json");
		const auth = asRecord<JsonObject>(readFileSync(authPath, "utf8"));

		auth["zen-go-old"] = { type: "api_key", key: SECRET_B };
		writeFileSync(authPath, JSON.stringify(auth));
	}

	const document = getDocument(workspace);

	assert.equal(fieldOf(document, "moveAt.zen-go-old").value, 95);
});

test("get shows 98 percent of the week for a weekly-only login, and set saves a change to it (pi-chains-okq.24.8)", () => {
	const workspace = makeWorkspace();

	for (const agentDir of workspace.agentDirs) {
		const authPath = join(agentDir, "auth.json");
		const auth = asRecord<JsonObject>(readFileSync(authPath, "utf8"));

		auth["antigravity"] = { type: "api_key", key: SECRET_B };
		writeFileSync(authPath, JSON.stringify(auth));
	}

	const document = getDocument(workspace);
	const antigravity = fieldOf(document, "moveAt.antigravity");

	assert.equal(antigravity.value, 98);
	assert.equal(antigravity.unit, "percent of the week");
	assert.equal(fieldOf(document, "moveAt.claude-bridge").unit, "percent");

	const run = runConfig(workspace, ["set"], setInput({ "moveAt.antigravity": 90 }));

	assert.equal(run.status, 0, run.stdout);
	assertNoSecret(run.stdout);

	const printed = asRecord<GetDocument>(run.stdout);

	assert.equal(fieldOf(printed, "moveAt.antigravity").value, 90);
	assert.equal(fieldOf(printed, "moveAt.antigravity").unit, "percent of the week");

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.accounts, { "codex-a": 98, antigravity: 90 });
	assert.equal(fieldOf(getDocument(workspace), "moveAt.antigravity").value, 90);
});

test("get shows 98 percent of the week for a Token Harbor login known only by its apiKey in models.json, and set saves a change to it (pi-chains-okq.24.8)", () => {
	const workspace = makeWorkspace();

	// No tokenharbor entry in any auth.json: this Mac keeps its key in models.json, and the
	// usage reader names its login from that key and the provider's base URL alone.
	for (const agentDir of workspace.agentDirs) {
		const modelsPath = join(agentDir, "models.json");
		const models = asRecord<JsonObject>(readFileSync(modelsPath, "utf8"));
		const providers = asRecord<JsonObject>(JSON.stringify(models.providers));

		providers["tokenharbor"] = { api: "openai-completions", apiKey: SECRET_A, baseUrl: "https://tokenharbor.ai/v1", models: [{ id: "muse-ember-1.1" }] };
		models.providers = providers;
		writeFileSync(modelsPath, JSON.stringify(models));
	}

	const document = getDocument(workspace);
	const tokenharbor = fieldOf(document, "moveAt.tokenharbor");

	assert.equal(tokenharbor.value, 98);
	assert.equal(tokenharbor.unit, "percent of the week");

	const run = runConfig(workspace, ["set"], setInput({ "moveAt.tokenharbor": 90 }));

	assert.equal(run.status, 0, run.stdout);
	assertNoSecret(run.stdout);

	const printed = asRecord<GetDocument>(run.stdout);

	assert.equal(fieldOf(printed, "moveAt.tokenharbor").value, 90);
	assert.equal(fieldOf(printed, "moveAt.tokenharbor").unit, "percent of the week");

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.accounts, { "codex-a": 98, tokenharbor: 90 });
});

test("get shows 98 percent of the week for a Gemini login known only from the registered-model list, and set saves a change to it (pi-chains-okq.24.8)", () => {
	const workspace = makeWorkspace();

	// No antigravity entry in any auth.json and no agy program stands (runConfig points the
	// reader at a place that does not stand): the registered-model list alone names the login,
	// as the Antigravity bridge's runtime registration does on this Mac.
	const models = [
		{ provider: "claude-bridge", id: "opus-5-5", api: "claude-bridge" },
		{ provider: "codex-a", id: "sol", api: "openai-codex-responses" },
		{ provider: "codex-a", id: "terra", api: "openai-codex-responses" },
		{ provider: "codex-b", id: "sol", api: "openai-codex-responses" },
		{ provider: "antigravity", id: "pro", api: "chains-test" },
	];

	for (const agentDir of workspace.agentDirs) {
		writeRegisteredList(agentDir, models);
	}

	const document = getDocument(workspace);
	const antigravity = fieldOf(document, "moveAt.antigravity");

	assert.equal(antigravity.value, 98);
	assert.equal(antigravity.unit, "percent of the week");

	const run = runConfig(workspace, ["set"], setInput({ "moveAt.antigravity": 90 }));

	assert.equal(run.status, 0, run.stdout);
	assertNoSecret(run.stdout);

	const printed = asRecord<GetDocument>(run.stdout);

	assert.equal(fieldOf(printed, "moveAt.antigravity").value, 90);
	assert.equal(fieldOf(printed, "moveAt.antigravity").unit, "percent of the week");

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.accounts, { "codex-a": 98, antigravity: 90 });
});

test("get never prints a credential from the pi folders it reads", () => {
	const workspace = makeWorkspace();
	const run = runConfig(workspace, ["get"]);

	assert.equal(run.status, 0, run.stdout);
	assertNoSecret(run.stdout);
});

/** Run the one good set the split set tests below each check one side of: add scout, give it a chain, and move codex-b on at 88. */
const runGoodSet = (workspace: Workspace): ConfigRun =>
	runConfig(
		workspace,
		["set"],
		setInput({
			roles: [{ name: "pm" }, { name: "work" }, { name: "scout" }],
			"chain.scout": [{ model: "claude-bridge/opus-5-5", thinking: "low", seats: [], fast: false }],
			"moveAt.codex-b": 88,
		}),
	);

test("a good set exits 0 and prints the new get document showing the values it set", () => {
	const workspace = makeWorkspace();
	const run = runGoodSet(workspace);

	assert.equal(run.status, 0, run.stdout);

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "work" }, { name: "scout" }]);
	assert.equal(fieldOf(document, "moveAt.codex-b").value, 88);
	assert.deepEqual(fieldOf(document, "chain.scout").value, [
		{ model: "claude-bridge/opus-5-5", thinking: "low", seats: [], fast: false },
	]);
});

test("a good set writes the new role and move-at percent and keeps keys and roles it does not manage", () => {
	const workspace = makeWorkspace();
	const run = runGoodSet(workspace);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written["future-key"], { anything: true });
	assert.deepEqual(written.accounts, { "codex-a": 98, "codex-b": 88 });
	assert.deepEqual(written.scout, [{ model: "claude-bridge/opus-5-5", thinking: "low" }]);
	assert.deepEqual(written.work, initialChains.work);
});

test("a good set writes the Chains file atomically, leaving no temporary file beside it", () => {
	const workspace = makeWorkspace();
	const run = runGoodSet(workspace);

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(
		readdirSync(workspace.dir).filter((name) => name.endsWith(".tmp")),
		[],
	);
});

test("a good set prints no credential", () => {
	const workspace = makeWorkspace();
	const run = runGoodSet(workspace);

	assert.equal(run.status, 0, run.stdout);
	assertNoSecret(run.stdout);
});

test("adding a name to roles adds an empty role", () => {
	const workspace = makeWorkspace();
	const added = runConfig(workspace, ["set"], setInput({ roles: [{ name: "pm" }, { name: "work" }, { name: "new" }] }));

	assert.equal(added.status, 0, added.stdout);

	const written: unknown = JSON.parse(added.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.new, []);
});

test("removing a name from roles removes the role and keeps the roles still named", () => {
	const workspace = makeWorkspace();
	const removed = runConfig(workspace, ["set"], setInput({ roles: [{ name: "pm" }] }));

	assert.equal(removed.status, 0, removed.stdout);

	const written: unknown = JSON.parse(removed.fileText);

	assert.ok(isJsonObject(written));
	assert.ok(!("work" in written));
	assert.deepEqual(written.pm, initialChains.pm);
});

test("set refuses a model outside the choices", () => {
	const workspace = makeWorkspace();

	expectRefusal(
		workspace,
		{ "chain.pm": [{ model: "only-a/exclusive", thinking: "high", seats: [], fast: false }] },
		"chain.pm",
	);
});

test("set refuses a seat account outside the choices", () => {
	const workspace = makeWorkspace();

	expectRefusal(
		workspace,
		{ "chain.work": [{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "ghost-login"], fast: false }] },
		"chain.work",
	);
});

test("set refuses an unknown thinking level", () => {
	const workspace = makeWorkspace();

	expectRefusal(
		workspace,
		{ "chain.pm": [{ model: "claude-bridge/opus-5-5", thinking: "turbo", seats: [], fast: false }] },
		"chain.pm",
	);
});

test("set refuses fast on a model with no service tier", () => {
	const workspace = makeWorkspace();

	expectRefusal(
		workspace,
		{ "chain.pm": [{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: true }] },
		"chain.pm",
	);
});

test("set refuses an empty role name", () => {
	const workspace = makeWorkspace();

	expectRefusal(workspace, { roles: [{ name: "pm" }, { name: "" }] }, "roles");
});

test("set refuses a repeated role name", () => {
	const workspace = makeWorkspace();

	expectRefusal(workspace, { roles: [{ name: "pm" }, { name: "pm" }] }, "roles");
});

test("set refuses the reserved role name accounts", () => {
	const workspace = makeWorkspace();

	expectRefusal(workspace, { roles: [{ name: "accounts" }] }, "roles");
});

test("set refuses a move-at percent below 1", () => {
	const workspace = makeWorkspace();

	expectRefusal(workspace, { "moveAt.codex-a": 0 }, "moveAt.codex-a");
});

test("set refuses a move-at percent above 100", () => {
	const workspace = makeWorkspace();

	expectRefusal(workspace, { "moveAt.codex-a": 101 }, "moveAt.codex-a");
});

test("set through a linked Chains file replaces the file the link points at and keeps the link", () => {
	const workspace = makeWorkspace();
	const sharedFile = join(workspace.dir, "shared-chains.json");

	writeFileSync(sharedFile, readFileSync(workspace.chainsFile, "utf8"));
	rmSync(workspace.chainsFile);
	symlinkSync(sharedFile, workspace.chainsFile);

	const run = runConfig(workspace, ["set"], setInput({ "moveAt.codex-a": 77 }));

	assert.equal(run.status, 0, run.stdout);
	assert.ok(lstatSync(workspace.chainsFile).isSymbolicLink());

	const shared: unknown = JSON.parse(readFileSync(sharedFile, "utf8"));

	assert.ok(isJsonObject(shared));
	assert.deepEqual(shared.accounts, { "codex-a": 77 });
});

test("set with only a move-at percent leaves the Chains themselves as they were", () => {
	const workspace = makeWorkspace();
	const run = runConfig(workspace, ["set"], setInput({ "moveAt.claude-bridge": 97 }));

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.pm, initialChains.pm);
	assert.deepEqual(written.work, initialChains.work);
	assert.deepEqual(written.accounts, { "codex-a": 98, "claude-bridge": 97 });
	assert.ok(existsSync(workspace.chainsFile));
});

test("get offers a model the Chains file names but no pi folder's files list", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ext-bridge/opus-1", thinking: "high" }] }, null, 2)}\n`,
	);

	const document = getDocument(workspace);

	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "ext-bridge/opus-1", thinking: "high", seats: [], fast: false },
	]);

	const modelField = fieldOf(document, "chain.pm").entryFields?.find((entryField) => entryField.id === "model");

	assert.ok(modelField?.choices?.some((choice) => choice.id === "ext-bridge/opus-1"), "ext-bridge/opus-1 is not offered");
});

test("set accepts a model the Chains file names but no pi folder's files list", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ext-bridge/opus-1", thinking: "high" }] }, null, 2)}\n`,
	);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.pm": [{ model: "ext-bridge/opus-1", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.pm, [{ model: "ext-bridge/opus-1", thinking: "low" }]);
});

test("get uses chains.json in the first pi folder when PI_CHAINS_FILE names no file", () => {
	const workspace = makeWorkspace();
	const paneCopy = join(workspace.dir, "pane-copy.json");

	writeFileSync(
		join(workspace.agentDirs[0], "chains.json"),
		`${JSON.stringify({ pm: [{ model: "codex-a/sol", thinking: "high" }] }, null, 2)}\n`,
	);

	const run = runConfig(workspace, ["get"], undefined, paneCopy);

	assert.equal(run.status, 0, run.stdout);

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }]);
	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "codex-a/sol", thinking: "high", seats: [], fast: false },
	]);
});

test("set writes chains.json in the first pi folder when PI_CHAINS_FILE names no file, and creates nothing at that path", () => {
	const workspace = makeWorkspace();
	const paneCopy = join(workspace.dir, "pane-copy.json");
	const agentChains = join(workspace.agentDirs[0], "chains.json");

	writeFileSync(agentChains, `${JSON.stringify({ pm: [{ model: "codex-a/sol", thinking: "high" }] }, null, 2)}\n`);

	const run = runConfig(workspace, ["set"], setInput({ "moveAt.codex-a": 77 }), paneCopy);

	assert.equal(run.status, 0, run.stdout);
	assert.ok(!existsSync(paneCopy), "the pane copy named by PI_CHAINS_FILE was created");

	const written: unknown = JSON.parse(readFileSync(agentChains, "utf8"));

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.accounts, { "codex-a": 77 });
	assert.deepEqual(written.pm, [{ model: "codex-a/sol", thinking: "high" }]);
});

test("set refuses a seat group when a seat account does not serve the model", () => {
	const workspace = makeWorkspace();

	expectRefusal(
		workspace,
		{ "chain.work": [{ model: "codex-a/terra", thinking: "high", seats: ["codex-a", "codex-b"], fast: false }] },
		"chain.work",
	);
});

test("set refuses fast on a seat group when a seat's model has no service tier", () => {
	const workspace = makeWorkspace();

	writeSharedSeatProviders(workspace);

	expectRefusal(
		workspace,
		{ "chain.work": [{ model: "p/m", thinking: "high", seats: ["s1", "s2"], fast: true }] },
		"chain.work",
	);
});

test("set accepts a seat group when every seat serves the model", () => {
	const workspace = makeWorkspace();

	writeSharedSeatProviders(workspace);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.work": [{ model: "p/m", thinking: "high", seats: ["s1", "s2"], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.work, [{ model: "m", thinking: "high", seats: ["s1", "s2"] }]);

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "s1/m", thinking: "high", seats: ["s1", "s2"], fast: false },
	]);
});

test("set accepts fast on a seat group when every seat's model takes a service tier", () => {
	const workspace = makeWorkspace();

	writeSharedSeatProviders(workspace);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.work": [{ model: "p/m", thinking: "high", seats: ["p", "s1"], fast: true }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.work, [{ model: "m", thinking: "high", seats: ["p", "s1"], fast: true }]);
});

test("set refuses a seat group whose bare model carries a slash, since no pane can run it as a seat group", () => {
	const workspace = makeWorkspace();

	writeSlashModelProviders(workspace);

	expectRefusal(
		workspace,
		{ "chain.work": [{ model: "ora/openai/gpt-x", thinking: "high", seats: ["ora", "orb"], fast: false }] },
		"chain.work",
	);
});

test("set accepts a plain entry whose model id carries a slash", () => {
	const workspace = makeWorkspace();

	writeSlashModelProviders(workspace);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.work": [{ model: "ora/openai/gpt-x", thinking: "high", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.work, [{ model: "ora/openai/gpt-x", thinking: "high" }]);
});

test("get does not offer a stored seat group with a slash in its bare model as a model choice", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "openai/gpt-x", thinking: "high", seats: ["ora", "orb"] }] }, null, 2)}\n`,
	);

	const document = getDocument(workspace);
	const modelField = fieldOf(document, "chain.pm").entryFields?.find((entryField) => entryField.id === "model");

	assert.ok(
		!modelField?.choices?.some((choice) => choice.id === "openai/gpt-x" || choice.id === "ora/openai/gpt-x" || choice.id === "orb/openai/gpt-x"),
		"get offers the unrunnable seat group as a model choice",
	);
});

test("set sending every move-at percent back as get showed it writes no default as an explicit value", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);
	const values: JsonObject = {};

	for (const field of document.fields) {
		if (field.id.startsWith("moveAt.")) {
			const percent = field.value;

			assert.ok(typeof percent === "number", `${field.id} shows no percent in get`);
			values[field.id] = percent;
		}
	}

	const run = runConfig(workspace, ["set"], setInput(values));

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.accounts, { "codex-a": 98 });
});

test("set accepts a stored fast switch on a model only the Chains file names, sent back as get showed it", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ext-bridge/opus-1", thinking: "high", fast: true }] }, null, 2)}\n`,
	);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.pm": [{ model: "ext-bridge/opus-1", thinking: "high", seats: [], fast: true }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.pm, [{ model: "ext-bridge/opus-1", thinking: "high", fast: true }]);
});

test("set refuses turning fast on for a model only the Chains file names when it was not already on", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ext-bridge/opus-1", thinking: "high" }] }, null, 2)}\n`,
	);

	expectRefusal(
		workspace,
		{ "chain.pm": [{ model: "ext-bridge/opus-1", thinking: "high", seats: [], fast: true }] },
		"chain.pm",
	);
});

test("a role named __proto__ is stored as a role and shown by get", () => {
	const workspace = makeWorkspace();

	const run = runConfig(
		workspace,
		["set"],
		setInput({
			roles: [{ name: "__proto__" }],
			"chain.__proto__": [{ model: "codex-a/sol", thinking: "high", seats: [], fast: false }],
		}),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.ok(Object.hasOwn(written, "__proto__"), "the written file has no __proto__ role");
	assert.deepEqual(written["__proto__"], [{ model: "codex-a/sol", thinking: "high" }]);

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "__proto__" }]);
});

test("get --project prints the project's effective Chains and no move-at fields", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", {
		pm: [{ model: "codex-a/terra", thinking: "low" }],
		work: [],
		scout: [{ model: "claude-bridge/opus-5-5", thinking: "low" }],
	});

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(document.fields.map((field) => field.id), ["roles", "chain.pm", "chain.scout"]);
	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "scout" }]);
	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "codex-a/terra", thinking: "low", seats: [], fast: false },
	]);
	assert.deepEqual(fieldOf(document, "chain.scout").value, [
		{ model: "claude-bridge/opus-5-5", thinking: "low", seats: [], fast: false },
	]);
});

test("get --project with no project file follows the Mac's Chains", () => {
	const workspace = makeWorkspace();

	const document = getProjectDocument(workspace, "local-clone");

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "work" }]);
	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true },
		{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
	]);
});

test("get --project with a folder name reads chains-projects/<folder>.json", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "local-clone", { work: [{ model: "codex-b/sol", thinking: "off" }] });

	const document = getProjectDocument(workspace, "local-clone");

	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-b/sol", thinking: "off", seats: [], fast: false },
	]);
	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false },
	]);
});

test("set --project writes only the roles whose new value differs from the Mac's into the project file", () => {
	const workspace = makeWorkspace();
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({
			"chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }],
			"chain.work": [
				{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true },
				{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
			],
		}),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.deepEqual(readProjectFile(workspace, "example/app"), {
		pm: [{ model: "codex-a/terra", thinking: "low" }],
	});

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(document.fields.map((field) => field.id), ["roles", "chain.pm", "chain.work"]);
	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "codex-a/terra", thinking: "low", seats: [], fast: false },
	]);
});

test("set --project drops a role set back to the Mac's value, and deletes a project file left with no roles", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", {
		pm: [{ model: "codex-a/terra", thinking: "low" }],
		work: [{ model: "codex-b/sol", thinking: "high" }],
	});

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({
			"chain.pm": [{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false }],
			"chain.work": [
				{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true },
				{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
			],
		}),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readProjectFile(workspace, "example/app"), undefined);
	assert.ok(!existsSync(projectFileFor(workspace, "example/app")));
});

test("removing a Mac role in project scope writes an empty list for it", () => {
	const workspace = makeWorkspace();

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput({ roles: [{ name: "pm" }] }));

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), { work: [] });
	assert.deepEqual(fieldOf(asRecord<GetDocument>(run.stdout), "roles").value, [{ name: "pm" }]);
});

test("adding a role in project scope writes the new role into the project file", () => {
	const workspace = makeWorkspace();

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({
			roles: [{ name: "pm" }, { name: "work" }, { name: "scout" }],
			"chain.scout": [{ model: "codex-a/sol", thinking: "low", seats: [], fast: false }],
		}),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), {
		scout: [{ model: "codex-a/sol", thinking: "low" }],
	});
});

test("removing a project-only role in project scope drops it with no marker", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { scout: [{ model: "codex-a/sol", thinking: "low" }] });

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput({ roles: [{ name: "pm" }, { name: "work" }] }));

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), undefined);
});

test("a project's unchanged roles follow a later change to the Mac's Chains", () => {
	const workspace = makeWorkspace();

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ ...initialChains, work: [{ model: "codex-b/sol", thinking: "medium" }] }, null, 2)}\n`,
	);

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "codex-a/terra", thinking: "low", seats: [], fast: false },
	]);
	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-b/sol", thinking: "medium", seats: [], fast: false },
	]);
});

test("a bad model in project scope is refused by its chain field and leaves both files unchanged", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const macBefore = readFileSync(workspace.chainsFile, "utf8");
	const projectBefore = readFileSync(projectFileFor(workspace, "example/app"), "utf8");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.pm": [{ model: "only-a/exclusive", thinking: "high", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 1, run.stdout);

	const refusal = asRecord<RefusalDocument>(run.stdout);

	assert.equal(refusal.error.field, "chain.pm");
	assert.ok(refusal.error.text.endsWith("."), refusal.error.text);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readFileSync(projectFileFor(workspace, "example/app"), "utf8"), projectBefore);
});

test("a moveAt value in project scope is refused by its field and leaves both files unchanged", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const macBefore = readFileSync(workspace.chainsFile, "utf8");
	const projectBefore = readFileSync(projectFileFor(workspace, "example/app"), "utf8");
	const run = runProjectConfig(workspace, ["set"], "example/app", setInput({ "moveAt.codex-a": 50 }));

	assert.equal(run.status, 1, run.stdout);
	assert.equal(asRecord<RefusalDocument>(run.stdout).error.field, "moveAt.codex-a");
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readFileSync(projectFileFor(workspace, "example/app"), "utf8"), projectBefore);
});

test("get --project refuses a name that would leave the chains-projects folder", () => {
	const workspace = makeWorkspace();

	for (const name of ["../evil", "example/app/extra", "/abs/path", "example/../evil", ""]) {
		const run = runProjectConfig(workspace, ["get"], name);

		assert.equal(run.status, 1, `${name}: ${run.stdout}`);

		const refusal = asRecord<RefusalDocument>(run.stdout);

		assert.equal(refusal.schema, "bar-config/1");
		assert.equal(refusal.error.field, null);
		assert.ok(refusal.error.text.endsWith("."), refusal.error.text);
		assertNoSecret(run.stdout);
	}

	assert.ok(!existsSync(join(workspace.dir, "evil.json")));
	assert.ok(!existsSync(join(workspace.dir, "chains-projects", "evil.json")));
});

test("set --project beside a linked Mac Chains file writes beside the file the link points at", () => {
	const workspace = makeWorkspace();
	const sharedDir = join(workspace.dir, "shared");
	const sharedFile = join(sharedDir, "shared-chains.json");

	mkdirSync(sharedDir, { recursive: true });
	writeFileSync(sharedFile, readFileSync(workspace.chainsFile, "utf8"));
	rmSync(workspace.chainsFile);
	symlinkSync(sharedFile, workspace.chainsFile);

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const besideShared: unknown = JSON.parse(readFileSync(join(sharedDir, "chains-projects", "example", "app.json"), "utf8"));

	assert.ok(isJsonObject(besideShared));
	assert.deepEqual(besideShared.pm, [{ model: "codex-a/terra", thinking: "low" }]);
	assert.ok(!existsSync(join(workspace.dir, "chains-projects")));
});

test("get --project offers a model only the project file names, and set --project accepts it back", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { scout: [{ model: "ext-bridge/opus-1", thinking: "high" }] });

	const document = getProjectDocument(workspace, "example/app");
	const modelField = fieldOf(document, "chain.scout").entryFields?.find((entryField) => entryField.id === "model");

	assert.ok(modelField?.choices?.some((choice) => choice.id === "ext-bridge/opus-1"), "ext-bridge/opus-1 is not offered");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.scout": [{ model: "ext-bridge/opus-1", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), {
		scout: [{ model: "ext-bridge/opus-1", thinking: "low" }],
	});
});

test("a malformed project file is refused in project scope and leaves both files unchanged", () => {
	const workspace = makeWorkspace();
	const projectPath = projectFileFor(workspace, "example/app");

	mkdirSync(join(projectPath, ".."), { recursive: true });
	writeFileSync(projectPath, "not json\n");

	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const get = runProjectConfig(workspace, ["get"], "example/app");

	assert.equal(get.status, 1, get.stdout);
	assert.equal(asRecord<RefusalDocument>(get.stdout).error.field, null);

	const set = runProjectConfig(workspace, ["set"], "example/app", setInput({ "chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }] }));

	assert.equal(set.status, 1, set.stdout);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readFileSync(projectPath, "utf8"), "not json\n");
});

test("set --project prints the same document as the next get --project", () => {
	const workspace = makeWorkspace();

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({
			roles: [{ name: "pm" }, { name: "scout" }],
			"chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }],
			"chain.scout": [{ model: "codex-a/sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true }],
		}),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(asRecord(run.stdout), getProjectDocument(workspace, "example/app"));
});

test("set --project sends a role back to the Mac's value without writing it when the Mac stored it with fast false", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			accounts: { "codex-a": 98 },
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high", fast: false }],
			work: initialChains.work,
		}, null, 2)}\n`,
	);
	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.pm": [{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readProjectFile(workspace, "example/app"), undefined);

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			accounts: { "codex-a": 98 },
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "low", fast: false }],
			work: initialChains.work,
		}, null, 2)}\n`,
	);
	assert.deepEqual(fieldOf(getProjectDocument(workspace, "example/app"), "chain.pm").value, [
		{ model: "claude-bridge/opus-5-5", thinking: "low", seats: [], fast: false },
	]);
});

test("set --project refuses a reorder of the roles and leaves both files unchanged", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const macBefore = readFileSync(workspace.chainsFile, "utf8");
	const projectBefore = readFileSync(projectFileFor(workspace, "example/app"), "utf8");
	const run = runProjectConfig(workspace, ["set"], "example/app", setInput({ roles: [{ name: "work" }, { name: "pm" }] }));

	assert.equal(run.status, 1, run.stdout);

	const refusal = asRecord<RefusalDocument>(run.stdout);

	assert.equal(refusal.error.field, "roles");
	assert.ok(refusal.error.text.endsWith("."), refusal.error.text);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readFileSync(projectFileFor(workspace, "example/app"), "utf8"), projectBefore);
});

test("set --project refuses a role kept with an empty chain and leaves both files unchanged", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const macBefore = readFileSync(workspace.chainsFile, "utf8");
	const projectBefore = readFileSync(projectFileFor(workspace, "example/app"), "utf8");

	const emptied = runProjectConfig(workspace, ["set"], "example/app", setInput({ "chain.work": [] }));

	assert.equal(emptied.status, 1, emptied.stdout);
	assert.equal(asRecord<RefusalDocument>(emptied.stdout).error.field, "chain.work");

	const addedEmpty = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ roles: [{ name: "pm" }, { name: "work" }, { name: "scout" }], "chain.scout": [] }),
	);

	assert.equal(addedEmpty.status, 1, addedEmpty.stdout);
	assert.equal(asRecord<RefusalDocument>(addedEmpty.stdout).error.field, "chain.scout");

	const addedBare = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ roles: [{ name: "pm" }, { name: "work" }, { name: "scout" }] }),
	);

	assert.equal(addedBare.status, 1, addedBare.stdout);
	assert.equal(asRecord<RefusalDocument>(addedBare.stdout).error.field, "chain.scout");
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readFileSync(projectFileFor(workspace, "example/app"), "utf8"), projectBefore);
});

test("get --project drops a role whose project value is not a chain, as a session does, instead of showing the Mac's role", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: "garbage", work: [{ model: "codex-b/sol", thinking: "off" }] });

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(document.fields.map((field) => field.id), ["roles", "chain.work"]);
	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "work" }]);
});

test("get --project drops a role with a malformed entry in its project chain, as a session does", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", { pm: [{ model: 42, thinking: "high" }], work: [{ model: "codex-b/sol", thinking: "off" }] });

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "work" }]);
});

test("get offers a model that appears only in every folder's registered-model list", () => {
	const workspace = makeWorkspace();

	writeRegisteredListsForEveryFolder(workspace);

	const document = getDocument(workspace);

	assert.ok(modelChoicesOf(document, "pm").includes("claude-bridge/claude-sonnet-5-5"), "claude-bridge/claude-sonnet-5-5 is not offered");
});

test("get does not offer a model the Chains file names that no registered-model list holds, once every folder has a list, though it still shows the stored value", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ghost-provider/typo-model", thinking: "high" }] }, null, 2)}\n`,
	);
	writeRegisteredListsForEveryFolder(workspace);

	const document = getDocument(workspace);

	assert.ok(!modelChoicesOf(document, "pm").includes("ghost-provider/typo-model"), "ghost-provider/typo-model is offered");
	assert.deepEqual(fieldOf(document, "chain.pm").value, [
		{ model: "ghost-provider/typo-model", thinking: "high", seats: [], fast: false },
	]);
});

test("set accepts a model that appears only in every folder's registered-model list", () => {
	const workspace = makeWorkspace();

	writeRegisteredListsForEveryFolder(workspace);

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.pm": [{ model: "claude-bridge/claude-sonnet-5-5", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.pm, [{ model: "claude-bridge/claude-sonnet-5-5", thinking: "low" }]);
});

test("get falls back to the folder files and the Chains file's own models when a folder has no registered-model list yet", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ accounts: {}, pm: [{ model: "ext-bridge/opus-1", thinking: "high" }] }, null, 2)}\n`,
	);
	writeRegisteredList(workspace.agentDirs[0], [
		{ provider: "claude-bridge", id: "claude-sonnet-5-5", api: "claude-bridge" },
		{ provider: "codex-a", id: "sol", api: "openai-codex-responses" },
	]);

	const document = getDocument(workspace);

	const choices = modelChoicesOf(document, "pm");

	assert.ok(choices.includes("ext-bridge/opus-1"), "ext-bridge/opus-1 is not offered though one folder has no list");
	assert.ok(choices.includes("codex-a/sol"), "codex-a/sol is not offered");
});

test("set --project accepts an empty role it inherits unchanged from the Mac, sent straight back from get", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }], review: [] }, null, 2)}\n`,
	);
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const document = getProjectDocument(workspace, "example/app");
	const values = documentValues(document);

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput(values));

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readProjectFile(workspace, "example/app"), undefined);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
});

test("set --project accepts an empty role it inherits unchanged from the Mac when adding a role", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({ pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }], review: [] }, null, 2)}\n`,
	);
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const addingARole = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({
			roles: [{ name: "pm" }, { name: "review" }, { name: "scout" }],
			"chain.review": [],
			"chain.scout": [{ model: "codex-a/sol", thinking: "high", seats: [], fast: false }],
		}),
	);

	assert.equal(addingARole.status, 0, addingARole.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), { scout: [{ model: "codex-a/sol", thinking: "high" }] });
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
});

test("with no registered-model list, get offers no model of a provider with no account and set refuses one, while a provider with an account is offered", () => {
	const workspace = makeWorkspace();
	const document = getDocument(workspace);

	assert.ok(!modelChoicesOf(document, "pm").includes("deepseek/deepseek-v4"), "deepseek/deepseek-v4 is offered though no folder has a deepseek account");
	assert.ok(modelChoicesOf(document, "pm").includes("codex-a/sol"), "codex-a/sol is not offered though codex-a has an account");
	assertNoSecret(JSON.stringify(document));

	expectRefusal(
		workspace,
		{ "chain.pm": [{ model: "deepseek/deepseek-v4", thinking: "high", seats: [], fast: false }] },
		"chain.pm",
	);
});

test("an entry with no thinking level is refused naming no thinking level and its chain field, leaving the file unchanged", () => {
	const workspace = makeWorkspace();
	const before = readFileSync(workspace.chainsFile, "utf8");
	const run = runConfig(workspace, ["set"], setInput({ "chain.pm": [{ model: "claude-bridge/opus-5-5", seats: [], fast: false }] }));

	assert.equal(run.status, 1, run.stdout);

	const refusal = asRecord<RefusalDocument>(run.stdout);

	assert.equal(refusal.error.field, "chain.pm");
	assert.ok(refusal.error.text.includes("names no thinking level"), refusal.error.text);
	assert.ok(refusal.error.text.includes("chain.pm"), refusal.error.text);
	assert.ok(!refusal.error.text.includes("undefined"), refusal.error.text);
	assert.equal(run.fileText, before);
});

test("set --project still refuses an empty chain on a role the Mac fills, naming its chain field", () => {
	const workspace = makeWorkspace();
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput({ "chain.pm": [] }));

	assert.equal(run.status, 1, run.stdout);
	assert.equal(asRecord<RefusalDocument>(run.stdout).error.field, "chain.pm");
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.equal(readProjectFile(workspace, "example/app"), undefined);
});

test("sending a get --project document straight back as set --project leaves the project file's roles as they were", () => {
	const workspace = makeWorkspace();

	writeProjectFile(workspace, "example/app", {
		pm: [{ model: "codex-a/terra", thinking: "low" }],
		work: [],
		scout: [{ model: "sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true }],
	});

	const document = getProjectDocument(workspace, "example/app");
	const values = documentValues(document);

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput(values));

	assert.equal(run.status, 0, run.stdout);
	assert.deepEqual(readProjectFile(workspace, "example/app"), {
		pm: [{ model: "codex-a/terra", thinking: "low" }],
		work: [],
		scout: [{ model: "sol", thinking: "high", seats: ["codex-a", "codex-b"], fast: true }],
	});
});

test("set --project sent straight back from get --project creates no project file for a Mac role holding a skipped entry", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
			work: [
				{ model: "codex-a/sol", thinking: "turbo" },
				{ model: "terra", thinking: "high", seats: ["codex-a"] },
			],
		}, null, 2)}\n`,
	);
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-a/terra", thinking: "high", seats: [], fast: false },
	]);

	const values = documentValues(document);

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput(values));

	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.equal(run.stderr.split('entry 1 of "work" is skipped').length - 1, 1, run.stderr);
	assert.equal(readProjectFile(workspace, "example/app"), undefined);
	assert.ok(!existsSync(projectFileFor(workspace, "example/app")));
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
});

test("set --project sent straight back from get --project leaves an existing project file unchanged when the Mac holds a role with a skipped entry", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
			work: [
				{ model: "codex-a/sol", thinking: "turbo" },
				{ model: "terra", thinking: "high", seats: ["codex-a"] },
			],
		}, null, 2)}\n`,
	);
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	writeProjectFile(workspace, "example/app", { pm: [{ model: "codex-a/terra", thinking: "low" }] });

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(fieldOf(document, "chain.work").value, [
		{ model: "codex-a/terra", thinking: "high", seats: [], fast: false },
	]);

	const values = documentValues(document);

	const run = runProjectConfig(workspace, ["set"], "example/app", setInput(values));

	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.deepEqual(readProjectFile(workspace, "example/app"), { pm: [{ model: "codex-a/terra", thinking: "low" }] });
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
});

test("set --project changing another role writes no project entry for a Mac role holding a skipped entry", () => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify({
			pm: [{ model: "claude-bridge/opus-5-5", thinking: "high" }],
			work: [
				{ model: "codex-a/sol", thinking: "turbo" },
				{ model: "terra", thinking: "high", seats: ["codex-a"] },
			],
		}, null, 2)}\n`,
	);
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.pm": [{ model: "codex-a/terra", thinking: "low", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.deepEqual(readProjectFile(workspace, "example/app"), { pm: [{ model: "codex-a/terra", thinking: "low" }] });
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
});

/** A workspace whose Mac Chains file names a watchdog role beside pm and work. */
const makeWatchdogWorkspace = (): Workspace => {
	const workspace = makeWorkspace();

	writeFileSync(
		workspace.chainsFile,
		`${JSON.stringify(
			{
				...initialChains,
				watchdog: [
					{ model: "codex-a/terra", thinking: "max" },
					{ model: "claude-bridge/opus-5-5", thinking: "high" },
				],
			},
			null,
			2,
		)}\n`,
	);

	return workspace;
};

test("get for a Mac Chains file naming a watchdog role lists watchdog and carries its entries", () => {
	const workspace = makeWatchdogWorkspace();

	const document = getDocument(workspace);

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "work" }, { name: "watchdog" }]);
	assert.deepEqual(fieldOf(document, "chain.watchdog").value, [
		{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
		{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false },
	]);
});

test("sending a get document naming watchdog straight back as set writes the watchdog entries unchanged", () => {
	const workspace = makeWatchdogWorkspace();

	const document = getDocument(workspace);
	const values: JsonObject = {};

	for (const field of document.fields) {
		assert.ok(isJsonValue(field.value), `${field.id} shows a value that is not JSON`);
		values[field.id] = field.value;
	}

	const run = runConfig(workspace, ["set"], setInput(values));

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.watchdog, [
		{ model: "codex-a/terra", thinking: "max" },
		{ model: "claude-bridge/opus-5-5", thinking: "high" },
	]);
	assert.deepEqual(written.pm, initialChains.pm);
	assert.deepEqual(written.work, initialChains.work);
});

test("setting new entries for chain.watchdog writes the new entries for the watchdog role alone", () => {
	const workspace = makeWatchdogWorkspace();

	const run = runConfig(
		workspace,
		["set"],
		setInput({ "chain.watchdog": [{ model: "codex-a/sol", thinking: "max", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);

	const written: unknown = JSON.parse(run.fileText);

	assert.ok(isJsonObject(written));
	assert.deepEqual(written.watchdog, [{ model: "codex-a/sol", thinking: "max" }]);
	assert.deepEqual(written.pm, initialChains.pm);
	assert.deepEqual(written.work, initialChains.work);
});

test("get --project shows the Mac's watchdog role until a project file says otherwise", () => {
	const workspace = makeWatchdogWorkspace();

	const document = getProjectDocument(workspace, "example/app");

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "work" }, { name: "watchdog" }]);
	assert.deepEqual(fieldOf(document, "chain.watchdog").value, [
		{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
		{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false },
	]);
});

test("set --project overrides the watchdog role for one project in place of the Mac's entries", () => {
	const workspace = makeWatchdogWorkspace();
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ "chain.watchdog": [{ model: "claude-bridge/opus-5-5", thinking: "max", seats: [], fast: false }] }),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.deepEqual(readProjectFile(workspace, "example/app"), {
		watchdog: [{ model: "claude-bridge/opus-5-5", thinking: "max" }],
	});
	assert.deepEqual(fieldOf(getProjectDocument(workspace, "example/app"), "chain.watchdog").value, [
		{ model: "claude-bridge/opus-5-5", thinking: "max", seats: [], fast: false },
	]);
	assert.deepEqual(fieldOf(getDocument(workspace), "chain.watchdog").value, [
		{ model: "codex-a/terra", thinking: "max", seats: [], fast: false },
		{ model: "claude-bridge/opus-5-5", thinking: "high", seats: [], fast: false },
	]);
});

test("set --project removes the watchdog role for one project", () => {
	const workspace = makeWatchdogWorkspace();
	const macBefore = readFileSync(workspace.chainsFile, "utf8");

	const run = runProjectConfig(
		workspace,
		["set"],
		"example/app",
		setInput({ roles: [{ name: "pm" }, { name: "work" }] }),
	);

	assert.equal(run.status, 0, run.stdout);
	assert.equal(readFileSync(workspace.chainsFile, "utf8"), macBefore);
	assert.deepEqual(readProjectFile(workspace, "example/app"), { watchdog: [] });

	const document = asRecord<GetDocument>(run.stdout);

	assert.deepEqual(fieldOf(document, "roles").value, [{ name: "pm" }, { name: "work" }]);
	assert.deepEqual(
		document.fields.map((field) => field.id),
		["roles", "chain.pm", "chain.work"],
	);
});
