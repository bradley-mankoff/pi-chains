/**
 * The Chain extension's parts (lib/chain/) and the file helper (lib/files.mjs): the parts have
 * no import cycle, pi loads exactly one extension — extensions/chains.ts — from a packed
 * copy of the package installed in a temporary pi folder, and the shared marks file's writers
 * run in separate Node processes against one file, as open pi sessions share it.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const root = join(import.meta.dirname, "..");
const testProvider = join(root, "tests", "fixtures", "test-provider.ts");
const strayPiWatch = join(root, "tests", "fixtures", "stray-pi-watch.cjs");

/** Every module file the extension's parts and their neighbours are made of, as paths from the package root. */
const moduleFiles = (): Array<string> => [
	"extensions/chains.ts",
	"bin/pi-chains-config.mjs",
	"lib/chains-rules.mjs",
	"lib/files.mjs",
	...readdirSync(join(root, "lib", "chain"))
		.filter((name) => name.endsWith(".ts"))
		.map((name) => `lib/chain/${name}`),
];

/** The relative modules one file imports, resolved to package paths: a `.js` specifier names the `.ts` file beside it. */
const importsOf = (relativePath: string): Array<string> => {
	const text = readFileSync(join(root, relativePath), "utf8");
	const imported: Array<string> = [];

	for (const match of text.matchAll(/(?:from\s+|import\s+)["'](\.[^"']+)["']/g)) {
		const specifier = match[1];
		const resolved = join(dirname(relativePath), specifier).replace(/\.js$/, ".ts");

		imported.push(resolved.split("\\").join("/"));
	}

	return imported;
};

test("the Chain extension's parts have no import cycle", () => {
	const files = moduleFiles();
	const graph = new Map(files.map((file) => [file, importsOf(file).filter((target) => files.includes(target))]));

	for (const part of ["shared-file", "usage-limits", "readings", "footer", "routing-log", "reporting"]) {
		assert.ok(graph.has(`lib/chain/${part}.ts`), `lib/chain/${part}.ts is one of the parts`);
	}

	assert.ok(graph.has("lib/files.mjs"), "lib/files.mjs is the one file helper");

	const state = new Map<string, "visiting" | "done">();
	const stack: Array<string> = [];

	const visit = (file: string): void => {
		state.set(file, "visiting");
		stack.push(file);

		for (const target of graph.get(file) ?? []) {
			if (state.get(target) === "visiting") {
				const cycle = [...stack.slice(stack.indexOf(target)), target].join(" -> ");

				assert.fail(`import cycle: ${cycle}`);
			}

			if (!state.has(target)) {visit(target);}
		}

		stack.pop();
		state.set(file, "done");
	};

	for (const file of files) {
		if (!state.has(file)) {visit(file);}
	}
});


/** One logged request, as the test provider writes it: its provider and model. */
type RequestRecord = { provider: string; model: string };

/** Whether a parsed log line is a request record naming its provider and model. */
const isRequestRecord = (value: unknown): value is RequestRecord =>
	typeof value === "object" &&
	value !== null &&
	"provider" in value &&
	typeof value.provider === "string" &&
	"model" in value &&
	typeof value.model === "string";

/** One logged request line as its record, or undefined when the line names no provider and model. */
const requestRecordOf = (line: string): RequestRecord | undefined => {
	const value: unknown = JSON.parse(line);

	return isRequestRecord(value) ? value : undefined;
};

/** The pids no pi started here may outlive, as the other test suites hand the stray-pi watcher. */
const testRunPids = (): string =>
	[process.pid, ...(process.env.NODE_TEST_CONTEXT ? [process.ppid] : [])].join(",");

test("pi loads exactly one extension from a packed copy of the package", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-packed-"));

	try {
		const pack = spawnSync("npm", ["pack", "--pack-destination", dir, "--ignore-scripts"], {
			cwd: root,
			encoding: "utf8",
		});

		assert.equal(pack.status, 0, pack.stderr || pack.stdout);

		const tarballName = readdirSync(dir).find((name) => name.endsWith(".tgz"));

		assert.ok(tarballName, "npm pack made a tarball");

		const tarball = join(dir, tarballName);
		const listing = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });

		assert.equal(listing.status, 0, listing.stderr);

		const entries = listing.stdout.split("\n").filter(Boolean);

		assert.deepEqual(
			entries.filter((entry) => entry.startsWith("package/extensions/")),
			["package/extensions/chains.ts"],
			"the packed package holds exactly one extension file",
		);

		for (const part of ["shared-file", "usage-limits", "readings", "footer", "routing-log", "reporting"]) {
			assert.ok(entries.includes(`package/lib/chain/${part}.ts`), `the packed package carries lib/chain/${part}.ts`);
		}

		assert.ok(entries.includes("package/lib/files.mjs"), "the packed package carries lib/files.mjs");

		for (const entry of [
			"package/bin/pi-chains-usage.mjs",
			"package/lib/usage/api-key.mjs",
			"package/lib/usage/api-key.d.mts",
			"package/lib/usage/reader.mjs",
			"package/lib/usage/reader.d.mts",
			"package/lib/usage/reset-time.mjs",
			"package/lib/usage/reset-time.d.mts",
			"package/lib/usage/run-program.mjs",
			"package/lib/usage/run-program.d.mts",
			"package/lib/usage/providers/claude.mjs",
			"package/lib/usage/providers/claude.d.mts",
			"package/lib/usage/providers/opencode-go.mjs",
			"package/lib/usage/providers/opencode-go.d.mts",
			"package/lib/usage/providers/gemini.mjs",
			"package/lib/usage/providers/gemini.d.mts",
			"package/lib/usage/providers/muse.mjs",
			"package/lib/usage/providers/muse.d.mts",
			"package/lib/usage/providers/codex.mjs",
			"package/lib/usage/providers/codex.d.mts",
			"package/lib/usage/providers/openrouter.mjs",
			"package/lib/usage/providers/openrouter.d.mts",
			"package/lib/usage/providers/tokenharbor.mjs",
			"package/lib/usage/providers/tokenharbor.d.mts",
		]) {
			assert.ok(entries.includes(entry), `the packed package carries ${entry}`);
		}

		const agentDir = join(dir, "agent");
		const packageDir = join(agentDir, "packages", "pi-chains");

		mkdirSync(packageDir, { recursive: true });

		const extract = spawnSync("tar", ["-xzf", tarball, "-C", packageDir, "--strip-components=1"], { encoding: "utf8" });

		assert.equal(extract.status, 0, extract.stderr);
		assert.ok(existsSync(join(packageDir, "extensions", "chains.ts")), "the unpacked package has its extension");

		writeFileSync(join(agentDir, "settings.json"), `${JSON.stringify({ packages: ["./packages/pi-chains"] })}\n`);

		const chainsFile = join(dir, "chains.json");

		writeFileSync(chainsFile, JSON.stringify({ pm: [{ model: "test/alpha", thinking: "medium" }] }));

		const home = join(dir, "home");
		const requestLog = join(dir, "requests.jsonl");

		mkdirSync(home, { recursive: true });

		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: home,
			PI_CODING_AGENT_DIR: agentDir,
			PI_CHAINS_FILE: chainsFile,
			XDG_STATE_HOME: join(dir, "state"),
			PI_SKIP_VERSION_CHECK: "1",
			PI_OFFLINE: "1",
			PI_TELEMETRY: "0",
			CHAINS_TEST_LOG: requestLog,
			CHAINS_TEST_FAILURES: join(dir, "failures.json"),
			CHAINS_TEST_HEADERS: join(dir, "headers.json"),
			CHAINS_TEST_SILENT_LOGINS: join(dir, "silent-logins.json"),
			NODE_OPTIONS: `--require "${strayPiWatch}"`,
			CHAINS_TEST_RUN_PIDS: testRunPids(),
		};

		delete env.CHAINS_TEST_OPENCODE_GO_USAGE;
		delete env.CHAINS_TEST_OPENCODE_GO_USAGE_HANG;
		delete env.CHAINS_TEST_OPENCODE_GO_USAGE_DELAY_MS;

		const run = spawnSync("pi", ["-ns", "-e", testProvider, "-p", "--model", "chain/pm", "say hello"], {
			cwd: dir,
			encoding: "utf8",
			env,
			timeout: 60_000,
			killSignal: "SIGKILL",
		});

		assert.equal(run.status, 0, run.stderr || run.stdout);
		assert.ok(run.stdout.includes("answered by alpha"), `the packed extension routed the request: ${run.stdout}`);

		const lines = readFileSync(requestLog, "utf8").split("\n").filter(Boolean);

		const requests = lines.flatMap((line) => {
			const request = requestRecordOf(line);

			return request === undefined ? [] : [request];
		});

		assert.equal(requests.length, lines.length, "every logged request names its provider and model");

		assert.deepEqual(
			requests.map((request) => [request.provider, request.model]),
			[["test", "alpha"]],
			"the request reached the Chains file's model through the packed extension",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/**
 * The shared marks file at its own seam: lib/chain/shared-file.ts's exported writers, run in
 * separate Node processes against one temporary accounts file, as open pi sessions on one Mac
 * share it. A child process loads the module through a one-file loader beside the writer: pi's
 * loader resolves a `.js` specifier to the `.ts` file beside it and plain Node's type stripping
 * does not, so the loader makes the same resolution for the child. The loader and the writer
 * are written into each test's temporary folder from the text below.
 */
const sharedFileLoader = [
	'import { existsSync } from "node:fs";',
	'import { fileURLToPath } from "node:url";',
	"export async function resolve(specifier, context, nextResolve) {",
	'\tif (specifier.endsWith(".js") && context.parentURL) {',
	'\t\tconst url = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);',
	"",
	"\t\tif (existsSync(fileURLToPath(url))) {return { url: url.href, shortCircuit: true };}",
	"\t}",
	"",
	"\treturn nextResolve(specifier, context);",
	"}",
	"",
].join("\n");

/** The writer process: one kind of mark for one login, repeated, after a ready file and a go file when given. */
const sharedFileWriter = [
	'import { register } from "node:module";',
	'import { existsSync, writeFileSync } from "node:fs";',
	'import { join } from "node:path";',
	'register("./loader.mjs", import.meta.url);',
	`const shared = await import("${pathToFileURL(join(root, "lib", "chain", "shared-file.ts")).href}");`,
	"const [kind, account, countText, resetsAtText, goFile, readyDir] = process.argv.slice(2);",
	"",
	'if (readyDir) {writeFileSync(join(readyDir, String(process.pid)), "");}',
	"",
	"if (goFile) {",
	"\twhile (!existsSync(goFile)) {Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);}",
	"}",
	"",
	"const resetsAt = Number(resetsAtText);",
	"",
	"for (let turn = 0; turn < Number(countText); turn += 1) {",
	'\tif (kind === "used") {shared.markUsedUp(account, { resetsAt });}',
	'\telse if (kind === "unavailable") {shared.markUnavailable(account + "/alpha");}',
	'\telse if (kind === "planned") {shared.setPlannedMark(account, resetsAt, 95, undefined, "weekly");}',
	"}",
	"",
].join("\n");

/** Write the loader and the writer into one temporary folder and name the writer. */
const makeSharedWriter = (dir: string): string => {
	writeFileSync(join(dir, "loader.mjs"), sharedFileLoader);

	const script = join(dir, "writer.mjs");

	writeFileSync(script, sharedFileWriter);

	return script;
};

/** Run one writer process against one state home to completion, or kill it after thirty seconds. */
const runSharedWriter = (script: string, stateHome: string, args: Array<string>): Promise<{ status: number | null; stderr: string; elapsedMs: number }> =>
	new Promise((resolve, reject) => {
		const started = Date.now();

		const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", script, ...args], {
			env: { ...process.env, XDG_STATE_HOME: stateHome },
			stdio: ["ignore", "ignore", "pipe"],
		});

		let stderr = "";

		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);

		child.on("error", reject);
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stderr, elapsedMs: Date.now() - started });
		});
	});

/** Wait until every writer process has written its ready file, or fail after thirty seconds. */
const waitForReadyWriters = async (readyDir: string, count: number): Promise<void> => {
	const deadline = Date.now() + 30_000;

	while (readdirSync(readyDir).length < count) {
		if (Date.now() > deadline) {assert.fail(`only ${readdirSync(readyDir).length} of ${count} writers became ready`);}

		await new Promise((done) => {
			setTimeout(done, 5);
		});
	}
};

/** The shared file as a test reads it back: the three mark maps a writer writes. */
type StoredSharedFile = {
	accounts?: Record<string, { resetsAt: string }>;
	unavailable?: Record<string, { triedAt?: string }>;
	planned?: Record<string, { resetsAt: string; utilization?: number; windowId?: string }>;
};

/** Whether a parsed file is an object a test can read its mark maps from. */
const isStoredSharedFile = (value: unknown): value is StoredSharedFile => typeof value === "object" && value !== null;

/** Read and parse the shared file at one path, failing the test when it is not a JSON object. */
const storedSharedFileOf = (path: string): StoredSharedFile => {
	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	assert.ok(isStoredSharedFile(parsed), `${path} holds a JSON object`);

	return parsed;
};

/** The kind of mark a writer for one login in a row sets: used-up, unavailable and planned marks take turns by login. */
const writerKindOf = (index: number): string => (index % 3 === 0 ? "used" : index % 3 === 1 ? "unavailable" : "planned");

test("twenty processes setting marks together leave every login's mark in the shared file", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-shared-file-"));

	try {
		const script = makeSharedWriter(dir);
		const stateHome = join(dir, "state");
		const accounts = join(stateHome, "pi-chains", "accounts.json");
		const goFile = join(dir, "go");
		const readyDir = join(dir, "ready");

		mkdirSync(readyDir, { recursive: true });

		const resetsAt = Date.now() + 3_600_000;
		const logins = Array.from({ length: 20 }, (unused, index) => `login-${String(index).padStart(2, "0")}`);
		const runs = logins.map((login, index) => runSharedWriter(script, stateHome, [writerKindOf(index), login, "12", String(resetsAt), goFile, readyDir]));

		await waitForReadyWriters(readyDir, 20);
		writeFileSync(goFile, "");

		const results = await Promise.all(runs);

		for (const run of results) {assert.equal(run.status, 0, run.stderr);}

		const file = storedSharedFileOf(accounts);

		assert.deepEqual(Object.keys(file.accounts ?? {}).sort(), logins.filter((unused, index) => index % 3 === 0));
		assert.deepEqual(Object.keys(file.unavailable ?? {}).sort(), logins.filter((unused, index) => index % 3 === 1).map((login) => `${login}/alpha`));
		assert.deepEqual(Object.keys(file.planned ?? {}).sort(), logins.filter((unused, index) => index % 3 === 2));
		assert.deepEqual(file.planned?.["login-02"], { resetsAt: new Date(resetsAt).toISOString(), utilization: 95, windowId: "weekly" });
		assert.equal(existsSync(`${accounts}.lock`), false, "no lock folder is left behind");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("setting the same planned mark again leaves the shared file untouched", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-shared-file-"));

	try {
		const script = makeSharedWriter(dir);
		const stateHome = join(dir, "state");
		const accounts = join(stateHome, "pi-chains", "accounts.json");
		const args = ["planned", "codex-a", "1", String(Date.now() + 3_600_000), "", ""];

		const first = await runSharedWriter(script, stateHome, args);

		assert.equal(first.status, 0, first.stderr);

		const before = statSync(accounts);
		const second = await runSharedWriter(script, stateHome, args);

		assert.equal(second.status, 0, second.stderr);

		const after = statSync(accounts);

		assert.equal(after.ino, before.ino, "the file was replaced");
		assert.equal(after.mtimeMs, before.mtimeMs, "the file was rewritten");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a lock left by a dead process older than ten seconds is taken over and the change is written", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-shared-file-"));

	try {
		const script = makeSharedWriter(dir);
		const stateHome = join(dir, "state");
		const accounts = join(stateHome, "pi-chains", "accounts.json");
		const lockPath = `${accounts}.lock`;

		mkdirSync(lockPath, { recursive: true });
		utimesSync(lockPath, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));

		const run = await runSharedWriter(script, stateHome, ["used", "codex-a", "1", String(Date.now() + 3_600_000), "", ""]);

		assert.equal(run.status, 0, run.stderr);
		assert.ok(storedSharedFileOf(accounts).accounts?.["codex-a"] !== undefined, "the mark stands in the file");
		assert.equal(existsSync(lockPath), false, "the taken-over lock was released");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("while another process holds a fresh lock a change is written after about two seconds and the lock is left standing", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-shared-file-"));

	try {
		const script = makeSharedWriter(dir);
		const stateHome = join(dir, "state");
		const accounts = join(stateHome, "pi-chains", "accounts.json");
		const lockPath = `${accounts}.lock`;

		mkdirSync(lockPath, { recursive: true });

		const run = await runSharedWriter(script, stateHome, ["used", "codex-a", "1", String(Date.now() + 3_600_000), "", ""]);

		assert.equal(run.status, 0, run.stderr);
		assert.ok(run.elapsedMs >= 1500 && run.elapsedMs < 10_000, `the change took ${run.elapsedMs}ms`);
		assert.ok(storedSharedFileOf(accounts).accounts?.["codex-a"] !== undefined, "the mark stands in the file");
		assert.ok(existsSync(lockPath), "the other holder's lock was left standing");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("no lock folder is left behind when writing the shared file fails", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-shared-file-"));

	try {
		const script = makeSharedWriter(dir);
		const stateHome = join(dir, "state");
		const accounts = join(stateHome, "pi-chains", "accounts.json");

		// The accounts path itself is a folder, so replacing it with the written file fails.
		mkdirSync(accounts, { recursive: true });

		const run = await runSharedWriter(script, stateHome, ["used", "codex-a", "1", String(Date.now() + 3_600_000), "", ""]);

		assert.notEqual(run.status, 0, "the write was expected to fail");
		assert.equal(existsSync(`${accounts}.lock`), false, "no lock folder is left behind");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
