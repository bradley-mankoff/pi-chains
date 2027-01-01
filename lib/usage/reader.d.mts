import type { JsonObject } from "../files.d.mts";

/** One usage window's reading: its id, percent used (0 to 100, as the provider gave it) and reset time in epoch milliseconds, or null when the provider gave no reset time. */
export type WindowReading = { id: string; percentUsed: number; resetsAt: number | null };

/** One balance reading: dollars left (bought less spent), bought and spent, as the provider gave the last two. */
export type BalanceReading = { remaining: number; totalCredits: number; totalUsage: number };

/** Token Harbor's free allowance apart from its Pass window: whether it is spent (null when the reply did not say), the percent used where the reply gave one, and when it comes back, in epoch milliseconds or null. */
export type FreeAllowanceReading = { spent: boolean | null; percentUsed: number | null; resetsAt: number | null };

/** One banked reset a provider part reports: its title and its expiry in epoch milliseconds, or null when the reply gives none that reads. */
export type ResetCreditReading = { title: string; expiresAt: number | null };

/** One check's outcome from a provider part: good readings, or a signed-out or failed check's plain reason. */
export type CheckOutcome =
	| {
			state: "good";
			plan?: string;
			accountName?: string;
			windows?: Array<WindowReading>;
			balance?: BalanceReading;
			/** Token Harbor's Pass spent flag where its reply gave one, beside the weekly Pass window. */
			planExhausted?: boolean | null;
			freeAllowance?: FreeAllowanceReading;
			/** A Codex seat's banked resets where its listing was read, replacing the saved ones; omitted where the listing failed, leaving the last known resets standing. */
			resetCredits?: Array<ResetCreditReading>;
			/** A Codex seat's note where its reply gave one (Codex's words when a limit is reached), or null where it gave none; omitted by readings that carry no note, leaving the saved one standing. */
			note?: string | null;
			/** When the reply these readings came from arrived, in epoch milliseconds by the run's clock, where the part stamps it there instead of at the check's finish. */
			receivedAt?: number;
	  }
	| {
			state: "signed-out" | "failed";
			reason: string;
			retryAfterMs?: number;
			receivedAt?: number;
			/** A Codex seat's banked resets a failed check still carried — where its reply named no identifiable window but the resets listing beside it landed — replacing the saved ones while the last saved windows stand; omitted where no listing landed. */
			resetCredits?: Array<ResetCreditReading>;
			/** A Codex seat's note a failed check still carried, on the same terms as `resetCredits`; Codex's words when a limit is reached, or null where the reply gave none. */
			note?: string | null;
	  };

/** The shared HTTP half's outcome: a parsed body with when its reply arrived, or a signed-out or failed check in the reader's words. */
export type FetchOutcome =
	| { body: unknown; receivedAt?: number }
	| { state: "signed-out" | "failed"; reason: string; retryAfterMs?: number; receivedAt?: number };

/** One GET, with a time limit, answered in the reader's words; a response body never reaches a reason. The optional signal is a stop signal for this fetch: a part may pass its own beside the check's, the core joins the two where it gives one, and either one ending ends the fetch. */
export type FetchJson = (url: string, headers: Record<string, string>, signal?: AbortSignal) => Promise<FetchOutcome>;

/** What a provider part is given: the time, environment, pi's logins and model base URLs, the model-list providers pi's models.json configures, the providers the folders' registered-model lists name, the shared HTTP half and program runner. */
export type ProviderContext = {
	now: () => number;
	/** The current time read at the moment a reading is saved, for judging saved stamps against: the same clock as `now`, read later, unless a test pins the saving moment separately. */
	saveNow: () => number;
	env: Record<string, string | undefined>;
	authByName: Map<string, JsonObject>;
	baseUrlsByProvider: Map<string, Set<string>>;
	/** The providers pi's model list (models.json) configures, by pi login name: each one's own base URL and raw apiKey where it stands one, unresolved as stored. */
	modelProviders: Map<string, { baseUrl: string | undefined; apiKey: string | undefined }>;
	registeredProviders: Set<string>;
	/** The API each registered provider's models speak, by pi login name, where the folders' registered-model lists name one. */
	providerApis: Map<string, string>;
	fetchJson: FetchJson;
	runProgram: (
		command: string,
		args: Array<string>,
		options?: { timeoutMs?: number; env?: Record<string, string>; cwd?: string; signal?: AbortSignal },
	) => Promise<{ status: number | null; stdout: string; stderr: string; timedOut?: boolean; problem?: string; aborted?: boolean }>;
	/** Stops the check this context belongs to when aborted: fetches and program runs made for the check end, and the check saves nothing. */
	signal?: AbortSignal;
	/** The caller's time limit in milliseconds where one was given (a test's pinned limit), replacing a provider part's own limit for a program run or a fetch. */
	timeoutMs?: number;
};

/** One login a provider part found: its reader id, the pi login names sharing it, and the pi login name itself where the provider has one per login. An account-only login (`accountOnly`) is answered only to an exact pi-login/API ask and is never checked, saved to, or listed by the command. */
export type ProviderLogin = { id: string; piLogins: Array<string>; name?: string; accountOnly?: boolean };

/** One provider part: it finds its logins, checks one, and declares the window an early move watches. It also declares whether its answers carry usage numbers a caller can read (`answersCarryUsage`, true where undeclared), whether a check must be asked for when a caller asks because its answers may never reach the asker (`checkOnAsk`, false where undeclared), and the API its models speak where its logins are known by it (`api`). */
export type ProviderPart = {
	id: string;
	watchWindowId: string;
	api?: string;
	answersCarryUsage?: boolean;
	checkOnAsk?: boolean;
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

/** One banked reset in the printed document: its title and its expiry as an ISO time, or null when the reply gave none that reads. */
export type DocumentResetCredit = { title: string; expiresAt: string | null };

/** One login in the printed document. */
export type DocumentLogin = {
	id: string;
	provider: string;
	piLogins: Array<string>;
	plan: string | null;
	accountName: string | null;
	watchWindowId: string;
	/** The API this provider's models speak, where its part declares one, else null. */
	api: string | null;
	/** Whether this login's answers carry usage numbers a caller can read, as its provider part declares (true where it declares none). */
	answersCarryUsage: boolean;
	/** Whether an ask should start a due check for this login because its answers may never reach the asker, as its provider part declares. */
	checkOnAsk: boolean;
	windows: Array<DocumentWindow>;
	balance: DocumentBalance | null;
	/** Token Harbor's Pass spent flag where its reply gave one (true even below 100 percent used), else null. */
	planExhausted: boolean | null;
	freeAllowance: DocumentFreeAllowance | null;
	/** A Codex seat's banked resets that can still be used when the answer is made, soonest expiry first (those with no expiry last), else an empty list. */
	resetCredits: Array<DocumentResetCredit>;
	/** Codex's own words where a limit is reached with its reply, else null. */
	note: string | null;
	check: DocumentCheck;
};

/** The pi-chains-usage/1 document getUsage prints. */
export type UsageDocument = { schema: string; checkedAt: string; logins: Array<DocumentLogin> };

/** What a caller of getUsage may choose: which logins, which providers to leave out, whether to wait, whether to check now regardless of age, and where pi's folders and the saved state live. */
export type GetUsageOptions = {
	logins?: Array<string>;
	/** APIs whose logins to answer for, beside any names: every login whose provider part declares that API. */
	apis?: Array<string>;
	/** Exact pi login names to answer for, beside any names: no provider match, for a caller checking one login whose pi login name is also its provider's name. */
	piLogins?: Array<string>;
	/** Providers to leave out entirely, by the provider id an answer carries: their logins are neither checked nor listed, however asked for. A provider with no login, or an unknown one, is no error. */
	exceptProviders?: Array<string>;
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
 * whose numbers are more than a minute old or whose last good check is more than five
 * minutes old and five minutes gone since its last check attempt (or every one with refresh).
 * Waits for those
 * checks unless wait is false; startChecks false only reads the saved answer. Rejects with
 * the plain reason when a pi login file (auth.json) is not one JSON object, as the command
 * refuses it by name, instead of answering with an empty list of logins.
 */
export declare function getUsage(options?: GetUsageOptions): Promise<UsageDocument>;

/**
 * Stop every usage check still open in this process, at once: their fetches and program
 * runs end, their callers settle with the saved numbers they already had, and nothing is
 * saved for a stopped check. For a caller that stays alive for many unrelated checks (the
 * Chain extension) to call when its session shuts down, so a stalled provider cannot hold
 * a finished session's process open. Checks asked for afterwards start afresh.
 */
export declare function abortOpenUsageChecks(): void;

/** Every login the reader can find, without checking anything: for refusing a name none of them answers to. Rejects with the plain reason when a pi login file is not one JSON object, as getUsage does. */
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
 * keeps the others at their own times, and cancels no wait a provider named. A window
 * older than the saved one of the same window changes nothing: the newer reading stays,
 * with no history line for the older one.
 */
export declare function saveAnswerReadings(options: SaveAnswerReadingsOptions): Promise<void>;
