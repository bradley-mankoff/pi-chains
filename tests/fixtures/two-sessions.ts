/**
 * Two pi sessions in one process, as Archon shares one loaded extension between a Run's
 * nodes: both sessions are created here, in this one Node process, from the same extension
 * files and the same agent folder, and their prompts run interleaved. Both sessions run
 * on codex-a/terra. The first session (chain/work) is prompted and left in flight — the
 * test provider has emitted its refusal event and waits before failing
 * (CHAINS_TEST_STREAM_EVENT_DELAY_BY_MODEL, 2.5 seconds for codex-a/terra in the test
 * that launches this fixture) — while the second session (chain/scout) is prompted beside
 * it, and its own codex-a/terra request is held for the same 2.5 seconds after its refusal
 * event. The first session's failure therefore lands first, then the second's. A refusal
 * held for the first session must not be the one the second session's settle uses, and the
 * other way round.
 *
 * The environment is the one the Chains tests launch pi with (a temporary home and agent
 * folder, PI_CODING_AGENT_DIR, CHAINS_TEST_LOG and the provider's other test settings):
 * this script is launched in place of the pi binary, with tests/fixtures/test-provider.ts
 * and extensions/chains.ts as its extension paths. The first session's stream event is
 * waited for in CHAINS_TEST_STREAM_EVENT_SIGNAL before the second session prompts, so
 * the interleaving does not rest on sleeps.
 *
 * two-sessions-compact.ts and two-sessions-rate-limits.ts take waitForSignal and sessionOn
 * from here, so the scenario itself runs only when this file is the script launched.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

const root = join(import.meta.dirname, "..", "..");
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? cwd, ".pi", "agent");
const signalPath = process.env.CHAINS_TEST_STREAM_EVENT_SIGNAL;

/** Wait until the signal file names the line at least `count` times, so that request's stream event has been handed over; give up after 30 seconds. */
export const waitForSignal = async (line: string, count = 1): Promise<void> => {
	const deadline = Date.now() + 30_000;

	while (Date.now() < deadline) {
		if (signalPath && existsSync(signalPath) && readFileSync(signalPath, "utf8").split("\n").filter((named) => named === line).length >= count) {return;}

		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	throw new Error(`the stream event (${line}) never reached the signal file ${count} time(s)`);
};

/**
 * One session in this process on chain/<role>, created and put on that role. Each
 * session gets its own resource loader, reloaded for it: a loader shared between the
 * two creations hands the second session an extension runner whose registrations were
 * already drained into the first session's model runtime, leaving it no Chain models.
 * Given a stand-in interface, the session is bound to it in tui mode first.
 */
export const sessionOn = async (role: string, uiContext?: ExtensionUIContext) => {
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

	if (uiContext) {await session.bindExtensions({ uiContext, mode: "tui" });}

	const model = session.modelRuntime.getModel("chain", role);

	if (!model) {throw new Error(`no chain/${role} model is registered in this pi process; chain models here: ${session.modelRuntime.getModels("chain").map((m) => m.id).join(", ")}`);}

	await session.setModel(model);

	return session;
};

if (process.argv[1] === import.meta.filename) {
	const first = await sessionOn("work");
	const second = await sessionOn("scout");

	// The first session's request is refused in flight: its stream event has been handed to
	// the extension (and waits in the provider) before the second session is prompted at all.
	const firstPrompt = first.prompt("say hello");

	await waitForSignal("codex-a/terra");
	await second.prompt("say hello");
	await second.waitForIdle();
	await firstPrompt;
	await first.waitForIdle();

	second.dispose();
	first.dispose();
}
