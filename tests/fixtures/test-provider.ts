/**
 * The outside service the Chains tests talk to: pi providers that answer each request with
 * the model's name and record which provider, model and thinking level each request
 * reached in CHAINS_TEST_LOG, one JSON object a line.
 *
 * The Chains extension is the code under test. This file stands in for the real providers
 * at the edge of the system, so a test can see which account each request reached without
 * spending an account or reading inside the extension. Each provider is one account, as
 * codex-a, codex-b, claude-bridge and opencode-go are on the Mac, and test is
 * the plain provider the first Chains tests use.
 *
 * CHAINS_TEST_FAILURES names a JSON object from "provider/model" to a failure: a string
 * makes every request to that model fail with that message; {message, times} makes only the
 * first `times` requests fail, for a transient error pi retries; {message, after} lets the
 * first `after` requests answer, for an account that runs out mid-session.
 * The file is re-read for each request, so a test can rewrite it between prompts of one
 * session running in this process.
 *
 * CHAINS_TEST_SILENT_LOGINS names a JSON list of logins (provider names) whose providers never
 * report a response: no onResponse call, so pi's after_provider_response event never fires for
 * their answers, as with the Muse Code and Antigravity bridges. Every other login reports each
 * response, headers or not.
 *
 * CHAINS_TEST_HEADERS names a JSON object from "provider/model" to the HTTP headers that model
 * reports with a response, through the same onResponse callback a real provider uses, so
 * pi's after_provider_response event carries them: a value is one header set for every
 * response, or a list whose nth entry is the headers of the nth response to that model
 * (no entry, no headers). A Claude login's models use the claude-bridge API (pi-claude-bridge
 * registers its models with that API, not anthropic-messages) and a Codex login's the
 * openai-codex-responses API, as on a real Mac; every other provider here uses a test API of its own.
 *
 * A user message that says "probe" makes the model call the probe tool, unless a tool result has
 * already followed it, and the request that follows the tool's result answers in text. The last user
 * message with "probe" is the prompt, even when a notice the extension leaves after it is nearer the
 * end of the context. So a test can see one turn that makes a request, runs a tool, and makes
 * another request, which is the continuation pi routes after each tool call.
 *
 * CHAINS_TEST_PROBE_CLEARS_ACCOUNT names an account whose mark the probe tool removes when it runs, so a
 * test can see an account gain usage again while a turn is running its tool.
 *
 * CHAINS_TEST_PROBE_AGES_ACCOUNT names an account whose mark the probe tool leaves in place but makes
 * due its retry probe (triedAt 20 minutes ago), as though 15 minutes passed while a turn ran its tool.
 *
 * CHAINS_TEST_FAILURE_CLEARS_ACCOUNT names an account whose mark a failing request removes before it
 * answers with its error, as another session's clearing would while the request was in flight, so a
 * test can see a higher entry gain usage between a request and pi's retry of it.
 *
 * CHAINS_TEST_INPUT_CLEARS_PLANNED names a login whose planned mark the provider removes from the shared
 * file at each new message, so a test can see the mark cleared (by another session's reading, or by the
 * reset passing) between one turn settling and the person's next message arriving.
 *
 * CHAINS_TEST_INPUT_CLEARS_ACCOUNT names a login whose used-up mark the provider removes from the shared
 * file at each new message, so a test can see that mark cleared between one turn settling and the
 * person's next message arriving, and the next message climb back to it in the same live session.
 *
 * CHAINS_TEST_CACHE_READ is the prompt-cache read, in tokens, every answer reports, as a warm cache
 * does: the cached-compaction add-on takes its cached path only for an answer that read its cache.
 *
 * CHAINS_TEST_SUMMARY_HANG=1 makes a compaction summary request — the one whose leading system
 * message carries pi's summarization prompt — wait until its request is aborted and then take
 * a short while to unwind, as a summary request to a stalled service does when it is stopped,
 * so a test can see a compaction that never ends stopped from outside, and a caller that moves
 * on without waiting for the unwind while pi still counts the compaction as running.
 *
 * CHAINS_TEST_PROBE_DELAY_MS is how long the probe tool waits, in real time, when it runs: a test
 * whose run compacts through pi gives the add-on's post-compaction card its moment to land while
 * the session is still active, which print mode would otherwise exit past.
 *
 * CHAINS_TEST_BEFORE_SETTLE_DELAY_MS is how long this provider's agent_before_settle handler waits
 * when the turn's last assistant message is the Chains route's used-up error: a test can send an
 * abort during that wait, while the run is at its settle boundary with every entry marked used up,
 * as a person pressing Escape at that moment would.
 *
 * CHAINS_TEST_STANDIN_USAGE names a JSON file holding the payload the stand-in provider
 * part's service (tests/fixtures/standin-provider.mjs, pi-chains-okq.24.14) answers with,
 * so a test can add a whole new provider to the reader with no change in the extension.
 * CHAINS_TEST_OPENCODE_GO_USAGE names a JSON file holding the payload OpenCode Go's usage service
 * (GET https://opencode.ai/inference/go/v1/usage) returns, so a test can give an opencode-go
 * answer a rolling 5-hour reading without the extension spending a real request on the service:
 * this file stands in for that service at the edge, answering only that URL and passing every
 * other fetch through. Without the file the service answers 404, as it does for a key it does not
 * cover, so an answer carries no reading. CHAINS_TEST_OPENCODE_GO_USAGE_HANG=1 makes the service
 * never answer in any useful time: it settles only when the fetch's own abort signal fires, or
 * after 8 seconds, on a timer that is not unref'd — like a real stalled fetch's open socket, it
 * holds a print-mode process open until the fetch is aborted, so a session that waits on it
 * is visibly delayed and one that aborts it on shutdown finishes at once.
 * CHAINS_TEST_OPENCODE_GO_USAGE_DELAY_MS answers the service after that many milliseconds, on
 * the same kind of timer, so a test can see a reading arrive after the session's last answer:
 * the fetch's abort signal still cuts it short, as a real fetch's does.
 * CHAINS_TEST_OPENCODE_GO_USAGE_LOG names a file each request to the usage service is appended to, one
 * line each, so a test can count the requests the extension sent it, whatever the service answered.
 * CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE names a JSON file holding the payload Token Harbor's allowance
 * check (GET https://tokenharbor.ai/api/cli/free-tier) returns, so a test can make a failed Token
 * Harbor request look like a spent Pass or free allowance without asking the real service: this
 * file stands in for that check at the edge, answering only that URL. Without the file the check
 * answers 404, as it does for a key it cannot read, so the failure stays an ordinary one.
 * CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE_LOG names a file each request to the check is appended to, one
 * line each, so a test can count them.
 *
 * Each request also builds the payload a real provider would send — its model and its
 * messages, its reasoning effort when the request carries one (as a real provider encodes
 * the level it was sent at in its payload, which is how the cached-compaction add-on reads
 * back the level a captured request went out at), plus a service_tier when
 * CHAINS_TEST_PAYLOAD_SERVICE_TIER names one, as the other Mac's login add-on leaves it —
 * passes it through the onPayload pi's before_provider_request handlers replace (models on
 * the claude-bridge API excepted: the real bridge provider never calls onPayload, so its
 * requests are captured at message_start instead and the add-on reads no level from a
 * payload), and records the final payload beside the request without its messages field,
 * so a test can read the service_tier the request actually carried.
 * CHAINS_TEST_PAYLOAD_MODEL replaces the model the payload names, so a test can give a
 * request a payload that is not the routed model.
 *
 * CHAINS_TEST_STREAM_EVENTS names a JSON object from "provider/model" to a raw provider
 * stream event (one event for every request to that model, or a list whose nth entry is
 * the nth request's event): the provider hands it to pi's onProviderStreamEvent before it
 * answers or fails, as pi's Codex adapter hands extensions each parsed stream event before
 * it reduces the event to an answer or an error sentence, so pi's provider_stream_event
 * handlers see the shape a provider sent. CHAINS_TEST_STREAM_EVENT_SIGNAL names a file
 * each emitted stream event appends its "provider/model" to, and
 * CHAINS_TEST_STREAM_EVENT_DELAY_BY_MODEL names a JSON object from "provider/model" to
 * milliseconds the provider waits after emitting that model's stream event, before it
 * answers or fails: together they let a test hold one request in flight in one pi
 * process while another runs beside it. CHAINS_TEST_STREAM_EVENT_BEFORE_DELAY_BY_MODEL
 * names the same kind of object for milliseconds the provider waits before emitting
 * that model's stream event at all, so a test can hold one request in flight while
 * another starts and only then let the first request's event arrive.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { saveAnswerReadings } from "../../lib/usage/reader.mjs";

const api = "chains-test";
const log = process.env.CHAINS_TEST_LOG ?? "/dev/null";
const accountsFile = process.env.CHAINS_TEST_ACCOUNTS;

type Failure = string | { message: string; times?: number; after?: number };

/** The failures file as it stands now, re-read per request so a test can rewrite it between prompts of one session running in this process. */
const failuresNow = (): Record<string, Failure> => {
	const path = process.env.CHAINS_TEST_FAILURES;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, Failure>;
	} catch {
		return {};
	}
};

/** One response's headers, as a JSON file names them. */
type HeaderSet = { headers: Record<string, string> };

/** The headers each model reports, by "provider/model": one set always, or a list per response. */
type HeaderSpec = HeaderSet | Array<HeaderSet>;

const responseHeaders: Record<string, HeaderSpec> = (() => {
	const path = process.env.CHAINS_TEST_HEADERS;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, HeaderSpec>;
	} catch {
		return {};
	}
})();

/** The shared accounts file as a whole, or an empty object when there is none or it cannot be read. */
const readSharedFile = (): { accounts?: Record<string, unknown>; planned?: Record<string, unknown>; unavailable?: Record<string, unknown> } => {
	if (!accountsFile) return {};
	try {
		return JSON.parse(readFileSync(accountsFile, "utf8")) as { accounts?: Record<string, unknown>; planned?: Record<string, unknown>; unavailable?: Record<string, unknown> };
	} catch {
		return {};
	}
};

/** Change the shared file through one read, letting the change say whether anything changed to write back. A file that cannot be changed is left as it was, and the test fails on what the requests reached. */
const updateSharedFile = (change: (file: ReturnType<typeof readSharedFile>) => boolean): void => {
	if (!accountsFile) return;
	try {
		const file = readSharedFile();

		if (change(file)) {writeFileSync(accountsFile, `${JSON.stringify(file, null, 2)}\n`);}
	} catch {
		// A file that cannot be changed leaves every mark as it was, and the test fails on what the requests reached.
	}
};

/** Remove one login's mark from one section of the shared file, keeping everything else. */
const removeSharedMark = (section: "accounts" | "planned", account: string): void =>
	updateSharedFile((file) => {
		const marks = file[section];

		if (!marks || marks[account] === undefined) {return false;}

		delete marks[account];

		return true;
	});

/** Age one login's used-up mark so its retry probe is due, keeping its reset time, as 20 minutes passing would. */
const ageSharedMark = (account: string): void =>
	updateSharedFile((file) => {
		const accounts = file.accounts;
		const mark = accounts?.[account] as { resetsAt?: unknown } | undefined;

		if (!accounts || !mark || typeof mark.resetsAt !== "string") {return false;}

		accounts[account] = { resetsAt: mark.resetsAt, triedAt: new Date(Date.now() - 20 * 60_000).toISOString() };

		return true;
	});

/** A test setting read as a number of tokens or milliseconds, or 0 when it names none that parses. */
const testSettingNumber = (name: string): number => Number(process.env[name] ?? 0) || 0;

/** The messages a request carries, as pi's provider hands them over. Pi folds a request's system prompt into a leading system message before a provider sees it, so a request carries no separate system prompt field. */
type RequestContext = { messages: { role: string; content: unknown }[] };

/** The text of a message's content, whether it is carried as one string or as text parts. */
const messageText = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";

	return content.map((part) => (typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : "")).join("");
};

/** Whether a request is a compaction summary request: a system message carries pi's summarization prompt. */
const isSummaryRequest = (context: RequestContext): boolean =>
	context.messages.some((message) => message.role === "system" && messageText(message.content).startsWith("You are a context summarization assistant"));

/** A turn asks for the probe tool when its user message says "probe" and no tool result has come back yet. */
const asksForProbe = (context: RequestContext): boolean => {
	const messages = context.messages;
	const promptAt = messages.findLastIndex((message) => message.role === "user" && JSON.stringify(message.content).includes("probe"));

	if (promptAt < 0) {return false;}

	return !messages.slice(promptAt + 1).some((message) => message.role === "toolResult");
};

/** How many requests each model has had in this process, so a transient failure can pass. */
const attempts = new Map<string, number>();

/**
 * Stand in for the outside services the extension fetches beside a request: OpenCode Go's usage
 * service, answered from CHAINS_TEST_OPENCODE_GO_USAGE, and Token Harbor's allowance check,
 * answered from CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE. Every other fetch goes to the real one
 * untouched.
 */
const realFetch = globalThis.fetch;

/**
 * A faked service's JSON answer: the file a test names in `envName`, or 404 as a service gives a key
 * it does not cover or a check the extension cannot read.
 */
const standInResponse = (envName: string): Response => {
	const path = process.env[envName];

	if (path) {
		try {
			return new Response(readFileSync(path, "utf8"), { status: 200, headers: { "content-type": "application/json" } });
		} catch {
			// An unreadable file answers as a failed service call does.
		}
	}

	return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
};

/**
 * A usage answer after a delay, on a timer that is not unref'd — as a socket in flight is not,
 * it holds a print-mode process open until the fetch's abort signal ends it first. Settling is
 * only the timer or the abort, so a session waiting on it is visibly delayed and one that aborts
 * it on shutdown finishes at once.
 */
const delayedUsageResponse = (delayMs: number, init: unknown, respond: () => Response): Promise<Response> => {
	const signal = (init as { signal?: AbortSignal } | undefined)?.signal;

	return new Promise<Response>((resolve, reject) => {
		const timer = setTimeout(() => resolve(respond()), delayMs);
		signal?.addEventListener("abort", () => {
			clearTimeout(timer);
			reject(new Error("aborted"));
		}, { once: true });
	});
};

/** Append one line to the file a test names in `envName` for a faked service's requests, when it names one. */
const logRequest = (envName: string): void => {
	const path = process.env[envName];

	if (path) {appendFileSync(path, "{}\n");}
};

globalThis.fetch = (input: unknown, init?: unknown) => {
	const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url ?? "";

	// The stand-in provider part's service (pi-chains-okq.24.14): answered from the payload file a test sets.
	if (url.includes("standin.invalid")) {
		return Promise.resolve(standInResponse("CHAINS_TEST_STANDIN_USAGE"));
	}

	if (url.includes("tokenharbor.ai") && url.includes("/api/cli/free-tier")) {
		logRequest("CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE_LOG");

		return Promise.resolve(standInResponse("CHAINS_TEST_TOKEN_HARBOR_ALLOWANCE"));
	}

	if (!url.includes("opencode.ai") || !url.includes("/inference/go/v1/usage")) {
		return realFetch(input as never, init as never);
	}

	logRequest("CHAINS_TEST_OPENCODE_GO_USAGE_LOG");

	if (process.env.CHAINS_TEST_OPENCODE_GO_USAGE_HANG === "1") {
		return delayedUsageResponse(8000, init, () => new Response("{}", { status: 503 }));
	}

	const delayMs = Number(process.env.CHAINS_TEST_OPENCODE_GO_USAGE_DELAY_MS ?? 0) || 0;

	if (delayMs > 0) {return delayedUsageResponse(delayMs, init, () => standInResponse("CHAINS_TEST_OPENCODE_GO_USAGE"));}

	return Promise.resolve(standInResponse("CHAINS_TEST_OPENCODE_GO_USAGE"));
};

const model = (id: string, thinkingLevelMap: Record<string, string | null> = { max: "max" }) => ({
	id,
	name: id[0].toUpperCase() + id.slice(1),
	reasoning: true,
	// The levels this model offers, as pi's catalog maps them: a level missing from the map
	// falls back to its own name, and a null means the model has no such level.
	thinkingLevelMap,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});

const message = (requested: Model<Api>, rest: Partial<AssistantMessage>): AssistantMessage => {
	const cacheRead = testSettingNumber("CHAINS_TEST_CACHE_READ");

	return {
		role: "assistant",
		content: [],
		api: requested.api,
		provider: requested.provider,
		model: requested.id,
		usage: {
			input: 1 + cacheRead,
			output: 1,
			cacheRead,
			cacheWrite: 0,
			totalTokens: 2 + cacheRead,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
		...rest,
	};
};

/** The message a model fails with on this attempt, if any. */
const failureFor = (requested: Model<Api>, attempt: number): string | undefined => {
	const key = `${requested.provider}/${requested.id}`;
	const failure = failuresNow()[key];
	if (typeof failure === "string") return failure;
	if (!failure) return undefined;
	const first = (failure.after ?? 0) + 1;
	return attempt >= first && attempt < first + (failure.times ?? Number.POSITIVE_INFINITY) ? failure.message : undefined;
};

/** The logins that never report a response, from CHAINS_TEST_SILENT_LOGINS, as the Muse Code and Antigravity bridges do not. */
const silentLogins: Set<string> = (() => {
	const path = process.env.CHAINS_TEST_SILENT_LOGINS;
	if (!path) return new Set();
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		return new Set(Array.isArray(parsed) ? parsed.filter((login): login is string => typeof login === "string") : []);
	} catch {
		return new Set();
	}
})();

/** The headers this attempt at a model reports, if the test file names any for it. */
const headersFor = (requested: Model<Api>, attempt: number): Record<string, string> => {
	const spec = responseHeaders[`${requested.provider}/${requested.id}`];
	if (!spec) return {};
	const set = Array.isArray(spec) ? spec[attempt - 1] : spec;
	return set?.headers ?? {};
};

/** The raw provider stream events this provider emits, by "provider/model": one event always, or a list per request. */
type StreamEventSpec = unknown | Array<unknown>;

const streamEvents: Record<string, StreamEventSpec> = (() => {
	const path = process.env.CHAINS_TEST_STREAM_EVENTS;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, StreamEventSpec>;
	} catch {
		return {};
	}
})();

/** The raw stream event this attempt at a model emits, if the test file names one for it. */
const streamEventFor = (requested: Model<Api>, attempt: number): unknown => {
	const spec = streamEvents[`${requested.provider}/${requested.id}`];
	return Array.isArray(spec) ? spec[attempt - 1] : spec;
};

/** How long this provider waits after emitting a model's stream event, in milliseconds, by "provider/model". */
const streamEventDelays: Record<string, number> = (() => {
	const path = process.env.CHAINS_TEST_STREAM_EVENT_DELAY_BY_MODEL;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, number>;
	} catch {
		return {};
	}
})();

/** How long this provider waits before emitting a model's stream event, in milliseconds, by "provider/model". */
const streamEventBeforeDelays: Record<string, number> = (() => {
	const path = process.env.CHAINS_TEST_STREAM_EVENT_BEFORE_DELAY_BY_MODEL;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, number>;
	} catch {
		return {};
	}
})();

export default function testProvider(pi: ExtensionAPI): void {
	// Wait at the settle boundary while a turn ends on the Chains route's used-up error, when a
	// test names the wait, so the test can abort the run during that wait, as a person pressing
	// Escape at that moment would.
	pi.on("agent_before_settle", async (event) => {
		const delayMs = testSettingNumber("CHAINS_TEST_BEFORE_SETTLE_DELAY_MS");
		const last = [...event.context.contextMessages].reverse().find((message) => message.role === "assistant");

		if (delayMs > 0 && last?.role === "assistant" && last.errorMessage?.includes("is used up")) {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	});

	// At each new message, remove the named logins' planned and used-up marks from the shared file, as
	// another session's lower reading, the passing of the reset, or an upgrade would while this session
	// sits idle. The first message removes them too, so a mark a test seeds before launch is gone before
	// that message's request. A test that needs a mark to steer the first message lets that message's own
	// turn set it, as the next-message climb test does with its quota refusal. A planned clear is
	// another session's lower reading, so it is saved to the usage reader as one (five-hour at 0
	// percent, at the mark's own reset where it names one) before the mark comes out: the Chains
	// extension asks the reader at this message, and must not put the mark back from its saved
	// high number.
	pi.on("input", async () => {
		const plannedAccountToClear = process.env.CHAINS_TEST_INPUT_CLEARS_PLANNED;

		if (plannedAccountToClear) {
			const mark = readSharedFile().planned?.[plannedAccountToClear] as { resetsAt?: unknown } | undefined;
			const resetsAtMs = typeof mark?.resetsAt === "string" ? Date.parse(mark.resetsAt) : Number.NaN;

			if (mark !== undefined) {
				await saveAnswerReadings({
					login: plannedAccountToClear,
					windows: [{ id: "five_hour", percentUsed: 0, resetsAt: Number.isFinite(resetsAtMs) ? resetsAtMs : Date.now() + 2 * 3_600_000 }],
				});
			}

			removeSharedMark("planned", plannedAccountToClear);
		}

		const accountToClear = process.env.CHAINS_TEST_INPUT_CLEARS_ACCOUNT;

		if (accountToClear) {removeSharedMark("accounts", accountToClear);}
	});

	const streamSimple = (requested: Model<Api>, context: RequestContext, options?: SimpleStreamOptions) => {
		// Captured now, at the call: the payload is read after an await below, by when the
		// caller may have rewritten its options for the next request, and another session
		// may have rewritten the shared accounts file.
		const reasoning = options?.reasoning ?? null;
		// Both mark sets come from the one read, so the logged request never mixes two moments.
		const sharedFile = readSharedFile();
		const accounts = sharedFile.accounts ?? {};
		const unavailable = sharedFile.unavailable ?? {};
		const arrivedAt = Date.now();
		const key = `${requested.provider}/${requested.id}`;
		const attempt = (attempts.get(key) ?? 0) + 1;
		attempts.set(key, attempt);
		const errorMessage = failureFor(requested, attempt);
		const headers = headersFor(requested, attempt);
		const stream = createAssistantMessageEventStream();
		queueMicrotask(async () => {
			// The payload a real provider sends, replaced by pi's onPayload as a real one replaces
			// its own, and recorded as the final payload the request carried. The handlers receive
			// the messages, as a real payload carries them and as the cached-compaction add-on reads
			// them, but the log line omits them: no test reads them, and the log would otherwise
			// duplicate the conversation on every request. An error thrown by onPayload is left to
			// fail the test, as it would fail the request in a live session.
			const initialPayload: Record<string, unknown> = { model: requested.id, messages: context.messages };

			if (reasoning !== null) {initialPayload.reasoning_effort = reasoning;}

			if (process.env.CHAINS_TEST_PAYLOAD_SERVICE_TIER) {initialPayload.service_tier = process.env.CHAINS_TEST_PAYLOAD_SERVICE_TIER;}

			if (process.env.CHAINS_TEST_PAYLOAD_MODEL) {initialPayload.model = process.env.CHAINS_TEST_PAYLOAD_MODEL;}

			let payload: unknown = initialPayload;

			if (requested.api !== "claude-bridge") {payload = (await options?.onPayload?.(initialPayload, requested)) ?? initialPayload;}
			const loggedPayload: unknown =
				typeof payload === "object" && payload !== null && !Array.isArray(payload)
					? Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "messages"))
					: payload;

			appendFileSync(
				log,
				`${JSON.stringify({
					provider: requested.provider,
					model: requested.id,
					reasoning,
					payload: loggedPayload,
					accounts,
					unavailable,
					arrivedAt,
				})}\n`,
			);
			// Every answer reports its response, headers or not, as a real provider does, so pi's
			// after_provider_response event fires for each one; an answer with no headers carries
			// no header reading. A login named silent never reports, as the Muse Code and
			// Antigravity bridges do not, so no response event fires for its answers at all.
			if (!silentLogins.has(requested.provider)) {await options?.onResponse?.({ status: errorMessage !== undefined ? 500 : 200, headers }, requested);}
			// A raw provider stream event the test file names for this model, handed to pi before
			// the answer or the failure below, as pi's adapters hand each parsed event on.
			const streamEvent = streamEventFor(requested, attempt);
			if (streamEvent !== undefined) {
				const beforeDelayMs = streamEventBeforeDelays[key] ?? 0;
				if (beforeDelayMs > 0) {await new Promise((resolve) => setTimeout(resolve, beforeDelayMs));}
				await options?.onProviderStreamEvent?.(streamEvent, requested);
				const signalPath = process.env.CHAINS_TEST_STREAM_EVENT_SIGNAL;
				if (signalPath) {appendFileSync(signalPath, `${requested.provider}/${requested.id}\n`);}
				const delayMs = streamEventDelays[key] ?? 0;
				if (delayMs > 0) {await new Promise((resolve) => setTimeout(resolve, delayMs));}
			}
			// A summary request carries pi's summarization prompt as its leading system message.
			// Hanging one waits for its own abort signal and then takes a short while to unwind,
			// as a stalled service's summary request does when it is stopped: pi counts the
			// compaction as running until the request has unwound and this answer has ended.
			if (process.env.CHAINS_TEST_SUMMARY_HANG && isSummaryRequest(context)) {
				await new Promise<void>((resolve) => {
					const signal = options?.signal;

					if (!signal || signal.aborted) {resolve();}
					else {signal.addEventListener("abort", () => resolve(), { once: true });}
				});
				await new Promise((resolve) => setTimeout(resolve, 250));
				stream.push({ type: "error", reason: "aborted", error: message(requested, { stopReason: "aborted", errorMessage: "Request aborted" }) });
				return;
			}
			if (errorMessage !== undefined) {
				const accountToClear = process.env.CHAINS_TEST_FAILURE_CLEARS_ACCOUNT;

				if (accountToClear) {removeSharedMark("accounts", accountToClear);}

				stream.push({ type: "error", reason: "error", error: message(requested, { stopReason: "error", errorMessage }) });
				return;
			}
			if (asksForProbe(context)) {
				const call = { type: "toolCall" as const, id: `probe-${requested.id}`, name: "probe", arguments: {} };
				const calling = message(requested, { content: [call], stopReason: "toolUse" });
				stream.push({ type: "start", partial: calling });
				stream.push({ type: "done", reason: "toolUse", message: calling });
				return;
			}
			const text = `answered by ${requested.id}`;
			const answer = message(requested, { content: [{ type: "text", text }] });
			stream.push({ type: "start", partial: answer });
			stream.push({ type: "text_start", contentIndex: 0, partial: answer });
			stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: answer });
			stream.push({ type: "text_end", contentIndex: 0, content: text, partial: answer });
			stream.push({ type: "done", reason: "stop", message: answer });
		});
		return stream;
	};

	pi.registerTool({
		name: "probe",
		label: "Probe",
		description: "Returns a fixed word, so a test can see a turn continue after a tool call.",
		parameters: { type: "object", properties: {} },
		execute: async () => {
			const delayMs = testSettingNumber("CHAINS_TEST_PROBE_DELAY_MS");

			if (delayMs > 0) {await new Promise((resolve) => setTimeout(resolve, delayMs));}

			// The account named to gain usage while this tool runs loses its mark, as a reset or an
			// upgrade made it usable again.
			const accountToClear = process.env.CHAINS_TEST_PROBE_CLEARS_ACCOUNT;

			if (accountToClear) {removeSharedMark("accounts", accountToClear);}

			const accountToAge = process.env.CHAINS_TEST_PROBE_AGES_ACCOUNT;

			if (accountToAge) {ageSharedMark(accountToAge);}

			return { content: [{ type: "text", text: "probed" }], details: {} };
		},
	});

	// One provider per account, so a mark on one account cannot hide another's models. The
	// opencode-go and claude-bridge lists hold the models the personal Mac's Chains name, with
	// the levels pi's catalog gives them: Muse Spark 1.3 tops out at xhigh, DeepSeek v4.1 Flash
	// offers max. Each provider also names the API its models use, as a real login's do: a
	// Claude login speaks claude-bridge and a Codex login openai-codex-responses, whatever
	// the login is called.
	const accounts: Record<string, ReturnType<typeof model>[]> = {
		test: [model("alpha"), model("beta")],
		"test-a": [model("alpha")],
		"test-b": [model("beta")],
		"codex-a": [model("terra"), model("luna")],
		"codex-b": [model("terra"), model("sol")],
		"claude-bridge": [model("opus"), model("claude-opus-5-5")],
		anthropic: [model("opus")],
		"opencode-go": [
			model("flash"),
			model("deepseek-v4.1-flash"),
			model("muse-ember-1.1"),
			model("subq-savant-1.4-free"),
			model("muse-spark-1.3-contributor", { xhigh: "xhigh", max: null }),
		],
		// Token Harbor's Agent Pass: its Pass models and its separate free allowance for models
		// whose id ends in ":free", plus a second login under another name on the same URL and a
		// login named after it that is not on the URL, so the base URL decides which one it is.
		tokenharbor: [model("muse-ember-1.1"), model("deepseek-v4.1-flash"), model("subq-savant-1.4:free")],
		"harbor-b": [model("muse-ember-1.1")],
		"tokenharbor-decoy": [model("muse-ember-1.1"), model("subq-savant-1.4:free")],
		// A second OpenCode Go login under another name, its models speaking the Anthropic API:
		// recognised by its base URL, never by its name, and read through the usage service,
		// never through Claude's headers.
		"opencode-go-b": [model("flash")],
		// An OpenCode Go login whose name does not start with "opencode-go", and a login that does
		// but points at a dead address: the base URL decides which one has two limits.
		"zen-b": [model("muse-ember-1.1"), model("subq-savant-1.4-free")],
		"opencode-go-decoy": [model("subq-savant-1.4-free")],
		// OpenCode Go logins on its older address: one with /v1 after it and one with nothing
		// after it, each with a paid model and a free model whose name ends in -free.
		"zen-go-old": [model("muse-ember-1.1"), model("subq-savant-1.4-free")],
		"zen-go-bare": [model("muse-ember-1.1"), model("subq-savant-1.4-free")],
		// Antigravity's login: the usage reader reads its usage by running agy, never through
		// an answer's headers. Both Helium models share the login's one weekly limit, as agy
		// has one meter for all its models.
		antigravity: [model("pro"), model("gemini-helium-xhigh"), model("gemini-helium-medium")],
		// A third-party login whose models speak the Anthropic API (as others publishing
		// anthropic-messages models do): speaking the API makes it no more Claude than its
		// name does, so Claude's usage numbers are never its own.
		"test-c": [model("alpha")],
		// Meta's Muse Code plan, reached through pi-muse-subscription: the bridge registers its
		// models with the muse-code-sdk API, whatever the login is called. Two models share the
		// login's one account-wide allowance, as the 5-hour and weekly windows do on Muse Code.
		"meta-muse": [model("muse-ember-1.1"), model("muse-spark-1.3")],
		// A login named muse that does not speak the Muse Code API: pi-chains must map it to no
		// account, since the API decides, never the name.
		muse: [model("muse-ember-1.1")],
		// The stand-in provider part's login (pi-chains-okq.24.14): a provider the Chain extension
		// has never heard of, speaking its own API at a dead address, read only through the reader.
		"standin-a": [model("alpha")],
		"standin-b": [model("alpha")],
		// A second provider speaking the stand-in API with no stand-in login entry: the
		// reader must not credit it with standin-a's numbers (pi-chains-okq.24.14 review).
		"other-b": [model("alpha")],
		openrouter: [model("alpha")],
	};
	const apiFor: Record<string, string> = {
		"codex-a": "openai-codex-responses",
		"codex-b": "openai-codex-responses",
		"claude-bridge": "claude-bridge",
		anthropic: "anthropic-messages",
		"opencode-go-b": "anthropic-messages",
		"test-c": "anthropic-messages",
		"meta-muse": "muse-code-sdk",
		"standin-a": "standin-api",
		"standin-b": "standin-api",
		"other-b": "standin-api",
		openrouter: "openai-completions",
	};
	// OpenCode Go and Token Harbor logins point at their services' URLs, under the paths their
	// models use there; every other provider here points at a dead local address.
	const baseUrlFor: Record<string, string> = {
		"opencode-go": "https://opencode.ai/inference/go/openai/v1",
		"opencode-go-b": "https://opencode.ai/inference/go/anthropic",
		"zen-b": "https://opencode.ai/inference/go/openai/v1",
		"zen-go-old": "https://opencode.ai/zen/go/v1",
		"zen-go-bare": "https://opencode.ai/zen/go",
		tokenharbor: "https://tokenharbor.ai/v1",
		"harbor-b": "https://tokenharbor.ai/v1",
		"meta-muse": "muse-code-sdk://local",
		openrouter: "https://openrouter.ai/api/v1",
	};
	for (const [provider, models] of Object.entries(accounts)) {
		pi.registerProvider(provider, {
			name: `Chains test provider: ${provider}`,
			api: apiFor[provider] ?? api,
			apiKey: "test-key",
			baseUrl: baseUrlFor[provider] ?? "http://localhost:0",
			models,
			streamSimple,
		});
	}
}
