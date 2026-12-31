/**
 * Two pi sessions in one process, as Archon shares one loaded extension between a Run's
 * nodes, compacting on the first while the second answers beside it: the first session
 * (chain/work, on test-a/alpha) and the second (chain/scout, on test-b/beta) each answer
 * once, both logins are then marked used up and due their retry, and the first session
 * compacts through pi. Its summary request is held in flight by the test provider after
 * its stream event (CHAINS_TEST_STREAM_EVENT_DELAY_BY_MODEL: 4 seconds for test-a/alpha,
 * 1.5 for test-b/beta in the test that launches this fixture), and while it waits the
 * second session sends its next message and answers on its own login. The first
 * session's summary therefore lands after the second session has routed and answered
 * (and cleared its own login's mark at its turn's end): a seat remembered from the
 * process-wide last routed request would name the second session's login at that
 * moment, leaving the first session's login marked, so its next message would be
 * refused and no mark_cleared line for it would follow the second login's own. Only
 * the summarised session's own seat may be cleared by its compaction. The environment is
 * the one the Chains tests launch pi with (a temporary home and agent folder,
 * PI_CODING_AGENT_DIR, CHAINS_TEST_LOG and the provider's other test settings): this script is launched in
 * place of the pi binary, with tests/fixtures/test-provider.ts and
 * extensions/chains.ts as its extension paths.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sessionOn, waitForSignal } from "./two-sessions.ts";

const accountsFile = process.env.CHAINS_TEST_ACCOUNTS ?? "";

const first = await sessionOn("work");
const second = await sessionOn("scout");

await first.prompt("say hello");
await first.waitForIdle();
await second.prompt("say hello");
await second.waitForIdle();

// Both logins are marked used up and due their retry, as though last tried 20 minutes ago.
const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const triedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();

mkdirSync(dirname(accountsFile), { recursive: true });
writeFileSync(accountsFile, `${JSON.stringify({
	accounts: {
		"test-a": { resetsAt, triedAt },
		"test-b": { resetsAt, triedAt },
	},
}, null, 2)}\n`);

// The first session compacts through pi: its summary request is held in flight after
// its stream event, while the second session routes and answers on its own login.
const compacting = first.compact();

await waitForSignal("test-a/alpha", 2);
const secondPrompt = second.prompt("say again");

await compacting;
await first.waitForIdle();
await secondPrompt;
await second.waitForIdle();

// The first session's next message answers on its login if the compaction cleared it.
await first.prompt("say again");
await first.waitForIdle();

second.dispose();
first.dispose();
