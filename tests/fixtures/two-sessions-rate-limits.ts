/**
 * Two pi sessions in one process, each on its own Codex login, showing their own login's
 * usage. The first session (chain/work, on codex-a) is prompted first and its request is
 * in flight, but the test provider holds its rate_limits event back for a fixed delay
 * (CHAINS_TEST_STREAM_EVENT_BEFORE_DELAY_BY_MODEL; 2500 ms here). The second session
 * (chain/scout, on codex-b) is then prompted, routed to codex-b and answered with its own
 * login's event; while that fixed delay is still running, the last seat routed in this
 * process is codex-b, not the codex-a the first event belongs to. An event credited to
 * the last routed seat would then show codex-b's login (and its number) in the first
 * session's footer, and the test reading each session's footer apart would catch it.
 * The crossing rests on that fixed delay outlasting the second session's routing and
 * answer: if the second session took longer than the delay to be routed, the first
 * event would arrive while the last routed seat was still codex-a, and the test would
 * pass without catching a mis-credit. It cannot fail falsely for this reason.
 * Each session binds a stand-in interface in tui mode whose setStatus appends
 * {session, key, text} to CHAINS_TEST_STATUS_LOG, so a test can read each session's
 * footer status apart.
 *
 * The environment is the one the Chains tests launch pi with (a temporary home and agent
 * folder, PI_CODING_AGENT_DIR, CHAINS_TEST_LOG and the provider's other test settings):
 * this script is launched in place of the pi binary, with tests/fixtures/test-provider.ts
 * and extensions/chains.ts as its extension paths. The first session's request is waited
 * for in the request log before the second session prompts, and the second session's
 * event in CHAINS_TEST_STREAM_EVENT_SIGNAL before the first session is left to finish,
 * so the order in which the sessions prompt and finish does not rest on sleeps. The
 * first session's event is not held by that signal wait, though: the provider holds it
 * for a fixed delay, so whether it arrives after the second session has been routed
 * depends on that delay outlasting the second session's routing and answer.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

const root = join(import.meta.dirname, "..", "..");
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? cwd, ".pi", "agent");
const signalPath = process.env.CHAINS_TEST_STREAM_EVENT_SIGNAL;
const statusPath = process.env.CHAINS_TEST_STATUS_LOG;
const requestLogPath = process.env.CHAINS_TEST_LOG;

/** Wait until the signal file names the line, so the second session's event (codex-b/terra, its only use here) has been handed over; give up after 30 seconds. */
const waitForSignal = async (line: string): Promise<void> => {
	const deadline = Date.now() + 30_000;

	while (Date.now() < deadline) {
		if (signalPath && existsSync(signalPath) && readFileSync(signalPath, "utf8").split("\n").includes(line)) {return;}

		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	throw new Error(`the stream event (${line}) never reached the signal file`);
};

/** Whether one request-log line names a request to this provider and model. */
const isRequestTo = (line: string, provider: string, model: string): boolean => {
	try {
		const record: unknown = JSON.parse(line);

		return typeof record === "object" && record !== null && "provider" in record && record.provider === provider && "model" in record && record.model === model;
	} catch {
		return false;
	}
};

/** Wait until the request log names a request to this provider and model, so that session's request is in flight in the provider; give up after 30 seconds. */
const waitForRequest = async (provider: string, model: string): Promise<void> => {
	const deadline = Date.now() + 30_000;

	while (Date.now() < deadline) {
		if (requestLogPath && existsSync(requestLogPath) && readFileSync(requestLogPath, "utf8").split("\n").some((line) => isRequestTo(line, provider, model))) {return;}

		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	throw new Error(`no request to ${provider}/${model} reached the provider`);
};

/**
 * A stand-in interface for one session: every method the runtime may call is a quiet no-op
 * except setStatus, which appends this session's footer statuses to the log the test reads.
 * A plain object, because the runtime spreads the interface it is given: a Proxy's methods
 * would not survive the spread, and setStatus would never reach this stand-in.
 */
const uiContextOf = (session: string): ExtensionUIContext => {
	const quiet = (): undefined => undefined;

	// SAFETY: the runtime calls only the methods listed here on this stand-in, and each is
	// present; setStatus records, the rest are quiet no-ops answering nothing.
	const ui = {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		editor: async () => undefined,
		custom: async () => undefined,
		notify: quiet,
		onTerminalInput: () => () => undefined,
		setStatus: (key: string, text: string | undefined) => {
			if (statusPath) {appendFileSync(statusPath, `${JSON.stringify({ session, key, text: text ?? null })}\n`);}
		},
		setWorkingMessage: quiet,
		setWorkingVisible: quiet,
		setWorkingIndicator: quiet,
		setHiddenThinkingLabel: quiet,
		setWidget: quiet,
		setFooter: quiet,
		setHeader: quiet,
		setTitle: quiet,
		pasteToEditor: quiet,
		setEditorText: quiet,
		getEditorText: () => "",
		addAutocompleteProvider: quiet,
		setEditorComponent: quiet,
		getEditorComponent: () => undefined,
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: quiet,
		getToolsExpanded: () => false,
		setToolsExpanded: quiet,
	} as unknown as ExtensionUIContext;

	return ui;
};

/** One session in this process on chain/<role>, bound to its stand-in interface in tui mode and put on that role. */
const sessionOn = async (role: string, label: string) => {
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		additionalExtensionPaths: [join(root, "tests", "fixtures", "test-provider.ts"), join(root, "extensions", "chains.ts")],
	});

	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd,
		agentDir,
		resourceLoader,
		settingsManager,
		sessionManager: SessionManager.inMemory(cwd),
	});

	await session.bindExtensions({ uiContext: uiContextOf(label), mode: "tui" });

	const model = session.modelRuntime.getModel("chain", role);

	if (!model) {throw new Error(`no chain/${role} model is registered in this pi process; chain models here: ${session.modelRuntime.getModels("chain").map((m) => m.id).join(", ")}`);}

	await session.setModel(model);

	return session;
};

const first = await sessionOn("work", "first");
const second = await sessionOn("scout", "second");

// The first session's request goes out first, but its rate_limits event is held back
// by the provider for a fixed delay (2500 ms here), not until it is signalled. The
// second session is expected to be routed to codex-b and answer — its event handed
// over — while that delay still runs, so when the first session's event arrives the
// last seat routed in this process is codex-b, not the event's own login. If the
// second session took longer than the delay to be routed, the first event would
// arrive first and this crossing would not happen (see the header).
const firstPrompt = first.prompt("say hello");

await waitForRequest("codex-a", "terra");
await second.prompt("say hello");
await waitForSignal("codex-b/terra");
await second.waitForIdle();
await firstPrompt;
await first.waitForIdle();

second.dispose();
first.dispose();
