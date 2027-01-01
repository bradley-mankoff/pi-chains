/**
 * A Chain is the ordered list of models one role runs on (GLOSSARY.md, fac-qpv.1).
 * These tests drive the seam the Chains Spec names: a pi session in print mode with
 * the Chains extension loaded, a temporary Chains file, and a provider at the edge
 * that records which physical model each request reached.
 *
 * The account marks, the seat turns and the usage-limit messages live in files a test can
 * read after a session, because other agents on the Mac read the same ones: HOME is the
 * temporary home of one "Mac", and two sessions there share its marks and its turns.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { BeforeModelChangeMode } from "./fixtures/before-model-change.ts";
import type { ServingListenerMode } from "./fixtures/serving-recorder.ts";

const root = join(import.meta.dirname, "..");
const chainsExtension = join(root, "extensions", "chains.ts");
const testProvider = join(root, "tests", "fixtures", "test-provider.ts");
const noticeExtension = join(root, "tests", "fixtures", "notice.ts");
const busyMessagesExtension = join(root, "tests", "fixtures", "busy-messages.ts");
const statusRecorderExtension = join(root, "tests", "fixtures", "status-recorder.ts");
const modelSwitchExtension = join(root, "tests", "fixtures", "model-switch.ts");
const directRequestExtension = join(root, "tests", "fixtures", "direct-request.ts");
const registrationConflictExtension = join(root, "tests", "fixtures", "registration-conflict.ts");
const beforeModelChangeExtension = join(root, "tests", "fixtures", "before-model-change.ts");
const servingExtension = join(root, "tests", "fixtures", "serving-recorder.ts");
const loopingExtension = join(root, "tests", "fixtures", "looping.ts");
const branchSummaryExtension = join(root, "tests", "fixtures", "branch-summary.ts");
const extensionCompactionExtension = join(root, "tests", "fixtures", "extension-compaction.ts");
const extensionBranchSummaryExtension = join(root, "tests", "fixtures", "extension-branch-summary.ts");
const directInBeforeCompactExtension = join(root, "tests", "fixtures", "direct-in-before-compact.ts");
const standinProviderModule = join(root, "tests", "fixtures", "standin-provider.mjs");
const twoSessionsScript = join(root, "tests", "fixtures", "two-sessions.ts");
const twoSessionsCompactScript = join(root, "tests", "fixtures", "two-sessions-compact.ts");
const twoSessionsRateLimitsScript = join(root, "tests", "fixtures", "two-sessions-rate-limits.ts");

/** The preload every test pi carries so it stops itself when its test run ends, even stuck in a loop (pi-chains-okq.26.1). */
const strayPiWatch = join(root, "tests", "fixtures", "stray-pi-watch.cjs");

/** The preload a test that waits out a long timer carries beside the watcher: pi's clock jumps forward when such a timer is armed, so the timer fires as it does when its time comes (tests/fixtures/clock-forward.cjs). */
const clockForward = join(root, "tests", "fixtures", "clock-forward.cjs");

/**
 * The cached-compaction add-on these tests load beside the Chains extension, where this Mac
 * installs it: the git clone pi keeps for the `git:github.com/bradley-mankoff/pi-cached-compaction`
 * package in its agent folder, else the add-on's own project or fork checkout. A test that loads
 * it asserts the file is there, so a Mac without the add-on fails naming it rather than passing
 * on pi's own compaction.
 */
const cachedCompactionExtension = [
	process.env.PI_CACHED_COMPACTION_EXTENSION,
	join(homedir(), ".pi", "agent", "git", "github.com", "bradley-mankoff", "pi-cached-compaction", "index.ts"),
	join(homedir(), "Developer", "projects", "pi-cached-compaction", "index.ts"),
	join(homedir(), "Developer", "projects", "forks", "nicobailon", "pi-cached-compaction", "index.ts"),
].find((candidate) => candidate !== undefined && existsSync(candidate));

const chains = {
	pm: [{ model: "test/alpha", thinking: "medium" }],
	"spec-review": [{ model: "test/alpha", thinking: "medium" }],
	work: [
		{ model: "test/alpha", thinking: "high" },
		{ model: "test/beta", thinking: "max" },
	],
	scout: [{ model: "test/alpha", thinking: "max" }],
};

/** The Mac's account marks as the shared file holds them: when each account resets and was last tried, and whether the reset was given or guessed and why the login was refused, when the mark carries them. */
type SharedMarks = Record<string, { resetsAt: string; triedAt?: string; resetSource?: string; reason?: string }>;

/** One JSON value the test writes to a file: settings and the shared file hold only JSON. */
type JsonValue = string | number | boolean | null | Array<JsonValue> | { [key: string]: JsonValue };

/** One JSON object from a file the test reads or writes. */
type JsonObject = { [key: string]: JsonValue };

/** The shared file's marks, planned marks and turn count, as an earlier session left them for the next session to read. */
type AccountsBody = { seatTurns?: number; accounts: SharedMarks; planned?: Record<string, PlannedMark>; unavailable?: Record<string, UnavailableMark> };

/** A mark a test writes: a string is a mark the Mac wrote just now; an object gives both times, or none for a mark from before triedAt existed. */
type MarkSetup = string | { resetsAt: string; triedAt?: string };

/** The marks each request found in the shared file when it arrived, as the provider logged them, when it arrived in epoch milliseconds, and the final payload it carried. */
type Request = {
	provider: string;
	model: string;
	reasoning: string | null;
	payload?: { model?: unknown; service_tier?: unknown };
	accounts: SharedMarks;
	/** The unavailable marks the shared file held when this request arrived, by login and model. */
	unavailable: Record<string, UnavailableMark>;
	arrivedAt?: number;
};

/** One seat a routing line names: the account a session reached a model through, and the model. */
type RoutingSeat = { account: string; model: string };

/** One routing log line: one routing event, the session and role that made it, and the seat it left and moved to. */
type RoutingLine = {
	time: string;
	event: string;
	session: string;
	role: string;
	from: RoutingSeat | null;
	to: RoutingSeat | null;
	reason?: string;
	resetsAt?: string;
	resetSource?: string;
	rawReason?: string;
	utilization?: number;
	windowId?: string;
	serviceTier?: string;
};

/** One line of a pi session file. A thinking_level_change line carries the selected level beside its type. */
type SessionLine = {
	type: string;
	id?: string;
	summary?: string;
	fromHook?: boolean;
	provider?: string;
	modelId?: string;
	thinkingLevel?: string;
	content?: string;
	message?: {
		role: string;
		provider?: string;
		model?: string;
		thinkingLevel?: string;
		stopReason?: string;
		errorMessage?: string;
	};
};

/** One account's message, recorded beside the tests with where it came from. */
type RecordedLimit = {
	id: string;
	account: string;
	model: string;
	fallback: { account: string; model: string };
	message: string;
	reset: { kind: "minutes"; minutes: number } | { kind: "clock"; hour: number; minute: number; timeZone: string };
	source: string;
};

/** Whether a value is a JSON object the tests can read named fields from. */
const isJsonObject = (value: unknown): value is object =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value carries the reset time a recorded usage-limit message names. */
const isRecordedReset = (value: unknown): value is RecordedLimit["reset"] => {
	if (!isJsonObject(value) || !("kind" in value)) {return false;}

	if (value.kind === "minutes") {return "minutes" in value && typeof value.minutes === "number";}

	if (value.kind !== "clock") {return false;}

	if (!("hour" in value) || typeof value.hour !== "number") {return false;}

	if (!("minute" in value) || typeof value.minute !== "number") {return false;}

	return "timeZone" in value && typeof value.timeZone === "string";
};

/** Whether a value is one recorded usage-limit message with where it came from. */
const isRecordedLimit = (value: unknown): value is RecordedLimit => {
	if (!isJsonObject(value)) {return false;}

	if (!("id" in value) || typeof value.id !== "string") {return false;}

	if (!("account" in value) || typeof value.account !== "string") {return false;}

	if (!("model" in value) || typeof value.model !== "string") {return false;}

	if (!("fallback" in value) || !isJsonObject(value.fallback)) {return false;}

	if (!("account" in value.fallback) || typeof value.fallback.account !== "string") {return false;}

	if (!("model" in value.fallback) || typeof value.fallback.model !== "string") {return false;}

	if (!("message" in value) || typeof value.message !== "string") {return false;}

	if (!("source" in value) || typeof value.source !== "string") {return false;}

	return "reset" in value && isRecordedReset(value.reset);
};

const recordedLimitsRaw: unknown = JSON.parse(readFileSync(join(root, "tests", "fixtures", "usage-limits.json"), "utf8"));

if (!Array.isArray(recordedLimitsRaw)) {
	throw new Error("tests/fixtures/usage-limits.json must hold a list of recorded usage-limit messages");
}

const recordedLimits: Array<RecordedLimit> = recordedLimitsRaw.filter(isRecordedLimit);

if (recordedLimits.length !== recordedLimitsRaw.length) {
	throw new Error("tests/fixtures/usage-limits.json must hold only recorded usage-limit messages");
}

/** One recorded usage-limit message by id; the fixtures file holds where each came from. */
const limitFor = (id: string): RecordedLimit => {
	const limit = recordedLimits.find((entry) => entry.id === id);
	assert.ok(limit, `tests/fixtures/usage-limits.json has no usage-limit message with id "${id}"`);

	return limit;
};

const chainFor = (limit: RecordedLimit) => [
	{ model: `${limit.account}/${limit.model}`, thinking: "high" },
	{ model: `${limit.fallback.account}/${limit.fallback.model}`, thinking: "max" },
];

/**
 * An entry of a Chain that names its seats as a group (GLOSSARY.md, `Seat`): one model,
 * reached through any of the group's accounts to the same provider.
 */
const seatsEntry = (model: string, seats: Array<string>, thinking = "high") => ({ model, seats, thinking });

/** The two ChatGPT seats, as the other Mac's Chains name them. */
const SEATS = ["codex-a", "codex-b"];
const HOUR_MS = 60 * 60 * 1000;

/** Times relative to now, as the shared file writes them. */
const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const inAnHour = (): string => new Date(Date.now() + HOUR_MS).toISOString();

/** Both seats failing on one model, each with its own account's recorded usage-limit message. */
const bothSeatsUsedUp = (model: string): Record<string, string> =>
	Object.fromEntries(SEATS.map((seat) => [`${seat}/${model}`, limitFor(seat).message]));

/** One `ctx.ui.setStatus` call the recording interface stub saw: its key and text, null when the status was cleared. A two-sessions-in-one-process fixture also names the session that published it. */
type StatusRecord = { key: string; text: string | null; session?: string };

/** What one pi process printed, asked its provider, and wrote to its session and the Mac's marks. */
type PiOutput = {
	status: number | null;
	stdout: string;
	stderr: string;
	requests: Array<Request>;
	session: Array<SessionLine>;
	/** The accounts marked used up on this Mac, from the shared file, by provider to reset time. */
	accounts: Record<string, string>;
	/** The same marks with the time each account was last tried, as the shared file holds them after the session. */
	marks: SharedMarks;
	/** The Mac's planned marks, from the shared file, by account to reset time and reading. */
	plannedMarks: Record<string, PlannedMark>;
	/** The Mac's unavailable marks, from the shared file, by login and model to when the seat was last tried. */
	unavailableMarks: Record<string, UnavailableMark>;
	/** Every footer status the recording interface stub saw, in the order pi received them. */
	statuses: Array<StatusRecord>;
};

type Options = {
	/** The Chains file's contents; invalid text stands in for a bad edit. */
	chainsFile?: string;
	/** Leave PI_CODING_AGENT_DIR unset, so pi reads its default agent folder, ~/.pi/agent. */
	useDefaultAgentDir?: boolean;
	/** Load the extension the way an AI node of a Run does, from the agent folder's extensions/. */
	fromPiFolder?: boolean;
	/** The session is expected to fail, as it does when its Chain names a model this Mac lacks. */
	expectFailure?: boolean;
	/** Account marks to put in the shared file before the session starts. */
	accounts?: Record<string, MarkSetup>;
	/** The turn count to put in the shared file, as the Mac's earlier sessions left it. */
	seatTurns?: number;
	/** What the test provider fails with, by "provider/model"; a string fails every request. */
	failures?: Record<string, string | { message: string; times?: number; after?: number }>;
	/** pi's settings.json, for a test that needs its retry to finish quickly. */
	settings?: JsonObject;
	/** The test Mac's state folder, relative to its work folder, when a test sets XDG_STATE_HOME. */
	stateHome?: string;
	/** The agent folder this session uses, when it differs from the workspace's. */
	agentDir?: string;
	/** The pane Chains file's contents; when set, PI_CHAINS_FILE points at it. */
	paneChainsFile?: string;
	/** The explicit PI_CHAINS_FILE value; when absent, the workspace's pane file is used. "" means empty. */
	piChainsFile?: string;
	/** The account whose mark the test provider's probe tool removes when it runs, as though its usage came back mid-turn. */
	probeClearsAccount?: string;
	/** The account whose mark the test provider's probe tool makes due its retry probe when it runs, as though 15 minutes passed mid-turn. */
	probeAgesAccount?: string;
	/** The account whose mark a request the test provider fails removes before answering, as though another session cleared it while the request was in flight. */
	failureClearsAccount?: string;
	/** The account whose planned mark the test provider removes from the shared file at each new message, as though another session's reading or the reset itself cleared it while this session sat idle. */
	inputClearsPlannedAccount?: string;
	/** The account whose used-up mark the test provider removes from the shared file at each new message, as though another session cleared it or its reset passed while this session sat idle. */
	inputClearsAccount?: string;
	/** The routing log's contents before the session starts, lines a test seeds as earlier sessions wrote them. */
	routingLog?: string;
	/** The headers the test provider reports with each response, by "provider/model"; a list gives one set per response. */
	headers?: Record<string, { headers: Record<string, string> } | Array<{ headers: Record<string, string> }>>;
	/** The raw provider stream events the test provider emits through pi's hook, by "provider/model"; a list gives one event per request. */
	streamEvents?: Record<string, JsonValue | Array<JsonValue>>;
	/** How long the test provider waits after emitting a model's stream event, in milliseconds, by "provider/model": holds that request in flight while another runs beside it. */
	streamEventDelaysByModel?: Record<string, number>;
	/** How long the test provider waits before emitting a model's stream event, in milliseconds, by "provider/model": holds the event itself back while another session runs beside it. */
	streamEventBeforeDelaysByModel?: Record<string, number>;
	/** Logins whose provider never reports a response, as the Muse Code and Antigravity bridges do not. */
	silentLogins?: Array<string>;
	/** Planned marks to put in the shared file before the session starts. */
	plannedAccounts?: Record<string, PlannedMark>;
	/** Unavailable marks to put in the shared file before the session starts, by login and model. */
	unavailableAccounts?: Record<string, UnavailableMark>;
	/** Load the cached-compaction add-on beside the Chains extension, as every pi folder on this Mac has it. */
	cachedCompaction?: boolean;
	/** Load the stand-in before-model-change listener in this mode: record the event, start a compaction that never ends until stopped, reject its answer, answer in the wrong shape, or never answer at all. */
	beforeModelChange?: BeforeModelChangeMode;
	/** Load the stand-in pi-chains:serving listener in this mode: record each announcement, or record it and fail. */
	serving?: ServingListenerMode;
	/** Load the notice fixture, whose /notice command sends a custom message with triggerTurn, as the Factory's Notices start a Manager's turns. */
	notice?: boolean;
	/** Load the branch-summary fixture, whose /branchsummary command navigates to the first user message with a summary of the branch left behind. */
	branchSummary?: boolean;
	/** Load the extension-compaction fixture, which makes its own compaction summary on the model that answered last ("supply"), cancels the compaction ("cancel"), or sends its request and then returns nothing so pi makes the summary itself ("fail"). */
	extensionCompaction?: "supply" | "cancel" | "fail";
	/** Load the extension-compaction fixture before the Chains extension, so its session_before_compact handler runs first, as pi's package order can arrange. */
	extensionCompactionBeforeChains?: boolean;
	/** Load the extension-branch-summary fixture, which makes its own branch summary on the model that answered last in the branch being summarized. */
	extensionBranchSummary?: boolean;
	/** Load the direct-in-before-compact fixture, which makes a direct request to chain/scout inside its session_before_compact handler, then lets pi summarise itself. */
	directInBeforeCompact?: boolean;
	/** The prompt-cache read, in tokens, the test provider reports on every answer, as a warm cache does. */
	cacheRead?: number;
	/** How long, in milliseconds, the probe tool waits when it runs. */
	probeDelayMs?: number;
	/** How long the test provider's settle-boundary handler waits on a used-up stop, so a test can abort the run there. */
	beforeSettleDelayMs?: number;
	/** The service_tier the test provider puts on each request's payload before pi's payload handlers run, as the other Mac's tier add-on leaves it. */
	payloadServiceTier?: string;
	/** The model the test provider puts on each request's payload, when a test gives a request a payload that is not the routed model. */
	payloadModel?: string;
	/** Resume this session file instead of starting a new session, as pi --session does. */
	sessionFile?: string;
	/** The model a resumed session is started with, as pi --session --model does; chain/work when unset. */
	sessionModel?: string;
	/** The folder the pi process starts in, when a test starts it inside a project repo in the workspace. */
	cwd?: string;
	/** The payload OpenCode Go's usage service returns, for a test that gives an opencode-go answer a rolling reading. */
	openCodeGoUsage?: JsonValue;
	/** Stand in for an OpenCode Go usage service that never answers, for a test that a session never waits on it. */
	openCodeGoUsageHangs?: boolean;
	/** How long, in milliseconds, OpenCode Go's usage service takes to answer, for a test that a late reading does not crash or hold the run. */
	openCodeGoUsageDelayMs?: number;
	/** The usage reader's saved file (its `logins` map), written under the state folder as pi-chains/usage.json, for a test that gives pi-chains saved reader readings. */
	readerUsage?: JsonValue;
	/** The reply a stand-in `muse` program prints for `muse usage --json`, kept in a payload file the program re-reads each run, for a test that rewrites Muse Code's percent mid-session. */
	museUsage?: JsonValue;
	/** The reply a stand-in `agy` program prints for `agy usage --json`, kept in a payload file the program re-reads each run, for a test that gives Gemini its weekly percent. */
	agyUsage?: JsonValue;
	/** The payload the stand-in provider part's service answers with (its five-hour percent and reset), kept in a file the test provider re-reads each fetch. */
	standinUsage?: { percentUsed: number; resetsAt: string };
	/** The payload Token Harbor's allowance check returns, written for the test provider to answer with: plan_exhausted, exhausted, reset_at. */
	tokenHarborAllowance?: JsonValue;
	/** Record every footer status the session publishes, through the recording interface stub. */
	recordStatus?: boolean;
	/** How long, in milliseconds, a TUI session stays open past its answer before the driver stops it, so a status published after the answer still lands. */
	tuiSettleMs?: number;
	/** Shorten, in milliseconds, the once-a-minute reader ask a pane with a screen makes, so a test can watch an idle pane ask again without waiting a minute (pi-chains-okq.24.7). */
	footerRefreshMs?: number;
	/** Load the busy-messages fixture, sending itself this many follow-up user messages a second apart from session start, so a test's pane stays busy (pi-chains-okq.24.7). */
	busyMessages?: number;
	/** Have the TUI driver ask pi to quit after the answer, instead of killing it, so a test can judge that pi exits at once (pi-chains-okq.24.7). */
	tuiQuitAfterAnswer?: boolean;
	/** The "provider/model" the model-switch fixture's /pickmodel command picks by hand, as a person picking a model would. */
	pickModel?: string;
	/** The thinking level the model-switch fixture's /pickthinking command picks by hand, as a person picking a thinking level would. */
	pickThinking?: string;
	/** The "chain/<role>" the direct-request fixture's /direct command requests directly, as another add-on would. */
	directModel?: string;
	/** Load the fixture whose physical chain/extra model makes pi throw when a re-read tries to register role "extra" after start-up, as a stale runtime does. */
	registrationConflicts?: boolean;
	/** Plant an auth.json holding Claude and Codex logins, so the usage reader finds those logins in this workspace (pi-chains-okq.24.12). */
	readerLogins?: boolean;
	/** Point the reader's Claude and Codex checks at a stand-in service on this port (startReaderStandIn), instead of the dead local address every other pi launch uses. */
	readerStandInPort?: number;
	/** Load the looping fixture, which records its pid in this file and then loops for ever (pi-chains-okq.26.1). */
	loopReadyFile?: string;
	/** Carry the clock-forward preload, so a long timer this pi arms (a timed resume twenty minutes out) fires almost at once on a jumped clock instead of being waited out. */
	clockForward?: boolean;
	/** How long the single-pi helper waits for pi before stopping it, in milliseconds; 60_000 when absent. */
	timeoutMs?: number;
};

/** One temporary Mac: a HOME, an agent folder, and the files the test provider and the Chains read. */
type Workspace = {
	dir: string;
	home: string;
	agentDir: string;
	chainsFile: string;
	/** The state folder the session's XDG_STATE_HOME names, when a test sets one. */
	stateHome?: string;
	/** The pane Chains file PI_CHAINS_FILE points at, when a test sets one. */
	paneChainsFile?: string;
	/** The account the probe tool clears when it runs, when a test sets one. */
	probeClearsAccount?: string;
	/** The account the probe tool makes due its retry probe when it runs, when a test sets one. */
	probeAgesAccount?: string;
	/** The account a failing request clears before answering, when a test sets one. */
	failureClearsAccount?: string;
	/** The account whose planned mark the test provider clears at each new message, when a test sets one. */
	inputClearsPlannedAccount?: string;
	/** The account whose used-up mark the test provider clears at each new message, when a test sets one. */
	inputClearsAccount?: string;
	/** The prompt-cache read the test provider reports, when a test sets one. */
	cacheRead?: number;
	/** How long the probe tool waits, when a test sets one. */
	probeDelayMs?: number;
	/** How long the test provider waits at a used-up settle boundary, when a test sets one. */
	beforeSettleDelayMs?: number;
	/** The service_tier the test provider puts on each payload, when a test sets one. */
	payloadServiceTier?: string;
	/** The model the test provider puts on each payload, when a test sets one. */
	payloadModel?: string;
	/** OpenCode Go's usage-service payload file, when a test sets one. */
	openCodeGoUsage?: string;
	/** Whether the usage service never answers, when a test sets one. */
	openCodeGoUsageHangs?: boolean;
	/** How long the usage service takes to answer, when a test sets one. */
	openCodeGoUsageDelayMs?: number;
	/** The stand-in `muse` program the reader runs, when a test sets one. */
	museProgram?: string;
	/** The payload file the stand-in `muse` re-reads on each run, when a test sets one. */
	museUsageFile?: string;
	/** The stand-in `agy` program the reader runs, when a test sets one. */
	agyProgram?: string;
	/** The payload file the stand-in `agy` re-reads on each run, when a test sets one. */
	agyUsageFile?: string;
	/** The payload file the stand-in provider part's service answers from, when a test sets one. */
	standinUsageFile?: string;
	/** The file each request to the usage service is logged to, one line each, so a test can count them. */
	openCodeGoUsageLog: string;
	/** The file each request to Token Harbor's allowance check is logged to, one line each, so a test can count them. */
	tokenHarborAllowanceLog: string;
	/** The model the /pickmodel command picks, when a test sets one. */
	pickModel?: string;
	/** The thinking level the /pickthinking command picks, when a test sets one. */
	pickThinking?: string;
	/** The Chain role the /direct command requests, when a test sets one. */
	directModel?: string;
	/** The file the recording interface stub appends each published footer status to, when a test records them. */
	statusLog?: string;
	runs: number;
};

/** The Mac's used-up account marks: XDG_STATE_HOME when a test sets one, else ~/.local/state. */
const accountsPath = (workspace: Workspace): string =>
	join(workspace.stateHome ?? join(workspace.home, ".local", "state"), "pi-chains", "accounts.json");

/** The Mac's routing log: the one log beside the shared accounts file, shared by every session. */
const routingPath = (workspace: Workspace): string =>
	join(workspace.stateHome ?? join(workspace.home, ".local", "state"), "pi-chains", "routing.jsonl");

/** One planned mark's time and reading, as the shared file holds them. */
type PlannedMark = { resetsAt: string; utilization?: number; windowId?: string };

/** One unavailable mark's last-tried time, as the shared file holds it. */
type UnavailableMark = { triedAt?: string };

/** The routing lines the Mac's log holds, oldest first, as the sessions wrote them. */
const readRoutingLog = (workspace: Workspace): Array<RoutingLine> => readJsonLines<RoutingLine>(routingPath(workspace));

/** The usage reader's state folder in this workspace: the folder its saved numbers and history live in, under the state home the pi session was launched with. */
const readerStateDirOf = (workspace: Workspace): string =>
	join(workspace.stateHome ?? join(workspace.home, ".local", "state"), "pi-chains");

/** One line of the usage reader's history file, as far as these tests read it. */
type HistoryLine = {
	checkedAt: string;
	loginId: string;
	windowId: string;
	percentUsed: number | null;
	source: string;
	previousPercentLastSeenAt: string | null;
};

/** The usage history lines this workspace's reader saved, oldest first. */
const readUsageHistory = (workspace: Workspace): Array<HistoryLine> =>
	readJsonLines<HistoryLine>(join(readerStateDirOf(workspace), "usage-history.jsonl"));

/** One window in a printed usage document, as far as these tests read it. */
type ReaderWindow = { id: string; percentUsed: number; resetsAt: string | null; checkedAt: string };

/** A printed pi-chains-usage/1 document, as far as these tests read it. */
type ReaderDocument = {
	logins: Array<{
		id: string;
		windows: Array<ReaderWindow>;
		check: { state: string; checkedAt?: string; reason?: string };
	}>;
};

/**
 * The stand-in usage service the reader tests ask: it stands in for Anthropic's and
 * ChatGPT's usage addresses at the edge, answers each with one known reply (10% of the
 * five-hour window, 20% of the weekly one, 88% of Claude's opus week), and records every
 * path it was asked, so a test can count the checks the reader made. Its clock is the
 * real one: a reply's reset times are counted from when it answers. A test may ask for a
 * different Claude five-hour percent, or for the first Claude check to be refused with
 * "too many requests" naming a thirty-minute wait.
 */
const startReaderStandIn = async (options?: {
	claudeFiveHourPercent?: number;
	claudeRefuseFirstCheck?: boolean;
}): Promise<{
	port: number;
	paths: Array<string>;
	requests: Array<{ method: string | undefined; path: string }>;
	close: () => Promise<void>;
}> => {
	const paths: Array<string> = [];
	const requests: Array<{ method: string | undefined; path: string }> = [];
	let claudeChecks = 0;

	const server: Server = createServer((request, response) => {
		paths.push(request.url ?? "");
		requests.push({ method: request.method, path: request.url ?? "" });
		const now = Date.now();

		const send = (body: unknown): void => {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(body));
		};

		if (request.url === "/claude") {
			claudeChecks += 1;

			if (options?.claudeRefuseFirstCheck === true && claudeChecks === 1) {
				response.writeHead(429, { "content-type": "application/json", "retry-after": "1800" });
				response.end("{}");

				return;
			}

			send({
				five_hour: { utilization: options?.claudeFiveHourPercent ?? 10, resets_at: new Date(now + 2 * HOUR_MS).toISOString() },
				seven_day: { utilization: 20, resets_at: new Date(now + 3 * 24 * HOUR_MS).toISOString() },
				seven_day_opus: { utilization: 88, resets_at: new Date(now + 3 * 24 * HOUR_MS).toISOString() },
				seven_day_sonnet: null,
			});
		} else if (request.url === "/codex-resets") {
			send({ credits: [] });
		} else if (request.url === "/codex") {
			send({
				plan_type: "plus",
				rate_limit: {
					primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: Math.floor((now + 2 * HOUR_MS) / 1000) },
					secondary_window: { used_percent: 20, limit_window_seconds: 604_800, reset_at: Math.floor((now + 3 * 24 * HOUR_MS) / 1000) },
				},
			});
		} else {
			response.writeHead(404, { "content-type": "application/json" });
			response.end("{}");
		}
	});

	await new Promise<void>((resolve) => {server.listen(0, "127.0.0.1", resolve);});
	const address = server.address();
	assert.ok(address !== null && typeof address === "object");

	return {
		port: address.port,
		paths,
		requests,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => {server.close(() => resolve());});
		},
	};
};

/**
 * Run the usage command for one login in this workspace, against the stand-in service:
 * the same command a person runs after an answer. The Keychain stand-in fails, so a
 * Claude check reads pi's own planted token alone, and no vendor program of this Mac
 * (agy, muse) and no real OpenRouter key leaks in.
 */
const runUsageCommand = async (workspace: Workspace, port: number, login: string, pinnedNow?: number): Promise<ReaderDocument> => {
	const securityProgram = join(workspace.dir, "security-stand-in");
	writeFileSync(securityProgram, "#!/bin/sh\nexit 1\n");
	chmodSync(securityProgram, 0o755);

	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: workspace.home,
		PI_CODING_AGENT_DIR: workspace.agentDir,
		PI_CHAINS_CLAUDE_USAGE_URL: `http://127.0.0.1:${port}/claude`,
		PI_CHAINS_CODEX_USAGE_URL: `http://127.0.0.1:${port}/codex`,
		PI_CHAINS_CODEX_RESET_CREDITS_URL: `http://127.0.0.1:${port}/codex-resets`,
		PI_CHAINS_SECURITY_PROGRAM: securityProgram,
		PI_CHAINS_AGY_PROGRAM: join(workspace.dir, "no-agy-program"),
		PI_CHAINS_MUSE_PROGRAM: join(workspace.dir, "no-muse-program"),
	};

	if (workspace.stateHome) {env.XDG_STATE_HOME = workspace.stateHome;}
	else {delete env.XDG_STATE_HOME;}

	delete env.OPENROUTER_API_KEY;

	if (pinnedNow === undefined) {delete env.PI_CHAINS_USAGE_TEST_NOW_MS;}
	else {env.PI_CHAINS_USAGE_TEST_NOW_MS = String(pinnedNow);}

	delete env.PI_CHAINS_USAGE_TEST_TIMEOUT_MS;

	// Spawned without blocking: the stand-in service lives in this process and must answer while the command runs.
	const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
		const child = spawn(process.execPath, [join(root, "bin", "pi-chains-usage.mjs"), "--json", login], { env });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {stdout += chunk.toString();});
		child.stderr.on("data", (chunk: Buffer) => {stderr += chunk.toString();});
		const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
		child.on("error", (error) => {clearTimeout(timer); reject(error);});
		child.on("close", (status) => {clearTimeout(timer); resolve({ status, stdout, stderr });});
	});

	assert.equal(result.status, 0, result.stderr || result.stdout);

	const document: unknown = JSON.parse(result.stdout);
	assert.ok(isReaderDocument(document), `expected a usage document, got: ${result.stdout}`);

	return document;
};

/** Whether a value is one window of a usage document, with every field these tests read. */
const isReaderWindow = (value: unknown): value is ReaderWindow =>
	isJsonObject(value) &&
	"id" in value &&
	typeof value.id === "string" &&
	"percentUsed" in value &&
	typeof value.percentUsed === "number" &&
	"resetsAt" in value &&
	(value.resetsAt === null || typeof value.resetsAt === "string") &&
	"checkedAt" in value &&
	typeof value.checkedAt === "string";

/** Whether a value is a usage document with every field these tests read. */
const isReaderDocument = (value: unknown): value is ReaderDocument =>
	isJsonObject(value) &&
	"logins" in value &&
	Array.isArray(value.logins) &&
	value.logins.every(
		(login) =>
			isJsonObject(login) &&
			"id" in login &&
			typeof login.id === "string" &&
			"windows" in login &&
			Array.isArray(login.windows) &&
			login.windows.every(isReaderWindow) &&
			"check" in login &&
			isJsonObject(login.check) &&
			"state" in login.check &&
			typeof login.check.state === "string",
	);

/** The one window of one login a usage document prints under the id named. */
const readerWindowOf = (document: ReaderDocument, loginId: string, windowId: string): ReaderWindow => {
	const login = document.logins.find((entry) => entry.id === loginId);
	assert.ok(login, `the usage document holds no login ${loginId}`);
	const window = login.windows.find((entry) => entry.id === windowId);
	assert.ok(window, `login ${loginId} holds no ${windowId} window`);

	return window;
};

/** One line of the cached-compaction add-on's trace: the event, the path it took, and the model it sent to. */
type CachedTrace = { event: string; outcome?: string; model?: string };

/** The cached-compaction add-on's trace lines in the workspace's agent folder, oldest first. */
const readCachedTrace = (workspace: Workspace): Array<CachedTrace> =>
	readJsonLines<CachedTrace>(join(workspace.agentDir, "cached-compaction.jsonl"));

/** One line the stand-in before-model-change listener recorded: an event it heard, or the outcome of a compaction it started. */
type BeforeModelChangeRecord = {
	kind: string;
	sessionId?: string;
	from?: { provider: string; id: string };
	to?: { provider: string; id: string };
	lastAnswer?: { provider: string; model: string };
	outcome?: string;
	reason?: string;
};

/** The file the stand-in before-model-change listener appends its lines to. */
const beforeModelChangeLogIn = (workspace: Workspace): string => join(workspace.dir, "before-model-change.jsonl");

/** The stand-in listener's lines in the workspace, oldest first. */
const readBeforeModelChangeLog = (workspace: Workspace): Array<BeforeModelChangeRecord> =>
	readJsonLines<BeforeModelChangeRecord>(beforeModelChangeLogIn(workspace));

/** The planned-move events the stand-in listener heard in the workspace, oldest first. */
const eventsHeardIn = (workspace: Workspace): Array<BeforeModelChangeRecord> =>
	readBeforeModelChangeLog(workspace).filter((line) => line.kind === "event");

/** One line the stand-in serving listener recorded: a pi-chains:serving announcement's fields, and how many requests the fixture provider had logged when it arrived. */
type ServingRecord = {
	kind: string;
	sessionId?: string;
	role?: string;
	login?: string;
	model?: string;
	thinking?: string;
	requestsLogged?: number;
};

/** The file the stand-in serving listener appends its lines to. */
const servingLogIn = (workspace: Workspace): string => join(workspace.dir, "serving.jsonl");

/** The pi-chains:serving announcements the stand-in listener heard in the workspace, oldest first. */
const servingEventsIn = (workspace: Workspace): Array<ServingRecord> =>
	readJsonLines<ServingRecord>(servingLogIn(workspace)).filter((line) => line.kind === "event");

/** The session id the session file names, as pi wrote it at the head of the branch. */
const sessionIdOfRun = (run: PiOutput): string => {
	const sessionId = run.session.find((entry) => entry.type === "session")?.id;
	assert.ok(sessionId, "the session file names no session id");

	return sessionId;
};

/** The five fields one pi-chains:serving announcement carries: the session, role, login, model (with no provider in front of it) and thinking level. */
const servingPayloadOf = (record: ServingRecord) => ({
	sessionId: record.sessionId,
	role: record.role,
	login: record.login,
	model: record.model,
	thinking: record.thinking,
});

/** Write the shared file's marks and turn count in the shape the extension reads, as an earlier session left it. */
const markFile = (setup: MarkSetup): SharedMarks[string] =>
	typeof setup === "string" ? { resetsAt: setup, triedAt: new Date().toISOString() } : setup;

type WriteAccountsOptions = {
	seatTurns?: number;
	planned?: Record<string, PlannedMark>;
	unavailable?: Record<string, UnavailableMark>;
};

const writeAccounts = (path: string, accounts: Record<string, MarkSetup>, options: WriteAccountsOptions = {}): void => {
	mkdirSync(dirname(path), { recursive: true });

	const marks = Object.fromEntries(Object.entries(accounts).map(([account, setup]) => [account, markFile(setup)]));

	const body: AccountsBody = { accounts: marks };

	if (options.seatTurns !== undefined) {body.seatTurns = options.seatTurns;}

	if (options.planned !== undefined) {body.planned = options.planned;}

	if (options.unavailable !== undefined) {body.unavailable = options.unavailable;}

	writeFileSync(path, JSON.stringify(body));
};

const sessionFiles = (dir: string): Array<string> =>
	existsSync(dir)
		? readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
				.map((entry) => join(entry.parentPath, entry.name))
		: [];

/** The session file a workspace's first run left, so a test can resume that session with its next message. */
const firstSessionFile = (workspace: Workspace): string => {
	const session = sessionFiles(join(workspace.agentDir, "sessions"))[0];
	assert.ok(session, "the first session left no session file to resume");

	return session;
};

/** Whether a parsed JSON line holds an object the caller reads as its record type: the logs hold one object a line. */
const isRecordObject = <T extends object>(value: unknown): value is T => isJsonObject(value);

/** Read a file of one JSON value a line, as pi writes a session and the test provider its log. */
const readJsonLines = <T>(path: string): Array<T> =>
	existsSync(path)
		? readFileSync(path, "utf8")
				.split("\n")
				.filter(Boolean)
				.flatMap((line): Array<T> => {
					const value: unknown = JSON.parse(line);

					return isRecordObject<T>(value) ? [value] : [];
				})
		: [];

/** The models in one registered-model list's text, each as it was written; undefined when the text holds no such list. */
const registeredModelsOf = (text: string): Array<{ provider: string; id: string; api: string }> | undefined => {
	const parsed: unknown = JSON.parse(text);

	if (!isJsonObject(parsed) || !("models" in parsed) || !Array.isArray(parsed.models)) {return undefined;}

	return parsed.models.filter(isRecordObject<{ provider: string; id: string; api: string }>);
};

const makeWorkspace = (options: Options = {}): Workspace => {
	const dir = mkdtempSync(join(tmpdir(), "pi-chains-"));
	const home = join(dir, "home");
	const agentDir = options.useDefaultAgentDir ? join(home, ".pi", "agent") : join(dir, "pi-agent");
	const chainsFile = join(agentDir, "chains.json");
	const stateHomeName = options.stateHome ?? (options.readerUsage !== undefined ? "state" : undefined);
	const stateHome = stateHomeName ? join(dir, stateHomeName) : undefined;

	const workspace: Workspace = {
		dir, home, agentDir, chainsFile, stateHome, runs: 0,
		openCodeGoUsageLog: join(dir, "opencode-go-usage-requests.jsonl"),
		tokenHarborAllowanceLog: join(dir, "token-harbor-allowance-requests.jsonl"),
		probeClearsAccount: options.probeClearsAccount,
		probeAgesAccount: options.probeAgesAccount,
		failureClearsAccount: options.failureClearsAccount,
		inputClearsPlannedAccount: options.inputClearsPlannedAccount,
		inputClearsAccount: options.inputClearsAccount,
		cacheRead: options.cacheRead,
		probeDelayMs: options.probeDelayMs,
		beforeSettleDelayMs: options.beforeSettleDelayMs,
		payloadServiceTier: options.payloadServiceTier,
		payloadModel: options.payloadModel,
		openCodeGoUsageHangs: options.openCodeGoUsageHangs,
		openCodeGoUsageDelayMs: options.openCodeGoUsageDelayMs,
		museProgram: undefined,
		museUsageFile: undefined,
		agyProgram: undefined,
		agyUsageFile: undefined,
		standinUsageFile: undefined,
		pickModel: options.pickModel,
		pickThinking: options.pickThinking,
		directModel: options.directModel,
	};

	mkdirSync(agentDir, { recursive: true });
	writeFileSync(chainsFile, options.chainsFile ?? JSON.stringify(chains));

	if (options.paneChainsFile !== undefined) {
		workspace.paneChainsFile = join(dir, "pane-chains.json");
		writeFileSync(workspace.paneChainsFile, options.paneChainsFile);
	}

	if (options.accounts || options.seatTurns !== undefined || options.plannedAccounts || options.unavailableAccounts) {
		writeAccounts(accountsPath(workspace), options.accounts ?? {}, {
			seatTurns: options.seatTurns,
			planned: options.plannedAccounts,
			unavailable: options.unavailableAccounts,
		});
	}

	if (options.readerUsage !== undefined && stateHome) {
		mkdirSync(join(stateHome, "pi-chains"), { recursive: true });
		writeFileSync(join(stateHome, "pi-chains", "usage.json"), JSON.stringify(options.readerUsage, null, 2));
	}

	// A stand-in `security` that finds no Keychain item, so a Claude check in a pi session
	// reads pi's own planted token alone and never this Mac's real Keychain.
	writeFileSync(join(dir, "security-stand-in"), "#!/bin/sh\nexit 1\n");
	chmodSync(join(dir, "security-stand-in"), 0o755);

	if (options.routingLog !== undefined) {
		mkdirSync(dirname(routingPath(workspace)), { recursive: true });
		writeFileSync(routingPath(workspace), options.routingLog);
	}

	if (options.failures) {writeFileSync(join(dir, "failures.json"), JSON.stringify(options.failures));}

	if (options.headers) {writeFileSync(join(dir, "headers.json"), JSON.stringify(options.headers));}

	if (options.streamEvents) {writeFileSync(join(dir, "stream-events.json"), JSON.stringify(options.streamEvents));}

	if (options.streamEventDelaysByModel) {writeFileSync(join(dir, "stream-event-delays.json"), JSON.stringify(options.streamEventDelaysByModel));}

	if (options.streamEventBeforeDelaysByModel) {writeFileSync(join(dir, "stream-event-before-delays.json"), JSON.stringify(options.streamEventBeforeDelaysByModel));}

	if (options.silentLogins) {writeFileSync(join(dir, "silent-logins.json"), JSON.stringify(options.silentLogins));}

	if (options.recordStatus) {workspace.statusLog = join(dir, "statuses.jsonl");}

	if (options.openCodeGoUsage !== undefined) {
		workspace.openCodeGoUsage = join(dir, "opencode-go-usage.json");
		writeFileSync(workspace.openCodeGoUsage, JSON.stringify(options.openCodeGoUsage));
	}

	if (options.tokenHarborAllowance !== undefined) {
		writeFileSync(join(dir, "token-harbor-allowance.json"), JSON.stringify(options.tokenHarborAllowance));
	}

	if (options.standinUsage !== undefined) {
		workspace.standinUsageFile = join(dir, "standin-usage.json");
		writeFileSync(workspace.standinUsageFile, JSON.stringify(options.standinUsage));
	}

	if (options.museUsage !== undefined) {
		workspace.museUsageFile = join(dir, "muse-usage-payload.json");
		writeFileSync(workspace.museUsageFile, JSON.stringify(options.museUsage));
		workspace.museProgram = join(dir, "muse-stand-in");
		writeFileSync(workspace.museProgram, `#!/bin/sh\ncat '${workspace.museUsageFile}'\n`);
		chmodSync(workspace.museProgram, 0o755);
	}

	if (options.agyUsage !== undefined) {
		workspace.agyUsageFile = join(dir, "agy-usage-payload.json");
		writeFileSync(workspace.agyUsageFile, JSON.stringify(options.agyUsage));
		workspace.agyProgram = join(dir, "agy-stand-in");
		writeFileSync(workspace.agyProgram, `#!/bin/sh\ncat '${workspace.agyUsageFile}'\n`);
		chmodSync(workspace.agyProgram, 0o755);
	}

	if (options.settings) {writeFileSync(join(agentDir, "settings.json"), JSON.stringify(options.settings));}

	// Planted credentials no real service is ever asked with: the fixture provider answers
	// every model, and every fetch the usage reader makes in a pi session is answered by the
	// fixture provider's stand-ins or fails at a dead local address (see the launch env).
	// Planted whenever a test means the reader to find a login — saved reader readings, an
	// OpenCode Go or Token Harbor payload, a stand-in muse, or the reader-login tests
	// themselves. Each Claude and Codex entry carries its token twice over: as the api_key pi
	// reads it by (the fixture provider registers an API key, so an OAuth entry pi cannot
	// refresh would read as no credentials at all) and as the access token a usage check
	// reads, with an expiry a week out.
	if (
		options.readerLogins ||
		options.readerUsage !== undefined ||
		options.openCodeGoUsage !== undefined ||
		options.openCodeGoUsageHangs ||
		options.tokenHarborAllowance !== undefined ||
		options.museUsage !== undefined ||
		options.agyUsage !== undefined ||
		options.standinUsage !== undefined
	) {
		const tokenExpires = Date.now() + 7 * 24 * 3_600_000;
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({
				anthropic: { type: "api_key", key: "test-claude-pi-token", access: "test-claude-pi-token", expires: tokenExpires },
				"claude-bridge": { type: "api_key", key: "test-claude-bridge-key", access: "test-claude-bridge-key", expires: tokenExpires },
				"codex-a": { type: "api_key", key: "test-codex-a-token", access: "test-codex-a-token", expires: tokenExpires, accountId: "test-codex-a-account" },
				"codex-b": { type: "api_key", key: "test-codex-b-token", access: "test-codex-b-token", expires: tokenExpires, accountId: "test-codex-b-account" },
				"codex-c": { type: "api_key", key: "test-codex-c-token", access: "test-codex-c-token", expires: tokenExpires, accountId: "test-codex-c-account" },
				"codex-d": { type: "api_key", key: "test-codex-d-token", access: "test-codex-d-token", expires: tokenExpires, accountId: "test-codex-d-account" },
				"codex-e": { type: "api_key", key: "test-codex-e-token", access: "test-codex-e-token", expires: tokenExpires, accountId: "test-codex-e-account" },
				antigravity: { type: "api_key", key: "test-key" },
				"opencode-go": { type: "api_key", key: "test-key" },
				"opencode-go-b": { type: "api_key", key: "test-key" },
				"zen-b": { type: "api_key", key: "test-key" },
				tokenharbor: { type: "api_key", key: "test-key" },
				"harbor-b": { type: "api_key", key: "test-key" },
				"standin-a": { type: "api_key", key: "test-key" },
			}),
		);
	}

	return workspace;
};

/** How one pi process is launched: its arguments, its environment, and where its requests and session go. */
type PiLaunch = { commandArgs: Array<string>; cwd: string; env: NodeJS.ProcessEnv; requestLog: string; agentDir: string; sessionsBefore: Set<string> };

/**
 * The pids no pi started here may outlive: this test process, the runner that started it
 * when Node's test runner did, and then those of the outer run when a test started this
 * run. Only a process Node's test runner started has NODE_TEST_CONTEXT set.
 */
const testRunPids = (): Array<number> => [
	process.pid,
	...(process.env.NODE_TEST_CONTEXT ? [process.ppid] : []),
	...(process.env.CHAINS_TEST_RUN_PIDS ?? "").split(",").filter(Boolean).map(Number),
];

/** How one pi process is launched: the command, its working folder and environment, and where its requests and session go. */
const launchPiIn = (workspace: Workspace, args: Array<string>, options: Options = {}): PiLaunch => {
	const requestLog = join(workspace.dir, `requests-${workspace.runs++}.jsonl`);
	const agentDir = options.agentDir ?? workspace.agentDir;
	const sessionsBefore = new Set(sessionFiles(join(agentDir, "sessions")));
	// An AI node of a Run does not pass -e: it loads the extension from its agent
	// folder's extensions/, the way pi discovers an installed extension. The status
	// recorder loads first when a test records statuses: it wraps setStatus at session
	// start, so a status the Chains extension publishes at its own session start is
	// recorded too, not only the ones published after an answer.
	const recorderFirst = options.recordStatus ? ["-e", statusRecorderExtension] : [];
	const loadFixtureBeforeChains = Boolean(options.extensionCompactionBeforeChains && options.extensionCompaction && !options.fromPiFolder);
	const fixtureBeforeChains = loadFixtureBeforeChains ? ["-e", extensionCompactionExtension] : [];
	const extensions = options.fromPiFolder ? [...recorderFirst, "-e", testProvider] : ["-ne", ...recorderFirst, "-e", testProvider, ...fixtureBeforeChains, "-e", chainsExtension];

	if (options.notice) {
		extensions.push("-e", noticeExtension);
	}

	if (options.busyMessages !== undefined) {
		extensions.push("-e", busyMessagesExtension);
	}

	if (workspace.pickModel || workspace.pickThinking) {
		extensions.push("-e", modelSwitchExtension);
	}

	if (workspace.directModel) {
		extensions.push("-e", directRequestExtension);
	}

	if (options.branchSummary) {
		extensions.push("-e", branchSummaryExtension);
	}

	if (options.extensionCompaction && !loadFixtureBeforeChains) {
		extensions.push("-e", extensionCompactionExtension);
	}

	if (options.extensionBranchSummary) {
		extensions.push("-e", extensionBranchSummaryExtension);
	}

	if (options.directInBeforeCompact) {
		extensions.push("-e", directInBeforeCompactExtension);
	}

	if (options.registrationConflicts) {
		extensions.push("-e", registrationConflictExtension);
	}

	if (options.cachedCompaction) {
		assert.ok(cachedCompactionExtension, "the cached-compaction add-on is not installed where this Mac keeps it; set PI_CACHED_COMPACTION_EXTENSION to its index.ts");
		extensions.push("-e", cachedCompactionExtension);
	}

	if (options.beforeModelChange) {
		extensions.push("-e", beforeModelChangeExtension);
	}

	if (options.serving) {
		extensions.push("-e", servingExtension);
	}

	if (options.loopReadyFile) {
		extensions.push("-e", loopingExtension);
	}

	if (options.fromPiFolder) {
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		const link = join(agentDir, "extensions", "chains.ts");

		if (!existsSync(link)) {symlinkSync(chainsExtension, link);}
	}

	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: workspace.home,
		CHAINS_TEST_ACCOUNTS: accountsPath(workspace),
		PI_SKIP_VERSION_CHECK: "1",
		PI_OFFLINE: "1",
		PI_TELEMETRY: "0",
		CHAINS_TEST_LOG: requestLog,
		CHAINS_TEST_FAILURES: join(workspace.dir, "failures.json"),
		CHAINS_TEST_HEADERS: join(workspace.dir, "headers.json"),
		CHAINS_TEST_STREAM_EVENTS: join(workspace.dir, "stream-events.json"),
		CHAINS_TEST_STREAM_EVENT_SIGNAL: join(workspace.dir, "stream-events-signal.txt"),
		CHAINS_TEST_STREAM_EVENT_DELAY_BY_MODEL: join(workspace.dir, "stream-event-delays.json"),
		CHAINS_TEST_STREAM_EVENT_BEFORE_DELAY_BY_MODEL: join(workspace.dir, "stream-event-before-delays.json"),
		CHAINS_TEST_SILENT_LOGINS: join(workspace.dir, "silent-logins.json"),
	};

	// Every pi these helpers start carries the watcher, which Node loads before pi's own
	// code and which stops pi once any of these pids is gone (pi-chains-okq.26.1).
	env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --require "${strayPiWatch}"${options.clockForward ? ` --require "${clockForward}"` : ""}`.trim();
	env.CHAINS_TEST_RUN_PIDS = testRunPids().join(",");

	if (options.busyMessages !== undefined) {env.CHAINS_TEST_BUSY_MESSAGES = String(options.busyMessages);}
	else {delete env.CHAINS_TEST_BUSY_MESSAGES;}

	if (options.footerRefreshMs !== undefined) {env.PI_CHAINS_USAGE_TEST_FOOTER_REFRESH_MS = String(options.footerRefreshMs);}
	else {delete env.PI_CHAINS_USAGE_TEST_FOOTER_REFRESH_MS;}

	if (options.loopReadyFile) {env.CHAINS_TEST_LOOP_READY_FILE = options.loopReadyFile;}
	else {delete env.CHAINS_TEST_LOOP_READY_FILE;}

	if (options.useDefaultAgentDir) {delete env.PI_CODING_AGENT_DIR;}
	else {env.PI_CODING_AGENT_DIR = agentDir;}

	const paneFile = options.piChainsFile ?? workspace.paneChainsFile;

	if (paneFile !== undefined) {env.PI_CHAINS_FILE = paneFile;}
	else {delete env.PI_CHAINS_FILE;}

	// The usage reader inside a pi session must never reach a real provider or this Mac's
	// real maker programs: its Claude and Codex checks go to a dead local address (they fail
	// at once), its Keychain read goes to the failing stand-in, and its agy and muse programs
	// are absent unless the test planted a stand-in muse. OpenCode Go and Token Harbor checks
	// keep their real addresses, which the fixture provider's fetch stand-in answers.
	env.PI_CHAINS_CLAUDE_USAGE_URL = options.readerStandInPort !== undefined ? `http://127.0.0.1:${options.readerStandInPort}/claude` : "http://127.0.0.1:0/claude";
	env.PI_CHAINS_CODEX_USAGE_URL = options.readerStandInPort !== undefined ? `http://127.0.0.1:${options.readerStandInPort}/codex` : "http://127.0.0.1:0/codex";
	env.PI_CHAINS_CODEX_RESET_CREDITS_URL =
		options.readerStandInPort !== undefined ? `http://127.0.0.1:${options.readerStandInPort}/codex-resets` : "http://127.0.0.1:0/codex-resets";
	env.PI_CHAINS_OPENROUTER_USAGE_URL = "http://127.0.0.1:0/openrouter";
	env.PI_CHAINS_SECURITY_PROGRAM = join(workspace.dir, "security-stand-in");
	env.PI_CHAINS_AGY_PROGRAM = workspace.agyProgram ?? join(workspace.dir, "no-agy-program");
	env.PI_CHAINS_MUSE_PROGRAM = workspace.museProgram ?? join(workspace.dir, "no-muse-program");

	// A stand-in provider part stands in the reader only where a test set one (pi-chains-okq.24.14):
	// the module file beside the built-ins, and its service's payload through the test provider's fetch.
	if (workspace.standinUsageFile !== undefined) {
		env.PI_CHAINS_USAGE_EXTRA_PROVIDERS = standinProviderModule;
		env.CHAINS_TEST_STANDIN_USAGE = workspace.standinUsageFile;
	} else {
		delete env.PI_CHAINS_USAGE_EXTRA_PROVIDERS;
		delete env.CHAINS_TEST_STANDIN_USAGE;
	}

	delete env.PI_CHAINS_OPENCODE_GO_USAGE_URL;
	delete env.PI_CHAINS_TOKEN_HARBOR_USAGE_URL;

	if (workspace.stateHome) {env.XDG_STATE_HOME = workspace.stateHome;}
	else {delete env.XDG_STATE_HOME;}

	const setAccountEnv = (name: string, account: string | undefined): void => {
		if (account) {env[name] = account;}
		else {delete env[name];}
	};

	setAccountEnv("CHAINS_TEST_PROBE_CLEARS_ACCOUNT", workspace.probeClearsAccount);
	setAccountEnv("CHAINS_TEST_PROBE_AGES_ACCOUNT", workspace.probeAgesAccount);
	setAccountEnv("CHAINS_TEST_FAILURE_CLEARS_ACCOUNT", workspace.failureClearsAccount);
	setAccountEnv("CHAINS_TEST_INPUT_CLEARS_PLANNED", workspace.inputClearsPlannedAccount);
	setAccountEnv("CHAINS_TEST_INPUT_CLEARS_ACCOUNT", workspace.inputClearsAccount);

	if (workspace.cacheRead !== undefined) {env.CHAINS_TEST_CACHE_READ = String(workspace.cacheRead);}
	else {delete env.CHAINS_TEST_CACHE_READ;}

	if (workspace.probeDelayMs !== undefined) {env.CHAINS_TEST_PROBE_DELAY_MS = String(workspace.probeDelayMs);}
	else {delete env.CHAINS_TEST_PROBE_DELAY_MS;}

	if (workspace.beforeSettleDelayMs !== undefined) {env.CHAINS_TEST_BEFORE_SETTLE_DELAY_MS = String(workspace.beforeSettleDelayMs);}
	else {delete env.CHAINS_TEST_BEFORE_SETTLE_DELAY_MS;}

	if (workspace.payloadServiceTier !== undefined) {env.CHAINS_TEST_PAYLOAD_SERVICE_TIER = workspace.payloadServiceTier;}
	else {delete env.CHAINS_TEST_PAYLOAD_SERVICE_TIER;}

	if (workspace.payloadModel !== undefined) {env.CHAINS_TEST_PAYLOAD_MODEL = workspace.payloadModel;}
	else {delete env.CHAINS_TEST_PAYLOAD_MODEL;}

	if (workspace.openCodeGoUsage !== undefined) {env.CHAINS_TEST_OPENCODE_GO_USAGE = workspace.openCodeGoUsage;}
	else {delete env.CHAINS_TEST_OPENCODE_GO_USAGE;}

	if (workspace.openCodeGoUsageHangs) {env.CHAINS_TEST_OPENCODE_GO_USAGE_HANG = "1";}
	else {delete env.CHAINS_TEST_OPENCODE_GO_USAGE_HANG;}

	if (workspace.openCodeGoUsageDelayMs !== undefined) {env.CHAINS_TEST_OPENCODE_GO_USAGE_DELAY_MS = String(workspace.openCodeGoUsageDelayMs);}
	else {delete env.CHAINS_TEST_OPENCODE_GO_USAGE_DELAY_MS;}

	env.CHAINS_TEST_OPENCODE_GO_USAGE_LOG = workspace.openCodeGoUsageLog;

	env.CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE = join(workspace.dir, "token-harbor-allowance.json");
	env.CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE_LOG = workspace.tokenHarborAllowanceLog;

	if (workspace.pickModel !== undefined) {env.CHAINS_TEST_PICK_MODEL = workspace.pickModel;}
	else {delete env.CHAINS_TEST_PICK_MODEL;}

	if (workspace.pickThinking !== undefined) {env.CHAINS_TEST_PICK_THINKING = workspace.pickThinking;}
	else {delete env.CHAINS_TEST_PICK_THINKING;}

	if (workspace.directModel !== undefined) {env.CHAINS_TEST_DIRECT_MODEL = workspace.directModel;}
	else {delete env.CHAINS_TEST_DIRECT_MODEL;}

	if (workspace.statusLog !== undefined) {env.CHAINS_TEST_STATUS_LOG = workspace.statusLog;}
	else {delete env.CHAINS_TEST_STATUS_LOG;}

	if (options.beforeModelChange) {
		env.CHAINS_TEST_BEFORE_MODEL_CHANGE_MODE = options.beforeModelChange;
		env.CHAINS_TEST_BEFORE_MODEL_CHANGE_LOG = beforeModelChangeLogIn(workspace);
	} else {
		delete env.CHAINS_TEST_BEFORE_MODEL_CHANGE_MODE;
		delete env.CHAINS_TEST_BEFORE_MODEL_CHANGE_LOG;
	}

	if (options.extensionCompaction) {env.CHAINS_TEST_EXTENSION_COMPACTION_MODE = options.extensionCompaction;}
	else {delete env.CHAINS_TEST_EXTENSION_COMPACTION_MODE;}

	if (options.beforeModelChange === "hang") {env.CHAINS_TEST_SUMMARY_HANG = "1";}
	else {delete env.CHAINS_TEST_SUMMARY_HANG;}

	if (options.serving) {
		env.CHAINS_TEST_SERVING_MODE = options.serving;
		env.CHAINS_TEST_SERVING_LOG = servingLogIn(workspace);
	} else {
		delete env.CHAINS_TEST_SERVING_MODE;
		delete env.CHAINS_TEST_SERVING_LOG;
	}

	return { commandArgs: ["-ns", ...extensions, ...args], cwd: options.cwd ?? workspace.dir, env, requestLog, agentDir, sessionsBefore };
};

/** What one finished pi process printed, asked its provider, and left in its session and the Mac's marks. */
const outputOfLaunch = (workspace: Workspace, launch: PiLaunch, status: number | null, stdout: string, stderr: string): PiOutput => {
	const requests = readJsonLines<Request>(launch.requestLog);
	const created = sessionFiles(join(launch.agentDir, "sessions")).filter((file) => !launch.sessionsBefore.has(file));
	const session = created[0] ? readJsonLines<SessionLine>(created[0]) : [];

	return {
		status,
		stdout,
		stderr,
		requests,
		session,
		accounts: readAccounts(accountsPath(workspace)),
		marks: readMarks(accountsPath(workspace)),
		plannedMarks: readPlannedMarks(accountsPath(workspace)),
		unavailableMarks: readUnavailableMarks(accountsPath(workspace)),
		statuses: workspace.statusLog !== undefined ? readJsonLines<StatusRecord>(workspace.statusLog) : [],
	};
};

/** Run one pi process to completion in a workspace and read back what it left. */
const runPiIn = (workspace: Workspace, args: Array<string>, options: Options = {}): PiOutput => {
	const launch = launchPiIn(workspace, args, options);

	const result = spawnSync("pi", launch.commandArgs, {
		cwd: launch.cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		env: launch.env,
		// A session that loops on a failing seat never exits; the timeout turns that into a failed test.
		// SIGKILL, not the default SIGTERM: a pi stuck in a tight loop never gets back to
		// handling SIGTERM, so only SIGKILL stops it and lets this helper return.
		timeout: options.timeoutMs ?? 60_000,
		killSignal: "SIGKILL",
	});

	if (!options.expectFailure) {assert.equal(result.status, 0, result.stderr || result.stdout);}

	return outputOfLaunch(workspace, launch, result.status, result.stdout, result.stderr);
};

/** What one spawned child printed on each stream, and how it ended. */
type ChildOutput = { status: number | null; stdout: string; stderr: string };

/**
 * Run one spawned child to completion and collect what it prints. A child that loops
 * never exits, so after a minute (or the bound a test watching a real minute pass
 * names) it is killed and the test fails on its output instead of hanging: the same
 * bound the synchronous runner puts on one pi process.
 */
const runChildToCompletion = (child: ReturnType<typeof spawn>, timeoutMs = 60_000): Promise<ChildOutput> =>
	new Promise<ChildOutput>((resolve, reject) => {
		let stdout = "";
		let stderr = "";

		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});

		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});

		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});

		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stdout, stderr });
		});
	});

/** Run pi processes at once in one workspace, so their writes to the Mac's shared files race as two sessions' do. */
const runPiTogetherIn = (
	workspace: Workspace,
	parts: Array<{ args: Array<string>; options?: Options }>,
): Promise<Array<PiOutput>> =>
	Promise.all(
		parts.map(async ({ args, options = {} }) => {
			const launch = launchPiIn(workspace, args, options);
			const child = spawn("pi", launch.commandArgs, { cwd: launch.cwd, env: launch.env, stdio: ["ignore", "pipe", "pipe"] });
			const { status, stdout, stderr } = await runChildToCompletion(child);

			if (!options.expectFailure) {assert.equal(status, 0, stderr || stdout);}

			return outputOfLaunch(workspace, launch, status, stdout, stderr);
		}),
	);

/**
 * Run two pi sessions in one Node process (tests/fixtures/two-sessions.ts by default,
 * launched with the same environment a pi launch carries): the first session's request
 * is held in flight by the provider after its stream event while the second runs to its
 * answer, so their refusals are pending at the same time in one process. The requests
 * log, marks and routing log are read back exactly as for a pi process.
 */
const runTwoSessionsIn = (workspace: Workspace, options: Options = {}, script: string = twoSessionsScript): PiOutput => {
	const launch = launchPiIn(workspace, [], options);

	const result = spawnSync("node", ["--experimental-strip-types", "--no-warnings", script], {
		cwd: launch.cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		env: launch.env,
		timeout: options.timeoutMs ?? 60_000,
		killSignal: "SIGKILL",
	});

	if (!options.expectFailure) {assert.equal(result.status, 0, result.stderr || result.stdout);}

	return outputOfLaunch(workspace, launch, result.status, result.stdout, result.stderr);
};

/** Wait the given number of milliseconds, for a test that lets a reset time pass while a session sits idle. */
const sleep = async (ms: number): Promise<void> => {
	await new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
};

/**
 * Wait until the condition a test changes a TUI session around holds, polling it while that
 * session stays open past its answer: a test that rewrites a stand-in payload or the reader's
 * saved file once the pane has shown the number it started from, then watches the idle pane
 * pick the change up with no further message (pi-chains-okq.24.7). A condition that never
 * holds fails the test naming what was waited for, rather than hanging the suite.
 */
const waitForTestCondition = async (description: string, reached: () => boolean, timeoutMs = 30_000): Promise<void> => {
	const deadline = Date.now() + timeoutMs;

	while (!reached()) {
		if (Date.now() > deadline) {throw new Error(`the condition never held: ${description}`);}

		await sleep(50);
	}
};

/**
 * Run one pi session in RPC mode through a sequence of prompts in a single process, running
 * each step's `after` once that prompt's run has settled and before the next prompt is sent.
 * A test changes the Chains file from `after`, between two prompts of one session, as a person
 * editing the file between messages would, and reads back every request the session made.
 */
const runPiRpcIn = async (
	workspace: Workspace,
	steps: Array<
		| { prompt: string; after?: () => void | Promise<void>; abortAfterMs?: number }
		| { compact: true; switchDuring?: { provider: string; modelId: string }; after?: () => void | Promise<void> }
		| { branchSummary: true; after?: () => void | Promise<void> }
		| { treeMove: true; after?: () => void | Promise<void> }
		| { waitForSettled: number; timeoutMs?: number; after?: () => void | Promise<void> }
		| { waitMs: number; after?: () => void | Promise<void> }
		| { setModel: { provider: string; modelId: string }; after?: () => void | Promise<void> }
		| { availableModels: true; after?: () => void | Promise<void> }
	>,
	options: Options = {},
): Promise<PiOutput> => {
	const launch = launchPiIn(workspace, options.sessionFile ? ["--mode", "rpc", "--session", options.sessionFile, "--model", options.sessionModel ?? "chain/work"] : ["--mode", "rpc", "--model", "chain/work"], options);
	const child = spawn("pi", launch.commandArgs, { cwd: launch.cwd, env: launch.env, stdio: ["pipe", "pipe", "pipe"] });

	let buffered = "";
	let settled = 0;
	let stderr = "";
	const records: Array<JsonObject> = [];

	child.stdout.on("data", (chunk: Buffer) => {
		buffered += chunk.toString();

		const lines = buffered.split("\n");
		buffered = lines.pop() ?? "";

		for (const line of lines) {
			if (!line.trim()) {continue;}

			try {
				const parsed: unknown = JSON.parse(line);

				if (isJsonObject(parsed)) {
					records.push(parsed);

					if (parsed.type === "agent_settled") {settled++;}
				}
			} catch {
				// A non-JSON line on stdout is not a protocol record; the requests log is the evidence.
			}
		}
	});

	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString();
	});

	const exited = new Promise<number | null>((resolve) => {
		child.on("close", (status) => resolve(status));
	});

	const waitFor = async (description: string, reached: () => boolean, timeoutMs = 60_000): Promise<void> => {
		const deadline = Date.now() + timeoutMs;

		while (!reached()) {
			if (Date.now() > deadline) {
				child.kill("SIGKILL");
				throw new Error(`the RPC session never ${description}; stderr ended: ${stderr.slice(-500)}`);
			}

			await sleep(20);
		}
	};

	let prompts = 0;

	try {
		for (const [index, step] of steps.entries()) {
			if ("waitMs" in step) {
				await sleep(step.waitMs);
			} else if ("availableModels" in step) {
				child.stdin.write(`${JSON.stringify({ id: `models-${index}`, type: "get_available_models" })}\n`);
				await waitFor(`answered models-${index}`, () => records.some((record) => record.id === `models-${index}`));
			} else if ("setModel" in step) {
				child.stdin.write(`${JSON.stringify({ id: `set-model-${index}`, type: "set_model", provider: step.setModel.provider, modelId: step.setModel.modelId })}\n`);
				await waitFor(`answered set-model-${index}`, () => records.some((record) => record.id === `set-model-${index}`));
			} else if ("waitForSettled" in step) {
				await waitFor(`settled ${step.waitForSettled} times`, () => settled >= step.waitForSettled, step.timeoutMs);
			} else if ("compact" in step) {
				const requestsBefore = readJsonLines(launch.requestLog).length;

				child.stdin.write(`${JSON.stringify({ id: `compact-${index}`, type: "compact" })}\n`);

				if (step.switchDuring) {
					// The summary request has reached the provider and is in flight (the provider
					// logs it before holding it); switch model inside that flight, as a person
					// picking another model while a compaction runs would.
					await waitFor(`summary request of compact-${index} in flight`, () => readJsonLines(launch.requestLog).length > requestsBefore);
					child.stdin.write(`${JSON.stringify({ id: `switch-${index}`, type: "set_model", provider: step.switchDuring.provider, modelId: step.switchDuring.modelId })}\n`);
					await waitFor(`answered switch-${index}`, () => records.some((record) => record.id === `switch-${index}`));
				}

				await waitFor(`answered compact-${index}`, () => records.some((record) => record.id === `compact-${index}`));
			} else if ("treeMove" in step) {
				child.stdin.write(`${JSON.stringify({ id: `tree-move-${index}`, type: "prompt", message: "/treefirst" })}\n`);
				await waitFor(`answered tree-move-${index}`, () => records.some((record) => record.id === `tree-move-${index}`));
			} else if ("branchSummary" in step) {
				// The command runs to completion before pi answers its prompt, so the response
				// record is the navigation's end, summary request and all.
				child.stdin.write(`${JSON.stringify({ id: `branch-summary-${index}`, type: "prompt", message: "/branchsummary" })}\n`);
				await waitFor(`answered branch-summary-${index}`, () => records.some((record) => record.id === `branch-summary-${index}`));
			} else {
				child.stdin.write(`${JSON.stringify({ id: `prompt-${index}`, type: "prompt", message: step.prompt })}\n`);
				prompts++;

				if (step.abortAfterMs !== undefined) {
					await sleep(step.abortAfterMs);
					child.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
				}

				await waitFor(`settled after prompt ${prompts}`, () => settled >= prompts);
			}

			await step.after?.();
		}
	} catch (error) {
		child.kill("SIGKILL");
		throw error;
	}

	child.stdin.end();

	const status = await Promise.race([
		exited,
		new Promise<null>((resolve) => {
			setTimeout(() => resolve(null), 10_000);
		}).then((value) => {
			child.kill("SIGKILL");

			return value;
		}),
	]);

	const output = outputOfLaunch(workspace, launch, status, records.map((record) => JSON.stringify(record)).join("\n"), stderr);

	if (!options.expectFailure) {assert.equal(status, 0, stderr);}

	return output;
};

/** Rewrite a workspace's Chains file as a person editing it would, with a later modification time so the change is unmistakable. */
const rewriteChainsFile = (workspace: Workspace, contents: string): void => {
	writeFileSync(workspace.chainsFile, contents);

	const later = new Date(Date.now() + 2000);
	utimesSync(workspace.chainsFile, later, later);
};

/**
 * Write a project's Chains file beside a Mac Chains file, under chains-projects/ there, and return
 * its path: `chainsDir` is the folder the Mac's Chains file lives in (after any link is resolved),
 * and `relativePath` is "<owner>/<repo>.json" or "<folder>.json" under chains-projects/.
 */
const writeProjectChainsFile = (chainsDir: string, relativePath: string, contents: string): string => {
	const path = join(chainsDir, "chains-projects", relativePath);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, contents);

	return path;
};

/** Rewrite a project's Chains file with a later modification time, so the change is unmistakable. */
const rewriteProjectChainsFile = (path: string, contents: string): void => {
	writeFileSync(path, contents);

	const later = new Date(Date.now() + 2000);
	utimesSync(path, later, later);
};

/** Start a temporary git repo in `dir`, with `origin` as its origin remote when one is given. */
const makeGitRepo = (dir: string, origin?: string): string => {
	mkdirSync(dir, { recursive: true });

	const init = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
	assert.equal(init.status, 0, init.stderr);

	if (origin !== undefined) {
		const remote = spawnSync("git", ["-C", dir, "remote", "add", "origin", origin], { encoding: "utf8" });
		assert.equal(remote.status, 0, remote.stderr);
	}

	return dir;
};

/**
 * Run one pi TUI session, under the pseudo-terminal the fixture driver opens for it, through
 * one or several prompts in a single process: the first is typed once pi is ready, each later
 * one once the previous step's answering text is on screen, and the driver stops pi after the
 * last step's answer (plus the settle). The routing log is written before the answering request
 * is sent, so the log is complete by then. The TUI's stdout and stderr both land on the
 * terminal, so the returned stdout holds anything said on either. A test that picks another
 * model or makes a direct request after an answer, in the same session a person would, drives
 * its steps this way.
 */
const runPiTuiStepsIn = async (
	workspace: Workspace,
	args: Array<string>,
	steps: Array<{ prompt: string; answeredBy: string }>,
	options: Options = {},
): Promise<PiOutput> => {
	const launch = launchPiIn(workspace, args, options);
	const env = { ...launch.env, TERM: launch.env.TERM || "xterm-256color" };
	const [first, ...later] = steps;

	if (options.tuiSettleMs !== undefined) {env.CHAINS_TEST_TUI_SETTLE_MS = String(options.tuiSettleMs);}

	if (options.tuiQuitAfterAnswer) {env.CHAINS_TEST_TUI_QUIT_AFTER_ANSWER = "1";}
	else {delete env.CHAINS_TEST_TUI_QUIT_AFTER_ANSWER;}

	if (options.timeoutMs !== undefined) {env.CHAINS_TEST_TUI_DEADLINE_MS = String(options.timeoutMs);}
	else {delete env.CHAINS_TEST_TUI_DEADLINE_MS;}

	env.CHAINS_TEST_TUI_STEPS = JSON.stringify(later.map((step) => [step.prompt, step.answeredBy]));

	const driver = join(root, "tests", "fixtures", "tui-driver.py");

	const child = spawn("python3", [driver, first.prompt, first.answeredBy, ...launch.commandArgs], {
		cwd: launch.cwd,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});

	const { status, stdout, stderr } = await runChildToCompletion(child, options.timeoutMs ?? 60_000);
	const output = stdout + stderr;
	const prompts = steps.map((step) => step.prompt).join('", "');

	assert.equal(status, 0, `the TUI session never answered "${prompts}"; its output ended: ${output.slice(-500)}`);

	return outputOfLaunch(workspace, launch, null, output, "");
};

/** Run one pi TUI session for a single prompt, stopped once the text it waits for is on screen. */
const runPiTuiIn = async (
	workspace: Workspace,
	args: Array<string>,
	prompt: string,
	answeredBy: string,
	options: Options = {},
): Promise<PiOutput> => runPiTuiStepsIn(workspace, args, [{ prompt, answeredBy }], options);

/** Whether the shared file stands as a readable file: a directory at its path, which makes it unwritable, reads as no marks, as the extension reads it. */
const sharedFileIsFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

/** The Mac's count of sessions that started on a seat, kept in the shared file with the marks. */
const readSeatTurns = (path: string): number | undefined => {
	if (!sharedFileIsFile(path)) {return undefined;}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	if (!isJsonObject(parsed) || !("seatTurns" in parsed)) {return undefined;}

	return typeof parsed.seatTurns === "number" ? parsed.seatTurns : undefined;
};

const readMarks = (path: string): SharedMarks => {
	if (!sharedFileIsFile(path)) {return {};}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	if (!isJsonObject(parsed) || !("accounts" in parsed) || !isJsonObject(parsed.accounts)) {return {};}

	return Object.fromEntries(
		Object.entries(parsed.accounts).flatMap(([account, mark]): Array<[string, SharedMarks[string]]> => {
			if (!isJsonObject(mark) || !("resetsAt" in mark) || typeof mark.resetsAt !== "string") {return [];}

			const read: SharedMarks[string] = { resetsAt: mark.resetsAt };

			if ("triedAt" in mark && typeof mark.triedAt === "string") {read.triedAt = mark.triedAt;}

			if ("resetSource" in mark && typeof mark.resetSource === "string") {read.resetSource = mark.resetSource;}

			if ("reason" in mark && typeof mark.reason === "string") {read.reason = mark.reason;}

			return [[account, read]];
		}),
	);
};

/** The Mac's planned marks in the shared file, as written: each account's reset time and reading. */
const readPlannedMarks = (path: string): Record<string, PlannedMark> => {
	if (!sharedFileIsFile(path)) {return {};}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	if (!isJsonObject(parsed) || !("planned" in parsed) || !isJsonObject(parsed.planned)) {return {};}

	return Object.fromEntries(
		Object.entries(parsed.planned).flatMap(([account, mark]): Array<[string, PlannedMark]> => {
			if (!isJsonObject(mark) || !("resetsAt" in mark) || typeof mark.resetsAt !== "string") {return [];}

			const planned: PlannedMark = { resetsAt: mark.resetsAt };

			if ("utilization" in mark && typeof mark.utilization === "number") {planned.utilization = mark.utilization;}

			if ("windowId" in mark && typeof mark.windowId === "string") {planned.windowId = mark.windowId;}

			return [[account, planned]];
		}),
	);
};

/** Let one used-up mark's reset time pass in the shared file, as it stands after its time has come and before any answer clears it, keeping the planned marks a test's earlier prompts wrote. */
const expireMarkInSharedFile = (workspace: Workspace, account: string): void => {
	writeAccounts(accountsPath(workspace), { [account]: { resetsAt: new Date(Date.now() - 60_000).toISOString(), triedAt: minutesAgo(25) } }, {
		planned: readPlannedMarks(accountsPath(workspace)),
	});
};

/** The Mac's unavailable marks in the shared file, as written: each login and model to when its seat was last tried. */
const readUnavailableMarks = (path: string): Record<string, UnavailableMark> => {
	if (!sharedFileIsFile(path)) {return {};}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	if (!isJsonObject(parsed) || !("unavailable" in parsed) || !isJsonObject(parsed.unavailable)) {return {};}

	return Object.fromEntries(
		Object.entries(parsed.unavailable).flatMap(([key, mark]): Array<[string, UnavailableMark]> => {
			if (!isJsonObject(mark)) {return [];}

			return [[key, "triedAt" in mark && typeof mark.triedAt === "string" ? { triedAt: mark.triedAt } : {}]];
		}),
	);
};

const readAccounts = (path: string): Record<string, string> =>
	Object.fromEntries(Object.entries(readMarks(path)).map(([account, mark]) => [account, mark.resetsAt]));

const runPi = (args: Array<string>, options: Options = {}): PiOutput => {
	const workspace = makeWorkspace(options);

	try {
		return runPiIn(workspace, args, options);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
};

/** Every footer status published under one key, in the order pi received them. */
const statusRecordsOf = (run: PiOutput, key: string): Array<StatusRecord> => run.statuses.filter((record) => record.key === key);

/** The last footer status published under one key, as the person would see it, or undefined when none was published or it was cleared. */
const lastStatusOf = (run: PiOutput, key: string): string | undefined => statusRecordsOf(run, key).at(-1)?.text ?? undefined;

/** The last footer status published under the chains-usage key, as the person would see it, or undefined when none was published or it was cleared. */
const usageStatusOf = (run: PiOutput): string | undefined => lastStatusOf(run, "chains-usage");

/** Every footer status published under the chains-model key, in the order pi received them. */
const modelStatusRecordsOf = (run: PiOutput): Array<StatusRecord> => statusRecordsOf(run, "chains-model");

/** The last footer status published under the chains-model key, as the person would see it, or undefined when none was published or it was cleared. */
const modelStatusOf = (run: PiOutput): string | undefined => lastStatusOf(run, "chains-model");

/** The texts of records with consecutive duplicates collapsed, so a seat published again at turn end reads once. */
const collapsedStatusTextsOf = (records: Array<StatusRecord>): Array<string | null> => {
	const texts: Array<string | null> = [];

	for (const record of records) {
		if (texts.at(-1) !== record.text) {texts.push(record.text);}
	}

	return texts;
};

/** The roles `pi --list-models chain` offers, read from its table of models. */
const listedRoles = (stdout: string): Array<string> =>
	stdout.split("\n").flatMap((line) => {
		const listed = /^chain\s+(\S+)/.exec(line);

		return listed ? [listed[1]] : [];
	});

/** The physical model each request reached, in order, as [provider, model, thinking level]. */
const assertReached = (run: PiOutput, expected: Array<[string, string, string | null]>): void => {
	assert.deepEqual(
		run.requests.map((request) => [request.provider, request.model, request.reasoning]),
		expected,
	);
};

/** The try time a probe claim wrote for one marked seat before its request went out, asserted at or after the test started; returned so a test can tell a later request's claim from this one. */
const assertProbeClaimedBefore = (request: Request, seatKey: string, startedAt: number): string => {
	const claimedAt = request.unavailable[seatKey]?.triedAt;

	assert.ok(claimedAt !== undefined, `the claim was not written before the probe request went out: ${claimedAt}`);
	assert.ok(Date.parse(claimedAt) >= startedAt, `the claim was not written before the probe request went out: ${claimedAt}`);

	return claimedAt;
};

/** Assert the run's one compaction came from the add-on through pi on the account that answered last, and return it. */
const assertCachedCompactionOnClaudeBridge = (run: PiOutput, workspace: Workspace): SessionLine => {
	const compactions = run.session.filter((entry) => entry.type === "compaction");

	assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
	assert.equal(compactions[0].fromHook, true, "the compaction did not come from the add-on through pi");

	const compacts = readCachedTrace(workspace).filter((line) => line.event === "compact");

	assert.equal(compacts.length, 1, JSON.stringify(readCachedTrace(workspace)));
	assert.equal(compacts[0].outcome, "cached", "the add-on did not take its cached path");
	assert.equal(compacts[0].model, "claude-bridge/opus");

	return compactions[0];
};

/** The marks the provider's message names, or a short default when it names none (pi-chains-c9r). */
const assertReset = (iso: string, reset: RecordedLimit["reset"]): void => {
	const at = Date.parse(iso);
	assert.ok(Number.isFinite(at), `${iso} is not a time`);

	if (reset.kind === "minutes") {
		const minutes = (at - Date.now()) / 60_000;
		assert.ok(
			minutes > reset.minutes - 5 && minutes < reset.minutes + 5,
			`the reset in ${iso} is ${minutes.toFixed(1)} minutes away, not about ${reset.minutes} minutes`,
		);

		return;
	}

	assert.ok(at > Date.now(), `the reset in ${iso} is not in the future`);

	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", { timeZone: reset.timeZone, hour: "numeric", minute: "numeric", hour12: true })
			.formatToParts(new Date(at))
			.map((part) => [part.type, part.value]),
	);

	assert.deepEqual(
		{ hour: Number(parts.hour), minute: Number(parts.minute), dayPeriod: parts.dayPeriod },
		{ hour: reset.hour % 12 || 12, minute: reset.minute, dayPeriod: reset.hour < 12 ? "AM" : "PM" },
	);
};

test("a session reads the Chains file from the agent folder PI_CODING_AGENT_DIR names", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
	});

	assertReached(run, [["test", "beta", "max"]]);
});

test("a session with no PI_CODING_AGENT_DIR reads the Chains file from ~/.pi/agent", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		useDefaultAgentDir: true,
	});

	assertReached(run, [["test", "beta", "max"]]);
});

test("a session with PI_CHAINS_FILE pointing at an existing file runs on that file's roles", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
		paneChainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
	});

	assertReached(run, [["test", "beta", "max"]]);
});

test("a session with PI_CHAINS_FILE naming no file runs on the agent folder's Chains", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], {
			piChainsFile: join(workspace.dir, "pane-chains.json"),
		});

		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session with an empty PI_CHAINS_FILE runs on the agent folder's Chains", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		piChainsFile: "",
	});

	assertReached(run, [["test", "beta", "max"]]);
});

test("invalid JSON in PI_CHAINS_FILE registers nothing from the agent folder and names that path", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		paneChainsFile: "{ not json",
	});

	try {
		const listed = runPiIn(workspace, ["--list-models", "chain"]);
		assert.deepEqual(listedRoles(listed.stdout), []);
		assert.match(listed.stderr, new RegExp(`chains: .*${workspace.paneChainsFile} is not valid JSON`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("one bad role in PI_CHAINS_FILE is reported while that file's other roles stand", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
		paneChainsFile: JSON.stringify({
			work: [{ model: "test/beta", thinking: "max" }],
			broken: "not a Chain",
		}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["test", "beta", "max"]]);
		assert.match(run.stderr, new RegExp(`chains: .*${workspace.paneChainsFile}.*"broken" is not a non-empty list`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session in a repo with an origin runs the project file's role in place of the Mac's, while other roles follow the Mac's", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/alpha", thinking: "medium" }],
		}),
	});

	try {
		// The agent folder's Chains file is a link to the one Mac file, so the project file
		// belongs beside that file, in the folder it links to.
		const shared = join(workspace.dir, "shared");
		mkdirSync(shared, { recursive: true });
		const macChains = join(shared, "mac-chains.json");
		writeFileSync(macChains, readFileSync(workspace.chainsFile, "utf8"));
		rmSync(workspace.chainsFile);
		symlinkSync(macChains, workspace.chainsFile);
		writeProjectChainsFile(shared, "example/app.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");
		const work = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });
		assertReached(work, [["test", "beta", "max"]]);
		const scout = runPiIn(workspace, ["-p", "--model", "chain/scout", "say hello"], { cwd: repo });
		assertReached(scout, [["test", "alpha", "medium"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role whose project value is an empty list is gone for that project", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/alpha", thinking: "medium" }],
		}),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ scout: [] }));
		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");
		const listed = runPiIn(workspace, ["--list-models", "chain"], { cwd: repo });
		assert.ok(listedRoles(listed.stdout).includes("work"), listed.stdout);
		assert.ok(!listedRoles(listed.stdout).includes("scout"), listed.stdout);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role only the project names works in that project", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ extra: [{ model: "test/beta", thinking: "max" }] }));
		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");
		const run = runPiIn(workspace, ["-p", "--model", "chain/extra", "say hello"], { cwd: repo });
		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a repo with no origin uses the project file named by its main checkout's folder", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "plainrepo.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));

		const repo = makeGitRepo(join(workspace.dir, "plainrepo"));
		const main = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });
		assertReached(main, [["test", "beta", "max"]]);

		const commit = spawnSync(
			"git",
			["-C", repo, "-c", "user.name=Chains Test", "-c", "user.email=chains-test@example.invalid", "commit", "--allow-empty", "-q", "-m", "init"],
			{ encoding: "utf8" },
		);

		assert.equal(commit.status, 0, commit.stderr);

		const worktree = join(workspace.dir, "plain-wt");
		const added = spawnSync("git", ["-C", repo, "worktree", "add", "-q", worktree], { encoding: "utf8" });
		assert.equal(added.status, 0, added.stderr);

		const linked = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: worktree });
		assertReached(linked, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a repo with no origin in a folder with a space uses the project file named by that folder", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "plain repo.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		const repo = makeGitRepo(join(workspace.dir, "plain repo"));
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });
		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session outside any git repo uses the Mac's Chains alone", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(
			workspace.agentDir,
			"example/app.json",
			JSON.stringify({
				work: [{ model: "test/beta", thinking: "max" }],
				extra: [{ model: "test/beta", thinking: "max" }],
			}),
		);
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["test", "alpha", "high"]]);
		const listed = runPiIn(workspace, ["--list-models", "chain"]);
		assert.ok(!listedRoles(listed.stdout).includes("extra"), listed.stdout);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("two clones of the same origin in different folders find the same project file", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		const first = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");
		const second = makeGitRepo(join(workspace.dir, "elsewhere", "clone-b"), "https://github.com/example/app.git");
		assertReached(runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: first }), [["test", "beta", "max"]]);
		assertReached(runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: second }), [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an edit to the project file reaches the next request of a running session without a reload", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const projectFile = writeProjectChainsFile(
			workspace.agentDir,
			"example/app.json",
			JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		);

		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");

		const run = await runPiRpcIn(
			workspace,
			[
				{
					prompt: "say hello",
					after: () => rewriteProjectChainsFile(projectFile, JSON.stringify({ work: [{ model: "test/alpha", thinking: "low" }] })),
				},
				{ prompt: "say again" },
			],
			{ cwd: repo },
		);

		assertReached(run, [
			["test", "beta", "max"],
			["test", "alpha", "low"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role added to the project file while a session runs becomes a usable model in that session without a reload", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const projectFile = writeProjectChainsFile(
			workspace.agentDir,
			"example/app.json",
			JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		);

		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");

		const run = await runPiRpcIn(
			workspace,
			[
				{
					prompt: "say hello",
					after: () =>
						rewriteProjectChainsFile(
							projectFile,
							JSON.stringify({
								work: [{ model: "test/beta", thinking: "max" }],
								extra: [{ model: "test/alpha", thinking: "low" }],
							}),
						),
				},
				{ prompt: "say again" },
				{ setModel: { provider: "chain", modelId: "extra" } },
				{ prompt: "say once more" },
			],
			{ cwd: repo },
		);

		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "max"],
			["test", "alpha", "low"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a malformed project role edit keeps the project's last good entries at the next request", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const projectFile = writeProjectChainsFile(
			workspace.agentDir,
			"example/app.json",
			JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }),
		);

		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");

		const run = await runPiRpcIn(
			workspace,
			[
				{
					prompt: "say hello",
					after: () =>
						rewriteProjectChainsFile(
							projectFile,
							JSON.stringify({ work: [{ model: "test/alpha", thinking: "bogus" }] }),
						),
				},
				{ prompt: "say goodbye" },
				{ prompt: "say again" },
			],
			{ cwd: repo },
		);

		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);
		assert.ok(run.stderr.includes(realpathSync(projectFile)), run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("fast: true on a project role warns naming the project file, the role and the entry's model", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const projectFile = writeProjectChainsFile(
			workspace.agentDir,
			"example/app.json",
			JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high", fast: true }] }),
		);

		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });
		assertReached(run, [["claude-bridge", "opus", "high"]]);

		assert.equal(run.stderr.split("remove fast from this entry").length - 1, 1, run.stderr);
		assert.match(run.stderr, new RegExp(`chains: ${realpathSync(projectFile)}.*"work".*claude-bridge/opus.*remove fast from this entry`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an origin with more than two path segments uses the main checkout folder's project file, not its first two segments", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "plaincheckout.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		writeProjectChainsFile(workspace.agentDir, "group/sub.json", JSON.stringify({ work: [{ model: "test/alpha", thinking: "low" }] }));
		const repo = makeGitRepo(join(workspace.dir, "plaincheckout"), "https://gitlab.com/group/sub/repo.git");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });
		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a file: origin names no owner/repo, so the session uses the project file named by its main checkout's folder", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "filecheckout.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ work: [{ model: "test/alpha", thinking: "low" }] }));

		const repo = makeGitRepo(join(workspace.dir, "filecheckout"), "file:///example/app");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });

		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an scp-style origin names its owner/repo, so the session uses that project's file", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		writeProjectChainsFile(workspace.agentDir, "clone-a.json", JSON.stringify({ work: [{ model: "test/alpha", thinking: "low" }] }));

		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "git@github.com:example/app.git");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });

		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a local-path origin names no owner/repo, so the session uses the project file named by its main checkout's folder", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "localcheckout.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ work: [{ model: "test/alpha", thinking: "low" }] }));

		const repo = makeGitRepo(join(workspace.dir, "localcheckout"), "/example/app");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { cwd: repo });

		assertReached(run, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an edit to the Mac's Chains file reaches a role the project does not override at the next request, while the overridden role stays the project's", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/alpha", thinking: "medium" }],
		}),
	});

	try {
		writeProjectChainsFile(workspace.agentDir, "example/app.json", JSON.stringify({ work: [{ model: "test/beta", thinking: "max" }] }));
		const repo = makeGitRepo(join(workspace.dir, "clone-a"), "https://github.com/example/app.git");

		const run = await runPiRpcIn(
			workspace,
			[
				{
					prompt: "say hello",
					after: () =>
						rewriteChainsFile(
							workspace,
							JSON.stringify({
								work: [{ model: "test/alpha", thinking: "low" }],
								scout: [{ model: "test/beta", thinking: "low" }],
							}),
						),
				},
				{ setModel: { provider: "chain", modelId: "scout" } },
				{ prompt: "say scout" },
				{ setModel: { provider: "chain", modelId: "work" } },
				{ prompt: "say work again" },
			],
			{ cwd: repo },
		);

		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "low"],
			["test", "beta", "max"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Chain entry that names its seats as a group runs its model on a seat, at the entry's thinking level", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
});

test("consecutive new sessions start on alternate seats, in different processes", () => {
	const workspace = makeWorkspace({ chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }) });

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const third = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["codex-a", "terra", "high"]]);
		assertReached(second, [["codex-b", "terra", "high"]]);
		assertReached(third, [["codex-a", "terra", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session keeps its seat for every request while that seat has usage, including a retry, and takes one turn", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
		failures: { "codex-a/terra": { message: "provider overloaded: the server is busy", times: 1 } },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
		]);
		assert.equal(readSeatTurns(accountsPath(workspace)), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a used-up seat moves the session to the same model on the other seat before it moves down the Chain", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [seatsEntry(limit.model, SEATS), { model: "opencode-go/flash", thinking: "max" }],
		}),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "terra", "high"],
			["codex-b", "terra", "high"],
		]);
		assert.deepEqual(Object.keys(run.accounts), ["codex-a"]);
		// A fallback is not a new session, so the Mac counted one turn.
		assert.equal(readSeatTurns(accountsPath(workspace)), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the turn count in the shared file decides which seat the next new session starts on", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
		seatTurns: 1,
	});

	assertReached(run, [["codex-b", "terra", "high"]]);
});

test("only when both seats are used up does the session move down the Chain", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [seatsEntry("terra", SEATS), { model: "opencode-go/flash", thinking: "max" }],
		}),
		failures: bothSeatsUsedUp("terra"),
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-b", "terra", "high"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(Object.keys(run.accounts).sort(), [...SEATS].sort());
});

test("when both seats are used up and no entry is left, the session stops naming each seat and its reset time", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
		failures: bothSeatsUsedUp("terra"),
		expectFailure: true,
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-b", "terra", "high"],
	]);
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /chain\/work is used up/);

	for (const seat of SEATS) {assert.match(run.stderr, new RegExp(`${seat} refused the request and gave no reset time\\. Trying it again at about \\d{2}:\\d{2}`));}
});

test("a seat that runs out mid-session moves the session to the same model on the other seat, and it stays there", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye", "say again"], {
		chainsFile: JSON.stringify({
			work: [seatsEntry("terra", SEATS), { model: "opencode-go/flash", thinking: "max" }],
		}),
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, after: 1 } },
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
		["codex-b", "terra", "high"],
		["codex-b", "terra", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["codex-a"]);
});

test("a Chain whose seat group follows another entry takes turns between the seats, too", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "claude-bridge/opus", thinking: "medium" }, seatsEntry("terra", SEATS)],
		}),
		accounts: { "claude-bridge": new Date(Date.now() + 3_600_000).toISOString() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["codex-a", "terra", "high"]]);
		assertReached(second, [["codex-b", "terra", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session on chain/work runs on the work Chain's first entry, at that entry's thinking level", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"]);
	assertReached(run, [
		["test", "alpha", "high"],
		["test", "alpha", "high"],
	]);
});

test("every role in the Chains file is a selectable model under chain/", () => {
	const run = runPi(["--list-models", "chain"]);
	assert.deepEqual(listedRoles(run.stdout).sort(), Object.keys(chains).sort());
});

test("a Chains file naming a watchdog role beside other roles offers chain/watchdog in the model list", () => {
	const run = runPi(["--list-models", "chain"], {
		chainsFile: JSON.stringify({ ...chains, watchdog: [{ model: "test/alpha", thinking: "max" }] }),
	});

	assert.deepEqual(listedRoles(run.stdout).sort(), [...Object.keys(chains), "watchdog"].sort());
});

test("a session on chain/watchdog runs on the watchdog Chain's first entry, at that entry's thinking level", () => {
	const run = runPi(["-p", "--model", "chain/watchdog", "say hello"], {
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			watchdog: [
				{ model: "test/alpha", thinking: "max" },
				{ model: "test/beta", thinking: "high" },
			],
		}),
	});

	assertReached(run, [["test", "alpha", "max"]]);
	const answered = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
	assert.equal(answered.length, 1);
	assert.equal(answered[0].message?.thinkingLevel, "max");
});

test("when the watchdog Chain's first entry fails, a request to chain/watchdog falls through to the next entry", () => {
	const run = runPi(["-p", "--model", "chain/watchdog", "say hello"], {
		chainsFile: JSON.stringify({
			watchdog: [
				{ model: "test/alpha", thinking: "max" },
				{ model: "test/beta", thinking: "high" },
			],
		}),
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	// pi retries the failure on the same model; then the session moves to the next entry.
	assertReached(run, [
		["test", "alpha", "max"],
		["test", "alpha", "max"],
		["test", "beta", "high"],
	]);
	assert.match(run.stdout, /answered by beta/);
	assert.deepEqual(run.accounts, {});
});

test("when the watchdog Chain's first entry's account is marked used up, a request to chain/watchdog falls through to the next entry", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/watchdog", "say hello"], {
		chainsFile: JSON.stringify({
			watchdog: [
				{ model: `${limit.account}/${limit.model}`, thinking: "max" },
				{ model: "test/beta", thinking: "high" },
			],
		}),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	assertReached(run, [
		[limit.account, limit.model, "max"],
		["test", "beta", "high"],
	]);
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} refused the request and gave no reset time`));
});

test("a watchdog role removed from the Chains file disappears from the running session's model list while kept roles keep working", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			watchdog: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ availableModels: true },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);
		assert.deepEqual(chainRoleIdsIn(run.stdout), ["work"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session already on chain/watchdog fails its next request with a message naming watchdog when the role is removed", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			watchdog: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "watchdog" } },
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [["test", "beta", "max"]]);

		assert.match(failedRequestMessageOf(run), /watchdog/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the session records the physical model that answered each request", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"]);
	const selection = run.session.find((entry) => entry.type === "model_change");
	assert.deepEqual({ provider: selection?.provider, modelId: selection?.modelId }, { provider: "chain", modelId: "work" });
	const answered = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
	assert.equal(answered.length, 1);
	assert.deepEqual(
		{
			provider: answered[0].message?.provider,
			model: answered[0].message?.model,
			thinkingLevel: answered[0].message?.thinkingLevel,
		},
		{ provider: "test", model: "alpha", thinkingLevel: "high" },
	);
});

test("a session on chain/pm routes to the first entry's physical model at that entry's thinking", () => {
	const run = runPi(["-p", "--model", "chain/pm", "say hello"]);
	assertReached(run, [["test", "alpha", "medium"]]);
	const answered = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
	assert.equal(answered.length, 1);
	assert.equal(answered[0].message?.thinkingLevel, "medium");
});

test("the chain/pm virtual model offers only the off level for selection", () => {
	const run = runPi(["-p", "--model", "chain/pm", "say hello"]);

	assert.ok(run.requests.length > 0, "the session sent no request");

	const selected = run.session
		.filter((entry) => entry.type === "thinking_level_change")
		.map((entry) => entry.thinkingLevel);

	assert.deepEqual(
		selected.filter((level) => level !== "off"),
		[],
		`the virtual selection names a level with no referent: ${selected.join(", ")}`,
	);
});

test("a broken Chains file does not stop a session that is not on a Chain", () => {
	for (const broken of ["{ not json", '{"work": "not a Chain"}', '{"work": [{"model": "test/", "thinking": "high"}]}']) {
		const run = runPi(["-p", "--model", "test/alpha", "say hello"], { chainsFile: broken });
		assert.deepEqual(run.requests.map((request) => request.model), ["alpha"], broken);
		assert.match(run.stderr, /chains:/, `a broken Chains file is not reported: ${broken}`);
	}
});

test("a malformed role is reported with the cause it has: not a list, or no valid entry in it", () => {
	const notAList = runPi(["-p", "--model", "test/alpha", "say hello"], { chainsFile: '{"work": "not a Chain"}' });
	assert.match(notAList.stderr, /chains: .*"work" is not a non-empty list; a Chain is a list of/);

	const badEntry = runPi(["-p", "--model", "test/alpha", "say hello"], {
		chainsFile: '{"work": [{"model": "test/alpha", "thinking": "turbo"}]}',
	});

	assert.match(badEntry.stderr, /chains: .*"work" has no valid entry; a Chain is a list of/);
	assert.match(badEntry.stderr, /chains: .*entry 1 of "work" is skipped because it is not \{model: "provider\/model", thinking: one of/);
	assert.match(badEntry.stderr, /seats: \["account", \.\.\.\]/);
	assert.doesNotMatch(badEntry.stderr, /seats: \["account", "account"\]/);

	// An empty seats list and a repeated login stay invalid, and a seats entry names its model without a provider.
	for (const badSeats of [
		'{"model": "terra", "thinking": "high", "seats": []}',
		'{"model": "terra", "thinking": "high", "seats": ["codex-a", "codex-a"]}',
		'{"model": "codex-a/terra", "thinking": "high", "seats": ["codex-a", "codex-b"]}',
	]) {
		const run = runPi(["-p", "--model", "test/alpha", "say hello"], { chainsFile: `{"work": [${badSeats}]}` });
		assert.match(run.stderr, /chains: .*entry 1 of "work" is skipped/, badSeats);
	}
});

test("a role whose first entry names an unknown thinking level runs on its next valid entry, with one warning naming the role and the skipped entry", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "turbo" },
				{ model: "test/alpha", thinking: "high" },
			],
		}),
	});

	assertReached(run, [["test", "alpha", "high"]]);
	const warnings = run.stderr.split("\n").filter((line) => line.includes('entry 1 of "work"'));
	assert.equal(warnings.length, 1, run.stderr);
	assert.match(warnings[0], /chains: .*entry 1 of "work" is skipped/);
});

test("a duplicate login, an empty login, a non-string login, an empty bare model, or a provider named beside a seats list is skipped and the role runs on its next valid entry", () => {
	for (const badEntry of [
		{ model: "terra", thinking: "high", seats: ["codex-a", "codex-a"] },
		{ model: "terra", thinking: "high", seats: [""] },
		{ model: "terra", thinking: "high", seats: ["codex-a", 42] },
		{ model: "", thinking: "high", seats: ["codex-a"] },
		{ model: "", thinking: "high", seats: ["codex-a", "codex-b"] },
		{ model: "codex-a/terra", thinking: "high", seats: ["codex-a", "codex-b"] },
	]) {
		const run = runPi(["-p", "--model", "chain/work", "say hello"], {
			chainsFile: JSON.stringify({ work: [badEntry, { model: "test/alpha", thinking: "high" }] }),
		});

		assertReached(run, [["test", "alpha", "high"]]);
		const warnings = run.stderr.split("\n").filter((line) => line.includes('entry 1 of "work"'));
		assert.equal(warnings.length, 1, `${JSON.stringify(badEntry)}: ${run.stderr}`);
		assert.match(warnings[0], /entry 1 of "work" is skipped/);
	}
});

test("a non-boolean fast warning read before a skipped entry is still shown beside the kept entries", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high", fast: "yes" },
				{ model: "test/beta", thinking: "turbo" },
			],
		}),
	});

	assertReached(run, [["test", "alpha", "high"]]);
	assert.equal(run.stderr.split("remove fast from this entry").length - 1, 1, run.stderr);
	assert.equal(run.stderr.split('entry 2 of "work" is skipped').length - 1, 1, run.stderr);
});

test("a role whose entries are all invalid registers no Chain and fails as a malformed role does today", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "turbo" },
				{ model: "terra", thinking: "high", seats: ["codex-a", "codex-a"] },
			],
		}),
	});

	try {
		const listed = runPiIn(workspace, ["--list-models", "chain"]);
		assert.deepEqual(listedRoles(listed.stdout), []);
		assert.match(listed.stderr, /chains: .*"work" has no valid entry/);
		assert.match(listed.stderr, /entry 1 of "work" is skipped/);
		assert.match(listed.stderr, /entry 2 of "work" is skipped/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a skipped-entry warning shows once per Chains file read, not again on an unchanged file, and again after the file changes", async () => {
	const contents = JSON.stringify({
		work: [
			{ model: "test/beta", thinking: "turbo" },
			{ model: "test/alpha", thinking: "high" },
		],
	});

	const workspace = makeWorkspace({ chainsFile: contents });

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ prompt: "say hello again", after: () => rewriteChainsFile(workspace, contents) },
			{ prompt: "say hello yet again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);
		assert.equal(run.stderr.split('entry 1 of "work" is skipped').length - 1, 2, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a bare model with one login in its seats runs on that login, that model and that thinking level, exactly as the plain provider/model form does", () => {
	const oneLogin = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "terra", thinking: "max", seats: ["codex-a"] }] }),
	});

	assertReached(oneLogin, [["codex-a", "terra", "max"]]);

	const plain = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "max" }] }),
	});

	assertReached(plain, [["codex-a", "terra", "max"]]);
});

test("a Chain whose only entry names a model this Mac does not have still fails with that message, and no request is sent", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/nope", thinking: "high" }] }),
		expectFailure: true,
	});

	assert.deepEqual(run.requests, []);
	assert.match(run.stderr, /chains: .*chains\.json gives "work" the model test\/nope, which this Mac does not have/);
});

test("a Chain whose first entry names a model this Mac lacks answers on the next entry, warns once over two requests, and marks no account used up", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/nope", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
			],
		}),
	});

	assertReached(run, [
		["test", "alpha", "max"],
		["test", "alpha", "max"],
	]);
	const warnings = run.stderr.split("\n").filter((line) => line.includes("which this Mac does not have"));
	assert.equal(warnings.length, 1, run.stderr);
	assert.match(warnings[0], /chains: .*chains\.json gives "work" the model test\/nope, which this Mac does not have/);
	assert.deepEqual(run.accounts, {});
});

test("a seat group skips a seat whose provider exists but has no model of that id, as it skips a seat whose provider is missing", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", ["ghost", "claude-bridge", "codex-a"])] }),
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
});

test("a session that loads the extension from its agent folder's extensions/ folder, as an AI node of a Run does, runs on chain/work", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], { fromPiFolder: true });
	assertReached(run, [["test", "alpha", "high"]]);
});

for (const limit of recordedLimits) {
	test(`a used-up account carries the session on to the next entry of its Chain: ${limit.id}`, () => {
		const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
			chainsFile: JSON.stringify({ work: chainFor(limit) }),
			failures: { [`${limit.account}/${limit.model}`]: limit.message },
		});

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
			// The next turn stays on the entry that answered last while its account has usage.
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		assert.match(run.stdout, new RegExp(`answered by ${limit.fallback.model}`));
		assert.deepEqual(Object.keys(run.accounts), [limit.account]);
		assertReset(run.accounts[limit.account], limit.reset);
		const assistant = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
		assert.deepEqual(
			assistant.map((entry) => [entry.message?.provider, entry.message?.model, entry.message?.stopReason]),
			[
				[limit.account, limit.model, "error"],
				[limit.fallback.account, limit.fallback.model, "stop"],
				[limit.fallback.account, limit.fallback.model, "stop"],
			],
		);
		const recorded = run.session.filter((entry) => entry.type === "custom_message");
		assert.equal(recorded.length, 1);
		// A reset the message names keeps today's wording; one it does not name is called
		// a guess, with the local time the mark holds.

		if (limit.reset.kind === "clock") {
			assert.match(recorded[0].content ?? "", new RegExp(`the account ${limit.account} is used up until ${String(run.accounts[limit.account]).replaceAll(".", String.raw`\.`)}\\. Carry on with the work`));
		} else {
			assert.match(recorded[0].content ?? "", new RegExp(`${limit.account} refused the request and gave no reset time\\. Trying it again at about ${localTimeOf(run.accounts[limit.account] ?? "")}\\. Carry on with the work`));
		}
	});
}

test("a usage-limit message that names no reset time marks the account for 20 minutes, not an hour (pi-chains-c9r)", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	// Bead pi-chains-c9r: codex-b was marked for the one-hour default at 20:20 UTC and answered
	// again from 20:40 UTC, so the mark outlived the outage by 40 minutes. Twenty minutes expires
	// with the observed recovery instead; the 15-minute retry (pi-chains-1tg) still probes sooner.
	assertReset(run.accounts[limit.account], { kind: "minutes", minutes: 20 });
});

/** The recorded Codex refusal event's shape (tests/fixtures/codex-refusal.json says where it came from): a wrapped error event with the rate-limit headers beside the error. */
type CodexRefusalEvent = {
	type: string;
	status?: number;
	error: { type?: string; code?: string; message?: string; plan_type?: string; resets_at?: number; resets_in_seconds?: number };
	headers: Record<string, string | number>;
};

const codexRefusalFixture: unknown = JSON.parse(readFileSync(join(root, "tests", "fixtures", "codex-refusal.json"), "utf8"));

/** Whether a value is one Codex refusal event of the fixture's shape. */
const isCodexRefusalEvent = (value: unknown): value is CodexRefusalEvent =>
	isJsonObject(value) && "type" in value && value.type === "error" && "error" in value && isJsonObject(value.error) && "headers" in value && isJsonObject(value.headers);

const refusalEventTemplate = ((): CodexRefusalEvent => {
	assert.ok(isJsonObject(codexRefusalFixture) && "event" in codexRefusalFixture && isCodexRefusalEvent(codexRefusalFixture.event));

	return codexRefusalFixture.event;
})();

/** A Codex refusal event of the fixture's shape, with the given error fields and headers set: an undefined value removes the field, as a refusal that names no reset time does. */
const codexRefusalEvent = (error: Partial<CodexRefusalEvent["error"]>, headers: Record<string, string | number | undefined>): JsonValue => {
	const event = structuredClone(refusalEventTemplate);

	if ("type" in error) {
		if (error.type === undefined) {delete event.error.type;}
		else {event.error.type = error.type;}
	}

	if ("code" in error) {
		if (error.code === undefined) {delete event.error.code;}
		else {event.error.code = error.code;}
	}

	if ("message" in error) {
		if (error.message === undefined) {delete event.error.message;}
		else {event.error.message = error.message;}
	}

	if ("plan_type" in error) {
		if (error.plan_type === undefined) {delete event.error.plan_type;}
		else {event.error.plan_type = error.plan_type;}
	}

	if ("resets_at" in error) {
		if (error.resets_at === undefined) {delete event.error.resets_at;}
		else {event.error.resets_at = error.resets_at;}
	}

	if ("resets_in_seconds" in error) {
		if (error.resets_in_seconds === undefined) {delete event.error.resets_in_seconds;}
		else {event.error.resets_in_seconds = error.resets_in_seconds;}
	}

	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined) {delete event.headers[name];}
		else {event.headers[name] = value;}
	}

	return event;
};

/** A Codex rate_limits event in the published shape (tests/fixtures/codex-rate-limits.json says where it came from). */
type CodexRateLimitsEvent = {
	type: string;
	plan_type?: string;
	metered_limit_name?: string;
	limit_name?: string;
	rate_limits: { primary: JsonValue; secondary: JsonValue };
	credits?: JsonValue;
};

const codexRateLimitsFixture: unknown = JSON.parse(readFileSync(join(root, "tests", "fixtures", "codex-rate-limits.json"), "utf8"));

/** Whether a value is one Codex rate_limits event of the fixture's shape. */
const isCodexRateLimitsEvent = (value: unknown): value is CodexRateLimitsEvent =>
	isJsonObject(value) && "type" in value && value.type === "codex.rate_limits" && "rate_limits" in value && isJsonObject(value.rate_limits);

const rateLimitsEventTemplate = ((): CodexRateLimitsEvent => {
	assert.ok(isJsonObject(codexRateLimitsFixture) && "event" in codexRateLimitsFixture && isCodexRateLimitsEvent(codexRateLimitsFixture.event));

	return codexRateLimitsFixture.event;
})();

/** One Codex window, as the rate_limits event writes it: how much is used, the window's length in minutes and when it resets (epoch seconds). A field set to a wrong-typed value stands in for a malformed window. */
type CodexRateLimitWindow = { used_percent: JsonValue; window_minutes?: JsonValue; reset_at?: JsonValue };

/** A Codex rate_limits event of the fixture's shape, with the given primary and secondary windows (null for a window the event does not carry) and only the limit fields named in limitFields (none by default: the client's default codex limit). */
const codexRateLimitsEvent = (
	primary: CodexRateLimitWindow | null,
	secondary: CodexRateLimitWindow | null,
	limitFields: Partial<Pick<CodexRateLimitsEvent, "metered_limit_name" | "limit_name">> = {},
): JsonValue => {
	const event = structuredClone(rateLimitsEventTemplate);

	event.rate_limits = { primary, secondary };
	delete event.metered_limit_name;
	delete event.limit_name;
	Object.assign(event, limitFields);

	return event;
};

/** The local HH:MM a guessed reset time is worded with, for the instant a mark holds. */
const localTimeOf = (iso: string): string => resetsHHMM(Date.parse(iso));

test("a Codex refusal event with a reset time holds the login back until exactly that time, in today's wording (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const resetsAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);
	const windowResetAt = resetsAt + 3600;

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: resetsAt, plan_type: "plus-secret-plan" },
				{
					"x-codex-primary-used-percent": "100.0",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": windowResetAt,
					"x-codex-rate-limit-reached-type": "rate_limit_reached",
				},
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const expected = new Date(resetsAt * 1000).toISOString();
		assert.equal(run.marks[limit.account]?.resetsAt, expected);
		assert.equal(run.marks[limit.account]?.resetSource, "given");
		assert.equal(run.marks[limit.account]?.reason, "window");
		assert.match(run.stderr, new RegExp(`chains: ${limit.account} is used up until ${expected.replaceAll(".", String.raw`\.`)}`));
		const recorded = run.session.filter((entry) => entry.type === "custom_message");
		assert.equal(recorded.length, 1);
		assert.match(recorded[0].content ?? "", new RegExp(`the account ${limit.account} is used up until ${expected.replaceAll(".", String.raw`\.`)}` + String.raw`\. Carry on with the work`));
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].resetsAt, expected);
		assert.equal(marks[0].reason, "window");
		assert.equal(marks[0].resetSource, "given");
		assert.equal(marks[0].rawReason, "rate_limit_reached");
		assert.doesNotMatch(readFileSync(routingPath(workspace), "utf8"), /plus-secret-plan/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex refusal event with no reset time but full windows holds the login back until the latest full window's reset (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const fiveHourResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);
	const weeklyResetAt = fiveHourResetAt + 3 * 3600;

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: undefined },
				{
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": fiveHourResetAt,
					"x-codex-secondary-used-percent": "100",
					"x-codex-secondary-window-minutes": 10_080,
					"x-codex-secondary-reset-at": weeklyResetAt,
				},
			),
		},
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const expected = new Date(weeklyResetAt * 1000).toISOString();
	assert.equal(run.marks[limit.account]?.resetsAt, expected);
	assert.equal(run.marks[limit.account]?.resetSource, "given");
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} is used up until ${expected.replaceAll(".", String.raw`\.`)}`));
});

test("Codex response headers reporting full windows hold the login back until the latest full window's reset (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const fiveHourResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);
	const weeklyResetAt = fiveHourResetAt + 3 * 3600;

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		headers: {
			[`${limit.account}/${limit.model}`]: {
				headers: {
					// The later reset sits in the primary slot and the earlier in the secondary:
					// the latest full window wins, by its time and not by its position.
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": "300",
					"x-codex-primary-reset-at": String(weeklyResetAt),
					"x-codex-secondary-used-percent": "100",
					"x-codex-secondary-window-minutes": "10080",
					"x-codex-secondary-reset-at": String(fiveHourResetAt),
				},
			},
		},
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const expected = new Date(weeklyResetAt * 1000).toISOString();
	assert.equal(run.marks[limit.account]?.resetsAt, expected);
	assert.equal(run.marks[limit.account]?.resetSource, "given");
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} is used up until ${expected.replaceAll(".", String.raw`\.`)}`));
});

test("the error text \"You have hit your ChatGPT usage limit (plus plan). Try again in ~29 min.\" holds the login back for 29 minutes as a given time (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: "You have hit your ChatGPT usage limit (plus plan). Try again in ~29 min." },
	});

	const after = Date.now();

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
	assert.ok(marked >= before + 29 * 60_000 && marked <= after + 29 * 60_000, `the mark is ${marked - before} ms after the run started, not about 29 minutes`);
	assert.equal(run.marks[limit.account]?.resetSource, "given");
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} is used up until ${String(run.marks[limit.account]?.resetsAt).replaceAll(".", String.raw`\.`)}`));
});

test("a Codex refusal with no time at all is tried again after 20 minutes, and the guess is called one (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	const after = Date.now();

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
	assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
	assert.equal(run.marks[limit.account]?.resetSource, "guessed");
	assert.equal(run.accounts[limit.account], run.marks[limit.account]?.resetsAt);
	const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} refused the request and gave no reset time\\. Trying it again at about ${about}\\. Continuing on chain/work`));
	const recorded = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(recorded.length, 1);
	assert.match(recorded[0].content ?? "", new RegExp(`${limit.account} refused the request and gave no reset time\\. Trying it again at about ${about}\\. Carry on with the work; the session continues`));
});

test("a bare GoUsageLimitError with no time at all is tried again after 20 minutes, and the guess is called one (pi-chains-okq.28.1)", () => {
	const limit = limitFor("opencode-go GoUsageLimitError");
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	const after = Date.now();

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
	assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
	assert.equal(run.marks[limit.account]?.resetSource, "guessed");
	const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
	assert.match(run.stderr, new RegExp(`chains: ${limit.account} refused the request and gave no reset time\\. Trying it again at about ${about}\\. Continuing on chain/work`));
});

test("when every login is held back by a guessed time, the used-up line still begins chain/<role> is used up and calls the time a guess (pi-chains-okq.28.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		failures: { "codex-a/terra": limitFor("codex-a").message },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { expectFailure: true });

		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.notEqual(run.status, 0);
		const about = localTimeOf(run.marks["codex-a"]?.resetsAt ?? "");
		assert.match(run.stderr, new RegExp(`chain/work is used up: codex-a refused the request and gave no reset time\\. Trying it again at about ${about}`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an unknown Codex reason name is treated as a full window, and the mark_set line carries it without the whole event (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: undefined, plan_type: "plus-secret-plan" },
				{
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": windowResetAt,
					"x-codex-rate-limit-reached-type": "some_future_reason",
				},
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const expected = new Date(windowResetAt * 1000).toISOString();
		assert.equal(run.marks[limit.account]?.resetsAt, expected);
		assert.equal(run.marks[limit.account]?.reason, "window");
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "window");
		assert.equal(marks[0].resetSource, "given");
		assert.equal(marks[0].rawReason, "some_future_reason");
		assert.equal(marks[0].resetsAt, expected);
		const logText = readFileSync(routingPath(workspace), "utf8");
		assert.doesNotMatch(logText, /plus-secret-plan/);
		assert.doesNotMatch(logText, /resets_in_seconds/);
		assert.doesNotMatch(logText, /"event":\{"type":"error"\}/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a mark written without the new fields still holds its login back, in today's wording (pi-chains-okq.28.1)", () => {
	const resetsAt = inAnHour();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		accounts: { "codex-a": { resetsAt, triedAt: new Date().toISOString() } },
		expectFailure: true,
	});

	assert.deepEqual(run.requests, []);
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, new RegExp(`chain/work is used up: codex-a resets at ${resetsAt.replaceAll(".", String.raw`\.`)}`));
});

test("two sessions in one process never use each other's refusal (pi-chains-okq.28.1)", () => {
	const resetA = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);
	const resetB = resetA + 3600;

	// Both sessions run on the same login and model, so only the session part of a
	// pending refusal's key keeps their refusals apart: the first request the provider
	// sees (the first session's, signalled before the second prompts) carries resetA,
	// the second (the second session's) resetB.
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
			scout: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
		},
		streamEvents: {
			"codex-a/terra": [codexRefusalEvent({ resets_at: resetA }, {}), codexRefusalEvent({ resets_at: resetB }, {})],
		},
		// Each session's refusal is held in flight by the provider for 2.5 seconds after
		// its stream event, so both refusals — same login, same model, different
		// sessions — are pending in this one process at the same time. A pending slot
		// without the session in its key would hand the first session the second's
		// reset time here. The login and model parts of the key are the shared design's;
		// within one session a held refusal is consumed, replaced or cleared per
		// request (see the carry-over tests below), so no second login's refusal is
		// ever held beside it in one session to be told apart.
		streamEventDelaysByModel: { "codex-a/terra": 2500 },
	});

	try {
		const run = runTwoSessionsIn(workspace);

		// The interleaving itself: the first session's codex-a request arrives first,
		// the second session's codex-a request arrives while the first is still held
		// in flight, and each session then continues on test/beta in settle order.
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);
		// Both sessions marked the same login in turn: the first settle wrote resetA,
		// the second resetB — in that order in the routing log, whichever wrote last
		// stands in the shared file.
		const markSets = readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a");
		assert.deepEqual(markSets.map((line) => line.resetsAt), [new Date(resetA * 1000).toISOString(), new Date(resetB * 1000).toISOString()]);
		assert.equal(run.marks["codex-a"]?.resetsAt, new Date(resetB * 1000).toISOString());
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex refusal out of credits names the credits, holds the login back 20 minutes as a guess, and moves on (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: Math.floor((Date.now() + 2 * HOUR_MS) / 1000) },
				{ "x-codex-rate-limit-reached-type": "workspace_member_credits_depleted" },
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const after = Date.now();

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.equal(run.marks[limit.account]?.resetSource, "guessed");
		assert.equal(run.marks[limit.account]?.reason, "credits");
		const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
		assert.match(run.stderr, new RegExp(`chains: ${limit.account}: the workspace is out of credits\\. Trying it again at about ${about}\\. Continuing on chain/work`));
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "credits");
		assert.equal(marks[0].rawReason, "workspace_member_credits_depleted");
		assert.equal(marks[0].resetSource, "guessed");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex refusal at its spending cap names the cap, holds the login back 20 minutes as a guess, and moves on (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: Math.floor((Date.now() + 2 * HOUR_MS) / 1000) },
				{ "x-codex-rate-limit-reached-type": "workspace_owner_usage_limit_reached" },
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const after = Date.now();

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.equal(run.marks[limit.account]?.resetSource, "guessed");
		assert.equal(run.marks[limit.account]?.reason, "spending_cap");
		const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
		assert.match(run.stderr, new RegExp(`chains: ${limit.account}: the workspace is at its spending cap\\. Trying it again at about ${about}\\. Continuing on chain/work`));
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "spending_cap");
		assert.equal(marks[0].rawReason, "workspace_owner_usage_limit_reached");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi's own \"Try again in ~0 min.\" wording is not a time in the future, so the login takes the 20-minute guess (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: "You have hit your ChatGPT usage limit (plus plan). Try again in ~0 min." },
	});

	const after = Date.now();

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
	assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
	assert.equal(run.marks[limit.account]?.resetSource, "guessed");
});

test("a refusal event whose resets_at is already past falls through to the full window's reset (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: Math.floor((Date.now() - 5000) / 1000), resets_in_seconds: 0 },
				{
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": windowResetAt,
				},
			),
		},
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	assert.equal(run.marks[limit.account]?.resetsAt, new Date(windowResetAt * 1000).toISOString());
	assert.equal(run.marks[limit.account]?.resetSource, "given");
});

test("a full window in a refusal event that names no reset time does not invent one: the login takes the 20-minute guess (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: undefined },
				{
					"x-codex-primary-used-percent": "100.0",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": undefined,
					"x-codex-secondary-used-percent": "53",
					"x-codex-secondary-window-minutes": 10_080,
					"x-codex-secondary-reset-at": Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000),
				},
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const after = Date.now();

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.equal(run.marks[limit.account]?.resetSource, "guessed");
		const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
		assert.match(run.stderr, new RegExp(`chains: ${limit.account} refused the request and gave no reset time\\. Trying it again at about ${about}`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("HTTP headers reporting a full weekly window with no reset-at do not invent a week's hold: the login takes the 20-minute guess (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		headers: {
			[`${limit.account}/${limit.model}`]: {
				headers: {
					"x-codex-primary-used-percent": "53",
					"x-codex-primary-window-minutes": "300",
					"x-codex-primary-reset-at": String(Math.floor((Date.now() + 2 * HOUR_MS) / 1000)),
					"x-codex-secondary-used-percent": "100",
					"x-codex-secondary-window-minutes": "10080",
				},
			},
		},
	});

	const after = Date.now();

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
	assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
	assert.equal(run.marks[limit.account]?.resetSource, "guessed");
});

test("an unknown reason name in the refusal event's body reaches the mark_set line (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const resetsAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: resetsAt, code: "some_future_code", type: undefined },
				{ "x-codex-rate-limit-reached-type": undefined },
			),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		assert.equal(run.marks[limit.account]?.resetsAt, new Date(resetsAt * 1000).toISOString());
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "window");
		assert.equal(marks[0].rawReason, "some_future_code");
		assert.equal(marks[0].resetSource, "given");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the plain published refusal shape, with only error.type naming the reason, reaches the mark_set line (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const resetsAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent({ resets_at: resetsAt }, { "x-codex-rate-limit-reached-type": undefined }),
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "window");
		assert.equal(marks[0].rawReason, "usage_limit_reached");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a failed-response refusal event with no headers keeps the windows its HTTP headers reported (pi-chains-okq.28.1)", () => {
	const limit = limitFor("codex-a");
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		headers: {
			[`${limit.account}/${limit.model}`]: {
				headers: {
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": "300",
					"x-codex-primary-reset-at": String(windowResetAt),
				},
			},
		},
		streamEvents: {
			[`${limit.account}/${limit.model}`]: {
				type: "response.failed",
				response: { error: { code: "usage_limit_reached", message: "The usage limit has been reached" } },
			},
		},
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	assert.equal(run.marks[limit.account]?.resetsAt, new Date(windowResetAt * 1000).toISOString());
	assert.equal(run.marks[limit.account]?.resetSource, "given");
});

test("a hand-picked refusal left pending does not describe a later failure on the same login (pi-chains-okq.28.1)", async () => {
	const resets72h = Math.floor((Date.now() + 72 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, times: 1 } },
		streamEvents: { "codex-a/terra": [codexRefusalEvent({ resets_at: resets72h }, {})] },
	});

	let thirdBefore = 0;
	let thirdAfter = 0;

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "codex-a", modelId: "terra" } },
			// Request 1, hand-picked: refused with a reset 72 hours out. No Chain settle
			// consumes it, because no Chain marked anything.
			{ prompt: "say hello" },
			// Request 2, hand-picked again: answers. Nothing from request 1 may survive it.
			{
				prompt: "say hello",
				after: () => {
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({ "codex-a/terra": { message: "You have hit your ChatGPT usage limit (plus plan). Try again in ~29 min.", after: 2 } }));
					thirdBefore = Date.now();
				},
			},
			{ setModel: { provider: "chain", modelId: "work" } },
			// Request 3, on the Chain: refused with a text naming 29 minutes and no event.
			{ prompt: "say hello", after: () => { thirdAfter = Date.now(); } },
		]);

		assertReached(run, [
			["codex-a", "terra", null],
			["codex-a", "terra", null],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
		]);
		const marked = Date.parse(run.marks["codex-a"]?.resetsAt ?? "");
		assert.ok(marked >= thirdBefore + 29 * 60_000 && marked <= thirdAfter + 29 * 60_000, `the mark is ${marked - thirdBefore} ms after request 3 began, not about 29 minutes (a stale 72-hour refusal would read about 72 hours)`);
		assert.equal(run.marks["codex-a"]?.resetSource, "given");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stale credits reason left pending does not mark a later ordinary failure used up (pi-chains-okq.28.1)", async () => {
	const windowResetAt = String(Math.floor((Date.now() + 2 * HOUR_MS) / 1000));

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, times: 1 } },
		// The third request's ordinary error is one pi would otherwise retry twice on
		// the same seat before the Chain settles it; one attempt is the behaviour judged here.
		settings: { retry: { enabled: false } },
		headers: {
			// Request 1's headers name a workspace out of credits; request 2 answers at
			// 10 percent; request 3's headers name nothing.
			"codex-a/terra": [
				{ headers: { "x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted", "x-codex-primary-used-percent": "100", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": windowResetAt } },
				{ headers: { "x-codex-primary-used-percent": "10", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": windowResetAt } },
				{ headers: {} },
			],
		},
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "codex-a", modelId: "terra" } },
			{ prompt: "say hello" },
			{
				prompt: "say hello",
				after: () => {
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({ "codex-a/terra": { message: "Codex server error: overloaded", after: 2 } }));
				},
			},
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say hello" },
		]);

		assertReached(run, [
			["codex-a", "terra", null],
			["codex-a", "terra", null],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
		]);
		assert.equal(run.marks["codex-a"], undefined, "an ordinary failure was marked used up from a stale credits reason");
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a").length, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a login that reports no HTTP response, a 72-hour refusal left pending does not reach a later refusal answered between them (pi-chains-okq.28.4)", async () => {
	const resets72h = Math.floor((Date.now() + 72 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, times: 1 } },
		streamEvents: { "codex-a/terra": [codexRefusalEvent({ resets_at: resets72h }, {})] },
		// The login never reports a response, so no response event can overwrite the held
		// refusal: only its clearings (the answering turn's, and the next turn's start) keep
		// the first request's refusal from describing the third request's mark.
		silentLogins: ["codex-a"],
	});

	let thirdBefore = 0;
	let thirdAfter = 0;

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "codex-a", modelId: "terra" } },
			// Request 1, hand-picked: refused with a reset 72 hours out. No Chain settle
			// consumes it, because no Chain marked anything.
			{ prompt: "say hello" },
			// Request 2, hand-picked again: answers. Nothing from request 1 may survive it.
			{
				prompt: "say hello",
				after: () => {
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({ "codex-a/terra": { message: "You have hit your ChatGPT usage limit (plus plan). Try again in ~29 min.", after: 2 } }));
					thirdBefore = Date.now();
				},
			},
			{ setModel: { provider: "chain", modelId: "work" } },
			// Request 3, on the Chain: refused with a text naming 29 minutes and no event.
			{ prompt: "say hello", after: () => { thirdAfter = Date.now(); } },
		]);

		assertReached(run, [
			["codex-a", "terra", null],
			["codex-a", "terra", null],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
		]);
		const marked = Date.parse(run.marks["codex-a"]?.resetsAt ?? "");
		assert.ok(marked >= thirdBefore + 29 * 60_000 && marked <= thirdAfter + 29 * 60_000, `the mark is ${marked - thirdBefore} ms after request 3 began, not about 29 minutes (a stale 72-hour refusal would read about 72 hours)`);
		assert.equal(run.marks["codex-a"]?.resetSource, "given");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a login that reports no HTTP response, a 72-hour refusal left pending does not reach a later refusal with no answer between them (pi-chains-okq.28.4)", async () => {
	const resets72h = Math.floor((Date.now() + 72 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, times: 1 } },
		streamEvents: { "codex-a/terra": [codexRefusalEvent({ resets_at: resets72h }, {})] },
		// Silent, as above: no response event overwrites the held refusal, and no answer
		// intervenes, so only the clearing at the start of the later turn keeps the first
		// request's 72-hour refusal out of the second request's mark.
		silentLogins: ["codex-a"],
	});

	let secondBefore = 0;
	let secondAfter = 0;

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "codex-a", modelId: "terra" } },
			{
				prompt: "say hello",
				after: () => {
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({ "codex-a/terra": { message: "You have hit your ChatGPT usage limit (plus plan). Try again in ~29 min.", after: 1 } }));
					secondBefore = Date.now();
				},
			},
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say hello", after: () => { secondAfter = Date.now(); } },
		]);

		assertReached(run, [
			["codex-a", "terra", null],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
		]);
		const marked = Date.parse(run.marks["codex-a"]?.resetsAt ?? "");
		assert.ok(marked >= secondBefore + 29 * 60_000 && marked <= secondAfter + 29 * 60_000, `the mark is ${marked - secondBefore} ms after request 2 began, not about 29 minutes (a stale 72-hour refusal would read about 72 hours)`);
		assert.equal(run.marks["codex-a"]?.resetSource, "given");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a login that reports no HTTP response and is the Chain's only login, a workspace out of credits stops the pane and the timed resume carries it on by itself twenty minutes later (pi-chains-okq.28.4)", async () => {
	const before = Date.now();
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		// Refused once, so the resume's request at the guessed time answers.
		failures: { "codex-a/terra": { message: limitFor("codex-a").message, times: 1 } },
		streamEvents: {
			"codex-a/terra": codexRefusalEvent(
				{ resets_at: windowResetAt },
				{
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": windowResetAt,
					"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
				},
			),
		},
		silentLogins: ["codex-a"],
	});

	try {
		// The clock-forward preload stands in for the twenty minutes: when the resume
		// timer is armed, pi's clock jumps to its time and the timer fires, so the
		// session carries on by itself here instead of in real time.
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitForSettled: 2, timeoutMs: 20_000 }, { waitMs: 500 }], { clockForward: true });
		const after = Date.now();

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
		]);
		const lines = readRoutingLog(workspace);
		const marks = lines.filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1, JSON.stringify(lines));
		assert.equal(marks[0].reason, "credits");
		assert.equal(marks[0].rawReason, "workspace_owner_credits_depleted");
		assert.equal(marks[0].resetSource, "guessed");
		// The credits refusal takes the twenty-minute guess, not the refusal's own reset
		// time or its full window's, both two hours out.
		const marked = Date.parse(marks[0].resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		const about = localTimeOf(marks[0].resetsAt ?? "");
		assert.match(JSON.stringify(run.session), new RegExp(`chain/work is used up: codex-a: the workspace is out of credits\\. Trying it again at about ${about}`));
		// The timed resume was armed for the guessed time, fired with nothing typed, and
		// its request was answered on the same login, clearing the mark.
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		assert.equal(timerSets.length, 1, JSON.stringify(lines));
		assert.equal(timerSets[0].resetsAt, marks[0].resetsAt);
		assert.equal(timerSets[0].to?.account, "codex-a");
		const fired = lines.filter((line) => line.event === "resume_fired");
		assert.equal(fired.length, 1, JSON.stringify(lines));
		assert.equal(fired[0].to?.account, "codex-a");
		assert.ok(JSON.stringify(run.session).includes("Usage is back on codex-a; carrying on"), JSON.stringify(run.session));
		assert.equal(run.marks["codex-a"], undefined, "the answering resume request left the mark standing");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a login that reports no HTTP response, a workspace at its spending cap is named as the cap (pi-chains-okq.28.4)", () => {
	const limit = limitFor("codex-a");
	const before = Date.now();
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		streamEvents: {
			[`${limit.account}/${limit.model}`]: codexRefusalEvent(
				{ resets_at: windowResetAt },
				{
					"x-codex-primary-used-percent": "100",
					"x-codex-primary-window-minutes": 300,
					"x-codex-primary-reset-at": windowResetAt,
					"x-codex-rate-limit-reached-type": "workspace_member_usage_limit_reached",
				},
			),
		},
		silentLogins: ["codex-a"],
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const after = Date.now();

		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marked = Date.parse(run.marks[limit.account]?.resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.equal(run.marks[limit.account]?.resetSource, "guessed");
		assert.equal(run.marks[limit.account]?.reason, "spending_cap");
		const about = localTimeOf(run.marks[limit.account]?.resetsAt ?? "");
		assert.match(run.stderr, new RegExp(`chains: ${limit.account}: the workspace is at its spending cap\\. Trying it again at about ${about}\\. Continuing on chain/work`));
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.equal(marks[0].reason, "spending_cap");
		assert.equal(marks[0].rawReason, "workspace_member_usage_limit_reached");
		assert.equal(marks[0].resetSource, "guessed");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a credits refusal whose full five-hour window resets later is tried again at the guessed time, and leaves for the planned account once its answer clears the mark (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const before = Date.now();
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		streamEvents: {
			"codex-a/terra": [
				codexRefusalEvent(
					{ resets_at: windowResetAt },
					{
						"x-codex-primary-used-percent": "100",
						"x-codex-primary-window-minutes": 300,
						"x-codex-primary-reset-at": windowResetAt,
						"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
					},
				),
				// The refused login's answering try reports its five-hour window still past the move threshold.
				codexRateLimitsEvent({ used_percent: 100, window_minutes: 300, reset_at: windowResetAt }, null),
			],
		},
	});

	let plannedBeforeRetry: Record<string, PlannedMark> | undefined;

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			// Still inside the twenty minutes: the second login answers.
			{
				prompt: "say again",
				after: () => {
					plannedBeforeRetry = readPlannedMarks(accountsPath(workspace));
					expireMarkInSharedFile(workspace, "codex-a");
				},
			},
			// The guessed time has passed, though the mark still stands in the file: the refused login is tried.
			{ prompt: "say once more" },
			// Its answer cleared the used-up mark, so the planned mark now holds it back as before.
			{ prompt: "say goodbye" },
		]);

		const after = Date.now();

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
		]);

		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a");
		assert.equal(marks.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(marks[0].reason, "credits");
		assert.equal(marks[0].rawReason, "workspace_owner_credits_depleted");
		assert.equal(marks[0].resetSource, "guessed");
		const marked = Date.parse(marks[0].resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.deepEqual(plannedBeforeRetry, { "codex-a": { resetsAt: new Date(windowResetAt * 1000).toISOString(), utilization: 100 } });
		assert.deepEqual(run.plannedMarks, { "codex-a": { resetsAt: new Date(windowResetAt * 1000).toISOString(), utilization: 100 } });
		assert.equal(run.marks["codex-a"], undefined);
		const plannedMoves = readRoutingLog(workspace).filter((line) => line.event === "planned_move");
		assert.equal(plannedMoves.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(plannedMoves[0].from?.account, "codex-a");
		assert.equal(plannedMoves[0].to?.account, "test");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a credits refusal over HTTP whose full five-hour window resets later is tried again at the guessed time (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const before = Date.now();
	const windowResetAt = String(Math.floor((Date.now() + 2 * HOUR_MS) / 1000));

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		headers: {
			"codex-a/terra": [
				{
					headers: {
						"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
						"x-codex-primary-used-percent": "100",
						"x-codex-primary-window-minutes": "300",
						"x-codex-primary-reset-at": windowResetAt,
					},
				},
				{ headers: { "x-codex-primary-used-percent": "10", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": windowResetAt } },
			],
		},
	});

	let plannedBeforeRetry: Record<string, PlannedMark> | undefined;

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{
				prompt: "say again",
				after: () => {
					plannedBeforeRetry = readPlannedMarks(accountsPath(workspace));
					expireMarkInSharedFile(workspace, "codex-a");
				},
			},
			{ prompt: "say once more" },
		]);

		const after = Date.now();

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
		]);

		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a");
		assert.equal(marks.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(marks[0].reason, "credits");
		assert.equal(marks[0].resetSource, "guessed");
		const marked = Date.parse(marks[0].resetsAt ?? "");
		assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
		assert.deepEqual(plannedBeforeRetry, { "codex-a": { resetsAt: new Date(Number(windowResetAt) * 1000).toISOString(), utilization: 100 } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a refusal that gives its own reset time is tried again at that time, though its full five-hour window resets later (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const givenResetAt = Math.floor((Date.now() + 20 * 60_000) / 1000);
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		streamEvents: {
			"codex-a/terra": [
				codexRefusalEvent(
					{ resets_at: givenResetAt },
					{
						"x-codex-primary-used-percent": "100",
						"x-codex-primary-window-minutes": 300,
						"x-codex-primary-reset-at": windowResetAt,
						"x-codex-rate-limit-reached-type": "rate_limit_reached",
					},
				),
			],
		},
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ prompt: "say again", after: () => expireMarkInSharedFile(workspace, "codex-a") },
			{ prompt: "say once more" },
		]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a");
		assert.equal(marks.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(marks[0].resetsAt, new Date(givenResetAt * 1000).toISOString());
		assert.equal(marks[0].resetSource, "given");
		assert.equal(marks[0].reason, "window");
		assert.deepEqual(run.plannedMarks, { "codex-a": { resetsAt: new Date(windowResetAt * 1000).toISOString(), utilization: 100 } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a credits refusal is tried again at the guessed time when the usage reader's saved numbers report its five-hour window as full (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const windowResetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		// The refusal itself reports no window: the usage reader's saved numbers are the ones that later report the login's five-hour window as full.
		streamEvents: {
			"codex-a/terra": [
				codexRefusalEvent(
					{ resets_at: undefined },
					{
						"x-codex-primary-used-percent": undefined,
						"x-codex-primary-window-minutes": undefined,
						"x-codex-primary-reset-at": undefined,
						"x-codex-secondary-used-percent": undefined,
						"x-codex-secondary-window-minutes": undefined,
						"x-codex-secondary-reset-at": undefined,
						"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
					},
				),
			],
		},
		// Its five-hour window starts low here: the full reading arrives after the refusal below, as a later reader check would save it.
		readerUsage: readerUsageFile({
			"codex:codex-a": readerSavedLogin("codex", ["codex-a"], [readerWindow("five_hour", 10, Date.parse(windowResetsAt))]),
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => {
					writeReaderUsage(workspace, readerUsageFile({
						"codex:codex-a": readerSavedLogin("codex", ["codex-a"], [readerWindow("five_hour", 100, Date.parse(windowResetsAt))]),
					}));
				},
			},
			{ prompt: "say again", after: () => expireMarkInSharedFile(workspace, "codex-a") },
			{ prompt: "say once more" },
		]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set" && line.from?.account === "codex-a");
		assert.equal(marks.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(marks[0].reason, "credits");
		assert.equal(marks[0].resetSource, "guessed");
		assert.deepEqual(run.plannedMarks, { "codex-a": { resetsAt: windowResetsAt, utilization: 100 } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a refused login whose time has come is still tried when another login is marked used up first (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const windowResetAt = Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
				// A third login that can answer, so the planned mark alone would send the last prompt there:
				// only the refused login's mark surviving the second login's marking brings it back first.
				{ model: "codex-b/sol", thinking: "max" },
			],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		streamEvents: {
			"codex-a/terra": [
				codexRefusalEvent(
					{ resets_at: windowResetAt },
					{
						"x-codex-primary-used-percent": "100",
						"x-codex-primary-window-minutes": 300,
						"x-codex-primary-reset-at": windowResetAt,
						"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
					},
				),
			],
		},
	});

	let plannedBeforeRetry: Record<string, PlannedMark> | undefined;

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{
				prompt: "say again",
				after: () => {
					// The guessed time passes, then the second login is refused on its own and marked used up:
					// that marking happens before the refused login is tried again.
					plannedBeforeRetry = readPlannedMarks(accountsPath(workspace));
					expireMarkInSharedFile(workspace, "codex-a");
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({
						"codex-a/terra": { message: limit.message, times: 1 },
						"test/beta": { message: limit.message, after: 2, times: 1 },
					}));
				},
			},
			{ setModel: { provider: "chain", modelId: "scout" } },
			{ prompt: "say hello" },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.deepEqual(marks.map((line) => line.from?.account), ["codex-a", "test"], JSON.stringify(marks));
		assert.deepEqual(plannedBeforeRetry, { "codex-a": { resetsAt: new Date(windowResetAt * 1000).toISOString(), utilization: 100 } });
		assert.equal(run.marks["codex-a"], undefined);
		assert.ok(run.marks.test !== undefined, "the second login's mark was not left standing");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a refused login whose time has come is still tried when another login is marked first and a full reader reading arrives afterwards (pi-chains-okq.28.5)", async () => {
	const limit = limitFor("codex-a");
	const windowResetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
				{ model: "codex-b/sol", thinking: "max" },
			],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
		failures: { "codex-a/terra": { message: limit.message, times: 1 } },
		// The refusal reports no window and the reader's saved numbers start low, so no planned mark stands when its time passes.
		streamEvents: {
			"codex-a/terra": [
				codexRefusalEvent(
					{ resets_at: undefined },
					{
						"x-codex-primary-used-percent": undefined,
						"x-codex-primary-window-minutes": undefined,
						"x-codex-primary-reset-at": undefined,
						"x-codex-secondary-used-percent": undefined,
						"x-codex-secondary-window-minutes": undefined,
						"x-codex-secondary-reset-at": undefined,
						"x-codex-rate-limit-reached-type": "workspace_owner_credits_depleted",
					},
				),
			],
		},
		readerUsage: readerUsageFile({
			"codex:codex-a": readerSavedLogin("codex", ["codex-a"], [readerWindow("five_hour", 10, Date.parse(windowResetsAt))]),
		}),
	});

	let plannedBeforeRetry: Record<string, PlannedMark> | undefined;

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{
				prompt: "say again",
				after: () => {
					plannedBeforeRetry = readPlannedMarks(accountsPath(workspace));
					expireMarkInSharedFile(workspace, "codex-a");
					writeFileSync(join(workspace.dir, "failures.json"), JSON.stringify({
						"codex-a/terra": { message: limit.message, times: 1 },
						"test/beta": { message: limit.message, after: 2, times: 1 },
					}));
				},
			},
			{ setModel: { provider: "chain", modelId: "scout" } },
			{
				prompt: "say hello",
				after: () => {
					// Only now do the reader's saved numbers report the refused login's five-hour
					// window as full: its planned mark is written after the second login's
					// marking, not before it.
					writeReaderUsage(workspace, readerUsageFile({
						"codex:codex-a": readerSavedLogin("codex", ["codex-a"], [readerWindow("five_hour", 100, Date.parse(windowResetsAt))]),
					}));
				},
			},
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["test", "beta", "max"],
			["codex-a", "terra", "high"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.deepEqual(marks.map((line) => line.from?.account), ["codex-a", "test"], JSON.stringify(marks));
		assert.deepEqual(plannedBeforeRetry, {});
		assert.deepEqual(run.plannedMarks, { "codex-a": { resetsAt: windowResetsAt, utilization: 100 } });
		assert.equal(run.marks["codex-a"], undefined);
		assert.ok(run.marks.test !== undefined, "the second login's mark was not left standing");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Token Harbor allowance reset_at already past takes the 20-minute guess (pi-chains-okq.28.1)", () => {
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("muse-ember-1.1", ["tokenharbor", "opencode-go"])] }),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true, reset_at: new Date(Date.now() - 5000).toISOString() }),
	});

	const after = Date.now();

	assertReached(run, [
		["tokenharbor", "muse-ember-1.1", "high"],
		["opencode-go", "muse-ember-1.1", "high"],
	]);
	const marked = Date.parse(run.marks.tokenharbor?.resetsAt ?? "");
	assert.ok(marked >= before + 20 * 60_000 && marked <= after + 20 * 60_000, `the mark is ${marked - before} ms after the run started, not about 20 minutes`);
	assert.equal(run.marks.tokenharbor?.resetSource, "guessed");
});

const relativeResets: Array<[string, number]> = [
	["OpenCode Go usage limit reached (weekly, resets in 1d 4h) Upgrade or wait.", 28 * 60],
	["OpenCode Go usage limit reached (monthly, resets in 16h 9m) Upgrade or wait.", 16 * 60 + 9],
	["OpenCode Go usage limit reached (rolling, resets in 45m)", 45],
	["OpenCode Go usage limit reached (rolling, resets in 30s)", 0.5],
];

for (const [message, minutes] of relativeResets) {
	test(`a usage-limit message saying "${message}" marks the account used up for that length (pi-chains-okq.12.1)`, () => {
		const limit = limitFor("opencode-go GoUsageLimitError");

		const run = runPi(["-p", "--model", "chain/work", "say hello"], {
			chainsFile: JSON.stringify({ work: chainFor(limit) }),
			failures: { [`${limit.account}/${limit.model}`]: message },
		});

		const away = (Date.parse(run.accounts[limit.account]) - Date.now()) / 60_000;
		assert.ok(Math.abs(away - minutes) < 2, `the mark is ${away.toFixed(2)} minutes away, not about ${minutes}`);
	});
}

/** The Antigravity bridge's exact refusal when Gemini's weekly quota runs out (its src/quota-notice.ts), and the length it names in milliseconds. */
const ANTIGRAVITY_QUOTA_REFUSAL = "agy rate limit (ResourceExhausted): Antigravity quota exhausted; resets in 153h38m14s";
const ANTIGRAVITY_QUOTA_LENGTH_MS = ((153 * 60 + 38) * 60 + 14) * 1000;

const antigravityChain = (model: string) => [
	{ model: `antigravity/${model}`, thinking: "high" },
	{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
];

test("the Antigravity bridge's quota refusal marks the login used up until the reset it names, and the same request is answered by Muse Ember (pi-chains-okq.13.1)", () => {
	const before = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: antigravityChain("gemini-helium-xhigh") }),
		failures: { "antigravity/gemini-helium-xhigh": ANTIGRAVITY_QUOTA_REFUSAL },
		// pi does not know this wording as non-retryable, so the test turns its own retry off and
		// reads the one attempt the Chain falls from.
		settings: { retry: { enabled: false } },
	});

	const after = Date.now();

	assertReached(run, [
		["antigravity", "gemini-helium-xhigh", "high"],
		["opencode-go", "muse-ember-1.1", "high"],
	]);
	assert.match(run.stdout, /answered by muse-ember-1.1/);

	const marked = Date.parse(run.accounts.antigravity ?? "");
	assert.ok(Number.isFinite(marked), `the antigravity login carries no mark: ${JSON.stringify(run.accounts)}`);
	assert.ok(
		marked >= before + ANTIGRAVITY_QUOTA_LENGTH_MS && marked <= after + ANTIGRAVITY_QUOTA_LENGTH_MS,
		`the mark is ${marked - Date.now()} ms away, not 153h38m14s (${ANTIGRAVITY_QUOTA_LENGTH_MS} ms)`,
	);
});

test("after the Antigravity quota refusal, a Chain naming Gemini Helium at medium skips it too, since both models share the login's one limit (pi-chains-okq.13.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: antigravityChain("gemini-helium-xhigh") }),
		settings: { retry: { enabled: false } },
		failures: { "antigravity/gemini-helium-xhigh": ANTIGRAVITY_QUOTA_REFUSAL },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(first, [
			["antigravity", "gemini-helium-xhigh", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.ok(first.accounts.antigravity, `the antigravity login carries no mark: ${JSON.stringify(first.accounts)}`);

		// The second message must not be able to fall back on the same refusal: the mark alone
		// decides whether Gemini Helium at medium is tried.
		rmSync(join(workspace.dir, "failures.json"), { force: true });
		rewriteChainsFile(workspace, JSON.stringify({ work: antigravityChain("gemini-helium-medium") }));

		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say goodbye"]);

		assertReached(second, [["opencode-go", "muse-ember-1.1", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a bare RESOURCE_EXHAUSTED (code 429) from the Antigravity login stays an ordinary failure and marks nothing used up (pi-chains-okq.13.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: antigravityChain("gemini-helium-xhigh") }),
		failures: { "antigravity/gemini-helium-xhigh": "RESOURCE_EXHAUSTED (code 429)" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	// pi retries the ordinary failure on the same model, then the session moves to the next entry.
	assertReached(run, [
		["antigravity", "gemini-helium-xhigh", "high"],
		["antigravity", "gemini-helium-xhigh", "high"],
		["opencode-go", "muse-ember-1.1", "high"],
	]);
	assert.match(run.stdout, /answered by muse-ember-1.1/);
	assert.deepEqual(run.accounts, {});
});

/**
 * The Muse Code login the bridge pi-muse-subscription registers: one login, two models, one
 * account-wide allowance. Its name is not muse, since the API its models speak decides which
 * login is Muse Code.
 */
const MUSE_LOGIN = "meta-muse";

/**
 * Meta's refusal when the Muse Code plan's allowance runs out, as the bridge passes its text to
 * pi: the ISO reset time in the text when it names one, never the structured field.
 */
const museQuotaRefusal = (resetsAt?: number): string =>
	`Subscription quota exhausted.${resetsAt === undefined ? "" : ` Your usage window resets at ${new Date(resetsAt).toISOString()}.`}`;

/** A Chain whose first two entries are the Muse Code login's two models, then another login. */
const museChain = JSON.stringify({
	work: [
		{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" },
		{ model: `${MUSE_LOGIN}/muse-spark-1.3`, thinking: "high" },
		{ model: "test-a/alpha", thinking: "max" },
	],
});

test("a Muse Code quota refusal marks the login used up until the ISO time it names, holds back every model on it, and the next entry answers (pi-chains-okq.15.1)", () => {
	const resetsAt = Date.now() + 2 * HOUR_MS;

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: museChain,
		failures: { [`${MUSE_LOGIN}/muse-ember-1.1`]: museQuotaRefusal(resetsAt) },
		// pi does not know this wording as non-retryable, so the test turns its own retry off and
		// reads the one attempt the Chain falls from.
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		[MUSE_LOGIN, "muse-ember-1.1", "high"],
		["test-a", "alpha", "max"],
	]);
	assert.match(run.stdout, /answered by alpha/);
	assert.deepEqual(run.accounts, { [MUSE_LOGIN]: new Date(resetsAt).toISOString() });
});

test("a Muse Code quota refusal that names no reset time marks the login used up for the twenty-minute fallback (pi-chains-okq.15.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: museChain,
		failures: { [`${MUSE_LOGIN}/muse-ember-1.1`]: museQuotaRefusal() },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		[MUSE_LOGIN, "muse-ember-1.1", "high"],
		["test-a", "alpha", "max"],
	]);
	assertReset(run.accounts[MUSE_LOGIN], { kind: "minutes", minutes: 20 });
});

/** Refusals that are not usage limits: Muse Code's own rate limit, and the bridge's not-signed-in error. */
const museOrdinaryFailures: Array<[string, string]> = [
	["a plain rate-limit refusal", "Rate limit exceeded."],
	["the bridge's not-signed-in refusal", "Muse Code is not signed in. Run muse in a terminal and sign in with /login, then try again."],
];

for (const [name, message] of museOrdinaryFailures) {
	test(`a Muse Code refusal that is not a usage limit marks nothing used up and moves to the next entry: ${name} (pi-chains-okq.15.1)`, () => {
		const run = runPi(["-p", "--model", "chain/work", "say hello"], {
			chainsFile: museChain,
			failures: { [`${MUSE_LOGIN}/muse-ember-1.1`]: message },
			settings: { retry: { enabled: false } },
		});

		assertReached(run, [
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
			[MUSE_LOGIN, "muse-spark-1.3", "high"],
		]);
		assert.match(run.stdout, /answered by muse-spark-1.3/);
		assert.deepEqual(run.accounts, {});
	});
}

const OPENCODE_GO_CHAIN = [
	{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
	{ model: "opencode-go/deepseek-v4.1-flash", thinking: "high" },
	{ model: "opencode-go/subq-savant-1.4-free", thinking: "high" },
];

test("a GoUsageLimitError on OpenCode Go's paid models falls to its free model, which answers (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: OPENCODE_GO_CHAIN }),
		failures: { "opencode-go/muse-ember-1.1": "GoUsageLimitError" },
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["opencode-go", "muse-ember-1.1", "high"],
		["opencode-go", "subq-savant-1.4-free", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["opencode-go"]);
});

test("a FreeUsageLimitError holds back the free models, and with the paid ones held back too the Chain stops as used up (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: OPENCODE_GO_CHAIN }),
		accounts: { "opencode-go": inAnHour() },
		failures: { "opencode-go/subq-savant-1.4-free": "FreeUsageLimitError" },
		expectFailure: true,
	});

	assertReached(run, [["opencode-go", "subq-savant-1.4-free", "high"]]);
	assert.notEqual(run.status, 0);
	assert.deepEqual(Object.keys(run.accounts).sort(), ["opencode-go", "opencode-go:free"]);
	assert.match(run.stderr, /chain\/work is used up/);
});

test("a paid-limit mark leaves OpenCode Go's free models available on a new message (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: OPENCODE_GO_CHAIN }),
		accounts: { "opencode-go": inAnHour() },
	});

	assertReached(run, [["opencode-go", "subq-savant-1.4-free", "high"]]);
});

test("a free-limit mark leaves OpenCode Go's paid models available on a new message (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [...OPENCODE_GO_CHAIN].reverse() }),
		accounts: { "opencode-go:free": inAnHour() },
	});

	assertReached(run, [["opencode-go", "deepseek-v4.1-flash", "high"]]);
});

test("a planned mark from the paid limit's meter holds back only OpenCode Go's paid models (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: OPENCODE_GO_CHAIN }),
		plannedAccounts: { "opencode-go": { resetsAt: inAnHour(), utilization: 100 } },
	});

	assertReached(run, [["opencode-go", "subq-savant-1.4-free", "high"]]);
});

test("an OpenCode Go login under another name still keeps its free models when its paid limit runs out (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "zen-b/muse-ember-1.1", thinking: "high" },
				{ model: "zen-b/subq-savant-1.4-free", thinking: "high" },
			],
		}),
		failures: { "zen-b/muse-ember-1.1": "GoUsageLimitError" },
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["zen-b", "muse-ember-1.1", "high"],
		["zen-b", "subq-savant-1.4-free", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["zen-b"]);
});

test("a login named opencode-go-* that is not on OpenCode Go's base URL keeps one limit for all its models (pi-chains-okq.12.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "opencode-go-decoy/subq-savant-1.4-free", thinking: "high" }] }),
		failures: { "opencode-go-decoy/subq-savant-1.4-free": "FreeUsageLimitError" },
		expectFailure: true,
	});

	assert.deepEqual(Object.keys(run.accounts), ["opencode-go-decoy"]);
});

test("a FreeUsageLimitError on a login at OpenCode Go's older address holds back only its free models, and its paid model answers next (pi-chains-okq.30.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "zen-go-old/subq-savant-1.4-free", thinking: "high" },
				{ model: "zen-go-old/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "zen-go-old/subq-savant-1.4-free": "FreeUsageLimitError" },
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["zen-go-old", "subq-savant-1.4-free", "high"],
		["zen-go-old", "muse-ember-1.1", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["zen-go-old:free"]);
});

test("a GoUsageLimitError on a login at OpenCode Go's older address holds back only its paid models, and its free model answers next (pi-chains-okq.30.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "zen-go-old/muse-ember-1.1", thinking: "high" },
				{ model: "zen-go-old/subq-savant-1.4-free", thinking: "high" },
			],
		}),
		failures: { "zen-go-old/muse-ember-1.1": "GoUsageLimitError" },
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["zen-go-old", "muse-ember-1.1", "high"],
		["zen-go-old", "subq-savant-1.4-free", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["zen-go-old"]);
});

test("a FreeUsageLimitError on a login at OpenCode Go's older address with nothing after it holds back only its free models, and its paid model answers next (pi-chains-okq.30.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "zen-go-bare/subq-savant-1.4-free", thinking: "high" },
				{ model: "zen-go-bare/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "zen-go-bare/subq-savant-1.4-free": "FreeUsageLimitError" },
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["zen-go-bare", "subq-savant-1.4-free", "high"],
		["zen-go-bare", "muse-ember-1.1", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["zen-go-bare:free"]);
});

/** The refusal Token Harbor sent on 2026-12-20 when the Pass's weekly allowance was spent: it names no "usage limit" wording pi-chains could rely on, and its code, not its 402 status, is what tells it apart from an uncovered model. */
const TOKEN_HARBOR_PASS_REFUSAL =
	`402: {"message":"Your Pass allowance for this period is used up, and your account is set not to spend wallet balance beyond it. Turn on "Keep working after my pass allowance runs out" to continue at.","type":"invalid_request_error","code":"plan_allowance_exhausted"}`;

/** The refusal Token Harbor sends for a model the person's Pass does not include, measured 2026-12-19: the same 402 status as a spent Pass, with code model_not_in_plan. */
const TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL =
	`402: {"message":"'muse-ember-1.1' isn't included in your current subscription (Agent Pass). Your Pass itself is fine and nothing was charged.","type":"invalid_request_error","code":"model_not_in_plan"}`;

/** A future reset time for Token Harbor's two allowances, three days out. */
const tokenHarborResetAt = (): string => new Date(Date.now() + 3 * 24 * HOUR_MS).toISOString();

/**
 * Token Harbor's free allowance check, as GET https://tokenharbor.ai/api/cli/free-tier answers it:
 * the Pass's percent used, whether each allowance is spent, and when both reset. A field the
 * caller names replaces the default; the defaults read both allowances as having room.
 */
const tokenHarborAllowance = (fields: { plan_used_pct?: number; plan_exhausted?: boolean; exhausted?: boolean; reset_at?: string }) => ({
	plan_used_pct: fields.plan_used_pct ?? 0,
	plan_exhausted: false,
	exhausted: false,
	reset_at: tokenHarborResetAt(),
	...fields,
});

test("a failed request on Token Harbor whose allowance check says the Pass is spent marks the login until reset_at and the request is answered on the next seat (pi-chains-okq.14.1)", () => {
	const resetAt = tokenHarborResetAt();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("muse-ember-1.1", ["tokenharbor", "opencode-go"])] }),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true, reset_at: resetAt }),
	});

	assert.equal(run.status, 0);
	assertReached(run, [
		["tokenharbor", "muse-ember-1.1", "high"],
		["opencode-go", "muse-ember-1.1", "high"],
	]);
	assert.equal(run.accounts.tokenharbor, resetAt);
	assert.equal(run.accounts["tokenharbor:free"], undefined);
});

test("a failed request on Token Harbor whose reply says the Pass is exhausted below 100 percent used marks the Pass (pi-chains-okq.24.6)", () => {
	const resetAt = tokenHarborResetAt();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [seatsEntry("muse-ember-1.1", ["tokenharbor", "opencode-go"])] }),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_used_pct: 99.7, plan_exhausted: true, reset_at: resetAt }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.equal(run.accounts.tokenharbor, resetAt);
		assert.equal(run.accounts["tokenharbor:free"], undefined);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a spent free allowance holds back only Token Harbor's :free models, and a Pass model on the same login is still taken (pi-chains-okq.14.1)", () => {
	const resetAt = tokenHarborResetAt();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/subq-savant-1.4:free", thinking: "high" },
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/subq-savant-1.4:free": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ exhausted: true, plan_exhausted: false, reset_at: resetAt }),
	});

	assertReached(run, [
		["tokenharbor", "subq-savant-1.4:free", "high"],
		["tokenharbor", "muse-ember-1.1", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["tokenharbor:free"]);
	assert.equal(run.accounts["tokenharbor:free"], resetAt);
});

test("a spent Pass allowance holds back only Token Harbor's Pass models, and a :free model on the same login is still taken (pi-chains-okq.14.1)", () => {
	const resetAt = tokenHarborResetAt();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "tokenharbor/subq-savant-1.4:free", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true, exhausted: false, reset_at: resetAt }),
	});

	assertReached(run, [
		["tokenharbor", "muse-ember-1.1", "high"],
		["tokenharbor", "subq-savant-1.4:free", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["tokenharbor"]);
	assert.equal(run.accounts.tokenharbor, resetAt);
});

test("with the Token Harbor Pass at 98 percent, the Pass models are held back by a weekly planned mark but a :free model on the same login takes the next message (pi-chains-okq.24.8)", () => {
	const resetAt = tokenHarborResetAt();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "tokenharbor/subq-savant-1.4:free", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		tokenHarborAllowance: tokenHarborAllowance({ plan_used_pct: 98, plan_exhausted: false, exhausted: false, reset_at: resetAt }),
		probeDelayMs: 2000,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["tokenharbor", "muse-ember-1.1", "high"],
			["tokenharbor", "subq-savant-1.4:free", "high"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["tokenharbor"]);
		assert.equal(run.plannedMarks.tokenharbor.utilization, 98);
		assert.equal(run.plannedMarks.tokenharbor.windowId, "weekly");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a failed Token Harbor request while the allowance check says neither allowance is spent is an ordinary failure, marking nothing (pi-chains-okq.14.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.accounts, {});
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a failed Token Harbor request whose allowance check cannot be read is an ordinary failure, marking nothing (pi-chains-okq.14.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		// An allowance reply with no readable Pass percent: the reader's check fails, so no
		// allowance is spent as far as the extension can tell.
		tokenHarborAllowance: {},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.accounts, {});
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Token Harbor login's resume timer sends no allowance check when its request answers (pi-chains-okq.14.1)", async () => {
	const resetAt = new Date(Date.now() + 4000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "tokenharbor/muse-ember-1.1", thinking: "high" }] }),
		failures: { "tokenharbor/muse-ember-1.1": { message: TOKEN_HARBOR_PASS_REFUSAL, times: 1 } },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true, reset_at: resetAt }),
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitForSettled: 2, timeoutMs: 20_000 }]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["tokenharbor", "muse-ember-1.1", "high"],
		]);
		// Only the failed request read the check; the timer's request answered, so it read none.
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a login named tokenharbor-* that is not on Token Harbor's base URL reads no allowance and keeps one limit for all its models (pi-chains-okq.14.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor-decoy/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "tokenharbor-decoy/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor-decoy", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.accounts, {});
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Token Harbor login under another name is known by its base URL and waits out its Pass (pi-chains-okq.14.1)", () => {
	const resetAt = tokenHarborResetAt();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "harbor-b/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "harbor-b/muse-ember-1.1": TOKEN_HARBOR_PASS_REFUSAL },
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true, reset_at: resetAt }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["harbor-b", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.equal(run.accounts["harbor-b"], resetAt);
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Token Harbor refusal for a model outside the plan falls to the next entry and marks nothing used up (pi-chains-okq.14.2)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		// A spent Pass allowance would mark the login used up, but the refusal's code says the model is the problem.
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.accounts, {});
		// The code decides, never the status: no allowance check is made for this refusal.
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a model outside Token Harbor's plan falls to the next seat of the same entry (pi-chains-okq.14.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("muse-ember-1.1", ["tokenharbor", "opencode-go"])] }),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		// A spent Pass allowance would mark the login used up, but the refusal's code says the model is the problem.
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true }),
	});

	assertReached(run, [
		["tokenharbor", "muse-ember-1.1", "high"],
		["opencode-go", "muse-ember-1.1", "high"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a model outside Token Harbor's plan leaves the login's other models usable (pi-chains-okq.14.2)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "tokenharbor/deepseek-v4.1-flash", thinking: "high" },
			],
		}),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		// A spent Pass allowance would mark the whole login used up, but the refusal's code says the model is the problem.
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true }),
	});

	assertReached(run, [
		["tokenharbor", "muse-ember-1.1", "high"],
		["tokenharbor", "deepseek-v4.1-flash", "high"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a model outside Token Harbor's plan is not tried again in the same process, and a Chains file change makes it eligible again (pi-chains-okq.14.2)", async () => {
	const chainsFile = JSON.stringify({
		work: [
			{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
			{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
		],
	});

	const workspace = makeWorkspace({
		chainsFile,
		// Only the first Token Harbor request is refused, so a second one would answer and show it was tried.
		failures: { "tokenharbor/muse-ember-1.1": { message: TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL, times: 1 } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ prompt: "say again", after: () => rewriteChainsFile(workspace, chainsFile) },
			{ prompt: "say once more" },
		]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
			["tokenharbor", "muse-ember-1.1", "high"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a model outside Token Harbor's plan with no seat left ends the turn with the plan line, and the next request is not called used up (pi-chains-okq.14.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "tokenharbor/muse-ember-1.1", thinking: "high" }] }),
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { prompt: "say again" }]);

		// With no seat left, the turn's own line names the plan rather than only the raw refusal.
		assert.match(run.stderr, /every model of the Chain is unavailable right now, so the turn ends: .*not included in the person's Token Harbor plan/);

		const errors = run.session.flatMap((entry) => (entry.message?.stopReason === "error" ? [entry.message.errorMessage ?? ""] : []));
		const routeError = errors.at(-1) ?? "";

		// The next request names the model outside the plan, never claiming the login is used up.
		assert.match(routeError, /not included in the person's Token Harbor plan/);
		assert.doesNotMatch(routeError, /is used up/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the line that a model is not in Token Harbor's plan shows once per model per process, not once per request (pi-chains-okq.14.2)", async () => {
	const chainsFile = JSON.stringify({
		work: [
			{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
			{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
		],
	});

	const workspace = makeWorkspace({
		chainsFile,
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		// The second message reaches the model again only because the Chains file changed,
		// which clears the skip; the line it already showed is not repeated.
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ prompt: "say again", after: () => rewriteChainsFile(workspace, chainsFile) },
			{ prompt: "say once more" },
		]);

		const planLines = run.session.filter(
			(entry) => entry.type === "custom_message" && (entry.content ?? "").includes("not included in the person's Token Harbor plan"),
		);

		assert.equal(planLines.length, 1, JSON.stringify(run.session));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a repeated not-in-plan refusal after a Chains file change is not reported as a five-minute skip (pi-chains-okq.14.2)", async () => {
	const chainsFile = JSON.stringify({
		work: [
			{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
			{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
		],
	});

	const workspace = makeWorkspace({
		chainsFile,
		failures: { "tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ prompt: "say again", after: () => rewriteChainsFile(workspace, chainsFile) },
			{ prompt: "say once more" },
		]);

		// The skip lasts until the Chains file changes or pi restarts: no five-minute cooldown is set,
		// so the repeated refusal says what really happens instead of the ordinary line.
		assert.doesNotMatch(run.stderr, /skipping it for 5 minutes/);
		assert.equal(
			run.stderr.split("\n").filter((line) => line.includes("is not in the Token Harbor plan; still skipping it")).length,
			1,
			run.stderr,
		);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** The refusal muse-sdk sent on 2026-12-22 for muse-ember-1.1, in its exact wording: it names the refused model and says the login lacks access to it. */
const MODEL_DOES_NOT_EXIST_REFUSAL = "model 'alpha' does not exist or you lack access";

test("a seat refused as does-not-exist is marked unavailable for its login and model, falls through, and a fresh session sends it no request (pi-chains-okq.21.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(first, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		assert.deepEqual(Object.keys(first.unavailableMarks), ["test/alpha"]);
		assert.ok(
			first.unavailableMarks["test/alpha"]?.triedAt !== undefined &&
				Number.isFinite(Date.parse(first.unavailableMarks["test/alpha"].triedAt)),
			JSON.stringify(first.unavailableMarks),
		);
		assert.deepEqual(first.accounts, {});
		assert.doesNotMatch(first.stderr, /skipping it for 5 minutes/);

		// A fresh session against the same shared file sends no request to the marked seat;
		// the same login's other model takes the request instead.
		const fresh = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(fresh, [["test", "beta", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a does-not-exist refusal's original text is in the routing log beside its unavailable mark, not in the pane line (pi-chains-okq.21.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		const markLines = readRoutingLog(workspace).filter((line) => line.event === "unavailable_mark_set");

		assert.equal(markLines.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.deepEqual(markLines[0].from, { account: "test", model: "alpha" });
		assert.equal(markLines[0].to, null);
		assert.equal(markLines[0].reason, MODEL_DOES_NOT_EXIST_REFUSAL);
		const paneLines = run.session.filter((entry) => entry.type === "custom_message");

		assert.ok(paneLines.length >= 1, JSON.stringify(run.session));
		assert.ok(
			paneLines.every((entry) => !(entry.content ?? "").includes(MODEL_DOES_NOT_EXIST_REFUSAL)),
			JSON.stringify(paneLines),
		);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a does-not-exist refusal matches case-insensitively and marks its seat unavailable (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "MODEL 'alpha' DOES NOT EXIST OR YOU LACK ACCESS" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(Object.keys(run.unavailableMarks), ["test/alpha"]);
});

test("a refusal naming a different model writes no unavailable mark and keeps the five-minute skip (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "model 'beta' does not exist or you lack access" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(run.unavailableMarks, {});
	assert.deepEqual(run.accounts, {});
	assert.match(run.stderr, /skipping it for 5 minutes/);
});

test("a differently worded refusal writes no unavailable mark and keeps the five-minute skip (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "model 'alpha' does not exist" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(run.unavailableMarks, {});
	assert.deepEqual(run.accounts, {});
	assert.match(run.stderr, /skipping it for 5 minutes/);
});

test("an ordinary error writes no unavailable mark and keeps the five-minute skip (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(run.unavailableMarks, {});
	assert.deepEqual(run.accounts, {});
	assert.match(run.stderr, /skipping it for 5 minutes/);
});

test("a seat refused as does-not-exist leaves the same model on its other seat usable, marked only for the refused login (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [seatsEntry("alpha", ["test-a", "test"])] }),
		failures: { "test-a/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test-a", "alpha", "high"],
		["test", "alpha", "high"],
	]);
	assert.deepEqual(Object.keys(run.unavailableMarks), ["test-a/alpha"]);
	assert.deepEqual(run.accounts, {});
});

test("a Token Harbor refusal carrying its model-not-in-plan code keeps that behaviour and writes no unavailable mark (pi-chains-okq.21.1)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "opencode-go/muse-ember-1.1", thinking: "high" },
			],
		}),
		// The refusal carries both the does-not-exist wording for this seat's model and Token
		// Harbor's model-not-in-plan code: the code keeps precedence, so no unavailable mark
		// is written and no allowance check is made, as for any not-in-plan refusal.
		failures: {
			"tokenharbor/muse-ember-1.1":
				`402: {"message":"model 'muse-ember-1.1' does not exist or you lack access","type":"invalid_request_error","code":"model_not_in_plan"}`,
		},
		tokenHarborAllowance: tokenHarborAllowance({ plan_exhausted: true }),
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["opencode-go", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.unavailableMarks, {});
		assert.deepEqual(run.accounts, {});
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 0);
		assert.match(run.stderr, /is not included in the person's Token Harbor plan/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a does-not-exist refusal carrying no model id marks its seat unavailable (pi-chains-okq.21.1)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "model does not exist or you lack access" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(Object.keys(run.unavailableMarks), ["test/alpha"]);
});

test("a successful probe of a marked seat due its retry removes the mark and later sessions use the seat again (pi-chains-okq.21.2)", () => {
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(first, [["test", "alpha", "high"]]);
		assertProbeClaimedBefore(first.requests[0], "test/alpha", startedAt);
		assert.deepEqual(first.unavailableMarks, {});

		const fresh = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(fresh, [["test", "alpha", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a failed probe refreshes the marked seat's try time and a second session keeps skipping it while the claim stands (pi-chains-okq.21.2)", () => {
	const seededAt = minutesAgo(20);
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(first, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		assertProbeClaimedBefore(first.requests[0], "test/alpha", startedAt);
		const refreshedAt = first.unavailableMarks["test/alpha"]?.triedAt;

		assert.ok(refreshedAt !== undefined && refreshedAt !== seededAt && Date.parse(refreshedAt) >= startedAt, JSON.stringify(first.unavailableMarks));
		assert.deepEqual(Object.keys(first.unavailableMarks), ["test/alpha"]);
		const probes = readRoutingLog(workspace).filter((line) => line.event === "retry_probe");

		assert.equal(probes.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.deepEqual(probes[0].to, { account: "test", model: "alpha" });

		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(second, [["test", "beta", "max"]]);
		assert.deepEqual(second.unavailableMarks, first.unavailableMarks);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a does-not-exist refusal whose mark cannot be written falls as an ordinary failure to the next seat and never reselects the refused seat (pi-chains-okq.21.5)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		// The shared accounts file as a directory: no mark can be written over it.
		mkdirSync(accountsPath(workspace), { recursive: true });

		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		assert.match(run.stderr, /cannot mark test\/alpha unavailable/);
		assert.match(run.stderr, /skipping it for 5 minutes/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a probe that fails with the same does-not-exist wording leaves the seat marked with the claimed try time (pi-chains-okq.21.5)", () => {
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		const claimedAt = assertProbeClaimedBefore(run.requests[0], "test/alpha", startedAt);

		assert.equal(run.unavailableMarks["test/alpha"]?.triedAt, claimedAt);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("restarting pi leaves a marked seat marked and skipped until its probe is due (pi-chains-okq.21.2)", () => {
	const seededAt = minutesAgo(1);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		settings: { retry: { enabled: false } },
	});

	try {
		const fresh = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(fresh, [["test", "beta", "max"]]);
		assert.deepEqual(fresh.unavailableMarks, { "test/alpha": { triedAt: seededAt } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("editing the Chains file leaves a marked seat marked and skipped (pi-chains-okq.21.2)", async () => {
	const seededAt = minutesAgo(1);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/alpha", thinking: "high" },
								{ model: "test/beta", thinking: "low" },
							],
						}),
					),
			},
			{ prompt: "say again" },
		]);

		// The second request runs at the edited thinking level, so the edit was re-read; the marked
		// seat was still skipped and its mark still stands with its seeded try time.
		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "low"],
		]);
		assert.deepEqual(run.unavailableMarks, { "test/alpha": { triedAt: seededAt } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pi retry of a claimed probe stays on the marked seat, then the session moves on and the claim stands (pi-chains-okq.21.2)", () => {
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		const claimedAt = assertProbeClaimedBefore(run.requests[0], "test/alpha", startedAt);
		assert.equal(run.requests[1].unavailable["test/alpha"]?.triedAt, claimedAt);
		assert.equal(run.unavailableMarks["test/alpha"]?.triedAt, claimedAt);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fall after an ordinary error continues onto a marked seat due its probe and claims it (pi-chains-okq.21.2)", () => {
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		failures: { "test/beta": "fetch failed: socket reset" },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["test", "beta", "high"],
			["test", "alpha", "max"],
		]);
		assertProbeClaimedBefore(run.requests[1], "test/alpha", startedAt);
		assert.deepEqual(run.unavailableMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session on the fallback climbs onto a marked seat due its probe on the person's next message and claims it (pi-chains-okq.21.2)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(first, [["test", "beta", "max"]]);
		const session = firstSessionFile(workspace);

		writeAccounts(accountsPath(workspace), {}, { unavailable: { "test/alpha": { triedAt: minutesAgo(20) } } });
		const startedAt = Date.now();
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);

		assertReached(second, [["test", "alpha", "high"]]);
		assertProbeClaimedBefore(second.requests[0], "test/alpha", startedAt);
		assert.deepEqual(second.unavailableMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned move never lands on a marked seat due its probe and does not claim it (pi-chains-okq.21.2)", () => {
	const seededAt = minutesAgo(20);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);

		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(run.unavailableMarks, { "test/alpha": { triedAt: seededAt } });
		const moves = readRoutingLog(workspace).filter((line) => line.event === "planned_move");

		assert.equal(moves.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.deepEqual(moves[0].from, { account: "claude-bridge", model: "opus" });
		assert.deepEqual(moves[0].to, { account: "opencode-go", model: "flash" });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** The wording every unavailable-seat warning line carries, whatever channel shows it (pi-chains-okq.21.3). */
const UNAVAILABLE_WARNING = "is unavailable: its provider refused that model as does-not-exist or lack-access";

/** Whether pi's own retry rules would retry a failed assistant message carrying this exact line, as pi's classifier decides it. */
const piWouldRetry = (line: string): boolean =>
	isRetryableAssistantError({
		role: "assistant",
		content: [],
		api: "chains-test",
		provider: "test",
		model: "alpha",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage: line,
		timestamp: 0,
	});

/** The unavailable warning lines in a run's stderr (pi-chains-okq.21.3). */
const stderrUnavailableWarnings = (run: PiOutput): Array<string> => run.stderr.split("\n").filter((line) => line.includes(UNAVAILABLE_WARNING));

/** The unavailable warning lines a run left as session messages (pi-chains-okq.21.3). */
const sessionUnavailableWarnings = (run: PiOutput): Array<string> =>
	run.session
		.filter((entry) => entry.type === "custom_message")
		.map((entry) => entry.content ?? "")
		.filter((line) => line.includes(UNAVAILABLE_WARNING));

test("a session that first marks a refused seat shows the unavailable warning once, naming the role, the seat and the seat taking over, in wording pi does not retry (pi-chains-okq.21.3)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(Object.keys(run.unavailableMarks), ["test/alpha"]);

	const sessionWarnings = sessionUnavailableWarnings(run);

	const stderrWarnings = stderrUnavailableWarnings(run);

	assert.equal(sessionWarnings.length, 1, JSON.stringify(run.session));
	assert.equal(stderrWarnings.length, 1, run.stderr);

	for (const line of [...sessionWarnings, ...stderrWarnings]) {
		assert.match(line, /chain\/work|chain\/work at/);
		assert.match(line, /test\/alpha/);
		assert.match(line, /test\/beta/);
		assert.equal(piWouldRetry(line), false, line);
	}
});

test("a session that skips a marked seat shows the unavailable warning once, repeats in the same session stay silent, and a fresh session shows it again (pi-chains-okq.21.3)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);

		assertReached(first, [
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);
		const firstWarnings = stderrUnavailableWarnings(first);

		assert.equal(firstWarnings.length, 1, first.stderr);
		assert.match(firstWarnings[0], /chain\/work/);
		assert.match(firstWarnings[0], /test\/alpha/);
		assert.match(firstWarnings[0], /test\/beta/);
		assert.equal(piWouldRetry(firstWarnings[0]), false, firstWarnings[0]);
		const fresh = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(fresh, [["test", "beta", "max"]]);
		assert.equal(stderrUnavailableWarnings(fresh).length, 1, fresh.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that claims a marked seat's retry probe shows the unavailable warning once, naming that seat as the probe (pi-chains-okq.21.3)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);
		assert.deepEqual(run.unavailableMarks, {});
		const warnings = stderrUnavailableWarnings(run);

		assert.equal(warnings.length, 1, run.stderr);
		assert.match(warnings[0], /chain\/work/);
		assert.match(warnings[0], /test\/alpha/);
		assert.match(warnings[0], /retry probe/);
		assert.equal(piWouldRetry(warnings[0]), false, warnings[0]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a seat cleared by a successful probe and marked again in the same session does not show the unavailable warning twice (pi-chains-okq.21.3)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(20) } },
		// The probe answers (clearing the mark); the next request to alpha is refused again.
		failures: { "test/alpha": { message: MODEL_DOES_NOT_EXIST_REFUSAL, after: 1 } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		assert.deepEqual(Object.keys(run.unavailableMarks), ["test/alpha"]);
		assert.equal(stderrUnavailableWarnings(run).length, 1, run.stderr);
		assert.equal(
			sessionUnavailableWarnings(run).length,
			0,
			JSON.stringify(run.session),
		);

		// The re-mark's own fall notice is a generic continuation naming no seat in either
		// channel: alpha's one showing was the probe warning, and the seat taking over is not
		// named either, so the repeat adds no second line about that seat. Its exact wording
		// is not one pi's retry rules retry.
		const sessionRepeats = run.session
			.filter((entry) => entry.type === "custom_message")
			.map((entry) => entry.content ?? "")
			.filter((line) => line.includes("marked unavailable earlier in this session"));

		const stderrRepeats = run.stderr.split("\n").filter((line) => line.includes("marked unavailable earlier in this session"));

		assert.equal(sessionRepeats.length, 1, JSON.stringify(run.session));
		assert.equal(stderrRepeats.length, 1, run.stderr);

		for (const line of [...sessionRepeats, ...stderrRepeats]) {
			assert.doesNotMatch(line, /test\/alpha|test\/beta/);
			assert.equal(piWouldRetry(line), false, line);
		}

		assert.equal(run.stderr.split("\n").filter((line) => line.includes("test/alpha")).length, 1, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role whose every seat is marked shows the unavailable warning saying every seat is unavailable and sends no request (pi-chains-okq.21.3)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, []);
	const warnings = stderrUnavailableWarnings(run);

	assert.equal(warnings.length, 1, run.stderr);
	assert.match(warnings[0], /chain\/work/);
	assert.match(warnings[0], /test\/alpha/);
	assert.match(warnings[0], /Every seat in chain\/work is unavailable/);
	assert.equal(piWouldRetry(warnings[0]), false, warnings[0]);
});

test("a first refusal with no seat left shows the unavailable warning saying every seat is unavailable as the turn ends (pi-chains-okq.21.3)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
		failures: { "test/alpha": MODEL_DOES_NOT_EXIST_REFUSAL },
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, [["test", "alpha", "high"]]);
	assert.deepEqual(Object.keys(run.unavailableMarks), ["test/alpha"]);
	const warnings = stderrUnavailableWarnings(run);

	assert.equal(warnings.length, 1, run.stderr);
	assert.match(warnings[0], /test\/alpha/);
	assert.match(warnings[0], /Every seat in chain\/work is unavailable/);
	assert.equal(piWouldRetry(warnings[0]), false, warnings[0]);
	assert.match(run.stderr, /every model of the Chain is unavailable right now/);
});

test("two marked seats in a role each show their own unavailable warning once, naming the same seat taking over (pi-chains-okq.21.3)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
				{ model: "test-a/alpha", thinking: "high" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) }, "test/beta": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test-a", "alpha", "high"],
		["test-a", "alpha", "high"],
	]);
	const warnings = stderrUnavailableWarnings(run);

	assert.equal(warnings.length, 2, run.stderr);
	assert.equal(warnings.filter((line) => line.includes("test/alpha")).length, 1, run.stderr);
	assert.equal(warnings.filter((line) => line.includes("test/beta")).length, 1, run.stderr);

	for (const line of warnings) {
		assert.match(line, /test-a\/alpha/);
		assert.equal(piWouldRetry(line), false, line);
	}
});

test("a marked seat that seat choice never reaches stays silent and keeps its showing for a later request in the same session that skips it (pi-chains-okq.21.3)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
				{ model: "test-b/beta", thinking: "high" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		// The first request answers on beta, which seat choice reaches without ever testing alpha;
		// the second request to beta fails ordinarily, so seat choice then skips alpha for test-b/beta.
		failures: { "test/beta": { message: "connection reset by peer", after: 1 } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);

		assertReached(run, [
			["test", "beta", "high"],
			["test", "beta", "high"],
			["test-b", "beta", "high"],
		]);
		const warnings = stderrUnavailableWarnings(run);
		const alphaWarnings = warnings.filter((line) => line.includes("test/alpha"));

		// Alpha's one showing comes only from the second request, which actually skipped it for
		// test-b/beta: the first request reached beta without encountering alpha, so it neither warned
		// about alpha nor spent alpha's showing naming beta as the seat taking over.
		assert.equal(warnings.length, 1, run.stderr);
		assert.equal(alphaWarnings.length, 1, run.stderr);
		assert.match(alphaWarnings[0], /continues on test-b\/beta/);
		assert.doesNotMatch(alphaWarnings[0], /continues on test\/beta/);
		assert.equal(piWouldRetry(alphaWarnings[0]), false, alphaWarnings[0]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an ordinary failure shows no unavailable warning and keeps its five-minute line (pi-chains-okq.21.3)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "connection reset by peer" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(run.unavailableMarks, {});
	assert.match(run.stderr, /skipping it for 5 minutes/);
	assert.deepEqual(stderrUnavailableWarnings(run), [], run.stderr);
	assert.equal(
		sessionUnavailableWarnings(run).length,
		0,
		JSON.stringify(run.session),
	);
});

test("a role whose every seat is marked unavailable ends with the used-up stop naming each seat and sets no resume timer (pi-chains-okq.21.4)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) }, "test/beta": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { expectFailure: true });

		assertReached(run, []);
		assert.notEqual(run.status, 0);
		assert.match(run.stderr, /chain\/work is used up: test\/alpha is marked unavailable; test\/beta is marked unavailable/);
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 0, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane restarted after stopping with every seat unavailable sets no resume timer and sends no request (pi-chains-okq.21.4)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		unavailableAccounts: { "codex-a/terra": { triedAt: minutesAgo(1) }, "codex-b/terra": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = await runPiRpcIn(workspace, [{ prompt: "say hello" }]);

		assertReached(first, []);
		const session = firstSessionFile(workspace);
		const second = await runPiRpcIn(workspace, [{ waitMs: 3000 }], { sessionFile: session });

		assertReached(second, []);
		assert.doesNotMatch(readFileSync(session, "utf8"), /Usage is back on/);
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 0, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane restarted after stopping with an unavailable seat and a used-up seat carries on at the used-up seat's reset time (pi-chains-okq.21.4)", async () => {
	const resetB = new Date(Date.now() + 15_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-b": resetB },
		unavailableAccounts: { "codex-a/terra": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = await runPiRpcIn(workspace, [{ prompt: "say hello" }]);

		assertReached(first, []);
		const session = firstSessionFile(workspace);
		const second = await runPiRpcIn(workspace, [{ waitForSettled: 1, timeoutMs: 25_000 }], { sessionFile: session });

		assertReached(second, [["codex-b", "terra", "max"]]);
		const request = second.requests[0];
		assert.ok(request.arrivedAt !== undefined && request.arrivedAt >= Date.parse(resetB) - 500, `the resume request reached the provider before codex-b's reset time: ${JSON.stringify(request)}`);
		assert.ok(readFileSync(session, "utf8").includes("Usage is back on codex-b; carrying on"), readFileSync(session, "utf8"));
		assert.doesNotMatch(readFileSync(session, "utf8"), /Usage is back on codex-a/);
		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		const fired = lines.filter((line) => line.event === "resume_fired");
		assert.equal(timerSets.length, 2, JSON.stringify(lines));
		assert.equal(timerSets[1].to?.account, "codex-b");
		assert.equal(timerSets[1].resetsAt, resetB);
		assert.equal(fired.length, 1, JSON.stringify(lines));
		assert.equal(fired[0].to?.account, "codex-b");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an expired mark on a seat outside its Token Harbor plan sets no resume timer for a past time, so a stopped pane does not resume without end (pi-chains-okq.28.5)", async () => {
	const expiredAt = new Date(Date.now() - 60_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "tokenharbor/muse-ember-1.1", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { tokenharbor: expiredAt },
		failures: {
			"tokenharbor/muse-ember-1.1": TOKEN_HARBOR_MODEL_NOT_IN_PLAN_REFUSAL,
			"codex-b/terra": limitFor("codex-b").message,
		},
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { prompt: "say again" }, { waitMs: 2000 }]);

		assertReached(run, [
			["tokenharbor", "muse-ember-1.1", "high"],
			["codex-b", "terra", "max"],
		]);
		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		assert.deepEqual(timerSets.map((line) => line.to?.account), ["codex-b", "codex-b"], JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
		assert.equal(run.marks.tokenharbor?.resetsAt, expiredAt);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an expired mark on a seat whose model this folder does not have sets no resume timer for a past time, so a stopped pane does not resume without end (pi-chains-okq.28.5)", async () => {
	const expiredAt = new Date(Date.now() - 60_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/not-in-this-folder", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": expiredAt },
		failures: { "codex-b/terra": limitFor("codex-b").message },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { prompt: "say again" }, { waitMs: 2000 }]);

		assertReached(run, [["codex-b", "terra", "max"]]);
		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		assert.deepEqual(timerSets.map((line) => line.to?.account), ["codex-b", "codex-b"], JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
		assert.equal(run.marks["codex-a"]?.resetsAt, expiredAt);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fall after an ordinary error skips a marked seat that is not due its probe (pi-chains-okq.21.4)", () => {
	const seededAt = minutesAgo(1);

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
				{ model: "test-a/alpha", thinking: "low" },
			],
		}),
		failures: { "test/beta": "fetch failed: socket reset" },
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "beta", "high"],
		["test-a", "alpha", "low"],
	]);
	assert.deepEqual(run.unavailableMarks, { "test/alpha": { triedAt: seededAt } });
});

test("a fall after an ordinary error with only a marked seat left ends the turn naming that seat as marked unavailable (pi-chains-okq.21.4)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/beta", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
			],
		}),
		failures: { "test/beta": "fetch failed: socket reset" },
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, [["test", "beta", "high"]]);
	assert.match(run.stderr, /every model of the Chain is unavailable right now/);
	assert.match(run.stderr, /test\/alpha is marked unavailable/);
});

test("a session on the fallback does not climb back onto a marked seat that is not due its probe (pi-chains-okq.21.4)", async () => {
	const seededAt = minutesAgo(1);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: seededAt } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { prompt: "say again" }]);

		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);
		assert.deepEqual(run.unavailableMarks, { "test/alpha": { triedAt: seededAt } });
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "climb_back").length, 0, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "retry_probe").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a continuation does not climb back onto a marked seat due its probe (pi-chains-okq.21.4)", async () => {
	const dueAt = minutesAgo(20);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		unavailableAccounts: { "test/alpha": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), {}, { unavailable: { "test/alpha": { triedAt: dueAt } } }),
			},
			{ prompt: "/notice" },
		], { notice: true });

		assertReached(run, [
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);
		assert.deepEqual(run.unavailableMarks, { "test/alpha": { triedAt: dueAt } });
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "climb_back").length, 0, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "retry_probe").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane's footer preview never names a marked seat due its probe (pi-chains-okq.21.4)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		recordStatus: true,
		unavailableAccounts: { "claude-bridge/opus": { triedAt: minutesAgo(20) } },
		readerUsage: readerUsageFile({
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 10, Date.parse(resetsAt))]),
		}),
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });

		assertReached(run, [["claude-bridge", "opus", "high"]]);
		const records = statusRecordsOf(run, "chains-usage");
		assert.ok(records.length > 0, JSON.stringify(records));
		assert.equal(records[0]?.text, `\u001b[32mopencode-go 5h 10% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role stopped only by an unavailable mark sets no resume timer though its account's used-up reset has passed (pi-chains-okq.21.4)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		accounts: { "codex-a": new Date(Date.now() - 3_600_000).toISOString() },
		unavailableAccounts: { "codex-a/terra": { triedAt: minutesAgo(1) } },
		settings: { retry: { enabled: false } },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitMs: 2000 }]);

		assertReached(run, []);
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 0, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a used-up account's notice stays on stderr in print mode, beside the chat message", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	assert.match(run.stderr, new RegExp(`chains: ${limit.account} refused the request and gave no reset time`));
	const recorded = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(recorded.length, 1);
});

test("a used-up account is marked in ~/.local/state/pi-chains/accounts.json when XDG_STATE_HOME is unset", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const marks = join(workspace.home, ".local", "state", "pi-chains", "accounts.json");
		assert.deepEqual(Object.keys(readAccounts(marks)), [limit.account]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session marks the account in the state folder XDG_STATE_HOME names", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		stateHome: "state",
	});

	try {
		runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const marks = join(workspace.dir, "state", "pi-chains", "accounts.json");
		assert.deepEqual(Object.keys(readAccounts(marks)), [limit.account]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a broken accounts file is reported on stderr in print mode, and the session treats every account as having usage", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
	});

	try {
		mkdirSync(dirname(accountsPath(workspace)), { recursive: true });
		writeFileSync(accountsPath(workspace), "{ not json");
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.match(run.stderr, /chains: .*treating every account as having usage/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("sessions in different agent folders share the Mac's account marks", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	const otherAgentDir = join(workspace.dir, "other-pi-agent");

	try {
		mkdirSync(otherAgentDir, { recursive: true });
		writeFileSync(join(otherAgentDir, "chains.json"), JSON.stringify({ work: chainFor(limit) }));
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { agentDir: otherAgentDir });
		assertReached(second, [[limit.fallback.account, limit.fallback.model, "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a second session on the Mac skips an account the first session used up, from its first request", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		assert.deepEqual(Object.keys(readAccounts(accountsPath(workspace))), [limit.account]);
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(second, [[limit.fallback.account, limit.fallback.model, "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an expired account mark is ignored", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: new Date(Date.now() - 60_000).toISOString() },
	});

	assertReached(run, [[limit.account, limit.model, "high"]]);
});

test("a mark with no triedAt, written before triedAt existed, is retried on the next request", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour() } },
	});

	assertReached(run, [[limit.account, limit.model, "high"]]);
});

test("a session retries an account marked more than 15 minutes ago, and its claim is in the shared file before the request is sent", () => {
	const limit = limitFor("codex-a");
	const startedAt = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
	});

	assertReached(run, [[limit.account, limit.model, "high"]]);
	const claimed = Date.parse(run.requests[0].accounts[limit.account]?.triedAt ?? "");
	assert.ok(claimed >= startedAt, `the account's triedAt was not claimed before its request: ${claimed}`);
});

test("a mark less than 15 minutes old is still skipped", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(5) } },
	});

	assertReached(run, [[limit.fallback.account, limit.fallback.model, "max"]]);
});

test("a retried account that answers loses its mark, and the session's next request stays on it", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.account, limit.model, "high"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a retried account that answers a turn with a tool call keeps the turn on that account, and its mark is gone", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.account, limit.model, "high"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a retried account that runs out again gets a fresh mark naming the reset time its message gives, and the same turn moves on", () => {
	const limit = limitFor("claude-bridge");
	const startedAt = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	assertReset(run.accounts[limit.account], limit.reset);
	assert.ok(Date.parse(run.marks[limit.account]?.triedAt ?? "") >= startedAt, "the mark was not rewritten with a fresh triedAt");
});

test("a second session skips an account that a first session claimed for a retry less than 15 minutes ago", () => {
	const limit = limitFor("codex-a");
	const startedAt = Date.now();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
		failures: { [`${limit.account}/${limit.model}`]: "fetch failed: socket reset" },
		settings: { retry: { enabled: false } },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		assert.ok(Date.parse(first.marks[limit.account]?.triedAt ?? "") >= startedAt, "the first session's claim is not in the shared file");
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(second, [[limit.fallback.account, limit.fallback.model, "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pi retry of a claimed account that fails for another reason stays on that account, then the session moves on, and the claim stays", () => {
	const limit = limitFor("codex-a");
	const resetsAt = inAnHour();
	const startedAt = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt, triedAt: minutesAgo(20) } },
		failures: { [`${limit.account}/${limit.model}`]: "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.account, limit.model, "high"],
		[limit.fallback.account, limit.fallback.model, "max"],
	]);
	assert.equal(run.marks[limit.account]?.resetsAt, resetsAt);
	assert.ok(Date.parse(run.marks[limit.account]?.triedAt ?? "") >= startedAt, "the claim was not kept");
});

test("when every account in a Chain is used up, the session stops with an error naming each account and its reset time", () => {
	const first = limitFor("codex-a");
	const second = limitFor("codex-b");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: `${first.account}/${first.model}`, thinking: "high" },
				{ model: `${second.account}/${second.model}`, thinking: "max" },
			],
		}),
		failures: {
			[`${first.account}/${first.model}`]: first.message,
			[`${second.account}/${second.model}`]: second.message,
		},
		expectFailure: true,
	});

	assertReached(run, [
		[first.account, first.model, "high"],
		[second.account, second.model, "max"],
	]);
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /chain\/work is used up/);

	for (const limit of [first, second]) {
		assert.match(run.stderr, new RegExp(`${limit.account} refused the request and gave no reset time\\. Trying it again at about \\d{2}:\\d{2}`));
		assertReset(run.accounts[limit.account], limit.reset);
	}

	assert.doesNotMatch(run.stdout, /answered by/);
});

test("a pane stopped with every entry used up carries on by itself at the earliest reset time, with nothing typed", async () => {
	const resetA = new Date(Date.now() + 6000).toISOString();
	const resetB = new Date(Date.now() + 12_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetB },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitForSettled: 2, timeoutMs: 20_000 }]);

		assertReached(run, [["codex-a", "terra", "high"]]);

		const request = run.requests[0];
		assert.ok(request.arrivedAt !== undefined && request.arrivedAt >= Date.parse(resetA) - 500, `the only request reached the provider before codex-a's reset time: ${JSON.stringify(request)}`);
		assert.ok(JSON.stringify(run.session).includes("Usage is back on codex-a; carrying on"), JSON.stringify(run.session));

		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		const fired = lines.filter((line) => line.event === "resume_fired");
		assert.equal(timerSets.length, 1, JSON.stringify(lines));
		assert.equal(timerSets[0].to?.account, "codex-a");
		assert.equal(timerSets[0].resetsAt, resetA);
		assert.equal(fired.length, 1, JSON.stringify(lines));
		assert.equal(fired[0].to?.account, "codex-a");
		assert.ok(Date.parse(fired[0].time) >= Date.parse(resetA) - 500, JSON.stringify(fired[0]));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a resume try that runs out again sets a new timer, twenty minutes out when the new message names no reset time", async () => {
	const before = Date.now();
	const resetA = new Date(before + 4000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetA },
		failures: {
			"codex-a/terra": { message: limitFor("codex-a").message, times: 1 },
			"codex-b/terra": { message: limitFor("codex-b").message, times: 1 },
		},
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ waitForSettled: 2, timeoutMs: 20_000 },
			{ waitMs: 2000 },
		]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "terra", "max"],
		]);

		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		assert.equal(timerSets.length, 2, JSON.stringify(lines));
		assert.equal(timerSets[0].to?.account, "codex-a");
		assert.equal(timerSets[0].resetsAt, resetA);
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 1, JSON.stringify(lines));

		const secondReset = Date.parse(timerSets[1].resetsAt ?? "");
		assert.ok(secondReset >= before + 20 * 60_000 - 10_000 && secondReset <= Date.now() + 20 * 60_000 + 10_000, JSON.stringify(timerSets[1]));
		assert.equal(timerSets[1].resetsAt, run.accounts["codex-a"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Notice turn that answers after a used-up stop leaves no stale resume timer to fire at the reset time", async () => {
	const resetA = new Date(Date.now() + 6000).toISOString();
	const resetB = new Date(Date.now() + 9000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetB },
	});

	try {
		// The run stops with every entry used up, so a resume timer waits for codex-a's reset.
		// Another pane then clears the marks, and a Notice — a custom message with triggerTurn,
		// as the Factory sends one, not anything the person typed — starts a turn that answers.
		// That answer means the pane is no longer stopped for usage, so when codex-a's reset time
		// passes no resume turn follows: the Notice turn is the only request after the stop.
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello", after: () => writeAccounts(accountsPath(workspace), {}) },
			{ prompt: "/notice" },
			{ waitMs: 8000 },
		], { notice: true });

		assertReached(run, [["codex-a", "terra", "high"]]);

		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 1, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("typing anything cancels a pending resume timer", async () => {
	const resetA = new Date(Date.now() + 6000).toISOString();
	const resetB = new Date(Date.now() + 9000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetB },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello", after: () => writeAccounts(accountsPath(workspace), {}) },
			{ prompt: "say hello again" },
			{ waitMs: 7000 },
		]);

		assertReached(run, [["codex-a", "terra", "high"]]);

		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 1, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("switching to a direct model with /model cancels a pending resume timer, and no turn starts on that model when the reset time passes", async () => {
	const resetA = new Date(Date.now() + 6000).toISOString();
	const resetB = new Date(Date.now() + 9000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetB },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ setModel: { provider: "codex-b", modelId: "terra" } },
			{ waitMs: 7000 },
		]);

		assertReached(run, []);

		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 1, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 0, JSON.stringify(lines));
		assert.doesNotMatch(JSON.stringify(run.session), /Usage is back on/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a run the person aborted at its used-up stop sets no resume timer, though every entry carries a mark", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		failures: {
			"codex-a/terra": { message: limitFor("codex-a").message, times: 1 },
			"codex-b/terra": { message: limitFor("codex-b").message, times: 1 },
		},
		beforeSettleDelayMs: 4000,
	});

	try {
		// Both entries fail with their limit message and are marked; the route then throws its
		// used-up error for every entry. The abort lands while the run sits at that settle
		// boundary (the test provider waits there), so the stop is recorded and the settle is
		// aborted: the abort guard alone decides whether a timer is armed from the marks.
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello", abortAfterMs: 2500 }]);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "terra", "max"],
		]);
		assert.deepEqual(Object.keys(run.accounts).sort(), ["codex-a", "codex-b"], JSON.stringify(run.accounts));
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "resume_timer_set").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane that stopped for usage in an earlier process carries on by itself when a fresh process resumes its session", async () => {
	const resetA = new Date(Date.now() + 9000).toISOString();
	const resetB = new Date(Date.now() + 12_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": resetA, "codex-b": resetB },
	});

	try {
		const first = await runPiRpcIn(workspace, [{ prompt: "say hello" }]);
		assertReached(first, []);

		const session = firstSessionFile(workspace);
		const second = await runPiRpcIn(workspace, [{ waitForSettled: 1, timeoutMs: 25_000 }], { sessionFile: session });

		assertReached(second, [["codex-a", "terra", "high"]]);

		const request = second.requests[0];
		assert.ok(request.arrivedAt !== undefined && request.arrivedAt >= Date.parse(resetA) - 500, `the resume request reached the provider before codex-a's reset time: ${JSON.stringify(request)}`);
		assert.ok(readFileSync(session, "utf8").includes("Usage is back on codex-a; carrying on"), readFileSync(session, "utf8"));

		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 2, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 1, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane restarted after one account's mark was cleared elsewhere carries on at once on that account, ahead of a marked account", async () => {
	const resetB = new Date(Date.now() + 90_000).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": new Date(Date.now() + 60_000).toISOString(), "codex-b": resetB },
	});

	try {
		const first = await runPiRpcIn(workspace, [{ prompt: "say hello" }]);
		assertReached(first, []);

		const session = firstSessionFile(workspace);

		// Another pane answered on codex-a and cleared its mark while this pane was stopped, so
		// codex-a has usage now even though codex-b is still marked an hour's window out.
		writeAccounts(accountsPath(workspace), { "codex-b": resetB });

		const restartedAt = Date.now();
		const second = await runPiRpcIn(workspace, [{ waitForSettled: 1, timeoutMs: 25_000 }], { sessionFile: session });

		assertReached(second, [["codex-a", "terra", "high"]]);

		const request = second.requests[0];
		assert.ok(request.arrivedAt !== undefined && request.arrivedAt >= restartedAt - 500 && request.arrivedAt < Date.parse(resetB) - 60_000, `the resume request did not reach the provider at once on the cleared account: ${JSON.stringify(request)}`);
		assert.ok(readFileSync(session, "utf8").includes("Usage is back on codex-a; carrying on"), readFileSync(session, "utf8"));

		const lines = readRoutingLog(workspace);
		const timerSets = lines.filter((line) => line.event === "resume_timer_set");
		const fired = lines.filter((line) => line.event === "resume_fired");
		assert.equal(timerSets.length, 2, JSON.stringify(lines));
		assert.equal(timerSets[1].to?.account, "codex-a");
		assert.ok(Date.parse(timerSets[1].resetsAt ?? "") >= restartedAt - 500 && Date.parse(timerSets[1].resetsAt ?? "") < Date.parse(resetB) - 60_000, JSON.stringify(timerSets[1]));
		assert.equal(fired.length, 1, JSON.stringify(lines));
		assert.equal(fired[0].to?.account, "codex-a");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane restarted after every account's mark was cleared elsewhere carries on at once on the first account", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "max" },
			],
		}),
		accounts: { "codex-a": new Date(Date.now() + 60_000).toISOString(), "codex-b": new Date(Date.now() + 90_000).toISOString() },
	});

	try {
		const first = await runPiRpcIn(workspace, [{ prompt: "say hello" }]);
		assertReached(first, []);

		const session = firstSessionFile(workspace);

		writeAccounts(accountsPath(workspace), {});

		const restartedAt = Date.now();
		const second = await runPiRpcIn(workspace, [{ waitForSettled: 1, timeoutMs: 25_000 }], { sessionFile: session });

		assertReached(second, [["codex-a", "terra", "high"]]);

		const request = second.requests[0];
		assert.ok(request.arrivedAt !== undefined && request.arrivedAt >= restartedAt - 500, `the resume request did not reach the provider at once: ${JSON.stringify(request)}`);
		assert.ok(readFileSync(session, "utf8").includes("Usage is back on codex-a; carrying on"), readFileSync(session, "utf8"));

		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "resume_timer_set").length, 2, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired").length, 1, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "resume_fired")[0].to?.account, "codex-a");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an error that is not a usage limit keeps pi's normal retry and marks no account", () => {
	const limit = limitFor("codex-a");

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: { message: "provider overloaded: the server is busy", times: 1 } },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	assertReached(run, [
		[limit.account, limit.model, "high"],
		[limit.account, limit.model, "high"],
	]);
	assert.match(run.stdout, new RegExp(`answered by ${limit.model}`));
	assert.deepEqual(run.accounts, {});
});

test("an error that is not a usage limit moves the session to the next entry, and marks no account", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chains.work }),
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	// pi retries the failure on the same model; then the session moves to the next entry.
	assertReached(run, [
		["test", "alpha", "high"],
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	assert.match(run.stdout, /answered by beta/);
	assert.deepEqual(run.accounts, {});
});

test("a Chain whose every seat fails with a non-usage error ends the turn with an error, not a loop", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chains.work }),
		failures: { "test/alpha": "fetch failed: socket reset", "test/beta": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
		expectFailure: true,
	});

	assert.notEqual(run.status, 0);
	assertReached(run, [
		["test", "alpha", "high"],
		["test", "alpha", "high"],
		["test", "beta", "max"],
		["test", "beta", "max"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a non-usage error whose Chain has no other seat with usage stops after pi's retry, not a loop", () => {
	const run = runPi(["-p", "--model", "chain/pm", "say hello"], {
		chainsFile: JSON.stringify({
			pm: [
				{ model: "claude-bridge/claude-opus-5-5", thinking: "medium" },
				{ model: "opencode-go/muse-spark-1.3-contributor", thinking: "xhigh" },
			],
		}),
		accounts: { "opencode-go": new Date(Date.now() + HOUR_MS).toISOString() },
		failures: { "claude-bridge/claude-opus-5-5": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
		expectFailure: true,
	});

	assert.notEqual(run.status, 0);
	assertReached(run, [
		["claude-bridge", "claude-opus-5-5", "medium"],
		["claude-bridge", "claude-opus-5-5", "medium"],
	]);
});

test("a Chain with one entry that fails with a non-usage error stops after pi's retry", () => {
	const run = runPi(["-p", "--model", "chain/scout", "say hello"], {
		chainsFile: JSON.stringify({ scout: [{ model: "test/alpha", thinking: "max" }] }),
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
		expectFailure: true,
	});

	assert.notEqual(run.status, 0);
	assertReached(run, [
		["test", "alpha", "max"],
		["test", "alpha", "max"],
	]);
	assert.deepEqual(run.accounts, {});
});

test("a signed-out seat whose Chain's other seats carry planned blocks fails once and ends the turn with one line saying why each seat is unavailable", () => {
	const resetsAt = inAnHour();

	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				seatsEntry("terra", SEATS),
			],
		}),
		plannedAccounts: Object.fromEntries(SEATS.map((seat) => [seat, { resetsAt, utilization: 97 }])),
		failures: { "claude-bridge/opus": "OAuth session expired" },
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, [["claude-bridge", "opus", "high"]]);
	assert.equal(run.session.filter((entry) => entry.type === "custom_message").length, 0);
	const lines = run.stderr.split("\n").filter((text) => text.includes("is unavailable right now"));
	assert.equal(lines.length, 1, run.stderr);
	const line = lines[0];
	assert.match(line, /every model of the Chain is unavailable right now/);
	assert.match(line, /codex-a .*near its five-hour limit/);
	assert.match(line, /codex-b .*near its five-hour limit/);
	assert.match(line, /claude-bridge failed with: OAuth session expired/);
});

test("a seat held back by a weekly planned mark is named by its weekly limit in the line that ends the turn (pi-chains-okq.24.8)", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				{ model: "antigravity/gemini-helium-xhigh", thinking: "high" },
			],
		}),
		plannedAccounts: { antigravity: { resetsAt: inAnHour(), utilization: 98, windowId: "weekly" } },
		failures: { "claude-bridge/opus": "OAuth session expired" },
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, [["claude-bridge", "opus", "high"]]);
	const lines = run.stderr.split("\n").filter((text) => text.includes("is unavailable right now"));

	assert.equal(lines.length, 1, run.stderr);
	assert.match(lines[0], /antigravity .*near its weekly limit/);
	assert.doesNotMatch(lines[0], /antigravity .*five-hour/);
});

test("a second prompt whose only untried seat is cooling from the first makes one failed request and ends with the plain line, not a retry of the seat that failed", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
		failures: {
			"test-a/alpha": "OAuth session expired",
			"test-b/beta": { message: "OAuth session expired", after: 1 },
		},
		settings: { retry: { enabled: false } },
		expectFailure: true,
	});

	assertReached(run, [
		["test-a", "alpha", "high"],
		["test-b", "beta", "max"],
		["test-b", "beta", "max"],
	]);
	const lines = run.stderr.split("\n").filter((text) => text.includes("is unavailable right now"));
	assert.equal(lines.length, 1, run.stderr);
	assert.match(lines[0], /test-a failed recently and is skipped until about \d\d:\d\d UTC/);
	assert.match(lines[0], /test-b failed with: OAuth session expired/);
});

test("a failure that is not a usage limit continues once on the untried seat the router would take, and the notice names that seat", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: chains.work }),
		failures: { "test/alpha": "OAuth session expired" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	const notices = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(notices.length, 1);
	assert.match(notices[0].content ?? "", /continues on test\/beta/);
	assert.doesNotMatch(notices[0].content ?? "", /next seat or entry/);
});

test("a fall after a non-usage error never chooses a seat whose model this Mac lacks", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/nope", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		failures: { "test/alpha": "OAuth session expired" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["test", "alpha", "high"],
		["test", "beta", "max"],
	]);
	const notices = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(notices.length, 1);
	assert.match(notices[0].content ?? "", /continues on test\/beta/);
});

test("a failure that is not a usage limit continues on the seat of a two-seat entry the session's turn gives, and the notice names that seat", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				seatsEntry("terra", SEATS),
			],
		}),
		seatTurns: 1,
		failures: { "claude-bridge/opus": "OAuth session expired" },
		settings: { retry: { enabled: false } },
	});

	assertReached(run, [
		["claude-bridge", "opus", "high"],
		["codex-b", "terra", "high"],
	]);
	const notices = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(notices.length, 1);
	assert.match(notices[0].content ?? "", /continues on codex-b\/terra/);
});

test("a Claude rate-limit warning moves the session to the fallback, and marks no account", () => {
	const limit = limitFor("claude-bridge");

	const warnings = [
		"Claude rate limit warning: 98% used (five_hour)",
		"Claude subscription rate limit reached (five_hour) — resets at 7:30:00 PM",
	];

	for (const warning of warnings) {
		const run = runPi(["-p", "--model", "chain/work", "say hello"], {
			chainsFile: JSON.stringify({ work: chainFor(limit) }),
			failures: { [`${limit.account}/${limit.model}`]: warning },
			settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
		});

		// pi retries the warning on the same model, then the session moves to the fallback. The
		// account is not marked: a warning comes before the account is used up.
		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		assert.deepEqual(run.accounts, {}, warning);
	}
});

test("a used-up account is skipped for every model on it, not only the model that failed", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-a/luna", thinking: "max" },
				{ model: "codex-b/sol", thinking: "high" },
			],
		}),
		failures: { "codex-a/terra": "Codex error: The usage limit has been reached" },
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-b", "sol", "high"],
	]);
	assert.deepEqual(Object.keys(run.accounts), ["codex-a"]);
});

test("a Chains file reordered between two prompts of one session sends the second prompt to the new first entry", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/beta", thinking: "max" },
								{ model: "test/alpha", thinking: "high" },
							],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after the Chains file changes, a missing-model warning shows again at the next read, and a fixed entry is taken up with no restart", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/nope", thinking: "high" },
				{ model: "test/alpha", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/nope", thinking: "high" },
								{ model: "test/beta", thinking: "max" },
							],
						}),
					),
			},
			{
				prompt: "say again",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/alpha", thinking: "high" },
								{ model: "test/beta", thinking: "max" },
							],
						}),
					),
			},
			{ prompt: "say once more" },
		]);

		assertReached(run, [
			["test", "alpha", "max"],
			["test", "beta", "max"],
			["test", "alpha", "high"],
		]);
		const warnings = run.stderr.split("\n").filter((line) => line.includes("which this Mac does not have"));
		assert.equal(warnings.length, 2, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a thinking level changed between two prompts of one session reaches the second prompt", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => rewriteChainsFile(workspace, JSON.stringify({ work: [{ model: "test/alpha", thinking: "max" }] })),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "max"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a seat list changed between two prompts of one session sends the second prompt to the new first seat", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(workspace, JSON.stringify({ work: [seatsEntry("terra", ["codex-b", "codex-a"])] })),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["codex-b", "terra", "high"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a malformed Chains file edit keeps the last good entries and is reported once per change", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello", after: () => rewriteChainsFile(workspace, "{ not json") },
			{ prompt: "say goodbye" },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);
		assert.equal(run.stderr.split("is not valid JSON").length - 1, 1, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role added to the Chains file while a session runs becomes a usable model in that session without a reload", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
							scout: [{ model: "test/beta", thinking: "max" }],
							extra: [{ model: "test/beta", thinking: "medium" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ setModel: { provider: "chain", modelId: "extra" } },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "beta", "medium"],
		]);
		assert.ok(!run.stderr.includes("extra"), run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** The error message of the one request in a run that failed, as the session recorded it. */
const failedRequestMessageOf = (run: PiOutput): string => {
	const failed = run.session.filter((entry) => entry.message?.stopReason === "error");

	assert.equal(failed.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));

	return failed[0].message?.errorMessage ?? "";
};

/** One model in a get_available_models response, as the test reads its provider and id. */
type AvailableModel = { provider?: unknown; id?: unknown };

/** A get_available_models RPC response, as the test reads it back. */
type AvailableModelsRecord = { command?: string; success?: unknown; data?: { models?: Array<AvailableModel> } };

/** The chain role ids one RPC session's model list offered, from its get_available_models response. */
const chainRoleIdsIn = (stdout: string): Array<string> => {
	const records = stdout.split("\n").filter(Boolean).flatMap((line): Array<AvailableModelsRecord> => {
		try {
			const parsed: unknown = JSON.parse(line);

			return isRecordObject<AvailableModelsRecord>(parsed) ? [parsed] : [];
		} catch {
			return [];
		}
	});

	const record = records.find((candidate) => candidate.command === "get_available_models");

	assert.ok(record, "the session never answered get_available_models");
	assert.equal(record.success, true, JSON.stringify(record));
	assert.ok(record.data !== undefined, JSON.stringify(record));
	assert.ok(Array.isArray(record.data.models), JSON.stringify(record));

	return record.data.models.flatMap((model): Array<string> =>
		model.provider === "chain" && typeof model.id === "string" ? [model.id] : [],
	);
};

test("a role removed from the Chains file disappears from the running session's model list while kept roles keep working", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ availableModels: true },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);
		assert.deepEqual(chainRoleIdsIn(run.stdout), ["work"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** Run the one session whose re-read registers an added role through a pi that throws on registration, edits work, removes scout, and lowers claude-bridge's move-at percent to 95. */
const runRegistrationConflict = async (workspace: Workspace): Promise<PiOutput> =>
	await runPiRpcIn(
		workspace,
		[
			{ setModel: { provider: "chain", modelId: "scout" } },
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							accounts: { "claude-bridge": 95 },
							work: [{ model: "claude-bridge/opus", thinking: "high" }],
							extra: [{ model: "test/beta", thinking: "medium" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
			{ availableModels: true },
		],
		{ registrationConflicts: true },
	);

/** The workspace the registration-conflict session starts from: scout on beta, work on alpha, and claude-bridge allowed to 99 percent. */
const makeRegistrationConflictWorkspace = (): Workspace =>
	makeWorkspace({
		chainsFile: JSON.stringify({
			accounts: { "claude-bridge": 99 },
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
		headers: { "claude-bridge/opus": claudeFiveHour(0.96, plannedResetSeconds()) },
	});

test("when pi throws registering an added role after start-up, the same save's edited entries still take effect", async () => {
	const workspace = makeRegistrationConflictWorkspace();

	try {
		const run = await runRegistrationConflict(workspace);

		assertReached(run, [
			["test", "beta", "max"],
			["claude-bridge", "opus", "high"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when pi throws registering an added role after start-up, the same save's move-at percents still take effect", async () => {
	const workspace = makeRegistrationConflictWorkspace();

	try {
		const run = await runRegistrationConflict(workspace);

		assert.deepEqual(Object.keys(run.plannedMarks), ["claude-bridge"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when pi throws registering an added role after start-up, a role the same save removed leaves routing", async () => {
	const workspace = makeRegistrationConflictWorkspace();

	try {
		const run = await runRegistrationConflict(workspace);

		assert.match(failedRequestMessageOf(run), /scout/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when pi throws registering an added role after start-up, a role the same save removed leaves the model list", async () => {
	const workspace = makeRegistrationConflictWorkspace();

	try {
		const run = await runRegistrationConflict(workspace);
		const roleIds = chainRoleIdsIn(run.stdout);

		assert.ok(roleIds.includes("work"), roleIds.join(", "));
		assert.ok(!roleIds.includes("scout"), roleIds.join(", "));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when pi throws registering an added role after start-up, the failure is reported once naming the added role and /reload", async () => {
	const workspace = makeRegistrationConflictWorkspace();

	try {
		const run = await runRegistrationConflict(workspace);
		const reloadReports = run.stderr.split("\n").filter((line) => line.includes('"extra"') && line.includes("/reload"));

		assert.equal(reloadReports.length, 1, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session already on a removed role fails its next request with a message naming the removed role", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "scout" } },
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [["test", "beta", "max"]]);

		assert.match(failedRequestMessageOf(run), /scout/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the routing log records the re-registration when a role is added and a role is removed from the Chains file", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			scout: [{ model: "test/beta", thinking: "max" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
							extra: [{ model: "test/beta", thinking: "medium" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);

		const reloads = readRoutingLog(workspace).filter((line) => line.event === "chains_reloaded");

		assert.equal(reloads.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.match(reloads[0].reason ?? "", /adds role "extra"/);
		assert.match(reloads[0].reason ?? "", /removes role "scout"/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role with an empty list in the Mac's Chains file registers no model and warns about nothing", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			extra: [],
		}),
	});

	try {
		const listed = runPiIn(workspace, ["--list-models", "chain"]);

		assert.deepEqual(listedRoles(listed.stdout), ["work"]);
		assert.ok(!listed.stderr.includes("extra"), listed.stderr);
		assert.ok(!listed.stderr.includes("not a non-empty list"), listed.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role empty in the Mac's Chains file becomes usable when entries are added while a session runs", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			extra: [],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
							extra: [{ model: "test/beta", thinking: "medium" }],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ setModel: { provider: "chain", modelId: "extra" } },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "beta", "medium"],
		]);
		assert.ok(!run.stderr.includes("extra"), run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a role emptied in the Mac's Chains file while a session runs on it fails its next request naming the role", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test/alpha", thinking: "high" }],
			extra: [{ model: "test/beta", thinking: "medium" }],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "extra" } },
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [{ model: "test/alpha", thinking: "high" }],
							extra: [],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [["test", "beta", "medium"]]);

		assert.match(failedRequestMessageOf(run), /extra/);
		assert.ok(!run.stderr.includes("not a non-empty list"), run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a seat that answered last and was removed by a Chains file edit makes the next route start from the top of the Chain", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/beta", thinking: "max" },
								{ model: "opencode-go/flash", thinking: "high" },
							],
						}),
					),
			},
			{ prompt: "say goodbye" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Chains file re-read writes one chains_reloaded line to the routing log", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					rewriteChainsFile(
						workspace,
						JSON.stringify({
							work: [
								{ model: "test/beta", thinking: "max" },
								{ model: "test/alpha", thinking: "high" },
							],
						}),
					),
			},
			{ prompt: "say goodbye" },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "beta", "max"],
			["test", "beta", "max"],
		]);

		const reloads = readRoutingLog(workspace).filter((line) => line.event === "chains_reloaded");
		assert.equal(reloads.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(reloads[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that fell to a lower entry climbs back to the top entry on the person's next message when its mark is removed", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["opencode-go", "flash", "max"]]);
		const session = firstSessionFile(workspace);
		writeAccounts(accountsPath(workspace), {});
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(second, [["codex-a", "terra", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that fell to a lower entry climbs to a top entry whose retry probe is due on the person's next message, and claims the probe", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["opencode-go", "flash", "max"]]);
		const session = firstSessionFile(workspace);
		writeAccounts(accountsPath(workspace), { "codex-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } });
		const startedAt = Date.now();
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(second, [["codex-a", "terra", "high"]]);
		const claimed = Date.parse(second.requests[0].accounts["codex-a"]?.triedAt ?? "");
		assert.ok(claimed >= startedAt, `the account's triedAt was not claimed before its request: ${claimed}`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that fell to a lower entry stays on the seat that answered last while the top entry is still used up and its retry probe is not due", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["opencode-go", "flash", "max"]]);
		const session = firstSessionFile(workspace);
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(second, [["opencode-go", "flash", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("in a seat group, a user message never moves the session to the group's other seat when its own seat still has usage", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [seatsEntry("terra", SEATS), { model: "opencode-go/flash", thinking: "max" }],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["codex-b", "terra", "high"]]);
		const session = firstSessionFile(workspace);
		writeAccounts(accountsPath(workspace), {});
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(second, [["codex-b", "terra", "high"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a continuation request after a tool result climbs back to the top entry when the top entry has usage again", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		probeClearsAccount: "codex-a",
	});

	try {
		const run = runPiIn(workspace, [
			"-p",
			"--model",
			"chain/work",
			"say hello",
			"call the probe tool, then say hello",
		]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
			["codex-a", "terra", "high"],
		]);
		assert.ok(run.requests[1].accounts["codex-a"], "the top entry was still used up when the probe turn began");
		assert.equal(run.requests[2].accounts["codex-a"], undefined, "the top entry had usage again by the continuation");
		const climbs = readRoutingLog(workspace).filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1);
		assert.equal(climbs[0].reason, "continuation");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a turn started by a custom message with triggerTurn climbs back to the top entry when the top entry has usage again", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), {}),
			},
			{ prompt: "/notice" },
		], { notice: true });

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["codex-a", "terra", "high"],
		]);
		const notices = run.session.filter((entry) => entry.type === "custom_message");
		assert.equal(notices.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		const climbs = readRoutingLog(workspace).filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1);
		assert.equal(climbs[0].reason, "continuation");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a direct request climbs back to the top entry when the top entry has usage again", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		// A compaction pi can prepare from this short session: it keeps almost nothing verbatim.
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), {}),
			},
			{ compact: true },
		]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["codex-a", "terra", "high"],
		]);
		const climbs = readRoutingLog(workspace).filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1);
		assert.equal(climbs[0].reason, "direct");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes on a login due its retry clears its used-up mark, and the person's next message is answered on it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test-a/alpha", thinking: "high" }] }),
		// A compaction pi can prepare from this short session: it keeps almost nothing verbatim.
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// The login is marked used up and due its retry probe, as though it was last tried 20 minutes ago.
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			{ compact: true },
			{ prompt: "say again" },
		]);

		// The first answer, pi's compaction summary, and the person's next message all go to the one login.
		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.equal(run.requests[2].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a branch summary pi makes on the seat the Chain chose clears that seat's used-up mark, and the person's next message is answered on it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
		// The top login starts marked and not due, so the first answer comes from the lower entry.
		accounts: { "test-a": inAnHour() },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// Now the top login is due its retry and the login that answered last is held back
				// and not due, so the Chain chooses the top login for the branch summary pi makes.
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) },
						"test-b": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
					}),
			},
			{ branchSummary: true },
			{ prompt: "say again" },
		], { branchSummary: true });

		// The first answer, pi's branch summary, and the person's next message: the summary and
		// the next message go to the top login the Chain chose, not the login that answered last.
		assertReached(run, [
			["test-b", "beta", "max"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "branch_summary").length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(run.requests[2].accounts["test-a"], undefined, "the chosen login's mark was still there when the person's next message arrived");
		assert.ok(run.requests[2].accounts["test-b"], "the login that answered last was cleared instead of the seat the Chain chose");
		assert.deepEqual(Object.keys(run.marks), ["test-b"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction an extension supplies clears the marks of the login and model that answered last (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
		// The top login starts marked and not due, so the first answer comes from the lower entry:
		// that login and model are the ones an extension's summary goes to.
		accounts: { "test-a": inAnHour() },
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// Both logins now carry used-up marks, and the login that answered last also carries
				// an unavailable mark for its model.
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
						"test-b": { resetsAt: inAnHour(), triedAt: minutesAgo(20) },
					}, { unavailable: { "test-b/beta": { triedAt: minutesAgo(20) } } }),
			},
			{ compact: true },
			{ prompt: "say again" },
		], { extensionCompaction: "supply" });

		// The extension's summary request goes straight to the login and model that answered last,
		// outside the router, and the person's next message answers on it again.
		assertReached(run, [
			["test-b", "beta", "max"],
			["test-b", "beta", null],
			["test-b", "beta", "max"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, true, "the compaction did not come from the extension through pi");
		assert.equal(run.requests[2].accounts["test-b"], undefined, "the answering login's used-up mark was still there when the person's next message arrived");
		assert.equal(run.requests[2].unavailable["test-b/beta"], undefined, "the answering seat's unavailable mark was still there when the person's next message arrived");
		assert.ok(run.requests[2].accounts["test-a"], "the other login's mark was cleared instead of the answering login's");
		assert.deepEqual(Object.keys(run.marks), ["test-a"]);
		assert.deepEqual(run.unavailableMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a summary that gets through clears the unavailable mark of the seat that served it as well, each clearing writing its routing line (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test-a/alpha", thinking: "high" }] }),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// The one login is marked used up and due its retry, and its seat is also marked
				// unavailable and due its probe.
				after: () =>
					writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }, { unavailable: { "test-a/alpha": { triedAt: minutesAgo(20) } } }),
			},
			{ compact: true },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.equal(run.requests[2].accounts["test-a"], undefined, "the used-up mark was still there when the person's next message arrived");
		assert.equal(run.requests[2].unavailable["test-a/alpha"], undefined, "the unavailable mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(run.unavailableMarks, {});
		const lines = readRoutingLog(workspace);
		const cleared = lines.filter((line) => line.event === "mark_cleared" && line.from?.account === "test-a" && line.from?.model === "alpha");
		const unavailableCleared = lines.filter((line) => line.event === "unavailable_mark_cleared" && line.from?.account === "test-a" && line.from?.model === "alpha");
		assert.equal(cleared.length, 1, JSON.stringify(lines));
		assert.equal(unavailableCleared.length, 1, JSON.stringify(lines));
		assert.equal(cleared[0].role, "work");
		assert.equal(unavailableCleared[0].role, "work");
		assert.equal(cleared[0].session, sessionIdOfRun(run));
		assert.equal(unavailableCleared[0].session, sessionIdOfRun(run));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction that fails leaves the used-up mark on its login (pi-chains-okq.28.2)", async () => {
	const seededResetsAt = inAnHour();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test-a/alpha", thinking: "high" }] }),
		// The first request answers; the compaction summary request after it fails.
		failures: { "test-a/alpha": { message: "provider overloaded: the server is busy", after: 1 } },
		settings: { retry: { enabled: false }, compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: seededResetsAt, triedAt: minutesAgo(20) } }),
			},
			{ compact: true },
		]);

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(run.marks["test-a"]?.resetsAt, seededResetsAt, "the failed compaction cleared the mark");
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared" && line.from?.account === "test-a").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction cancelled before its summary leaves the used-up mark on its login (pi-chains-okq.28.2)", async () => {
	const seededResetsAt = inAnHour();
	const seededTriedAt = minutesAgo(20);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test-a/alpha", thinking: "high" }] }),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: seededResetsAt, triedAt: seededTriedAt } }),
			},
			{ compact: true },
		], { extensionCompaction: "cancel" });

		// No summary request went out: the compaction was cancelled at its start.
		assertReached(run, [["test-a", "alpha", "high"]]);
		assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.deepEqual(run.marks, { "test-a": { resetsAt: seededResetsAt, triedAt: seededTriedAt } });
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared" && line.from?.account === "test-a").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("in one process with two sessions on two logins, a compaction clears only the summarised session's login (pi-chains-okq.28.2)", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		// Each request to these models carries a held stream event: the first session's
		// compaction summary waits 4 seconds after its event while the second session
		// routes and answers on its own login inside that wait (1.5 seconds).
		streamEvents: { "test-a/alpha": { type: "held" }, "test-b/beta": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 4000, "test-b/beta": 1500 },
	});

	try {
		const run = runTwoSessionsIn(workspace, {}, twoSessionsCompactScript);

		// Each session's first answer, the first session's compaction summary, the second
		// session's answer beside it, and the first session's next message.
		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-b", "beta", "max"],
			["test-a", "alpha", "high"],
			["test-b", "beta", "max"],
			["test-a", "alpha", "high"],
		]);
		assert.deepEqual(run.marks, {});
		// The second login's own clearing landed at its turn's end, while the summary was
		// still in flight; the first login's clearing followed at the compaction's end.
		const clearedAccounts = readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => line.from?.account);
		assert.deepEqual(clearedAccounts, ["test-b", "test-a"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a branch summary an extension supplies clears the marks of the login and model that answered last in the branch being summarized (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
		accounts: { "test-a": inAnHour() },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
						"test-b": { resetsAt: inAnHour(), triedAt: minutesAgo(20) },
					}),
			},
			{ branchSummary: true },
			{ prompt: "say again" },
		], { branchSummary: true, extensionBranchSummary: true });

		// The extension's summary request goes straight to the login and model that answered
		// last in the branch being summarized, and the person's next message answers there again.
		assertReached(run, [
			["test-b", "beta", "max"],
			["test-b", "beta", null],
			["test-b", "beta", "max"],
		]);
		const summaries = run.session.filter((entry) => entry.type === "branch_summary");
		assert.equal(summaries.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(summaries[0].fromHook, true, "the branch summary did not come from the extension through pi");
		assert.equal(run.requests[2].accounts["test-b"], undefined, "the answering login's mark was still there when the person's next message arrived");
		assert.ok(run.requests[2].accounts["test-a"], "the other login's mark was cleared instead of the answering login's");
		assert.deepEqual(Object.keys(run.marks), ["test-a"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes still clears its login when the person switches model while it runs (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		// The summary request is held in flight after its stream event, so the model can be
		// switched to another role while pi's compaction is running.
		streamEvents: { "test-a/alpha": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500 },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			{ compact: true, switchDuring: { provider: "chain", modelId: "scout" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		]);

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.equal(run.requests[2].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
		const cleared = readRoutingLog(workspace).filter((line) => line.event === "mark_cleared" && line.from?.account === "test-a");
		assert.equal(cleared.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(cleared[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction an extension supplies clears the answering login even when that model was hand-picked at compaction time (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test-a/alpha", thinking: "high" }] }),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			// The same physical model, hand-picked: no Chain role is selected when the
			// extension makes its summary on the login that answered last.
			{ setModel: { provider: "test-a", modelId: "alpha" } },
			{ compact: true },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { extensionCompaction: "supply" });

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", null],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, true, "the compaction did not come from the extension through pi");
		assert.equal(run.requests[2].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes on a hand-picked model clears that model's login, not the login that answered earlier (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// Both logins are marked used up and not due, as though just tried.
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
						"test-b": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
					}),
			},
			// The second login's model, hand-picked: pi's own summary goes there, outside the router.
			{ setModel: { provider: "test-b", modelId: "beta" } },
			{ compact: true },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		]);

		// The first answer, pi's summary on the hand-picked model, and the next message on
		// chain/work: it goes to test-b, because only the serving login's mark was cleared
		// by the summary and test-a's mark still holds its login back.
		assert.deepEqual(run.requests.map((request) => [request.provider, request.model]), [
			["test-a", "alpha"],
			["test-b", "beta"],
			["test-b", "beta"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself");
		assert.deepEqual(Object.keys(run.marks), ["test-a"]);
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => line.from?.account), ["test-b"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a branch summary pi makes on a hand-picked model clears that model's login, not the login that answered earlier (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-a/alpha", thinking: "high" },
				{ model: "test-b/beta", thinking: "max" },
			],
		}),
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
						"test-b": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
					}),
			},
			{ setModel: { provider: "test-b", modelId: "beta" } },
			{ branchSummary: true },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { branchSummary: true });

		assert.deepEqual(run.requests.map((request) => [request.provider, request.model]), [
			["test-a", "alpha"],
			["test-b", "beta"],
			["test-b", "beta"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "branch_summary").length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.deepEqual(Object.keys(run.marks), ["test-a"]);
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => line.from?.account), ["test-b"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a direct request another extension makes inside its compaction announcement does not take the summary's seat (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			{ compact: true },
			{ prompt: "say again" },
		], { directInBeforeCompact: true });

		// The first answer, the announcement-time direct request to chain/scout, pi's own
		// summary on this session's login, and the person's next message there.
		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-b", "beta", "max"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => line.from?.account), ["test-a"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the person switches to another role while an extension's failing compaction attempt runs, pi's own summary still clears the login the Chain chose for it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		// Every request to this model is held in flight after its stream event, so the
		// model can be switched while the extension's own attempt is still running:
		// its request, pi's summary after it fails, and the other answers all wait.
		streamEvents: { "test-a/alpha": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500 },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			// The extension's attempt sends its request to the login that answered last and
			// then returns nothing; the switch to chain/scout lands inside that flight.
			// Pi settles its own summary model before the announcement, so its summary
			// still goes to the seat the Chain chooses on chain/work.
			{ compact: true, switchDuring: { provider: "chain", modelId: "scout" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { extensionCompaction: "fail" });

		// The first answer, the extension's failed attempt, pi's own summary, and the
		// person's next message on chain/work all go to the one login.
		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", null],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself after the extension's attempt failed");
		assert.equal(run.requests[3].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the person hand-picks another model while an extension's failing compaction attempt runs, pi's own summary still clears the login the Chain chose for it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		// Every request to this model is held in flight after its stream event, so the
		// model can be hand-picked away while the extension's own attempt is still
		// running: its request, pi's summary after it fails, and the other answers wait.
		streamEvents: { "test-a/alpha": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500 },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			// The extension's attempt sends its request to the login that answered last and
			// then returns nothing; test-b/beta is hand-picked inside that flight. Pi
			// settles its own summary model before the announcement, so its summary still
			// goes to the seat the Chain chooses on chain/work.
			{ compact: true, switchDuring: { provider: "test-b", modelId: "beta" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { extensionCompaction: "fail" });

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", null],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself after the extension's attempt failed");
		assert.equal(run.requests[3].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the person switches to another role while an extension loaded before pi-chains makes a failing compaction attempt, pi's own summary still clears the login the Chain chose for it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		streamEvents: { "test-a/alpha": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500 },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			// The extension is loaded before pi-chains, so its handler runs first and its
			// failing attempt is in flight before pi-chains' handler for this compaction
			// ever runs; the switch to chain/scout lands inside that flight. Pi settled
			// its own summary model before announcing the compaction, on chain/work.
			{ compact: true, switchDuring: { provider: "chain", modelId: "scout" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { extensionCompaction: "fail", extensionCompactionBeforeChains: true });

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", null],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself after the extension's attempt failed");
		assert.equal(run.requests[3].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the person hand-picks another model while an extension loaded before pi-chains makes a failing compaction attempt, pi's own summary still clears the login the Chain chose for it (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		streamEvents: { "test-a/alpha": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500 },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				// test-b is also marked used up and not due: its login served nothing in
				// this compaction, so its mark must still be there at the end.
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) },
						"test-b": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
					}),
			},
			// The extension is loaded before pi-chains, so pi-chains' handler for this
			// compaction runs only after its failing attempt; test-b/beta is hand-picked
			// inside that flight. Pi settled its own summary model before announcing
			// the compaction, on chain/work.
			{ compact: true, switchDuring: { provider: "test-b", modelId: "beta" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { extensionCompaction: "fail", extensionCompactionBeforeChains: true });

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", null],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself after the extension's attempt failed");
		assert.equal(run.requests[3].accounts["test-a"], undefined, "the mark was still there when the person's next message arrived");
		assert.ok(run.requests[3].accounts["test-b"], "the login that served nothing lost its mark");
		assert.deepEqual(Object.keys(run.marks), ["test-b"]);
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes after resuming a session on another role clears the resumed role's login (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const first = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "scout" } },
			{ prompt: "say hello" },
		]);

		assertReached(first, [["test-b", "beta", "max"]]);
		const session = firstSessionFile(workspace);

		writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } });
		// Resumed on chain/work, although the session was left on chain/scout: pi writes
		// no model_change for a resumed session's --model, so the branch's last recorded
		// selection still names scout while pi's summary goes to chain/work.

		const run = await runPiRpcIn(workspace, [
			{ compact: true },
			{ prompt: "say again" },
		], { sessionFile: session, sessionModel: "chain/work" });

		assertReached(run, [
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = readJsonLines<SessionLine>(session).filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(compactions.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes after resuming a session on another hand-picked model clears that model's login, not the login recorded before (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const first = await runPiRpcIn(workspace, [
			{ setModel: { provider: "test-a", modelId: "alpha" } },
			{ prompt: "say hello" },
		]);

		assert.deepEqual(first.requests.map((request) => [request.provider, request.model]), [["test-a", "alpha"]]);
		const session = firstSessionFile(workspace);

		// Resumed hand-picking test-b/beta, although the session was left on test-a/alpha:
		// pi records no model_change for either the resume or a physical-to-physical
		// change, so the branch's last recorded selection still names test-a.
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () =>
					writeAccounts(accountsPath(workspace), {
						"test-a": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
						"test-b": { resetsAt: inAnHour(), triedAt: new Date().toISOString() },
					}),
			},
			{ compact: true },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { sessionFile: session, sessionModel: "test-b/beta" });

		// Pi's summary goes to the hand-picked test-b/beta it settled on; only that
		// login's mark goes, so the next message on chain/work answers there too.
		assert.deepEqual(run.requests.map((request) => [request.provider, request.model]), [
			["test-b", "beta"],
			["test-b", "beta"],
			["test-b", "beta"],
		]);
		const compactions = readJsonLines<SessionLine>(session).filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(compactions.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself");
		assert.deepEqual(Object.keys(run.marks), ["test-a"], "the login that served nothing lost its mark");
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => line.from?.account), ["test-b"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a compaction pi makes after moving in the session tree clears the login of the model still selected (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "scout" } },
			{ prompt: "say hello" },
			{ setModel: { provider: "chain", modelId: "work" } },
			{
				prompt: "say again",
				after: () => writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } }),
			},
			// Back to the first answer: the branch now held ends at the scout answer, so
			// its last recorded selection is scout, although chain/work is still selected.
			{ treeMove: true },
			{ compact: true },
			{ prompt: "say once more" },
		], { branchSummary: true });

		assertReached(run, [
			["test-b", "beta", "max"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = run.session.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the person switches model while an extension loaded before pi-chains fails its compaction attempt on a resumed session, pi's own summary still clears the resumed role's login (pi-chains-okq.28.2)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "test-a/alpha", thinking: "high" }],
			scout: [{ model: "test-b/beta", thinking: "max" }],
		}),
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
		streamEvents: { "test-a/alpha": { type: "held" }, "test-b/beta": { type: "held" } },
		streamEventDelaysByModel: { "test-a/alpha": 2500, "test-b/beta": 2500 },
	});

	try {
		const first = await runPiRpcIn(workspace, [
			{ setModel: { provider: "chain", modelId: "scout" } },
			{ prompt: "say hello" },
		]);

		assertReached(first, [["test-b", "beta", "max"]]);
		const session = firstSessionFile(workspace);

		writeAccounts(accountsPath(workspace), { "test-a": { resetsAt: inAnHour(), triedAt: minutesAgo(20) } });
		// Resumed on chain/work although the session was left on chain/scout, so the
		// branch's recorded selection is stale; the extension loaded before pi-chains
		// makes its attempt on the login that answered last and fails it, and the switch
		// to chain/scout lands inside that flight. Pi settled its summary on chain/work.

		const run = await runPiRpcIn(workspace, [
			{ compact: true, switchDuring: { provider: "chain", modelId: "scout" } },
			{ setModel: { provider: "chain", modelId: "work" } },
			{ prompt: "say again" },
		], { sessionFile: session, sessionModel: "chain/work", extensionCompaction: "fail", extensionCompactionBeforeChains: true });

		assertReached(run, [
			["test-b", "beta", null],
			["test-a", "alpha", "high"],
			["test-a", "alpha", "high"],
		]);
		const compactions = readJsonLines<SessionLine>(session).filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(compactions.map((entry) => entry.type)));
		assert.equal(compactions[0].fromHook, false, "the compaction did not come from pi itself after the extension's attempt failed");
		assert.deepEqual(run.marks, {});
		assert.deepEqual(readRoutingLog(workspace).filter((line) => line.event === "mark_cleared").map((line) => [line.role, line.from?.account]), [["work", "test-a"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pi retry of a request that failed on a lower entry stays on the seat it failed on even when a higher entry has usage again", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		failures: { "opencode-go/flash": { message: "provider overloaded: the server is busy", times: 1 } },
		failureClearsAccount: "codex-a",
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		assert.ok(run.requests[0].accounts["codex-a"], "the top entry was still used up when the failed request began");
		assert.equal(run.requests[1].accounts["codex-a"], undefined, "the top entry had usage again by the retry");
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "climb_back").length, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a continuation does not climb back onto a higher entry whose account carries a live planned mark", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		plannedAccounts: { "codex-a": { resetsAt: inAnHour(), utilization: 99 } },
		probeClearsAccount: "codex-a",
	});

	try {
		const run = runPiIn(workspace, [
			"-p",
			"--model",
			"chain/work",
			"say hello",
			"call the probe tool, then say hello",
		]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(run.requests[2].accounts["codex-a"], undefined, "the top entry's used-up mark was gone by the continuation");
		assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "climb_back").length, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a continuation does not climb back onto a higher entry that is still marked used up but due its retry probe", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		probeAgesAccount: "codex-a",
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		const byContinuation = run.requests[1].accounts["codex-a"];
		assert.ok(byContinuation, "the top entry was still marked used up when the continuation began");
		assert.ok(Date.parse(byContinuation.triedAt) <= Date.now() - 15 * 60_000, "the top entry was due its retry probe by the continuation");
		assert.ok(run.accounts["codex-a"], "the top entry's used-up mark was left in place, not claimed or cleared");
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "climb_back").length, 0);
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "retry_probe").length, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a continuation that climbs back after a non-usage failure on the lower entry writes only the climb_back line, not also a fall_after_error", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		failures: { "opencode-go/flash": { message: "fetch failed: socket reset", after: 1, times: 1 } },
		failureClearsAccount: "codex-a",
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
			["codex-a", "terra", "high"],
		]);
		assert.equal(run.requests[2].accounts["codex-a"], undefined, "the top entry had usage again by the continuation");
		const lines = readRoutingLog(workspace);
		const climbs = lines.filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1, JSON.stringify(lines));
		assert.equal(climbs[0].reason, "continuation");
		assert.deepEqual(climbs[0].from, { account: "opencode-go", model: "flash" });
		assert.deepEqual(climbs[0].to, { account: "codex-a", model: "terra" });
		assert.equal(lines.filter((line) => line.event === "fall_after_error").length, 0, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that falls after its account runs out writes one routing line naming the time, session, role, and the account and model it left and moved to", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		const startedAt = Date.now();
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const falls = readRoutingLog(workspace).filter((line) => line.event === "fall_after_usage_limit");
		assert.equal(falls.length, 1);
		assert.deepEqual(falls[0].from, { account: limit.account, model: limit.model });
		assert.deepEqual(falls[0].to, { account: limit.fallback.account, model: limit.fallback.model });
		assert.equal(falls[0].role, "work");
		const sessionId = run.session.find((entry) => entry.type === "session")?.id;
		assert.ok(sessionId, "the session file names no session id");
		assert.equal(falls[0].session, sessionId);
		const time = Date.parse(falls[0].time);
		assert.ok(time >= startedAt && time <= Date.now(), `the routing line's time ${falls[0].time} is outside the session`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that falls after an error other than a usage limit writes one fall_after_error routing line", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chains.work }),
		failures: { "test/alpha": "fetch failed: socket reset" },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
			["test", "beta", "max"],
		]);
		const falls = readRoutingLog(workspace).filter((line) => line.event === "fall_after_error");
		assert.equal(falls.length, 1);
		assert.deepEqual(falls[0].from, { account: "test", model: "alpha" });
		assert.deepEqual(falls[0].to, { account: "test", model: "beta" });
		assert.equal(falls[0].role, "work");
		assert.deepEqual(run.accounts, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session that climbs back to a higher entry on a new message from the person writes one climb_back routing line", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(first, [["opencode-go", "flash", "max"]]);
		const session = firstSessionFile(workspace);
		writeAccounts(accountsPath(workspace), {});
		const second = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(second, [["codex-a", "terra", "high"]]);
		const climbs = readRoutingLog(workspace).filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1);
		assert.deepEqual(climbs[0].from, { account: "opencode-go", model: "flash" });
		assert.deepEqual(climbs[0].to, { account: "codex-a", model: "terra" });
		assert.equal(climbs[0].role, "work");
		assert.equal(climbs[0].reason, "user");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a mark set on an account that runs out writes one mark_set routing line naming its reset time", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const marks = readRoutingLog(workspace).filter((line) => line.event === "mark_set");
		assert.equal(marks.length, 1);
		assert.deepEqual(marks[0].from, { account: limit.account, model: limit.model });
		assert.equal(marks[0].role, "work");
		assert.ok(marks[0].resetsAt, "the mark_set line names no reset time");
		assertReset(marks[0].resetsAt, limit.reset);
		assert.equal(marks[0].resetsAt, run.accounts[limit.account]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a retry probe claimed on a due account writes one retry_probe routing line naming the account it probes", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [[limit.account, limit.model, "high"]]);
		const probes = readRoutingLog(workspace).filter((line) => line.event === "retry_probe");
		assert.equal(probes.length, 1);
		assert.deepEqual(probes[0].to, { account: limit.account, model: limit.model });
		assert.equal(probes[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a mark cleared when its account answers again writes one mark_cleared routing line", () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		accounts: { [limit.account]: { resetsAt: inAnHour(), triedAt: minutesAgo(20) } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.account, limit.model, "high"],
		]);
		assert.deepEqual(run.accounts, {});
		const cleared = readRoutingLog(workspace).filter((line) => line.event === "mark_cleared");
		assert.equal(cleared.length, 1);
		assert.deepEqual(cleared[0].from, { account: limit.account, model: limit.model });
		assert.equal(cleared[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("routing lines older than 30 days are gone after the next write, and newer lines stay", () => {
	const limit = limitFor("codex-a");
	const dayMs = 24 * 60 * 60 * 1000;
	const oldLine = { time: new Date(Date.now() - 31 * dayMs).toISOString(), event: "seeded_old", session: "earlier", role: "work", from: null, to: null };
	const recentLine = { time: new Date(Date.now() - 29 * dayMs).toISOString(), event: "seeded_recent", session: "earlier", role: "work", from: null, to: null };

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		routingLog: `${JSON.stringify(oldLine)}\n${JSON.stringify(recentLine)}\n`,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [
			[limit.account, limit.model, "high"],
			[limit.fallback.account, limit.fallback.model, "max"],
		]);
		const events = readRoutingLog(workspace).map((line) => line.event);
		assert.ok(!events.includes("seeded_old"), `the 31-day-old line stayed: ${events.join(", ")}`);
		assert.ok(events.includes("seeded_recent"), `the 29-day-old line was dropped: ${events.join(", ")}`);
		assert.ok(events.includes("fall_after_usage_limit"), `the new line was not written: ${events.join(", ")}`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("two sessions in different pi processes write to the same routing log, and neither loses the other's lines", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: chainFor(limitFor("codex-a")),
			scout: chainFor(limitFor("claude-bridge")),
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
			"claude-bridge/opus": limitFor("claude-bridge").message,
		},
	});

	try {
		const [work, scout] = await runPiTogetherIn(workspace, [
			{ args: ["-p", "--model", "chain/work", "say hello"] },
			{ args: ["-p", "--model", "chain/scout", "say hello"] },
		]);

		// Each process fell to its fallback. (Pi may retry a usage-limit error once before the fall,
		// so the test checks where each session ended, not the exact request count.)
		assert.equal(work.requests.at(-1)?.model, "sol", `the work session reached ${JSON.stringify(work.requests)}`);
		assert.equal(scout.requests.at(-1)?.model, "flash", `the scout session reached ${JSON.stringify(scout.requests)}`);
		const lines = readRoutingLog(workspace);
		const falls = lines.filter((line) => line.event === "fall_after_usage_limit");
		assert.equal(falls.length, 2, `the log holds ${lines.map((line) => line.event).join(", ")}`);
		assert.deepEqual(falls.map((line) => line.from?.account).sort((left, right) => String(left).localeCompare(String(right))), ["claude-bridge", "codex-a"]);
		assert.equal(new Set(falls.map((line) => line.session)).size, 2, "both falls name one session, so a line was lost or copied");

		// Each fall's mark line is in the log too. (A count would also catch a mark set twice if a
		// process wrote its mark without the shared file's lock after waiting two seconds for it,
		// which the log rightly records each time.)
		for (const fall of falls) {
			assert.ok(
				lines.some((line) => line.event === "mark_set" && line.from?.account === fall.from?.account),
				`no mark_set line for ${fall.from?.account}`,
			);
		}
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("two sessions in different pi processes marking logins used up at once both leave their marks in the shared file", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: chainFor(limitFor("codex-a")),
			scout: chainFor(limitFor("claude-bridge")),
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
			"claude-bridge/opus": limitFor("claude-bridge").message,
		},
	});

	try {
		const lockPath = `${accountsPath(workspace)}.lock`;

		// Hold the shared file's lock before either session starts: a session that respects the
		// lock waits at this folder instead of writing its mark, and its two-second wait runs
		// from its refusal, after its first request. Without the lock both marks land while it
		// stands, and the read below catches them.
		mkdirSync(lockPath, { recursive: true });

		const running = runPiTogetherIn(workspace, [
			{ args: ["-p", "--model", "chain/work", "say hello"] },
			{ args: ["-p", "--model", "chain/scout", "say hello"] },
		]);

		await waitForTestCondition("both sessions made their first request", () =>
			existsSync(join(workspace.dir, "requests-0.jsonl")) && existsSync(join(workspace.dir, "requests-1.jsonl")),
		);

		// Give each refusal time to reach its mark write, where the lock is waited on.
		await sleep(300);

		const marksWhileLocked = readMarks(accountsPath(workspace));

		rmSync(lockPath, { recursive: true, force: true });

		const [work, scout] = await running;

		assert.equal(work.requests.at(-1)?.model, "sol", `the work session reached ${JSON.stringify(work.requests)}`);
		assert.equal(scout.requests.at(-1)?.model, "flash", `the scout session reached ${JSON.stringify(scout.requests)}`);
		assert.deepEqual(Object.keys(marksWhileLocked), [], "a mark was written while the lock was held");

		// Read back after both processes have finished: each session's mark stands in the
		// shared file, and no lock folder is left beside it.
		assert.deepEqual(Object.keys(readMarks(accountsPath(workspace))).sort(), ["claude-bridge", "codex-a"]);
		assert.equal(existsSync(lockPath), false, "no lock folder is left beside the shared file");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a TUI session writes the routing log and nothing to stderr", async () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", `answered by ${limit.fallback.model}`);
		assert.equal(run.requests[0].model, limit.model);
		assert.equal(run.requests.at(-1)?.model, limit.fallback.model);
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "mark_set").length, 1);
		assert.equal(lines.filter((line) => line.event === "fall_after_usage_limit").length, 1);
		// The terminal carries stderr too, so a report there would be in this output beside the answer.
		assert.ok(!run.stdout.includes("chains:"), `the TUI session reported on stderr: ${run.stdout.slice(-500)}`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** The reset time a planned test's headers name, two hours out, in epoch seconds as the providers send it. */
const plannedResetSeconds = (): number => Math.floor((Date.now() + 2 * HOUR_MS) / 1000);

/** One Claude unified window's headers, named by its window ("5h" or "7d"): utilization as a fraction, and its reset time. */
const claudeWindow = (windowName: string, utilization: number, resetSeconds: number) => ({
	headers: {
		[`anthropic-ratelimit-unified-${windowName}-utilization`]: String(utilization),
		[`anthropic-ratelimit-unified-${windowName}-reset`]: String(resetSeconds),
	},
});

/** A Claude account's 5-hour headers: utilization as a fraction, and its reset time. */
const claudeFiveHour = (utilization: number, resetSeconds: number) => claudeWindow("5h", utilization, resetSeconds);

/** A Claude account's 7-day (weekly) headers: utilization as a fraction, and its reset time. */
const claudeWeekly = (utilization: number, resetSeconds: number) => claudeWindow("7d", utilization, resetSeconds);

/** A Codex account's headers for one window, in the slot named, as a percent with its length and reset. */
const codexWindow = (slot: string, usedPercent: number, windowMinutes: number, resetSeconds: number) => ({
	headers: {
		[`x-codex-${slot}-used-percent`]: String(usedPercent),
		[`x-codex-${slot}-window-minutes`]: String(windowMinutes),
		[`x-codex-${slot}-reset-at`]: String(resetSeconds),
	},
});

const claudeChain = JSON.stringify({
	work: [
		{ model: "claude-bridge/opus", thinking: "high" },
		{ model: "opencode-go/flash", thinking: "max" },
	],
});

const openCodeGoChain = JSON.stringify({
	work: [
		{ model: "opencode-go/flash", thinking: "max" },
		{ model: "claude-bridge/opus", thinking: "high" },
	],
});

/**
 * An OpenCode Go usage-service payload, as GET /inference/go/v1/usage returns it: a rolling
 * 5-hour meter beside the weekly and monthly ones, each a percent spent with its reset time.
 */
const openCodeGoUsage = (rollingPercent: number, resetsAt: string, weeklyPercent = 0, weeklyResetsAt: string = resetsAt, monthlyPercent = 0) => ({
	usage: {
		rolling: { status: "ok", percent: rollingPercent, resetsAt },
		weekly: { status: "ok", percent: weeklyPercent, resetsAt: weeklyResetsAt },
		monthly: { status: "ok", percent: monthlyPercent, resetsAt },
	},
});

test("a Claude answer whose 7-day window is at 99 percent but its 5-hour window at 10 percent writes no planned mark, and the session stays on that account", () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.1, fiveHourResetSeconds).headers, ...claudeWeekly(0.99, weeklyResetSeconds).headers },
			},
		},
	});

	assertReached(run, [
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("a Claude answer at 99 percent of its week with its five-hour window missing from the reply writes no planned mark, and the person's next message stays on that account (pi-chains-okq.24.8)", () => {
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: claudeChain,
		headers: {
			// Only the weekly window arrives: no five-hour header at all, as a reply that leaves it out does.
			"claude-bridge/opus": claudeWeekly(0.99, weeklyResetSeconds),
		},
	});

	assertReached(run, [
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("a Claude answer at 95 percent of its 5-hour window writes a planned mark, the same turn stays on that account, and the person's next message goes to the next entry", () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, resetSeconds) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		// The request after the tool result stays on the marked account, finishing the turn there;
		// the next message from the person goes to the next entry.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["claude-bridge"]);
		assert.ok(
			Math.abs(Date.parse(run.plannedMarks["claude-bridge"].resetsAt) - resetSeconds * 1000) < 1000,
			`the planned mark's reset ${run.plannedMarks["claude-bridge"].resetsAt} is not the header's reset time`,
		);
		const sets = readRoutingLog(workspace).filter((line) => line.event === "planned_mark_set");
		assert.equal(sets.length, 1);
		assert.deepEqual(sets[0].from, { account: "claude-bridge", model: "opus" });
		assert.equal(sets[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 94 percent of its 5-hour window writes no planned mark, and the session stays on that account", () => {
	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.94, plannedResetSeconds()) },
	});

	assertReached(run, [
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("a Codex answer at 90 percent of its 300-minute window writes a planned mark, the same turn stays on that account, and the next message goes to the next entry", () => {
	const resetSeconds = plannedResetSeconds();

	// The 300-minute window sits in secondary behind a weekly window in primary, so choosing
	// by position instead of by length would read the weekly window and miss the move.
	const headers = {
		headers: {
			...codexWindow("primary", 95, 10_080, resetSeconds).headers,
			...codexWindow("secondary", 90, 300, resetSeconds).headers,
		},
	};

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-a/terra": headers },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
		assert.ok(
			Math.abs(Date.parse(run.plannedMarks["codex-a"].resetsAt) - resetSeconds * 1000) < 1000,
			`the planned mark's reset ${run.plannedMarks["codex-a"].resetsAt} is not the header's reset time`,
		);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned mark on one seat of a group keeps the turn on that seat, and the next message moves to the same model on the next seat", () => {
	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			work: [seatsEntry("terra", SEATS), { model: "opencode-go/flash", thinking: "max" }],
		}),
		headers: { "codex-a/terra": codexWindow("primary", 92, 300, plannedResetSeconds()) },
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
		["codex-b", "terra", "high"],
	]);
	assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
});

test("a Codex answer carrying only a weekly window in primary at 95 percent writes no planned mark", () => {
	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-a/terra": codexWindow("primary", 95, 10_080, plannedResetSeconds()) },
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("an OpenCode Go answer at 95 percent of its rolling 5-hour window writes a planned mark for the opencode-go account, the same turn stays on that account, and the person's next message goes to the next entry", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(95, resetsAt),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		// The request after the tool result stays on the marked account, finishing the turn there;
		// the next message from the person goes to the next entry.
		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["opencode-go"]);
		assert.ok(
			Math.abs(Date.parse(run.plannedMarks["opencode-go"].resetsAt) - Date.parse(resetsAt)) < 1000,
			`the planned mark's reset ${run.plannedMarks["opencode-go"].resetsAt} is not the usage service's reset time`,
		);
		assert.equal(run.plannedMarks["opencode-go"].utilization, 95);
		const sets = readRoutingLog(workspace).filter((line) => line.event === "planned_mark_set");
		assert.equal(sets.length, 1);
		assert.deepEqual(sets[0].from, { account: "opencode-go", model: "flash" });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an OpenCode Go answer at 94 percent of its rolling 5-hour window writes no planned mark, and the session stays on that account", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(94, resetsAt),
	});

	assertReached(run, [
		["opencode-go", "flash", "max"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("OpenCode Go's weekly and monthly meters at 100 percent write no planned mark", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(10, resetsAt, 100, resetsAt, 100),
	});

	assertReached(run, [
		["opencode-go", "flash", "max"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(run.plannedMarks, {});
});

test("an OpenCode Go answer that carries no reading changes nothing and reports nothing", () => {
	const workspace = makeWorkspace({ chainsFile: openCodeGoChain });

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"]);

		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(run.plannedMarks, {});
		assert.deepEqual(readRoutingLog(workspace), []);
		assert.ok(!run.stderr.includes("chains:"), `the session reported a problem no reading caused: ${run.stderr}`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an OpenCode Go account under another name is known by its models' base URL: at 95 percent of its rolling window it writes a planned mark for that account, and the next message goes to the next entry", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "opencode-go-b/flash", thinking: "max" },
				{ model: "claude-bridge/opus", thinking: "high" },
			],
		}),
		openCodeGoUsage: openCodeGoUsage(95, resetsAt),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		assertReached(run, [
			["opencode-go-b", "flash", "max"],
			["opencode-go-b", "flash", "max"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["opencode-go-b"]);
		assert.equal(run.plannedMarks["opencode-go-b"].utilization, 95);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when OpenCode Go's usage service never answers, the session finishes its turn without waiting on it", () => {
	const startedAt = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: openCodeGoChain,
		openCodeGoUsageHangs: true,
	});

	const elapsedMs = Date.now() - startedAt;

	assertReached(run, [
		["opencode-go", "flash", "max"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(run.plannedMarks, {});
	// A session that waited on the service would take its 8 seconds (or a 5-second timeout on top
	// of this process's roughly one second); one that never waits finishes in about a second.
	assert.ok(elapsedMs < 4000, `the session took ${elapsedMs}ms with a usage service that never answers`);
});

test("when OpenCode Go's usage service answers after the session's last answer, the run still exits 0 promptly", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
	const startedAt = Date.now();

	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(10, resetsAt, 100, resetsAt, 100),
		openCodeGoUsageDelayMs: 2500,
	});

	const elapsedMs = Date.now() - startedAt;

	assertReached(run, [
		["opencode-go", "flash", "max"],
		["opencode-go", "flash", "max"],
	]);
	// The run's exit status is 0 (runPi asserts it): a reading applied through the finished
	// session's stale context used to escape as an unhandled rejection and exit 1. And the
	// session does not wait out the service's delay once it is done: shutdown aborts the fetch.
	assert.ok(elapsedMs < 4000, `the run took ${elapsedMs}ms with a usage service answering 2500ms late`);
});

/** One stand-in `muse usage --json` reply: its five-hour window at the percent given, resetting then, as the captured fixture in tests/usage.test.ts shapes it. */
const musePayload = (percent: number, resetsAtMs: number) => ({
	allowance: {
		window: { usedPercent: percent, resetsAtMs },
		weekly: { usedPercent: 0, resetsAtMs },
		tier: "Muse Code Everyday Usage",
	},
});

test("with no snapshot file present, a session on Muse Code at its percent asks pi-cached-compaction and moves to the next seat (pi-chains-okq.24.6)", async () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "meta-muse/muse-ember-1.1", thinking: "high" },
				{ model: "claude-bridge/opus", thinking: "high" },
			],
		}),
		museUsage: musePayload(10, resetsAtMs),
		silentLogins: ["meta-muse"],
	});

	try {
		// No other program's snapshot stands anywhere in this workspace: the moves below come
		// from the usage reader running the stand-in muse alone.
		assert.equal(existsSync(join(workspace.home, ".local", "state", "bars", "usage-bar.json")), false);

		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{
				waitMs: 1000,
				after: () => {
					assert.ok(workspace.museUsageFile);
					writeFileSync(workspace.museUsageFile, JSON.stringify(musePayload(95, resetsAtMs)));
					ageSavedReaderLogin(workspace, "muse");
				},
			},
			{ prompt: "say again" },
			{ waitMs: 1000 },
			{ prompt: "say once more" },
		], { beforeModelChange: "record" });

		assertReached(run, [
			["meta-muse", "muse-ember-1.1", "high"],
			["meta-muse", "muse-ember-1.1", "high"],
			["claude-bridge", "opus", "high"],
		]);
		const events = eventsHeardIn(workspace);

		assert.equal(events.length, 1, JSON.stringify(events));
		assert.deepEqual(events[0].from, { provider: "meta-muse", id: "muse-ember-1.1" });
		assert.deepEqual(events[0].to, { provider: "claude-bridge", id: "opus" });
		assert.deepEqual(Object.keys(run.plannedMarks), ["meta-muse"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a print-mode session on Muse Code learns its usage and the next print run moves to the next seat (pi-chains-okq.24.6)", () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "meta-muse/muse-ember-1.1", thinking: "high" },
				{ model: "claude-bridge/opus", thinking: "high" },
			],
		}),
		museUsage: musePayload(97, resetsAtMs),
		silentLogins: ["meta-muse"],
		probeDelayMs: 2000,
	});

	try {
		assert.equal(existsSync(join(workspace.home, ".local", "state", "bars", "usage-bar.json")), false);

		// No screen and no idle wait: the check due at session start runs beside the first
		// answer — here a probe tool call between two Muse answers, as a real answer's
		// latency gives it time — and saves its number before the run ends, even though
		// those requests, made before any number was known, still go to Muse Code. A check
		// started only at the settle would be stopped by shutdown before it saved anything.
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"]);

		assertReached(first, [
			["meta-muse", "muse-ember-1.1", "high"],
			["meta-muse", "muse-ember-1.1", "high"],
		]);

		const saved: unknown = JSON.parse(readFileSync(readerStatePathOf(workspace), "utf8"));

		assert.ok(isJsonObject(saved) && "logins" in saved && isJsonObject(saved.logins) && "muse" in saved.logins);

		const museLogin: unknown = saved.logins.muse;

		assert.ok(isJsonObject(museLogin) && "windows" in museLogin && Array.isArray(museLogin.windows));

		const windows: Array<unknown> = museLogin.windows;
		const fiveHour = windows.find((window) => isJsonObject(window) && "id" in window && window.id === "five_hour");

		assert.ok(isJsonObject(fiveHour) && "percentUsed" in fiveHour);
		assert.equal(fiveHour.percentUsed, 97);

		// The next print run reads that saved number before its first request and moves.
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(second, [["claude-bridge", "opus", "high"]]);
		assert.deepEqual(Object.keys(second.plannedMarks), ["meta-muse"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** One stand-in `agy usage --json` reply: its weekly bucket at the percent given, resetting then, as the captured fixture in tests/usage.test.ts shapes it. */
const agyPayload = (percentUsed: number, resetsAtMs: number) => ({
	status: "SUCCESS",
	command: {
		name: "usage",
		data: {
			groups: [
				{
					name: "Gemini Models",
					buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 - percentUsed / 100, reset_time: new Date(resetsAtMs).toISOString() }],
				},
			],
		},
	},
});

const geminiChain = (accounts?: Record<string, number>): string => {
	const work = [
		{ model: "antigravity/gemini-helium-xhigh", thinking: "high" },
		{ model: "claude-bridge/opus", thinking: "high" },
	];

	return accounts === undefined ? JSON.stringify({ work }) : JSON.stringify({ work, accounts });
};

test("a session on Gemini at 98 percent of its week asks pi-cached-compaction and moves to the next seat, its planned mark naming the weekly window (pi-chains-okq.24.8)", () => {
	const resetsAtMs = Date.now() + 3 * 24 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: geminiChain(),
		agyUsage: agyPayload(98, resetsAtMs),
		silentLogins: ["antigravity"],
		probeDelayMs: 2000,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], { beforeModelChange: "record" });

		assertReached(run, [
			["antigravity", "gemini-helium-xhigh", "high"],
			["antigravity", "gemini-helium-xhigh", "high"],
			["claude-bridge", "opus", "high"],
		]);
		const events = eventsHeardIn(workspace);

		assert.equal(events.length, 1, JSON.stringify(events));
		assert.deepEqual(events[0].from, { provider: "antigravity", id: "gemini-helium-xhigh" });
		assert.deepEqual(events[0].to, { provider: "claude-bridge", id: "opus" });
		assert.deepEqual(Object.keys(run.plannedMarks), ["antigravity"]);
		assert.equal(run.plannedMarks.antigravity.utilization, 98);
		assert.equal(run.plannedMarks.antigravity.windowId, "weekly");
		const notes = run.session.filter((entry) => entry.type === "custom_message");

		assert.equal(notes.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.match(notes[0].content ?? "", /antigravity/);
		assert.match(notes[0].content ?? "", /98% of its weekly window/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session on Gemini at 97 percent of its week stays on that login and writes no planned mark (pi-chains-okq.24.8)", () => {
	const resetsAtMs = Date.now() + 3 * 24 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: geminiChain(),
		agyUsage: agyPayload(97, resetsAtMs),
		silentLogins: ["antigravity"],
		probeDelayMs: 2000,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);

		assertReached(run, [
			["antigravity", "gemini-helium-xhigh", "high"],
			["antigravity", "gemini-helium-xhigh", "high"],
			["antigravity", "gemini-helium-xhigh", "high"],
		]);
		assert.deepEqual(run.plannedMarks, {});

		// The check really landed with its 97 percent, so staying is the threshold at work, not a number never read.
		const saved: unknown = JSON.parse(readFileSync(readerStatePathOf(workspace), "utf8"));

		assert.ok(isJsonObject(saved) && "logins" in saved && isJsonObject(saved.logins) && "gemini" in saved.logins);

		const geminiLogin: unknown = saved.logins.gemini;

		assert.ok(isJsonObject(geminiLogin) && "windows" in geminiLogin && Array.isArray(geminiLogin.windows));

		const weekly = geminiLogin.windows.find((window) => isJsonObject(window) && "id" in window && window.id === "weekly");

		assert.ok(isJsonObject(weekly) && "percentUsed" in weekly);
		assert.equal(weekly.percentUsed, 97);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("with 90 set for the Gemini login in the Chains file, a session at 90 percent of its week moves to the next seat (pi-chains-okq.24.8)", () => {
	const resetsAtMs = Date.now() + 3 * 24 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: geminiChain({ antigravity: 90 }),
		agyUsage: agyPayload(90, resetsAtMs),
		silentLogins: ["antigravity"],
		probeDelayMs: 2000,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);

		assertReached(run, [
			["antigravity", "gemini-helium-xhigh", "high"],
			["antigravity", "gemini-helium-xhigh", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["antigravity"]);
		assert.equal(run.plannedMarks.antigravity.utilization, 90);
		assert.equal(run.plannedMarks.antigravity.windowId, "weekly");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Gemini login held back by a weekly planned mark is used again when a later good reader check reads lower (pi-chains-okq.24.8)", () => {
	const resetsAtMs = Date.now() + 3 * 24 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: geminiChain(),
		plannedAccounts: { antigravity: { resetsAt: new Date(resetsAtMs).toISOString(), utilization: 98, windowId: "weekly" } },
		readerUsage: readerUsageFile({
			gemini: readerSavedLogin("gemini", ["antigravity"], [readerWindow("weekly", 10, resetsAtMs)]),
		}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [["antigravity", "gemini-helium-xhigh", "high"]]);
		assert.deepEqual(run.plannedMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a saved reader number at the percent keeps the login skipped while its checks fail (pi-chains-okq.24.6)", () => {
	const resetsAt = Date.now() + 2 * HOUR_MS;
	const checkedAt = Date.now() - 10 * 60_000;

	// The saved shape a failed check leaves behind: the last good numbers kept with their own
	// time, and the failure recorded beside them. No usage payload stands, so every check
	// the reader runs in this session fails.
	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		readerUsage: readerUsageFile({
			"opencode-go": {
				...readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 96, resetsAt, checkedAt)], checkedAt),
				check: { state: "failed", checkedAt: Date.now() - 60_000, reason: "the provider could not be reached" },
			},
		}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say again"]);

		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["opencode-go"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a later good reader check below the percent ends a saved number's hold (pi-chains-okq.24.6)", async () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "meta-muse/muse-ember-1.1", thinking: "high" },
				{ model: "claude-bridge/opus", thinking: "high" },
			],
		}),
		museUsage: musePayload(95, resetsAtMs),
		silentLogins: ["meta-muse"],
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ waitMs: 1000 },
			{
				prompt: "say again",
				after: () => {
					assert.ok(workspace.museUsageFile);
					writeFileSync(workspace.museUsageFile, JSON.stringify(musePayload(10, resetsAtMs)));
					ageSavedReaderLogin(workspace, "muse");
				},
			},
			{ prompt: "say once more" },
			{ waitMs: 1000 },
			{ prompt: "say goodbye" },
		], { beforeModelChange: "record" });

		// The first answer is on Muse Code, the check that settles during the wait puts it at
		// 95 percent, and the next two messages go to the next entry. The check after the
		// third message reads 10 percent, so the fourth climbs back to Muse Code.
		assertReached(run, [
			["meta-muse", "muse-ember-1.1", "high"],
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["meta-muse", "muse-ember-1.1", "high"],
		]);
		assert.deepEqual(run.plannedMarks, {});
		assert.equal(eventsHeardIn(workspace).length, 1, JSON.stringify(eventsHeardIn(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in provider part added to the reader gives its login a footer number with no change in the Chain extension (pi-chains-okq.24.14)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "standin-a/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		standinUsage: { percentUsed: 42, resetsAt },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by alpha", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mstandin-a 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in provider part added to the reader moves the next message early with no change in the Chain extension (pi-chains-okq.24.14)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "standin-a/alpha", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		standinUsage: { percentUsed: 96, resetsAt },
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitMs: 1000 }, { prompt: "say again" }]);

		assertReached(run, [
			["standin-a", "alpha", "high"],
			["test", "beta", "max"],
		]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["standin-a"]);
		assert.equal(run.plannedMarks["standin-a"].utilization, 96);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in provider part added to the reader gives its hand-picked login a footer number and a planned mark with no change in the Chain extension (pi-chains-okq.24.14)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		standinUsage: { percentUsed: 96, resetsAt },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "standin-a/alpha"], "say hello", "answered by alpha", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mstandin-a 5h 96% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
		assert.deepEqual(Object.keys(run.plannedMarks), ["standin-a"]);
		assert.equal(run.plannedMarks["standin-a"].utilization, 96);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked OpenCode Go model with no auth.json entry shows usage unknown in gray, as before (pi-chains-okq.24.14)", async () => {
	// No auth.json stands in this workspace, and the reader finds the login's key in
	// neither models.json nor the OPENCODE_API_KEY environment variable either: with
	// its key found nowhere it stays account-only, under the name its base URL gave it.
	const workspace = makeWorkspace({ recordStatus: true });

	try {
		const run = await runPiTuiIn(workspace, ["--model", "opencode-go/flash"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), "\u001b[90mopencode-go 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked OpenRouter model shows no usage status, as before, because a balance is never a footer window (pi-chains-okq.24.14)", async () => {
	const workspace = makeWorkspace({ recordStatus: true });

	writeFileSync(join(workspace.agentDir, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: "sk-or-test-key" } }));

	try {
		const run = await runPiTuiIn(workspace, ["--model", "openrouter/alpha"], "say hello", "answered by alpha", { recordStatus: true, tuiSettleMs: 300 });
		const published = statusRecordsOf(run, "chains-usage").map((record) => record.text);

		assert.ok(published.length > 0 && published.every((text) => text === null), JSON.stringify(published));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a provider speaking a stand-in part's API with no login of its own gets none of that part's numbers (pi-chains-okq.24.14)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		standinUsage: { percentUsed: 42, resetsAt },
		recordStatus: true,
	});

	// The stand-in part has two logins here; other-b (registered beside it, speaking its
	// API, with no login entry) must not be credited with either one's numbers.
	writeFileSync(
		join(workspace.agentDir, "auth.json"),
		JSON.stringify({
			"standin-a": { type: "api_key", key: "test-key" },
			"standin-b": { type: "api_key", key: "test-key" },
		}),
	);

	try {
		const run = await runPiTuiIn(workspace, ["--model", "other-b/alpha"], "say hello", "answered by alpha", { recordStatus: true, tuiSettleMs: 300 });
		const published = statusRecordsOf(run, "chains-usage").map((record) => record.text);

		assert.ok(published.length > 0 && published.every((text) => text === null), JSON.stringify(published));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an OpenCode Go login held at 96 percent by a saved reader number is checked when a session asks and used again at 10 (pi-chains-okq.24.14)", async () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;
	const resetsAt = new Date(resetsAtMs).toISOString();
	const checkedAt = Date.now() - 10 * 60_000;

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		readerUsage: readerUsageFile({
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 96, resetsAtMs, checkedAt)], checkedAt),
		}),
		openCodeGoUsage: openCodeGoUsage(10, resetsAt),
		// The service answers late, so the check the first ask starts cannot land before the first
		// request is routed past the held login; it lands during the wait between messages.
		openCodeGoUsageDelayMs: 2500,
	});

	try {
		const run = await runPiRpcIn(workspace, [{ prompt: "say hello" }, { waitMs: 3500 }, { prompt: "say again" }]);

		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(run.plannedMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an old low saved reader number clears no planned mark and starts nothing (pi-chains-okq.24.6)", () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
	const checkedAt = Date.now() - 10 * 60_000;

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		plannedAccounts: { "opencode-go": { resetsAt, utilization: 96 } },
		readerUsage: readerUsageFile({
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 10, Date.parse(resetsAt), checkedAt)], checkedAt),
		}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say again"]);

		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(run.plannedMarks, { "opencode-go": { resetsAt, utilization: 96 } });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("Claude's saved reader number is not applied to a third-party login whose models speak the Anthropic API (pi-chains-okq.24.6)", () => {
	const resetsAt = Date.now() + 2 * HOUR_MS;

	// test-c speaks anthropic-messages like Claude does, but it is not Claude's login: the
	// reader knows Claude only as anthropic/claude-bridge, so Claude's saved 97% must not
	// hold test-c back or mark it planned.
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "test-c/alpha", thinking: "high" },
				{ model: "codex-b/sol", thinking: "high" },
			],
		}),
		readerUsage: readerUsageFile({
			claude: readerSavedLogin("claude", ["anthropic", "claude-bridge"], [readerWindow("five_hour", 97, resetsAt)]),
		}),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		assertReached(run, [["test-c", "alpha", "high"]]);
		assert.deepEqual(run.plannedMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("Escape during a run is not held up by a usage check that never answers (pi-chains-okq.24.6)", async () => {
	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsageHangs: true,
		probeDelayMs: 4000,
	});

	try {
		const startedAt = Date.now();
		const run = await runPiRpcIn(workspace, [{ prompt: "call the probe tool, then say hello", abortAfterMs: 1000 }]);
		const elapsedMs = Date.now() - startedAt;

		assertReached(run, [["opencode-go", "flash", "max"]]);
		// The abort lands about a second in, during the probe tool's four-second wait and with
		// the hanging check still open beside the turn: a session whose Escape waited on that
		// check would take the check's eight seconds on top of this process's startup.
		assert.ok(elapsedMs < 5000, `the aborted run took ${elapsedMs}ms with a hanging usage check`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a second session on an account with a planned mark moves on its next request with no reading of its own, and a new message never climbs back onto it", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.97, plannedResetSeconds()) },
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		// The first turn finishes on the marked account; the next message goes to the next entry.
		assertReached(first, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.deepEqual(Object.keys(first.plannedMarks), ["claude-bridge"]);
		const session = firstSessionFile(workspace);
		// A new session on the same Mac has no reading of its own, but sees the planned mark.
		const second = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(second, [["opencode-go", "flash", "max"]]);
		// The first session, now on the fallback, does not climb back onto the marked account
		// on a new message from the person.
		const resumed = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "say again"]);
		assertReached(resumed, [["opencode-go", "flash", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when no other seat or entry may take the request, the session keeps using an account with a planned mark and does not fail", () => {
	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high" }] }),
		headers: { "claude-bridge/opus": claudeFiveHour(0.99, plannedResetSeconds()) },
	});

	assertReached(run, [
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
	]);
	assert.deepEqual(Object.keys(run.plannedMarks), ["claude-bridge"]);
});

test("a later reading below the threshold from that account clears its planned mark, and setting and clearing each write one routing line", () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high" }] }),
		headers: {
			"claude-bridge/opus": [claudeFiveHour(0.96, resetSeconds), claudeFiveHour(0.1, resetSeconds)],
		},
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"]);
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.deepEqual(run.plannedMarks, {});
		const lines = readRoutingLog(workspace);
		assert.equal(lines.filter((line) => line.event === "planned_mark_set").length, 1, JSON.stringify(lines));
		assert.equal(lines.filter((line) => line.event === "planned_mark_cleared").length, 1, JSON.stringify(lines));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned mark whose reset time has passed is cleared, writes one planned_mark_cleared line, and the account may take the request again", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		plannedAccounts: { "claude-bridge": { resetsAt: new Date(Date.now() - 60_000).toISOString(), utilization: 99 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		assert.deepEqual(run.plannedMarks, {});
		const cleared = readRoutingLog(workspace).filter((line) => line.event === "planned_mark_cleared");
		assert.equal(cleared.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.deepEqual(cleared[0].from, { account: "claude-bridge", model: "opus" });
		assert.equal(cleared[0].role, "work");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned mark never gets a retry probe", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		plannedAccounts: { "claude-bridge": { resetsAt: inAnHour(), utilization: 99 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "retry_probe").length, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a used-up mark on an account wins over a planned one: with nowhere else to go, the session fails as used up instead of using the account", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high" }] }),
		accounts: { "claude-bridge": inAnHour() },
		plannedAccounts: { "claude-bridge": { resetsAt: inAnHour(), utilization: 99 } },
		expectFailure: true,
	});

	assert.deepEqual(run.requests, []);
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /chain\/work is used up/);
});

test("when its turn ends and the session settles, a session past its threshold compacts through pi on the account that answered last, with the cached-compaction add-on loaded, before the person's next message goes to the next entry", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 5000,
		probeDelayMs: 250,
		// Keep only the last exchange verbatim, so pi has something before it to compact even
		// in this short test conversation, and put the conversation over the add-on's minimum:
		// at the 140,000-token default this few thousand tokens would just move.
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 }, cachedCompaction: { minContextTokens: 1000 } },
	});

	try {
		// The first turn makes two requests (a probe call and its continuation), so the add-on's
		// captured request names the physical model it answered on, as a later request in a turn
		// leaves it in a live pane. The one-request form beside this test takes the same cached
		// path at the same level: the bridge capture names the physical model at message_start
		// and the add-on records the turn's thinking level from the final assistant message at
		// message_end, because the bridge provider never calls onPayload and its capture carries
		// no payload level to read back. That recording is the add-on's own fix, in its project
		// (pi-chains-okq.7); pi-chains routes each request and does not report the routed
		// level as the session level.
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "call the probe tool, then say goodbye"], { cachedCompaction: true });
		// The third request is the add-on's compaction summary, sent to the account that answered
		// last, before the person's next message goes to the next entry.
		// The compaction summary goes out at the turn's last request's thinking level (high),
		// not at the session's off: the level is what the warm cache was written with.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		const compaction = assertCachedCompactionOnClaudeBridge(run, workspace);
		const compactionIndex = run.session.indexOf(compaction);
		const userMessages = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "user");

		// The compaction belongs to the settled end of the first turn: it lands before the
		// person's next message is even in the session, while the cache is still warm.
		assert.ok(compactionIndex < run.session.indexOf(userMessages[1]), "the compaction did not happen when the first turn ended");

		const answeredByNext = run.session.findIndex(
			(entry) => entry.type === "message" && entry.message?.role === "assistant" && entry.message?.provider === "opencode-go",
		);

		assert.ok(answeredByNext > compactionIndex, "the next entry answered before the compaction");

		assert.match(run.stdout, /answered by flash/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session whose first turn makes one request compacts through the add-on at that turn's thinking level when it settles, before the person's next message goes to the next entry", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 5000,
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 }, cachedCompaction: { minContextTokens: 1000 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { cachedCompaction: true });
		// The one-request form beside the two-request form above: the turn's only request went
		// out at high, and the compaction summary goes out at high too, on the login that
		// answered last, before the next message goes to the next entry. The summary reads from
		// the warm cache: the add-on took its cached path (fromHook, cached trace outcome), at
		// the turn's high, recorded from the final assistant message at message_end because the
		// bridge capture names no level in a payload (pi-chains-okq.7).
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		const compaction = assertCachedCompactionOnClaudeBridge(run, workspace);
		const userMessages = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "user");

		assert.ok(run.session.indexOf(compaction) < run.session.indexOf(userMessages[1]), "the compaction did not happen when the first turn ended");
		assert.match(run.stdout, /answered by flash/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a turn that ends past its threshold compacts on settling, with no next message to prompt it", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 5000,
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 }, cachedCompaction: { minContextTokens: 1000 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"], { cachedCompaction: true });
		// No next message prompts this compaction: the turn settling past the threshold is what
		// announces the planned move, and the add-on compacts on the account that answered last
		// before the process goes idle.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assertCachedCompactionOnClaudeBridge(run, workspace);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("with the cached-compaction add-on loaded, a conversation under its minContextTokens is not compacted, and the session still moves on the next message", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 5000,
		// Under these compaction settings pi would compact this conversation if asked — only
		// the size rule stops it: at about 5,000 tokens it is under the add-on's minimum.
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 }, cachedCompaction: { minContextTokens: 140_000 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { cachedCompaction: true });
		// No summary request: pi-chains asks the add-on, which alone decides and finds this short
		// conversation under its own minimum, so nothing is compacted, but the move still happens.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "planned_move").length, 1, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned move announces itself once on pi's event bus with the models it moves between, while the session still sits on the model that answered last", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { beforeModelChange: "record" });
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		const events = eventsHeardIn(workspace);
		assert.equal(events.length, 1, JSON.stringify(readBeforeModelChangeLog(workspace)));
		const sessionId = run.session.find((entry) => entry.type === "session")?.id;
		assert.ok(sessionId, "the session file names no session id");
		assert.equal(events[0].sessionId, sessionId);
		assert.deepEqual(events[0].from, { provider: "claude-bridge", id: "opus" });
		assert.deepEqual(events[0].to, { provider: "opencode-go", id: "flash" });
		assert.deepEqual(events[0].lastAnswer, { provider: "claude-bridge", model: "opus" });
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** Assert that a planned move compacted nothing: no compaction entry in the session, and one note that says so. */
const assertMovedWithoutCompacting = (run: ReturnType<typeof runPiIn>): void => {
	assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
	const notes = run.session.filter((entry) => entry.type === "custom_message");
	assert.equal(notes.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
	assert.match(notes[0].content ?? "", /without compacting/);
};

test("with no listener on pi's event bus, a conversation of 150,000 tokens past its threshold moves on the next message without compacting", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 150_000,
		// Pi's own automatic compaction is off, so only pi-chains could compact this conversation
		// before the move: at 150,000 tokens it is over 140,000, pi-cached-compaction's default
		// minimum, and over the test provider's 100,000-token window.
		settings: { compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assertMovedWithoutCompacting(run);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in listener whose compaction runs until it is aborted and takes a moment to unwind is stopped at the limit, and the person's next message is answered by the next entry", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
		cacheRead: 5000,
		settings: { compaction: { keepRecentTokens: 1, reserveTokens: 100 } },
	});

	try {
		// The listener starts a compaction through pi when the planned move is announced; the
		// test provider hangs its summary request until it is aborted and then takes a short
		// while to unwind, so the compaction ends only when it is stopped, and pi still counts
		// it as running for a moment after the abort. The listener fixture shortens the
		// five-minute limit and the wait after it from outside pi-chains.
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], { beforeModelChange: "hang" });
		// The third request is the hanging summary, on the account that answered last; the
		// person's next message is then answered by the next entry, not refused while a
		// compaction runs.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		const records = readBeforeModelChangeLog(workspace);
		assert.equal(eventsHeardIn(workspace).length, 1, JSON.stringify(records));
		// The compaction ended because it was cancelled at the limit, not by failing on its own:
		// the record's reason is pi's cancellation, which only an abort produces.
		assert.deepEqual(records.filter((line) => line.kind === "compaction").map((line) => [line.outcome, line.reason]), [["failed", "Compaction cancelled"]], JSON.stringify(records));
		assertMovedWithoutCompacting(run);
		assert.match(run.stdout, /answered by flash/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in listener whose promise never settles lets the planned move happen without compacting", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	try {
		// The listener answers nothing, ever: at the shortened limit pi-chains stops whatever
		// compaction it believes is running, waits only the shortened post-abort wait for a
		// settlement that never comes, and moves anyway.
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { beforeModelChange: "never" });
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(eventsHeardIn(workspace).length, 1, JSON.stringify(readBeforeModelChangeLog(workspace)));
		assertMovedWithoutCompacting(run);
		assert.match(run.stdout, /answered by flash/);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in listener whose promise rejects lets the planned move happen without compacting", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { beforeModelChange: "reject" });
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(eventsHeardIn(workspace).length, 1, JSON.stringify(readBeforeModelChangeLog(workspace)));
		assertMovedWithoutCompacting(run);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a stand-in listener answering in another shape lets the planned move happen without compacting", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { beforeModelChange: "bad-shape" });
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(eventsHeardIn(workspace).length, 1, JSON.stringify(readBeforeModelChangeLog(workspace)));
		assertMovedWithoutCompacting(run);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session idle on an account when another session's reading set its planned mark is compacted through pi before its next request, and then moves", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		cacheRead: 5000,
		probeDelayMs: 250,
	});

	try {
		// The idle session first: it answers on the account while nothing is past its threshold,
		// then sits idle on that account.
		const idle = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(idle, [["claude-bridge", "opus", "high"]]);
		assert.deepEqual(idle.plannedMarks, {});
		const session = firstSessionFile(workspace);

		// Another session on the same account answers at 95 percent: its reading sets the planned
		// mark the idle session now carries. No add-on is loaded in this run, so nothing is
		// compacted when its turn settles.
		writeFileSync(join(workspace.dir, "headers.json"), JSON.stringify({ "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) }));
		const other = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(other, [["claude-bridge", "opus", "high"]]);
		assert.deepEqual(Object.keys(other.plannedMarks), ["claude-bridge"]);

		// Resuming the idle session and sending its next message asks the add-on first, which
		// compacts through pi: the settings keep only the last exchange verbatim, so pi has something to compact,
		// and put the conversation over the add-on's minimum. The summary request goes to the
		// account that answered last, then the message is answered by the next entry. A resumed
		// process has made no request for the add-on to capture, so pi's own compaction runs
		// here; a session that sat idle in its own process compacts on the add-on's cached
		// path at this same input event, as the settled-turn test above shows.
		writeFileSync(join(workspace.agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 100 }, cachedCompaction: { minContextTokens: 1000 } }));
		const resumed = runPiIn(workspace, ["-p", "--session", session, "--model", "chain/work", "call the probe tool, then say goodbye"], { cachedCompaction: true });
		assertReached(resumed, [
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		const lines = readJsonLines<SessionLine>(session);
		const compactions = lines.filter((entry) => entry.type === "compaction");
		assert.equal(compactions.length, 1, JSON.stringify(lines.map((entry) => entry.type)));
		const compactionIndex = lines.indexOf(compactions[0]);

		const answeredByNext = lines.findIndex(
			(entry) => entry.type === "message" && entry.message?.role === "assistant" && entry.message?.provider === "opencode-go",
		);

		assert.ok(answeredByNext > compactionIndex, "the next entry answered before the compaction");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session with nowhere else to go neither compacts nor leaves a planned-move note or log line", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high" }] }),
		headers: { "claude-bridge/opus": claudeFiveHour(0.99, plannedResetSeconds()) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0);
		assert.equal(run.session.filter((entry) => entry.type === "custom_message").length, 0);
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "planned_move").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned move leaves one note naming the account, its 5-hour reading and where it continues, and writes one planned-move line to the shared log", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
			["opencode-go", "flash", "max"],
		]);
		const notes = run.session.filter((entry) => entry.type === "custom_message");
		assert.equal(notes.length, 1, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.match(notes[0].content ?? "", /claude-bridge/);
		assert.match(notes[0].content ?? "", /95%/);
		assert.match(notes[0].content ?? "", /opencode-go\/flash/);
		assert.match(notes[0].content ?? "", /without compacting/);
		assert.match(notes[0].content ?? "", /not a new task/);
		const moves = readRoutingLog(workspace).filter((line) => line.event === "planned_move");
		assert.equal(moves.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.deepEqual(moves[0].from, { account: "claude-bridge", model: "opus" });
		assert.deepEqual(moves[0].to, { account: "opencode-go", model: "flash" });
		assert.equal(moves[0].role, "work");
		assert.ok(Math.abs((moves[0].utilization ?? -1) - 95) < 0.01, `the planned-move line's reading is ${moves[0].utilization}, not 95`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a planned move with no seat free of a planned mark leaves no planned-move note or log line", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
		// Only codex-a's first answer reports 95 percent, so its planned mark stands from that
		// reading alone; codex-b already carries one before the session starts. Neither seat
		// is free of a planned mark, so there is nowhere for a planned move to go.
		headers: { "codex-a/terra": [codexWindow("primary", 95, 300, plannedResetSeconds())] },
		plannedAccounts: { "codex-b": { resetsAt: inAnHour(), utilization: 97 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["codex-b", "terra", "high"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "compaction").length, 0);
		assert.equal(run.session.filter((entry) => entry.type === "custom_message").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "planned_move").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the planned mark is cleared between the settled turn and the person's next message, the session stays on that account and leaves no planned-move note or log line", () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		// Only the first answer reports 95 percent; the second reports no headers, so the cleared
		// mark is not set again by the answer that follows.
		headers: { "claude-bridge/opus": [claudeFiveHour(0.95, plannedResetSeconds())] },
		// The provider removes the account's planned mark from the shared file when the person's next
		// message arrives, as another session's lower reading or the passing reset would while this
		// session sat idle after its settled turn.
		inputClearsPlannedAccount: "claude-bridge",
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		// The cleared account may take the request again, so the next message stays on it; no move
		// happened, so no note describes one and no planned-move line is written.
		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.equal(run.session.filter((entry) => entry.type === "custom_message").length, 0, JSON.stringify(run.session.map((entry) => entry.type)));
		assert.equal(readRoutingLog(workspace).filter((line) => line.event === "planned_move").length, 0, JSON.stringify(readRoutingLog(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test('with "accounts": { "codex-a": 98 } in the Chains file, a Codex reading of 95 percent on codex-a writes no planned mark, and 98 percent does', () => {
	const chainsFile = JSON.stringify({
		accounts: { "codex-a": 98 },
		work: [
			{ model: "codex-a/terra", thinking: "high" },
			{ model: "opencode-go/flash", thinking: "max" },
		],
	});

	const at95 = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello"], {
		chainsFile,
		headers: { "codex-a/terra": codexWindow("primary", 95, 300, plannedResetSeconds()) },
	});

	assertReached(at95, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
	]);
	assert.deepEqual(at95.plannedMarks, {});

	const at98 = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile,
		headers: { "codex-a/terra": codexWindow("primary", 98, 300, plannedResetSeconds()) },
	});

	assertReached(at98, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(Object.keys(at98.plannedMarks), ["codex-a"]);
});

test("a Claude account not listed under \"accounts\" keeps its provider's default: 95 percent", () => {
	const claude = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			accounts: { "codex-a": 98 },
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, plannedResetSeconds()) },
	});

	assertReached(claude, [
		["claude-bridge", "opus", "high"],
		["claude-bridge", "opus", "high"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(Object.keys(claude.plannedMarks), ["claude-bridge"]);
});

test("a Codex account not listed under \"accounts\" keeps its provider's default: 90 percent", () => {
	const codex = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			accounts: { "codex-a": 98 },
			work: [
				{ model: "codex-b/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-b/terra": codexWindow("primary", 90, 300, plannedResetSeconds()) },
	});

	assertReached(codex, [
		["codex-b", "terra", "high"],
		["codex-b", "terra", "high"],
		["opencode-go", "flash", "max"],
	]);
	assert.deepEqual(Object.keys(codex.plannedMarks), ["codex-b"]);
});

test("\"accounts\" is not registered as a role: chain/accounts is not a selectable model", () => {
	const run = runPi(["--list-models", "chain"], {
		chainsFile: JSON.stringify({
			accounts: { "codex-a": 98 },
			work: [{ model: "test/alpha", thinking: "high" }],
		}),
	});

	assert.deepEqual(listedRoles(run.stdout).sort(), ["work"]);
});

test("an invalid \"accounts\" value is reported like a malformed role, that account gets its default, and every role still registers", () => {
	for (const invalid of [0, 101, "98"]) {
		const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
			chainsFile: JSON.stringify({
				accounts: { "codex-a": invalid },
				work: [
					{ model: "codex-a/terra", thinking: "high" },
					{ model: "opencode-go/flash", thinking: "max" },
				],
			}),
			headers: { "codex-a/terra": codexWindow("primary", 90, 300, plannedResetSeconds()) },
		});

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.match(run.stderr, /chains: .*"accounts" gives "codex-a" the threshold .*; a move threshold is a number from 1 to 100/, JSON.stringify(invalid));
		// At 90 percent the default applies: the invalid value never took effect.
		assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"], JSON.stringify(invalid));
	}
});

test("a non-object \"accounts\" is reported like a malformed role, and every role still registers on the defaults", () => {
	const run = runPi(["-p", "--model", "chain/work", "call the probe tool, then say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			accounts: ["codex-a"],
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-a/terra": codexWindow("primary", 90, 300, plannedResetSeconds()) },
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
		["opencode-go", "flash", "max"],
	]);
	assert.match(run.stderr, /chains: .*"accounts" is not an object mapping each login to its move threshold in percent, a number from 1 to 100/);
	assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
});

test("a request routed to an entry with \"fast\": true carries service_tier \"priority\" to a Codex model", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high", fast: true }] }),
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
	assert.equal(run.requests[0].payload?.model, "terra");
	assert.equal(run.requests[0].payload?.service_tier, "priority");
});

test("a request routed to a seat-group entry with \"fast\": true carries service_tier \"priority\"", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "terra", thinking: "high", seats: SEATS, fast: true }] }),
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
	assert.equal(run.requests[0].payload?.service_tier, "priority");
});

test("a request routed to an entry without fast carries no service_tier, even when the payload already carried one", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		payloadServiceTier: "priority",
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
	assert.equal(run.requests[0].payload?.service_tier, undefined);
});

test("after a fall from a fast entry to one without fast, the fallen request carries no service_tier", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high", fast: true },
				{ model: "codex-b/terra", thinking: "high" },
			],
		}),
		failures: { "codex-a/terra": limitFor("codex-a").message },
		payloadServiceTier: "priority",
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-b", "terra", "high"],
	]);
	assert.equal(run.requests[0].payload?.service_tier, "priority");
	assert.equal(run.requests[1].payload?.service_tier, undefined);
});

test("after a routed fast request, a request to the same model picked directly keeps its payload untouched", async () => {
	// The payload arrives carrying a tier already set, as another add-on leaves it: the routed
	// request's is replaced with "priority", and the hand-picked same-model request keeps the
	// tier it arrived with. The first prompt is what puts the routed model in the last-routed
	// holder, so only the still-on-the-role check can spare the second request.
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high", fast: true }] }),
		payloadServiceTier: "default",
	});

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello" },
			{ setModel: { provider: "codex-a", modelId: "terra" } },
			{ prompt: "say hello again" },
		]);

		// The second request carries no routed thinking level, because no Chain entry routed it.
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", null],
		]);
		assert.equal(run.requests[0].payload?.service_tier, "priority");
		assert.equal(run.requests[1].payload?.service_tier, "default");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a payload whose model is not the routed model is not touched", () => {
	const run = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high", fast: true }] }),
		payloadModel: "another-model",
	});

	assertReached(run, [["codex-a", "terra", "high"]]);
	assert.equal(run.requests[0].payload?.model, "another-model");
	assert.equal(run.requests[0].payload?.service_tier, undefined);
});

test("a non-boolean fast warns once, naming the Chains file, the role and the entry's model, and the role stays registered at the normal tier", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high", fast: "yes" }] }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.equal(run.requests[0].payload?.service_tier, undefined);
		assert.equal(run.stderr.split("remove fast from this entry").length - 1, 1, run.stderr);
		assert.match(run.stderr, new RegExp(`chains: ${workspace.chainsFile}.*"work".*codex-a/terra.*remove fast from this entry`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("fast: true on an entry of another API warns once, naming the Chains file, the role and the entry's model, and the role stays registered at the normal tier", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high", fast: true }] }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		assert.equal(run.requests[0].payload?.service_tier, undefined);
		assert.equal(run.stderr.split("remove fast from this entry").length - 1, 1, run.stderr);
		assert.match(run.stderr, new RegExp(`chains: ${workspace.chainsFile}.*"work".*claude-bridge/opus.*remove fast from this entry`));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("fast: true on an entry of another API warns again after the Chains file is re-read, once per read", async () => {
	const contents = JSON.stringify({ work: [{ model: "claude-bridge/opus", thinking: "high", fast: true }] });
	const workspace = makeWorkspace({ chainsFile: contents });

	try {
		const run = await runPiRpcIn(workspace, [
			{ prompt: "say hello", after: () => rewriteChainsFile(workspace, contents) },
			{ prompt: "say hello again" },
		]);

		assertReached(run, [
			["claude-bridge", "opus", "high"],
			["claude-bridge", "opus", "high"],
		]);
		assert.equal(run.stderr.split("remove fast from this entry").length - 1, 2, run.stderr);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("starting a session writes the pi folder's registered-model list, including a model only an extension registers, excluding a built-in model whose provider has no account, and no credential", () => {
	const workspace = makeWorkspace();

	try {
		runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);

		const listPath = join(workspace.agentDir, "registered-models.json");
		const text = readFileSync(listPath, "utf8");
		const models = registeredModelsOf(text);

		assert.ok(models, `registered-model list is not a models list: ${text}`);

		assert.ok(
			models.some((model) => model.provider === "test" && model.id === "alpha" && model.api === "chains-test"),
			"the list has no test/alpha, the model only the test provider extension registered",
		);
		assert.ok(
			models.some((model) => model.provider === "claude-bridge" && model.id === "claude-opus-5-5" && model.api === "claude-bridge"),
			"the list has no claude-bridge/claude-opus-5-5, the extension model's provider having a configured account",
		);
		assert.ok(
			!models.some((model) => model.provider === "google"),
			"the list holds a google model, a built-in model of a provider with no account in this folder",
		);
		assert.ok(!models.some((model) => model.provider === "chain"), "the list offers a chain role as a physical model");
		assert.ok(!text.includes("test-key"), "the list carries a credential");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a re-read registers a chain role again, the folder's registered-model list is written again", async () => {
	const workspace = makeWorkspace();
	const listPath = join(workspace.agentDir, "registered-models.json");

	try {
		const run = await runPiRpcIn(workspace, [
			{
				prompt: "say hello",
				after: () => {
					rmSync(listPath, { force: true });
					rewriteChainsFile(workspace, JSON.stringify({ ...chains, extra: [{ model: "test/beta", thinking: "low" }] }));
				},
			},
			{ prompt: "say hello again" },
		]);

		assertReached(run, [
			["test", "alpha", "high"],
			["test", "alpha", "high"],
		]);

		const models = registeredModelsOf(readFileSync(listPath, "utf8"));

		assert.ok(models, "no registered-model list was rewritten");
		assert.ok(
			models.some((model) => model.provider === "test" && model.id === "beta" && model.api === "chains-test"),
			"the rewritten list has no test/beta",
		);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a routed request sent at the priority tier adds \"serviceTier\": \"priority\" to its routing log line", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/terra", thinking: "high", fast: true },
			],
		}),
		failures: { "codex-a/terra": limitFor("codex-a").message },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "terra", "high"],
		]);
		assert.equal(run.requests[1].payload?.service_tier, "priority");

		const falls = readRoutingLog(workspace).filter((line) => line.event === "fall_after_usage_limit");
		assert.equal(falls.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(falls[0].serviceTier, "priority");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** The reset time a status shows, as hours and minutes in local time, for a reset time in epoch milliseconds. */
const resetsHHMM = (resetMs: number): string => {
	const at = new Date(resetMs);

	return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

/** The reset label a status shows for a reset more than a day away: its weekday and its time in local time. The weekday is derived independently of the extension's own weekday list, with Intl.DateTimeFormat weekday short in en-US in the local time zone (Intl's default) the status uses. */
const resetsWeekdayHHMM = (resetMs: number): string => `${new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date(resetMs))} ${resetsHHMM(resetMs)}`;

test("after a Claude answer carrying usage headers, the usage command prints that answer's number and time, asks for no check within the minute, and the changed number adds an answer history line (pi-chains-okq.24.12)", async () => {
	const resetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.42, resetSeconds).headers, ...claudeWeekly(0.24, weeklyResetSeconds).headers },
			},
		},
	});

	try {
		// Seed the saved numbers with one check at 10%: the answer's 42% is then a change.
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(seeded, "claude", "five_hour").percentUsed, 10);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
		const beforeAnswer = Date.now();
		// A session with a screen, as the footer tests drive one.
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { tuiSettleMs: 300 });
		const afterAnswer = Date.now();
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		const document = await runUsageCommand(workspace, standIn.port, "claude");
		const fiveHour = readerWindowOf(document, "claude", "five_hour");
		assert.equal(fiveHour.percentUsed, 42);
		assert.equal(fiveHour.resetsAt, new Date(resetSeconds * 1000).toISOString());
		const checkedAt = Date.parse(fiveHour.checkedAt);
		assert.ok(checkedAt >= beforeAnswer && checkedAt <= afterAnswer, `the saved number's time ${fiveHour.checkedAt} is not the answer's time`);
		assert.equal(readerWindowOf(document, "claude", "weekly").percentUsed, 24);
		// Within the minute of the answer, asking again spends no check on Claude.
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
		const lines = readUsageHistory(workspace).filter((line) => line.loginId === "claude" && line.windowId === "five_hour");
		assert.equal(lines.length, 2);
		assert.equal(lines[0].percentUsed, 10);
		assert.equal(lines[0].source, "check");
		assert.equal(lines[1].percentUsed, 42);
		assert.equal(lines[1].source, "answer");
		assert.equal(lines[1].previousPercentLastSeenAt, lines[0].checkedAt);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a hand-picked Codex answer whose numbers come in headers, the usage command prints that answer's number and time with no new check, and the changed number adds an answer history line (pi-chains-okq.24.12)", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		headers: {
			"codex-a/terra": {
				headers: {
					...codexWindow("primary", 24, 10_080, weeklyResetSeconds).headers,
					...codexWindow("secondary", 42, 300, fiveHourResetSeconds).headers,
				},
			},
		},
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "codex-a");
		assert.equal(readerWindowOf(seeded, "codex:codex-a", "five_hour").percentUsed, 10);
		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 1);
		assert.equal(standIn.requests.filter((request) => request.path === "/codex-resets").length, 1);

		for (const request of standIn.requests) {
			assert.equal(request.method, "GET", `the reader stand-in received a ${request.method ?? "?"} at ${request.path}`);
			assert.ok(!request.path.includes("consume"), `a request went to a spending path: ${request.path}`);
		}

		const beforeAnswer = Date.now();
		// Picked by hand in print mode: no Chain routed it and no screen shows a footer.
		const run = runPiIn(workspace, ["-p", "--model", "codex-a/terra", "say hello"]);
		const afterAnswer = Date.now();
		assert.deepEqual(run.requests.map((request) => [request.provider, request.model]), [["codex-a", "terra"]]);
		const document = await runUsageCommand(workspace, standIn.port, "codex-a");
		const fiveHour = readerWindowOf(document, "codex:codex-a", "five_hour");
		assert.equal(fiveHour.percentUsed, 42);
		assert.equal(fiveHour.resetsAt, new Date(fiveHourResetSeconds * 1000).toISOString());
		const checkedAt = Date.parse(fiveHour.checkedAt);
		assert.ok(checkedAt >= beforeAnswer && checkedAt <= afterAnswer, `the saved number's time ${fiveHour.checkedAt} is not the answer's time`);
		assert.equal(readerWindowOf(document, "codex:codex-a", "weekly").percentUsed, 24);
		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 1);
		const lines = readUsageHistory(workspace).filter((line) => line.loginId === "codex:codex-a" && line.windowId === "five_hour");
		assert.equal(lines.length, 2);
		assert.equal(lines[1].percentUsed, 42);
		assert.equal(lines[1].source, "answer");
		assert.equal(lines[1].previousPercentLastSeenAt, lines[0].checkedAt);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Codex answer whose numbers come only in the WebSocket event, the usage command prints that answer's number and time with no new check, and the changed number adds an answer history line (pi-chains-okq.24.12)", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		readerLogins: true,
		stateHome: "state",
		// No HTTP response at all, as on pi's normal (WebSocket) connection for Codex: the
		// rate_limits event beside the answer is the only source of its numbers.
		silentLogins: ["codex-a"],
		streamEvents: {
			"codex-a/terra": codexRateLimitsEvent(
				{ used_percent: 42, window_minutes: 300, reset_at: fiveHourResetSeconds },
				{ used_percent: 24, window_minutes: 10_080, reset_at: weeklyResetSeconds },
			),
		},
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "codex-a");
		assert.equal(readerWindowOf(seeded, "codex:codex-a", "five_hour").percentUsed, 10);
		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 1);
		assert.equal(standIn.requests.filter((request) => request.path === "/codex-resets").length, 1);

		for (const request of standIn.requests) {
			assert.equal(request.method, "GET", `the reader stand-in received a ${request.method ?? "?"} at ${request.path}`);
			assert.ok(!request.path.includes("consume"), `a request went to a spending path: ${request.path}`);
		}

		const beforeAnswer = Date.now();
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const afterAnswer = Date.now();
		assertReached(run, [["codex-a", "terra", "high"]]);
		const document = await runUsageCommand(workspace, standIn.port, "codex-a");
		const fiveHour = readerWindowOf(document, "codex:codex-a", "five_hour");
		assert.equal(fiveHour.percentUsed, 42);
		assert.equal(fiveHour.resetsAt, new Date(fiveHourResetSeconds * 1000).toISOString());
		const checkedAt = Date.parse(fiveHour.checkedAt);
		assert.ok(checkedAt >= beforeAnswer && checkedAt <= afterAnswer, `the saved number's time ${fiveHour.checkedAt} is not the answer's time`);
		assert.equal(readerWindowOf(document, "codex:codex-a", "weekly").percentUsed, 24);
		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 1);
		const lines = readUsageHistory(workspace).filter((line) => line.loginId === "codex:codex-a" && line.windowId === "five_hour");
		assert.equal(lines.length, 2);
		assert.equal(lines[1].percentUsed, 42);
		assert.equal(lines[1].source, "answer");
		assert.equal(lines[1].previousPercentLastSeenAt, lines[0].checkedAt);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a saved file that cannot be written neither delays nor fails the answer (pi-chains-okq.24.12)", async () => {
	const resetSeconds = plannedResetSeconds();
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
	});

	const stateDir = readerStateDirOf(workspace);

	try {
		// Seed one good check, so the folder holds the saved numbers and the history.
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(seeded, "claude", "five_hour").percentUsed, 10);
		// First prove this workspace saves an answer's numbers while the folder is writable,
		// and time that run, so the read-only run below is judged against it.
		const firstStartedAt = Date.now();
		const firstRun = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const firstElapsedMs = Date.now() - firstStartedAt;
		assertReached(firstRun, [["claude-bridge", "opus", "high"]]);
		const saved = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(saved, "claude", "five_hour").percentUsed, 42);
		// Now make the folder read-only and answer again at a changed 43%.
		writeFileSync(join(workspace.dir, "headers.json"), JSON.stringify({ "claude-bridge/opus": claudeFiveHour(0.43, resetSeconds) }));
		chmodSync(stateDir, 0o555);
		const startedAt = Date.now();
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const elapsedMs = Date.now() - startedAt;
		chmodSync(stateDir, 0o755);
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		assert.ok(elapsedMs < firstElapsedMs + 3000, `the answer took ${elapsedMs}ms with a read-only state folder, against ${firstElapsedMs}ms writable`);
		// Nothing was saved or lost by the failed save: the first answer's numbers stand, and it added no history line.
		const document = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(document, "claude", "five_hour").percentUsed, 42);
		assert.deepEqual(readUsageHistory(workspace).filter((line) => line.windowId === "five_hour").map((line) => line.source), ["check", "answer"]);
	} finally {
		try {chmodSync(stateDir, 0o755);} catch {
			// The folder may never have been made read-only if seeding failed first; removing the workspace below needs no help from here.
		}

		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an answer served through a Chain names the serving login as its provider in the session file, also after a move to another login (pi-chains-okq.24.12)", () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		headers: {
			"codex-a/terra": codexWindow("primary", 95, 300, resetSeconds),
			"codex-b/sol": codexWindow("primary", 42, 300, resetSeconds),
		},
	});

	try {
		// The first answer's 95% sends the next message to the other login: a move mid-session.
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"]);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "sol", "max"],
		]);
		const answered = run.session.filter((entry) => entry.type === "message" && entry.message?.role === "assistant");
		assert.deepEqual(
			answered.map((entry) => [entry.message?.provider, entry.message?.model]),
			[
				["codex-a", "terra"],
				["codex-b", "sol"],
			],
		);
		assert.ok(answered.every((entry) => entry.message?.provider !== "chain"), "an answer through the Chain names the Chain as its provider");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an answer updates the windows it carries and keeps the others with their own times (pi-chains-okq.24.12)", async () => {
	const resetSeconds = plannedResetSeconds();
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		// The answer carries only its five-hour window: no weekly header at all.
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(seeded, "claude", "five_hour").percentUsed, 10);
		assert.equal(readerWindowOf(seeded, "claude", "weekly").percentUsed, 20);
		assert.equal(readerWindowOf(seeded, "claude", "seven_day_opus").percentUsed, 88);
		const seededWeeklyCheckedAt = readerWindowOf(seeded, "claude", "weekly").checkedAt;
		const seededOpusCheckedAt = readerWindowOf(seeded, "claude", "seven_day_opus").checkedAt;
		const beforeAnswer = Date.now();
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const afterAnswer = Date.now();
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		const document = await runUsageCommand(workspace, standIn.port, "claude");
		const fiveHour = readerWindowOf(document, "claude", "five_hour");
		assert.equal(fiveHour.percentUsed, 42);
		const fiveCheckedAt = Date.parse(fiveHour.checkedAt);
		assert.ok(fiveCheckedAt >= beforeAnswer && fiveCheckedAt <= afterAnswer, `the carried window's time ${fiveHour.checkedAt} is not the answer's time`);
		const weekly = readerWindowOf(document, "claude", "weekly");
		assert.equal(weekly.percentUsed, 20);
		assert.equal(weekly.checkedAt, seededWeeklyCheckedAt);
		const opus = readerWindowOf(document, "claude", "seven_day_opus");
		assert.equal(opus.percentUsed, 88);
		assert.equal(opus.checkedAt, seededOpusCheckedAt);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
		const history = readUsageHistory(workspace).filter((line) => line.loginId === "claude");
		assert.deepEqual(history.filter((line) => line.windowId === "five_hour").map((line) => line.source), ["check", "answer"]);
		assert.deepEqual(history.filter((line) => line.windowId === "weekly").map((line) => line.source), ["check"]);
		assert.deepEqual(history.filter((line) => line.windowId === "seven_day_opus").map((line) => line.source), ["check"]);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 7 percent after a check at 7 percent saves exactly 7 and adds no history line (pi-chains-okq.24.12)", async () => {
	const resetSeconds = plannedResetSeconds();
	const standIn = await startReaderStandIn({ claudeFiveHourPercent: 7 });

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		headers: { "claude-bridge/opus": claudeFiveHour(0.07, resetSeconds) },
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(seeded, "claude", "five_hour").percentUsed, 7);
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		const document = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(document, "claude", "five_hour").percentUsed, 7);
		assert.equal(readerWindowOf(document, "claude", "weekly").percentUsed, 20);
		const lines = readUsageHistory(workspace).filter((line) => line.loginId === "claude" && line.windowId === "five_hour");
		assert.deepEqual(lines.map((line) => [line.percentUsed, line.source]), [[7, "check"]]);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an answer does not cancel the wait a provider named after too many requests (pi-chains-okq.24.12)", async () => {
	const resetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);
	const standIn = await startReaderStandIn({ claudeRefuseFirstCheck: true });

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.42, resetSeconds).headers, ...claudeWeekly(0.24, weeklyResetSeconds).headers },
			},
		},
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(seeded.logins[0].check.state, "failed");
		assert.equal(seeded.logins[0].windows.length, 0);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"]);
		const afterAnswer = Date.now();
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		// Two minutes after the answer the saved numbers are stale by the one-minute rule,
		// but the provider's thirty-minute wait still runs, so asking sends no new check.
		const document = await runUsageCommand(workspace, standIn.port, "claude", afterAnswer + 120_000);
		assert.equal(readerWindowOf(document, "claude", "five_hour").percentUsed, 42);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("answers saved at the same moment for different logins are all saved (pi-chains-okq.24.12)", async () => {
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({ readerLogins: true, stateHome: "state" });
	const script = join(workspace.dir, "save-answer.mjs");
	writeFileSync(
		script,
		`import { saveAnswerReadings } from ${JSON.stringify(join(root, "lib", "usage", "reader.mjs"))};\nawait saveAnswerReadings({ login: process.argv[2], windows: [{ id: "five_hour", percentUsed: Number(process.argv[3]), resetsAt: Number(process.argv[4]) }] });\n`,
	);

	const logins: Array<[string, number]> = [
		["codex-a", 41],
		["codex-b", 42],
		["codex-c", 43],
		["codex-d", 44],
		["codex-e", 45],
	];

	const resetsAt = Date.now() + 2 * HOUR_MS;

	try {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: workspace.home,
			PI_CODING_AGENT_DIR: workspace.agentDir,
			XDG_STATE_HOME: workspace.stateHome ?? "",
		};

		const results = await Promise.all(
			logins.map(
				([login, percent]) =>
					new Promise<number | null>((resolve, reject) => {
						const child = spawn(process.execPath, [script, login, String(percent), String(resetsAt)], { env });
						child.on("error", reject);
						child.on("close", (status) => resolve(status));
					}),
			),
		);

		assert.deepEqual(results, [0, 0, 0, 0, 0]);

		const document = await runUsageCommand(workspace, standIn.port, "codex");

		for (const [login, percent] of logins) {
			assert.equal(readerWindowOf(document, `codex:${login}`, "five_hour").percentUsed, percent);
		}

		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 0);
		const answerLines = readUsageHistory(workspace).filter((line) => line.source === "answer");
		assert.deepEqual(answerLines.map((line) => line.loginId).sort(), logins.map(([login]) => `codex:${login}`).sort());
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a claude-bridge answer carrying 5-hour headers, the footer status shows its account, percent and reset time in green at 42 percent", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Claude answer whose 7-day window is more used than its 5-hour window, the footer status shows the weekly window in red at 93 percent with its weekday reset", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.12, fiveHourResetSeconds).headers, ...claudeWeekly(0.93, weeklyResetSeconds).headers },
			},
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mclaude-bridge wk 93% · resets ${resetsWeekdayHHMM(weeklyResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Claude answer whose 5-hour window is more used than its 7-day window, the footer status shows the five-hour window as before", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.42, fiveHourResetSeconds).headers, ...claudeWeekly(0.1, weeklyResetSeconds).headers },
			},
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 42% · resets ${resetsHHMM(fiveHourResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Claude answer whose 5-hour and 7-day windows are equally used, the footer status shows the five-hour window", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.42, fiveHourResetSeconds).headers, ...claudeWeekly(0.42, weeklyResetSeconds).headers },
			},
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 42% · resets ${resetsHHMM(fiveHourResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Codex answer whose secondary (weekly) window is more used than its 5-hour window, the footer status shows the weekly window in red at 93 percent with its weekday reset", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const headers = {
		headers: {
			...codexWindow("primary", 12, 300, fiveHourResetSeconds).headers,
			...codexWindow("secondary", 93, 10_080, weeklyResetSeconds).headers,
		},
	};

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-a/terra": headers },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mcodex-a wk 93% · resets ${resetsWeekdayHHMM(weeklyResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after an OpenCode Go answer whose weekly meter is more used than its rolling meter, the footer status shows the weekly window in red at 93 percent with its weekday reset", async () => {
	const rollingResetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
	const weeklyResetsAt = new Date(Date.now() + 3 * 24 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(12, rollingResetsAt, 93, weeklyResetsAt),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 500 });
		assert.equal(usageStatusOf(run), `\u001b[31mopencode-go wk 93% · resets ${resetsWeekdayHHMM(Date.parse(weeklyResetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Claude answer whose 7-day window is more used and resets within a day, the footer status shows the weekly window with only its reset time", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.12, fiveHourResetSeconds).headers, ...claudeWeekly(0.93, weeklyResetSeconds).headers },
			},
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mclaude-bridge wk 93% · resets ${resetsHHMM(weeklyResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a later answer's readings make the 5-hour window the more used one, the footer status shows the five-hour window instead of the weekly one it showed before", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": [
				{ headers: { ...claudeFiveHour(0.12, fiveHourResetSeconds).headers, ...claudeWeekly(0.93, weeklyResetSeconds).headers } },
				{ headers: { ...claudeFiveHour(0.42, fiveHourResetSeconds).headers, ...claudeWeekly(0.1, weeklyResetSeconds).headers } },
			],
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "call the probe tool, then say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.ok(
			statusRecordsOf(run, "chains-usage").some((record) => record.text?.includes("claude-bridge wk 93%")),
			"no published status showed the weekly window after the first answer",
		);
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 42% · resets ${resetsHHMM(fiveHourResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the shown weekly window's reset time passes, the footer status falls back to the five-hour window", async () => {
	const fiveHourResetSeconds = plannedResetSeconds();
	// Six seconds out, so the session has answered and shown the weekly window before its reset passes.
	const weeklyResetSeconds = Math.floor((Date.now() + 6000) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: {
			"claude-bridge/opus": {
				headers: { ...claudeFiveHour(0.12, fiveHourResetSeconds).headers, ...claudeWeekly(0.93, weeklyResetSeconds).headers },
			},
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 9000 });
		assert.ok(
			statusRecordsOf(run, "chains-usage").some((record) => record.text?.includes("claude-bridge wk 93%")),
			"no published status showed the weekly window before its reset passed",
		);
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 12% · resets ${resetsHHMM(fiveHourResetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after an anthropic answer carrying 5-hour headers, the footer status names the anthropic account", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "anthropic/opus", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "anthropic/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32manthropic 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a hand-picked claude-bridge answer carrying 5-hour headers, the footer status shows its account, percent and reset time in green at 42 percent", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "claude-bridge/opus"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 42% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a hand-picked anthropic answer carrying 5-hour headers, the footer status shows its account, percent and reset time in green at 42 percent", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "anthropic/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "anthropic/opus"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32manthropic 5h 42% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a hand-picked Codex answer whose 300-minute window carries the reading, the footer status shows its percent in green at 42 percent", async () => {
	const resetSeconds = plannedResetSeconds();

	const headers = {
		headers: {
			...codexWindow("primary", 20, 10_080, resetSeconds).headers,
			...codexWindow("secondary", 42, 300, resetSeconds).headers,
		},
	};

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "codex-a/terra": headers },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "codex-a/terra"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-a 5h 42% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a hand-picked OpenCode Go answer, its own usage check runs and the footer status shows its rolling percent in green at 42 percent", async () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "opencode-go/flash"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 500 });
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked Claude answer at 95 percent writes a planned mark for its account, the same way a routed reading does", () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, resetSeconds) },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "claude-bridge/opus", "say hello"]);
		assert.deepEqual(Object.keys(run.plannedMarks), ["claude-bridge"]);
		assert.equal(run.plannedMarks["claude-bridge"].utilization, 95);
		assert.ok(Math.abs(Date.parse(run.plannedMarks["claude-bridge"].resetsAt) - resetSeconds * 1000) < 1000);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer whose header says 1.02 is saved and acted on as 102 percent used (pi-chains-okq.24.13)", async () => {
	const resetSeconds = plannedResetSeconds();
	const standIn = await startReaderStandIn();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		readerLogins: true,
		stateHome: "state",
		// Claude's unified utilization is a fraction at every size: 1.02 is 102% used,
		// past full, not 1.02% used.
		headers: { "claude-bridge/opus": claudeFiveHour(1.02, resetSeconds) },
		recordStatus: true,
	});

	try {
		const seeded = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(seeded, "claude", "five_hour").percentUsed, 10);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
		// A session with a screen, as the footer tests drive one, so the shown text is judged too.
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [["claude-bridge", "opus", "high"]]);
		// Acted on as 102%: past the move threshold, so the answer writes its planned mark at 102.
		assert.equal(run.plannedMarks["claude-bridge"]?.utilization, 102);
		// Shown as 102%: the footer status is the answer's percent in red, not 1% in green.
		assert.equal(usageStatusOf(run), `\u001b[31mclaude-bridge 5h 102% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
		// Saved as 102%: the usage command right after the answer prints it, with no new check.
		const document = await runUsageCommand(workspace, standIn.port, "claude");
		assert.equal(readerWindowOf(document, "claude", "five_hour").percentUsed, 102);
		assert.equal(standIn.paths.filter((path) => path === "/claude").length, 1);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a Codex answer whose 300-minute window carries the reading, the footer status shows it in green at 42 percent", async () => {
	const resetSeconds = plannedResetSeconds();

	const headers = {
		headers: {
			...codexWindow("primary", 20, 10_080, resetSeconds).headers,
			...codexWindow("secondary", 42, 300, resetSeconds).headers,
		},
	};

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		headers: { "codex-a/terra": headers },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-a 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("with no HTTP headers, a Codex rate_limits event beside the answer shows its five-hour percent and reset in the footer (pi-chains-okq.28.4)", async () => {
	const resetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		// The login reports no HTTP response at all, as on pi's normal (websocket) connection:
		// the event beside the answer is the only source of its numbers.
		silentLogins: ["codex-a"],
		streamEvents: {
			"codex-a/terra": codexRateLimitsEvent(
				{ used_percent: 42, window_minutes: 300, reset_at: resetSeconds },
				{ used_percent: 9, window_minutes: 10_080, reset_at: weeklyResetSeconds },
			),
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-a 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex rate_limits event tells its five-hour and weekly windows apart by their length when their positions are swapped (pi-chains-okq.28.4)", async () => {
	const resetSeconds = plannedResetSeconds();
	const weeklyResetSeconds = Math.floor((Date.now() + 3 * 24 * HOUR_MS) / 1000);

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		silentLogins: ["codex-a"],
		streamEvents: {
			"codex-a/terra": codexRateLimitsEvent(
				// The weekly window in the primary slot, the five-hour one in the secondary:
				// read by position, the footer would show a 42% week instead of the 5h window.
				{ used_percent: 10, window_minutes: 10_080, reset_at: weeklyResetSeconds },
				{ used_percent: 42, window_minutes: 300, reset_at: resetSeconds },
			),
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-a 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex rate_limits event with a malformed window, then a missing one, changes nothing and breaks no answer (pi-chains-okq.28.4)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		silentLogins: ["codex-a"],
		streamEvents: {
			"codex-a/terra": [
				codexRateLimitsEvent({ used_percent: "42", window_minutes: 300, reset_at: plannedResetSeconds() }, null),
				codexRateLimitsEvent(null, null),
			],
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "call the probe tool, then say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
		]);
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
		assert.deepEqual(run.plannedMarks, {});
		assert.deepEqual(run.marks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex rate_limits event for a separate metered limit is not the login's own usage: the earlier reading stands and no planned mark is written (pi-chains-okq.28.4)", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		silentLogins: ["codex-a"],
		streamEvents: {
			"codex-a/terra": [
				codexRateLimitsEvent({ used_percent: 42, window_minutes: 300, reset_at: resetSeconds }, null),
				// A separate metered limit for one model (codex_bengalfox in the published
				// client's own tests): over HTTP it arrives as x-codex-bengalfox-* headers
				// and is ignored; in an event it must be ignored the same way, not read
				// as the login's windows.
				codexRateLimitsEvent({ used_percent: 97, window_minutes: 300, reset_at: resetSeconds }, null, { metered_limit_name: "codex_bengalfox" }),
			],
		},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "call the probe tool, then say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
		]);
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-a 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
		assert.deepEqual(run.plannedMarks, {});
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex rate_limits event naming a separate limit only in limit_name is likewise not the login's usage (pi-chains-okq.28.4)", () => {
	const resetSeconds = plannedResetSeconds();

	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye", "say hello again"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		silentLogins: ["codex-a", "codex-b"],
		streamEvents: {
			"codex-a/terra": [
				codexRateLimitsEvent({ used_percent: 42, window_minutes: 300, reset_at: resetSeconds }, null),
				codexRateLimitsEvent({ used_percent: 97, window_minutes: 300, reset_at: resetSeconds }, null, { limit_name: "codex_bengalfox" }),
				// The default limit named the way the client normalises it still reads:
				// this third event's 97 percent writes the planned mark.
				codexRateLimitsEvent({ used_percent: 97, window_minutes: 300, reset_at: resetSeconds }, null, { metered_limit_name: "Codex" }),
			],
		},
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
		["codex-a", "terra", "high"],
	]);
	assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
	assert.equal(run.plannedMarks["codex-a"].utilization, 97);
});

test("two sessions in one process on two Codex logins each show their own login's rate_limits number (pi-chains-okq.28.4)", () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
			scout: [
				{ model: "codex-b/terra", thinking: "high" },
				{ model: "test/beta", thinking: "max" },
			],
		}),
		silentLogins: ["codex-a", "codex-b"],
		streamEvents: {
			"codex-a/terra": codexRateLimitsEvent({ used_percent: 42, window_minutes: 300, reset_at: resetSeconds }, null),
			"codex-b/terra": codexRateLimitsEvent({ used_percent: 24, window_minutes: 300, reset_at: resetSeconds }, null),
		},
		// The first session's event itself is held back for a fixed 2500 ms, expected to
		// outlast the second session being routed to codex-b and answered, so an event
		// credited to the last routed seat would land on the wrong login (see the
		// fixture). If the second session took longer than that to be routed, the
		// crossing would not happen and the test would pass without catching it; it
		// cannot fail falsely for this reason.
		streamEventBeforeDelaysByModel: { "codex-a/terra": 2500 },
		recordStatus: true,
	});

	try {
		const run = runTwoSessionsIn(workspace, { recordStatus: true }, twoSessionsRateLimitsScript);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "terra", "high"],
		]);

		const lastUsageOf = (session: string): string | undefined =>
			run.statuses.filter((record) => record.session === session && record.key === "chains-usage").at(-1)?.text ?? undefined;

		assert.equal(lastUsageOf("first"), `\u001b[32mcodex-a 5h 42% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
		assert.equal(lastUsageOf("second"), `\u001b[32mcodex-b 5h 24% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after OpenCode Go's usage check answers, the footer status shows its rolling percent and reset time", async () => {
	const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 500 });
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% · resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 10 percent shows the footer status in green", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.1, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 10% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 70 percent shows the footer status in orange", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.7, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[38;5;208mclaude-bridge 5h 70% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 59 percent shows the footer status in green", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.59, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mclaude-bridge 5h 59% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 60 percent shows the footer status in orange", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.6, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[38;5;208mclaude-bridge 5h 60% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Claude answer at 85 percent shows the footer status in red", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.85, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mclaude-bridge 5h 85% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex answer with no usage headers shows the account's usage as unknown in gray", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Muse Code login is mapped by its models' API, not its name, so its footer shows usage unknown in gray (pi-chains-okq.15.1)", async () => {
	const workspace = makeWorkspace({ recordStatus: true });

	try {
		const run = await runPiTuiIn(workspace, ["--model", `${MUSE_LOGIN}/muse-ember-1.1`], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a login named muse that does not speak the Muse Code API maps to no account, so its footer usage status is cleared (pi-chains-okq.15.1)", async () => {
	const workspace = makeWorkspace({ recordStatus: true });

	try {
		const run = await runPiTuiIn(workspace, ["--model", "muse/muse-ember-1.1"], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		const published = statusRecordsOf(run, "chains-usage").map((record) => record.text);

		// At least one publish, and every one a clear (null): mapping to no account must never show the muse login.
		assert.ok(published.length > 0 && published.every((text) => text === null), JSON.stringify(published));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the shown reset time passes, the footer status turns to unknown until a new reading arrives", async () => {
	const resetSeconds = Math.floor((Date.now() + 2000) / 1000);

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 4000 });
		assert.equal(usageStatusOf(run), "\u001b[90mclaude-bridge 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an idle pane's footer shows the reader's new number within a shortened minute, with no message sent (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(10, resetsAt),
		recordStatus: true,
	});

	try {
		// The pane asks the reader every 200ms instead of every minute. Once its footer shows
		// the first number, the stand-in service's answer changes to 42 percent and the saved
		// reading is made old enough for the reader to check again, as a minute passing would:
		// the idle pane's next ask picks the new number up, and no second message is sent.
		const change = (async () => {
			await waitForTestCondition("the idle pane shows 10 percent", () =>
				workspace.statusLog !== undefined && existsSync(workspace.statusLog) && readFileSync(workspace.statusLog, "utf8").includes("opencode-go 5h 10%"),
			);
			assert.ok(workspace.openCodeGoUsage);
			writeFileSync(workspace.openCodeGoUsage, JSON.stringify(openCodeGoUsage(42, resetsAt)));
			ageSavedReaderLogin(workspace, "opencode-go");
		})();

		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 8000,
			footerRefreshMs: 200,
		});

		await change;
		assertReached(run, [["opencode-go", "flash", "max"]]);
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a number more than three minutes old shows its age in an idle pane, and the age goes after a good check (pi-chains-okq.24.7)", async () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;
	const checkedAt = Date.now() - 8 * 60_000;

	// The last good number is eight minutes old and the stand-in service's payload carries no
	// usage windows, so every check the pane's minute asks start fails and the number keeps
	// its own old time.
	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		readerUsage: readerUsageFile({
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 42, resetsAtMs, checkedAt)], checkedAt),
		}),
		openCodeGoUsage: {},
		recordStatus: true,
	});

	try {
		const agedText = `opencode-go 5h 42% \u00b7 resets ${resetsHHMM(resetsAtMs)} \u00b7 8m old`;

		// Once the aged number stands in the footer, the service starts answering: its payload
		// stands and the saved check time is made old enough for the next ask to check again
		// (the window's own time is left where it was, as a failed check leaves it). The good
		// check that lands renews the number, and its age leaves the text.
		const recover = (async () => {
			await waitForTestCondition("the idle pane shows the number's age", () =>
				workspace.statusLog !== undefined && existsSync(workspace.statusLog) && readFileSync(workspace.statusLog, "utf8").includes(agedText),
			);
			assert.ok(workspace.openCodeGoUsage);
			writeFileSync(workspace.openCodeGoUsage, JSON.stringify(openCodeGoUsage(42, new Date(resetsAtMs).toISOString())));
			const savedPath = readerStatePathOf(workspace);
			const saved: unknown = JSON.parse(readFileSync(savedPath, "utf8"));
			assert.ok(isJsonObject(saved) && isJsonObject(saved.logins));
			const entry = saved.logins["opencode-go"];
			assert.ok(isJsonObject(entry));
			const aged = Date.now() - 120_000;
			entry.lastCheckedAt = aged;

			if (isJsonObject(entry.check)) {entry.check.checkedAt = aged;}

			writeFileSync(savedPath, JSON.stringify(saved));
		})();

		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 8000,
			footerRefreshMs: 200,
		});

		await recover;
		assert.ok(
			statusRecordsOf(run, "chains-usage").some((record) => record.text?.includes(agedText)),
			"no published status showed the aged number before the good check",
		);
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(resetsAtMs)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a number over an hour old shows its age as hours and minutes (pi-chains-okq.24.7)", async () => {
	const resetsAtMs = Date.now() + 2 * HOUR_MS;
	const checkedAt = Date.now() - 64 * 60_000;

	// The last good number is sixty-four minutes old and the stand-in service carries no
	// usage windows, so checks keep failing and the age stands when the pane opens.
	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		readerUsage: readerUsageFile({
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 42, resetsAtMs, checkedAt)], checkedAt),
		}),
		openCodeGoUsage: {},
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 2000,
			footerRefreshMs: 200,
		});

		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(resetsAtMs)} \u00b7 1h4m old\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a pane whose footer text has not changed is not redrawn while it asks every shortened minute (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		// The pane asks every 200ms and stays open seconds past them without the number
		// moving: the status recorder sees the 42 percent text exactly once.
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 3000,
			footerRefreshMs: 200,
		});

		const published = statusRecordsOf(run, "chains-usage").map((record) => record.text);

		assert.equal(published.filter((text) => text?.includes("opencode-go 5h 42%")).length, 1, JSON.stringify(published));
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("three panes open at once cause one check a minute for their shared login between them (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		// Three panes on the same login each ask every 200ms. Once every pane shows the first
		// number, the saved reading is made old enough for the reader to check again, as a
		// minute passing would: the panes' next asks cause exactly one more check between
		// them, and the asks after it cause none.
		const secondCheck = (async () => {
			await waitForTestCondition("all three panes show 42 percent", () => {
				if (workspace.statusLog === undefined || !existsSync(workspace.statusLog)) {return false;}

				return readFileSync(workspace.statusLog, "utf8").split("opencode-go 5h 42%").length - 1 >= 3;
			});
			ageSavedReaderLogin(workspace, "opencode-go");
			await waitForTestCondition("a second shared check lands", () => usageRequestsOf(workspace) >= 2);
		})();

		const options = { recordStatus: true, tuiSettleMs: 9000, footerRefreshMs: 200 };

		await Promise.all([
			runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", options),
			runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", options),
			runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", options),
		]);
		await secondCheck;
		assert.equal(usageRequestsOf(workspace), 2);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after the Chains file is edited in an open pane, its minute asks follow the login it now shows (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "test/alpha", thinking: "high" }] }),
		openCodeGoUsage: openCodeGoUsage(10, resetsAt),
		recordStatus: true,
	});

	try {
		// The pane opens on a Chain with no reader login. Once its first request has gone to
		// test/alpha (the model text naming that seat is in the recorder), the Chains file is
		// rewritten to the OpenCode Go Chain, as a person editing it in the open pane would;
		// the next message goes to opencode-go. From there the idle pane's shortened-minute
		// asks must follow the edit: when the service's answer changes and the saved reading
		// ages, the next ask checks opencode-go again and the footer follows, with no third
		// message.
		const change = (async () => {
			await waitForTestCondition("the first request went to alpha", () =>
				workspace.statusLog !== undefined && existsSync(workspace.statusLog) && readFileSync(workspace.statusLog, "utf8").includes("work \u2192 alpha"),
			);
			rewriteChainsFile(workspace, openCodeGoChain);
			await waitForTestCondition("the idle pane shows opencode-go at 10 percent", () =>
				workspace.statusLog !== undefined && existsSync(workspace.statusLog) && readFileSync(workspace.statusLog, "utf8").includes("opencode-go 5h 10%"),
			);
			assert.ok(workspace.openCodeGoUsage);
			writeFileSync(workspace.openCodeGoUsage, JSON.stringify(openCodeGoUsage(42, resetsAt)));
			ageSavedReaderLogin(workspace, "opencode-go");
		})();

		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[{ prompt: "say hello", answeredBy: "answered by alpha" }, { prompt: "say hello again", answeredBy: "answered by flash" }],
			{ recordStatus: true, tuiSettleMs: 8000, footerRefreshMs: 200 },
		);

		await change;
		assertReached(run, [
			["test", "alpha", "high"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
		assert.equal(usageRequestsOf(workspace), 2);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("at the real minute, an idle pane is checked again about a minute after the last check landed, however long the check took (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		openCodeGoUsageDelayMs: 500,
		recordStatus: true,
	});

	try {
		// No shortened minute here: the stand-in service answers half a second after each
		// request, as a real provider over a network does, and the times the test process
		// sees the stand-in's request count move are the evidence. The answer's own check is
		// the first; the idle pane's next check must land about a minute after it (the ask
		// timed for when the login comes due, not a minute after the ask that started the
		// half-second check, which would find the number 59.5s old, start nothing, and only
		// check again a minute after that). The pane is held open past the second check and
		// stopped before a third falls due.
		let firstCheckAt: number | undefined;
		let secondCheckAt: number | undefined;

		const observing = (async () => {
			await waitForTestCondition("the answer's check reached the stand-in", () => usageRequestsOf(workspace) >= 1, 60_000);
			firstCheckAt = Date.now();

			try {
				await waitForTestCondition("the idle pane's next check reached the stand-in", () => usageRequestsOf(workspace) >= 2, 90_000);
				secondCheckAt = Date.now();
			} catch {
				secondCheckAt = undefined;
			}
		})();

		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 90_000,
			timeoutMs: 240_000,
		});

		await observing;
		assertReached(run, [["opencode-go", "flash", "max"]]);
		assert.ok(firstCheckAt !== undefined && secondCheckAt !== undefined, `checks observed: first=${firstCheckAt}, second=${secondCheckAt}`);
		const gapMs = secondCheckAt - firstCheckAt;

		assert.ok(gapMs > 50_000 && gapMs < 80_000, `the idle pane's checks landed ${gapMs}ms apart, not about a minute`);
		assert.equal(usageRequestsOf(workspace), 2);
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a busy pane asks at its shortened minute while requests come closer together than that, and its old number renews (pi-chains-okq.24.7)", async () => {
	const standIn = await startReaderStandIn();
	const resetsAtMs = Date.now() + 2 * HOUR_MS;
	const checkedAt = Date.now() - 8 * 60_000;

	// The saved Codex number is eight minutes old (12%, age showing) and the stand-in
	// service answers 10% five-hour and 20% weekly. Codex answers here carry no usage
	// headers, so nothing beside an answer asks the reader for this login: the pane's
	// minute timer is the only ask that can renew it. The busy-messages fixture keeps
	// the pane sending requests about a second apart (well under the four-second
	// minute) while it is held open: renewing the timer's queries at each routed
	// request must not push its ask back each time, or the ask would never fire while
	// the work runs and the old number would stand until the pane went idle.
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		readerUsage: readerUsageFile({
			"codex:codex-a": readerSavedLogin("codex", ["codex-a"], [readerWindow("five_hour", 12, resetsAtMs, checkedAt)], checkedAt),
		}),
		recordStatus: true,
	});

	try {
		let firstCheckAt: number | undefined;

		const observing = (async () => {
			try {
				await waitForTestCondition("the minute ask reached the Codex stand-in", () => standIn.paths.filter((path) => path === "/codex").length >= 1, 20_000);
				firstCheckAt = Date.now();
			} catch {
				firstCheckAt = undefined;
			}
		})();

		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", {
			recordStatus: true,
			tuiSettleMs: 6000,
			footerRefreshMs: 4000,
			busyMessages: 6,
			readerStandInPort: standIn.port,
		});

		await observing;
		assertReached(run, Array.from({ length: 7 }, (): [string, string, string] => ["codex-a", "terra", "high"]));

		const lastRequestAt = Math.max(...run.requests.map((request) => request.arrivedAt ?? 0));

		assert.ok(firstCheckAt !== undefined, "the stand-in Codex service was never asked");
		assert.ok(firstCheckAt < lastRequestAt, `the minute ask reached the service at ${firstCheckAt}, after the last request at ${lastRequestAt}: the busy pane's asks were pushed back by its requests`);
		assert.equal(standIn.paths.filter((path) => path === "/codex").length, 1);
		assert.ok(
			statusRecordsOf(run, "chains-usage").some((record) => record.text?.includes("codex-a 5h 12%") && record.text?.includes("8m old")),
			"no published status showed the seeded old number and its age",
		);
		const shown = usageStatusOf(run);

		assert.ok(shown?.includes("codex-a wk 20% \u00b7 resets"), `the footer did not renew to the checked numbers: ${shown}`);
		assert.ok(!(shown?.includes("old")), `the renewed number still showed an age: ${shown}`);
	} finally {
		await standIn.close();
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a print-mode session starts no minute timer, held open past several shortened minutes (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		// The probe tool holds the print session open between its two answers for four
		// seconds, past many shortened minutes: the window a minute timer started without
		// a screen would ask in.
		probeDelayMs: 4000,
	});

	try {
		// While the session runs, the saved reading is set back in time every 250ms, as
		// minutes passing would leave it: any ask the session makes in that window finds
		// the login due and checks it, and the stand-in's request count moves. A print
		// session makes exactly two such asks of its own — the background check beside
		// each of its two answers — so the count stands at two when it exits; a minute
		// timer started without a screen would land check after check in the probe wait
		// and the count would climb past two. (Pi force-exits a finished print run, so
		// merely exiting promptly cannot judge this; the checks are the evidence.)
		const launch = launchPiIn(workspace, ["-p", "--model", "chain/work", "call the probe tool, then say hello"], { footerRefreshMs: 100 });
		const child = spawn("pi", launch.commandArgs, { cwd: launch.cwd, env: launch.env, stdio: ["ignore", "pipe", "pipe"] });

		let stopped = false;

		const aging = (async () => {
			while (!stopped) {
				ageSavedReaderLogin(workspace, "opencode-go");
				await sleep(250);
			}
		})();

		const startedAt = Date.now();
		const { status } = await runChildToCompletion(child, 30_000);
		const elapsedMs = Date.now() - startedAt;

		stopped = true;
		await aging;
		const run = outputOfLaunch(workspace, launch, status, "", "");

		assert.equal(status, 0);
		assert.ok(elapsedMs < 20_000, `the print session took ${elapsedMs}ms`);
		assertReached(run, [
			["opencode-go", "flash", "max"],
			["opencode-go", "flash", "max"],
		]);
		assert.equal(usageRequestsOf(workspace), 2);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("leaving a session for a new one ends its minute timer, while pi stays running (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
		pickModel: "test/alpha",
	});

	try {
		// The pane answers on opencode-go, then leaves that session for a new one (/new)
		// and picks a hand-made model in it. In the new session the minute timer asks only
		// about the picked model, which no reader login answers to. Once the pick stands
		// in the recorder (the usage text cleared), the saved opencode-go reading is set
		// back in time, as minutes passing would leave it: a timer left running for the
		// session that was left would find it due within one shortened minute and check
		// it again, moving the stand-in's count past the one check the left session's
		// answer made. The new session is then held open past several shortened minutes
		// and the count must still stand at one.
		const age = (async () => {
			await waitForTestCondition("the picked model cleared the usage text", () =>
				workspace.statusLog !== undefined && existsSync(workspace.statusLog) && readFileSync(workspace.statusLog, "utf8").includes('"key":"chains-usage","text":null'),
			);
			ageSavedReaderLogin(workspace, "opencode-go");
		})();

		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by flash" },
				{ prompt: "/new", answeredBy: "New session started" },
				{ prompt: "/pickmodel", answeredBy: "picked test/alpha" },
			],
			{ recordStatus: true, tuiSettleMs: 5000, footerRefreshMs: 200 },
		);

		await age;
		assertReached(run, [["opencode-go", "flash", "max"]]);
		assert.equal(usageRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a terminal session exits at once when asked (pi-chains-okq.24.7)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		// The driver asks pi to quit itself once the answer has settled, and reports success
		// only if pi is gone within five seconds, so the pane a person leaves closes at
		// once. (Pi exits itself on /quit either way, so this judges the exit a person
		// sees, not the timer's lifetime; that the timer ends with its session is judged
		// by the /new test above.) The settled session behind the ask has its footer
		// number published.
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", {
			recordStatus: true,
			tuiSettleMs: 1500,
			footerRefreshMs: 100,
			tuiQuitAfterAnswer: true,
		});

		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session with no interface publishes no footer status in print mode and does not fail", () => {
	const resetSeconds = plannedResetSeconds();

	const printed = runPi(["-p", "--model", "chain/work", "say hello"], {
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	assert.equal(usageStatusOf(printed), undefined);
	assert.equal(printed.status, 0);
});

test("a session with no interface publishes no footer status in RPC mode and does not fail", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.42, resetSeconds) },
		recordStatus: true,
	});

	try {
		const rpc = await runPiRpcIn(workspace, [{ prompt: "say hello" }], { recordStatus: true });
		assert.equal(usageStatusOf(rpc), undefined);
		assert.equal(rpc.status, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after an answer on chain/pm, the chains-model status reads as pi's footer does for the model that answered", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ pm: [{ model: "claude-bridge/claude-opus-5-5", thinking: "high" }] }),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/pm"], "say hello", "answered by claude-opus-5-5", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) pm → claude-opus-5-5 • high\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("before the first answer on a Chain role, the chains-model status reads the role alone", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ pm: [{ model: "claude-bridge/claude-opus-5-5", thinking: "high" }] }),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/pm"], "say hello", "answered by claude-opus-5-5", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(modelStatusRecordsOf(run)[0]?.text, "\u001b[90m(chain) pm\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("after a fallback, the chains-model status names the model and thinking level that answered", async () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by sol", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work → sol • max\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a hand-picked model, the chains-model status reads its provider, model and thinking level", async () => {
	const workspace = makeWorkspace({
		settings: { defaultThinkingLevel: "high" },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "claude-bridge/claude-opus-5-5"], "say hello", "answered by claude-opus-5-5", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(modelStatusOf(run), "\u001b[90m(claude-bridge) claude-opus-5-5 • high\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("on a hand-picked reasoning model at thinking off, the chains-model status reads thinking off", async () => {
	const workspace = makeWorkspace({
		settings: { defaultThinkingLevel: "off" },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "claude-bridge/claude-opus-5-5"], "say hello", "answered by claude-opus-5-5", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(modelStatusOf(run), "\u001b[90m(claude-bridge) claude-opus-5-5 • thinking off\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the thinking level changes, the chains-model status changes to the new level", async () => {
	const workspace = makeWorkspace({
		settings: { defaultThinkingLevel: "high" },
		recordStatus: true,
		pickThinking: "low",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "claude-bridge/claude-opus-5-5"], "/pickthinking", "picked thinking low", { recordStatus: true, tuiSettleMs: 300 });
		assert.deepEqual(
			modelStatusRecordsOf(run).map((record) => record.text),
			["\u001b[90m(claude-bridge) claude-opus-5-5 \u2022 high\u001b[0m", "\u001b[90m(claude-bridge) claude-opus-5-5 \u2022 low\u001b[0m"],
		);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a session with no interface publishes no chains-model status in print mode and does not fail", () => {
	const run = runPi(["-p", "--model", "chain/pm", "say hello"], {
		chainsFile: JSON.stringify({ pm: [{ model: "claude-bridge/claude-opus-5-5", thinking: "high" }] }),
		recordStatus: true,
	});

	assert.deepEqual(modelStatusRecordsOf(run), []);
	assert.equal(run.status, 0);
});

test("one header reading both sets the footer status and writes the planned mark that moves the next message", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		headers: { "claude-bridge/opus": claudeFiveHour(0.95, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "call the probe tool, then say hello", "answered by opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[31mclaude-bridge 5h 95% · resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
		assert.deepEqual(Object.keys(run.plannedMarks), ["claude-bridge"]);
		assert.equal(run.plannedMarks["claude-bridge"].utilization, 95);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a Codex rate_limits event past the early-move threshold sends the next message to the next login (pi-chains-okq.28.4)", () => {
	const resetSeconds = plannedResetSeconds();

	const run = runPi(["-p", "--model", "chain/work", "say hello", "say goodbye"], {
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		// No HTTP response and no headers: the event beside the first answer is its only reading.
		silentLogins: ["codex-a", "codex-b"],
		streamEvents: {
			"codex-a/terra": codexRateLimitsEvent({ used_percent: 95, window_minutes: 300, reset_at: resetSeconds }, null),
		},
	});

	assertReached(run, [
		["codex-a", "terra", "high"],
		["codex-b", "sol", "max"],
	]);
	assert.deepEqual(Object.keys(run.plannedMarks), ["codex-a"]);
	assert.equal(run.plannedMarks["codex-a"].utilization, 95);
	assert.ok(Math.abs(Date.parse(run.plannedMarks["codex-a"].resetsAt) - resetSeconds * 1000) < 1000);
});

test("switching to a hand-picked model changes the chains-usage text to its account at once, before any request", async () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		recordStatus: true,
		pickModel: "anthropic/opus",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "/pickmodel", "picked anthropic/opus", { recordStatus: true, tuiSettleMs: 300 });
		assert.deepEqual(
			statusRecordsOf(run, "chains-usage").map((record) => record.text),
			["\u001b[90mclaude-bridge 5h usage unknown\u001b[0m", "\u001b[90manthropic 5h usage unknown\u001b[0m"],
		);
		assert.deepEqual(run.requests, []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane on a Chain role shows, before its first request, the account the next request will go to, skipping used-up and planned accounts", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "claude-bridge/opus", thinking: "high" },
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "claude-bridge": inAnHour() },
		plannedAccounts: { "codex-a": { resetsAt: inAnHour(), utilization: 95 } },
		recordStatus: true,
		// Picking the Chain's own model by hand keeps the pane open on a notice the driver can wait
		// for, without sending the request this test is about: the status under test is the one the
		// pane published at session start, and this run sends no request at all.
		pickModel: "chain/work",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "/pickmodel", "picked chain/work", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(statusRecordsOf(run, "chains-usage")[0]?.text, "\u001b[90mopencode-go 5h usage unknown\u001b[0m");
		assert.deepEqual(run.requests, []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane's next-account preview never names a seat whose model this Mac lacks", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "antigravity/gemini-helium", thinking: "high" },
				{ model: "codex-a/terra", thinking: "max" },
			],
		}),
		recordStatus: true,
		pickModel: "chain/work",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "/pickmodel", "picked chain/work", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(statusRecordsOf(run, "chains-usage")[0]?.text, "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
		assert.deepEqual(run.requests, []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane on a seat-group entry shows, before its first request, the seat its turn names, without taking that turn", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [seatsEntry("terra", SEATS)] }),
		// One session has already started on a seat, so the turn this pane would take names codex-b.
		seatTurns: 1,
		recordStatus: true,
		pickModel: "chain/work",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "/pickmodel", "picked chain/work", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(statusRecordsOf(run, "chains-usage")[0]?.text, "\u001b[90mcodex-b 5h usage unknown\u001b[0m");
		assert.deepEqual(run.requests, []);
		// Predicting that seat only peeked at the turn count: it did not take this session's turn.
		assert.equal(readSeatTurns(accountsPath(workspace)), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a request falls back to another seat, the chains-usage text names the account that answered", async () => {
	const limit = limitFor("codex-a");
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: chainFor(limit) }),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		headers: { "codex-b/sol": codexWindow("primary", 42, 300, resetSeconds) },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by sol", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mcodex-b 5h 42% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
		assert.equal(statusRecordsOf(run, "chains-usage")[0]?.text, "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "sol", "max"],
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a turn falls onto a login that reports no response, the footer chains-usage text names that login", async () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "max" },
			],
		}),
		failures: { [`${limit.account}/${limit.model}`]: limit.message },
		silentLogins: [MUSE_LOGIN],
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [
			["codex-a", "terra", "high"],
			[MUSE_LOGIN, "muse-ember-1.1", "max"],
		]);
		assert.equal(usageStatusOf(run), `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`);
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 max\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a turn falls through two seats, the middle one on a login that reports no response, both footer texts name each seat in turn (chains-model and chains-usage)", async () => {
	const limit = limitFor("codex-a");

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "max" },
				{ model: "codex-b/sol", thinking: "low" },
			],
		}),
		failures: {
			[`${limit.account}/${limit.model}`]: limit.message,
			[`${MUSE_LOGIN}/muse-ember-1.1`]: museQuotaRefusal(),
		},
		silentLogins: [MUSE_LOGIN],
		settings: { retry: { enabled: false } },
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by sol", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [
			["codex-a", "terra", "high"],
			[MUSE_LOGIN, "muse-ember-1.1", "max"],
			["codex-b", "sol", "low"],
		]);
		// In order, both keys together: the fresh pane's texts, then each seat at the moment the
		// router sends its request — the first seat (whose usage text the preview already
		// published, so it is not redrawn unchanged), the silent middle seat it falls to, and
		// the seat it falls to next — and only then turn end republishing the last model. The
		// two texts never settle on different seats (pi-chains-okq.24.7).
		assert.deepEqual(run.statuses, [
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-usage", text: "\u001b[90mcodex-a 5h usage unknown\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 max\u001b[0m" },
			{ key: "chains-usage", text: `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m` },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 max\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 low\u001b[0m" },
			{ key: "chains-usage", text: "\u001b[90mcodex-b 5h usage unknown\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 low\u001b[0m" },
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a new pane's footer texts before its first request show the role alone and the login it will go to, then both name the seat once the request goes out (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [["codex-a", "terra", "high"]]);
		// With no successful answer behind it, the model text is the role alone before the first
		// request, while the usage text already names the login that request will go to; once
		// the request goes out, both texts name its seat.
		assert.deepEqual(collapsedStatusTextsOf(modelStatusRecordsOf(run)), [
			"\u001b[90m(chain) work\u001b[0m",
			"\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m",
		]);
		assert.deepEqual(collapsedStatusTextsOf(statusRecordsOf(run, "chains-usage")), ["\u001b[90mcodex-a 5h usage unknown\u001b[0m"]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a reopened pane's footer texts name the next seat before any message, when it differs from the seat that answered last (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		accounts: { [MUSE_LOGIN]: inAnHour() },
		silentLogins: [MUSE_LOGIN],
		recordStatus: true,
		pickModel: "chain/work",
	});

	try {
		const first = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by sol", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(first, [["codex-b", "sol", "max"]]);
		// The top entry has usage again, so the next request would climb to it: as in the fresh-pane
		// tests, re-picking the Chain's own model keeps the pane open on a notice the driver can wait
		// for without sending that request, and the texts under test are the ones the reopened pane
		// published at session start, before any message in it.
		writeAccounts(accountsPath(workspace), {});
		const priorRecords = first.statuses.length;
		const second = await runPiTuiIn(workspace, ["--session", firstSessionFile(workspace), "--model", "chain/work"], "/pickmodel", "picked chain/work", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(second, []);
		assert.deepEqual(second.statuses.slice(priorRecords, priorRecords + 2), [
			{ key: "chains-model", text: `\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m` },
			{ key: "chains-usage", text: `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m` },
		]);
		assert.equal(modelStatusOf(second), `\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m`);
		assert.equal(usageStatusOf(second), `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("switching a conversation holding an earlier answer to a Chain role that has not answered in it, both footer texts name that role's next seat before any message on it (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		recordStatus: true,
		pickModel: "chain/work",
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "anthropic/opus"],
			[
				{ prompt: "say hello", answeredBy: "answered by opus" },
				{ prompt: "/pickmodel chain/work", answeredBy: "picked chain/work" },
			],
			{ recordStatus: true, tuiSettleMs: 300 },
		);

		assert.deepEqual(
			run.requests.map((request) => [request.provider, request.model]),
			[["anthropic", "opus"]],
		);
		// The conversation holds the hand-picked answer, so the model text shows an arrow even
		// though this role has not answered in it: both texts name the seat its next request
		// would go to, past the used-up top entry, before any message goes to it.
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m");
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-b 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when no seat may take a request, a reopened pane's footer texts show the role alone and a cleared usage text (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		recordStatus: true,
		pickModel: "chain/work",
	});

	try {
		const first = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(first, [["codex-a", "terra", "high"]]);
		// Every seat is now used up, so no seat may take the next request: the reopened pane
		// shows the role alone, not the model that answered last, and its usage text is cleared.
		writeAccounts(accountsPath(workspace), { "codex-a": inAnHour(), "codex-b": inAnHour() });
		const priorRecords = first.statuses.length;
		const second = await runPiTuiIn(workspace, ["--session", firstSessionFile(workspace), "--model", "chain/work"], "/pickmodel", "picked chain/work", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(second, []);
		assert.deepEqual(second.statuses.slice(priorRecords, priorRecords + 2), [
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-usage", text: null },
		]);
		assert.equal(modelStatusOf(second), "\u001b[90m(chain) work\u001b[0m");
		assert.equal(usageStatusOf(second), undefined);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a request in the middle of a turn climbs back to a login that reports no response, both footer texts leave the earlier login for that seat (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		accounts: { [MUSE_LOGIN]: inAnHour() },
		silentLogins: [MUSE_LOGIN],
		recordStatus: true,
		// The probe tool removes the top entry's used-up mark while this live session's turn runs
		// its tool, as a reset or an upgrade would in the middle of a turn, so the request after the
		// tool result climbs back to it inside the one session.
		probeClearsAccount: MUSE_LOGIN,
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by sol" },
				{ prompt: "call the probe tool, then say hello", answeredBy: "answered by muse-ember-1.1" },
			],
			{ recordStatus: true, tuiSettleMs: 300 },
		);

		assertReached(run, [
			["codex-b", "sol", "max"],
			["codex-b", "sol", "max"],
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
		]);
		// In order, both keys together in one live session: the fresh pane's texts (the role alone,
		// the earlier login previewed), the earlier seat's pair when its requests go out in each
		// turn, and then the pair the router publishes from the serving seat at the moment the
		// climb request after the tool result goes out, with turn end republishing the model from
		// the same record. No step here is a reopened pane predicting the climb seat in advance:
		// remove the router's publishing at the moment it sends a request and the usage text
		// never leaves codex-b, while the model text names the climbed seat only at turn end.
		// The usage text is published only when it changes (pi-chains-okq.24.7): the earlier
		// seat's preview stands through its requests, and only the climb changes it.
		assert.deepEqual(run.statuses, [
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-usage", text: "\u001b[90mcodex-b 5h usage unknown\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m" },
			{ key: "chains-model", text: "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m" },
			{ key: "chains-model", text: `\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m` },
			{ key: "chains-usage", text: `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m` },
			{ key: "chains-model", text: `\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m` },
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when the next message in one live session climbs back to a login that reports no response, both footer texts leave the earlier login when that request goes out (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		// The top entry's first request is refused for quota, so the first message falls to the
		// earlier login and that refusal marks the top login used up. At the person's next
		// message the provider removes that mark from the shared file, as another session or
		// the reset would while this session sat idle between its messages.
		failures: { [`${MUSE_LOGIN}/muse-ember-1.1`]: { message: museQuotaRefusal(), times: 1 } },
		silentLogins: [MUSE_LOGIN],
		settings: { retry: { enabled: false } },
		recordStatus: true,
		inputClearsAccount: MUSE_LOGIN,
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by sol" },
				{ prompt: "say hello again", answeredBy: "answered by muse-ember-1.1" },
			],
			{ recordStatus: true, tuiSettleMs: 300 },
		);

		// One live session, two messages: the first falls from the top entry to codex-b, and the
		// second message's only request climbs straight back to the top entry. No request to
		// codex-b precedes it in the second turn, so this is a climb on the next message, not
		// the climb after a tool result inside a turn that the test above covers.
		assertReached(run, [
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
			["codex-b", "sol", "max"],
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
		]);
		const climbs = readRoutingLog(workspace).filter((line) => line.event === "climb_back");
		assert.equal(climbs.length, 1, JSON.stringify(readRoutingLog(workspace)));
		assert.equal(climbs[0].reason, "user");
		assert.deepEqual(climbs[0].from, { account: "codex-b", model: "sol" });
		assert.deepEqual(climbs[0].to, { account: MUSE_LOGIN, model: "muse-ember-1.1" });
		// No pane was reopened and no role was switched between the messages, so nothing
		// predicted the climb seat in advance: both texts leave codex-b for the climbed seat
		// only when that next message's request goes out, published by the router although
		// the climbed login reports no response. Remove the router's publishing at the moment
		// it sends a request and the usage text never leaves codex-b for the silent login.
		assert.deepEqual(collapsedStatusTextsOf(modelStatusRecordsOf(run)), [
			"\u001b[90m(chain) work\u001b[0m",
			`\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m`,
			"\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m",
			`\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m`,
		]);
		assert.deepEqual(collapsedStatusTextsOf(statusRecordsOf(run, "chains-usage")), [
			`\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`,
			"\u001b[90mcodex-b 5h usage unknown\u001b[0m",
			`\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`,
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("the chains-usage footer text names the provider login and never the model, before a request and after one (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" }] }),
		silentLogins: [MUSE_LOGIN],
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [[MUSE_LOGIN, "muse-ember-1.1", "high"]]);
		assert.equal(modelStatusOf(run), `\u001b[90m(chain) work \u2192 muse-ember-1.1 \u2022 high\u001b[0m`);
		// The first pair is the fresh pane's, published at session start before any request: the
		// usage text already names the login the first request will go to.
		assert.deepEqual(run.statuses.slice(0, 2), [
			{ key: "chains-model", text: "\u001b[90m(chain) work\u001b[0m" },
			{ key: "chains-usage", text: `\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m` },
		]);

		// Every usage text published, before the request and after it, is this one exact text: the
		// login and its usage, with no model name.
		assert.deepEqual(collapsedStatusTextsOf(statusRecordsOf(run, "chains-usage")), [`\u001b[90m${MUSE_LOGIN} 5h usage unknown\u001b[0m`]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when every seat of the Chain fails, both footer texts stay on the last seat tried (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
			"codex-b/sol": limitFor("codex-b").message,
		},
		silentLogins: ["codex-b"],
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "chain/work is used up", { recordStatus: true, tuiSettleMs: 500 });
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "sol", "max"],
		]);
		assert.deepEqual(collapsedStatusTextsOf(modelStatusRecordsOf(run)), [
			"\u001b[90m(chain) work\u001b[0m",
			"\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m",
			"\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m",
		]);
		assert.deepEqual(collapsedStatusTextsOf(statusRecordsOf(run, "chains-usage")), [
			"\u001b[90mcodex-a 5h usage unknown\u001b[0m",
			"\u001b[90mcodex-b 5h usage unknown\u001b[0m",
		]);
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work \u2192 sol \u2022 max\u001b[0m");
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-b 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when an extension sends a direct request for a Chain role the pane is not on, the footer texts stay on the hand-picked model (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		recordStatus: true,
		directModel: "chain/work",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "anthropic/opus"], "/direct", "direct answered by codex-a/terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.equal(modelStatusOf(run), "\u001b[90m(anthropic) opus \u2022 medium\u001b[0m");
		assert.equal(usageStatusOf(run), "\u001b[90manthropic 5h usage unknown\u001b[0m");
		assert.deepEqual(run.statuses.filter((record) => record.text?.includes("codex-a") || record.text?.includes("terra")), []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when an extension sends a direct request for another Chain role, the footer texts stay on the role the pane is on (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [{ model: "codex-a/terra", thinking: "high" }],
			other: [{ model: "codex-b/sol", thinking: "low" }],
		}),
		recordStatus: true,
		directModel: "chain/other",
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by terra" },
				{ prompt: "/direct", answeredBy: "direct answered by codex-b/sol" },
			],
			{ recordStatus: true, tuiSettleMs: 300 },
		);

		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "sol", "low"],
		]);
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m");
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
		assert.deepEqual(run.statuses.filter((record) => record.text?.includes("codex-b") || record.text?.includes("sol")), []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a role has answered, a hand-picked model answers and the role is picked again, both footer texts name the role's next seat (chains-model and chains-usage)", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		recordStatus: true,
		pickModel: "anthropic/opus",
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by terra" },
				{ prompt: "/pickmodel", answeredBy: "picked anthropic/opus" },
				{ prompt: "say hello", answeredBy: "answered by opus" },
				{ prompt: "/pickmodel chain/work", answeredBy: "picked chain/work" },
			],
			{ recordStatus: true, tuiSettleMs: 300 },
		);

		assert.deepEqual(
			run.requests.map((request) => [request.provider, request.model]),
			[
				["codex-a", "terra"],
				["anthropic", "opus"],
			],
		);
		// Picking the role again cleared the seat from before the switch, and the prediction for
		// the role took its place: because the conversation holds successful answers, both texts
		// now name the seat the next request on the role would go to, not the hand-picked opus
		// that answered last.
		assert.equal(modelStatusOf(run), "\u001b[90m(chain) work \u2192 terra \u2022 high\u001b[0m");
		assert.equal(usageStatusOf(run), "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("when a resumed pane climbs back to a higher entry, the chains-usage text names the account that answered", async () => {
	const resetSeconds = plannedResetSeconds();

	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "opencode-go/flash", thinking: "max" },
			],
		}),
		accounts: { "codex-a": inAnHour() },
		headers: { "codex-a/terra": codexWindow("primary", 42, 300, resetSeconds) },
		recordStatus: true,
	});

	try {
		const first = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(first, [["opencode-go", "flash", "max"]]);
		// The top entry has usage again, as when its used-up mark is removed between messages.
		writeAccounts(accountsPath(workspace), {});
		const priorRecords = statusRecordsOf(first, "chains-usage").length;
		const second = await runPiTuiIn(workspace, ["--session", firstSessionFile(workspace), "--model", "chain/work"], "say again", "answered by terra", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(second, [["codex-a", "terra", "high"]]);
		assert.equal(statusRecordsOf(second, "chains-usage").slice(priorRecords)[0]?.text, "\u001b[90mcodex-a 5h usage unknown\u001b[0m");
		assert.equal(usageStatusOf(second), `\u001b[32mcodex-a 5h 42% \u00b7 resets ${resetsHHMM(resetSeconds * 1000)}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("switching to a model pi-chains cannot map to an account clears the chains-usage text rather than showing a stale account", async () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		recordStatus: true,
		pickModel: "test/alpha",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "/pickmodel", "picked test/alpha", { recordStatus: true, tuiSettleMs: 300 });
		assert.deepEqual(
			statusRecordsOf(run, "chains-usage").map((record) => record.text),
			["\u001b[90mclaude-bridge 5h usage unknown\u001b[0m", null],
		);
		assert.deepEqual(run.requests, []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces a print-mode session's first request before its answer, with sessionId, role, login, model and thinking", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { serving: "record" });
		assertReached(run, [["codex-a", "terra", "high"]]);
		const events = servingEventsIn(workspace);
		assert.equal(events.length, 1, JSON.stringify(events));
		// The announcement carries exactly five fields: beside the fixture's own kind and its
		// request count, the record holds no field past sessionId, role, login, model and
		// thinking, and the model names no provider in front of it.
		assert.deepEqual(Object.keys(events[0]).sort(), ["kind", "login", "model", "requestsLogged", "role", "sessionId", "thinking"]);
		assert.deepEqual(servingPayloadOf(events[0]), {
			sessionId: sessionIdOfRun(run),
			role: "work",
			login: "codex-a",
			model: "terra",
			thinking: "high",
		});
		// Heard before the answer ended: when the announcement arrived, the provider had logged
		// no request yet, so this seat's own request had not reached it. An announcement sent
		// only at the answer's end would have counted that request.
		assert.equal(events[0].requestsLogged, 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces each seat as one turn falls through several seats, in order, before each seat's answer", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "max" },
				{ model: "codex-b/sol", thinking: "low" },
			],
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
			[`${MUSE_LOGIN}/muse-ember-1.1`]: museQuotaRefusal(),
		},
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { serving: "record" });
		assertReached(run, [
			["codex-a", "terra", "high"],
			[MUSE_LOGIN, "muse-ember-1.1", "max"],
			["codex-b", "sol", "low"],
		]);
		const events = servingEventsIn(workspace);
		const sessionId = sessionIdOfRun(run);
		// One announcement per seat, in the order the requests went out, each carrying that
		// seat's login, model and thinking level.
		assert.deepEqual(events.map(servingPayloadOf), [
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
			{ sessionId, role: "work", login: MUSE_LOGIN, model: "muse-ember-1.1", thinking: "max" },
			{ sessionId, role: "work", login: "codex-b", model: "sol", thinking: "low" },
		]);
		// Each arrived as its request went out: when the first announcement arrived the provider
		// had logged no request, when the second it had logged only the first seat's, and when
		// the third only the first two seats'. An announcement sent only after a seat's answer
		// had ended, answered or failed, would have counted that seat's request too.
		assert.deepEqual(events.map((event) => event.requestsLogged), [0, 1, 2]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces a later climb back to a higher seat", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: `${MUSE_LOGIN}/muse-ember-1.1`, thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		// The top entry's first request is refused for quota, so the first message falls to the
		// earlier login and that refusal marks the top login used up. At the next message the
		// provider removes that mark, as another session or the reset would while idle.
		failures: { [`${MUSE_LOGIN}/muse-ember-1.1`]: { message: museQuotaRefusal(), times: 1 } },
		settings: { retry: { enabled: false } },
		inputClearsAccount: MUSE_LOGIN,
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say hello again"], { serving: "record" });
		assertReached(run, [
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
			["codex-b", "sol", "max"],
			[MUSE_LOGIN, "muse-ember-1.1", "high"],
		]);
		const events = servingEventsIn(workspace);
		const sessionId = sessionIdOfRun(run);
		// The fall's two seats, then the climb back to the higher seat on the next message.
		assert.deepEqual(events.map(servingPayloadOf), [
			{ sessionId, role: "work", login: MUSE_LOGIN, model: "muse-ember-1.1", thinking: "high" },
			{ sessionId, role: "work", login: "codex-b", model: "sol", thinking: "max" },
			{ sessionId, role: "work", login: MUSE_LOGIN, model: "muse-ember-1.1", thinking: "high" },
		]);
		// Each announcement arrived as its request went out: the provider's logged-request
		// count at each one trails the requests by that seat's own, including the climb's,
		// whose request had not reached the provider when it was announced.
		assert.deepEqual(events.map((event) => event.requestsLogged), [0, 1, 2]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving keeps the last seat tried as the last announcement when every seat fails", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({
			work: [
				{ model: "codex-a/terra", thinking: "high" },
				{ model: "codex-b/sol", thinking: "max" },
			],
		}),
		failures: {
			"codex-a/terra": limitFor("codex-a").message,
			"codex-b/sol": limitFor("codex-b").message,
		},
		settings: { retry: { enabled: false } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { serving: "record", expectFailure: true });
		assert.notEqual(run.status, 0);
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-b", "sol", "max"],
		]);
		const sessionId = sessionIdOfRun(run);
		const events = servingEventsIn(workspace);
		assert.deepEqual(events.map(servingPayloadOf), [
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
			{ sessionId, role: "work", login: "codex-b", model: "sol", thinking: "max" },
		]);
		// Each announcement arrived as its request went out, before the provider had logged
		// that seat's failed request.
		assert.deepEqual(events.map((event) => event.requestsLogged), [0, 1]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces nothing for a retry or a second message on the same seat", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		failures: { "codex-a/terra": { message: "provider overloaded: the server is busy", times: 1 } },
		settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } },
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello", "say goodbye"], { serving: "record" });
		// The second request is pi's retry of the first, on the same seat; the third is the
		// second message, also on that seat.
		assertReached(run, [
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
			["codex-a", "terra", "high"],
		]);
		const sessionId = sessionIdOfRun(run);
		assert.deepEqual(servingEventsIn(workspace).map(servingPayloadOf), [
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces again on a resumed session's first request, on the same seat", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
	});

	try {
		const first = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { serving: "record" });
		assertReached(first, [["codex-a", "terra", "high"]]);
		const second = runPiIn(workspace, ["-p", "--session", firstSessionFile(workspace), "--model", "chain/work", "say hello again"], { serving: "record" });
		assertReached(second, [["codex-a", "terra", "high"]]);
		const sessionId = sessionIdOfRun(first);
		// The resumed session's first request announces the seat again, though it is the seat
		// the session's earlier run last used.
		assert.deepEqual(servingEventsIn(workspace).map(servingPayloadOf), [
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces nothing for a hand-picked model", () => {
	const workspace = makeWorkspace();

	try {
		const run = runPiIn(workspace, ["-p", "--model", "anthropic/opus", "say hello"], { serving: "record" });
		assert.deepEqual(
			run.requests.map((request) => [request.provider, request.model]),
			[["anthropic", "opus"]],
		);
		assert.deepEqual(servingEventsIn(workspace), []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces nothing for a pane opened or switched with no message sent", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		pickModel: "anthropic/opus",
	});

	try {
		// The pane opens on the Chain role, which predicts the seat its next request would go
		// to, then switches away to a hand-picked model and back to the role, predicting that
		// seat again. No message goes out on the role at any point, so no predicted seat is
		// ever announced.
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "/pickmodel", answeredBy: "picked anthropic/opus" },
				{ prompt: "/pickmodel chain/work", answeredBy: "picked chain/work" },
			],
			{ serving: "record", tuiSettleMs: 300 },
		);

		assert.deepEqual(run.requests, []);
		assert.deepEqual(servingEventsIn(workspace), []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces nothing for a direct request another extension makes for a role the session is not on", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		directModel: "chain/work",
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "anthropic/opus"], "/direct", "direct answered by codex-a/terra", { serving: "record", tuiSettleMs: 300 });
		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.deepEqual(servingEventsIn(workspace), []);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving announces again when a session returns from a hand-picked model to a Chain role, on the same seat", async () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
		pickModel: "anthropic/opus",
	});

	try {
		const run = await runPiTuiStepsIn(
			workspace,
			["--model", "chain/work"],
			[
				{ prompt: "say hello", answeredBy: "answered by terra" },
				{ prompt: "/pickmodel", answeredBy: "picked anthropic/opus" },
				{ prompt: "say hello", answeredBy: "answered by opus" },
				{ prompt: "/pickmodel chain/work", answeredBy: "picked chain/work" },
				{ prompt: "say hello again", answeredBy: "answered by terra" },
			],
			{ serving: "record", tuiSettleMs: 300 },
		);

		assert.deepEqual(
			run.requests.map((request) => [request.provider, request.model]),
			[
				["codex-a", "terra"],
				["anthropic", "opus"],
				["codex-a", "terra"],
			],
		);
		const events = servingEventsIn(workspace);
		const sessionId = sessionIdOfRun(run);
		// The hand-picked model's request announced nothing, and the return to the role
		// announced the same seat again, because selecting the hand-picked model cleared the
		// seat the serving-seat record held and the role's prediction took its place.
		assert.deepEqual(events.map(servingPayloadOf), [
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
			{ sessionId, role: "work", login: "codex-a", model: "terra", thinking: "high" },
		]);
		// Each announcement arrived as its request went out: the first before the provider had
		// logged any request, the return's after it had logged the first terra request and the
		// hand-picked opus request but before it had logged the return's own terra request.
		assert.deepEqual(events.map((event) => event.requestsLogged), [0, 2]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("pi-chains:serving still gets its answer when the listener throws", () => {
	const workspace = makeWorkspace({
		chainsFile: JSON.stringify({ work: [{ model: "codex-a/terra", thinking: "high" }] }),
	});

	try {
		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], { serving: "throw" });
		assertReached(run, [["codex-a", "terra", "high"]]);
		assert.match(run.stdout, /answered by terra/);
		// The listener heard the announcement, recorded it, and then failed; the request went
		// out and answered as usual anyway.
		assert.equal(servingEventsIn(workspace).length, 1, JSON.stringify(servingEventsIn(workspace)));
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** One window in the usage reader's saved file: its id, percent used, reset time and the time that number was checked, in epoch milliseconds. */
const readerWindow = (id: string, percentUsed: number, resetsAt: number, checkedAt: number = Date.now()) => ({ id, percentUsed, resetsAt, checkedAt });

/** One login in the usage reader's saved file, with one good check at the time given. */
const readerSavedLogin = (provider: string, piLogins: Array<string>, windows: Array<ReturnType<typeof readerWindow>>, checkedAt: number = Date.now()) => ({
	provider,
	piLogins,
	plan: null,
	accountName: null,
	windows,
	windowsCheckedAt: checkedAt,
	lastCheckedAt: checkedAt,
	check: { state: "good", checkedAt },
});

/** The usage reader's saved file holding the logins given, by their reader ids. */
const readerUsageFile = (logins: Record<string, ReturnType<typeof readerSavedLogin>>) => ({ logins });

/** The usage reader's saved file in a workspace: under its state folder, or the fake home's local state beside it. */
const readerStatePathOf = (workspace: Workspace): string =>
	join(workspace.stateHome ?? join(workspace.home, ".local", "state"), "pi-chains", "usage.json");

/** Write the usage reader's saved file in a workspace, as a reader check in another process would leave it. */
const writeReaderUsage = (workspace: Workspace, contents: JsonValue): void => {
	mkdirSync(dirname(readerStatePathOf(workspace)), { recursive: true });
	writeFileSync(readerStatePathOf(workspace), JSON.stringify(contents));
};

/** Make one saved login's numbers an old check's, so the next reader ask checks it again: its check and window times two minutes ago. */
const ageSavedReaderLogin = (workspace: Workspace, loginId: string): void => {
	const path = readerStatePathOf(workspace);

	if (!existsSync(path)) {return;}

	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

	assert.ok(isJsonObject(parsed) && isJsonObject(parsed.logins));

	const entry = parsed.logins[loginId];

	assert.ok(isJsonObject(entry));

	const aged = Date.now() - 120_000;

	entry.lastCheckedAt = aged;
	entry.windowsCheckedAt = aged;

	if (isJsonObject(entry.check)) {entry.check.checkedAt = aged;}

	if (Array.isArray(entry.windows)) {
		for (const window of entry.windows) {
			if (isJsonObject(window)) {window.checkedAt = aged;}
		}
	}

	writeFileSync(path, JSON.stringify(parsed));
};

/** How many requests were sent to OpenCode Go's usage service, as the test provider logged them. */
const usageRequestsOf = (workspace: Workspace): number => readJsonLines<object>(workspace.openCodeGoUsageLog).length;

/** How many requests were sent to Token Harbor's allowance check, as the test provider logged them. */
const tokenHarborAllowanceRequestsOf = (workspace: Workspace): number => readJsonLines<object>(workspace.tokenHarborAllowanceLog).length;

const inTwoHoursIso = (): string => new Date(Date.now() + 2 * HOUR_MS).toISOString();
const inThreeHoursIso = (): string => new Date(Date.now() + 3 * HOUR_MS).toISOString();

test("an OpenCode Go answer asks the usage reader, which checks OpenCode Go's usage service once", () => {
	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, inTwoHoursIso()),
	});

	try {
		runPiIn(workspace, ["-p", "--model", "opencode-go/flash", "say hello"]);
		assert.equal(usageRequestsOf(workspace), 1);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("OpenCode Go's footer status shows the usage reader's rolling numbers", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: openCodeGoChain,
		openCodeGoUsage: openCodeGoUsage(42, resetsAt),
		recordStatus: true,
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 42% · resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("an Antigravity login with no reader login shows its usage as unknown", async () => {
	const workspace = makeWorkspace({ recordStatus: true });

	try {
		const run = await runPiTuiIn(workspace, ["--model", "antigravity/pro"], "say hello", "answered by pro", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), "\u001b[90mantigravity 5h usage unknown\u001b[0m");
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked Antigravity model shows the usage reader's saved gemini reading in the footer (pi-chains-okq.24.6)", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		recordStatus: true,
		readerUsage: readerUsageFile({
			gemini: readerSavedLogin("gemini", ["antigravity"], [readerWindow("five_hour", 42, Date.parse(resetsAt))]),
		}),
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "antigravity/pro"], "say hello", "answered by pro", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mantigravity 5h 42% \u00b7 resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked Token Harbor model maps to its login, and the footer shows the usage reader's weekly reading for it (pi-chains-okq.14.1)", async () => {
	const resetsAt = new Date(Date.now() + 3 * 24 * HOUR_MS).toISOString();

	const workspace = makeWorkspace({
		recordStatus: true,
		tokenHarborAllowance: tokenHarborAllowance({ plan_used_pct: 42, reset_at: resetsAt }),
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "tokenharbor/muse-ember-1.1"], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mtokenharbor wk 42% · resets ${resetsWeekdayHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a hand-picked Token Harbor model with no reader numbers shows usage unknown in gray, and the footer sends no allowance check (pi-chains-okq.14.1)", async () => {
	const workspace = makeWorkspace({ recordStatus: true });

	try {
		const run = await runPiTuiIn(workspace, ["--model", "tokenharbor/muse-ember-1.1"], "say hello", "answered by muse-ember-1.1", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), "\u001b[90mtokenharbor 5h usage unknown\u001b[0m");
		assert.equal(tokenHarborAllowanceRequestsOf(workspace), 0);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane sends its first request past a login the usage reader's saved numbers say is planned", async () => {
	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		recordStatus: true,
		readerUsage: readerUsageFile({
			claude: readerSavedLogin("claude", ["anthropic", "claude-bridge"], [readerWindow("five_hour", 96, Date.parse(inThreeHoursIso()))]),
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 10, Date.parse(inTwoHoursIso()))]),
		}),
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 300 });
		assertReached(run, [["opencode-go", "flash", "max"]]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("a fresh pane's footer status names the login its first request goes to, past a login the usage reader's saved numbers say is planned", async () => {
	const resetsAt = inTwoHoursIso();

	const workspace = makeWorkspace({
		chainsFile: claudeChain,
		recordStatus: true,
		readerUsage: readerUsageFile({
			claude: readerSavedLogin("claude", ["anthropic", "claude-bridge"], [readerWindow("five_hour", 96, Date.parse(inThreeHoursIso()))]),
			"opencode-go": readerSavedLogin("opencode-go", ["opencode-go"], [readerWindow("five_hour", 10, Date.parse(resetsAt))]),
		}),
	});

	try {
		const run = await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by flash", { recordStatus: true, tuiSettleMs: 300 });
		assert.equal(usageStatusOf(run), `\u001b[32mopencode-go 5h 10% · resets ${resetsHHMM(Date.parse(resetsAt))}\u001b[0m`);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** One looping pi as the looping fixture recorded it: its own pid and its parent's. */
type LoopingPi = { pid: number; ppid: number };

/** Whether a pid still names a live process. */
const pidAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);

		return true;
	} catch {
		return false;
	}
};

/** Stop one process for certain, when it is still there to stop. */
const killPid = (pid: number): void => {
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Already gone; the caller checks what is left by polling.
	}
};

test("a looping pi that reaches its time limit is stopped with SIGKILL and the single-pi helper reports the failure instead of hanging (pi-chains-okq.26.1)", () => {
	const workspace = makeWorkspace();
	const readyFile = join(workspace.dir, "looping.jsonl");

	try {
		const startedAt = Date.now();

		const run = runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], {
			loopReadyFile: readyFile,
			// 10s, not 5s: the limit starts at spawn, so pi must have its start-up (loading
			// the looping fixture included) well inside it even on a loaded Mac.
			timeoutMs: 10_000,
			expectFailure: true,
		});

		const elapsedMs = Date.now() - startedAt;
		const [looping] = readJsonLines<LoopingPi>(readyFile);

		assert.ok(looping, "the looping pi never recorded its pid");
		assert.notEqual(run.status, 0, run.stderr || run.stdout || "the single-pi helper reported success for a pi stopped at its time limit");
		assert.ok(elapsedMs >= 9000 && elapsedMs < 30_000, `the single-pi helper returned after ${elapsedMs}ms, not at its shortened 10s limit`);
		assert.equal(pidAlive(looping.pid), false, `looping pi ${looping.pid} is still running after its time limit`);
	} finally {
		for (const looping of readJsonLines<LoopingPi>(readyFile)) {killPid(looping.pid);}

		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

/** What an inner test records before it starts pi: its pid, its runner's, the pids of the outer runs it belongs to, nearest first, and its workspace. */
type InnerTest = { pid: number; ppid: number; outerPids: Array<number>; workspaceDir: string };

/** One separate Node test runner an outer test started, which it can kill, and the folder that run records its processes in. */
type LoopingRun = {
	dir: string;
	runner: ReturnType<typeof spawn>;
	output: string;
};

/** The inner test of a run, once it has recorded itself. */
const innerTestIn = (dir: string): InnerTest | undefined => readJsonLines<InnerTest>(join(dir, "inner-test.jsonl"))[0];

/** The file each looping pi of a run records itself in. */
const loopReadyFileIn = (dir: string): string => join(dir, "looping.jsonl");

/** The looping pis of a run that have recorded themselves, oldest first. */
const loopingPisIn = (dir: string): Array<LoopingPi> => readJsonLines<LoopingPi>(loopReadyFileIn(dir));

/**
 * Run one test of this file, named by a pattern only it matches, in a separate Node test
 * runner that the calling test can kill. CHAINS_TEST_LOOP_DIR hands the run its folder. A
 * test that is itself in such a run passes the same folder on, so the outermost test sees
 * what the innermost one records.
 */
const startLoopingRun = (testNamePattern: string): LoopingRun => {
	const dir = process.env.CHAINS_TEST_LOOP_DIR ?? mkdtempSync(join(tmpdir(), "pi-chains-loop-"));
	const env: NodeJS.ProcessEnv = { ...process.env, CHAINS_TEST_LOOP_DIR: dir, CHAINS_TEST_RUN_PIDS: testRunPids().join(",") };

	// This test process carries NODE_TEST_CONTEXT from the runner that started it; a runner
	// inheriting it acts as that runner's child and runs no test of its own.
	delete env.NODE_TEST_CONTEXT;

	const runner = spawn(
		process.execPath,
		["--experimental-strip-types", "--no-warnings", "--test", `--test-name-pattern=${testNamePattern}`, join(root, "tests", "chains.test.ts")],
		{ cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
	);

	const run: LoopingRun = { dir, runner, output: "" };

	for (const stream of [runner.stdout, runner.stderr]) {
		stream.on("data", (chunk: Buffer) => {
			run.output += chunk.toString();
		});
	}

	return run;
};

/** Wait until a run's inner test and the expected number of looping pis have recorded themselves, failing at once when the runner ends first. */
const waitForLoopingRun = async (run: LoopingRun, expectedPis: number): Promise<{ inner: InnerTest; pis: Array<LoopingPi> }> => {
	const deadline = Date.now() + 30_000;

	while (Date.now() < deadline && run.runner.exitCode === null && run.runner.signalCode === null) {
		const inner = innerTestIn(run.dir);
		const pis = loopingPisIn(run.dir);

		if (inner && pis.length >= expectedPis) {return { inner, pis };}

		await sleep(10);
	}

	throw new Error(`the run ended, or 30s passed, before its inner test and ${expectedPis} looping pi(s) recorded themselves; its output ended: ${run.output.slice(-1000)}`);
};

/** Whether every pid is gone, waiting a few seconds for processes that stop themselves to do so. */
const waitForPidsGone = async (pids: Array<number>): Promise<boolean> => {
	const deadline = Date.now() + 5000;

	while (pids.some(pidAlive) && Date.now() < deadline) {await sleep(50);}

	return !pids.some(pidAlive);
};

/** Stop every process a looping run started, even when no pi recorded itself, and remove every folder it made. */
const stopLoopingRun = async (run: LoopingRun): Promise<void> => {
	const inner = innerTestIn(run.dir);

	const pids = [
		...(run.runner.pid === undefined ? [] : [run.runner.pid]),
		...(inner ? [inner.pid, inner.ppid] : []),
		...loopingPisIn(run.dir).flatMap((pi) => [pi.pid, pi.ppid]),
	];

	for (const pid of pids) {killPid(pid);}

	await waitForPidsGone(pids);

	if (inner) {rmSync(inner.workspaceDir, { recursive: true, force: true });}

	rmSync(run.dir, { recursive: true, force: true });
};

test("killing the process that started a looping pi leaves no pi behind through the single-pi helper (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the single helper");

	try {
		const { inner, pis: [looping] } = await waitForLoopingRun(run, 1);
		killPid(inner.pid);
		assert.ok(await waitForPidsGone([looping.pid]), `looping pi ${looping.pid} is still running after the process that started it was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing the process that started looping pis leaves no pi behind through the together helper (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the together helper");

	try {
		const { inner, pis } = await waitForLoopingRun(run, 2);
		const piPids = pis.map((pi) => pi.pid);
		killPid(inner.pid);
		assert.ok(await waitForPidsGone(piPids), `one of the looping pis ${piPids.join(", ")} is still running after the process that started them was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing the process that started a looping pi leaves no pi behind through the RPC helper (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the RPC helper");

	try {
		const { inner, pis: [looping] } = await waitForLoopingRun(run, 1);
		killPid(inner.pid);
		assert.ok(await waitForPidsGone([looping.pid]), `looping pi ${looping.pid} is still running after the process that started it was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing the process that started a looping pi leaves no pi or driver behind through the pseudo-terminal helper (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the pseudo-terminal helper");

	try {
		const { inner, pis: [looping] } = await waitForLoopingRun(run, 1);
		killPid(inner.pid);
		assert.ok(await waitForPidsGone([looping.pid, looping.ppid]), `looping pi ${looping.pid} or its driver ${looping.ppid} is still running after the process that started it was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing only Node's test runner leaves no looping pi behind (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the single helper");

	try {
		const { inner, pis: [looping] } = await waitForLoopingRun(run, 1);
		assert.equal(inner.ppid, run.runner.pid, "the inner test's parent is not the test runner this test started");
		killPid(inner.ppid);
		assert.ok(await waitForPidsGone([looping.pid]), `looping pi ${looping.pid} is still running after only the test runner was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing only the pseudo-terminal driver leaves no looping pi behind (pi-chains-okq.26.1)", async () => {
	const run = startLoopingRun("inner looping pi through the pseudo-terminal helper");

	try {
		const { pis: [looping] } = await waitForLoopingRun(run, 1);
		killPid(looping.ppid);
		assert.ok(await waitForPidsGone([looping.pid]), `looping pi ${looping.pid} is still running after only its pseudo-terminal driver was killed`);
	} finally {
		await stopLoopingRun(run);
	}
});

test("killing the outer test run while its inner run is starting leaves no looping pi behind (pi-chains-okq.26.1)", async () => {
	// The outer run is the single-pi test above, which starts an inner run of its own.
	const run = startLoopingRun("leaves no pi behind through the single-pi helper");

	try {
		// No pi is waited for: the inner test records itself just before it starts one.
		const { inner } = await waitForLoopingRun(run, 0);
		const [outerTestPid, outerRunnerPid] = inner.outerPids;
		assert.equal(outerRunnerPid, run.runner.pid, "the inner test does not belong to the outer run this test started");
		killPid(outerRunnerPid);
		killPid(outerTestPid);
		// The inner test waits for its pi, so it ends only once that pi has stopped.
		assert.ok(await waitForPidsGone([inner.pid, inner.ppid]), `inner test process ${inner.pid} or its runner ${inner.ppid} is still running after the outer run was killed`);
		assert.ok(await waitForPidsGone(loopingPisIn(run.dir).map((pi) => pi.pid)), "a looping pi is still running after the outer run was killed");
	} finally {
		await stopLoopingRun(run);
	}
});

/**
 * The folder the outer test handed the inner tests below. Each inner test starts a looping
 * pi through one launch helper and waits for it. In a normal run they are skipped, because
 * no outer test is there to kill anything and pi would loop until its helper's time limit.
 */
const loopDir = process.env.CHAINS_TEST_LOOP_DIR;

/**
 * A workspace for an inner test, and the options that make its pi loop. The inner test
 * records itself before pi starts, for two uses: stopLoopingRun can stop it and remove its
 * workspace even when no pi ever records itself, and the test that kills an outer run
 * learns from it when to kill and which outer test process to kill.
 */
const prepareInnerTest = () => {
	assert.ok(loopDir, "the inner test has no folder from its outer test");
	const workspace = makeWorkspace();
	const [, , ...outerPids] = testRunPids();
	const inner: InnerTest = { pid: process.pid, ppid: process.ppid, outerPids, workspaceDir: workspace.dir };
	writeFileSync(join(loopDir, "inner-test.jsonl"), `${JSON.stringify(inner)}\n`);

	return { workspace, options: { loopReadyFile: loopReadyFileIn(loopDir), expectFailure: true } };
};

test("inner looping pi through the single helper", { skip: !loopDir }, () => {
	const { workspace, options } = prepareInnerTest();

	try {
		runPiIn(workspace, ["-p", "--model", "chain/work", "say hello"], options);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("inner looping pi through the together helper", { skip: !loopDir }, async () => {
	const { workspace, options } = prepareInnerTest();

	try {
		await runPiTogetherIn(workspace, [
			{ args: ["-p", "--model", "chain/work", "say hello"], options },
			{ args: ["-p", "--model", "chain/scout", "say hello"], options },
		]);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("inner looping pi through the RPC helper", { skip: !loopDir }, async () => {
	const { workspace, options } = prepareInnerTest();

	try {
		await runPiRpcIn(workspace, [{ prompt: "say hello" }], options);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});

test("inner looping pi through the pseudo-terminal helper", { skip: !loopDir }, async () => {
	const { workspace, options } = prepareInnerTest();

	try {
		await runPiTuiIn(workspace, ["--model", "chain/work"], "say hello", "answered by alpha", options);
	} finally {
		rmSync(workspace.dir, { recursive: true, force: true });
	}
});
