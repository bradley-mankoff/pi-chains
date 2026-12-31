import type { JsonObject } from "../files.d.mts";

/** One usage window's reading: its id, percent used (0 to 100, as the provider gave it) and reset time in epoch milliseconds, or null when the provider gave no reset time. */
export type WindowReading = { id: string; percentUsed: number; resetsAt: number | null };

/** One balance reading: dollars left (bought less spent), bought and spent, as the provider gave the last two. */
export type BalanceReading = { remaining: number; totalCredits: number; totalUsage: number };

/** Token Harbor's free allowance apart from its Pass window: whether it is spent (null when the reply did not say), the percent used where the reply gave one, and when it comes back, in epoch milliseconds or null. */
export type FreeAllowanceReading = { spent: boolean | null; percentUsed: number | null; resetsAt: number | null };

/** One check's outcome from a provider part: good readings, or a signed-out or failed check's plain reason. */
export type CheckOutcome =
	| {
			state: "good";
			plan?: string;
			accountName?: string;
			windows?: Array<WindowReading>;
			balance?: BalanceReading;
			freeAllowance?: FreeAllowanceReading;
	  }
	| { state: "signed-out" | "failed"; reason: string; retryAfterMs?: number; receivedAt?: number };

/** The shared HTTP half's outcome: a parsed body, or a signed-out or failed check in the reader's words. */
export type FetchOutcome = { body: unknown } | { state: "signed-out" | "failed"; reason: string; retryAfterMs?: number; receivedAt?: number };

/** One GET, with a time limit, answered in the reader's words; a response body never reaches a reason. */
export type FetchJson = (url: string, headers: Record<string, string>) => Promise<FetchOutcome>;

/** What a provider part is given: the time, environment, pi's logins and model base URLs, the model-list providers pi's models.json configures, the providers the folders' registered-model lists name, the shared HTTP half and program runner. */
export type ProviderContext = {
	now: () => number;
	env: Record<string, string | undefined>;
	authByName: Map<string, JsonObject>;
	baseUrlsByProvider: Map<string, Set<string>>;
	/** The providers pi's model list (models.json) configures, by pi login name: each one's own base URL and raw apiKey where it stands one, unresolved as stored. */
	modelProviders: Map<string, { baseUrl: string | undefined; apiKey: string | undefined }>;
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

/** A balance in the printed document: its dollars, and the time it was checked (ISO) where a good check's time stands with it. */
export type DocumentBalance = BalanceReading & { checkedAt?: string };

/** Token Harbor's free allowance in the printed document: whether it is spent, its percent used where the reply gave one, when it comes back (ISO or null), and the time it was checked where a good check's time stands with it. */
export type DocumentFreeAllowance = { spent: boolean | null; percentUsed: number | null; resetsAt: string | null; checkedAt?: string };

/** One login in the printed document. */
export type DocumentLogin = {
	id: string;
	provider: string;
	piLogins: Array<string>;
	plan: string | null;
	accountName: string | null;
	watchWindowId: string;
	windows: Array<DocumentWindow>;
	balance: DocumentBalance | null;
	freeAllowance: DocumentFreeAllowance | null;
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

/** What saveAnswerReadings is given: one login (its reader id, or any pi login name sharing its usage), the windows an answer carried for it, and where pi's folders and the saved state live. */
export type SaveAnswerReadingsOptions = {
	login: string;
	windows: Array<WindowReading>;
	agentDirs?: Array<string>;
	stateDir?: string;
	env?: Record<string, string | undefined>;
	now?: number;
};

/**
 * Save the usage numbers one provider answer carried for one login, as a check's numbers
 * are saved, with their history lines marked as coming from an answer. Never throws and
 * waits only briefly for the saved file's lock: a login no discovered login answers to,
 * or a saved file that cannot be written, simply saves nothing. The reading is partial
 * where a check's is whole: it updates the windows it carries at the answer's time,
 * keeps the others at their own times, and cancels no wait a provider named.
 */
export declare function saveAnswerReadings(options: SaveAnswerReadingsOptions): Promise<void>;
