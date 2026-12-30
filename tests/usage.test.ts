/**
 * pi-chains-usage, the usage reader's command, checked at its seam: run as a
 * subprocess with a temporary home folder, a stand-in provider service and a
 * stand-in `security` program (pi-chains-okq.24.3).
 *
 * The stand-in service stands in for Anthropic's and OpenCode Go's usage
 * addresses, which the command reaches only through the environment variables
 * below; the stand-in `security` program stands in for the login Keychain.
 * The clock is pinned through PI_CHAINS_USAGE_TEST_NOW_MS, so a test decides
 * how old the saved numbers are by choosing the time it runs the command at.
 * The credentials planted in the temporary home are secrets no output and no
 * saved file may ever hold.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { JsonObject } from "../lib/files.mjs";

const root = join(import.meta.dirname, "..");
const program = join(root, "bin", "pi-chains-usage.mjs");

const SECRET_PI_TOKEN = "SECRET-PI-TOKEN";
const SECRET_KEYCHAIN_TOKEN = "SECRET-KEYCHAIN-TOKEN";
const SECRET_BRIDGE_KEY = "SECRET-BRIDGE-KEY";
const SECRET_GO_KEY = "SECRET-GO-KEY";

/** The pinned "now" every test starts from: 2026-10-23 midday, as in the captured replies below. */
const T0 = Date.parse("2026-10-23T12:00:00.000Z");
const MINUTE = 60_000;

/** Whether a value is a plain JSON object. */
const isRecord = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The captured replies, kept as files in tests/fixtures/ as the shared design says:
 * claude-usage.json and opencode-go-usage.json are usage-bar's captures of 2026-10-23,
 * as they stand. claude-usage-null-reset.json is Anthropic's after-a-reset shape — a
 * five-hour window at 0% whose resets_at is null (the shape its usage readings show).
 */
/** One captured reply file as a JSON object. */
const readFixture = (name: string): JsonObject => {
	const parsed: unknown = JSON.parse(readFileSync(join(root, "tests", "fixtures", name), "utf8"));

	assert.ok(isRecord(parsed), `fixture ${name} is not a JSON object`);

	return parsed;
};

const claudeBody = readFixture("claude-usage.json");
const openCodeGoBody = readFixture("opencode-go-usage.json");
const claudeNullResetBody = readFixture("claude-usage-null-reset.json");

/** One request the stand-in service received, as far as these tests read it. */
type SeenRequest = { path: string; authorization: string | undefined };

/** One printed usage document, as far as these tests read it. */
type UsageDocument = {
	schema: string;
	checkedAt: string;
	logins: Array<{
		id: string;
		provider: string;
		piLogins: Array<string>;
		plan: string | null;
		accountName: string | null;
		watchWindowId: string;
		windows: Array<{ id: string; percentUsed: number; resetsAt: string | null; checkedAt: string }>;
		balance: unknown;
		check: { state: string; checkedAt?: string; reason?: string };
	}>;
};

/** Every temporary home and stand-in server now running, removed when its test ends. */
const liveDirs = new Set<string>();
const liveServers = new Set<Server>();

afterEach(async () => {
	for (const server of liveServers) {
		server.closeAllConnections();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}

	liveServers.clear();

	for (const dir of liveDirs) {
		rmSync(dir, { recursive: true, force: true });
	}

	liveDirs.clear();
});

/** Write one stand-in `security` program: it prints one Keychain item's credentials as JSON, as Claude Code stores them. */
const writeSecurityProgram = (dir: string, accessToken: string, expiresAt: number): string => {
	const path = join(dir, "security");

	writeFileSync(
		path,
		`#!/bin/sh\nprintf '%s' '${JSON.stringify({ claudeAiOauth: { accessToken, expiresAt, subscriptionType: "max" } })}'\n`,
	);
	chmodSync(path, 0o755);

	return path;
};

/** One temporary Mac: a home folder with pi's agent folder in it, and the state folder beside it. */
type Workspace = { dir: string; home: string; agentDir: string; stateDir: string; savedFile: string; historyFile: string; securityProgram: string };

/**
 * Make one temporary home: pi's auth.json holding every planted credential, its
 * models.json naming the OpenCode Go base URL, and its state folder path. The
 * pi Claude token expires an hour after T0 and the Keychain one a week after,
 * so at T0 pi's token is the unexpired one the reader must use.
 */
const makeWorkspace = (options?: { piTokenExpires?: number; keychainToken?: string; keychainExpires?: number }): Workspace => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-usage-"));

	liveDirs.add(dir);

	const home = join(dir, "home");
	const agentDir = join(home, ".pi", "agent");
	const stateDir = join(dir, "state", "pi-chains");

	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "auth.json"),
		JSON.stringify({
			anthropic: { type: "oauth", access: SECRET_PI_TOKEN, expires: options?.piTokenExpires ?? T0 + 3_600_000 },
			"claude-bridge": { type: "api_key", key: SECRET_BRIDGE_KEY },
			"opencode-go": { type: "api_key", key: SECRET_GO_KEY },
		}),
	);
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				"opencode-go": {
					baseUrl: "https://opencode.ai/inference/go/",
					api: "openai-completions",
					models: [{ id: "glm-test" }],
				},
			},
		}),
	);

	const securityProgram = writeSecurityProgram(
		dir,
		options?.keychainToken ?? SECRET_KEYCHAIN_TOKEN,
		options?.keychainExpires ?? T0 + 7 * 24 * 3_600_000,
	);

	return { dir, home, agentDir, stateDir, savedFile: join(stateDir, "usage.json"), historyFile: join(stateDir, "usage-history.jsonl"), securityProgram };
};

/** A reply function for one stand-in service: it answers, or delays, as the test says. */
type Reply = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/** Start one stand-in provider service on a local port, recording every request it receives. */
const startStandIn = async (reply: Reply): Promise<{ port: number; seen: Array<SeenRequest> }> => {
	const seen: Array<SeenRequest> = [];

	const server = createServer((request, response) => {
		seen.push({ path: request.url ?? "", authorization: request.headers.authorization });

		void reply(request, response);
	});

	liveServers.add(server);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});

	const address = server.address();

	assert.ok(address !== null && typeof address === "object");

	return { port: address.port, seen };
};

/** Answer with one JSON body and status, as the real services do. */
const sendJson = (response: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void => {
	response.writeHead(status, { "content-type": "application/json", ...headers });
	response.end(JSON.stringify(body));
};

/** The stand-in service that answers both providers well. */
const bothGood = (request: IncomingMessage, response: ServerResponse): void => {
	if (request.url === "/claude") {
		sendJson(response, 200, claudeBody);
	} else {
		sendJson(response, 200, openCodeGoBody);
	}
};

/** The environment one command run starts from: the temporary home, the stand-in addresses and the pinned clock. */
const runEnv = (workspace: Workspace, port: number, now: number): NodeJS.ProcessEnv => ({
	...process.env,
	// Plain times are written out literally in the first test, so the stand-in runs in UTC.
	TZ: "UTC",
	HOME: workspace.home,
	XDG_STATE_HOME: join(workspace.dir, "state"),
	PI_CODING_AGENT_DIR: workspace.agentDir,
	PI_CHAINS_CLAUDE_USAGE_URL: `http://127.0.0.1:${port}/claude`,
	PI_CHAINS_OPENCODE_GO_USAGE_URL: `http://127.0.0.1:${port}/opencode`,
	PI_CHAINS_SECURITY_PROGRAM: workspace.securityProgram,
	PI_CHAINS_USAGE_TEST_NOW_MS: String(now),
	PI_CHAINS_USAGE_TEST_TIMEOUT_MS: "1500",
});

/** Run the command without waiting for it, as a caller that asks at the same moment does. */
const spawnUsage = (
	workspace: Workspace,
	port: number,
	now: number,
	args: Array<string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> =>
	new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [program, ...args], { env: runEnv(workspace, port, now) });
		let stdout = "";
		let stderr = "";

		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);

		child.on("error", reject);
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stdout, stderr });
		});
	});

/** Run the command to completion and read what it printed. It must not block: the stand-in service lives in this process. */
const runUsage = spawnUsage;

/** Run one lock contender process to completion: it polls acquireFileLock until it wins or its polling time is up. */
const runContender = (script: string, lockPath: string, winnerDir: string): Promise<{ status: number | null; stderr: string }> =>
	new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [script, lockPath, winnerDir, "10000", "2600", "2500"], { stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";

		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);

		child.on("error", reject);
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stderr });
		});
	});

/** Whether a value is a usage document with every field these tests read. */
const isUsageDocument = (value: unknown): value is UsageDocument =>
	isRecord(value) &&
	typeof value.schema === "string" &&
	typeof value.checkedAt === "string" &&
	Array.isArray(value.logins) &&
	value.logins.every(
		(login) =>
			isRecord(login) &&
			typeof login.id === "string" &&
			typeof login.provider === "string" &&
			Array.isArray(login.piLogins) &&
			login.piLogins.every((name) => typeof name === "string") &&
			(login.plan === null || typeof login.plan === "string") &&
			(login.accountName === null || typeof login.accountName === "string") &&
			typeof login.watchWindowId === "string" &&
			Array.isArray(login.windows) &&
			login.windows.every(
				(window) =>
					isRecord(window) &&
					typeof window.id === "string" &&
					typeof window.percentUsed === "number" &&
					(window.resetsAt === null || typeof window.resetsAt === "string") &&
					typeof window.checkedAt === "string",
			) &&
			isRecord(login.check) &&
			typeof login.check.state === "string" &&
			(login.check.checkedAt === undefined || typeof login.check.checkedAt === "string") &&
			(login.check.reason === undefined || typeof login.check.reason === "string"),
	);

/** Read a printed JSON document, failing the test when it is not one. */
const documentOf = (text: string): UsageDocument => {
	const document: unknown = JSON.parse(text);

	assert.ok(isUsageDocument(document), `expected a usage document, got: ${text}`);

	return document;
};

/** The window ids in a printed document's first login, in the order they stand. */
const windowIdsOf = (text: string): Array<string> => documentOf(text).logins[0].windows.map((window) => window.id);

/** One row of the README query's answer, as these tests read it. */
type QueryRow = { loginId: string; windowId: string; percentUsed: number };

/**
 * Run one SQL query in DuckDB where DuckDB can be found on this Mac: the `duckdb` program
 * when it stands on PATH, else DuckDB's Python binding through `uv run --with duckdb`
 * (the way this Mac gets DuckDB, there being no `duckdb` program on its PATH). Returns the
 * query's rows, a failure when DuckDB ran the query and rejected it, or undefined when no
 * DuckDB could be found at all — the caller then skips visibly instead of passing silently.
 */
const duckDbQueryRowsOf = (sql: string): { rows: Array<QueryRow> } | { problem: string } | undefined => {
	const cli = spawnSync("duckdb", ["-json", "-c", sql], { encoding: "utf8" });

	if (!cli.error) {
		if (cli.status !== 0) {
			return { problem: cli.stderr };
		}

		const parsed: unknown = JSON.parse(cli.stdout);

		assert.ok(Array.isArray(parsed));

		return {
			rows: parsed.map((row) => {
				assert.ok(isRecord(row));

				return { loginId: String(row.loginId), windowId: String(row.windowId), percentUsed: Number(row.percentUsed) };
			}),
		};
	}

	// The Python binding reports a rejected query with this marker and exit 3, so a broken
	// query fails the test rather than hiding behind `uv` not running at all.
	const script = [
		"import duckdb, json, sys",
		"try:",
		"    rows = duckdb.connect().execute(sys.argv[1]).fetchall()",
		"except Exception as error:",
		"    print(f'DUCKDB_ERROR {error}', file=sys.stderr)",
		"    raise SystemExit(3)",
		"print(json.dumps(rows, default=str))",
	].join("\n");

	const viaUv = spawnSync("uv", ["run", "--with", "duckdb", "python3", "-c", script, sql], { encoding: "utf8", timeout: 180_000 });

	if (viaUv.error || viaUv.status === null) {
		return undefined;
	}

	if (viaUv.status !== 0) {
		return viaUv.stderr.includes("DUCKDB_ERROR") ? { problem: viaUv.stderr } : undefined;
	}

	const parsed: unknown = JSON.parse(viaUv.stdout);

	assert.ok(Array.isArray(parsed));

	return {
		rows: parsed.map((row) => {
			assert.ok(Array.isArray(row));

			return { loginId: String(row[1]), windowId: String(row[2]), percentUsed: Number(row[3]) };
		}),
	};
};

/** One line of the usage history file, as these tests read it: one changed window reading. */
type HistoryLine = {
	checkedAt: string;
	loginId: string;
	piLogins: Array<string>;
	plan: string | null;
	windowId: string;
	percentUsed: number;
	resetsAt: string | null;
	source: string;
	previousPercentLastSeenAt: string | null;
};

/** Whether a parsed history line holds every field these tests read, with its types. */
const isHistoryLine = (value: unknown): value is HistoryLine =>
	isRecord(value) &&
	typeof value.checkedAt === "string" &&
	typeof value.loginId === "string" &&
	Array.isArray(value.piLogins) &&
	value.piLogins.every((name) => typeof name === "string") &&
	(value.plan === null || typeof value.plan === "string") &&
	typeof value.windowId === "string" &&
	typeof value.percentUsed === "number" &&
	(value.resetsAt === null || typeof value.resetsAt === "string") &&
	typeof value.source === "string" &&
	(value.previousPercentLastSeenAt === null || typeof value.previousPercentLastSeenAt === "string");

/** The history file's text, or an empty string when no line was ever written to it. */
const historyTextOf = (workspace: Workspace): string => (existsSync(workspace.historyFile) ? readFileSync(workspace.historyFile, "utf8") : "");

/** The history file's lines read as history lines, one per changed reading. */
const historyLinesOf = (workspace: Workspace): Array<HistoryLine> =>
	historyTextOf(workspace)
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => {
			const parsed: unknown = JSON.parse(line);

			assert.ok(isHistoryLine(parsed), `expected a history line, got: ${line}`);

			return parsed;
		});

/** Claude's captured reply with its five-hour percent, and a shift of its reset time in milliseconds, set. */
const claudeReplyOf = (fiveHourPercent: number, resetShiftMs = 0): JsonObject => {
	const body = structuredClone(claudeBody);

	assert.ok(isRecord(body.five_hour));
	body.five_hour.utilization = fiveHourPercent;

	if (resetShiftMs !== 0) {
		assert.equal(typeof body.five_hour.resets_at, "string");
		body.five_hour.resets_at = new Date(Date.parse(String(body.five_hour.resets_at)) + resetShiftMs).toISOString();
	}

	return body;
};

/** OpenCode Go's captured reply with its rolling percent and reset time set. */
const openCodeGoReplyOf = (rollingPercent: number, rollingResetsAt: string): JsonObject => {
	const body = structuredClone(openCodeGoBody);

	assert.ok(isRecord(body.usage) && isRecord(body.usage.rolling));
	body.usage.rolling.percent = rollingPercent;
	body.usage.rolling.resetsAt = rollingResetsAt;

	return body;
};

/** Whether a printed time is within a few seconds of the pinned time it belongs to (the real seconds the check took may pass). */
const nearTime = (iso: string, ms: number): boolean => Math.abs(Date.parse(iso) - ms) < 5000;

/** How many requests the stand-in service received at one path. */
const requestsAt = (seen: Array<SeenRequest>, path: string): number => seen.filter((request) => request.path === path).length;

/** Wait until a condition holds, polling as a caller that chose to wait does; fail the test when it never does. */
const waitFor = async (condition: () => boolean | Promise<boolean>, description: string): Promise<void> => {
	const deadline = Date.now() + 15_000;

	while (!(await condition())) {
		if (Date.now() > deadline) {
			assert.fail(`timed out waiting for ${description}`);
		}

		await new Promise((resolve) => {
			setTimeout(resolve, 50);
		});
	}
};

/** Whether any planted credential appears in a text. */
const holdsNoSecret = (text: string): boolean =>
	![SECRET_PI_TOKEN, SECRET_KEYCHAIN_TOKEN, SECRET_BRIDGE_KEY, SECRET_GO_KEY].some((secret) => text.includes(secret));

test("the command prints both logins in plain words and as the documented JSON schema", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	const plain = await runUsage(workspace, port, T0, []);

	assert.equal(plain.status, 0, plain.stderr);
	assert.match(plain.stdout, /Claude \(anthropic, claude-bridge\)/);
	// Written out under TZ=UTC: within a day the time alone, further away its weekday,
	// further than a week its date -- a weekly or monthly reset must not read as tonight's.
	assert.ok(plain.stdout.includes("five-hour: 61% used · resets 19:39"), plain.stdout);
	assert.ok(plain.stdout.includes("weekly: 28% used · resets Tue 05:59"), plain.stdout);
	assert.match(plain.stdout, /OpenCode Go \(opencode-go\)/);
	assert.ok(plain.stdout.includes("five-hour: 0% used · resets 19:55"), plain.stdout);
	assert.ok(plain.stdout.includes("weekly: 4% used · resets Mon 00:00"), plain.stdout);
	assert.ok(plain.stdout.includes("monthly: 72% used · resets 2 Nov 19:15"), plain.stdout);
	assert.ok(holdsNoSecret(plain.stdout), "the plain output holds a planted credential");

	const json = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(json.status, 0, json.stderr);

	const document = documentOf(json.stdout);

	assert.equal(document.schema, "pi-chains-usage/1");
	assert.equal(document.checkedAt, new Date(T0).toISOString());
	assert.deepEqual(
		document.logins.map((login) => login.id),
		["claude", "opencode-go"],
	);

	const [claude, openCodeGo] = document.logins;

	assert.equal(claude.provider, "claude");
	assert.deepEqual(claude.piLogins, ["anthropic", "claude-bridge"]);
	assert.equal(claude.plan, "max");
	assert.equal(claude.accountName, null);
	assert.equal(claude.watchWindowId, "five_hour");
	assert.equal(claude.balance, null);
	assert.deepEqual(
		claude.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 61, "2026-10-23T19:39:59.627Z"],
			["weekly", 28, "2026-10-27T05:59:59.627Z"],
		],
	);
	assert.ok(claude.windows.every((window) => nearTime(window.checkedAt, T0)), "a window's checked time is not the check's");
	assert.equal(claude.check.state, "good");
	assert.ok(claude.check.checkedAt !== undefined && nearTime(claude.check.checkedAt, T0));

	assert.equal(openCodeGo.provider, "opencode-go");
	assert.deepEqual(openCodeGo.piLogins, ["opencode-go"]);
	assert.equal(openCodeGo.plan, null);
	assert.equal(openCodeGo.watchWindowId, "five_hour");
	assert.deepEqual(
		openCodeGo.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 0, "2026-10-23T19:55:59.000Z"],
			["weekly", 4, "2026-10-26T00:00:00.000Z"],
			["monthly", 72, "2026-11-02T19:15:41.000Z"],
		],
	);

	// At T0 pi's Claude token is unexpired, so it is the one the service saw; OpenCode Go saw its own key.
	assert.equal(seen.find((request) => request.path === "/claude")?.authorization, `Bearer ${SECRET_PI_TOKEN}`);
	assert.equal(seen.find((request) => request.path === "/opencode")?.authorization, `Bearer ${SECRET_GO_KEY}`);
	assert.ok(holdsNoSecret(json.stdout), "the JSON output holds a planted credential");
});

test("the saved file is owner-only and holds no credential", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(existsSync(workspace.savedFile), "the saved file was written");
	assert.equal(statSync(workspace.savedFile).mode & 0o777, 0o600);
	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
});

test("an expired pi Claude token falls back to Claude Code's unexpired Keychain token", async () => {
	const workspace = makeWorkspace({ piTokenExpires: T0 - 1000 });
	const { port, seen } = await startStandIn(bothGood);

	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(seen.find((request) => request.path === "/claude")?.authorization, `Bearer ${SECRET_KEYCHAIN_TOKEN}`);
	assert.equal(documentOf(run.stdout).logins[0].check.state, "good");
});

test("Claude reports both pi login names when auth.json has no claude-bridge entry", async () => {
	// pi-claude-bridge needs no auth.json entry of its own: it registers its provider at
	// run time and signs in through Claude Code. Both names stand for the one
	// subscription, so both are reported -- and both answer to a name on the command
	// line -- whether or not auth.json holds an entry for each.
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);
	const authPath = join(workspace.agentDir, "auth.json");
	const parsedAuth: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsedAuth));
	delete parsedAuth["claude-bridge"];
	writeFileSync(authPath, JSON.stringify(parsedAuth));

	const run = await runUsage(workspace, port, T0, ["--json", "claude-bridge"]);

	assert.equal(run.status, 0, run.stderr);

	const claude = documentOf(run.stdout).logins[0];

	assert.equal(claude.id, "claude");
	assert.deepEqual(claude.piLogins, ["anthropic", "claude-bridge"]);
	assert.equal(claude.check.state, "good");
	assert.equal(seen.find((request) => request.path === "/claude")?.authorization, `Bearer ${SECRET_PI_TOKEN}`);
});

test("Claude is found from registered-models.json when neither name stands in auth.json", async () => {
	// A person signed in only through the bridge (or Claude Code) may have neither entry
	// in auth.json. The bridge's provider stands in the folder's registered-models.json
	// -- the list a pi session writes for the models available in that folder -- and
	// the Keychain token is then the one that serves the check.
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);
	const authPath = join(workspace.agentDir, "auth.json");
	const parsedAuth: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsedAuth));
	delete parsedAuth["anthropic"];
	delete parsedAuth["claude-bridge"];
	writeFileSync(authPath, JSON.stringify(parsedAuth));
	writeFileSync(join(workspace.agentDir, "registered-models.json"), JSON.stringify({ models: [{ provider: "claude-bridge", id: "claude-test", api: "claude-bridge" }] }));

	const run = await runUsage(workspace, port, T0, ["--json", "claude-bridge"]);

	assert.equal(run.status, 0, run.stderr);

	const claude = documentOf(run.stdout).logins[0];

	assert.equal(claude.id, "claude");
	assert.deepEqual(claude.piLogins, ["anthropic", "claude-bridge"]);
	assert.equal(claude.check.state, "good");
	assert.equal(seen.find((request) => request.path === "/claude")?.authorization, `Bearer ${SECRET_KEYCHAIN_TOKEN}`);
});

test("a hung Keychain program times out and the login is signed out", async () => {
	const workspace = makeWorkspace({ piTokenExpires: T0 - 1000 });

	// Replace the stand-in `security` with one that never answers: the reader's time limit must end it.
	writeFileSync(workspace.securityProgram, "#!/bin/sh\nsleep 30\n");
	chmodSync(workspace.securityProgram, 0o755);

	const { port } = await startStandIn(bothGood);

	const started = Date.now();
	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 20_000, "the hung program held the command");
	assert.equal(documentOf(run.stdout).logins[0].check.state, "signed-out");
	assert.equal(documentOf(run.stdout).logins[1].check.state, "good");
});

test("a login is checked only when its numbers are more than a minute old, or when asked to check now", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(requestsAt(seen, "/opencode"), 1);

	// Thirty seconds later the saved numbers stand: no new request.
	const fresh = await runUsage(workspace, port, T0 + 30_000, ["--json"]);

	assert.equal(fresh.status, 0, fresh.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.ok(nearTime(documentOf(fresh.stdout).logins[0].windows[0].checkedAt, T0));

	// Asked to check now, the login is checked although its numbers are thirty seconds old.
	assert.equal((await runUsage(workspace, port, T0 + 30_000, ["--json", "--refresh"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 2);

	// Ninety seconds after that check the numbers are more than a minute old again.
	assert.equal((await runUsage(workspace, port, T0 + 120_000, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 3);
});

test("twenty processes asking at once for stale numbers cause one check for each login", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(async (request, response) => {
		// Hold every answer briefly, so the other nineteen processes ask while the first check runs.
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});
		bothGood(request, response);
	});

	// Seed the saved numbers, then let them go stale and forget the seeding requests. Ninety
	// seconds on, not sixty-one: the seeding check is stamped when it answers, so a slow
	// first check must not leave its numbers short of a minute old at the asking time.
	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	seen.length = 0;

	const runs = await Promise.all(
		Array.from({ length: 20 }, () => spawnUsage(workspace, port, T0 + 90_000, ["--json"])),
	);

	for (const run of runs) {
		assert.equal(run.status, 0, run.stderr);
		assert.equal(documentOf(run.stdout).logins[0].windows[0].percentUsed, 61);
	}

	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(requestsAt(seen, "/opencode"), 1);
});

test("without waiting, the command prints the saved numbers at once and the check still happens", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(async (request, response) => {
		await new Promise((resolve) => {
			setTimeout(resolve, 800);
		});
		bothGood(request, response);
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	seen.length = 0;

	const started = Date.now();
	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "--no-wait"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 800, "the no-wait run waited for the check");
	// The numbers it printed are the saved ones from T0, not the check's.
	assert.ok(nearTime(documentOf(run.stdout).logins[0].windows[0].checkedAt, T0));

	await waitFor(() => requestsAt(seen, "/claude") === 1 && requestsAt(seen, "/opencode") === 1, "the background check to reach the service");
	await waitFor(async () => {
		const after = await runUsage(workspace, port, T0 + 90_000, ["--json"]);

		return nearTime(documentOf(after.stdout).logins[0].windows[0].checkedAt, T0 + 90_000);
	}, "the background check to save its numbers");
});

test("a failed check keeps the last good numbers with their own time and gives the reason", async () => {
	const workspace = makeWorkspace();
	let claudeFails = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude" && claudeFails) {
			sendJson(response, 500, { error: "boom" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);

	claudeFails = true;
	const run = await runUsage(workspace, port, T0 + 90_000, ["--json"]);

	assert.equal(run.status, 0, run.stderr);

	const [claude, openCodeGo] = documentOf(run.stdout).logins;

	assert.equal(claude.check.state, "failed");
	assert.match(claude.check.reason ?? "", /HTTP 500/);
	assert.ok(claude.check.checkedAt !== undefined && nearTime(claude.check.checkedAt, T0 + 90_000));
	// The windows are still the last good ones, with their own earlier time.
	assert.equal(claude.windows[0].percentUsed, 61);
	assert.ok(nearTime(claude.windows[0].checkedAt, T0));
	// The other login checked well.
	assert.equal(openCodeGo.check.state, "good");
	assert.ok(nearTime(openCodeGo.windows[0].checkedAt, T0 + 90_000));
});

test("with no unexpired Claude token the login is signed out and keeps its last good numbers", async () => {
	// Both tokens expire a minute after T0: the seeding check at T0 is good, every later one signed out.
	const workspace = makeWorkspace({ piTokenExpires: T0 + MINUTE, keychainExpires: T0 + MINUTE });
	const { port, seen } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	seen.length = 0;

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json"]);

	assert.equal(run.status, 0, run.stderr);

	const claude = documentOf(run.stdout).logins[0];

	assert.equal(claude.check.state, "signed-out");
	assert.match(claude.check.reason ?? "", /no unexpired Claude token/);
	assert.equal(claude.windows[0].percentUsed, 61);
	assert.equal(requestsAt(seen, "/claude"), 0, "a signed-out login makes no request");
});

test("a refused OpenCode Go key is reported signed out and keeps its last good numbers", async () => {
	const workspace = makeWorkspace();
	let refused = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/opencode" && refused) {
			sendJson(response, 401, { error: "unauthorized" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);

	refused = true;
	const run = await runUsage(workspace, port, T0 + 90_000, ["--json"]);
	const openCodeGo = documentOf(run.stdout).logins[1];

	assert.equal(openCodeGo.check.state, "signed-out");
	assert.match(openCodeGo.check.reason ?? "", /HTTP 401/);
	assert.equal(openCodeGo.windows[0].percentUsed, 0);
	assert.ok(nearTime(openCodeGo.windows[0].checkedAt, T0));
});

test("a too-many-requests reply is left alone for the time it names, even when asked to check now", async () => {
	const workspace = makeWorkspace();
	let limited = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude" && limited) {
			sendJson(response, 429, { error: "slow down" }, { "retry-after": "300" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);

	limited = true;
	const refusedRun = await runUsage(workspace, port, T0 + 90_000, ["--json"]);
	const refused = documentOf(refusedRun.stdout).logins[0];

	assert.equal(refused.check.state, "failed");
	assert.match(refused.check.reason ?? "", /too many requests/);
	assert.ok(nearTime(refused.windows[0].checkedAt, T0));
	assert.equal(requestsAt(seen, "/claude"), 2);

	// Two minutes later, asked to check now, the refused provider still gets no request.
	seen.length = 0;
	const earlyRun = await runUsage(workspace, port, T0 + 90_000 + 120_000, ["--json", "--refresh"]);

	assert.equal(earlyRun.status, 0, earlyRun.stderr);
	assert.equal(requestsAt(seen, "/claude"), 0);
	assert.equal(documentOf(earlyRun.stdout).logins[0].check.state, "failed");

	// After the five minutes it named, the next asker checks again, and gets through.
	limited = false;
	const laterRun = await runUsage(workspace, port, T0 + 90_000 + 330_000, ["--json"]);

	assert.equal(laterRun.status, 0, laterRun.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(laterRun.stdout).logins[0].check.state, "good");
});

test("a too-many-requests reply that names no wait is left alone for five minutes", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 429, { error: "slow down" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// One minute on, asked to check now: still inside the unnamed five minutes, so no request.
	const run = await runUsage(workspace, port, T0 + MINUTE + 1000, ["--json", "--refresh"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(run.stdout).logins[0].check.state, "failed");
});

test("names on the command line pick the logins asked for, by login id or pi login name", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	const byBridge = await runUsage(workspace, port, T0, ["--json", "claude-bridge"]);
	const claudeDocument = documentOf(byBridge.stdout);

	assert.deepEqual(
		claudeDocument.logins.map((login) => login.id),
		["claude"],
	);
	assert.equal(requestsAt(seen, "/opencode"), 0, "an unasked login was checked");

	const byProvider = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.deepEqual(
		documentOf(byProvider.stdout).logins.map((login) => login.id),
		["opencode-go"],
	);
});

test("an unknown login name is refused by name", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	const run = await runUsage(workspace, port, T0, ["--json", "no-such-login"]);

	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /no-such-login/);
});

test("a window whose reset the provider did not give is kept with its reset unknown", async () => {
	const workspace = makeWorkspace();
	const openCodeNullReset = structuredClone(openCodeGoBody);

	if (isRecord(openCodeNullReset.usage) && isRecord(openCodeNullReset.usage.rolling)) {
		openCodeNullReset.usage.rolling.resetsAt = null;
	}

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, claudeNullResetBody);
		} else {
			sendJson(response, 200, openCodeNullReset);
		}
	});

	const claudeRun = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(claudeRun.status, 0, claudeRun.stderr);
	const nullWindow = documentOf(claudeRun.stdout).logins[0].windows[0];

	assert.equal(nullWindow.id, "five_hour");
	assert.equal(nullWindow.percentUsed, 0);
	assert.equal(nullWindow.resetsAt, null);
	assert.ok(nearTime(nullWindow.checkedAt, T0));

	const plain = await runUsage(workspace, port, T0, ["claude", "opencode-go"]);

	assert.ok(plain.stdout.includes("five-hour: 0% used · resets not given"), plain.stdout);

	const goRun = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.equal(goRun.status, 0, goRun.stderr);
	assert.equal(documentOf(goRun.stdout).logins[0].windows[0].resetsAt, null);
});

test("a check lock left by a dead holder is taken over and the login checked", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	mkdirSync(workspace.stateDir, { recursive: true });

	for (const id of ["claude", "opencode-go"]) {
		const lock = join(workspace.stateDir, `${id}.check.lock`);

		mkdirSync(lock, { recursive: true });
		// The holder died a minute ago: the lock's age is past its stale age.
		utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
	}

	const started = Date.now();
	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 10_000, "the run waited on a dead holder's lock");
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(run.stdout).logins[0].check.state, "good");
});

test("a waiting run takes the check over when the holder's lock is released without a reading", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	mkdirSync(workspace.stateDir, { recursive: true });

	for (const id of ["claude", "opencode-go"]) {
		mkdirSync(join(workspace.stateDir, `${id}.check.lock`), { recursive: true });
	}

	const started = Date.now();
	const running = runUsage(workspace, port, T0, ["--json"]);

	// The holder ends without saving (it found another process had just checked):
	// its lock goes, and the waiter must notice and check itself, not hang.
	setTimeout(() => {
		for (const id of ["claude", "opencode-go"]) {
			rmSync(join(workspace.stateDir, `${id}.check.lock`), { recursive: true, force: true });
		}
	}, 600);

	const run = await running;

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 10_000, "the waiter did not take over when the lock was released");
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(run.stdout).logins[0].check.state, "good");
});

test("a too-many-requests reply naming a zero wait still parks the login for a minute", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 429, { error: "slow down" }, { "retry-after": "0" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// Thirty seconds on, asked even to check now: the named zero wait extends the
	// once-a-minute rule, it never shortens it, so still no request.
	const early = await runUsage(workspace, port, T0 + 30_000, ["--json", "--refresh"]);

	assert.equal(early.status, 0, early.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(early.stdout).logins[0].check.state, "failed");

	// After the minute, the next asker checks again. Ninety seconds on, not sixty-one: the
	// first check is stamped when it answers, so a slow one must not leave the login a
	// minute unparked at sixty-one.
	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 2);
});

test("a reply body that stalls is given up on at the time limit", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			// Headers and part of a body, then nothing: the limit must cover the body.
			response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
			response.write("{\"partial\"");
		} else {
			bothGood(request, response);
		}
	});

	const started = Date.now();
	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 10_000, "the stalled body held the command past its time limit");
	assert.equal(requestsAt(seen, "/claude"), 1);

	const claude = documentOf(run.stdout).logins[0];

	assert.equal(claude.check.state, "failed");
	assert.match(claude.check.reason ?? "", /did not answer in time/);
	assert.equal(documentOf(run.stdout).logins[1].check.state, "good");
});

test("a login file that is not valid JSON is refused by name", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	writeFileSync(join(workspace.agentDir, "auth.json"), "{not json");

	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /auth\.json/);
	assert.match(run.stderr, /not valid JSON/);
});

test("an OpenCode Go key given as an environment reference is resolved, never sent as the reference", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);
	const authPath = join(workspace.agentDir, "auth.json");
	const parsedAuth: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsedAuth));
	writeFileSync(authPath, JSON.stringify({ ...parsedAuth, "opencode-go": { type: "api_key", key: "${PI_CHAINS_TEST_GO_KEY}" } }));
	process.env.PI_CHAINS_TEST_GO_KEY = SECRET_GO_KEY;

	try {
		const run = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

		assert.equal(run.status, 0, run.stderr);
		assert.equal(seen.find((request) => request.path === "/opencode")?.authorization, `Bearer ${SECRET_GO_KEY}`);
		assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
	} finally {
		delete process.env.PI_CHAINS_TEST_GO_KEY;
	}
});

test("plain words name how old kept numbers are", async () => {
	const workspace = makeWorkspace();
	let claudeFails = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude" && claudeFails) {
			sendJson(response, 500, { error: "boom" });
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);

	// Three days on the check fails: the kept numbers say when they were checked (Fri,
	// three days before this run, both at midday UTC), not a bare time of day.
	claudeFails = true;
	const run = await runUsage(workspace, port, T0 + 3 * 24 * 3_600_000, ["claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(
		run.stdout.includes("showing numbers checked Fri 12:00; last check failed 12:00 — the provider answered HTTP 500"),
		run.stdout,
	);
});

test("a waiter that takes over a dead holder's lock counts its named wait from its own reply", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 429, { error: "slow down" }, { "retry-after": "60" });
		} else {
			bothGood(request, response);
		}
	});

	mkdirSync(workspace.stateDir, { recursive: true });

	for (const id of ["claude", "opencode-go"]) {
		const lock = join(workspace.stateDir, `${id}.check.lock`);

		mkdirSync(lock, { recursive: true });
		// A holder that died 20 seconds ago: this run waits about ten seconds, takes the
		// lock over as it goes stale, and only then asks. Its 429 names a minute's wait:
		// counted from its own reply (about T0+10s) the login is parked until about
		// T0+70s, counted from when the run began (the fault this guards) only until
		// T0+60s. The ten-second gap between the two moments is what the asks below use.
		utimesSync(lock, new Date(Date.now() - 20_000), new Date(Date.now() - 20_000));
	}

	const first = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(first.status, 0, first.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);

	const firstClaude = documentOf(first.stdout).logins[0];

	assert.equal(firstClaude.check.state, "failed");
	// The check is stamped when it ran -- after the takeover, well after the run began,
	// not at T0. A run-start stamp would be within a second of T0.
	assert.ok(firstClaude.check.checkedAt !== undefined && Date.parse(firstClaude.check.checkedAt) > T0 + 5000, firstClaude.check.checkedAt);

	// Sixty-five seconds after the run began: past T0+60s, where a run-start stamp (the
	// fault) would already let the login go, but still inside the named minute counted
	// from the reply at about T0+10s. Asked to check now, still no request.
	const early = await runUsage(workspace, port, T0 + 65_000, ["--json", "--refresh", "claude"]);

	assert.equal(early.status, 0, early.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// Eighty seconds after the run began, the named minute from the reply is up.
	assert.equal((await runUsage(workspace, port, T0 + 80_000, ["--json", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 2);
});

test("many waiters on one lock going stale cause one check between them", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(async (request, response) => {
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});
		bothGood(request, response);
	});

	mkdirSync(workspace.stateDir, { recursive: true });

	for (const id of ["claude", "opencode-go"]) {
		const lock = join(workspace.stateDir, `${id}.check.lock`);

		mkdirSync(lock, { recursive: true });
		// All twenty processes wait together as this lock passes its stale age.
		utimesSync(lock, new Date(Date.now() - 27_000), new Date(Date.now() - 27_000));
	}

	const runs = await Promise.all(Array.from({ length: 20 }, () => runUsage(workspace, port, T0, ["--json"])));

	for (const run of runs) {
		assert.equal(run.status, 0, run.stderr);
		assert.equal(documentOf(run.stdout).logins[0].check.state, "good");
	}

	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(requestsAt(seen, "/opencode"), 1);
});

test("many processes polling one lock going stale produce exactly one winner in each round", async () => {
	// The lock repair, at its own seam: acquireFileLock in lib/files.mjs, polled directly by
	// twenty processes as one lock goes stale. Without the guard around taking a stale lock
	// over, several pollers could each remove the lock the previous one had just taken and
	// each win; the command-level test above catches that only sometimes, so this one polls
	// the lock itself, for a few rounds. A winner writes one file named by its pid and then
	// holds the lock a while, so nobody else can also win this round after it lets go.
	const contender = [
		`import { acquireFileLock } from "${pathToFileURL(join(root, "lib", "files.mjs")).href}";`,
		'import { writeFileSync } from "node:fs";',
		"const [lockPath, winnerDir, staleMsText, pollMsText, holdMsText] = process.argv.slice(2);",
		"const deadline = Date.now() + Number(pollMsText);",
		"while (Date.now() < deadline) {",
		"	if (acquireFileLock(lockPath, 0, Number(staleMsText))) {",
		"		writeFileSync(winnerDir + '/' + process.pid, 'won');",
		"		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(holdMsText));",
		"		process.exit(0);",
		"	}",
		"	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);",
		"}",
		"",
	].join("\n");

	for (let round = 0; round < 3; round += 1) {
		const dir = mkdtempSync(join(tmpdir(), "pi-chains-lock-"));

		liveDirs.add(dir);

		const script = join(dir, "contender.mjs");
		const lockPath = join(dir, "thing.lock");
		const winnerDir = join(dir, "winners");

		writeFileSync(script, contender);
		mkdirSync(lockPath, { recursive: true });
		mkdirSync(winnerDir, { recursive: true });
		// Ten seconds is the stale age: this lock goes stale about two seconds from now,
		// once all twenty contenders are polling it every few milliseconds.
		utimesSync(lockPath, new Date(Date.now() - 8000), new Date(Date.now() - 8000));

		const runs = await Promise.all(Array.from({ length: 20 }, () => runContender(script, lockPath, winnerDir)));

		for (const run of runs) {
			assert.equal(run.status, 0, run.stderr);
		}

		assert.equal(readdirSync(winnerDir).length, 1, `round ${round + 1}: winners were ${readdirSync(winnerDir).join(", ")}`);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a changed number adds one history line with every field, and earlier lines stay byte for byte", async () => {
	const workspace = makeWorkspace();
	let fiveHourPercent = 61;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, claudeReplyOf(fiveHourPercent));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	assert.ok(existsSync(workspace.historyFile), "the history file was written");
	assert.equal(statSync(workspace.historyFile).mode & 0o777, 0o600, "the history file stands owner-only");
	assert.ok(holdsNoSecret(historyTextOf(workspace)), "the history file holds a planted credential");

	const before = historyTextOf(workspace);

	assert.equal(historyLinesOf(workspace).length, 2, "the first check wrote one line for each of Claude's two windows");

	fiveHourPercent = 62;
	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "claude"])).status, 0);

	const after = historyTextOf(workspace);

	assert.ok(after.startsWith(before), "the earlier lines changed");

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 3, "only the changed window added a line");

	const changed = lines[2];

	assert.deepEqual(Object.keys(changed).sort(), [
		"checkedAt",
		"loginId",
		"percentUsed",
		"piLogins",
		"plan",
		"previousPercentLastSeenAt",
		"resetsAt",
		"source",
		"windowId",
	]);
	assert.equal(changed.loginId, "claude");
	assert.deepEqual(changed.piLogins, ["anthropic", "claude-bridge"]);
	assert.equal(changed.plan, "max");
	assert.equal(changed.windowId, "five_hour");
	assert.equal(changed.percentUsed, 62);
	assert.equal(changed.resetsAt, "2026-10-23T19:39:59.627Z");
	assert.equal(changed.source, "check");
	assert.ok(nearTime(changed.checkedAt, T0 + 90_000), `the line's time is not the changed check's: ${changed.checkedAt}`);
	assert.ok(
		changed.previousPercentLastSeenAt !== null && nearTime(changed.previousPercentLastSeenAt, T0),
		`the line does not name when 61 was last seen: ${changed.previousPercentLastSeenAt}`,
	);
});

test("an unchanged number and a reset shifting by seconds add no line, and the next change names when the old number was last seen", async () => {
	const workspace = makeWorkspace();
	let fiveHourPercent = 61;
	let resetShiftMs = 0;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, claudeReplyOf(fiveHourPercent, resetShiftMs));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2);

	// The same number, its reset three seconds later: no line.
	resetShiftMs = 3000;
	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "claude"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2, "an unchanged number added a line");

	fiveHourPercent = 63;
	assert.equal((await runUsage(workspace, port, T0 + 180_000, ["--json", "claude"])).status, 0);

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 3);
	assert.equal(lines[2].percentUsed, 63);
	assert.ok(
		lines[2].previousPercentLastSeenAt !== null && nearTime(lines[2].previousPercentLastSeenAt, T0 + 90_000),
		`the line does not name the last check that still saw 61: ${lines[2].previousPercentLastSeenAt}`,
	);
});

test("a reset time that moves by minutes on a used window adds a history line", async () => {
	const workspace = makeWorkspace();
	let resetShiftMs = 0;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, claudeReplyOf(61, resetShiftMs));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	resetShiftMs = 5 * MINUTE;
	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "claude"])).status, 0);

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 3);
	assert.equal(lines[2].windowId, "five_hour");
	assert.equal(lines[2].percentUsed, 61);
	assert.equal(lines[2].resetsAt, "2026-10-23T19:44:59.627Z");
	assert.ok(
		lines[2].previousPercentLastSeenAt !== null && nearTime(lines[2].previousPercentLastSeenAt, T0),
		`the line does not name when 61 was last seen: ${lines[2].previousPercentLastSeenAt}`,
	);
});

test("ten checks of an unused OpenCode Go window whose reset moves a minute each time add one line", async () => {
	const workspace = makeWorkspace();
	let rollingResetsAt = Date.parse("2026-10-23T19:55:59.000Z");

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/opencode") {
			sendJson(response, 200, openCodeGoReplyOf(0, new Date(rollingResetsAt).toISOString()));
			rollingResetsAt += MINUTE;
		} else {
			bothGood(request, response);
		}
	});

	for (let check = 0; check < 10; check += 1) {
		assert.equal((await runUsage(workspace, port, T0 + check * 90_000, ["--json", "opencode-go"])).status, 0);
	}

	const lines = historyLinesOf(workspace);
	const fiveHour = lines.filter((line) => line.loginId === "opencode-go" && line.windowId === "five_hour");

	assert.equal(fiveHour.length, 1, "the unused window added more than its first line");
	assert.equal(fiveHour[0].percentUsed, 0);
	assert.equal(fiveHour[0].plan, null);
	assert.equal(fiveHour[0].previousPercentLastSeenAt, null);
	assert.equal(lines.length, 3, "only the first check's three windows were written");
});

test("twenty processes asking together add one history line for a changed window", async () => {
	const workspace = makeWorkspace();
	let fiveHourPercent = 61;

	const { port, seen } = await startStandIn(async (request, response) => {
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});

		if (request.url === "/claude") {
			sendJson(response, 200, claudeReplyOf(fiveHourPercent));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2);

	fiveHourPercent = 62;
	seen.length = 0;

	const runs = await Promise.all(Array.from({ length: 20 }, () => spawnUsage(workspace, port, T0 + 90_000, ["--json", "claude"])));

	for (const run of runs) {
		assert.equal(run.status, 0, run.stderr);
	}

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 3, "twenty processes added more than one line for the changed window");
	assert.equal(lines.filter((line) => line.windowId === "five_hour").length, 2);
	assert.equal(lines[2].percentUsed, 62);
	assert.equal(requestsAt(seen, "/claude"), 1, "the twenty processes did not share one check");
});

test("a history file that cannot be written leaves the answer and the saved numbers unharmed", async () => {
	const workspace = makeWorkspace();
	let fiveHourPercent = 61;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, claudeReplyOf(fiveHourPercent));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	const before = historyTextOf(workspace);

	chmodSync(workspace.historyFile, 0o444);

	fiveHourPercent = 62;
	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "claude"]);

	chmodSync(workspace.historyFile, 0o600);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(documentOf(run.stdout).logins[0].windows[0].percentUsed, 62, "the answer did not carry the new number");
	assert.equal(historyTextOf(workspace), before, "the read-only history file changed");

	const saved: unknown = JSON.parse(readFileSync(workspace.savedFile, "utf8"));

	assert.ok(isRecord(saved) && isRecord(saved.logins) && isRecord(saved.logins.claude));
	assert.ok(Array.isArray(saved.logins.claude.windows) && isRecord(saved.logins.claude.windows[0]));
	assert.equal(saved.logins.claude.windows[0].percentUsed, 62, "the saved numbers did not carry the new number");
});

test("a change of plan adds a history line for each window", async () => {
	const workspace = makeWorkspace();

	const { port } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2);

	// The Keychain item now names another subscription type; every number the provider gives is the same.
	writeFileSync(
		workspace.securityProgram,
		`#!/bin/sh\nprintf '%s' '${JSON.stringify({ claudeAiOauth: { accessToken: SECRET_KEYCHAIN_TOKEN, expiresAt: T0 + 7 * 24 * 3_600_000, subscriptionType: "pro" } })}'\n`,
	);
	chmodSync(workspace.securityProgram, 0o755);

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(documentOf(run.stdout).logins[0].plan, "pro");

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 4, "the plan change did not add a line for each window");
	assert.deepEqual(
		lines.slice(2).map((line) => [line.windowId, line.plan, line.percentUsed]),
		[
			["five_hour", "pro", 61],
			["weekly", "pro", 28],
		],
	);
});

test("a window missing from one reply is not forgotten: unchanged on its return it adds no line, and its next change names when it was last seen", async () => {
	const workspace = makeWorkspace();
	let rollingPercent = 40;
	let rollingMissing = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/opencode") {
			const body = openCodeGoReplyOf(rollingPercent, "2026-10-23T19:55:59.000Z");

			if (rollingMissing) {
				assert.ok(isRecord(body.usage));
				delete body.usage.rolling;
			}

			sendJson(response, 200, body);
		} else {
			bothGood(request, response);
		}
	});

	const fiveHourLinesOf = (): Array<HistoryLine> => historyLinesOf(workspace).filter((line) => line.loginId === "opencode-go" && line.windowId === "five_hour");

	const first = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.equal(first.status, 0, first.stderr);
	assert.deepEqual(windowIdsOf(first.stdout), ["five_hour", "weekly", "monthly"]);
	assert.equal(fiveHourLinesOf().length, 1);

	// One reply omits the rolling meter: the window is absent from the answer, and no line is added.
	rollingMissing = true;
	const missing = await runUsage(workspace, port, T0 + 90_000, ["--json", "opencode-go"]);

	assert.equal(missing.status, 0, missing.stderr);
	assert.deepEqual(windowIdsOf(missing.stdout), ["weekly", "monthly"], "the missing window still stood in the answer");
	assert.equal(fiveHourLinesOf().length, 1);

	// It returns with the same number and reset: still no line — it was never forgotten.
	rollingMissing = false;
	assert.equal((await runUsage(workspace, port, T0 + 180_000, ["--json", "opencode-go"])).status, 0);
	assert.equal(fiveHourLinesOf().length, 1, "the returning unchanged window added a line as if first read");

	// It goes missing again, and the check that misses it still moves the login's own
	// windows-checked time: that time must not be mistaken for when 40 was last seen.
	rollingMissing = true;
	const missingAgain = await runUsage(workspace, port, T0 + 270_000, ["--json", "opencode-go"]);

	assert.equal(missingAgain.status, 0, missingAgain.stderr);
	assert.deepEqual(windowIdsOf(missingAgain.stdout), ["weekly", "monthly"]);
	assert.equal(fiveHourLinesOf().length, 1);

	// Returning changed, straight from the missing stretch with no unchanged sighting
	// in between: its line names the last time 40 was actually seen, before both gaps.
	rollingMissing = false;
	rollingPercent = 41;
	assert.equal((await runUsage(workspace, port, T0 + 360_000, ["--json", "opencode-go"])).status, 0);

	const lines = fiveHourLinesOf();

	assert.equal(lines.length, 2);
	assert.equal(lines[1].percentUsed, 41);
	assert.ok(
		lines[1].previousPercentLastSeenAt !== null && nearTime(lines[1].previousPercentLastSeenAt, T0 + 180_000),
		`the changed line does not name when 40 was last seen: ${lines[1].previousPercentLastSeenAt}`,
	);
});

/** The README's usage history section: from its heading to the text that follows it. */
const historySectionOf = (): string => {
	const readme = readFileSync(join(root, "README.md"), "utf8");
	const sectionStart = readme.indexOf("### The usage history");
	const sectionEnd = readme.indexOf("\nMoved out of the Factory", sectionStart);

	assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, "the README has no usage history section");

	return readme.slice(sectionStart, sectionEnd);
};

test("the README's history section describes the file and each field it holds", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	const [line] = historyLinesOf(workspace);
	const section = historySectionOf();

	assert.ok(section.includes("usage-history.jsonl"), "the history section does not name the history file");

	// Each field is described by its own entry inside the history section, not merely named somewhere in the README.
	for (const key of Object.keys(line)) {
		assert.ok(section.includes(`- \`${key}\` \u2014`), `the history section does not describe the field ${key}`);
	}
});

test("the README's DuckDB query reads the history file the reader wrote", async (t) => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	const section = historySectionOf();
	const matched = /SELECT [^;]+;/.exec(section);

	assert.ok(matched !== null, "the history section has no SELECT query for DuckDB to run");

	const sql = matched[0].replace("$HOME/.local/state/pi-chains/usage-history.jsonl", workspace.historyFile);

	assert.ok(sql.includes(workspace.historyFile), "the README query does not name the history file");

	const outcome = duckDbQueryRowsOf(sql);

	if (outcome === undefined) {
		t.skip("no DuckDB could be found here (no duckdb program, and uv run --with duckdb did not run)");

		return;
	}

	assert.ok(!("problem" in outcome), `DuckDB rejected the README query: ${"problem" in outcome ? outcome.problem : ""}`);
	assert.deepEqual(outcome.rows, [{ loginId: "claude", windowId: "five_hour", percentUsed: 61 }]);
});

test("the reader imports neither pi nor the Chain extension, nor anything but Node, the file helper and its own folder", () => {
	const readerFiles = [
		"bin/pi-chains-usage.mjs",
		...readdirSync(join(root, "lib", "usage"), { recursive: true })
			.map(String)
			.filter((name) => name.endsWith(".mjs"))
			.map((name) => `lib/usage/${name}`),
	];

	for (const file of readerFiles) {
		const text = readFileSync(join(root, file), "utf8");

		// Static and dynamic imports both: `from "..."`, `import "..."`, `import("...")`
		// and a `createRequire("...")` call.
		for (const match of text.matchAll(/(?:from\s+|import\s*\(?\s*|createRequire\s*\(\s*)["']([^"']+)["']/g)) {
			const specifier = match[1];

			if (specifier.startsWith("node:")) {
				continue;
			}

			// A bare specifier is a package import, never a path inside this repo:
			// the reader may import no package at all, pi included.
			assert.ok(specifier.startsWith("."), `${file} imports the package ${specifier}, outside what the reader may import`);

			// Resolve the specifier against the importing file, so a path spelled to
			// look local (`./../chain/x.ts`) is judged by where it lands: only
			// lib/files.mjs and the reader's own folder are inside what it may import.
			const resolved = normalize(join(dirname(file), specifier)).split("\\").join("/");

			assert.ok(
				resolved === "lib/files.mjs" || resolved.startsWith("lib/usage/"),
				`${file} imports ${specifier} (resolves to ${resolved}), outside what the reader may import`,
			);
		}
	}
});

test("the README describes the command, its options and every field of the printed document", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);
	const run = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(run.status, 0, run.stderr);

	const readme = readFileSync(join(root, "README.md"), "utf8");
	const keys = new Set<string>();

	const collect = (value: unknown): void => {
		if (Array.isArray(value)) {
			for (const item of value) {
				collect(item);
			}
		} else if (value !== null && typeof value === "object") {
			for (const [key, item] of Object.entries(value)) {
				keys.add(key);
				collect(item);
			}
		}
	};

	const printed: unknown = JSON.parse(run.stdout);

	collect(printed);

	for (const key of keys) {
		assert.ok(readme.includes(key), `the README does not describe the schema field ${key}`);
	}

	for (const option of ["--json", "--no-wait", "--refresh", "--agent-dir"]) {
		assert.ok(readme.includes(option), `the README does not describe the option ${option}`);
	}
});
