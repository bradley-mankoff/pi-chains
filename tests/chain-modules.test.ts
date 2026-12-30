/**
 * The Chain extension's parts (lib/chain/) and the file helper (lib/files.mjs): the parts have
 * no import cycle, and pi loads exactly one extension — extensions/chains.ts — from a packed
 * copy of the package installed in a temporary pi folder.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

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
