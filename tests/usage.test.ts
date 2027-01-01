/**
 * pi-chains-usage, the usage reader's command, checked at its seam: run as a
 * subprocess with a temporary home folder, a stand-in provider service and a
 * stand-in `security` program (pi-chains-okq.24.3).
 *
 * The stand-in service stands in for Anthropic's and OpenCode Go's usage
 * addresses, which the command reaches only through the environment variables
 * below; the stand-in `security` program stands in for the login Keychain, and
 * the stand-in `agy` and `muse` programs stand in for Gemini's and Muse Code's
 * own programs, printing usage-bar's captured replies from tests/fixtures/.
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
import { abortOpenUsageChecks, findKnownLogins, getUsage, saveAnswerReadings } from "../lib/usage/reader.mjs";

const root = join(import.meta.dirname, "..");
const program = join(root, "bin", "pi-chains-usage.mjs");

const SECRET_PI_TOKEN = "SECRET-PI-TOKEN";
const SECRET_KEYCHAIN_TOKEN = "SECRET-KEYCHAIN-TOKEN";
const SECRET_BRIDGE_KEY = "SECRET-BRIDGE-KEY";
const SECRET_GO_KEY = "SECRET-GO-KEY";
const SECRET_GEMINI_TOKEN = "SECRET-GEMINI-TOKEN";
const SECRET_MUSE_KEY = "SECRET-MUSE-KEY";
const SECRET_CODEX_A = "SECRET-CODEX-A";
const SECRET_CODEX_B = "SECRET-CODEX-B";
const SECRET_OR_KEY = "sk-or-SECRET-OR-KEY";
const SECRET_OR_FREE_KEY = "sk-or-SECRET-OR-FREE-KEY";
const SECRET_OR_CMD_KEY = "sk-or-SECRET-OR-CMD-KEY";
const SECRET_OR_ENV_KEY = "sk-or-SECRET-OR-ENV-KEY";
const SECRET_TH_KEY = "SECRET-TH-KEY";
const SECRET_TH_SECOND_KEY = "SECRET-TH-SECOND-KEY";
const SECRET_TH_CMD_KEY = "SECRET-TH-CMD-KEY";
const SECRET_TH_ENV_KEY = "SECRET-TH-ENV-KEY";
const SECRET_PROXY_GO_KEY = "SECRET-PROXY-GO-KEY";
const SECRET_PROXY_OR_KEY = "SECRET-PROXY-OR-KEY";
const SECRET_GO_ENV_ONLY_KEY = "SECRET-GO-ENV-ONLY-KEY";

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
const codexBody = readFixture("codex-usage.json");
const codexUpsellBody = readFixture("codex-usage-upsell.json");
const codexResetCreditsBody = readFixture("codex-reset-credits.json");
const openRouterBody = readFixture("openrouter-credits.json");
const tokenHarborBody = readFixture("tokenharbor-allowance.json");

/** One request the stand-in service received, as far as these tests read it. */
type SeenRequest = { method: string | undefined; path: string; authorization: string | undefined; accountId: string | undefined };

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
		balance: { remaining?: number; totalCredits?: number; totalUsage?: number; checkedAt?: string } | null;
		freeAllowance: { spent: boolean | null; percentUsed: number | null; resetsAt: string | null; checkedAt?: string } | null;
		planExhausted: boolean | null;
		resetCredits: Array<{ title: string; expiresAt: string | null }>;
		note: string | null;
		check: { state: string; checkedAt?: string; reason?: string };
	}>;
};

/** Every temporary home and stand-in server now running, removed when its test ends. */
const liveDirs = new Set<string>();
const liveServers = new Set<Server>();

/** Close every stand-in service and remove every temporary home now running. */
const cleanupLive = async (): Promise<void> => {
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
};

afterEach(cleanupLive);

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

/** Write one stand-in vendor program (an `agy` or `muse` shell script whose body is the test's own lines). */
const writeStandInProgram = (dir: string, name: string, body: string): string => {
	const path = join(dir, name);

	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);

	return path;
};

/** One temporary Mac: a home folder with pi's agent folder in it, and the state folder beside it. */
type Workspace = {
	dir: string;
	home: string;
	agentDir: string;
	stateDir: string;
	savedFile: string;
	historyFile: string;
	securityProgram: string;
	agyProgram: string | undefined;
	museProgram: string | undefined;
};

/**
 * Make one temporary home: pi's auth.json holding every planted credential, its
 * models.json naming the OpenCode Go base URL, and its state folder path. The
 * pi Claude token expires an hour after T0 and the Keychain one a week after,
 * so at T0 pi's token is the unexpired one the reader must use.
 */
const makeWorkspace = (options?: {
	piTokenExpires?: number;
	keychainToken?: string;
	keychainExpires?: number;
	geminiAndMuse?: boolean;
	agyScript?: string;
	museScript?: string;
}): Workspace => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-usage-"));

	liveDirs.add(dir);

	const home = join(dir, "home");
	const agentDir = join(home, ".pi", "agent");
	const stateDir = join(dir, "state", "pi-chains");

	mkdirSync(agentDir, { recursive: true });

	const auth = {
		anthropic: { type: "oauth", access: SECRET_PI_TOKEN, expires: options?.piTokenExpires ?? T0 + 3_600_000 },
		"claude-bridge": { type: "api_key", key: SECRET_BRIDGE_KEY },
		"opencode-go": { type: "api_key", key: SECRET_GO_KEY },
	};

	if (options?.geminiAndMuse) {
		Object.assign(auth, {
			antigravity: { type: "oauth", access: SECRET_GEMINI_TOKEN, expires: T0 + 3_600_000 },
			"muse-sdk": { type: "api_key", key: SECRET_MUSE_KEY },
		});
	}

	writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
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

	return {
		dir,
		home,
		agentDir,
		stateDir,
		savedFile: join(stateDir, "usage.json"),
		historyFile: join(stateDir, "usage-history.jsonl"),
		securityProgram,
		agyProgram: options?.agyScript === undefined ? undefined : writeStandInProgram(dir, "agy", options.agyScript),
		museProgram: options?.museScript === undefined ? undefined : writeStandInProgram(dir, "muse", options.museScript),
	};
};

/** A reply function for one stand-in service: it answers, or delays, as the test says. */
type Reply = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/** Start one stand-in provider service on a local port, recording every request it receives. */
const startStandIn = async (reply: Reply): Promise<{ port: number; seen: Array<SeenRequest> }> => {
	const seen: Array<SeenRequest> = [];

	const server = createServer((request, response) => {
		seen.push({
			method: request.method,
			path: request.url ?? "",
			authorization: request.headers.authorization,
			accountId: request.headers["chatgpt-account-id"],
		});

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

/** The environment one command run starts from: the temporary home, the stand-in addresses and the pinned clock. An override set to undefined removes that name, as a PATH test removes the stand-in program places. */
const runEnv = (workspace: Workspace, port: number, now: number, overrides?: Record<string, string | undefined>): NodeJS.ProcessEnv => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		// Plain times are written out literally in the first test, so the stand-in runs in UTC.
		TZ: "UTC",
		HOME: workspace.home,
		XDG_STATE_HOME: join(workspace.dir, "state"),
		PI_CODING_AGENT_DIR: workspace.agentDir,
		PI_CHAINS_CLAUDE_USAGE_URL: `http://127.0.0.1:${port}/claude`,
		PI_CHAINS_OPENCODE_GO_USAGE_URL: `http://127.0.0.1:${port}/opencode`,
		PI_CHAINS_CODEX_USAGE_URL: `http://127.0.0.1:${port}/codex`,
		PI_CHAINS_CODEX_RESET_CREDITS_URL: `http://127.0.0.1:${port}/codex-resets`,
		PI_CHAINS_OPENROUTER_USAGE_URL: `http://127.0.0.1:${port}/openrouter`,
		PI_CHAINS_TOKEN_HARBOR_USAGE_URL: `http://127.0.0.1:${port}/tokenharbor`,
		PI_CHAINS_SECURITY_PROGRAM: workspace.securityProgram,
		PI_CHAINS_USAGE_TEST_NOW_MS: String(now),
		PI_CHAINS_USAGE_TEST_TIMEOUT_MS: "1500",
	};

	// A stand-in place only where the workspace planted one; elsewhere a place that does not stand, so a Mac with the real programs installed cannot leak them into a test that did not ask for them.
	env.PI_CHAINS_AGY_PROGRAM = workspace.agyProgram ?? join(workspace.dir, "no-agy-program");
	env.PI_CHAINS_MUSE_PROGRAM = workspace.museProgram ?? join(workspace.dir, "no-muse-program");
	// The real OPENROUTER_API_KEY and OPENCODE_API_KEY of the Mac running the tests are themselves logins: either stands only where a test plants it through an override.
	delete env.OPENROUTER_API_KEY;
	delete env.OPENCODE_API_KEY;

	for (const [name, value] of Object.entries(overrides ?? {})) {
		if (value === undefined) {
			delete env[name];
		} else {
			env[name] = value;
		}
	}

	return env;
};

/** Run the command without waiting for it, as a caller that asks at the same moment does. */
const spawnUsage = (
	workspace: Workspace,
	port: number,
	now: number,
	args: Array<string>,
	envOverrides?: Record<string, string | undefined>,
): Promise<{ status: number | null; stdout: string; stderr: string }> =>
	new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [program, ...args], { env: runEnv(workspace, port, now, envOverrides) });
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
			(login.balance === null || isRecord(login.balance)) &&
			(login.freeAllowance === null || isRecord(login.freeAllowance)) &&
			Array.isArray(login.resetCredits) &&
			login.resetCredits.every(
				(credit) => isRecord(credit) && typeof credit.title === "string" && (credit.expiresAt === null || typeof credit.expiresAt === "string"),
			) &&
			(login.note === null || typeof login.note === "string") &&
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

/** One line of the usage history file, as these tests read it: one changed reading — a window, a balance, or Token Harbor's free allowance. */
type HistoryLine = {
	checkedAt: string;
	loginId: string;
	piLogins: Array<string>;
	plan: string | null;
	windowId: string;
	percentUsed: number | null;
	resetsAt: string | null;
	source: string;
	previousPercentLastSeenAt: string | null;
	balanceRemaining?: number;
	balanceTotalCredits?: number;
	balanceTotalUsage?: number;
	freeSpent?: boolean | null;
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
	(value.percentUsed === null || typeof value.percentUsed === "number") &&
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

/** A Codex access token carrying one seat's email in its profile claim, unsigned as in a fixture: the reader reads the email, never the signature. The last segment stands in for the signature and for the planted secret these tests plant, so each seat's token differs. */
const codexTokenOf = (email: string, secret: string): string => {
	const payload = Buffer.from(JSON.stringify({ "https://api.openai.com/profile": { email } }), "utf8").toString("base64url");

	return `e30.${payload}.${secret}`;
};

/** Add entries to a workspace's auth.json, as a person signing in another login there would. */
const addAuthEntries = (workspace: Workspace, entries: JsonObject): void => {
	const authPath = join(workspace.agentDir, "auth.json");
	const parsed: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsed));
	writeFileSync(authPath, JSON.stringify({ ...parsed, ...entries }));
};

/** Remove one entry from a workspace's auth.json, as a person signing that login out there would. */
const removeAuthEntry = (workspace: Workspace, name: string): void => {
	const authPath = join(workspace.agentDir, "auth.json");
	const parsed: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsed));
	delete parsed[name];
	writeFileSync(authPath, JSON.stringify(parsed));
};

/** Add providers to a workspace's models.json, as a person configuring another provider there would. */
const addModelProviders = (workspace: Workspace, providers: JsonObject): void => {
	const modelsPath = join(workspace.agentDir, "models.json");
	const parsed: unknown = JSON.parse(readFileSync(modelsPath, "utf8"));

	assert.ok(isRecord(parsed) && isRecord(parsed.providers));
	writeFileSync(modelsPath, JSON.stringify({ ...parsed, providers: { ...parsed.providers, ...providers } }));
};

/** Write a workspace's models-store.json (pi's stored catalogue), as pi's last fetch would leave it. */
const writeModelsStore = (workspace: Workspace, store: JsonObject): void => {
	writeFileSync(join(workspace.agentDir, "models-store.json"), JSON.stringify(store));
};

/** Codex's captured reply with its two windows' slots swapped: the weekly length stands in the primary slot and the five-hour length in the secondary. */
const codexSwappedBody = (): JsonObject => {
	const body = structuredClone(codexBody);

	assert.ok(isRecord(body.rate_limit));
	const primary = body.rate_limit.primary_window;
	const secondary = body.rate_limit.secondary_window;

	body.rate_limit.primary_window = secondary;
	body.rate_limit.secondary_window = primary;

	return body;
};

/** OpenRouter's credits reply with dollar amounts set. */
const openRouterReplyOf = (totalCredits: number, totalUsage: number): JsonObject => ({ data: { total_credits: totalCredits, total_usage: totalUsage } });

/** The stand-in service answering OpenRouter well beside bothGood's other providers. */
const openRouterGoodReply = (request: IncomingMessage, response: ServerResponse): void => {
	if (request.url === "/openrouter") {
		sendJson(response, 200, openRouterReplyOf(20, 4));
	} else {
		bothGood(request, response);
	}
};

/** Token Harbor's captured allowance reply with the free allowance's spent flag and percent set. */
const tokenHarborReplyOf = (freeSpent: boolean, freePercent: number): JsonObject => {
	const body = structuredClone(tokenHarborBody);

	body.exhausted = freeSpent;
	body.used_pct = freePercent;

	return body;
};

/** Whether a printed time is within a few seconds of the pinned time it belongs to (the real seconds the check took may pass). */
const nearTime = (iso: string, ms: number): boolean => Math.abs(Date.parse(iso) - ms) < 5000;

/** How many requests the stand-in service received at one path. */
const requestsAt = (seen: Array<SeenRequest>, path: string): number => seen.filter((request) => request.path === path).length;

/** Every request the stand-in received was a GET asking only to list resets, never to spend one: no path holds the spending segment. */
const assertOnlyListingGets = (seen: Array<SeenRequest>): void => {
	for (const request of seen) {
		assert.equal(request.method, "GET", `the stand-in received a ${request.method ?? "?"} request at ${request.path}`);
		assert.ok(!request.path.includes("consume"), `a request went to a spending path: ${request.path}`);
	}
};

/** The stand-in answering Codex well beside bothGood: the captured usage reply (or the test's own), and the captured resets listing. */
const codexReplyOf = (usage?: () => JsonObject): Reply =>
	(request, response) => {
		if (request.url === "/codex") {
			sendJson(response, 200, usage === undefined ? codexBody : usage());
		} else if (request.url === "/codex-resets") {
			sendJson(response, 200, codexResetCreditsBody);
		} else {
			bothGood(request, response);
		}
	};

/** Codex's captured usage reply with its upsell description and limit-reached flag set, as the test says. */
const codexUsageOf = (options: { upsell?: string; limitReached?: boolean }): JsonObject => {
	const body = structuredClone(codexBody);

	assert.ok(isRecord(body.rate_limit));
	body.rate_limit.limit_reached = options.limitReached ?? false;

	if (options.upsell !== undefined) {
		body.rate_limit_upsell = { description: options.upsell };
	}

	return body;
};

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
	![
		SECRET_PI_TOKEN,
		SECRET_KEYCHAIN_TOKEN,
		SECRET_BRIDGE_KEY,
		SECRET_GO_KEY,
		SECRET_GEMINI_TOKEN,
		SECRET_MUSE_KEY,
		SECRET_CODEX_A,
		SECRET_CODEX_B,
		SECRET_OR_KEY,
		SECRET_OR_FREE_KEY,
		SECRET_OR_CMD_KEY,
		SECRET_OR_ENV_KEY,
		SECRET_TH_KEY,
		SECRET_TH_SECOND_KEY,
		SECRET_TH_CMD_KEY,
		SECRET_TH_ENV_KEY,
		SECRET_PROXY_GO_KEY,
		SECRET_PROXY_OR_KEY,
		SECRET_GO_ENV_ONLY_KEY,
	].some((secret) => text.includes(secret));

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

test("a login with every window fresh is checked only when its numbers are more than a minute old, or when asked to check now", async () => {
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

test("with answers arriving every half minute, a login is checked when its last good check is more than five minutes old and no oftener (pi-chains-okq.24.13, pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply, with the weekly limit for one model added: the window no
	// Claude answer carries, so only a check of its own can keep it current.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, opusBody);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(seeded.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus")?.percentUsed, 88);

	const env = { ...process.env, HOME: workspace.home };
	const fiveReset = T0 + 2 * 3_600_000;
	const weeklyReset = T0 + 3 * 24 * 3_600_000;

	// An answer every half minute, each followed by asking for the login then:
	// the answers keep the login's last-checked time fresh, but they carry no opus week
	// and move no last good check, so once that check is more than five minutes old the
	// ask checks the login then — once in each five minutes, and no oftener. The steps exactly five
	// minutes after a check sit on the boundary (the check is stamped a moment after its
	// pinned time), so they assert no count; every other step is thirty seconds clear of it.
	for (let step = 1; step <= 22; step += 1) {
		const at = T0 + step * 30_000;

		await saveAnswerReadings({
			login: "claude",
			windows: [
				{ id: "five_hour", percentUsed: 42, resetsAt: fiveReset },
				{ id: "weekly", percentUsed: 24, resetsAt: weeklyReset },
			],
			agentDirs: [workspace.agentDir],
			stateDir: workspace.stateDir,
			env,
			now: at,
		});

		const run = await runUsage(workspace, port, at, ["--json", "claude"]);

		assert.equal(run.status, 0, run.stderr);

		const expected = step <= 9 ? 1 : step === 10 ? undefined : step <= 20 ? 2 : step === 21 ? undefined : 3;

		if (expected !== undefined) {
			assert.equal(requestsAt(seen, "/claude"), expected, `claude checks ${step * 30} seconds after the first check`);
		}

		if (step === 9) {
			const login = documentOf(run.stdout).logins[0];
			const fiveHour = login.windows.find((window) => window.id === "five_hour");
			const opus = login.windows.find((window) => window.id === "seven_day_opus");

			// The last answer's numbers stand, at its time, beside the still-unchecked opus week.
			assert.equal(fiveHour?.percentUsed, 42);
			assert.equal(fiveHour?.checkedAt, new Date(at).toISOString());
			assert.equal(opus?.percentUsed, 88);
			assert.ok(opus !== undefined && nearTime(opus.checkedAt, T0), "the opus week's time moved before any check of its own");
		}

		if (step === 11) {
			const opus = documentOf(run.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus");

			assert.ok(opus !== undefined && nearTime(opus.checkedAt, at), "the opus week was not checked once it was more than five minutes old");
		}
	}
});

test("with answers arriving every half minute and checks failing, a login is still checked no oftener than once in five minutes for an old last good check (pi-chains-okq.24.13, pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply, with the weekly limit for one model added, answering well
	// once and failing every check after: the old-last-good-check rule must count also from
	// the last check attempt, or every ask would contact the failing provider again.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };
	let claudeRequests = 0;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			claudeRequests += 1;

			if (claudeRequests === 1) {
				sendJson(response, 200, opusBody);
			} else {
				sendJson(response, 500, { error: "the provider is failing" });
			}
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);

	const env = { ...process.env, HOME: workspace.home };
	const fiveReset = T0 + 2 * 3_600_000;
	const weeklyReset = T0 + 3 * 24 * 3_600_000;

	// As in the passing-provider test beside this one: an answer every half minute, each
	// followed by asking, for eleven minutes. The failed check an old last good check spends
	// at five minutes must hold the next one off for five more, however often the login
	// is asked meanwhile, and the answers in between must not reset that hold.
	for (let step = 1; step <= 22; step += 1) {
		const at = T0 + step * 30_000;

		await saveAnswerReadings({
			login: "claude",
			windows: [
				{ id: "five_hour", percentUsed: 42, resetsAt: fiveReset },
				{ id: "weekly", percentUsed: 24, resetsAt: weeklyReset },
			],
			agentDirs: [workspace.agentDir],
			stateDir: workspace.stateDir,
			env,
			now: at,
		});

		const run = await runUsage(workspace, port, at, ["--json", "claude"]);

		assert.equal(run.status, 0, run.stderr);

		const expected = step <= 9 ? 1 : step === 10 ? undefined : step <= 20 ? 2 : step === 21 ? undefined : 3;

		if (expected !== undefined) {
			assert.equal(requestsAt(seen, "/claude"), expected, `claude checks ${step * 30} seconds after the first check`);
		}
	}
});

test("a login parked by too many requests is left alone however old a window is (pi-chains-okq.24.13)", async () => {
	const workspace = makeWorkspace();
	let claudeRequests = 0;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			claudeRequests += 1;

			if (claudeRequests === 2) {
				sendJson(response, 429, { error: "slow down" }, { "retry-after": "1800" });
			} else {
				sendJson(response, 200, claudeBody);
			}
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// A check now, refused with a thirty-minute wait: the login is parked until then, and
	// its saved windows keep the first check's time.
	assert.equal((await runUsage(workspace, port, T0 + 30_000, ["--json", "--refresh", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 2);

	// Six minutes on, every window is more than five minutes old, but the provider asked
	// to be left alone, so asking still sends no check.
	const parked = await runUsage(workspace, port, T0 + 360_000, ["--json", "claude"]);

	assert.equal(parked.status, 0, parked.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);
	assert.equal(documentOf(parked.stdout).logins[0].check.state, "failed");
});

test("a reading older than the saved one of the same window changes neither the saved number nor the history, and a fresher window in the same reading still lands (pi-chains-okq.24.13)", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(bothGood);
	const env = { ...process.env, HOME: workspace.home };
	const fiveReset = T0 + 2 * 3_600_000;
	const weeklyReset = T0 + 3 * 24 * 3_600_000;

	// The third argument pins the saving clock separately from the reading's time, for
	// the older reading below: in life it is saved after the newer reading, so the
	// clock when it saves is that reading's time or later, never its own earlier stamp.
	const save = (now: number, windows: Array<{ id: string; percentUsed: number; resetsAt: number }>, saveNow?: number) =>
		saveAnswerReadings({
			login: "claude",
			windows,
			agentDirs: [workspace.agentDir],
			stateDir: workspace.stateDir,
			env: saveNow === undefined ? env : { ...env, PI_CHAINS_USAGE_TEST_SAVE_NOW_MS: String(saveNow) },
			now,
		});

	// Two panes on one login get their answers together and save them in the wrong order:
	// the reading from five minutes on is saved first, then the older one from two minutes on.
	// The first reading is thirty seconds on, so at the asking time below it — and with it
	// the last good check, which no check has landed to move — is four and a half minutes
	// old and no check is due (pi-chains-okq.24.15); asking five minutes after it would sit
	// on that rule's boundary, where the pinned clock's real elapsed milliseconds decide.
	await save(T0 + 30_000, [
		{ id: "five_hour", percentUsed: 10, resetsAt: fiveReset },
		{ id: "weekly", percentUsed: 20, resetsAt: weeklyReset },
	]);
	await save(T0 + 300_000, [{ id: "five_hour", percentUsed: 50, resetsAt: fiveReset }]);
	await save(
		T0 + 120_000,
		[
			{ id: "five_hour", percentUsed: 99, resetsAt: fiveReset },
			{ id: "weekly", percentUsed: 22, resetsAt: weeklyReset },
		],
		T0 + 300_000,
	);

	// Asked at the newer reading's time, no check runs: the older reading changed neither
	// window's saved number or time, and did not move the login's last-checked time back.
	const run = await runUsage(workspace, port, T0 + 300_000, ["--json", "claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 0);

	const login = documentOf(run.stdout).logins[0];
	const fiveHour = login.windows.find((window) => window.id === "five_hour");
	const weekly = login.windows.find((window) => window.id === "weekly");

	assert.equal(fiveHour?.percentUsed, 50);
	assert.equal(fiveHour?.checkedAt, new Date(T0 + 300_000).toISOString());
	// The older reading's weekly window was fresher than the saved weekly reading, so it lands.
	assert.equal(weekly?.percentUsed, 22);
	assert.equal(weekly?.checkedAt, new Date(T0 + 120_000).toISOString());

	const lines = historyLinesOf(workspace);

	assert.deepEqual(
		lines.filter((line) => line.windowId === "five_hour").map((line) => line.percentUsed),
		[10, 50],
	);
	assert.deepEqual(
		lines.filter((line) => line.windowId === "weekly").map((line) => line.percentUsed),
		[20, 22],
	);
});

test("a check older than a saved answer changes neither the saved number nor the history (pi-chains-okq.24.13)", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);
	const env = { ...process.env, HOME: workspace.home };

	// One good check seeds the login: five-hour at 61%, stamped at T0.
	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// A newer answer lands two minutes on, at 77%, saved at its own time.
	await saveAnswerReadings({
		login: "claude",
		windows: [{ id: "five_hour", percentUsed: 77, resetsAt: Date.parse("2026-10-23T19:39:59.627Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0 + 120_000,
	});

	// A check asked for now at one minute on: its reply is stamped when it lands, before
	// the answer's time, but its save waits on the saved file's lock while the answer
	// saves first, so the saving clock pinned separately below stands at the answer's
	// time, as in life. For the five-hour window it is then the older reading and must
	// leave the newer answer standing, with no history line for its 61%.
	const run = await runUsage(workspace, port, T0 + 60_000, ["--json", "--refresh", "claude"], {
		PI_CHAINS_USAGE_TEST_SAVE_NOW_MS: String(T0 + 120_000),
	});

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);

	const fiveHour = documentOf(run.stdout).logins[0].windows.find((window) => window.id === "five_hour");

	assert.equal(fiveHour?.percentUsed, 77);
	assert.equal(fiveHour?.checkedAt, new Date(T0 + 120_000).toISOString());
	assert.deepEqual(
		historyLinesOf(workspace)
			.filter((line) => line.windowId === "five_hour")
			.map((line) => [line.percentUsed, line.source]),
		[
			[61, "check"],
			[77, "answer"],
		],
	);
});

test("a caller waiting on another process's check does not stop waiting when an answer lands meanwhile (pi-chains-okq.24.13)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply with the weekly limit for one model added, answering at
	// once for the seeding check and slowly (one second, inside the test fetch limit)
	// for the check under test, so
	// the second caller is waiting on the first process's lock when the answer lands.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };
	let claudeRequests = 0;

	const { port, seen } = await startStandIn(async (request, response) => {
		if (request.url === "/claude") {
			claudeRequests += 1;

			if (claudeRequests > 1) {
				await new Promise((resolve) => {
					setTimeout(resolve, 1000);
				});
			}

			sendJson(response, 200, opusBody);
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	// Six minutes on, the login is due: the first caller checks, slowly, under its lock.
	const first = spawnUsage(workspace, port, T0 + 360_000, ["--json", "claude"]);

	await waitFor(() => requestsAt(seen, "/claude") >= 2, "the first caller's check to reach the stand-in service");

	// The second caller asks for the same login and waits on the first caller's check.
	const second = spawnUsage(workspace, port, T0 + 360_000, ["--json", "claude"]);

	await new Promise((resolve) => {
		setTimeout(resolve, 500);
	});

	// An answer lands meanwhile, at five and a half minutes: it saves the five-hour
	// number at its own time, but it is no check, and the waiter must not take it for
	// the check landing and print the old opus week.
	await saveAnswerReadings({
		login: "claude",
		windows: [{ id: "five_hour", percentUsed: 77, resetsAt: Date.parse("2026-10-23T19:39:59.627Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env: { ...process.env, HOME: workspace.home },
		now: T0 + 330_000,
	});

	const firstRun = await first;
	const secondRun = await second;

	assert.equal(firstRun.status, 0, firstRun.stderr);
	assert.equal(secondRun.status, 0, secondRun.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);

	const secondLogin = documentOf(secondRun.stdout).logins[0];
	const fiveHour = secondLogin.windows.find((window) => window.id === "five_hour");
	const opus = secondLogin.windows.find((window) => window.id === "seven_day_opus");

	// The waiter stayed for the check: it prints the check's numbers, stamped at its
	// time, not the seeding check's opus week beside the answer's five-hour number.
	assert.equal(fiveHour?.percentUsed, 61);
	assert.ok(opus !== undefined && nearTime(opus.checkedAt, T0 + 360_000), "the waiting caller stopped waiting when the answer landed");
});

test("after a first check that fails, a weekly limit for one model appears within about five minutes of answers every half minute (pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply with the weekly limit for one model added, answering
	// with a failure first and well from then on: the limit no answer carries must be
	// found by a check of its own within about five minutes, although a first good
	// check never landed for the window-age rule to count from.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };
	let claudeRequests = 0;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			claudeRequests += 1;

			if (claudeRequests === 1) {
				sendJson(response, 500, { error: "the provider is failing" });
			} else {
				sendJson(response, 200, opusBody);
			}
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(seeded.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus"), undefined);
	assert.equal(documentOf(seeded.stdout).logins[0].check.state, "failed");

	const env = { ...process.env, HOME: workspace.home };
	const fiveReset = T0 + 2 * 3_600_000;
	const weeklyReset = T0 + 3 * 24 * 3_600_000;

	// An answer at T0 and then every half minute, each followed by asking: the answers
	// keep the login's last-checked time fresh, so only the age of the last good check
	// can spend the next check. Step ten sits on the five-minute boundary (stamps are
	// taken a moment after their pinned times), so it asserts no count.
	await saveAnswerReadings({
		login: "claude",
		windows: [
			{ id: "five_hour", percentUsed: 42, resetsAt: fiveReset },
			{ id: "weekly", percentUsed: 24, resetsAt: weeklyReset },
		],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0,
	});

	for (let step = 1; step <= 11; step += 1) {
		const at = T0 + step * 30_000;

		await saveAnswerReadings({
			login: "claude",
			windows: [
				{ id: "five_hour", percentUsed: 42, resetsAt: fiveReset },
				{ id: "weekly", percentUsed: 24, resetsAt: weeklyReset },
			],
			agentDirs: [workspace.agentDir],
			stateDir: workspace.stateDir,
			env,
			now: at,
		});

		const run = await runUsage(workspace, port, at, ["--json", "claude"]);

		assert.equal(run.status, 0, run.stderr);

		if (step <= 9) {
			assert.equal(requestsAt(seen, "/claude"), 1, `claude checks ${step * 30} seconds after the first answer`);
			assert.equal(documentOf(run.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus"), undefined);
		}

		if (step === 11) {
			assert.equal(requestsAt(seen, "/claude"), 2);
			assert.equal(documentOf(run.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus")?.percentUsed, 88);
		}
	}
});

test("a weekly limit for one model that a good check gave as null appears within about five minutes once the provider reports it (pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply has the weekly limit for one model as null, so the
	// first good check does not save it; from the next check on the provider reports
	// it, as when the limit starts later. Answers arriving every half minute keep
	// every saved window fresh, so only a check counted from the last good check
	// finds it.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };
	let claudeRequests = 0;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			claudeRequests += 1;
			sendJson(response, 200, claudeRequests === 1 ? claudeBody : opusBody);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.deepEqual(
		documentOf(seeded.stdout).logins[0].windows.map((window) => window.id),
		["five_hour", "weekly"],
	);

	const env = { ...process.env, HOME: workspace.home };
	const fiveReset = T0 + 2 * 3_600_000;
	const weeklyReset = T0 + 3 * 24 * 3_600_000;

	// As in the test beside this one: an answer every half minute, each followed by
	// asking, and step ten on the boundary asserting no count.
	for (let step = 1; step <= 11; step += 1) {
		const at = T0 + step * 30_000;

		await saveAnswerReadings({
			login: "claude",
			windows: [
				{ id: "five_hour", percentUsed: 42, resetsAt: fiveReset },
				{ id: "weekly", percentUsed: 24, resetsAt: weeklyReset },
			],
			agentDirs: [workspace.agentDir],
			stateDir: workspace.stateDir,
			env,
			now: at,
		});

		const run = await runUsage(workspace, port, at, ["--json", "claude"]);

		assert.equal(run.status, 0, run.stderr);

		if (step <= 9) {
			assert.equal(requestsAt(seen, "/claude"), 1, `claude checks ${step * 30} seconds after the first check`);
		}

		if (step === 11) {
			assert.equal(requestsAt(seen, "/claude"), 2);
			assert.equal(documentOf(run.stdout).logins[0].windows.find((window) => window.id === "seven_day_opus")?.percentUsed, 88);
		}
	}
});

test("when a check and an answer cross, the printed windows keep the check's order with the newer reading in its place (pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();
	// The captured check reply with the weekly limit for one model added, so the
	// check prints three windows in five-hour, weekly, opus order.
	const opusBody = structuredClone(claudeBody);
	opusBody["seven_day_opus"] = { utilization: 88, resets_at: "2026-10-27T05:59:59.627930+00:00" };

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/claude") {
			sendJson(response, 200, opusBody);
		} else {
			bothGood(request, response);
		}
	});

	const env = { ...process.env, HOME: workspace.home };

	// One good check seeds the login, then a newer answer lands two minutes on at
	// 77% for the five-hour window, saved first: the two saved in the wrong order.
	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);

	await saveAnswerReadings({
		login: "claude",
		windows: [{ id: "five_hour", percentUsed: 77, resetsAt: Date.parse("2026-10-23T19:39:59.627Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0 + 120_000,
	});

	// A check asked for now at one minute on is the older reading for the five-hour
	// window and the newer one for the rest; its save waits on the lock while the
	// answer saves first, so the saving clock pinned separately below stands at the
	// answer's time, as in life. The printed windows keep the check's order, the
	// five-hour window showing the newer answer in the first place.
	const run = await runUsage(workspace, port, T0 + 60_000, ["--json", "--refresh", "claude"], {
		PI_CHAINS_USAGE_TEST_SAVE_NOW_MS: String(T0 + 120_000),
	});

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);

	const login = documentOf(run.stdout).logins[0];

	assert.deepEqual(
		login.windows.map((window) => window.id),
		["five_hour", "weekly", "seven_day_opus"],
	);
	assert.equal(login.windows[0].percentUsed, 77);
	assert.equal(login.windows[0].checkedAt, new Date(T0 + 120_000).toISOString());
	assert.equal(login.windows[1].percentUsed, 28);
	assert.ok(nearTime(login.windows[1].checkedAt, T0 + 60_000));
	assert.equal(login.windows[2].percentUsed, 88);
	assert.ok(nearTime(login.windows[2].checkedAt, T0 + 60_000));

	// In plain words, asked at the newer answer's time, the login is dated by its
	// first printed window, that newer five-hour reading, and the windows print in
	// the check's order.
	const plain = await runUsage(workspace, port, T0 + 120_000, ["claude"]);

	assert.equal(plain.status, 0, plain.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);
	assert.ok(plain.stdout.indexOf("five-hour:") < plain.stdout.indexOf("weekly:"), plain.stdout);
	assert.ok(plain.stdout.indexOf("weekly:") < plain.stdout.indexOf("weekly opus:"), plain.stdout);
	assert.match(plain.stdout, /checked 12:02/);
});

test("a saved reading stamped three hours ahead is replaced by the next good check (pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(bothGood);
	const env = { ...process.env, HOME: workspace.home };

	// One good check seeds the login: five-hour at 61%, stamped at T0.
	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(documentOf(seeded.stdout).logins[0].windows.find((window) => window.id === "five_hour")?.percentUsed, 61);

	// A clock that ran ahead stamps an answer three hours on at 99% and saves it;
	// the clock is then set back, so that saved time lies in the future and counts
	// as no time.
	await saveAnswerReadings({
		login: "claude",
		windows: [{ id: "five_hour", percentUsed: 99, resetsAt: Date.parse("2026-10-23T19:39:59.627Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0 + 3 * 3_600_000,
	});

	// Asked at the set-back time, the login is checked and the next good check's
	// number replaces the future-stamped one, at the check's own time.
	const run = await runUsage(workspace, port, T0 + 30_000, ["--json", "claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);

	const login = documentOf(run.stdout).logins[0];
	const fiveHour = login.windows.find((window) => window.id === "five_hour");

	assert.equal(fiveHour?.percentUsed, 61);
	assert.ok(fiveHour !== undefined && nearTime(fiveHour.checkedAt, T0 + 30_000), "the future-stamped reading was not replaced at the check's time");
	assert.ok(login.check.checkedAt !== undefined && nearTime(login.check.checkedAt, T0 + 30_000));
});

test("a saved reading stamped a few minutes ahead is replaced by the next good check (pi-chains-okq.24.15)", async () => {
	const workspace = makeWorkspace();

	const { port, seen } = await startStandIn(bothGood);
	const env = { ...process.env, HOME: workspace.home };

	// One good check seeds the login: five-hour at 61%, stamped at T0.
	const seeded = await runUsage(workspace, port, T0, ["--json", "claude"]);

	assert.equal(seeded.status, 0, seeded.stderr);
	assert.equal(documentOf(seeded.stdout).logins[0].windows.find((window) => window.id === "five_hour")?.percentUsed, 61);

	// As in the three-hours-ahead test beside this one, but the clock ran only four
	// minutes fast: the future stamp still counts as no time, however short the
	// distance, so asking at the set-back time checks and replaces it at once.
	await saveAnswerReadings({
		login: "claude",
		windows: [{ id: "five_hour", percentUsed: 99, resetsAt: Date.parse("2026-10-23T19:39:59.627Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0 + 240_000,
	});

	const run = await runUsage(workspace, port, T0 + 30_000, ["--json", "claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);

	const login = documentOf(run.stdout).logins[0];
	const fiveHour = login.windows.find((window) => window.id === "five_hour");

	assert.equal(fiveHour?.percentUsed, 61);
	assert.ok(fiveHour !== undefined && nearTime(fiveHour.checkedAt, T0 + 30_000), "the future-stamped reading was not replaced at the check's time");

	// The replacing check's history line names no previous sighting: the sighting it
	// replaced was stamped ahead of the clock and counts as no time there either.
	const fiveLines = historyLinesOf(workspace).filter((line) => line.windowId === "five_hour");

	assert.equal(fiveLines.at(-1)?.previousPercentLastSeenAt, null);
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

	// Just before the five minutes are over, asked to check now: still parked, so no request.
	const before = await runUsage(workspace, port, T0 + 295_000, ["--json", "--refresh"]);

	assert.equal(before.status, 0, before.stderr);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(documentOf(before.stdout).logins[0].check.state, "failed");

	// Just after they are over, the next asker checks again: exactly one new request, which is refused again.
	const after = await runUsage(workspace, port, T0 + 310_000, ["--json", "--refresh"]);

	assert.equal(after.status, 0, after.stderr);
	assert.equal(requestsAt(seen, "/claude"), 2);
	assert.equal(documentOf(after.stdout).logins[0].check.state, "failed");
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

test("leaving a provider out with --except lists only the other login and sends the one left out no request, asked for by name too (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	// The control: with nothing left out, both logins are asked for.
	assert.equal((await runUsage(workspace, port, T0, ["--json"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);
	assert.equal(requestsAt(seen, "/opencode"), 1);
	seen.length = 0;

	// Past a minute, both logins would be checked again; the one left out is neither listed nor asked for.
	const excepted = await runUsage(workspace, port, T0 + 90_000, ["--json", "--except", "claude"]);

	assert.equal(excepted.status, 0, excepted.stderr);
	assert.deepEqual(
		documentOf(excepted.stdout).logins.map((login) => login.id),
		["opencode-go"],
	);
	assert.equal(requestsAt(seen, "/claude"), 0, "the provider left out received a request");
	assert.equal(requestsAt(seen, "/opencode"), 1);

	// Asked for by name and left out at once, it is simply absent, and nothing is asked for at all.
	seen.length = 0;

	const byName = await runUsage(workspace, port, T0 + 180_000, ["--json", "claude", "--except", "claude"]);

	assert.equal(byName.status, 0, byName.stderr);
	assert.deepEqual(documentOf(byName.stdout).logins, []);
	assert.equal(requestsAt(seen, "/claude"), 0, "the provider left out received a request");
	assert.equal(requestsAt(seen, "/opencode"), 0, "an unasked login was checked");
});

test("--no-wait with a provider left out leaves no later check of it behind (pi-chains-okq.24.16)", async () => {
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
	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "--no-wait", "--except", "claude"]);

	assert.equal(run.status, 0, run.stderr);
	assert.ok(Date.now() - started < 800, "the no-wait run waited for the check");
	assert.deepEqual(
		documentOf(run.stdout).logins.map((login) => login.id),
		["opencode-go"],
	);
	assert.ok(nearTime(documentOf(run.stdout).logins[0].windows[0].checkedAt, T0), "the no-wait run did not print the saved numbers");

	// Wait for the detached check of the other provider to land; the one left out must never be asked for.
	await waitFor(() => requestsAt(seen, "/opencode") === 1, "the detached check of the other provider");
	await waitFor(async () => {
		const after = await runUsage(workspace, port, T0 + 90_000, ["--json", "opencode-go"]);

		return nearTime(documentOf(after.stdout).logins[0].windows[0].checkedAt, T0 + 90_000);
	}, "the detached check to save its numbers");
	assert.equal(requestsAt(seen, "/claude"), 0, "the detached check asked the provider left out");
});

test("the saved numbers of a provider left out are still there when it is asked for again (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);

	assert.equal((await runUsage(workspace, port, T0, ["--json", "claude"])).status, 0);
	assert.equal(requestsAt(seen, "/claude"), 1);

	const excepted = await runUsage(workspace, port, T0 + 90_000, ["--json", "--except", "claude"]);

	assert.equal(excepted.status, 0, excepted.stderr);
	assert.deepEqual(
		documentOf(excepted.stdout).logins.map((login) => login.id),
		["opencode-go"],
	);

	// Asked for again while its saved numbers are still fresh, Claude answers from them: the check that
	// would have replaced them has not run, so the time and number are the seeded ones and no request is made.
	const again = await runUsage(workspace, port, T0 + 30_000, ["--json", "claude"]);

	assert.equal(again.status, 0, again.stderr);

	const [claude] = documentOf(again.stdout).logins;

	assert.equal(claude.id, "claude");
	assert.equal(claude.windows.find((window) => window.id === "five_hour")?.percentUsed, 61);
	assert.ok(nearTime(claude.windows[0].checkedAt, T0));
	assert.equal(requestsAt(seen, "/claude"), 1, "Claude was checked again instead of answering from its saved numbers");
});

test("leaving out a provider with no login and an unknown provider each give a normal answer (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	// No Gemini login stands in this workspace, and no provider answers to "no-such-provider":
	// either left out changes nothing and refuses nothing.
	for (const provider of ["gemini", "no-such-provider"]) {
		const run = await runUsage(workspace, port, T0, ["--json", "--except", provider]);

		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(
			documentOf(run.stdout).logins.map((login) => login.id),
			["claude", "opencode-go"],
			`leaving out ${provider} changed the answer`,
		);
	}
});

test("--except with nothing after it is refused with the usage line (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const { port } = await startStandIn(bothGood);

	for (const args of [["--json", "--except"], ["--json", "--except="]]) {
		const run = await runUsage(workspace, port, T0, args);

		assert.notEqual(run.status, 0, `${args.join(" ")} was accepted`);
		assert.match(run.stderr, /--except needs a provider/);
		assert.match(run.stderr, /Usage: pi-chains-usage/);
	}
});

test("a caller of the reader module can leave a provider out with exceptProviders (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const { port, seen } = await startStandIn(bothGood);
	const env = runEnv(workspace, port, T0);

	const document = await getUsage({
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0,
		exceptProviders: ["claude"],
	});

	assert.deepEqual(
		document.logins.map((login) => login.id),
		["opencode-go"],
	);
	assert.equal(requestsAt(seen, "/claude"), 0, "the provider left out received a request");
	assert.equal(requestsAt(seen, "/opencode"), 1);

	const byName = await getUsage({
		logins: ["claude"],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: T0 + 90_000,
		exceptProviders: ["claude"],
	});

	assert.deepEqual(byName.logins, []);
	assert.equal(requestsAt(seen, "/claude"), 0, "the provider left out received a request");
});

test("leaving out a provider whose key stands as a command runs no key command for it (pi-chains-okq.24.16)", async () => {
	const workspace = makeWorkspace();
	const keyStarted = join(workspace.dir, "key-started.txt");

	addAuthEntries(workspace, {
		"opencode-go": {
			type: "api_key",
			key: `!printf 'started\\n' >> '${keyStarted}'; printf '%s' '${SECRET_GO_KEY}'`,
		},
	});

	const { port, seen } = await startStandIn(bothGood);

	// The control: asked for, the login is checked with the key the command prints.
	const control = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.equal(control.status, 0, control.stderr);
	assert.equal(documentOf(control.stdout).logins[0].check.state, "good");
	assert.ok(existsSync(keyStarted), "the control run did not run the key command");
	rmSync(keyStarted, { force: true });
	seen.length = 0;

	const excepted = await runUsage(workspace, port, T0 + 90_000, ["--json", "--except", "opencode-go"]);

	assert.equal(excepted.status, 0, excepted.stderr);
	assert.deepEqual(
		documentOf(excepted.stdout).logins.map((login) => login.id),
		["claude"],
	);
	assert.ok(!existsSync(keyStarted), "the key command ran for a provider left out");
	assert.equal(requestsAt(seen, "/opencode"), 0);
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
	// timing rules, it never shortens them, so still no request.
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

test("a damaged pi login file is told to a caller of the reader module, not read as an empty list of logins (pi-chains-okq.24.6)", async () => {
	const workspace = makeWorkspace();

	writeFileSync(join(workspace.agentDir, "auth.json"), "{not json");

	const env = { ...process.env, HOME: workspace.home };

	await assert.rejects(
		getUsage({ agentDirs: [workspace.agentDir], stateDir: workspace.stateDir, env }),
		/auth\.json.*not valid JSON/,
	);
	await assert.rejects(findKnownLogins({ agentDirs: [workspace.agentDir], env }), /auth\.json.*not valid JSON/);
});

test("abortOpenUsageChecks stops a check that never answers at once and saves nothing for it (pi-chains-okq.24.6)", async () => {
	const workspace = makeWorkspace();

	// A stand-in service that never answers: it settles only when the fetch's own signal
	// fires, as a stalled real fetch does when aborted.
	let markStarted: (() => void) | undefined;

	const started = new Promise<void>((resolve) => {
		markStarted = resolve;
	});

	const hangingFetch: typeof fetch = (_input, init) =>
		new Promise<Response>((_resolve, reject) => {
			markStarted?.();
			init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
		});

	const pending = getUsage({
		logins: ["opencode-go"],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env: { ...process.env, HOME: workspace.home, PI_CHAINS_SECURITY_PROGRAM: workspace.securityProgram },
		fetchImpl: hangingFetch,
		timeoutMs: 60_000,
	});

	await started;

	const stoppedAt = Date.now();
	abortOpenUsageChecks();
	const document = await pending;

	assert.ok(Date.now() - stoppedAt < 2000, "the stopped check did not settle at once");
	assert.equal(document.logins.length, 1);
	assert.equal(document.logins[0].windows.length, 0);
	assert.equal(document.logins[0].check.state, "failed");

	// Nothing was saved for the stopped check: a later caller still sees no numbers for the
	// login, rather than a failure written over them at stop time.
	const saved: unknown = existsSync(workspace.savedFile) ? JSON.parse(readFileSync(workspace.savedFile, "utf8")) : {};

	assert.ok(isRecord(saved));
	assert.ok(!isRecord(saved.logins) || !("opencode-go" in saved.logins), "the stopped check saved a reading");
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
		// A skipped test's afterEach hook does not run, so the stand-in service this
		// test started would hold the test process open forever: clean up here, so the
		// skip is where the run ends.
		await cleanupLive();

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

	for (const option of ["--json", "--no-wait", "--refresh", "--except", "--agent-dir"]) {
		assert.ok(readme.includes(option), `the README does not describe the option ${option}`);
	}
});

/** usage-bar's captured `agy usage --json` reply, kept as a fixture file as they stand. */
const agyFixturePath = join(root, "tests", "fixtures", "agy-usage.json");

/** usage-bar's captured `muse usage --json` reply, kept as a fixture file as it stands. */
const museFixturePath = join(root, "tests", "fixtures", "muse-usage.json");

/** A stand-in `agy` that records how it was run beside itself, then prints the captured reply. */
const agyGoodScript = [
	`printf '%s\\n' "$@" > "$(dirname "$0")/agy-args.txt"`,
	`printf '%s' "$AGY_CLI_DISABLE_AUTO_UPDATE" > "$(dirname "$0")/agy-auto-update.txt"`,
	`stdin=$(cat); printf '%s' "$stdin" > "$(dirname "$0")/agy-stdin.txt"`,
	`printf '%s' "$(pwd)" > "$(dirname "$0")/agy-cwd.txt"`,
	`cat '${agyFixturePath}'`,
].join("\n");

/** A stand-in `muse` that records how it was run beside itself, then prints the captured reply. */
const museGoodScript = [
	`printf '%s\\n' "$@" > "$(dirname "$0")/muse-args.txt"`,
	`printf '%s' "$MUSE_NO_AUTO_UPDATE" > "$(dirname "$0")/muse-no-auto-update.txt"`,
	`printf '%s' "$MUSE_LOGIN" > "$(dirname "$0")/muse-login.txt"`,
	`stdin=$(cat); printf '%s' "$stdin" > "$(dirname "$0")/muse-stdin.txt"`,
	`cat '${museFixturePath}'`,
].join("\n");

/** A stand-in program body that hangs after starting a child of its own, recording both process ids beside itself. */
const hangingProgram = (name: string): string =>
	[
		`printf '%s' "$$" > "$(dirname "$0")/${name}.pid"`,
		"sleep 60 &",
		`printf '%s' "$!" > "$(dirname "$0")/${name}-child.pid"`,
		"wait",
	].join("\n");

/** Rewrite one stand-in program's body, as a test changes what the program does between runs. */
const rewriteProgram = (path: string, body: string): void => {
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
};

/** The process id named in one record file, or undefined when the file holds none. */
const pidIn = (path: string): number | undefined => {
	const pid = Number(readFileSync(path, "utf8"));

	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

/** Whether a process still exists. */
const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);

		return true;
	} catch {
		return false;
	}
};

test("Gemini and Muse Code are read through their makers' programs, with their windows and reset times", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true, agyScript: agyGoodScript, museScript: museGoodScript });
	const { port } = await startStandIn(bothGood);

	const json = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(json.status, 0, json.stderr);

	const document = documentOf(json.stdout);

	assert.deepEqual(
		document.logins.map((login) => login.id),
		["claude", "opencode-go", "gemini", "muse"],
	);

	const [, , gemini, muse] = document.logins;

	assert.equal(gemini.provider, "gemini");
	assert.deepEqual(gemini.piLogins, ["antigravity"]);
	assert.equal(gemini.plan, null);
	assert.equal(gemini.watchWindowId, "weekly");
	assert.deepEqual(
		gemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 0, "2026-12-20T20:50:45.000Z"]],
	);
	assert.equal(gemini.check.state, "good");

	assert.equal(muse.provider, "muse");
	assert.deepEqual(muse.piLogins, ["muse-sdk"]);
	assert.equal(muse.plan, "Everyday Usage");
	assert.equal(muse.watchWindowId, "five_hour");
	assert.deepEqual(
		muse.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 10, "2026-12-21T17:37:54.000Z"],
			["weekly", 13, "2026-12-28T00:00:00.000Z"],
		],
	);
	assert.equal(muse.check.state, "good");
	assert.ok(holdsNoSecret(json.stdout), "the JSON output holds a planted credential");

	// Each run took no input, started no update and no sign-in, and ran the maker's usage command.
	assert.equal(readFileSync(join(workspace.dir, "agy-args.txt"), "utf8"), "usage\n--json\n");
	assert.equal(readFileSync(join(workspace.dir, "agy-auto-update.txt"), "utf8"), "true");
	assert.equal(readFileSync(join(workspace.dir, "agy-stdin.txt"), "utf8"), "");
	assert.equal(readFileSync(join(workspace.dir, "muse-args.txt"), "utf8"), "usage\n--json\n");
	assert.equal(readFileSync(join(workspace.dir, "muse-no-auto-update.txt"), "utf8"), "1");
	assert.equal(readFileSync(join(workspace.dir, "muse-login.txt"), "utf8"), "0");
	assert.equal(readFileSync(join(workspace.dir, "muse-stdin.txt"), "utf8"), "");

	// agy ran in a private temporary folder of the reader's own, never the caller's folder, and the folder was removed afterwards.
	const agyCwd = readFileSync(join(workspace.dir, "agy-cwd.txt"), "utf8");

	assert.ok(agyCwd.split("/").pop()?.startsWith("pi-chains-usage-"), `agy ran in ${agyCwd}`);
	assert.notEqual(agyCwd, workspace.dir);
	assert.ok(!existsSync(agyCwd), `agy's working folder ${agyCwd} was left behind`);

	const history = historyLinesOf(workspace);

	assert.ok(history.some((line) => line.loginId === "gemini" && line.windowId === "weekly" && line.percentUsed === 0));
	assert.ok(history.some((line) => line.loginId === "muse" && line.windowId === "five_hour" && line.percentUsed === 10));
	assert.ok(holdsNoSecret(historyTextOf(workspace)), "the history holds a planted credential");

	const plain = await runUsage(workspace, port, T0, []);

	assert.equal(plain.status, 0, plain.stderr);
	assert.ok(plain.stdout.includes("Gemini (antigravity)"), plain.stdout);
	assert.ok(plain.stdout.includes("weekly: 0% used · resets 20 Dec 20:50"), plain.stdout);
	assert.ok(plain.stdout.includes("Muse Code (muse-sdk) · plan Everyday Usage"), plain.stdout);
	assert.ok(plain.stdout.includes("five-hour: 10% used · resets 21 Dec 17:37"), plain.stdout);
	assert.ok(plain.stdout.includes("weekly: 13% used · resets 28 Dec 00:00"), plain.stdout);
	assert.ok(holdsNoSecret(plain.stdout), "the plain output holds a planted credential");
});

test("leaving out Gemini, Muse Code and Claude starts neither agy, muse nor security (pi-chains-okq.24.16)", async () => {
	// Stand-in programs that record every start beside themselves, then answer as the real ones do.
	const recordingAgy = [`printf 'started\\n' >> "$(dirname "$0")/agy-started.txt"`, agyGoodScript].join("\n");
	const recordingMuse = [`printf 'started\\n' >> "$(dirname "$0")/muse-started.txt"`, museGoodScript].join("\n");
	const workspace = makeWorkspace({ geminiAndMuse: true, agyScript: recordingAgy, museScript: recordingMuse });

	const keychainBody = JSON.stringify({
		claudeAiOauth: { accessToken: SECRET_KEYCHAIN_TOKEN, expiresAt: T0 + 7 * 24 * 3_600_000, subscriptionType: "max" },
	});

	rewriteProgram(
		workspace.securityProgram,
		[`printf 'started\\n' >> "$(dirname "$0")/security-started.txt"`, `printf '%s' '${keychainBody}'`].join("\n"),
	);

	const { port, seen } = await startStandIn(bothGood);
	const startedFiles = ["agy-started.txt", "muse-started.txt", "security-started.txt"].map((name) => join(workspace.dir, name));

	// The control: asked for, each of the three programs is started.
	const control = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(control.status, 0, control.stderr);
	assert.deepEqual(
		documentOf(control.stdout).logins.map((login) => login.id),
		["claude", "opencode-go", "gemini", "muse"],
	);

	for (const file of startedFiles) {
		assert.ok(existsSync(file), `the control run did not start the program recording ${file}`);
		rmSync(file, { force: true });
	}

	seen.length = 0;

	// Past a minute, all four would be checked again; the three left out start nothing and are not listed.
	const excepted = await runUsage(workspace, port, T0 + 90_000, [
		"--json",
		"--except",
		"gemini",
		"--except",
		"muse",
		"--except",
		"claude",
	]);

	assert.equal(excepted.status, 0, excepted.stderr);
	assert.deepEqual(
		documentOf(excepted.stdout).logins.map((login) => login.id),
		["opencode-go"],
	);

	for (const file of startedFiles) {
		assert.ok(!existsSync(file), `a program was started for a provider left out: ${file}`);
	}

	assert.equal(requestsAt(seen, "/claude"), 0);
	assert.equal(requestsAt(seen, "/opencode"), 1);
});

test("a hanging vendor program is stopped with its child at the time limit and the last good numbers stay", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true, agyScript: agyGoodScript, museScript: museGoodScript });
	const { port } = await startStandIn(bothGood);

	const good = await runUsage(workspace, port, T0, ["--json", "gemini", "muse"]);

	assert.equal(good.status, 0, good.stderr);
	assert.ok(documentOf(good.stdout).logins.every((login) => login.check.state === "good"));

	assert.ok(workspace.agyProgram !== undefined && workspace.museProgram !== undefined);
	rewriteProgram(workspace.agyProgram, hangingProgram("agy"));
	rewriteProgram(workspace.museProgram, hangingProgram("muse"));

	const hung = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini", "muse"]);

	assert.equal(hung.status, 0, hung.stderr);

	const [gemini, muse] = documentOf(hung.stdout).logins;

	assert.equal(gemini.check.state, "failed");
	assert.equal(gemini.check.reason, "agy did not answer in time");
	assert.deepEqual(
		gemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 0, "2026-12-20T20:50:45.000Z"]],
	);
	assert.equal(muse.check.state, "failed");
	assert.equal(muse.check.reason, "muse did not answer in time");
	assert.deepEqual(
		muse.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 10, "2026-12-21T17:37:54.000Z"],
			["weekly", 13, "2026-12-28T00:00:00.000Z"],
		],
	);

	for (const name of ["agy", "muse"]) {
		const pid = pidIn(join(workspace.dir, `${name}.pid`));
		const childPid = pidIn(join(workspace.dir, `${name}-child.pid`));

		assert.ok(pid !== undefined && childPid !== undefined, `the hanging ${name} recorded no process ids`);

		try {
			await waitFor(() => !alive(pid) && !alive(childPid), `the hanging ${name} and its child to be stopped`);
		} finally {
			try {
				process.kill(-pid, "SIGKILL");
			} catch {
				// Already stopped, which is the point of the test.
			}
		}
	}
});

test("a missing program, a signed-out program and an account-verification program are each reported signed out in the reader's own words", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	const missingEnv = {
		PI_CHAINS_AGY_PROGRAM: join(workspace.dir, "no-such-agy"),
		PI_CHAINS_MUSE_PROGRAM: join(workspace.dir, "no-such-muse"),
	};

	const missing = await runUsage(workspace, port, T0, ["--json", "gemini", "muse"], missingEnv);

	assert.equal(missing.status, 0, missing.stderr);

	const [missingGemini, missingMuse] = documentOf(missing.stdout).logins;

	assert.equal(missingGemini.check.state, "signed-out");
	assert.equal(missingGemini.check.reason, "no agy program found");
	assert.deepEqual(missingGemini.windows, []);
	assert.equal(missingMuse.check.state, "signed-out");
	assert.equal(missingMuse.check.reason, "no muse program found");
	assert.deepEqual(missingMuse.windows, []);

	// Signed out: agy complains on standard error and muse on standard error too; neither complaint is shown or saved.
	const agy = writeStandInProgram(workspace.dir, "agy-signed-out", "printf 'Error: not signed in to agy SECRET-LINK-MARKER\\n' >&2\nexit 1");
	const muse = writeStandInProgram(workspace.dir, "muse-signed-out", "printf '%s\\n' 'muse usage: not logged in: run muse login first' >&2\nexit 1");

	const signedOut = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini", "muse"], {
		PI_CHAINS_AGY_PROGRAM: agy,
		PI_CHAINS_MUSE_PROGRAM: muse,
	});

	assert.equal(signedOut.status, 0, signedOut.stderr);

	const [signedOutGemini, signedOutMuse] = documentOf(signedOut.stdout).logins;

	assert.equal(signedOutGemini.check.state, "signed-out");
	assert.equal(signedOutGemini.check.reason, "agy is not signed in");
	assert.equal(signedOutMuse.check.state, "signed-out");
	assert.equal(signedOutMuse.check.reason, "muse is not signed in");
	assert.ok(!signedOut.stdout.includes("not signed in to agy"), "the program's own complaint reached the answer");
	assert.ok(!signedOut.stdout.includes("SECRET-LINK-MARKER"), "the signed-out output reached the answer");
	assert.ok(!readFileSync(workspace.savedFile, "utf8").includes("SECRET-LINK-MARKER"), "the signed-out output reached the saved file");
	assert.ok(!historyTextOf(workspace).includes("SECRET-LINK-MARKER"), "the signed-out output reached the history");

	// Account verification: agy prints the demand and a personal sign-in link; the link stays in neither the answer nor the saved files.
	rewriteProgram(
		agy,
		"printf '%s\\n' 'Account verification is required: https://example.test/verify/SECRET-VERIFICATION-LINK'\nexit 1",
	);

	const verification = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(verification.status, 0, verification.stderr);

	const [verificationGemini] = documentOf(verification.stdout).logins;

	assert.equal(verificationGemini.check.state, "signed-out");
	assert.equal(verificationGemini.check.reason, "agy wants the account verified");
	assert.ok(!verification.stdout.includes("SECRET-VERIFICATION-LINK"), "the verification link reached the answer");
	assert.ok(!verification.stdout.includes("Account verification is required"), "the program's own words reached the answer");
	assert.ok(!readFileSync(workspace.savedFile, "utf8").includes("SECRET-VERIFICATION-LINK"), "the verification link reached the saved file");
	assert.ok(!historyTextOf(workspace).includes("SECRET-VERIFICATION-LINK"), "the verification link reached the history");

	// A muse reply with no allowance is no Muse Code sign-in to show.
	rewriteProgram(muse, `printf '%s' '{"schemaVersion":1,"allowance":null,"reason":null,"hint":null}'`);

	const noAllowance = await runUsage(workspace, port, T0, ["--json", "--refresh", "muse"], { PI_CHAINS_MUSE_PROGRAM: muse });

	assert.equal(noAllowance.status, 0, noAllowance.stderr);

	const [noAllowanceMuse] = documentOf(noAllowance.stdout).logins;

	assert.equal(noAllowanceMuse.check.state, "signed-out");
	assert.equal(noAllowanceMuse.check.reason, "muse reports no allowance");
});

test("both programs are found in their fixed places with PATH set to /usr/bin:/bin", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	const binDir = join(workspace.home, ".local", "bin");

	mkdirSync(binDir, { recursive: true });
	writeStandInProgram(binDir, "agy", `cat '${agyFixturePath}'`);
	writeStandInProgram(binDir, "muse", `cat '${museFixturePath}'`);

	const run = await runUsage(workspace, port, T0, ["--json", "gemini", "muse"], {
		PATH: "/usr/bin:/bin",
		PI_CHAINS_AGY_PROGRAM: undefined,
		PI_CHAINS_MUSE_PROGRAM: undefined,
	});

	assert.equal(run.status, 0, run.stderr);

	const [gemini, muse] = documentOf(run.stdout).logins;

	assert.equal(gemini.check.state, "good");
	assert.deepEqual(
		gemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 0, "2026-12-20T20:50:45.000Z"]],
	);
	assert.equal(muse.check.state, "good");
	assert.equal(muse.windows[0].percentUsed, 10);
});

test("a certificate failure from agy is a failed check, not an account verification", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	// The review reproduced this with the real agy behind a proxy holding an untrusted certificate: Go words every TLS failure as "tls: failed to verify certificate", which is the network's fault, not the account's.
	const agy = writeStandInProgram(
		workspace.dir,
		"agy-tls",
		`printf '%s\\n' 'Error: Eligibility check failed: Post "https://example.test/usage": tls: failed to verify certificate: x509: certificate signed by unknown authority' >&2\nexit 1`,
	);

	const run = await runUsage(workspace, port, T0, ["--json", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(run.status, 0, run.stderr);

	const [gemini] = documentOf(run.stdout).logins;

	assert.equal(gemini.check.state, "failed");
	assert.equal(gemini.check.reason, "agy usage failed");
	assert.ok(!run.stdout.includes("failed to verify certificate"), "the program's own complaint reached the answer");
	assert.ok(!run.stdout.includes("unknown authority"), "the program's own complaint reached the answer");
});

test("a verification demand is read as signed out even when agy then hangs, and when its reply carries no groups", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	const agy = writeStandInProgram(
		workspace.dir,
		"agy-demand",
		"printf '%s\\n' 'Account verification is required: https://example.test/verify/SECRET-DEMAND-LINK'\nsleep 30",
	);

	const hanging = await runUsage(workspace, port, T0, ["--json", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(hanging.status, 0, hanging.stderr);

	const [hangingGemini] = documentOf(hanging.stdout).logins;

	assert.equal(hangingGemini.check.state, "signed-out");
	assert.equal(hangingGemini.check.reason, "agy wants the account verified");
	assert.ok(!hanging.stdout.includes("SECRET-DEMAND-LINK"), "the verification link reached the answer");

	// The demand riding in a reply's response text, with no groups at all, is still the demand.
	rewriteProgram(
		agy,
		`printf '%s' '{"status":"SUCCESS","response":"Account verification is required: https://example.test/verify/SECRET-DEMAND-LINK","command":{"name":"usage","data":{}}}'`,
	);

	const noGroups = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(noGroups.status, 0, noGroups.stderr);

	const [noGroupsGemini] = documentOf(noGroups.stdout).logins;

	assert.equal(noGroupsGemini.check.state, "signed-out");
	assert.equal(noGroupsGemini.check.reason, "agy wants the account verified");
	assert.ok(!noGroups.stdout.includes("SECRET-DEMAND-LINK"), "the verification link reached the answer");
	assert.ok(!readFileSync(workspace.savedFile, "utf8").includes("SECRET-DEMAND-LINK"), "the verification link reached the saved file");
});

test("Gemini and Muse Code show when their makers' programs are installed, whether or not pi names them", async () => {
	// No antigravity or muse-sdk entry in this workspace's auth.json at all: the installed programs alone must carry the logins, as usage-bar runs them without asking pi.
	const workspace = makeWorkspace({ agyScript: agyGoodScript, museScript: museGoodScript });
	const { port } = await startStandIn(bothGood);

	const run = await runUsage(workspace, port, T0, ["--json", "gemini", "muse"]);

	assert.equal(run.status, 0, run.stderr);

	const [gemini, muse] = documentOf(run.stdout).logins;

	assert.equal(gemini.check.state, "good");
	assert.deepEqual(gemini.piLogins, ["antigravity"]);
	assert.equal(muse.check.state, "good");
	assert.deepEqual(muse.piLogins, ["muse-sdk"]);
});

test("Gemini's buckets: the other group is ignored, a disabled bucket is left out, an epoch reset is unknown, and an API-key sign-in is signed out", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true, agyScript: agyGoodScript });
	const { port } = await startStandIn(bothGood);

	assert.ok(workspace.agyProgram !== undefined);

	// usage-bar's worked example, with its expected numbers: the Claude group at 0% remaining is not Gemini's, and Gemini's 0.25/0.6 remaining mean 75%/40% used.
	rewriteProgram(
		workspace.agyProgram,
		`printf '%s' '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Claude and GPT Models","buckets":[{"id":"other-five","window":"five_hour","remaining_fraction":0,"reset_time":"2026-12-14T00:00:00Z"},{"id":"other-weekly","window":"weekly","remaining_fraction":0,"reset_time":"2026-12-21T00:00:00Z"}]},{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.6,"reset_time":"2026-12-20T20:50:45Z"},{"id":"gemini-five","window":"five_hour","remaining_fraction":0.25,"reset_time":"2026-12-13T23:50:45Z"}]}]}}}'`,
	);

	const both = await runUsage(workspace, port, T0, ["--json", "gemini"]);

	assert.equal(both.status, 0, both.stderr);

	const [bothGemini] = documentOf(both.stdout).logins;

	assert.equal(bothGemini.check.state, "good");
	assert.equal(bothGemini.watchWindowId, "weekly");
	assert.deepEqual(
		bothGemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 75, "2026-12-13T23:50:45.000Z"],
			["weekly", 40, "2026-12-20T20:50:45.000Z"],
		],
	);

	rewriteProgram(
		workspace.agyProgram,
		`printf '%s' '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"five_hour","remaining_fraction":1,"disabled":true},{"window":"weekly","remaining_fraction":0.5,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}'`,
	);

	// A minute on, not the same pinned time: a reading stamped before the saved windows
	// is older than them and leaves them standing, however late it is saved, so a later
	// run in this test pins a later time.
	const disabled = await runUsage(workspace, port, T0 + 60_000, ["--json", "--refresh", "gemini"]);

	assert.equal(disabled.status, 0, disabled.stderr);

	const [disabledGemini] = documentOf(disabled.stdout).logins;

	assert.deepEqual(
		disabledGemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 50, null]],
	);

	rewriteProgram(
		workspace.agyProgram,
		`printf '%s' '{"status":"ERROR","error":"usage is unavailable when signed in with a Gemini API key"}'`,
	);

	const apiKey = await runUsage(workspace, port, T0 + 120_000, ["--json", "--refresh", "gemini"]);

	assert.equal(apiKey.status, 0, apiKey.stderr);

	const [apiKeyGemini] = documentOf(apiKey.stdout).logins;

	assert.equal(apiKeyGemini.check.state, "signed-out");
	assert.equal(apiKeyGemini.check.reason, "agy has no usage for an API-key sign-in");
});

test("a proxy asking for its own login is a failed check, and a too-old agy has no usage command", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	// The review reproduced this with the real agy behind HTTPS_PROXY answering 407 (and 511): the proxy needs its own login, which is the network's business, not the person's Google sign-in. Go words the failure as a Post to an address, so the transport shape is told apart from sign-in wording before any of it is matched.
	const agy = writeStandInProgram(
		workspace.dir,
		"agy-proxy",
		`printf '%s\\n' 'Error: Eligibility check failed: Post "https://example.test/loadCodeAssist": Proxy Authentication Required' >&2\nexit 1`,
	);

	const proxy407 = await runUsage(workspace, port, T0, ["--json", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(proxy407.status, 0, proxy407.stderr);

	const [proxyGemini] = documentOf(proxy407.stdout).logins;

	assert.equal(proxyGemini.check.state, "failed");
	assert.equal(proxyGemini.check.reason, "agy usage failed");
	assert.ok(!proxy407.stdout.includes("Proxy Authentication Required"), "the program's own complaint reached the answer");

	rewriteProgram(
		agy,
		`printf '%s\\n' 'Error: Eligibility check failed: Post "https://example.test/loadCodeAssist": 511 Network Authentication Required' >&2\nexit 1`,
	);

	const proxy511 = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(proxy511.status, 0, proxy511.stderr);

	const [proxy511Gemini] = documentOf(proxy511.stdout).logins;

	assert.equal(proxy511Gemini.check.state, "failed");
	assert.equal(proxy511Gemini.check.reason, "agy usage failed");

	// An agy too old to have the usage command is signed out for want of the command, with that said — not told as a sign-in that is missing.
	rewriteProgram(agy, "printf '%s\\n' 'Error: unknown flag: --json' >&2\nexit 1");

	const tooOld = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(tooOld.status, 0, tooOld.stderr);

	const [tooOldGemini] = documentOf(tooOld.stdout).logins;

	assert.equal(tooOldGemini.check.state, "signed-out");
	assert.equal(tooOldGemini.check.reason, "this agy has no usage command");
});

test("a muse reset time beyond the calendar is kept with its reset unknown, and the command still answers", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	const muse = writeStandInProgram(
		workspace.dir,
		"muse-huge-reset",
		`printf '%s' '{"schemaVersion":1,"allowance":{"tier":"Muse Code Everyday Usage","window":{"usedPercent":10,"resetsAtMs":100000000000000000},"weekly":{"usedPercent":13,"resetsAtMs":1798416000000},"asOfMs":1797867124650,"source":"mint"},"reason":null,"hint":null}'`,
	);

	const run = await runUsage(workspace, port, T0, ["--json", "muse"], { PI_CHAINS_MUSE_PROGRAM: muse });

	assert.equal(run.status, 0, run.stderr);

	const [museLogin] = documentOf(run.stdout).logins;

	assert.equal(museLogin.check.state, "good");
	assert.deepEqual(
		museLogin.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 10, null],
			["weekly", 13, "2026-12-28T00:00:00.000Z"],
		],
	);
});

test("a program that exits leaving a background child holding its output still gives its answer", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	const agy = writeStandInProgram(workspace.dir, "agy-background", `sleep 8 &\ncat '${agyFixturePath}'`);

	const run = await runUsage(workspace, port, T0, ["--json", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

	assert.equal(run.status, 0, run.stderr);

	const [gemini] = documentOf(run.stdout).logins;

	assert.equal(gemini.check.state, "good");
	assert.deepEqual(
		gemini.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 0, "2026-12-20T20:50:45.000Z"]],
	);
});

test("a descendant that leaves the program's group holding its output cannot hold the run past the time limit", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);

	// The child puts itself in a new session (its own group) and sleeps holding the inherited output pipe; the parent then hangs in its own group. The run must still settle at its limit.
	const agy = writeStandInProgram(
		workspace.dir,
		"agy-setsid",
		`python3 -c 'import os, time; os.setsid(); time.sleep(6)' &\nsleep 30`,
	);

	const started = Date.now();
	const run = await runUsage(workspace, port, T0, ["--json", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });
	const elapsed = Date.now() - started;

	assert.equal(run.status, 0, run.stderr);

	const [gemini] = documentOf(run.stdout).logins;

	assert.equal(gemini.check.state, "failed");
	assert.equal(gemini.check.reason, "agy did not answer in time");
	assert.ok(elapsed < 4500, `the run took ${elapsed}ms, past its limit, held by a descendant outside the group`);
});

test("no Google address stands in the reader's code", () => {
	const readerFiles = [
		"bin/pi-chains-usage.mjs",
		...readdirSync(join(root, "lib", "usage"), { recursive: true })
			.map(String)
			.filter((name) => name.endsWith(".mjs"))
			.map((name) => `lib/usage/${name}`),
	];

	for (const file of readerFiles) {
		const text = readFileSync(join(root, file), "utf8");

		assert.ok(!/googleapis\.com|google\.com/i.test(text), `${file} holds a Google address`);
		assert.ok(!/https?:\/\/[^\s"']*google/i.test(text), `${file} holds a Google address`);
	}
});

test("two Codex seats each have their own entry, and a refused seat leaves the other's numbers in place", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);
	const tokenB = codexTokenOf("b-seat@example.com", SECRET_CODEX_B);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
		"codex-b": { type: "oauth", access: tokenB, accountId: "acct-b", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let refuseA = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			if (refuseA && request.headers.authorization === `Bearer ${tokenA}`) {
				sendJson(response, 401, { error: "nope" });
			} else {
				sendJson(response, 200, codexBody);
			}
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogins = documentOf(seeded.stdout).logins;

	assert.deepEqual(
		seededLogins.map((login) => login.id).sort(),
		["codex:codex-b", "codex:openai-codex"],
	);

	for (const login of seededLogins) {
		assert.equal(login.provider, "codex");
		assert.equal(login.watchWindowId, "five_hour");
		assert.equal(login.plan, "team");
		assert.deepEqual(
			login.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
			[
				["five_hour", 42, "2026-10-23T23:41:53.000Z"],
				["weekly", 7, "2026-10-30T18:41:53.000Z"],
			],
		);
		assert.equal(login.check.state, "good");
	}

	assert.equal(seededLogins.find((login) => login.id === "codex:openai-codex")?.accountName, "a-seat@example.com");
	assert.equal(seededLogins.find((login) => login.id === "codex:codex-b")?.accountName, "b-seat@example.com");
	assert.deepEqual(seededLogins.find((login) => login.id === "codex:openai-codex")?.piLogins, ["openai-codex"]);
	assert.deepEqual(seededLogins.find((login) => login.id === "codex:codex-b")?.piLogins, ["codex-b"]);

	refuseA = true;

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(run.status, 0, run.stderr);

	const [seatB, seatA] = [...documentOf(run.stdout).logins].sort((left, right) => left.id.localeCompare(right.id));

	assert.equal(seatA.check.state, "signed-out");
	assert.match(seatA.check.reason ?? "", /401/);
	assert.equal(seatA.windows[0].percentUsed, 42);
	assert.ok(nearTime(seatA.windows[0].checkedAt, T0));
	assert.equal(seatB.check.state, "good");
	assert.equal(seatB.windows[0].percentUsed, 42);
	assert.ok(nearTime(seatB.windows[0].checkedAt, T0 + 90_000));
	assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
	assert.equal(requestsAt(seen, "/codex-resets"), 4, "each seat's check did not ask its resets listing beside its usage");
	assertOnlyListingGets(seen);
});

test("Codex windows are known by their length when the reply lists them in either order", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let swapped = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			sendJson(response, 200, swapped ? codexSwappedBody() : codexBody);
		} else {
			bothGood(request, response);
		}
	});

	const normal = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(normal.status, 0, normal.stderr);

	const normalLogin = documentOf(normal.stdout).logins[0];

	assert.deepEqual(
		normalLogin.windows.map((window) => [window.id, window.percentUsed]),
		[
			["five_hour", 42],
			["weekly", 7],
		],
	);

	swapped = true;

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(run.status, 0, run.stderr);

	const login = documentOf(run.stdout).logins[0];

	assert.deepEqual(
		login.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[
			["five_hour", 42, "2026-10-23T23:41:53.000Z"],
			["weekly", 7, "2026-10-30T18:41:53.000Z"],
		],
	);
	assertOnlyListingGets(seen);
});

test("a Codex seat lists only its available unexpired resets, soonest first, with title and expiry, in the JSON and in plain words", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	const { port, seen } = await startStandIn(codexReplyOf());
	const run = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(run.status, 0, run.stderr);

	const login = documentOf(run.stdout).logins[0];

	// usage-bar's resets reply (tests/fixtures/codex-reset-credits.json): of its six entries
	// the redeemed one, the lapsed-status one and the one whose expiry has passed by T0 are
	// not listed; the rest stand soonest expiry first, no expiry last, a missing title as Reset.
	assert.deepEqual(login.resetCredits, [
		{ title: "Full reset (Weekly + 5 hr)", expiresAt: "2026-11-06T23:53:33.856Z" },
		{ title: "Full reset (Weekly + 5 hr)", expiresAt: "2026-11-30T20:33:00.984Z" },
		{ title: "Reset", expiresAt: null },
	]);
	assert.equal(login.note, null);
	assert.equal(requestsAt(seen, "/codex-resets"), 1, "the resets listing was not asked beside the usage check");
	assert.equal(
		seen.find((request) => request.path === "/codex-resets")?.authorization,
		`Bearer ${tokenA}`,
		"the resets listing was not asked with the seat's own token",
	);
	assert.equal(
		seen.find((request) => request.path === "/codex-resets")?.accountId,
		seen.find((request) => request.path === "/codex")?.accountId,
		"the resets listing was not asked with the usage request's own headers",
	);
	assert.equal(seen.find((request) => request.path === "/codex")?.accountId, "acct-a");
	assertOnlyListingGets(seen);

	// The saved file holds only each listed reset's title and expiry: no id from the reply stands anywhere in it.
	const savedText = readFileSync(workspace.savedFile, "utf8");

	assert.ok(!savedText.includes("reset-id-"), "a reset's id reached the saved file");
	assert.ok(!run.stdout.includes("reset-id-"), "a reset's id reached the output");

	const saved: unknown = JSON.parse(savedText);

	assert.ok(isRecord(saved) && isRecord(saved.logins) && isRecord(saved.logins["codex:openai-codex"]));
	assert.deepEqual(saved.logins["codex:openai-codex"].resetCredits, [
		{ title: "Full reset (Weekly + 5 hr)", expiresAt: Date.parse("2026-11-06T23:53:33.856Z") },
		{ title: "Full reset (Weekly + 5 hr)", expiresAt: Date.parse("2026-11-30T20:33:00.984Z") },
		{ title: "Reset", expiresAt: null },
	]);

	// The README describes the fields this answer carries, under the same names.
	const readme = readFileSync(join(root, "README.md"), "utf8");

	assert.ok(readme.includes("- `resetCredits` \u2014"), "the README has no resetCredits entry");
	assert.ok(readme.includes("- `title` \u2014"), "the README has no reset title entry");
	assert.ok(readme.includes("- `expiresAt` \u2014"), "the README has no reset expiry entry");
	assert.ok(readme.includes("- `note` \u2014"), "the README has no note entry");

	// Plain words print the same resets under the windows, in the same order (thirty seconds
	// on, the saved numbers are still fresh, so no second check is made).
	const plain = await runUsage(workspace, port, T0 + 30_000, ["codex"]);

	assert.equal(plain.status, 0, plain.stderr);

	const soonerLine = "  reset: Full reset (Weekly + 5 hr) · expires 6 Nov 23:53";
	const laterLine = "  reset: Full reset (Weekly + 5 hr) · expires 30 Nov 20:33";
	const untitledLine = "  reset: Reset · expires not given";

	assert.ok(plain.stdout.includes(soonerLine), plain.stdout);
	assert.ok(plain.stdout.includes(laterLine), plain.stdout);
	assert.ok(plain.stdout.includes(untitledLine), plain.stdout);
	assert.ok(plain.stdout.indexOf(soonerLine) < plain.stdout.indexOf(laterLine), plain.stdout);
	assert.ok(plain.stdout.indexOf(laterLine) < plain.stdout.indexOf(untitledLine), plain.stdout);
	assert.ok(!plain.stdout.includes("Expired reset"), plain.stdout);
	assert.equal(requestsAt(seen, "/codex"), 1, "the plain run checked again instead of answering from the saved numbers");
});

test("a Codex seat's note is the upsell text, else Limit reached., else null", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let usageBody = codexUsageOf({
		upsell: "Your workspace is out of credits. Add credits to continue using Codex.",
		limitReached: true,
	});

	const { port, seen } = await startStandIn(codexReplyOf(() => usageBody));
	const upsellRun = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(upsellRun.status, 0, upsellRun.stderr);
	assert.equal(
		documentOf(upsellRun.stdout).logins[0].note,
		"Your workspace is out of credits. Add credits to continue using Codex.",
	);

	const upsellPlain = await runUsage(workspace, port, T0, ["codex"]);

	assert.equal(upsellPlain.status, 0, upsellPlain.stderr);
	assert.ok(
		upsellPlain.stdout.includes("  note: Your workspace is out of credits. Add credits to continue using Codex."),
		upsellPlain.stdout,
	);

	// An empty upsell description falls back to the limit-reached words.
	usageBody = codexUsageOf({ upsell: "", limitReached: true });

	const limitRun = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(limitRun.status, 0, limitRun.stderr);
	assert.equal(documentOf(limitRun.stdout).logins[0].note, "Limit reached.");

	usageBody = codexUsageOf({ limitReached: false });

	const neitherRun = await runUsage(workspace, port, T0 + 180_000, ["--json", "codex"]);

	assert.equal(neitherRun.status, 0, neitherRun.stderr);
	assert.equal(documentOf(neitherRun.stdout).logins[0].note, null);
	assertOnlyListingGets(seen);
});

test("usage-bar's upsell reply, whose windows carry no length, still carries its note and landed resets and keeps the last saved windows", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	// usage-bar's upsell reply (tests/fixtures/codex-usage-upsell.json, its
	// testCodexSurfacesWorkspaceUpsell shape): allowed is false, the limit is reached, and
	// neither window carries a limit_window_seconds, so no window can be named by its
	// length. The note is still Codex's own words from that reply.
	let usageBody: JsonObject = codexBody;
	let resetsBody: JsonObject = codexResetCreditsBody;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			sendJson(response, 200, usageBody);
		} else if (request.url === "/codex-resets") {
			sendJson(response, 200, resetsBody);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogin = documentOf(seeded.stdout).logins[0];

	assert.deepEqual(
		seededLogin.windows.map((window) => [window.id, window.percentUsed]),
		[
			["five_hour", 42],
			["weekly", 7],
		],
	);
	assert.equal(seededLogin.resetCredits.length, 3);
	assert.equal(seededLogin.note, null);

	usageBody = codexUpsellBody;
	resetsBody = {
		credits: [{ id: "reset-id-upsell", status: "available", title: "Upsell reset", expires_at: "2026-12-01T00:00:00Z" }],
		available_count: 1,
	};

	const upsellRun = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(upsellRun.status, 0, upsellRun.stderr);

	const upsellLogin = documentOf(upsellRun.stdout).logins[0];

	assert.equal(upsellLogin.check.state, "failed");
	assert.equal(upsellLogin.check.reason, "the Codex reply had no usage windows");
	assert.deepEqual(upsellLogin.windows, seededLogin.windows, "the last saved windows did not stand beside the failed check");
	assert.equal(upsellLogin.note, "Your workspace is out of credits. Add credits to continue using Codex.");
	assert.deepEqual(upsellLogin.resetCredits, [{ title: "Upsell reset", expiresAt: "2026-12-01T00:00:00.000Z" }], "the resets listing that landed beside the upsell reply was not carried");
	assert.equal(requestsAt(seen, "/codex-resets"), 2, "the resets listing was not asked beside the upsell reply");
	assertOnlyListingGets(seen);

	const upsellPlain = await runUsage(workspace, port, T0 + 90_000, ["codex"]);

	assert.equal(upsellPlain.status, 0, upsellPlain.stderr);
	assert.ok(upsellPlain.stdout.includes("  note: Your workspace is out of credits. Add credits to continue using Codex."), upsellPlain.stdout);
	assert.ok(upsellPlain.stdout.includes("  reset: Upsell reset"), upsellPlain.stdout);
});

test("a Codex resets request that fails leaves the check good, the last resets in place and the next check on time", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let resetsStatus = 200;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex-resets") {
			sendJson(response, resetsStatus, resetsStatus === 200 ? codexResetCreditsBody : { error: "boom" });
		} else {
			codexReplyOf()(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededCredits = documentOf(seeded.stdout).logins[0].resetCredits;

	assert.equal(seededCredits.length, 3);

	resetsStatus = 500;

	const failed = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(failed.status, 0, failed.stderr);

	const failedLogin = documentOf(failed.stdout).logins[0];

	assert.equal(failedLogin.check.state, "good", "a failed resets request failed the usage check");
	assert.equal(failedLogin.windows[0].percentUsed, 42);
	assert.deepEqual(failedLogin.resetCredits, seededCredits, "the last known resets did not stay in place");
	assert.equal(requestsAt(seen, "/codex"), 2);

	resetsStatus = 200;

	const next = await runUsage(workspace, port, T0 + 180_000, ["--json", "codex"]);

	assert.equal(next.status, 0, next.stderr);
	assert.equal(documentOf(next.stdout).logins[0].check.state, "good");
	assert.equal(requestsAt(seen, "/codex"), 3, "the next check was not made on time");
	assert.ok(nearTime(documentOf(next.stdout).logins[0].windows[0].checkedAt, T0 + 180_000));
	assertOnlyListingGets(seen);
});

test("a Codex resets request refused with too many requests leaves the check good, the last resets in place and the next check on time", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let resetsRefused = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex-resets") {
			if (resetsRefused) {
				sendJson(response, 429, { error: "slow down" }, { "retry-after": "1800" });
			} else {
				sendJson(response, 200, codexResetCreditsBody);
			}
		} else {
			codexReplyOf()(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededCredits = documentOf(seeded.stdout).logins[0].resetCredits;

	resetsRefused = true;

	const refused = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(refused.status, 0, refused.stderr);

	const refusedLogin = documentOf(refused.stdout).logins[0];

	assert.equal(refusedLogin.check.state, "good", "a refused resets request failed the usage check");
	assert.equal(refusedLogin.windows[0].percentUsed, 42);
	assert.deepEqual(refusedLogin.resetCredits, seededCredits, "the last known resets did not stay in place");
	assert.equal(requestsAt(seen, "/codex"), 2);

	// The refusal named a thirty-minute wait for its own address; it must not park the login,
	// so the next ask, ninety seconds on and well inside that wait, checks again.
	resetsRefused = false;

	const next = await runUsage(workspace, port, T0 + 180_000, ["--json", "codex"]);

	assert.equal(next.status, 0, next.stderr);
	assert.equal(documentOf(next.stdout).logins[0].check.state, "good");
	assert.equal(requestsAt(seen, "/codex"), 3, "the resets refusal parked the login, so the next check was late");
	assertOnlyListingGets(seen);
});

test("a Codex resets request that hangs leaves the check good, the last resets in place and the next check on time", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let resetsHang = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex-resets" && resetsHang) {
			return;
		}

		codexReplyOf()(request, response);
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededCredits = documentOf(seeded.stdout).logins[0].resetCredits;

	resetsHang = true;

	// The fetch limit is raised well past a minute's wait, so a reading held back by the
	// hanging listing would be stamped far later than its reply and the ask just over a
	// minute after this check began would find it still fresh and check nothing. The
	// listing is given up on shortly after the usage reply instead, and the reading is
	// stamped when that reply arrived, within half a second of the check's pinned time.
	const hungStartedAt = Date.now();
	const hung = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"], { PI_CHAINS_USAGE_TEST_TIMEOUT_MS: "20000" });

	assert.equal(hung.status, 0, hung.stderr);
	assert.ok(Date.now() - hungStartedAt < 10_000, "the hung listing held the answer back toward the fetch limit");

	const hungLogin = documentOf(hung.stdout).logins[0];

	assert.equal(hungLogin.check.state, "good", "a hanging resets request failed the usage check");
	assert.equal(hungLogin.windows[0].percentUsed, 42);
	assert.ok(
		Math.abs(Date.parse(hungLogin.windows[0].checkedAt) - (T0 + 90_000)) < 500,
		`the reading was stamped ${hungLogin.windows[0].checkedAt}, not when its reply arrived`,
	);
	assert.deepEqual(hungLogin.resetCredits, seededCredits, "the last known resets did not stay in place");
	assert.equal(requestsAt(seen, "/codex"), 2);

	resetsHang = false;

	// Just over a minute after the hung check began (T0+90s): on time means a check now.
	const next = await runUsage(workspace, port, T0 + 151_000, ["--json", "codex"]);

	assert.equal(next.status, 0, next.stderr);
	assert.equal(documentOf(next.stdout).logins[0].check.state, "good");
	assert.equal(requestsAt(seen, "/codex"), 3, "the hanging resets request held the next check back");
	assert.ok(nearTime(documentOf(next.stdout).logins[0].windows[0].checkedAt, T0 + 151_000));
	assertOnlyListingGets(seen);
});

test("a hanging Codex resets listing beside the upsell reply leaves the check failed and the next check on time", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	let usageBody: JsonObject = codexBody;
	let resetsHang = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex-resets" && resetsHang) {
			return;
		}

		if (request.url === "/codex") {
			sendJson(response, 200, usageBody);
		} else if (request.url === "/codex-resets") {
			sendJson(response, 200, codexResetCreditsBody);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogin = documentOf(seeded.stdout).logins[0];

	// The upsell reply names no window by length, so the check fails for want of windows;
	// beside it the resets listing never answers. The fetch limit is raised well past a
	// minute's wait, so a failed check stamped when the grace ran out instead of when its
	// usage reply arrived would still read fresh just over a minute after this check began,
	// and the ask at T0+151 s would find it fresh and check nothing.
	usageBody = codexUpsellBody;
	resetsHang = true;

	const hung = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"], { PI_CHAINS_USAGE_TEST_TIMEOUT_MS: "20000" });

	assert.equal(hung.status, 0, hung.stderr);

	const hungLogin = documentOf(hung.stdout).logins[0];

	assert.equal(hungLogin.check.state, "failed");
	assert.equal(hungLogin.check.reason, "the Codex reply had no usage windows");
	assert.deepEqual(hungLogin.windows, seededLogin.windows, "the last saved windows did not stand beside the failed check");
	assert.equal(hungLogin.note, "Your workspace is out of credits. Add credits to continue using Codex.");
	assert.deepEqual(hungLogin.resetCredits, seededLogin.resetCredits, "the last known resets did not stay in place");
	assert.ok(
		hungLogin.check.checkedAt !== undefined && Math.abs(Date.parse(hungLogin.check.checkedAt) - (T0 + 90_000)) < 500,
		`the failed check was stamped ${hungLogin.check.checkedAt}, not when its reply arrived`,
	);
	assert.equal(requestsAt(seen, "/codex"), 2);

	usageBody = codexBody;
	resetsHang = false;

	// Just over a minute after the hung check began (T0+90 s): on time means a check now.
	const next = await runUsage(workspace, port, T0 + 151_000, ["--json", "codex"]);

	assert.equal(next.status, 0, next.stderr);
	assert.equal(documentOf(next.stdout).logins[0].check.state, "good");
	assert.equal(requestsAt(seen, "/codex"), 3, "the hanging resets request held the next check back");
	assert.ok(nearTime(documentOf(next.stdout).logins[0].windows[0].checkedAt, T0 + 151_000));
	assertOnlyListingGets(seen);
});

test("a hanging Codex resets listing does not hold back the usage reading or overwrite a newer answer", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: Date.now() + 7 * 24 * 3_600_000 },
	});

	// The usage reply answers at once; the resets listing never answers, settling only when
	// its fetch is stopped, as a stalled real fetch does. The fetch limit is a minute, so
	// only giving up on the listing shortly after the usage reply lets the check settle.
	let markUsageSeen: (() => void) | undefined;

	const usageSeen = new Promise<void>((resolve) => {
		markUsageSeen = resolve;
	});

	const standInFetch: typeof fetch = (input, init) => {
		if (String(input).includes("rate-limit-reset-credits")) {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			});
		}

		markUsageSeen?.();

		return Promise.resolve(
			new Response(JSON.stringify(codexBody), { status: 200, headers: { "content-type": "application/json" } }),
		);
	};

	const env = {
		...process.env,
		HOME: workspace.home,
		PI_CHAINS_CODEX_USAGE_URL: "http://standin.invalid/codex",
		PI_CHAINS_CODEX_RESET_CREDITS_URL: "http://standin.invalid/rate-limit-reset-credits",
	};

	const startedAt = Date.now();

	const checking = getUsage({
		logins: ["codex:openai-codex"],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		fetchImpl: standInFetch,
		timeoutMs: 60_000,
	});

	await usageSeen;

	// While the listing still hangs and the check has not saved yet, an answer brings a
	// newer five-hour percent. The check's older percent, stamped when its reply arrived
	// before this answer, must not replace it when the check finally saves.
	await new Promise((resolve) => {
		setTimeout(resolve, 50);
	});

	const answerAt = Date.now();

	await saveAnswerReadings({
		login: "openai-codex",
		windows: [{ id: "five_hour", percentUsed: 55, resetsAt: answerAt + 2 * 3_600_000 }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env,
		now: answerAt,
	});

	const document = await checking;

	assert.ok(Date.now() - startedAt < 10_000, "the hanging listing held the check toward its minute fetch limit");

	const login = document.logins[0];

	assert.equal(login.check.state, "good");
	assert.equal(login.windows.find((window) => window.id === "five_hour")?.percentUsed, 55, "the hung check overwrote the newer answer");
	assert.equal(login.windows.find((window) => window.id === "five_hour")?.checkedAt, new Date(answerAt).toISOString());
	assert.equal(login.windows.find((window) => window.id === "weekly")?.percentUsed, 7);
	assert.deepEqual(login.resetCredits, []);
	assert.equal(login.note, null);
});

test("an answer and a failed check keep a Codex seat's resets and note, and a saved reset past its expiry is no longer listed", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	const soonAndFarResets = {
		credits: [
			{ id: "reset-id-soon", status: "available", title: "Soon reset", expires_at: "2026-10-23T12:00:30.000Z" },
			{ id: "reset-id-far", status: "available", title: "Far reset", expires_at: "2026-11-06T23:53:33.856823Z" },
		],
		available_count: 2,
	};

	const upsellText = "Your workspace is out of credits. Add credits to continue using Codex.";
	let usageFails = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			if (usageFails) {
				sendJson(response, 500, { error: "boom" });
			} else {
				sendJson(response, 200, codexUsageOf({ upsell: upsellText, limitReached: true }));
			}
		} else if (request.url === "/codex-resets") {
			sendJson(response, 200, soonAndFarResets);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogin = documentOf(seeded.stdout).logins[0];

	assert.deepEqual(seededLogin.resetCredits, [
		{ title: "Soon reset", expiresAt: "2026-10-23T12:00:30.000Z" },
		{ title: "Far reset", expiresAt: "2026-11-06T23:53:33.856Z" },
	]);
	assert.equal(seededLogin.note, upsellText);

	// An answer brings new percents at T0+20s; it carries no resets and no note, so both stand.
	await saveAnswerReadings({
		login: "openai-codex",
		windows: [{ id: "five_hour", percentUsed: 50, resetsAt: Date.parse("2026-10-23T23:41:53.000Z") }],
		agentDirs: [workspace.agentDir],
		stateDir: workspace.stateDir,
		env: { ...process.env, HOME: workspace.home },
		now: T0 + 20_000,
	});

	const afterAnswer = await runUsage(workspace, port, T0 + 25_000, ["--json", "codex"]);

	assert.equal(afterAnswer.status, 0, afterAnswer.stderr);

	const answerLogin = documentOf(afterAnswer.stdout).logins[0];

	assert.equal(answerLogin.windows.find((window) => window.id === "five_hour")?.percentUsed, 50);
	assert.deepEqual(answerLogin.resetCredits, seededLogin.resetCredits, "an answer changed the saved resets");
	assert.equal(answerLogin.note, upsellText, "an answer changed the saved note");
	assert.equal(requestsAt(seen, "/codex"), 1, "a check ran where the saved numbers answered");

	// At T0+40s the soon reset's expiry (T0+30s) has passed while the saved numbers are still
	// fresh, so no check refetches it: the saved listing itself drops it.
	const afterExpiry = await runUsage(workspace, port, T0 + 40_000, ["--json", "codex"]);

	assert.equal(afterExpiry.status, 0, afterExpiry.stderr);
	assert.deepEqual(documentOf(afterExpiry.stdout).logins[0].resetCredits, [
		{ title: "Far reset", expiresAt: "2026-11-06T23:53:33.856Z" },
	]);
	assert.equal(requestsAt(seen, "/codex-resets"), 1, "the listing was refetched instead of dropping the expired saved reset");

	usageFails = true;

	const failed = await runUsage(workspace, port, T0 + 130_000, ["--json", "codex"]);

	assert.equal(failed.status, 0, failed.stderr);

	const failedLogin = documentOf(failed.stdout).logins[0];

	assert.equal(failedLogin.check.state, "failed");
	assert.equal(failedLogin.windows.find((window) => window.id === "five_hour")?.percentUsed, 50);
	assert.deepEqual(failedLogin.resetCredits, [{ title: "Far reset", expiresAt: "2026-11-06T23:53:33.856Z" }], "a failed check changed the saved resets");
	assert.equal(failedLogin.note, upsellText, "a failed check changed the saved note");
	assertOnlyListingGets(seen);
});

test("a login of every other provider has an empty reset list and no note, and neither field adds a usage history line", async () => {
	// Beside the Codex seat, a login of every other provider the reader covers: Claude and
	// OpenCode Go (the default planted logins), Gemini and Muse Code through their stand-in
	// programs, an OpenRouter login, and a Token Harbor login from its model list.
	const workspace = makeWorkspace({ geminiAndMuse: true, agyScript: agyGoodScript, museScript: museGoodScript });
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
	});
	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_KEY,
			models: [{ id: "muse-test" }],
		},
	});

	let usageBody = codexBody;
	let resetsBody = codexResetCreditsBody;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			sendJson(response, 200, usageBody);
		} else if (request.url === "/codex-resets") {
			sendJson(response, 200, resetsBody);
		} else if (request.url === "/openrouter") {
			sendJson(response, 200, openRouterReplyOf(20, 4));
		} else if (request.url === "/tokenharbor") {
			sendJson(response, 200, tokenHarborBody);
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogins = documentOf(seeded.stdout).logins;

	assert.deepEqual(
		seededLogins.map((login) => login.provider),
		["claude", "opencode-go", "gemini", "muse", "codex", "openrouter", "tokenharbor"],
	);

	for (const login of seededLogins.filter((entry) => entry.provider !== "codex")) {
		assert.equal(login.check.state, "good", `${login.id} was not checked good`);
		assert.deepEqual(login.resetCredits, [], `${login.id} carries resets`);
		assert.equal(login.note, null, `${login.id} carries a note`);
	}

	const seededCodex = seededLogins.find((login) => login.provider === "codex");

	assert.ok(seededCodex !== undefined);
	assert.equal(seededCodex.resetCredits.length, 3);
	assert.equal(seededCodex.note, null);
	assert.deepEqual(
		historyLinesOf(workspace)
			.filter((line) => line.loginId === "codex:openai-codex")
			.map((line) => line.windowId),
		["five_hour", "weekly"],
	);

	// A second check whose windows stand unchanged while the note and the resets change:
	// both fields land in the answer, and neither adds a history line.
	usageBody = codexUsageOf({
		upsell: "Your workspace is out of credits. Add credits to continue using Codex.",
		limitReached: true,
	});
	resetsBody = {
		credits: [
			{ id: "reset-id-only", status: "available", title: "Later only reset", expires_at: "2026-11-30T20:33:00.984143Z" },
		],
		available_count: 1,
	};

	const changed = await runUsage(workspace, port, T0 + 90_000, ["--json", "codex"]);

	assert.equal(changed.status, 0, changed.stderr);

	const changedLogin = documentOf(changed.stdout).logins[0];

	assert.equal(changedLogin.note, "Your workspace is out of credits. Add credits to continue using Codex.");
	assert.deepEqual(changedLogin.resetCredits, [{ title: "Later only reset", expiresAt: "2026-11-30T20:33:00.984Z" }]);
	assert.deepEqual(
		historyLinesOf(workspace)
			.filter((line) => line.loginId === "codex:openai-codex")
			.map((line) => line.windowId),
		["five_hour", "weekly"],
		"a reset or note change added a history line",
	);
	assertOnlyListingGets(seen);
});

test("two OpenRouter logins each have their own entry, and a refused key leaves the other's balance in place", async () => {
	const workspace = makeWorkspace();

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
		orfree: { type: "api_key", key: SECRET_OR_FREE_KEY },
	});

	let refuseFirst = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/openrouter") {
			if (refuseFirst && request.headers.authorization === `Bearer ${SECRET_OR_KEY}`) {
				sendJson(response, 401, { error: "nope" });
			} else {
				sendJson(response, 200, openRouterReplyOf(20, 4));
			}
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "openrouter"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogins = documentOf(seeded.stdout).logins;

	assert.deepEqual(
		seededLogins.map((login) => login.id).sort(),
		["openrouter:openrouter", "openrouter:orfree"],
	);

	for (const login of seededLogins) {
		assert.equal(login.provider, "openrouter");
		assert.equal(login.watchWindowId, "balance");
		assert.deepEqual(login.windows, []);
		assert.equal(login.balance?.remaining, 16);
		assert.equal(login.balance?.totalCredits, 20);
		assert.equal(login.balance?.totalUsage, 4);
		assert.ok(login.balance?.checkedAt !== undefined && nearTime(login.balance.checkedAt, T0));
		assert.equal(login.check.state, "good");
	}

	refuseFirst = true;

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "openrouter"]);

	assert.equal(run.status, 0, run.stderr);

	const refused = documentOf(run.stdout).logins.find((login) => login.id === "openrouter:openrouter");
	const other = documentOf(run.stdout).logins.find((login) => login.id === "openrouter:orfree");

	assert.ok(refused !== undefined && other !== undefined);
	assert.equal(refused.check.state, "signed-out");
	assert.match(refused.check.reason ?? "", /401/);
	assert.equal(refused.balance?.remaining, 16);
	assert.ok(refused.balance?.checkedAt !== undefined && nearTime(refused.balance.checkedAt, T0));
	assert.equal(other.check.state, "good");
	assert.equal(other.balance?.remaining, 16);
	assert.ok(other.balance?.checkedAt !== undefined && nearTime(other.balance.checkedAt, T0 + 90_000));
	assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
});

test("Token Harbor's captured reply shows the Pass percent apart from whether the free allowance is spent", async () => {
	const workspace = makeWorkspace();

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_KEY,
			models: [{ id: "muse-test" }],
		},
	});

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/tokenharbor") {
			sendJson(response, 200, tokenHarborBody);
		} else {
			bothGood(request, response);
		}
	});

	const run = await runUsage(workspace, port, T0, ["--json", "tokenharbor"]);

	assert.equal(run.status, 0, run.stderr);

	const login = documentOf(run.stdout).logins[0];

	assert.equal(login.provider, "tokenharbor");
	assert.equal(login.watchWindowId, "weekly");
	assert.equal(login.plan, "Agent Pass");
	assert.deepEqual(login.piLogins, ["tokenharbor"]);
	assert.deepEqual(
		login.windows.map((window) => [window.id, window.percentUsed, window.resetsAt]),
		[["weekly", 16, "2026-12-27T01:52:31.044Z"]],
	);
	assert.equal(login.freeAllowance?.spent, false);
	assert.equal(login.freeAllowance?.percentUsed, 4);
	assert.equal(login.planExhausted, false);
	assert.equal(login.freeAllowance?.resetsAt, "2026-12-27T01:52:31.044Z");
	assert.ok(login.freeAllowance?.checkedAt !== undefined && nearTime(login.freeAllowance.checkedAt, T0));
	assert.equal(login.balance, null);
	assert.equal(login.check.state, "good");

	const plain = await runUsage(workspace, port, T0 + 30_000, ["tokenharbor"]);

	assert.equal(plain.status, 0, plain.stderr);
	assert.ok(plain.stdout.includes("weekly: 16% used"), plain.stdout);
	assert.ok(plain.stdout.includes("free allowance: not spent"), plain.stdout);
	assert.ok(holdsNoSecret(plain.stdout), "the plain output holds a planted credential");
});

test("two Token Harbor logins each have their own entry, and a refused key leaves the other's numbers in place", async () => {
	const workspace = makeWorkspace();

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_KEY,
			models: [{ id: "muse-test" }],
		},
		"harbor-two": {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_SECOND_KEY,
			models: [{ id: "muse-test" }],
		},
	});

	let refuseFirst = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/tokenharbor") {
			if (refuseFirst && request.headers.authorization === `Bearer ${SECRET_TH_KEY}`) {
				sendJson(response, 401, { error: "nope" });
			} else {
				sendJson(response, 200, tokenHarborBody);
			}
		} else {
			bothGood(request, response);
		}
	});

	const seeded = await runUsage(workspace, port, T0, ["--json", "tokenharbor"]);

	assert.equal(seeded.status, 0, seeded.stderr);

	const seededLogins = documentOf(seeded.stdout).logins;

	assert.deepEqual(
		seededLogins.map((login) => login.id).sort(),
		["tokenharbor:harbor-two", "tokenharbor:tokenharbor"],
	);

	for (const login of seededLogins) {
		assert.equal(login.watchWindowId, "weekly");
		assert.equal(login.windows[0].percentUsed, 16);
		assert.equal(login.freeAllowance?.spent, false);
		assert.equal(login.check.state, "good");
	}

	refuseFirst = true;

	const run = await runUsage(workspace, port, T0 + 90_000, ["--json", "tokenharbor"]);

	assert.equal(run.status, 0, run.stderr);

	const refused = documentOf(run.stdout).logins.find((login) => login.id === "tokenharbor:tokenharbor");
	const other = documentOf(run.stdout).logins.find((login) => login.id === "tokenharbor:harbor-two");

	assert.ok(refused !== undefined && other !== undefined);
	assert.deepEqual(refused.piLogins, ["tokenharbor"]);
	assert.deepEqual(other.piLogins, ["harbor-two"]);
	assert.equal(refused.check.state, "signed-out");
	assert.match(refused.check.reason ?? "", /401/);
	assert.equal(refused.windows[0].percentUsed, 16);
	assert.ok(nearTime(refused.windows[0].checkedAt, T0));
	assert.equal(refused.freeAllowance?.spent, false);
	assert.equal(other.check.state, "good");
	assert.equal(other.windows[0].percentUsed, 16);
	assert.ok(nearTime(other.windows[0].checkedAt, T0 + 90_000));
	assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
});

test("an OpenRouter key written as text, as a command and as an environment variable is each found, and none appears anywhere", async () => {
	const workspace = makeWorkspace();

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
	});

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/openrouter") {
			sendJson(response, 200, openRouterBody);
		} else {
			bothGood(request, response);
		}
	});

	const text = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"]);

	assert.equal(text.status, 0, text.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_KEY}`);

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: `!printf %s ${SECRET_OR_CMD_KEY}` },
	});

	const command = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"]);

	assert.equal(command.status, 0, command.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_CMD_KEY}`);

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: "${PI_CHAINS_TEST_OR_KEY}" },
	});

	const fromEnv = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { PI_CHAINS_TEST_OR_KEY: SECRET_OR_ENV_KEY });

	assert.equal(fromEnv.status, 0, fromEnv.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_ENV_KEY}`);

	const authPath = join(workspace.agentDir, "auth.json");
	const parsedAuth: unknown = JSON.parse(readFileSync(authPath, "utf8"));

	assert.ok(isRecord(parsedAuth));
	delete parsedAuth.openrouter;
	writeFileSync(authPath, JSON.stringify(parsedAuth));

	const envLogin = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { OPENROUTER_API_KEY: SECRET_OR_ENV_KEY });

	assert.equal(envLogin.status, 0, envLogin.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_ENV_KEY}`);
	assert.deepEqual(documentOf(envLogin.stdout).logins[0].piLogins, ["openrouter"]);

	// Pi's order is the stored credential first: with both keys present, the stored one is spent from, not the environment's.
	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
	});

	const storedWins = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { OPENROUTER_API_KEY: SECRET_OR_ENV_KEY });

	assert.equal(storedWins.status, 0, storedWins.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_KEY}`);

	// Pi's own browser sign-in stores the permanent key as an oauth credential's access, and spends it as the API key.
	addAuthEntries(workspace, {
		openrouter: { type: "oauth", access: SECRET_OR_KEY, refresh: "", expires: Number.MAX_SAFE_INTEGER },
	});

	const oauth = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"]);

	assert.equal(oauth.status, 0, oauth.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_KEY}`);
	assert.equal(documentOf(oauth.stdout).logins[0].balance?.remaining !== undefined, true);

	// A stored key's own env object supplies its variables before the process environment, as pi resolves it.
	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: "$ORK", env: { ORK: SECRET_OR_ENV_KEY } },
	});

	const entryEnv = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { ORK: "sk-or-WRONG-VALUE" });

	assert.equal(entryEnv.status, 0, entryEnv.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_ENV_KEY}`);

	// A variable reference inside a longer value is interpolated, as pi interpolates it.
	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: "sk-or-${PI_CHAINS_TEST_OR_PART}" },
	});

	const interpolated = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { PI_CHAINS_TEST_OR_PART: "SECRETORPART" });

	assert.equal(interpolated.status, 0, interpolated.stderr);
	assert.equal(seen.at(-1)?.authorization, "Bearer sk-or-SECRETORPART");
	assert.ok(!interpolated.stdout.includes("SECRETORPART"), "the interpolated part reached the output");

	// An alias login whose $NAME key resolves to an OpenRouter key is found without running anything.
	addAuthEntries(workspace, {
		orenv: { type: "api_key", key: "$OR_ALIAS_KEY" },
	});

	const alias = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"], { OR_ALIAS_KEY: SECRET_OR_FREE_KEY });

	assert.equal(alias.status, 0, alias.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_OR_FREE_KEY}`);
	assert.ok(documentOf(alias.stdout).logins.some((login) => login.id === "openrouter:orenv"), "the $NAME alias login was not found");

	// An alias given only as a command, with no OpenRouter address or name to know it by, is left out rather than run to be looked at.
	addAuthEntries(workspace, {
		orcmd: { type: "api_key", key: `!printf %s ${SECRET_OR_CMD_KEY}` },
	});

	const commandAlias = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"]);

	assert.equal(commandAlias.status, 0, commandAlias.stderr);
	assert.ok(!documentOf(commandAlias.stdout).logins.some((login) => login.piLogins.includes("orcmd")), "the command alias login was found without an OpenRouter address");

	for (const run of [text, command, fromEnv, envLogin, storedWins, oauth, entryEnv, interpolated, alias, commandAlias]) {
		assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
		assert.equal(run.stderr.includes(SECRET_OR_KEY), false);
		assert.equal(run.stderr.includes(SECRET_OR_CMD_KEY), false);
		assert.equal(run.stderr.includes(SECRET_OR_ENV_KEY), false);
	}

	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
	assert.ok(holdsNoSecret(historyTextOf(workspace)), "the history holds a planted credential");
});

test("a Token Harbor key written as text, as a command and as an environment variable is each found, and none appears anywhere", async () => {
	const workspace = makeWorkspace();

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_KEY,
			models: [{ id: "muse-test" }],
		},
	});

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/tokenharbor") {
			sendJson(response, 200, tokenHarborBody);
		} else {
			bothGood(request, response);
		}
	});

	const text = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"]);

	assert.equal(text.status, 0, text.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_TH_KEY}`);

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: `!printf %s ${SECRET_TH_CMD_KEY}`,
			models: [{ id: "muse-test" }],
		},
	});

	const command = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"]);

	assert.equal(command.status, 0, command.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_TH_CMD_KEY}`);

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: "${PI_CHAINS_TEST_TH_KEY}",
			models: [{ id: "muse-test" }],
		},
	});

	const modelsEnv = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"], { PI_CHAINS_TEST_TH_KEY: SECRET_TH_ENV_KEY });

	assert.equal(modelsEnv.status, 0, modelsEnv.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_TH_ENV_KEY}`);

	// Escapes in a model-list key: $$ and $! are a literal $ and !, as pi reads them, and the rest stands as text.
	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: "ab$$cd$!ef",
			models: [{ id: "muse-test" }],
		},
	});

	const escaped = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"]);

	assert.equal(escaped.status, 0, escaped.stderr);
	assert.equal(seen.at(-1)?.authorization, "Bearer ab$cd!ef");

	addAuthEntries(workspace, {
		tokenharbor: { type: "api_key", key: "${PI_CHAINS_TEST_TH_KEY}" },
	});

	const authEnvRef = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"], { PI_CHAINS_TEST_TH_KEY: SECRET_TH_ENV_KEY });

	assert.equal(authEnvRef.status, 0, authEnvRef.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_TH_ENV_KEY}`);

	for (const run of [text, command, modelsEnv, escaped, authEnvRef]) {
		assert.ok(holdsNoSecret(run.stdout), "the output holds a planted credential");
		assert.equal(run.stderr.includes(SECRET_TH_KEY), false);
		assert.equal(run.stderr.includes(SECRET_TH_CMD_KEY), false);
		assert.equal(run.stderr.includes(SECRET_TH_ENV_KEY), false);
	}

	assert.ok(holdsNoSecret(readFileSync(workspace.savedFile, "utf8")), "the saved file holds a planted credential");
	assert.ok(holdsNoSecret(historyTextOf(workspace)), "the history holds a planted credential");
});

test("a key command that fails or runs past its limit is reported as that, not as a missing key", async () => {
	const workspace = makeWorkspace();

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: "!exit 3",
			models: [{ id: "muse-test" }],
		},
	});

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/tokenharbor") {
			sendJson(response, 200, tokenHarborBody);
		} else {
			bothGood(request, response);
		}
	});

	const failed = await runUsage(workspace, port, T0, ["--json", "tokenharbor"]);

	assert.equal(failed.status, 0, failed.stderr);

	const [failedLogin] = documentOf(failed.stdout).logins;

	assert.equal(failedLogin.check.state, "failed");
	assert.equal(failedLogin.check.reason, "the Token Harbor key command failed");

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: "!sleep 30",
			models: [{ id: "muse-test" }],
		},
	});

	const started = Date.now();
	const timedOut = await runUsage(workspace, port, T0, ["--json", "--refresh", "tokenharbor"]);

	assert.equal(timedOut.status, 0, timedOut.stderr);
	assert.ok(Date.now() - started < 15_000, "the hung key command held the command");

	const [timedOutLogin] = documentOf(timedOut.stdout).logins;

	assert.equal(timedOutLogin.check.state, "failed");
	assert.equal(timedOutLogin.check.reason, "the Token Harbor key command did not answer in time");

	// The same reporting reaches OpenCode Go, whose keys come from pi's login file.
	addAuthEntries(workspace, {
		"opencode-go": { type: "api_key", key: "!exit 3" },
	});

	const goFailed = await runUsage(workspace, port, T0, ["--json", "--refresh", "opencode-go"]);

	assert.equal(goFailed.status, 0, goFailed.stderr);

	const [goLogin] = documentOf(goFailed.stdout).logins;

	assert.equal(goLogin.check.state, "failed");
	assert.equal(goLogin.check.reason, "the OpenCode Go key command failed");

	// The same resolver reads a stored key's env object before the process environment.
	addAuthEntries(workspace, {
		"opencode-go": { type: "api_key", key: "$GOENVKEY", env: { GOENVKEY: SECRET_GO_KEY } },
	});

	const goEntryEnv = await runUsage(workspace, port, T0, ["--json", "--refresh", "opencode-go"], { GOENVKEY: "WRONG-VALUE" });

	assert.equal(goEntryEnv.status, 0, goEntryEnv.stderr);
	assert.equal(seen.at(-1)?.authorization, `Bearer ${SECRET_GO_KEY}`);
});

test("an OpenCode Go login whose key stands only in models.json is reported and checked", async () => {
	const workspace = makeWorkspace();

	removeAuthEntry(workspace, "opencode-go");
	addModelProviders(workspace, {
		"opencode-go": {
			baseUrl: "https://opencode.ai/inference/go/",
			api: "openai-completions",
			apiKey: SECRET_GO_KEY,
			models: [{ id: "glm-test" }],
		},
	});

	const { port, seen } = await startStandIn(bothGood);
	const run = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.equal(run.status, 0, run.stderr);

	const [login] = documentOf(run.stdout).logins;

	assert.equal(login.id, "opencode-go");
	assert.equal(login.check.state, "good");
	assert.deepEqual(
		login.windows.map((window) => [window.id, window.percentUsed]),
		[
			["five_hour", 0],
			["weekly", 4],
			["monthly", 72],
		],
	);
	assert.equal(seen.find((request) => request.path === "/opencode")?.authorization, `Bearer ${SECRET_GO_KEY}`);
	assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
});

test("an OpenCode Go login whose key stands only in OPENCODE_API_KEY is reported and checked", async () => {
	const workspace = makeWorkspace();

	removeAuthEntry(workspace, "opencode-go");

	const { port, seen } = await startStandIn(bothGood);
	const run = await runUsage(workspace, port, T0, ["--json", "opencode-go"], { OPENCODE_API_KEY: SECRET_GO_KEY });

	assert.equal(run.status, 0, run.stderr);

	const [login] = documentOf(run.stdout).logins;

	assert.equal(login.id, "opencode-go");
	assert.equal(login.check.state, "good");
	assert.deepEqual(
		login.windows.map((window) => [window.id, window.percentUsed]),
		[
			["five_hour", 0],
			["weekly", 4],
			["monthly", 72],
		],
	);
	assert.equal(seen.find((request) => request.path === "/opencode")?.authorization, `Bearer ${SECRET_GO_KEY}`);
	assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
});

test("an OpenCode Go login sent to another address in models.json is not listed or checked, wherever its key stands", async () => {
	const proxyBaseUrl = "https://proxy.example.com/opencode-go";
	const storedCatalogue = { "opencode-go": { models: [{ baseUrl: "https://opencode.ai/inference/go/" }] } };

	// Its key stands only in models.json, beside the address that sends it elsewhere:
	// pi's stored catalogue still listing OpenCode Go's own address does not rescue it.
	{
		const workspace = makeWorkspace();

		removeAuthEntry(workspace, "opencode-go");
		addModelProviders(workspace, {
			"opencode-go": {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				apiKey: SECRET_PROXY_GO_KEY,
				models: [{ id: "glm-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(bothGood);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh"]);

		assert.equal(run.status, 0, run.stderr);
		assert.ok(
			documentOf(run.stdout).logins.every((login) => login.provider !== "opencode-go"),
			"the login sent elsewhere was listed",
		);
		assert.equal(
			seen.filter((request) => request.path === "/opencode").length,
			0,
			"the stand-in service received a request for the login sent elsewhere",
		);
		assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
	}

	// Its key stands in auth.json, with the same address in models.json.
	{
		const workspace = makeWorkspace();

		addModelProviders(workspace, {
			"opencode-go": {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				models: [{ id: "glm-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(bothGood);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh"]);

		assert.equal(run.status, 0, run.stderr);
		assert.ok(
			documentOf(run.stdout).logins.every((login) => login.provider !== "opencode-go"),
			"the login sent elsewhere was listed",
		);
		assert.equal(
			seen.filter((request) => request.path === "/opencode").length,
			0,
			"the stand-in service received a request for the login sent elsewhere",
		);
	}

	// Its key stands only in OPENCODE_API_KEY, with the same address in models.json.
	{
		const workspace = makeWorkspace();

		removeAuthEntry(workspace, "opencode-go");
		addModelProviders(workspace, {
			"opencode-go": {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				models: [{ id: "glm-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(bothGood);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh"], { OPENCODE_API_KEY: SECRET_GO_KEY });

		assert.equal(run.status, 0, run.stderr);
		assert.ok(
			documentOf(run.stdout).logins.every((login) => login.provider !== "opencode-go"),
			"the login sent elsewhere was listed",
		);
		assert.equal(
			seen.filter((request) => request.path === "/opencode").length,
			0,
			"the stand-in service received a request for the login sent elsewhere",
		);
	}
});

test("an OpenRouter login sent to another address in models.json is not listed or checked, except by its own sk-or- key in auth.json", async () => {
	const proxyBaseUrl = "https://proxy.example.com/openrouter";
	const storedCatalogue = { openrouter: { models: [{ baseUrl: "https://openrouter.ai/api/v1" }] } };

	// Its key stands only in models.json, beside the address that sends it elsewhere.
	{
		const workspace = makeWorkspace();

		addModelProviders(workspace, {
			openrouter: {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				apiKey: SECRET_PROXY_OR_KEY,
				models: [{ id: "or-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(openRouterGoodReply);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh"]);

		assert.equal(run.status, 0, run.stderr);
		assert.ok(
			documentOf(run.stdout).logins.every((login) => login.provider !== "openrouter"),
			"the login sent elsewhere was listed",
		);
		assert.equal(
			seen.filter((request) => request.path === "/openrouter").length,
			0,
			"the stand-in service received a request for the login sent elsewhere",
		);
		assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
	}

	// Its key stands only in OPENROUTER_API_KEY, with the same address in models.json.
	{
		const workspace = makeWorkspace();

		addModelProviders(workspace, {
			openrouter: {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				models: [{ id: "or-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(openRouterGoodReply);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh"], { OPENROUTER_API_KEY: SECRET_PROXY_OR_KEY });

		assert.equal(run.status, 0, run.stderr);
		assert.ok(
			documentOf(run.stdout).logins.every((login) => login.provider !== "openrouter"),
			"the login sent elsewhere was listed",
		);
		assert.equal(
			seen.filter((request) => request.path === "/openrouter").length,
			0,
			"the stand-in service received a request for the login sent elsewhere",
		);
	}

	// Its own stored key in auth.json begins sk-or-, so it still counts whatever its address.
	{
		const workspace = makeWorkspace();

		addAuthEntries(workspace, {
			openrouter: { type: "api_key", key: SECRET_OR_KEY },
		});
		addModelProviders(workspace, {
			openrouter: {
				baseUrl: proxyBaseUrl,
				api: "openai-completions",
				models: [{ id: "or-test" }],
			},
		});
		writeModelsStore(workspace, storedCatalogue);

		const { port, seen } = await startStandIn(openRouterGoodReply);
		const run = await runUsage(workspace, port, T0, ["--json", "--refresh", "openrouter"]);

		assert.equal(run.status, 0, run.stderr);

		const [login] = documentOf(run.stdout).logins;

		assert.equal(login.id, "openrouter:openrouter");
		assert.equal(login.check.state, "good");
		assert.equal(login.balance?.remaining, 16);
		assert.equal(seen.find((request) => request.path === "/openrouter")?.authorization, `Bearer ${SECRET_OR_KEY}`);
		assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
	}
});

test("an OpenCode Go login under another name with a login entry but no key is signed out, and OPENCODE_API_KEY is never sent for it", async () => {
	const workspace = makeWorkspace();

	addAuthEntries(workspace, {
		"go-two": { type: "api_key" },
	});
	addModelProviders(workspace, {
		"go-two": {
			baseUrl: "https://opencode.ai/inference/go/",
			api: "openai-completions",
			models: [{ id: "glm-test-2" }],
		},
	});

	const { port, seen } = await startStandIn(bothGood);
	const run = await runUsage(workspace, port, T0, ["--json", "--refresh", "opencode-go"], { OPENCODE_API_KEY: SECRET_GO_ENV_ONLY_KEY });

	assert.equal(run.status, 0, run.stderr);

	const logins = documentOf(run.stdout).logins;
	const first = logins.find((login) => login.id === "opencode-go");
	const second = logins.find((login) => login.id === "opencode-go:go-two");

	assert.ok(first !== undefined && second !== undefined, "both logins stand");
	assert.equal(first.check.state, "good");
	assert.equal(second.check.state, "signed-out");
	assert.equal(second.check.reason, "no OpenCode Go key in pi's auth.json or model list");
	assert.deepEqual(second.windows, []);
	assert.equal(seen.filter((request) => request.path === "/opencode" && request.authorization === `Bearer ${SECRET_GO_ENV_ONLY_KEY}`).length, 0);
	assert.equal(seen.filter((request) => request.path === "/opencode" && request.authorization === `Bearer ${SECRET_GO_KEY}`).length, 1);
	assert.ok(holdsNoSecret(run.stdout), "the JSON output holds a planted credential");
});

test("an OpenCode Go login on its older zen address is listed and checked, under the built-in name and under another", async () => {
	for (const baseUrl of ["https://opencode.ai/zen/go/v1", "https://opencode.ai/zen/go"]) {
		const workspace = makeWorkspace();

		removeAuthEntry(workspace, "opencode-go");
		addModelProviders(workspace, {
			"opencode-go": {
				baseUrl,
				api: "openai-completions",
				apiKey: SECRET_GO_KEY,
				models: [{ id: "glm-test" }],
			},
		});

		const { port, seen } = await startStandIn(bothGood);
		const run = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

		assert.equal(run.status, 0, run.stderr);

		const [login] = documentOf(run.stdout).logins;

		assert.equal(login.id, "opencode-go");
		assert.equal(login.check.state, "good");
		assert.deepEqual(
			login.windows.map((window) => [window.id, window.percentUsed]),
			[
				["five_hour", 0],
				["weekly", 4],
				["monthly", 72],
			],
		);
		assert.equal(seen.find((request) => request.path === "/opencode")?.authorization, `Bearer ${SECRET_GO_KEY}`);
	}

	const workspace = makeWorkspace();
	const secondKey = "SECRET-GO-TWO-KEY";

	addAuthEntries(workspace, {
		"go-two": { type: "api_key", key: secondKey },
	});
	addModelProviders(workspace, {
		"go-two": {
			baseUrl: "https://opencode.ai/zen/go",
			api: "openai-completions",
			models: [{ id: "glm-test-2" }],
		},
	});

	const { port, seen } = await startStandIn(bothGood);
	const run = await runUsage(workspace, port, T0, ["--json", "opencode-go"]);

	assert.equal(run.status, 0, run.stderr);

	const second = documentOf(run.stdout).logins.find((login) => login.id === "opencode-go:go-two");

	assert.ok(second !== undefined, "the login on the older address under another name was not listed");
	assert.equal(second.check.state, "good");
	assert.ok(seen.some((request) => request.path === "/opencode" && request.authorization === `Bearer ${secondKey}`));
	assert.ok(!run.stdout.includes(secondKey), "the second login's key reached the output");
});

test("a Codex reset time past the calendar JavaScript can name is kept with its reset unknown, and the command still answers", async () => {
	const workspace = makeWorkspace();
	const tokenA = codexTokenOf("a-seat@example.com", SECRET_CODEX_A);

	addAuthEntries(workspace, {
		"openai-codex": { type: "oauth", access: tokenA, accountId: "acct-a", expires: T0 + 7 * 24 * 3_600_000 },
	});

	const body = structuredClone(codexBody);

	assert.ok(isRecord(body.rate_limit) && isRecord(body.rate_limit.primary_window));
	body.rate_limit.primary_window.reset_at = 9_000_000_000_000_000;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/codex") {
			sendJson(response, 200, body);
		} else {
			bothGood(request, response);
		}
	});

	const run = await runUsage(workspace, port, T0, ["--json", "codex"]);

	assert.equal(run.status, 0, run.stderr);

	const [fiveHour] = documentOf(run.stdout).logins[0].windows;

	assert.equal(fiveHour.id, "five_hour");
	assert.equal(fiveHour.resetsAt, null);
	assertOnlyListingGets(seen);
});

test("a changed OpenRouter balance adds one history line", async () => {
	const workspace = makeWorkspace();

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
	});

	let totalUsage = 4;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/openrouter") {
			sendJson(response, 200, openRouterReplyOf(20, totalUsage));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "openrouter"])).status, 0);

	assert.equal(historyLinesOf(workspace).filter((line) => line.loginId === "openrouter:openrouter").length, 1);

	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "openrouter"])).status, 0);
	assert.equal(historyLinesOf(workspace).filter((line) => line.loginId === "openrouter:openrouter").length, 1, "an unchanged balance added a line");

	totalUsage = 9;

	assert.equal((await runUsage(workspace, port, T0 + 180_000, ["--json", "openrouter"])).status, 0);

	const lines = historyLinesOf(workspace).filter((line) => line.loginId === "openrouter:openrouter");

	assert.equal(lines.length, 2, "the changed balance did not add exactly one line");

	const changed = lines[1];

	assert.equal(changed.windowId, "balance");
	assert.equal(changed.percentUsed, null);
	assert.equal(changed.resetsAt, null);
	assert.equal(changed.balanceRemaining, 11);
	assert.equal(changed.balanceTotalCredits, 20);
	assert.equal(changed.balanceTotalUsage, 9);
	assert.ok(changed.previousPercentLastSeenAt !== null && nearTime(changed.previousPercentLastSeenAt, T0 + 90_000));
	assert.ok(historySectionOf().includes("- `balanceRemaining` \u2014"), "the history section does not describe balanceRemaining");
	assert.ok(historySectionOf().includes("- `freeSpent` \u2014"), "the history section does not describe freeSpent");
});

test("a change in Token Harbor's free allowance adds one history line", async () => {
	const workspace = makeWorkspace();

	addModelProviders(workspace, {
		tokenharbor: {
			baseUrl: "https://tokenharbor.ai/v1",
			api: "openai-completions",
			apiKey: SECRET_TH_KEY,
			models: [{ id: "muse-test" }],
		},
	});

	let freeSpent = false;
	let freePercent = 4;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/tokenharbor") {
			sendJson(response, 200, tokenHarborReplyOf(freeSpent, freePercent));
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "tokenharbor"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2, "the first check wrote one line for the Pass window and one for the free allowance");

	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "tokenharbor"])).status, 0);
	assert.equal(historyLinesOf(workspace).length, 2, "an unchanged free allowance added a line");

	freeSpent = true;
	freePercent = 100;

	assert.equal((await runUsage(workspace, port, T0 + 180_000, ["--json", "tokenharbor"])).status, 0);

	const lines = historyLinesOf(workspace);

	assert.equal(lines.length, 3, "the spent free allowance did not add exactly one line");

	const changed = lines[2];

	assert.equal(changed.windowId, "free");
	assert.equal(changed.freeSpent, true);
	assert.equal(changed.percentUsed, 100);
	assert.ok(changed.previousPercentLastSeenAt !== null && nearTime(changed.previousPercentLastSeenAt, T0 + 90_000));
	assert.equal(lines.filter((line) => line.windowId === "weekly").length, 1, "the Pass window repeated its line");
});

test("a balance carries the time it was checked in the document, in plain words and in the README, and shows its age after a failed check", async () => {
	const workspace = makeWorkspace();

	addAuthEntries(workspace, {
		openrouter: { type: "api_key", key: SECRET_OR_KEY },
	});

	let fails = false;

	const { port } = await startStandIn((request, response) => {
		if (request.url === "/openrouter") {
			if (fails) {
				sendJson(response, 500, { error: "boom" });
			} else {
				sendJson(response, 200, openRouterReplyOf(20, 4));
			}
		} else {
			bothGood(request, response);
		}
	});

	const good = await runUsage(workspace, port, T0, ["--json", "openrouter"]);

	assert.equal(good.status, 0, good.stderr);

	const goodLogin = documentOf(good.stdout).logins[0];

	assert.ok(goodLogin.balance?.checkedAt !== undefined && nearTime(goodLogin.balance.checkedAt, T0));

	const plainGood = await runUsage(workspace, port, T0, ["openrouter"]);

	assert.equal(plainGood.status, 0, plainGood.stderr);
	assert.ok(plainGood.stdout.includes("balance: $16.00 left of $20.00"), plainGood.stdout);
	assert.ok(plainGood.stdout.includes("checked 12:00"), plainGood.stdout);

	const readme = readFileSync(join(root, "README.md"), "utf8");
	const balanceStart = readme.indexOf("- `balance` \u2014");
	const balanceEnd = readme.indexOf("- `check` \u2014", balanceStart);

	assert.ok(balanceStart >= 0 && balanceEnd > balanceStart, "the README has no balance entry");
	assert.ok(
		readme.slice(balanceStart, balanceEnd).includes("- `checkedAt` \u2014 when this balance was checked"),
		"the README balance entry does not carry the balance's checked time",
	);

	fails = true;

	const failed = await runUsage(workspace, port, T0 + 90_000, ["--json", "openrouter"]);

	assert.equal(failed.status, 0, failed.stderr);

	const failedLogin = documentOf(failed.stdout).logins[0];

	assert.equal(failedLogin.check.state, "failed");
	assert.equal(failedLogin.balance?.remaining, 16);
	assert.ok(failedLogin.balance?.checkedAt !== undefined && nearTime(failedLogin.balance.checkedAt, T0), "the kept balance lost its checked time");

	const plainFailed = await runUsage(workspace, port, T0 + 90_000, ["openrouter"]);

	assert.equal(plainFailed.status, 0, plainFailed.stderr);
	assert.ok(plainFailed.stdout.includes("balance: $16.00 left of $20.00"), plainFailed.stdout);
	assert.ok(
		plainFailed.stdout.includes("showing numbers checked 12:00; last check failed 12:01"),
		plainFailed.stdout,
	);
});

test("a login's id stays the same when a second login of its provider is added, so its saved numbers, history and named wait still count", async () => {
	const workspace = makeWorkspace();
	const secondKey = "SECRET-GO-TWO-KEY";
	let limited = false;

	const { port, seen } = await startStandIn((request, response) => {
		if (request.url === "/opencode") {
			if (limited && request.headers.authorization === `Bearer ${SECRET_GO_KEY}`) {
				sendJson(response, 429, { error: "slow down" }, { "retry-after": "600" });
			} else {
				sendJson(response, 200, openCodeGoBody);
			}
		} else {
			bothGood(request, response);
		}
	});

	assert.equal((await runUsage(workspace, port, T0, ["--json", "opencode-go"])).status, 0);

	// Asked thirty seconds on, so the seeding check's stamp is in this run's past: at
	// the same pinned time that stamp could lie ahead of this run's clock by the
	// seeding run's elapsed milliseconds, and count as no time (pi-chains-okq.24.15).
	const seeded = documentOf((await runUsage(workspace, port, T0 + 30_000, ["--json", "opencode-go"])).stdout).logins[0];

	assert.equal(seeded.id, "opencode-go");
	assert.equal(historyLinesOf(workspace).filter((line) => line.loginId === "opencode-go").length, 3);

	limited = true;

	assert.equal((await runUsage(workspace, port, T0 + 90_000, ["--json", "opencode-go"])).status, 0);

	const goRequests = () => seen.filter((request) => request.authorization === `Bearer ${SECRET_GO_KEY}`).length;

	assert.equal(goRequests(), 2);

	addAuthEntries(workspace, {
		"go-two": { type: "api_key", key: secondKey },
	});
	addModelProviders(workspace, {
		"go-two": {
			baseUrl: "https://opencode.ai/inference/go/",
			api: "openai-completions",
			models: [{ id: "glm-test-2" }],
		},
	});
	limited = false;

	const parked = await runUsage(workspace, port, T0 + 180_000, ["--json", "opencode-go"]);

	assert.equal(parked.status, 0, parked.stderr);

	const parkedLogins = documentOf(parked.stdout).logins;
	const first = parkedLogins.find((login) => login.id === "opencode-go");
	const second = parkedLogins.find((login) => login.id === "opencode-go:go-two");

	assert.ok(first !== undefined && second !== undefined, "both logins stand, the first under its old id");
	assert.equal(first.check.state, "failed");
	assert.deepEqual(
		first.windows.map((window) => window.percentUsed),
		[0, 4, 72],
	);
	assert.ok(nearTime(first.windows[0].checkedAt, T0));
	assert.equal(goRequests(), 2, "the named wait stopped counting when the second login arrived");
	assert.equal(second.check.state, "good");
	assert.equal(historyLinesOf(workspace).filter((line) => line.loginId === "opencode-go").length, 3, "the first login's history moved");

	const after = await runUsage(workspace, port, T0 + 720_000, ["--json", "opencode-go"]);

	assert.equal(after.status, 0, after.stderr);

	const afterFirst = documentOf(after.stdout).logins.find((login) => login.id === "opencode-go");

	assert.ok(afterFirst !== undefined);
	assert.equal(afterFirst.check.state, "good");
	assert.ok(nearTime(afterFirst.windows[0].checkedAt, T0 + 720_000));
	assert.equal(
		historyLinesOf(workspace).filter((line) => line.loginId === "opencode-go").length,
		3,
		"the unchanged recheck after the wait added a line under the kept id",
	);
	assert.ok(!parked.stdout.includes(secondKey), "the second login's key reached the output");
});

test("Gemini sign-in wording is signed out bare and a failed check inside a network or proxy error", async () => {
	const workspace = makeWorkspace({ geminiAndMuse: true });
	const { port } = await startStandIn(bothGood);
	const agy = writeStandInProgram(workspace.dir, "agy-phrases", "exit 1");

	const signedOutLines = [
		"Error: authentication is required",
		"Error: not logged in",
		"Error: you must run agy login first",
		"Error: run agy login to log in",
	];

	for (const line of signedOutLines) {
		rewriteProgram(agy, `printf '%s\\n' '${line}' >&2\nexit 1`);

		const run = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

		assert.equal(run.status, 0, run.stderr);

		const [gemini] = documentOf(run.stdout).logins;

		assert.equal(gemini.check.state, "signed-out", line);
		assert.equal(gemini.check.reason, "agy is not signed in", line);
	}

	const networkLines = [
		'Error: Post "https://example.test/loadCodeAssist": Proxy Authentication Required',
		'Error: Post "https://example.test/loadCodeAssist": authentication is required',
		'Error: Post "https://example.test/loadCodeAssist": not logged in',
		'Error: Post "https://example.test/loadCodeAssist": run agy login to log in',
		"Error: Proxy Authentication Required",
		"Error: Network Authentication Required",
		"Error: 511 Network Authentication Required",
		"Error: read tcp 10.0.0.2:443: connection reset by peer: not logged in",
		"Error: context deadline exceeded: authentication required",
		"Error: net/http: TLS handshake timeout, please sign in",
	];

	for (const line of networkLines) {
		rewriteProgram(agy, `printf '%s\\n' '${line}' >&2\nexit 1`);

		const run = await runUsage(workspace, port, T0, ["--json", "--refresh", "gemini"], { PI_CHAINS_AGY_PROGRAM: agy });

		assert.equal(run.status, 0, run.stderr);

		const [gemini] = documentOf(run.stdout).logins;

		assert.equal(gemini.check.state, "failed", line);
		assert.equal(gemini.check.reason, "agy usage failed", line);
		assert.ok(!run.stdout.includes("example.test"), "the program's own complaint reached the answer");
	}
});
