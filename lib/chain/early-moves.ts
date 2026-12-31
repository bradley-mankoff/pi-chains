/**
 * Early moves: leaving a login on purpose when its watched window is nearly spent (its
 * five-hour window for most logins, its week for a weekly-watched one), on a planned mark,
 * after pi-cached-compaction has been asked first.
 *
 * An account's move threshold is the percent its own entry under the Chains file's reserved
 * "accounts" key names, when it names one ("accounts": { "codex-a": 98 } lets that account
 * run to 98 percent). Otherwise it is its provider's default: 95 percent for an account whose
 * models use a Claude API — anthropic-messages, or claude-bridge through pi-claude-bridge —
 * the $100/month plan, 90 for one whose models use the Codex API, the $20 to $25/month and
 * business plans, 95 for OpenCode Go, the $10/month plan, and 98 for a login whose provider
 * part declares the weekly window the watched one. The thresholds themselves are
 * read with the Chains file in lib/chain/chains.ts and applied to readings in
 * lib/chain/readings.ts; this part sets and clears the planned mark a reading past its
 * threshold writes, in the shared marks file, with the reset time the reading gives. A later
 * reading below the threshold clears it; a mark whose reset time has passed is cleared by
 * the route when it first finds it expired (lib/chain/chains.ts). The unwatched window
 * never writes a planned mark: a weekly reading on a five-hour login and a five-hour
 * reading on a weekly login are footer numbers only, as a monthly one is. Every watched
 * reading comes through the usage
 * reader (lib/chain/readings.ts applies it and confirms answer readings from the reader's
 * saved answer); an old low reader reading clears nothing, and a reading at or above the
 * threshold holds until its window resets or a later good reading reads lower. Which
 * seat a planned move continues on, and how the router then treats the marked account, is
 * seat choice's (lib/chain/seat-choice.ts).
 *
 * Once the turn that answered on a planned account has ended and the session is idle
 * (agent_settled, with ctx.isIdle()), this part asks pi-cached-compaction alone whether the
 * conversation is compacted before the move, while the answering model's cache is still
 * warm. Pi awaits the settled handlers, so any compaction the add-on makes finishes before
 * the session goes idle for the person's next message, whose request then routes past the
 * planned account by the router's rules. A session that was already idle on the account when
 * another session's reading set the mark has no settled moment of its own, so its next
 * message asks the same way from the input event, waiting for the answer. The ask is an
 * event on pi's event bus, cached-compaction:before-model-change, carrying the session id
 * and the real models either side of the move as { provider, id } each — never the provider
 * named chain or a role's name — with a waitFor the listener calls once, before the emit
 * returns, with a promise of { compacted, reason? }. When waitFor was not called by the time
 * emit returns nobody is listening, so pi-chains compacts nothing itself and moves at once,
 * leaving compaction to pi at pi's own limit. Otherwise pi-chains waits for the answer at
 * most five minutes and moves whatever it is: a rejected promise, or an answer of another
 * shape, counts as not compacted, and with no readable session id nothing is announced and
 * the session just moves. When the five minutes run out pi-chains stops the compaction still
 * running with ctx.abort() before it goes on, because pi refuses a person's message while a
 * compaction runs. ctx.abort() only signals: pi counts the compaction as running until its
 * request has unwound, so after the abort pi-chains keeps waiting until the listener's
 * promise settles, at most ten seconds more, and then goes on. An answer that arrives after
 * the five minutes still counts as not compacted, and the limit's timer is cleared as soon
 * as an answer arrives so it never keeps a finished process open. Pi-chains reads none of
 * the add-on's settings, holds no size rule of its own, and starts no compaction or summary
 * request of its own: whether a conversation is worth compacting is pi-cached-compaction's
 * alone to decide. The run the person's message starts then leaves a note naming the
 * account, its watched-window reading and the seat or entry it continues on, saying whether the
 * conversation was compacted as the add-on answered, and writes one planned-move line to
 * the shared routing log.
 */
import { errorMessage, isObject } from "../files.mjs";
import type {
	ExtensionAPI,
	ExtensionContext,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
} from "@earendil-works/pi-coding-agent";
import {
	accountsPath,
	capturedOf,
	clearPlannedMark,
	marksOf,
	plannedMarksOf,
	plannedWindowLabelOf,
	readAccountsFile,
	readTurn,
	sessionIdOf,
	setPlannedMark,
	unavailableMarksOf,
} from "./shared-file.js";
import type { CapturedContext } from "./shared-file.js";
import { publishModelStatus } from "./footer.js";
import { refreshChainsIfChanged } from "./chains.js";
import type { LiveChains } from "./chains.js";
import {
	accountAt,
	branchOf,
	isPlannedBlocked,
	latestSuccessfulAnswerOf,
	limitAt,
	plannedDestination,
	routingSeatOf,
	seatRefOf,
	serviceTierOf,
	sessionSeatTurnOf,
} from "./seat-choice.js";
import { logRoutingEvent } from "./routing-log.js";
import type { RoutingEventDetails, RoutingSeat, ServiceTier } from "./routing-log.js";
import { reportOnce } from "./reporting.js";
import type { WatchedReading, ReadingAttribution } from "./readings.js";

/** The channel on pi's event bus a planned move announces itself on, asking pi-cached-compaction whether to compact first. */
const BEFORE_MODEL_CHANGE_CHANNEL = "cached-compaction:before-model-change";

/**
 * How long a planned move waits for pi-cached-compaction's answer before it stops the compaction
 * still running: five minutes. The longest of 240 logged summary requests on this Mac took 271
 * seconds.
 */
const PLANNED_MOVE_COMPACTION_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * How much longer a planned move waits, after stopping that compaction, for the listener's promise
 * to settle: ten seconds. ctx.abort() only signals, and pi refuses a person's message until the
 * compaction has unwound. The bound lets a listener that never settles still see the move happen.
 */
const PLANNED_MOVE_POST_ABORT_WAIT_MS = 10 * 1000;

/** A planned move to leave a note for and log once, when the run the person's message starts begins. */
export type PlannedMove = {
	role: string;
	from: RoutingSeat;
	to: RoutingSeat;
	resetsAt: number;
	utilization?: number;
	windowId?: string;
	serviceTier?: ServiceTier;
	compacted: boolean;
};

/** Planned moves waiting for their run to start, by session id, so two sessions never share a note. */
export type PendingPlannedMoves = Map<string, PlannedMove>;

/**
 * Apply one watched-window reading to the planned mark of the account it is attributed to, judged
 * against the reading's own threshold: at or above the threshold it writes the account's
 * planned mark, so every session's next request leaves the account; below it, it clears the
 * mark. Setting and clearing each write one routing line for `attribution.role`, with
 * `{ account: attribution.account, model: attribution.model }` as the line's `from` seat (and
 * its `to` seat when clearing). A failed write is reported once and never thrown into the
 * response being read.
 *
 * Recording the reading as the account's latest is each caller's work before it calls here:
 * `applyAnswerReadings` records an answer's five-hour reading in `fiveHourReadings` for
 * `attribution.account` — the account the router sent that request to, carried by the
 * attribution it passes — and the usage reader's readings are recorded the same way in
 * lib/chain/readings.ts, which hands this function the reading with the account's move
 * threshold substituted in. `recordProviderResponse` then has the caller republish that
 * session's footer status from the same account's readings. This function therefore only
 * writes or clears the planned mark and its routing line: it records no reading and
 * publishes no status.
 *
 * It reads nothing from a handler ctx: `captured` holds the mode and session id taken while
 * that ctx was live, because a usage-reader reading is applied when its background ask
 * settles, which may be after the session was disposed and its ctx went stale. The catch
 * reports through the same captured mode, so it cannot throw a second, stale-ctx error of
 * its own.
 */
export const applyPlannedMark = (reading: WatchedReading, attribution: ReadingAttribution, captured: CapturedContext): void => {
	const routingSeat: RoutingSeat = { account: attribution.account, model: attribution.model };

	try {
		if (reading.percent >= reading.threshold) {
			if (setPlannedMark(attribution.account, reading.resetsAt, reading.percent, captured.mode, reading.windowId)) {
				logRoutingEvent({ event: "planned_mark_set", role: attribution.role, mode: captured.mode, session: captured.session, from: routingSeat, to: null, resetsAt: reading.resetsAt, utilization: reading.percent, windowId: reading.windowId });
			}
		} else if (clearPlannedMark(attribution.account, captured.mode)) {
			logRoutingEvent({ event: "planned_mark_cleared", role: attribution.role, mode: captured.mode, session: captured.session, from: routingSeat, to: routingSeat, resetsAt: reading.resetsAt, utilization: reading.percent, windowId: reading.windowId });
		}
	} catch (error) {
		reportOnce(`chains: cannot update the planned mark on ${attribution.account} in ${accountsPath()}: ${errorMessage(error)}`, captured.mode);
	}
};

/**
 * The planned move this session owes on the person's next message, when the seat that
 * answered last is held back by a live planned mark (a used-up mark still standing
 * takes precedence, as isPlannedBlocked says) and another seat or entry may take the
 * request. The last successful answer on the branch names that seat, so a session idle
 * on the account when another session's reading set the mark is found the same way as
 * one whose own last turn set it. Undefined when the session has no such seat, or
 * nowhere else to go.
 */
const plannedMoveFor = (ctx: ExtensionContext, live: LiveChains): Omit<PlannedMove, "compacted"> | undefined => {
	const model = ctx.model;

	if (!model || model.provider !== "chain") {return undefined;}

	refreshChainsIfChanged(live, ctx, model.id);

	const entries = live.holders[model.id]?.entries;

	if (!entries) {return undefined;}

	const branch = branchOf(ctx);

	if (!branch) {return undefined;}

	// Only the latest successful answer names the seat: an older one on this Chain is not
	// where the session sits now.
	const answered = latestSuccessfulAnswerOf(branch);
	const seat = answered ? seatRefOf(entries, answered) : undefined;

	if (!seat) {return undefined;}

	const now = Date.now();
	const file = readAccountsFile(ctx.mode);
	const planned = plannedMarksOf(file);
	const account = limitAt(ctx.modelRegistry, entries, seat);
	const marks = marksOf(file);

	if (!isPlannedBlocked(planned, marks, account, now)) {return undefined;}

	const mark = planned[account];

	// The turn this session's next route would start from: the one it took, or the shared count
	// its route would take now, so the seat named here is the seat the request actually goes to.
	const turn = sessionSeatTurnOf(ctx, model.id) ?? readTurn(file.seatTurns) ?? 0;
	const destination = plannedDestination(ctx.modelRegistry, entries, seat, marks, planned, unavailableMarksOf(file), turn, now);

	if (!destination) {return undefined;}

	const destinationEntry = entries[destination.entry];
	const destinationModel = ctx.modelRegistry.find(accountAt(entries, destination), destinationEntry.model);

	const move: Omit<PlannedMove, "compacted"> = {
		role: model.id,
		from: routingSeatOf(entries, seat),
		to: routingSeatOf(entries, destination),
		resetsAt: mark.resetsAt,
		serviceTier: serviceTierOf(destinationEntry, destinationModel?.api),
	};

	if (mark.utilization !== undefined) {move.utilization = mark.utilization;}

	if (mark.windowId !== undefined) {move.windowId = mark.windowId;}

	return move;
};

/** Pi-cached-compaction's answer to a planned move announced before it: whether it compacted, and why not when it did not. */
type BeforeModelChangeResult = { compacted: boolean; reason?: string };

/** Whether a value has the answer shape a listener hands back through waitFor: a compacted flag, and a reason in words when there is one. */
const isBeforeModelChangeResult = (value: unknown): value is BeforeModelChangeResult => {
	if (!isObject(value)) {return false;}

	if (typeof value.compacted !== "boolean") {return false;}

	return value.reason === undefined || typeof value.reason === "string";
};

/** Stands for a wait that ran out before its promise settled. */
const TIMED_OUT = Symbol("timed out");

/**
 * Wait at most ms milliseconds for a promise: what it fulfilled with, undefined when it rejected,
 * or TIMED_OUT when it had not settled by then. The timer is cleared as soon as the wait ends, so
 * it never keeps a finished process open.
 */
const settledWithin = async <Value>(promise: Promise<Value>, ms: number): Promise<Value | typeof TIMED_OUT | undefined> => {
	let timer: ReturnType<typeof setTimeout> | undefined;

	const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
		timer = setTimeout(() => resolve(TIMED_OUT), ms);
	});

	try {
		return await Promise.race([promise, timedOut]);
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}
};

/**
 * Ask pi-cached-compaction whether to compact this conversation before a planned move: emit the
 * event on pi's event bus and wait for the answer, within the two limits above. True only when the
 * answer says it compacted before the first limit ran out; the move goes on whatever this returns.
 * This part's header describes the event and the limits. The caller has checked that
 * the session is idle with no queued message and has not already prepared this move.
 */
const askCachedCompactionBeforePlannedMove = async (
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	move: Omit<PlannedMove, "compacted">,
): Promise<boolean> => {
	const sessionId = sessionIdOf(ctx);

	if (!sessionId) {return false;}

	let waiting: Promise<BeforeModelChangeResult> | undefined;

	pi.events.emit(BEFORE_MODEL_CHANGE_CHANNEL, {
		sessionId,
		from: { provider: move.from.account, id: move.from.model },
		to: { provider: move.to.account, id: move.to.model },
		waitFor: (promise: Promise<BeforeModelChangeResult>) => {waiting = promise;},
	});

	if (!waiting) {return false;}

	const answer = await settledWithin(waiting, PLANNED_MOVE_COMPACTION_TIMEOUT_MS);

	if (answer !== TIMED_OUT) {return isBeforeModelChangeResult(answer) && answer.compacted;}

	try {
		ctx.abort();
	} catch {
		// Stopping the compaction is best effort at the limit: the move goes on either way.
	}

	// Whatever settles now arrived after the limit, so only the settling matters, not the answer.
	await settledWithin(waiting, PLANNED_MOVE_POST_ABORT_WAIT_MS);

	return false;
};

/**
 * Prepare a planned move an idle session owes on the person's next message: ask
 * pi-cached-compaction whether to compact on the account that answered last, then hold the move
 * for the note and routing line that run starts with. Undefined when this is not the moment to
 * prepare one — the session is not idle, a move is already prepared, or no seat or entry can take
 * the request.
 */
export const preparePlannedMove = async (
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	live: LiveChains,
	pending: PendingPlannedMoves,
): Promise<PlannedMove | undefined> => {
	if (!ctx.isIdle() || ctx.hasPendingMessages()) {return undefined;}

	const key = sessionIdOf(ctx) ?? "";

	if (pending.has(key)) {return undefined;}

	const move = plannedMoveFor(ctx, live);

	if (!move) {return undefined;}

	const compacted = await askCachedCompactionBeforePlannedMove(pi, ctx, move);
	const prepared: PlannedMove = { ...move, compacted };

	pending.set(key, prepared);

	return prepared;
};

/**
 * After a planned move prepared at the settle: when the add-on compacted for it, give
 * its post-compaction card's timer its turn while this ctx is still active. Returning
 * at once would let that timer fire against a stale ctx as print mode tears the
 * session down, crashing a process that had finished well.
 */
export const afterPlannedMoveSettled = async (prepared: PlannedMove | undefined): Promise<void> => {
	if (prepared?.compacted) {
		await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
	}
};

/**
 * When the run a new message starts begins, leave the planned move's note in the conversation
 * and write its one planned-move line to the shared routing log, naming the account, its watched-window
 * reading and the seat or entry the session continues on, marked as a notice and not a new task.
 * Runs the move was not prepared for — a custom-message run, or a session with no planned move —
 * are left alone.
 *
 * The pending move is worked out again here, not only trusted from when the last turn settled or
 * the input event prepared it: the person's next message may arrive hours later, after the account's
 * reset has passed or another session's reading has cleared the planned mark, after the destination
 * has used up its usage, or after the person has switched the session to a model outside the Chain.
 * In each of those cases there is no move to describe, so no note is left and no line is written;
 * the router has already kept the message on the seat it could take. When a move is still owed,
 * the note and line name the fresh destination, keeping only whether the session compacted.
 */
export const beforeAgentStart = (
	event: BeforeAgentStartEvent,
	ctx: ExtensionContext,
	live: LiveChains,
	pending: PendingPlannedMoves,
): BeforeAgentStartEventResult | undefined => {
	// Before the run's first request, the status still describes the serving seat record as it
	// stands, predicted or routed; the model text says when it names that seat.
	publishModelStatus(ctx);

	if (event.messageType !== "user") {return undefined;}

	const key = sessionIdOf(ctx) ?? "";
	const prepared = pending.get(key);

	if (!prepared) {return undefined;}

	pending.delete(key);

	const fresh = plannedMoveFor(ctx, live);

	if (!fresh) {return undefined;}

	const move: PlannedMove = { ...fresh, compacted: prepared.compacted };

	const windowLabel = plannedWindowLabelOf(move.windowId);
	const reading = move.utilization !== undefined ? ` has reached ${Math.round(move.utilization)}% of its ${windowLabel} window` : ` is past its ${windowLabel} move threshold`;

	const compacted = move.compacted
		? `The session compacted on ${move.from.account}/${move.from.model} and continues on ${move.to.account}/${move.to.model}.`
		: `The session continues on ${move.to.account}/${move.to.model} without compacting.`;

	const details: RoutingEventDetails = {
		event: "planned_move",
		role: move.role,
		...capturedOf(ctx),
		from: move.from,
		to: move.to,
		resetsAt: move.resetsAt,
		serviceTier: move.serviceTier,
	};

	if (move.utilization !== undefined) {details.utilization = move.utilization;}

	if (move.windowId !== undefined) {details.windowId = move.windowId;}

	logRoutingEvent(details);

	return {
		message: {
			customType: "chains",
			content: `chain/${move.role}: the account ${move.from.account}${reading} (resets at ${new Date(move.resetsAt).toISOString()}). ${compacted} This is a notice, not a new task: carry on with the work the user asked for.`,
			display: true,
		},
	};
};
