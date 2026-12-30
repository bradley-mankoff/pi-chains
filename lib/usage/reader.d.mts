import type { JsonObject } from "../files.d.mts";

/** One usage window's reading: its id, percent used (0 to 100, as the provider gave it) and reset time in epoch milliseconds, or null when the provider gave no reset time. */
export type WindowReading = { id: string; percentUsed: number; resetsAt: number | null };

/** One check's outcome from a provider part: good readings, or a signed-out or failed check's plain reason. */
export type CheckOutcome =
	| { state: "good"; plan?: string; accountName?: string; windows?: Array<WindowReading>; balance?: JsonObject }
	| { state: "signed-out" | "failed"; reason: string; retryAfterMs?: number; receivedAt?: number };

/** The shared HTTP half's outcome: a parsed body, or a signed-out or failed check in the reader's words. */
export type FetchOutcome = { body: unknown } | { state: "signed-out" | "failed"; reason: string; retryAfterMs?: number; receivedAt?: number };

/** One GET, with a time limit, answered in the reader's words; a response body never reaches a reason. */
export type FetchJson = (url: string, headers: Record<string, string>) => Promise<FetchOutcome>;

/** What a provider part is given: the time, environment, pi's logins and model base URLs, the providers the folders' registered-model lists name, the shared HTTP half and program runner. */
export type ProviderContext = {
	now: () => number;
	env: Record<string, string | undefined>;
	authByName: Map<string, JsonObject>;
	baseUrlsByProvider: Map<string, Set<string>>;
	registeredProviders: Set<string>;
	fetchJson: FetchJson;
	runProgram: (
		command: string,
		args: Array<string>,
		options?: { timeoutMs?: number; env?: Record<string, string>; cwd?: string },
	) => Promise<{ status: number | null; stdout: string; stderr: string; timedOut?: boolean; problem?: string }>;
	/** The caller's time limit in milliseconds where one was given (a test's pinned limit), replacing a provider part's own limit for a program run or a fetch. */
	timeoutMs?: number;
};

/** One login a provider part found: its reader id, the pi login names sharing it, and the pi login name itself where the provider has one per login. */
export type ProviderLogin = { id: string; piLogins: Array<string>; name?: string };

/** One provider part: it finds its logins, checks one, and declares the window an early move watches. */
export type ProviderPart = {
	id: string;
	watchWindowId: string;
	findLogins: (context: ProviderContext) => Promise<Array<ProviderLogin>>;
	check: (login: ProviderLogin, context: ProviderContext) => Promise<CheckOutcome>;
};

/** One window in the printed document: percent used, reset time (ISO, or null when the provider gave none) and the time that number was checked (ISO). */
export type DocumentWindow = { id: string; percentUsed: number; resetsAt: string | null; checkedAt: string };

/** The state of a login's last check: good, signed out, or failed with a plain reason. */
export type DocumentCheck = { state: string; checkedAt?: string; reason?: string };

/** One login in the printed document. */
export type DocumentLogin = {
	id: string;
	provider: string;
	piLogins: Array<string>;
	plan: string | null;
	accountName: string | null;
	watchWindowId: string;
	windows: Array<DocumentWindow>;
	balance: JsonObject | null;
	check: DocumentCheck;
};

/** The pi-chains-usage/1 document getUsage prints. */
export type UsageDocument = { schema: string; checkedAt: string; logins: Array<DocumentLogin> };

/** What a caller of getUsage may choose: which logins, whether to wait, whether to check now regardless of age, and where pi's folders and the saved state live. */
export type GetUsageOptions = {
	logins?: Array<string>;
	wait?: boolean;
	refresh?: boolean;
	startChecks?: boolean;
	agentDirs?: Array<string>;
	stateDir?: string;
	env?: Record<string, string | undefined>;
	now?: number;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
};

/**
 * Answer for the asked-for logins (all by default) from the saved numbers, checking each
 * whose numbers are more than a minute old (or every one with refresh). Waits for those
 * checks unless wait is false; startChecks false only reads the saved answer.
 */
export declare function getUsage(options?: GetUsageOptions): Promise<UsageDocument>;

/** Every login the reader can find, without checking anything: for refusing a name none of them answers to. */
export declare function findKnownLogins(options?: { agentDirs?: Array<string>; env?: Record<string, string | undefined>; now?: number }): Promise<Array<{ id: string; provider: string; piLogins: Array<string> }>>;
