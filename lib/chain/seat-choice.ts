/**
 * Seat choice: which seat a request goes to, and which seat a failure falls to next.
 *
 * A request goes to the first entry whose account has usage left. On any request but a pi retry, a
 * session goes back up to the highest entry above the seat that answered last that may take the
 * request, even when it fell to a lower entry earlier: a message from the person, a continuation
 * after a tool result, a turn a custom message started (as the Factory's Notices start a Manager's
 * turns, with triggerTurn) and a direct request climb alike, so a pane driven by Notices climbs as
 * well as one the person types into. A seat may take a person's message when its account has usage,
 * when its used-up mark's reset time has passed, or when it is due its 15-minute retry probe. It may
 * take any other request only when it has no used-up mark or its mark's reset time has passed, and
 * it is neither blocked by a live planned mark nor cooling after a non-usage error. A due probe
 * alone does not draw a non-user climb. The probe still runs for requests that flow to it anyway,
 * as a fresh or falling request does. The one exception is a pi retry of a request that just failed,
 * which stays on the seat it failed on, so a transient error does not bounce between entries. The
 * cost accepted is one cold-cache request per climb, which costs less than running on the fallback
 * model for the rest of a long session. An entry names one model on one account, "provider/model", or one
 * model on a group of seats (GLOSSARY.md, `Seat`), written with "seats": when a session's seat runs
 * out it moves to the same model on the next seat of the group, and only when every seat is used up
 * does it move down the Chain. A new session starts on the seat its turn names. The turns are
 * counted in the shared file, so sessions in different processes alternate, and the session
 * keeps its turn on its branch, so a retry or a fallback inside it takes no new turn.
 *
 * A seat whose model this pi folder does not have can take no request, whatever its account's
 * usage: the same choice passes it over as it passes a used-up seat, and nothing is marked used
 * up. When no entry of the role names a model the folder has, the request fails naming the missing
 * model (the warning that names the file, the role and the entry is the registration part's).
 *
 * The router treats an account with a planned mark as unable to take a request while any other
 * seat or entry of the Chain can — falling, the climb back and staying on a new message from the
 * person all skip it — but a request inside the running turn (a continuation after a tool result,
 * a retry, or a direct request) stays on the seat that answered last even when that account
 * carries a planned mark. The turn finishes on the account that answered last. An account with
 * nowhere else to go keeps working. A planned mark gets no retry probe, and a used-up mark on the
 * same account takes precedence over it while it stands in the file — a live mark for its retry
 * probe, and a mark whose time has passed until a request answers on that account and clears it.
 * The planned mark itself is set and cleared by early moves on readings
 * (lib/chain/early-moves.ts), and cleared by the route when its reset time has passed
 * (lib/chain/chains.ts); this part only asks whether one blocks a seat. The one seat choice below is shared by the router, the
 * footer's preview of the next login and the fall after an error, so they cannot disagree on
 * where a request goes.
 *
 * A seat whose provider refuses its model with the exact wording model '<id>' does not exist or
 * you lack access, case-insensitively and naming that seat's own model where an id is present, is
 * no ordinary failure: this part marks that one login and model unavailable in the shared marks
 * file (lib/chain/shared-file.ts), writes the provider's original refusal text only as the reason
 * on its routing-log line beside the mark, and continues the session on the next seat or entry
 * without the five-minute cooldown for that seat. If that mark cannot be written, the failure is
 * reported once and the refusal falls as an ordinary failure instead, with the cooldown, so the
 * continuation cannot reselect the refused seat. Every session on this Mac then skips that seat
 * when choosing where a request goes — at the first routing of a request, in the fall after an
 * error, on a planned move, on a climb back and in the footer's next-account preview — while the
 * same login's other models and the same model's other seats stay usable. A planned move never
 * lands on a marked seat and neither does the footer's preview name one, claim or no claim:
 * neither is the request that claims the probe, and a request carrying a planned move does not
 * claim one on the way to its destination. A role whose every seat is marked unavailable stops
 * with the same used-up stop the router throws when every entry is used up, naming each marked
 * seat, and an unavailable mark sets no resume timer of its own. The first time in a pi process
 * that seat choice skips a marked seat, claims its retry probe, or a refusal first marks the
 * seat, one plain warning line names the role, the unavailable login and model, that its provider
 * refused it as does-not-exist or lack-access, and the seat taking over; the announced set lives
 * only in that process, so a repeat adds no further warning line for that seat. The warning
 * wording is not one pi's retry rules retry. Whether a refusal is this wording at all is read in
 * lib/chain/usage-limits.ts.
 *
 * A request that fails for any other reason, such as a reset connection, an overloaded server or
 * a rate-limit warning, marks no account, because the account may still have usage. Instead this
 * part skips that seat for FAILED_SEAT_COOLDOWN in this pi process. When an
 * untried seat the router would take for a new message (usage left, no planned block) remains in
 * the turn, the session continues on the next seat or entry, named in its notice. When no such
 * seat remains, the turn ends after that failed request with one line saying why each seat is
 * unavailable, so a Chain that fails or is held back everywhere ends instead of looping. When a
 * request fails because the account has run out, the session is likewise continued from
 * agent_before_settle: the refusal is described once in lib/chain/usage-limits.ts and the login
 * is marked used up in the shared file, and the next request goes to the next seat or entry. When no
 * entry is left, the request fails with a message naming each account and its reset time.
 *
 * This part reads a session's branch for the seat that answered last, the seat a retry failed on
 * and the session's stored turn. Beside the marks, a refusal's own reset time, windows and
 * reason are held here from the response or stream event that reported them until the settle
 * that marks its login, keyed by the event's own session, login and model.
 *
 * The tier the route chose for a request is applied to its payload here
 * (beforeProviderRequest below), because a route cannot carry one: a fast entry goes out
 * at the priority tier, any other routed entry carries no service_tier at all, and a model
 * picked by hand keeps its payload untouched.
 */
import { TIER_APIS } from "../chains-rules.mjs";
import type { ChainEntry } from "../chains-rules.mjs";
import { errorMessage, isObject } from "../files.mjs";
import type { JsonObject } from "../files.mjs";
import type {
	ExtensionContext,
	AgentBeforeSettleEvent,
	AgentBeforeSettleEventResult,
	BeforeProviderRequestEvent,
	ModelRouteReason,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import {
	accountsPath,
	capturedOf,
	claimRetry,
	claimUnavailableRetry,
	clearMark,
	clearUnavailableMark,
	isAvailable,
	isDue,
	isPlanned,
	isTriedLongAgo,
	isUsedUp,
	markUnavailable,
	markUsedUp,
	marksOf,
	peekSeatTurn,
	plannedMarksOf,
	plannedWindowLabelOf,
	readAccountsFile,
	readTurn,
	sessionKeyOf,
	takeTurn,
	unavailableMarksOf,
} from "./shared-file.js";
import type { Claim, Mark, Marks, PlannedMarks, UnavailableMarks } from "./shared-file.js";
import {
	TOKEN_HARBOR_BASE_URL_PREFIX,
	TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE,
	isFreeLimitKey,
	isUnavailableRefusal,
	isUsageLimit,
	limitKeyOf,
	rawReasonOfHeaders,
	usageLimitReasonOf,
	limitLabel,
	tokenHarborErrorCode,
	usageLimitDescription,
} from "./usage-limits.js";
import type { CodexRefusal, ModelLookup, RefusalWindow, UsageLimitDescription, UsageLimitReason } from "./usage-limits.js";
import { codexWindowsOf, tokenHarborAllowanceFromReader } from "./readings.js";
import type { LastRoutedHolder } from "./readings.js";
import { logRoutingEvent } from "./routing-log.js";
import type { RoutingEventDetails, RoutingSeat, ServiceTier } from "./routing-log.js";
import { reportOnce, reportWarning } from "./reporting.js";

/** This session's branch, when pi can hand it over. */
export const branchOf = (ctx: ExtensionContext): ReturnType<ExtensionContext["sessionManager"]["getBranch"]> | undefined => {
	try {
		return ctx.sessionManager.getBranch();
	} catch {
		return undefined;
	}
};

/**
 * The branch's latest successful assistant answer: a failed or aborted answer is skipped, so
 * after a fallback or a climb it is the answer of the seat that succeeded. It says which seat a
 * Chain choice starts from, and its existence lets the chains-model text show a predicted seat.
 * Undefined when no answer has succeeded.
 */
export const latestSuccessfulAnswerOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>) => {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "message" || entry.message.role !== "assistant") {continue;}

		if (entry.message.stopReason === "error" || entry.message.stopReason === "aborted") {continue;}

		return entry.message;
	}

	return undefined;
};

/**
 * One entry of a Chain (GLOSSARY.md): one model at one thinking level, reached through one or
 * more seats. A plain entry has one seat, its provider; a seat group has one account per seat.
 */
export type Entry = ChainEntry;

export type Chain = Array<Entry>;

/** Where one seat sits in a Chain: the entry, and the seat within it. */
export type SeatRef = { entry: number; seat: number };

/** The current entries of one registered role. The router reads through this holder at each request, so a re-read Chains file replaces the entries in place and every live pane sees them at its next request. */
export type ChainHolder = { entries: Chain };

/** Every registered role's holder, keyed by role. A re-read adds a holder for a role the edit added and drops one for a role it removed, registering and unregistering that role's model to match. */
export type ChainsHolders = Record<string, ChainHolder>;

/** What a session keeps on its branch between requests: its turn at the seats, and the retry or probe it claimed. */
export type RouterState = { turn?: number; claim?: Claim };

/**
 * Where a physical model sits in a Chain, if it sits in one: the account that answered names its
 * seat.
 */
export const seatRefOf = (entries: Chain, answered: { provider: string; model: string }): SeatRef | undefined => {
	for (const [entry, item] of entries.entries()) {
		const seat = item.seats.indexOf(answered.provider);

		if (seat >= 0 && item.model === answered.model) {return { entry, seat };}
	}

	return undefined;
};

/** The account a seat is reached through: each seat names one account. */
export const accountAt = (entries: Chain, at: SeatRef): string => entries[at.entry].seats[at.seat];

/**
 * Whether this pi folder has the seat's model: its provider is installed and offers that model id.
 * A seat without its model can take no request, whatever its account's usage.
 */
export const hasModel = (registry: ModelLookup, entries: Chain, at: SeatRef): boolean =>
	Boolean(registry.find(accountAt(entries, at), entries[at.entry].model));

/** The usage-limit key of one seat: its account's name, or the account's free-model key for a free model. */
export const limitAt = (registry: ModelLookup, entries: Chain, at: SeatRef): string =>
	limitKeyOf(registry, accountAt(entries, at), entries[at.entry].model);

/** The base URL of one seat's model, the way its login's kind is known: OpenCode Go, Token Harbor or another. */
export const baseUrlAt = (registry: ModelLookup, entries: Chain, at: SeatRef): string =>
	registry.find(accountAt(entries, at), entries[at.entry].model)?.baseUrl ?? "";

/** The "provider/model" a seat sends requests to, the key a failed seat is recorded under. */
export const seatKey = (entries: Chain, at: SeatRef): string => `${accountAt(entries, at)}/${entries[at.entry].model}`;

/** The seat a SeatRef names, in the words a routing line uses: its account and its model. */
export const routingSeatOf = (entries: Chain, at: SeatRef): RoutingSeat => ({ account: accountAt(entries, at), model: entries[at.entry].model });

/**
 * How long a seat that failed with an error other than a usage limit is skipped, in this pi process.
 * Five minutes: a dead endpoint, such as one a hotel network resets, is not retried before every
 * request, and a transient failure is retried soon after.
 */
const FAILED_SEAT_COOLDOWN = 5 * 60 * 1000;

/** Until when each seat that failed with a non-usage error is skipped, keyed by seatKey. */
const failedUntil = new Map<string, number>();

/**
 * The seats whose model their Token Harbor login's plan does not include, keyed by seatKey
 * ("account/model"), in this pi process: such a request can never succeed until the person
 * changes the Chain or the plan, so the seat is skipped until the Chains file changes or pi
 * restarts, and no usage is marked.
 */
const notInPlanSeats = new Set<string>();

/** The not-in-plan seats already announced in this process, so the plain line shows once per model, not once per request or per Chains file change. */
const notInPlanAnnounced = new Set<string>();

/**
 * The unavailable seats (login and model) already announced in this pi process, so the plain
 * warning line shows once per marked seat per session: the first time seat choice skips the
 * marked seat, claims its retry probe, or the session first marks it from a refusal. The set
 * lives only in this process, so a fresh session announces again, while a seat cleared by a
 * successful probe and marked again in the same session gets no second warning line.
 */
const unavailableAnnounced = new Set<string>();

/** A changed Chains file may have fixed a model or seat list, so every seat skipped for its Token Harbor plan is eligible again. */
export const clearNotInPlanSeats = (): void => {
	notInPlanSeats.clear();
};

/** Whether a seat is cooling after a failure with a non-usage error, until its cooldown ends. */
const isCoolingSeat = (entries: Chain, at: SeatRef, now: number): boolean => (failedUntil.get(seatKey(entries, at)) ?? 0) > now;

/** Whether a seat is skipped because its model is not in its Token Harbor login's plan, until the Chains file changes or pi restarts. Unlike a cooling seat, it is never taken as a last resort. */
const isNotInPlanSeat = (entries: Chain, at: SeatRef): boolean => notInPlanSeats.has(seatKey(entries, at));

/** Whether a seat carries a durable unavailable mark in the shared file, keyed by login and model as the cooldown and the not-in-plan record are. Unlike a cooling seat, it is not taken as a last resort. */
const isUnavailableSeat = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef): boolean =>
	unavailable[seatKey(entries, at)] !== undefined;

/** Whether a seat is excluded from routing altogether: its model is not in its Token Harbor login's plan, or it carries an unavailable mark. Unlike a cooling or used-up seat, an excluded seat is not taken as a last resort. unavailableReason still tells the two apart for the line that names why. A marked seat due its probe is still excluded here: this is the question the planned move and the footer's preview ask, and neither may take a marked seat, because neither is the request that claims the probe. The router and the fall after an error ask isUnavailableDue instead, and take the seat only to claim it. */
export const isExcludedSeat = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef): boolean =>
	isNotInPlanSeat(entries, at) || isUnavailableSeat(unavailable, entries, at);

/** Whether a marked seat is due a probe: it was last tried at least RETRY_AFTER ago, as a used-up account is due its retry, or its mark carries no readable try time and so counts as tried long ago. Only the request that claims the probe may take such a seat. */
const isUnavailableDue = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef, now: number): boolean => {
	const mark = unavailable[seatKey(entries, at)];

	return mark !== undefined && isTriedLongAgo(mark.triedAt, now);
};

/** Whether an account is held back by a live planned mark: skipped while another seat may take the request, unless a used-up mark still stands for it in the file — a live mark, so its retry probe is not held back, or a mark whose time has passed, so the login gets its try at the time its refusal gave and the planned mark that outlasts that time does not hold it back. The answer clears the mark, and the planned mark then applies as before (pi-chains-okq.28.5). This is the one place that rule lives. */
export const isPlannedBlocked = (planned: PlannedMarks, marks: Marks, account: string, now: number): boolean =>
	isPlanned(planned, account, now) && marks[account] === undefined;

/**
 * Whether an account may take a request without leaning on a planned mark: it has usage and carries no
 * live planned block. The router's choice of seat and the check after a failed request both ask this,
 * so they cannot disagree. `hasUsage` defaults to the account's marks and is given when the caller knows
 * of one more way in, such as the session's own claimed retry.
 */
const mayTakeAccount = (
	marks: Marks,
	planned: PlannedMarks,
	account: string,
	now: number,
	hasUsage: boolean = isAvailable(marks, account, now),
): boolean => hasUsage && !isPlannedBlocked(planned, marks, account, now);

/** One entry's seats in the order a session tries them from a starting seat: that seat first, then round the entry. */
const seatsFrom = (entries: Chain, entry: number, from: number): Array<SeatRef> =>
	entries[entry].seats.map((_, offset) => ({ entry, seat: (from + offset) % entries[entry].seats.length }));

/** The seat a session starts an entry on: its turn when the entry has several seats and a turn is known, else the first seat. */
const startingSeatOf = (entries: Chain, entry: number, turn: number | undefined): number =>
	entries[entry].seats.length === 1 || turn === undefined ? 0 : turn % entries[entry].seats.length;

/**
 * The first seat in one order that may take a request, in the router's tiers: a seat that may
 * take it and is not cooling, then any seat that may take it, then a seat with usage that is
 * not cooling, then any seat with usage. `mayTake` already excludes planned accounts.
 */
const firstSeatInOrder = (
	order: Array<SeatRef>,
	mayTake: (at: SeatRef) => boolean,
	hasUsage: (at: SeatRef) => boolean,
	cooling: (at: SeatRef) => boolean,
): SeatRef | undefined =>
	order.find((at) => mayTake(at) && !cooling(at)) ?? order.find(mayTake) ?? order.find((at) => hasUsage(at) && !cooling(at)) ?? order.find(hasUsage);

/** What the router's choice of seat reads: the Chain, the folder's models, the reason for the request, and the tests it applies to each seat. */
type SeatChoice = {
	entries: Chain;
	/** This pi folder's models: a seat whose model the folder lacks can take no request. */
	registry: ModelLookup;
	reason: ModelRouteReason;
	/** The seat the latest successful answer came from, or the one a retry failed on. */
	previous: SeatRef | undefined;
	mayTake: (at: SeatRef) => boolean;
	mayClimb: (at: SeatRef) => boolean;
	hasUsage: (at: SeatRef) => boolean;
	cooling: (at: SeatRef) => boolean;
	seatToStart: (entry: number) => number;
};

/**
 * The seat the router chose, the seat it climbed from when it climbed, and the seats it tested
 * and rejected on the way (`passedOver`, never including the seat it chose): a marked seat among
 * them was skipped by this choice, and a marked seat it never tested was not encountered at all.
 */
export type SeatChosen = { chosen: SeatRef | undefined; climbFrom: SeatRef | undefined; passedOver: Array<SeatRef> };

/**
 * The seat the router sends a request to, and the seat it climbed from when it climbed. On any
 * request but a pi retry it climbs back to the highest entry above `previous` with a seat that
 * mayClimb, is runnable and is not cooling (within that entry, from the session's turn);
 * otherwise it stays on `previous` while its seat is runnable and may take the request (a
 * person's message) or has usage (any other request, so a turn finishes where it runs);
 * otherwise it tries the rest of the previous entry, then the later entries, then round the
 * Chain, in firstSeatInOrder's tiers. A seat whose model this pi folder lacks is never chosen:
 * it can take no request. The route and the check after a failed request both call this, so the
 * notice names the seat the request reaches.
 */
const chooseSeat = (choice: SeatChoice): SeatChosen => {
	const { entries, registry, reason, previous, mayTake, mayClimb, hasUsage, cooling, seatToStart } = choice;

	/** Whether this pi folder has the seat's model, whichever tier of the order names it. */
	const runnable = (at: SeatRef): boolean => hasModel(registry, entries, at);

	// The seats this choice tests and rejects, once each however many tiers test them: the caller
	// announces a marked seat only when it is among them (or is the seat chosen as its probe), so
	// a marked seat beyond the seat chosen here keeps its one showing for a choice that reaches it.
	const passedOver: Array<SeatRef> = [];
	const seenPassedOver = new Set<string>();

	const tested = (at: SeatRef, ok: boolean): boolean => {
		const key = `${at.entry}\u0000${at.seat}`;

		if (!ok && !seenPassedOver.has(key)) {
			seenPassedOver.add(key);
			passedOver.push(at);
		}

		return ok;
	};

	// A seat can be taken only when this folder has its model, whichever tier of the order names it.
	const takeable = (at: SeatRef): boolean => tested(at, runnable(at) && mayTake(at));
	const climbable = (at: SeatRef): boolean => tested(at, runnable(at) && mayClimb(at));
	const usable = (at: SeatRef): boolean => tested(at, runnable(at) && hasUsage(at));

	let chosen: SeatRef | undefined;
	let climbFrom: SeatRef | undefined;

	if (reason !== "retry" && previous) {
		for (let entry = 0; entry < previous.entry && chosen === undefined; entry++) {
			// A seat is taken only from an entry with a usable seat, so an unusable entry costs this session no turn.
			if (!entries[entry].seats.some((_, seat) => climbable({ entry, seat }) && !cooling({ entry, seat }))) {continue;}

			chosen = seatsFrom(entries, entry, seatToStart(entry)).find((at) => climbable(at) && !cooling(at));
		}

		if (chosen !== undefined) {climbFrom = previous;}
	}

	chosen ??= previous && !cooling(previous) && (reason === "user" ? takeable(previous) : usable(previous)) ? previous : undefined;

	if (chosen === undefined) {
		const order: Array<SeatRef> = [];
		const first = previous ? previous.entry : 0;

		for (let i = 0; i < entries.length; i++) {
			const entry = (first + i) % entries.length;
			const from = previous && entry === previous.entry ? previous.seat + 1 : seatToStart(entry);

			order.push(...seatsFrom(entries, entry, from));
		}

		chosen = firstSeatInOrder(order, takeable, usable, cooling);
	}

	// A seat an earlier test rejected may still be the seat chosen by a later tier: it was taken,
	// not passed over, so the caller hears about it only as the chosen seat itself.
	return {
		chosen,
		climbFrom,
		passedOver: chosen === undefined ? passedOver : passedOver.filter((at) => at.entry !== chosen.entry || at.seat !== chosen.seat),
	};
};

/**
 * The seat a planned move continues on, in the order the router itself takes them for a new
 * message from the person: first a climb to a higher entry that may take the request, then the
 * rest of the answering seat's entry, then round the Chain. A seat may take the move when its
 * account has usage, it carries no live planned mark, and it is not cooling down after a
 * failure. Undefined when no other seat or entry may take the request, so the session keeps
 * using the planned account and neither compacts nor moves.
 */
export const plannedDestination = (
	registry: ModelLookup,
	entries: Chain,
	seat: SeatRef,
	marks: Marks,
	planned: PlannedMarks,
	unavailable: UnavailableMarks,
	turn: number | undefined,
	now: number,
): SeatRef | undefined => {
	const mayTake = (at: SeatRef): boolean =>
		!isExcludedSeat(unavailable, entries, at) &&
		mayTakeAccount(marks, planned, limitAt(registry, entries, at), now) &&
		!isCoolingSeat(entries, at, now);

	const hasUsage = (at: SeatRef): boolean =>
		!isExcludedSeat(unavailable, entries, at) && isAvailable(marks, limitAt(registry, entries, at), now);

	const cooling = (at: SeatRef): boolean => isCoolingSeat(entries, at, now);

	// The router's own choice for a new message, with the answering seat as the seat it climbs from
	// and cooling folded into the seat test, so the destination cannot drift from the route. The
	// answering seat itself is never the destination: a planned move leaves it, so a choice that
	// lands back on it means no other seat may take the move. A planned move also never lands on a
	// seat that already carries a planned mark, so the choice's usage-only fallback tiers do not
	// count here: only a seat that passes mayTake is a destination.
	const { chosen } = chooseSeat({
		entries,
		registry,
		reason: "user",
		previous: seat,
		mayTake,
		mayClimb: mayTake,
		hasUsage,
		cooling,
		seatToStart: (entry) => startingSeatOf(entries, entry, turn),
	});

	return chosen && mayTake(chosen) && (chosen.entry !== seat.entry || chosen.seat !== seat.seat) ? chosen : undefined;
};

/**
 * The seat a Chain role's next request from the person would go to, by the same choice the
 * router makes for such a request: climb to a higher entry that may take it, stay on the seat
 * that answered last while its account may take it, then round the Chain in the router's order —
 * an account with usage and no live planned mark first, then a planned account, then a used-up
 * account that is due its retry, then any account with usage — skipping seats cooling after a
 * failure while another may take the request. `previous` is the seat the branch's latest
 * successful answer came from, when it is a seat of this Chain; `turn` is this session's
 * stored seat turn, when it reached a seat group before. Undefined when no seat may take
 * the request, as when the router would throw its used-up error. Predicting the seat never
 * takes a session's turn on a seat group: the turn is this session's stored one, or the next
 * session's peeked from the shared file, as peekSeatTurn describes.
 */
export const nextChainSeat = (
	registry: ModelLookup,
	entries: Chain,
	marks: Marks,
	planned: PlannedMarks,
	unavailable: UnavailableMarks,
	previous: SeatRef | undefined,
	turn: number | undefined,
	mode: ExtensionContext["mode"] | undefined,
): SeatRef | undefined => {
	const now = Date.now();

	const hasUsage = (at: SeatRef): boolean =>
		!isExcludedSeat(unavailable, entries, at) && isAvailable(marks, limitAt(registry, entries, at), now);

	const mayTake = (at: SeatRef): boolean =>
		!isExcludedSeat(unavailable, entries, at) && mayTakeAccount(marks, planned, limitAt(registry, entries, at), now, hasUsage(at));

	const cooling = (at: SeatRef): boolean => isCoolingSeat(entries, at, now);

	const resolvedTurn = turn ?? peekSeatTurn(mode);

	const seatToStart = (entry: number): number => startingSeatOf(entries, entry, resolvedTurn);

	return chooseSeat({ entries, registry, reason: "user", previous, mayTake, mayClimb: mayTake, hasUsage, cooling, seatToStart }).chosen;
};

/** The service tier Codex fast mode sends a request at, on either API that takes one. */
const PRIORITY_TIER: ServiceTier = "priority";

/** The tier an entry goes out at: the priority tier when it asks for fast mode on an API that takes one, and no tier otherwise. */
export const serviceTierOf = (entry: Entry, api: string | undefined): ServiceTier | undefined =>
	entry.fast === true && api !== undefined && TIER_APIS.has(api) ? PRIORITY_TIER : undefined;

/** The turn a session already took, when the state pi keeps on its branch holds one. */
const turnOf = (state: unknown): number | undefined => (isObject(state) ? readTurn(state.turn) : undefined);

/** The retry a session claimed, when the state pi keeps on its branch names one. */
const claimOf = (state: unknown): Claim | undefined => {
	if (!isObject(state) || !isObject(state.claim)) {return undefined;}

	const { account, triedAt, seatKey } = state.claim;

	if (typeof account !== "string" || typeof triedAt !== "number") {return undefined;}

	const claim: Claim = { account, triedAt };

	if (typeof seatKey === "string") {claim.seatKey = seatKey;}

	return claim;
};

/** This session's seat turn, when the router state pi keeps on its branch holds one. */
export const sessionSeatTurnOf = (ctx: ExtensionContext, role: string): number | undefined => {
	const branch = branchOf(ctx);

	if (!branch) {return undefined;}

	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "custom" || entry.customType !== "pi.virtual-model-state" || !isObject(entry.data)) {continue;}

		if (entry.data.provider === "chain" && entry.data.modelId === role) {
			return isObject(entry.data.state) ? turnOf(entry.data.state) : undefined;
		}
	}

	return undefined;
};

/** The seat a routed request goes to, the seat it climbed from, the seats tested and rejected on the way, and the routing state the request reads back: the seat it started from, its turn taken or stored, and the claim its branch state carries. */
export type RouteSeatChosen = SeatChosen & {
	previous: SeatRef | undefined;
	turn: number | undefined;
	taken: number | undefined;
	claim: Claim | undefined;
};

/**
 * The seat one routed request goes to, by the router's tiers over this request's own tests.
 * On any request but a pi retry it climbs back to the highest entry above the seat that
 * answered last whose account may take the request: a message from the person, a continuation
 * partway through a long turn, a turn a custom message started and a direct request alike, so
 * a pane driven by Notices climbs as well as one the person types into. A cold cache for that
 * one request costs less than running on the fallback for the rest of a long session. A pi
 * retry of a request that just failed is the one exception: it stays on the seat it failed on,
 * so a transient error does not bounce between entries. A person's message may climb onto a
 * due retry probe, as today; any other request climbs only to a seat with no used-up mark or
 * whose mark's reset time has passed, so a continuation partway through a turn does not jump to
 * a still-marked account just to probe it and bounce back if the probe fails. The probe still
 * runs for requests that flow to that account anyway, in the fresh and falling order.
 * Planned-blocked, cooling seats never draw a climb, for any reason. The climb only ever moves
 * to a lower entry index, so moving between seats of the same entry never counts as climbing,
 * and a session already on the highest entry with usage stays where it is. Within the entry
 * climbed to, the seat is the session's turn, as for a fresh entry.
 */
export const chooseRouteSeat = (choice: {
	entries: Chain;
	registry: ModelLookup;
	reason: ModelRouteReason;
	answered: { provider: string; model: string } | undefined;
	state: unknown;
	mode: ExtensionContext["mode"] | undefined;
	now: number;
	marks: Marks;
	planned: PlannedMarks;
	unavailable: UnavailableMarks;
}): RouteSeatChosen => {
	const { entries, registry, reason, answered, state, mode, now, marks, planned, unavailable } = choice;
	const claim = claimOf(state);

	// The model that answered last, or the one a retry failed on. Staying on it keeps the
	// prompt cache, and a retry on the session's first request keeps the seat it started on.
	const previous = answered ? seatRefOf(entries, answered) : undefined;

	// An account with a live planned mark is skipped while any other seat or entry can take the
	// request, by staying on a new message, by falling and by climbing back alike; a used-up
	// mark still standing on the same account takes precedence, so neither its retry probe
	// nor the try its time has come due is held back by the planned one. When nothing else
	// can take the request the planned account is used below, rather than failing. Staying
	// inside a running turn is the one exception, below.
	const plannedBlocked = (at: SeatRef): boolean => isPlannedBlocked(planned, marks, limitAt(registry, entries, at), now);

	// The seat a planned move would continue this person's message on, when the seat that answered
	// last is held back by a live planned mark and another seat may take the move. A planned move
	// never lands on a marked seat, so a request carrying one does not claim a marked seat's probe
	// on the way there: the probe waits for a request that flows to the marked seat on its own.
	const moveDestination =
		previous && reason === "user" && plannedBlocked(previous)
			? plannedDestination(registry, entries, previous, marks, planned, unavailable, turnOf(state) ?? peekSeatTurn(mode), now)
			: undefined;

	// Whether the account behind one seat may take this request: it has usage, or it is due a retry. A pi
	// retry of the trial this session claimed also goes back to that account, as a retry after any other
	// failure does; the mark still carries this session's claim, so no other session has taken it since.
	// A seat a provider refused may take this request only when it is due its probe, which this request
	// then claims below, or when this request is a pi retry of a probe this session claimed and the mark
	// still carries that claim. Both marks must allow the seat: a due probe on a still-used-up account
	// waits, as a due retry through a live unavailable mark does.
	const hasUsage = (at: SeatRef): boolean => {
		if (isNotInPlanSeat(entries, at)) {return false;}

		const account = limitAt(registry, entries, at);
		const ownRetry = reason === "retry" && claim?.account === account && marks[account]?.triedAt === claim.triedAt;
		const key = seatKey(entries, at);
		const ownProbeRetry = reason === "retry" && claim?.seatKey === key && unavailable[key]?.triedAt === claim.triedAt;

		return (
			(isAvailable(marks, account, now) || ownRetry) &&
			(!isUnavailableSeat(unavailable, entries, at) || (isUnavailableDue(unavailable, entries, at, now) && moveDestination === undefined) || ownProbeRetry)
		);
	};

	/** Whether a seat may take this request without leaning on a planned mark. */
	const mayTake = (at: SeatRef): boolean => mayTakeAccount(marks, planned, limitAt(registry, entries, at), now, hasUsage(at));

	// A seat that failed with a non-usage error is skipped until its cooldown ends, unless no other seat is left.
	const cooling = (at: SeatRef): boolean => isCoolingSeat(entries, at, now);
	// This session's turn at the seats, kept with the session so every request of it agrees:
	// a retry, or a fallback to the other seat, takes no new turn. It is taken from the
	// shared file the first time the session reaches an entry with more than one seat.
	const taken = turnOf(state);
	let turn = taken;

	const seatToStart = (entry: number): number => {
		if (entries[entry].seats.length === 1) {return 0;}

		turn ??= takeTurn(mode);

		return startingSeatOf(entries, entry, turn);
	};

	const mayClimb = (at: SeatRef): boolean =>
		!isNotInPlanSeat(entries, at) &&
		(reason === "user"
			? mayTake(at)
			: !isUnavailableSeat(unavailable, entries, at) &&
				!isUsedUp(marks, limitAt(registry, entries, at), now) &&
				!plannedBlocked(at));

	const { chosen, climbFrom, passedOver } = chooseSeat({
		entries,
		registry,
		reason,
		previous,
		mayTake,
		mayClimb,
		hasUsage,
		cooling,
		seatToStart,
	});

	return { chosen, climbFrom, passedOver, previous, turn, taken, claim };
};

/**
 * Claim the chosen seat's due retry, and a marked seat's due probe when this request takes
 * it as its probe: each claim is written before the request goes out, so the sessions that
 * read the file next skip it for RETRY_AFTER, and the probe claim so every other session
 * keeps skipping it while the claim stands. The claim the request carries back on its
 * branch, when it takes one.
 */
export const claimChosenSeat = (
	entries: Chain,
	registry: ModelLookup,
	chosen: SeatRef,
	marks: Marks,
	unavailable: UnavailableMarks,
	now: number,
	mode: ExtensionContext["mode"] | undefined,
): Claim | undefined => {
	const limitKey = limitAt(registry, entries, chosen);
	const chosenKey = seatKey(entries, chosen);
	const retryClaim = isDue(marks, limitKey, now) ? claimRetry(limitKey, now, mode) : undefined;
	const probeClaim = isUnavailableDue(unavailable, entries, chosen, now) ? claimUnavailableRetry(chosenKey, now, mode) : false;

	let claimed = retryClaim;

	if (probeClaim) {
		claimed ??= { account: limitKey, triedAt: now };
		claimed.seatKey = chosenKey;
	}

	return claimed;
};

/** The refusal wording every unavailable-seat line shares: the login and model, and how its provider refused it. */
const unavailableRefusal = (key: string): string =>
	`${key} is unavailable: its provider refused that model as does-not-exist or lack-access`;

/**
 * The warning wording for a seat marked unavailable, adding whether it is skipped, without the
 * sentence that follows. The once-per-session warning and the fall notice both build from here,
 * so their repeated branches cannot drift apart.
 */
const unavailableWording = (key: string, skipped: boolean): string =>
	`${unavailableRefusal(key)}, so the seat is marked unavailable for this login and model${skipped ? " and skipped" : ""}`;

/**
 * The one plain warning line for a marked seat at the moment seat choice encounters it: the
 * role, the unavailable login and model, that its provider refused it as does-not-exist or
 * lack-access, and what takes over. `probing` is when the seat itself takes the request as its
 * retry probe; no `chosenKey` is when every seat in the role is unavailable. The wording uses none
 * of the phrases pi's own retry rules retry.
 */
const unavailableWarningLine = (role: string, key: string, chosenKey: string | undefined, probing: boolean): string => {
	const opening = `chain/${role}: ${unavailableWording(key, !probing)}`;

	if (probing) {
		return `${opening}. This request tries that seat again as a retry probe, and the session continues on ${chosenKey}.`;
	}

	if (chosenKey === undefined) {
		return `${opening}. Every seat in chain/${role} is unavailable, so no seat can take this request.`;
	}

	return `${opening}. The session continues on ${chosenKey}.`;
};

/** Show the unavailable warning for one marked seat, unless this pi process already showed it. */
const announceUnavailableSeat = (ctx: ExtensionContext, role: string, entries: Chain, at: SeatRef, chosenKey: string | undefined, probing: boolean): void => {
	const key = seatKey(entries, at);

	if (unavailableAnnounced.has(key)) {return;}

	unavailableAnnounced.add(key);
	reportWarning(unavailableWarningLine(role, key, chosenKey, probing), ctx);
};

/**
 * Announce the marked seats this process has not announced yet, naming the seat seat choice chose (`chosen`): the seat taking over, or the marked
 * seat itself when it takes the request as its retry probe. With a seat chosen, only the seats its choice tested and passed over, and the chosen
 * seat itself when it is marked and taking the request as its retry probe, count as encountered:
 * a marked seat beyond the chosen one was never skipped by this request, so announcing it here
 * would spend its one showing naming the wrong seat taking over. With no seat chosen, every
 * marked seat in the role is announced instead, saying every seat in the role is unavailable.
 * A seat this folder cannot run is not announced: no request of this session could take it,
 * marked or not, and the missing-model warning already names it.
 */
export const announceMarkedUnavailableSeats = (
	ctx: ExtensionContext,
	role: string,
	entries: Chain,
	unavailable: UnavailableMarks,
	chosen: SeatRef | undefined,
	passedOver: Array<SeatRef> = [],
): void => {
	const chosenKey = chosen === undefined ? undefined : seatKey(entries, chosen);

	const encountered =
		chosen === undefined
			? entries.flatMap((item, entry) => item.seats.map((_, seat): SeatRef => ({ entry, seat })))
			: [...passedOver, chosen];

	for (const at of encountered) {
		if (!isUnavailableSeat(unavailable, entries, at) || !hasModel(ctx.modelRegistry, entries, at)) {continue;}

		announceUnavailableSeat(ctx, role, entries, at, chosenKey, chosen !== undefined && at.entry === chosen.entry && at.seat === chosen.seat);
	}
};

/** The "until about HH:MM UTC" phrase for a reset time. */
const untilAbout = (at: number): string => `until about ${new Date(at).toISOString().slice(11, 16)} UTC`;

/** The given-time wording a held-back login takes in each line that names it: at the move, when every login is held back, and as a seat's unavailable reason. */
type HeldBackForm = "until" | "resets" | "about";

/** A reset time in local time, as "HH:MM": the footer status and the held-back wording for a guessed time both show it so. */
export const localTimeOf = (at: number): string => {
	const date = new Date(at);

	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

/**
 * The one place words a held-back login, given its limit key and its mark or refusal
 * description, in the form the line naming it has always used: the line at the move and
 * the notice on standard error (heldBackMoveLines), the line when every login is held
 * back, and the reason a seat cannot take a request. A given time keeps today's wording
 * in each form. A guessed time says the provider gave no reset time and shows local
 * time in every form, and a workspace out of credits or at its spending cap is named as
 * that instead. A mark carrying neither field — written before they existed — reads as
 * a given time, as it did when written. It reads the same from the mark another pane
 * wrote, so every pane words it alike.
 */
const heldBackWording = (limitKey: string, held: Pick<Mark, "resetsAt" | "resetSource" | "reason">, form: HeldBackForm): string => {
	if (held.resetSource === "guessed") {
		const account = isFreeLimitKey(limitKey) ? limitLabel(limitKey) : limitKey;
		const tryingAgain = `Trying it again at about ${localTimeOf(held.resetsAt)}`;

		if (held.reason === "credits") {return `${account}: the workspace is out of credits. ${tryingAgain}`;}

		if (held.reason === "spending_cap") {return `${account}: the workspace is at its spending cap. ${tryingAgain}`;}

		return `${account} refused the request and gave no reset time. ${tryingAgain}`;
	}

	if (form === "resets") {return `${limitLabel(limitKey)} resets at ${new Date(held.resetsAt).toISOString()}`;}

	if (form === "about") {return `${limitLabel(limitKey)} is used up ${untilAbout(held.resetsAt)}`;}

	return `${limitLabel(limitKey)} is used up until ${new Date(held.resetsAt).toISOString()}`;
};

/**
 * The two lines a move to the next seat or entry shows for a held-back login — standard
 * error's, and the session's notice carrying today's words on what the session does next
 * after them — worded by heldBackWording inside this one place.
 */
const heldBackMoveLines = (limitKey: string, held: Pick<Mark, "resetsAt" | "resetSource" | "reason">, role: string) => {
	const wording = heldBackWording(limitKey, held, "until");
	const carryOn = "Carry on with the work; the session continues on the same model on the next seat, and moves down the Chain only when every seat is used up.";

	if (held.resetSource === "guessed") {
		return {
			stderr: `chains: ${wording}. Continuing on chain/${role}, on the next seat or the next entry`,
			session: `chain/${role}: ${wording}. ${carryOn}`,
		};
	}

	return {
		stderr: `chains: ${wording}; continuing on chain/${role}, on the next seat or the next entry`,
		session: `chain/${role}: ${isFreeLimitKey(limitKey) ? "" : "the account "}${wording}. ${carryOn}`,
	};
};

/**
 * Why a seat that did not fail this turn cannot take the next request, in plain words, as of one
 * clock reading. OpenCode Go's free models are marked under their free limit's key, so the reason
 * names the limit that holds the seat back, not the bare account.
 */
const unavailableReason = (registry: ModelLookup, marks: Marks, planned: PlannedMarks, unavailable: UnavailableMarks, entries: Chain, at: SeatRef, now: number): string => {
	const account = accountAt(entries, at);

	if (isNotInPlanSeat(entries, at)) {return `${account}/${entries[at.entry].model} is not included in the person's Token Harbor plan`;}

	if (isUnavailableSeat(unavailable, entries, at)) {return `${account}/${entries[at.entry].model} is marked unavailable`;}

	const limitKey = limitAt(registry, entries, at);

	if (isUsedUp(marks, limitKey, now) && !isAvailable(marks, limitKey, now)) {
		const mark = marks[limitKey];

		return heldBackWording(limitKey, mark, "about");
	}

	if (isPlannedBlocked(planned, marks, limitKey, now)) {return `${account} is near its ${plannedWindowLabelOf(planned[limitKey].windowId)} limit ${untilAbout(planned[limitKey].resetsAt)}`;}

	return `${account} is unavailable`;
};

/**
 * The line a request fails with when no seat may take it: each runnable seat's reason for
 * being held back, in the words heldBackWording and unavailableReason give them. It begins
 * "chain/<role> is used up", which the timed resume recognises a stop by — or
 * "chain/<role> cannot run" when the Chain is held back only by models outside its Token
 * Harbor plan, which is not a usage stop and sets no timer.
 */
export const usedUpMessage = (
	role: string,
	registry: ModelLookup,
	entries: Chain,
	marks: Marks,
	planned: PlannedMarks,
	unavailable: UnavailableMarks,
	now: number,
): string => {
	// A seat whose model this folder lacks is never named as used up: it can take no request.
	const seats = entries.flatMap((item, entry) => item.seats.map((_, index): SeatRef => ({ entry, seat: index })).filter((at) => hasModel(registry, entries, at)));

	const reasons = [
		...new Set(
			seats.map((at) => {
				if (isExcludedSeat(unavailable, entries, at)) {return unavailableReason(registry, marks, planned, unavailable, entries, at, now);}

				const limitKey = limitAt(registry, entries, at);
				const mark = marks[limitKey];

				// The held-back words, guessed or given, come from the one wording place;
				// the line still begins "chain/<role> is used up", which the timed resume
				// recognises a stop by.
				return mark === undefined ? `${limitLabel(limitKey)} is unavailable` : heldBackWording(limitKey, mark, "resets");
			}),
		),
	];

	// A Chain held back only by models outside its Token Harbor plan is not "used up": the
	// Pass is fine, and the person can fix it by changing the Chain, so the line says that.
	const lead = seats.length > 0 && seats.every((at) => isNotInPlanSeat(entries, at)) ? `chain/${role} cannot run` : `chain/${role} is used up`;

	return `${lead}: ${reasons.join("; ")}`;
};

/**
 * Whether an assistant error message is the route's used-up stop for this role: every entry used up, so the run ended there.
 * The route's other stop error, "cannot run" for a Chain held back only by models outside a Token Harbor plan, is deliberately
 * not one: no mark will bring those seats back, so no resume timer is armed for it.
 */
export const isUsedUpStop = (errorMessage: string | undefined, role: string): boolean => errorMessage?.startsWith(`chain/${role} is used up`) ?? false;

/** The lines a fall shows in place of the ordinary failure notice: one for the session, one for stderr, each given the seat the session continues on. */
type FallNotice = {
	session: (next: string) => string;
	stderr: (next: string) => string;
};

/** What a fall changes when the failure has its own record: the notice to show, and whether the seat takes the five-minute cooldown. */
type FallOptions = {
	notice?: FallNotice;
	/**
	 * False for a seat skipped by its own record: a model outside its Token Harbor login's plan,
	 * which a Chains file change clears, or a seat marked unavailable in the shared file, which a
	 * Chains edit does not clear. For the plan skip a cooldown would outlive the change; for the
	 * unavailable mark the durable mark already replaces the cooldown for that seat.
	 */
	cool?: boolean;
};

/**
 * An error that is not a usage limit, such as a reset connection or an overloaded server. The
 * account may still have usage, so it gets no mark. The seat that failed is skipped for
 * FAILED_SEAT_COOLDOWN, and pi is asked for one more request only when an untried seat the router
 * would take is left; otherwise the turn ends with one line saying why each seat is unavailable.
 * `options` replaces the ordinary wording and cooldown for a failure with its own record, such
 * as a model outside Token Harbor's plan.
 */
const fallFromError = (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	entries: Chain,
	seat: SeatRef,
	error: string,
	options: FallOptions = {},
): AgentBeforeSettleEventResult | undefined => {
	const model = ctx.model;

	if (!model) {return undefined;}

	// Every failure of this turn, back to the user's message: a retry of one seat counts once.
	const failedThisTurn = new Map<string, string>();

	for (const message of [...event.context.contextMessages].reverse()) {
		if (message.role === "user") {break;}

		if (message.role === "assistant" && message.stopReason === "error") {
			const seenKey = `${message.provider}/${message.model}`;

			if (!failedThisTurn.has(seenKey)) {failedThisTurn.set(seenKey, (message.errorMessage ?? "").split("\n")[0].slice(0, 200));}
		}
	}

	// When no seat the router would take for the next request is left untried in this turn, the router
	// could only send the next request back to a failed seat, so the turn ends here. Without this a Chain
	// whose other accounts were used up retried its one live seat without end (2026-11-18), and one whose
	// other accounts were planned-blocked did the same, about 70 requests in ten minutes (2026-12-18).
	const file = readAccountsFile(ctx.mode);
	const marks = marksOf(file);
	const planned = plannedMarksOf(file);
	const unavailable = unavailableMarksOf(file);
	const now = Date.now();
	const errorText = error.split("\n")[0].slice(0, 200);

	// A marked seat due its probe may be the seat this fall continues on: the continuation's routing
	// claims the probe before its request goes out, as a fresh request's does. A marked seat not yet due,
	// and a seat outside its Token Harbor plan, are never the next seat.
	const hasUsage = (at: SeatRef): boolean =>
		!isNotInPlanSeat(entries, at) &&
		(!isUnavailableSeat(unavailable, entries, at) || isUnavailableDue(unavailable, entries, at, now)) &&
		isAvailable(marks, limitAt(ctx.modelRegistry, entries, at), now);

	const untried = entries.flatMap((item, entry) =>
		item.seats
			.map((account, index): SeatRef => ({ entry, seat: index }))
			.filter((at) => {
				const usable = hasUsage(at);

				return usable && !failedThisTurn.has(seatKey(entries, at)) && mayTakeAccount(marks, planned, limitAt(ctx.modelRegistry, entries, at), now, usable);
			}),
	);

	// The seat the next request goes to is the router's own choice for a continuation, made by the same
	// code with the failed seat cooling: the session's turn, the router's order and its climb rules decide it.
	const failedSeatKey = seatKey(entries, seat);
	const cooling = (at: SeatRef): boolean => seatKey(entries, at) === failedSeatKey || isCoolingSeat(entries, at, now);

	const plannedBlocked = (at: SeatRef): boolean => isPlannedBlocked(planned, marks, limitAt(ctx.modelRegistry, entries, at), now);
	const branch = branchOf(ctx);
	const answered = branch ? latestSuccessfulAnswerOf(branch) : undefined;
	const turn = sessionSeatTurnOf(ctx, model.id) ?? peekSeatTurn(ctx.mode);

	// A seat that failed in this turn is never the next one: when every untried seat is cooling from an
	// earlier turn, the router's second tier can hand back the seat that just failed, and the session
	// would ask for it again until another seat's cooldown ended.
	const chosenNext =
		untried.length === 0
			? undefined
			: chooseSeat({
					entries,
					registry: ctx.modelRegistry,
					reason: "continuation",
					previous: answered ? seatRefOf(entries, answered) : undefined,
					mayTake: (at) => mayTakeAccount(marks, planned, limitAt(ctx.modelRegistry, entries, at), now, hasUsage(at)),
					mayClimb: (at) =>
						!isExcludedSeat(unavailable, entries, at) &&
						!isUsedUp(marks, limitAt(ctx.modelRegistry, entries, at), now) &&
						!plannedBlocked(at),
					hasUsage,
					cooling,
					seatToStart: (entry) => startingSeatOf(entries, entry, turn),
				}).chosen;

	const next = chosenNext && !failedThisTurn.has(seatKey(entries, chosenNext)) && seatKey(entries, chosenNext) !== failedSeatKey ? chosenNext : undefined;

	if (next === undefined) {
		// No continuation request follows for the router to announce a marked seat at, so a
		// marked seat this fall could not take is announced here, once per process, beside the
		// turn-ending line below (which names why each seat is unavailable but not the refusal).
		announceMarkedUnavailableSeats(ctx, model.id, entries, unavailable, undefined);

		const failedWith = (account: string, thisSeatKey: string): string | undefined =>
			failedThisTurn.has(thisSeatKey) ? `${account} failed with: ${thisSeatKey === failedSeatKey ? errorText : failedThisTurn.get(thisSeatKey)}` : undefined;

		const why = [...new Set(entries.flatMap((item, entry) => item.seats.map((account, index) => {
			const at: SeatRef = { entry, seat: index };
			const thisSeatKey = seatKey(entries, at);

			// A model outside its Token Harbor plan is named as such even on the turn it failed:
			// the raw refusal hides the one thing the person can change.
			if (isExcludedSeat(unavailable, entries, at)) {
				return unavailableReason(ctx.modelRegistry, marks, planned, unavailable, entries, at, now);
			}

			const coolingUntil = failedUntil.get(thisSeatKey) ?? 0;

			if (coolingUntil > now && !failedThisTurn.has(thisSeatKey)) {return `${account} failed recently and is skipped ${untilAbout(coolingUntil)}`;}

			return failedWith(account, thisSeatKey) ?? unavailableReason(ctx.modelRegistry, marks, planned, unavailable, entries, at, now);
		})))].join("; ");

		// The line is shown without a session entry: a message appended after the failed one would
		// turn a failed run into one that ends well, and pi's exit status would hide the failure.
		const line = `chain/${model.id}: every model of the Chain is unavailable right now, so the turn ends: ${why}.`;

		if (ctx.mode === "tui") {ctx.ui.notify(line, "warning");} else {console.error(line);}

		return undefined;
	}

	if (options.cool !== false) {failedUntil.set(failedSeatKey, Date.now() + FAILED_SEAT_COOLDOWN);}

	const nextKey = seatKey(entries, next);

	if (ctx.mode !== "tui") {
		console.error(
			options.notice?.stderr(nextKey) ??
				`chains: ${failedSeatKey} failed (${errorText}); skipping it for ${FAILED_SEAT_COOLDOWN / 60_000} minutes, continuing on chain/${model.id} at ${nextKey}`,
		);
	}

	return {
		entries: [
			{
				type: "custom_message",
				customType: "chains",
				content:
					options.notice?.session(nextKey) ??
					`chain/${model.id}: the request to ${failedSeatKey} failed with: ${errorText}. This is a notice, not a new task: the session continues on ${nextKey} and answers the message the user sent.`,
				display: true,
			},
		],
		continue: true,
	};
};

/**
 * The lines for a fall from a model outside its Token Harbor plan. The first refusal of a model
 * explains the plan once; a later one is short, because the skip lasts until the Chains file
 * changes or pi restarts, not the ordinary five-minute cooldown.
 */
const notInPlanNotice = (key: string, role: string, first: boolean): FallNotice =>
	first
		? {
				session: (next) =>
					`chain/${role}: ${key} is not included in the person's Token Harbor plan, so it is skipped until the Chains file changes or pi restarts. This is a notice, not a new task: the session continues on ${next} and answers the message the user sent.`,
				stderr: (next) =>
					`chains: ${key} is not included in the person's Token Harbor plan; skipping it until the Chains file changes or pi restarts, continuing on chain/${role} at ${next}`,
			}
		: {
				session: (next) =>
					`chain/${role}: ${key} is still skipped, because the Token Harbor plan does not include it. This is a notice, not a new task: the session continues on ${next} and answers the message the user sent.`,
				stderr: (next) =>
					`chains: ${key} is not in the Token Harbor plan; still skipping it until the Chains file changes or pi restarts, continuing on chain/${role} at ${next}`,
			};

/**
 * Record that one model is not included in its Token Harbor login's plan, and fall to the next
 * seat or entry. Nothing is marked used up: the Pass is fine, and the login's other models still
 * work. The seat is skipped until the Chains file changes or pi restarts, and the plain line
 * saying so is shown once per model per process.
 */
const skipNotInPlanSeat = (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	role: string,
	entries: Chain,
	seat: SeatRef,
	error: string,
): AgentBeforeSettleEventResult | undefined => {
	const key = seatKey(entries, seat);
	const announced = notInPlanAnnounced.has(key);

	notInPlanSeats.add(key);

	const result = fallFromError(event, ctx, entries, seat, error, { cool: false, notice: notInPlanNotice(key, role, !announced) });

	// Both the fall notice and the turn-ending summary name the plan, so a later refusal of this
	// model is a repeat, whichever path this one took.
	notInPlanAnnounced.add(key);

	return result;
};

/**
 * The lines for a fall from a seat its provider refused as does-not-exist or lack-access. The
 * first refusal in a pi process shows the once-per-session warning: the role, the unavailable
 * login and model, the refusal, and the seat taking over. A later refusal of the same seat in
 * the same process (after a successful probe cleared it and a fresh refusal marked it again)
 * stays silent about that seat: its fall notice is a generic continuation naming no seat, in
 * either channel, because the one warning line for the seat already showed in this session.
 * The provider's original refusal text is kept only
 * in the routing log beside the mark, never in either pane line. Neither line uses a wording
 * pi's own retry rules retry.
 */
const unavailableNotice = (key: string, role: string, first: boolean): FallNotice =>
	first
		? {
				session: (next) =>
					`chain/${role}: ${unavailableWording(key, true)}. This is a notice, not a new task: the session continues on ${next} and answers the message the user sent.`,
				stderr: (next) =>
					`chains: ${unavailableRefusal(key)}; marking it unavailable for this login and model and skipping it, continuing on chain/${role} at ${next}`,
			}
		: {
				session: () =>
					`chain/${role}: a seat marked unavailable earlier in this session was marked again, so it stays skipped. This is a notice, not a new task: the session continues and answers the message the user sent.`,
				stderr: () =>
					`chains: a seat marked unavailable earlier in this session was marked again and stays skipped; continuing on chain/${role}`,
			};

/**
 * Mark one seat unavailable in the shared file, log the provider's original refusal text beside
 * the mark, and fall to the next seat or entry as for a refusal today, without the five-minute
 * cooldown: the durable mark replaces it for that seat. A mark that cannot be written is reported
 * once and the failure falls as an ordinary one instead, cooldown included, so the continuation
 * cannot reselect the refused seat in a loop when no mark, cooldown or exclusion would stop it.
 * Nothing is marked used up: the login's other models still work, and the same model on another
 * login still works.
 */
const skipUnavailableSeat = (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	role: string,
	entries: Chain,
	seat: SeatRef,
	error: string,
): AgentBeforeSettleEventResult | undefined => {
	const key = seatKey(entries, seat);

	try {
		markUnavailable(key, ctx.mode);
		logRoutingEvent({ event: "unavailable_mark_set", role, ...capturedOf(ctx), from: routingSeatOf(entries, seat), to: null, reason: error });
	} catch (error_) {
		reportOnce(`chains: cannot mark ${key} unavailable in ${accountsPath()}: ${errorMessage(error_)}`, ctx.mode);

		// No mark was written, so no durable skip replaces the cooldown: fall as an ordinary failure,
		// and leave the seat unannounced, so a later mark that is written still gets its one warning.
		return fallFromError(event, ctx, entries, seat, error);
	}

	const announced = unavailableAnnounced.has(key);

	const result = fallFromError(event, ctx, entries, seat, error, { cool: false, notice: unavailableNotice(key, role, !announced) });

	// The fall notice (or the turn-ending line, when no seat is left) is this session's one
	// showing for the seat: a clear by a successful probe and a later re-mark stay silent.
	unavailableAnnounced.add(key);

	return result;
};

/** Fall from an ordinary failure, or mark the seat unavailable and fall without its cooldown when the refusal is the observed does-not-exist wording for that seat's own model. */
const fallOrSkipUnavailableSeat = (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	role: string,
	entries: Chain,
	seat: SeatRef,
	error: string,
): AgentBeforeSettleEventResult | undefined =>
	isUnavailableRefusal(error, entries[seat.entry].model)
		? skipUnavailableSeat(event, ctx, role, entries, seat, error)
		: fallFromError(event, ctx, entries, seat, error);

/**
 * Mark one seat's usage limit used up, as one refusal description says: when the login is
 * tried again, whether that time was given or guessed, and why. Log the mark — its line
 * carries the reason, whether the time was given or guessed, and the provider's raw
 * reason name where there is one, never the whole refusal event — and ask pi for one more
 * request so the next seat or entry answers. The words on screen and on standard error
 * are the held-back wording for that description, with today's words on what the session
 * does next after them. Undefined when the mark cannot be written: without it the next
 * request would reach the same used-up account again, so the turn stops.
 */
const markSeatUsedUp = (ctx: ExtensionContext, role: string, entries: Chain, seat: SeatRef, refusal: UsageLimitDescription): AgentBeforeSettleEventResult | undefined => {
	const limitKey = limitAt(ctx.modelRegistry, entries, seat);

	try {
		markUsedUp(limitKey, refusal, ctx.mode);
	} catch (error) {
		// Without the mark the next request would reach the same used-up account again.
		if (ctx.mode !== "tui") {
			console.error(`chains: cannot mark ${limitKey} used up in ${accountsPath()}: ${errorMessage(error)}; stopping`);
		}

		return undefined;
	}

	const details: RoutingEventDetails = {
		event: "mark_set",
		role,
		...capturedOf(ctx),
		from: routingSeatOf(entries, seat),
		to: null,
		resetsAt: refusal.resetsAt,
		resetSource: refusal.resetSource,
	};

	if (refusal.reason !== undefined) {details.reason = refusal.reason;}

	if (refusal.rawReason !== undefined) {details.rawReason = refusal.rawReason;}

	logRoutingEvent(details);

	const lines = heldBackMoveLines(limitKey, refusal, role);

	if (ctx.mode !== "tui") {console.error(lines.stderr);}

	return {
		entries: [
			{
				type: "custom_message",
				customType: "chains",
				content: lines.session,
				display: true,
			},
		],
		continue: true,
	};
};

/**
 * What one request's refusal carried beyond its error text, held from the response or the
 * stream event that reported it until the settle that marks its login: the reset time the
 * refusal itself named, the windows it reported, and its raw reason name and reason.
 * Undefined fields name nothing. The event it came from is never kept.
 */
export type PendingRefusal = {
	resetsAt: number | undefined;
	windows: Array<RefusalWindow>;
	rawReason: string | undefined;
	reason: UsageLimitReason | undefined;
};

/**
 * One held pending refusal, and whether a stream event has merged into it: a
 * response's headers open a request's holding unmerged, and the stream event that
 * follows on the same request merges into it once. Anything later for that seat is a new
 * request's refusal and replaces it, so a refusal from an earlier request — a
 * hand-picked one no settle consumed, an aborted one — never describes a later
 * request's failure.
 */
type HeldRefusal = { refusal: PendingRefusal; eventMerged: boolean };

/**
 * The refusals in flight in this pi process, keyed by session, login and model: the session
 * a stream event belongs to is the one whose handler received it, and its login and model
 * are the event's own, never the last routed seat, so two sessions sharing one process
 * never use each other's refusal. A response starts its seat's holding afresh and the
 * stream event that follows it merges in; an answered turn drops the seat's holding
 * (on whatever model answered), a new turn drops the session's, and the settle that marks
 * the login takes it — so only the failing request's own refusal can describe its mark.
 */
const pendingRefusals = new Map<string, HeldRefusal>();

const pendingRefusalKey = (session: string, provider: string, model: string): string => `${session}\u0000${provider}/${model}`;

/** Hold a response's refusal for one seat of one session, replacing whatever an earlier request left held. */
export const storeResponseRefusal = (session: string, provider: string, model: string, refusal: PendingRefusal): void => {
	pendingRefusals.set(pendingRefusalKey(session, provider, model), { refusal, eventMerged: false });
};

/**
 * Hold a stream refusal event's refusal for one seat of one session: merged into the
 * holding its own request's response opened, where the event names what the headers
 * did not (a reset time, windows, a reason name kept from the headers where the event
 * carries none of its own); replacing any other holding, which belongs to an earlier
 * request.
 */
export const storeStreamRefusal = (session: string, provider: string, model: string, refusal: PendingRefusal): void => {
	const key = pendingRefusalKey(session, provider, model);
	const held = pendingRefusals.get(key);

	if (held !== undefined && !held.eventMerged) {
		pendingRefusals.set(key, {
			refusal: {
				resetsAt: refusal.resetsAt ?? held.refusal.resetsAt,
				windows: refusal.windows.length > 0 ? refusal.windows : held.refusal.windows,
				rawReason: refusal.rawReason ?? held.refusal.rawReason,
				reason: refusal.reason ?? held.refusal.reason,
			},
			eventMerged: true,
		});

		return;
	}

	pendingRefusals.set(key, { refusal, eventMerged: true });
};

/** Drop one seat's held refusal for one session, leaving none behind for the next request. */
export const dropPendingRefusal = (session: string, provider: string, model: string): void => {
	pendingRefusals.delete(pendingRefusalKey(session, provider, model));
};

/** Drop every held refusal of one session: at a new turn, and when the session ends. */
export const dropSessionPendingRefusals = (session: string): void => {
	for (const key of pendingRefusals.keys()) {
		if (key.startsWith(`${session}\u0000`)) {pendingRefusals.delete(key);}
	}
};

/** Take one seat's pending refusal for one session, leaving none behind for the next request. */
export const takePendingRefusal = (session: string, provider: string, model: string): PendingRefusal | undefined => {
	const held = pendingRefusals.get(pendingRefusalKey(session, provider, model));

	dropPendingRefusal(session, provider, model);

	return held?.refusal;
};

/**
 * Clear one seat's used-up and unavailable marks, each clearing writing its usual routing
 * line: a request that got through on that seat proves its login has usage and its model is
 * usable again, visible to every session at its next request. Used at a turn's end for the
 * seat that answered and at a summary's end for the seat that served it. A write that fails
 * is reported once and never stops the session.
 */
export const clearMarksOfSeat = (ctx: ExtensionContext, role: string, login: string, model: string): void => {
	try {
		const servedSeat: RoutingSeat = { account: login, model };

		if (clearMark(limitKeyOf(ctx.modelRegistry, login, model), ctx.mode)) {
			logRoutingEvent({ event: "mark_cleared", role, ...capturedOf(ctx), from: servedSeat, to: servedSeat });
		}

		if (clearUnavailableMark(`${login}/${model}`, ctx.mode)) {
			logRoutingEvent({ event: "unavailable_mark_cleared", role, ...capturedOf(ctx), from: servedSeat, to: servedSeat });
		}
	} catch (error) {
		reportOnce(`chains: cannot clear the mark on ${limitKeyOf(ctx.modelRegistry, login, model)} in ${accountsPath()}: ${errorMessage(error)}`, ctx.mode);
	}
};

/** A run that ended because the route threw the used-up error for every entry, recorded at agent_before_settle until its agent_settled arms the resume timer. */
export type PendingUsageStop = { role: string };

/** Usage stops waiting for their settle, by session id, so two sessions never share one. */
export type PendingUsageStops = Map<string, PendingUsageStop>;

/**
 * At a turn's end, for the seat that answered: a message that finished without an error
 * proves its account has usage, so its used-up and unavailable marks go, each clearing
 * writing its usual routing line (clearMarksOfSeat), and its held refusal is dropped —
 * a refusal a hand-picked or summary request left held must not describe a later
 * request's failure. A message that failed or was aborted clears nothing. This runs at
 * the end of each message's turn, not when the session settles: a turn with a tool call
 * sends its next request to the same account once the tool has run, and that request
 * must already see the account as having usage. A planned mark is left alone: the
 * reading that wanted it marked may have arrived with this very answer, and only a later
 * reading below the threshold or the reset time passing clears it. `clearResume` is the
 * resuming part's clear for this session, passed in because that part imports this one;
 * it runs, as the handler always ran it, before the held refusal is dropped.
 */
export const turnEnded = (
	event: TurnEndEvent,
	ctx: ExtensionContext,
	holders: ChainsHolders,
	clearResume: () => void,
): void => {
	const { message } = event;
	const answered = message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted";

	// A turn that answered ends any pending timed resume, on whatever model it answered: the
	// pane is no longer stopped for usage. A custom-message turn (a Notice) can answer while
	// a timer waits, without ever passing an input handler that would have cancelled it, and
	// leaving that timer would fire an unrequested resume turn at the reset time. It also
	// drops the answering seat's held refusal, on whatever model answered.
	if (answered) {
		clearResume();
		dropPendingRefusal(sessionKeyOf(ctx), message.provider, message.model);
	}

	const model = ctx.model;

	if (!model || model.provider !== "chain") {return;}

	const entries = holders[model.id]?.entries;

	if (!entries) {return;}

	if (!answered) {return;}

	const seat = seatRefOf(entries, message);

	if (!seat) {return;}

	clearMarksOfSeat(ctx, model.id, accountAt(entries, seat), entries[seat.entry].model);
};

/** The windows a refusal's headers carry, in the shape a held refusal keeps: each window's percent used and reset time. */
const refusalWindowsOf = (headers: Record<string, string>): Array<RefusalWindow> =>
	codexWindowsOf(headers).map((window) => ({ percent: window.percent, resetsAt: window.resetsAt }));

/**
 * Hold a Codex answer's refusal headers for this request's settle: its windows and its
 * raw reason name, read once here so the response handler builds no refusal record
 * itself. A later refusal event for the same request merges into them (storeStreamRefusal).
 */
export const holdResponseRefusal = (session: string, provider: string, model: string, headers: Record<string, string>): void => {
	const rawReason = rawReasonOfHeaders(headers);

	storeResponseRefusal(session, provider, model, {
		resetsAt: undefined,
		windows: refusalWindowsOf(headers),
		rawReason,
		reason: usageLimitReasonOf(rawReason),
	});
};

/**
 * Hold a Codex refusal stream event's refusal for this request's settle: its reset time,
 * its headers' windows and its reason, merged into the holding its own request's
 * response opened where the event names what the headers did not.
 */
export const holdStreamRefusal = (session: string, provider: string, model: string, refusal: CodexRefusal): void => {
	storeStreamRefusal(session, provider, model, {
		resetsAt: refusal.resetsAt,
		windows: refusalWindowsOf(refusal.headers),
		rawReason: refusal.rawReason,
		reason: refusal.reason,
	});
};

/**
 * The tier of the request the router chose last, applied to its provider payload: pi
 * passes this event to the provider as its onPayload and sends the returned payload,
 * because a route's return value cannot carry a service tier. Only the routed request
 * itself is rewritten — the session must still be on that role, the payload's model
 * must be the model the router chose, and its API must take a tier — so a model picked
 * by hand keeps its payload (and the account add-on's tier) and an unrelated request
 * made between the route and the payload is left alone. A fast entry sets service_tier
 * to the priority tier; any other routed entry removes it, even one another add-on
 * already set, so the Chains file decides the tier of every routed request. Returning
 * undefined leaves the payload as it was.
 */
export const beforeProviderRequest = (
	event: BeforeProviderRequestEvent,
	ctx: ExtensionContext,
	lastRouted: LastRoutedHolder,
): JsonObject | undefined => {
	const routed = lastRouted.current;

	if (!routed || !TIER_APIS.has(routed.api)) {return undefined;}

	const selected = ctx.model;

	if (!selected || selected.provider !== "chain" || selected.id !== routed.role) {return undefined;}

	if (!isObject(event.payload) || event.payload.model !== routed.model) {return undefined;}

	const payload = { ...event.payload };

	if (routed.serviceTier !== undefined) {payload.service_tier = routed.serviceTier;}
	else {delete payload.service_tier;}

	return payload;
};

/**
 * Mark an account whose final error says it ran out, then ask pi for one more request so
 * the next seat or the next entry answers. When the final error is the route's own used-up
 * error, every entry was used up, so the handler only records the stop for the timed resume
 * its settle arms. A Token Harbor login is known by its models' base URL, and its refusal
 * wording is not documented: for it, a check-now ask of the usage reader decides whether an
 * allowance is spent, whatever the error said, and a check with room (or one that cannot be
 * read) leaves the
 * failure ordinary unless its wording is the observed does-not-exist refusal for that seat's
 * model, which marks the seat unavailable instead. The models are already registered; this handler only reads ctx, files
 * and, for a Token Harbor login, the usage reader, never pi.*. Its notice reaches a TUI
 * session as the display:true chat message below, so it stays off stderr there: in the
 * alternate screen a mid-session stderr write lands where the cursor is, over the input box,
 * until the next render wipes it. Other modes keep stderr, their only channel. The
 * file helpers take the session's mode for the same reason, so a broken shared file
 * or a failed write is also silent mid-session in the TUI.
 */
export const beforeSettle = async (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	holders: ChainsHolders,
	stops: PendingUsageStops,
): Promise<AgentBeforeSettleEventResult | undefined> => {
	if (event.outcome !== "error") {return undefined;}

	const model = ctx.model;

	if (!model || model.provider !== "chain") {return undefined;}

	const entries = holders[model.id]?.entries;

	if (!entries) {return undefined;}

	const last = [...event.context.contextMessages].reverse().find((message) => message.role === "assistant");

	if (!last || last.role !== "assistant" || last.stopReason !== "error" || !last.errorMessage) {return undefined;}

	// The route threw its used-up error because every entry was used up: no seat answered this
	// message, so there is no seat to mark or fall from. Record the stop for the settle, which
	// arms the resume timer unless the person aborted the run, and let the turn end here.
	if (isUsedUpStop(last.errorMessage, model.id)) {
		stops.set(sessionKeyOf(ctx), { role: model.id });

		return undefined;
	}

	const seat = seatRefOf(entries, last);

	if (!seat) {return undefined;}

	// Token Harbor's refusal wording is not documented, so the usage reader's check decides,
	// not the message: the check-now ask is made only here, after a failed request, never
	// for the footer or on a timer, and waits at most five seconds for the reader.
	if (baseUrlAt(ctx.modelRegistry, entries, seat).startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) {
		// Its two refusals share HTTP 402, so the code decides between them: a model outside
		// the plan marks nothing and is skipped, while any other refusal is settled by the check.
		if (tokenHarborErrorCode(last.errorMessage) === TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE) {
			return skipNotInPlanSeat(event, ctx, model.id, entries, seat, last.errorMessage);
		}

		const allowance = await tokenHarborAllowanceFromReader(accountAt(entries, seat));
		const limitKey = limitAt(ctx.modelRegistry, entries, seat);
		const spent = allowance !== undefined && (isFreeLimitKey(limitKey) ? allowance.freeExhausted : allowance.planExhausted);

		if (!spent) {
			// After the not-in-plan code check above and the reader's check here, a refusal in
			// the observed does-not-exist wording marks the seat unavailable instead of falling
			// as an ordinary failure. The not-in-plan and spent-allowance classifications keep
			// their precedence on a Token Harbor seat.
			return fallOrSkipUnavailableSeat(event, ctx, model.id, entries, seat, last.errorMessage);
		}

		// Through the one refusal description, as for every provider: the reader's reset
		// time counts only where it lies ahead, and a reset already past
		// (this Mac's clock ahead of Token Harbor's) falls through to the guess instead
		// of expiring the mark as written and hammering the login without end.
		const refusal = usageLimitDescription({ message: last.errorMessage, now: Date.now(), resetsAt: allowance?.resetAt });

		return markSeatUsedUp(ctx, model.id, entries, seat, refusal);
	}

	// This seat's own pending refusal, from its stream event or its response headers:
	// taken now, so no later request can use it. A workspace out of credits or at its
	// spending cap is a usage limit even when pi's reduced sentence does not say so; any
	// other refusal is one only when the error text says the login ran out.
	const pending = takePendingRefusal(sessionKeyOf(ctx), accountAt(entries, seat), entries[seat.entry].model);
	const namedCreditsOrCap = pending?.reason === "credits" || pending?.reason === "spending_cap";

	if (!isUsageLimit(last.errorMessage) && !namedCreditsOrCap) {return fallOrSkipUnavailableSeat(event, ctx, model.id, entries, seat, last.errorMessage);}

	const description = usageLimitDescription({
		message: last.errorMessage,
		now: Date.now(),
		resetsAt: pending?.resetsAt,
		windows: pending?.windows,
		rawReason: pending?.rawReason,
	});

	return markSeatUsedUp(ctx, model.id, entries, seat, description);
};
