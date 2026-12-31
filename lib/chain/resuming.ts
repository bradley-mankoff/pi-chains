/**
 * Resuming after a reset: one timed resume per pane that stopped because every entry of
 * its Chain was used up.
 *
 * When a run ends that way — the route threw its used-up error and the turn then settled
 * without the person aborting it — that error message stays on the session's branch as its
 * last assistant message. This part starts one in-process timer, in that pane, for the
 * earliest reset time among the Chain's accounts: the time the provider's message gave, or
 * twenty minutes after the mark when it gave none. When the timer fires and the session is
 * idle, the timer sends a custom message through pi.sendMessage with triggerTurn whose
 * visible text is "Usage is back on <account>; carrying on", naming the account whose time
 * came. That turn's request goes to that account by the climb, and if it runs out again the
 * new mark sets the next timer. No request is sent while waiting. A run the person aborted
 * with Escape sets no timer. Anything the person types cancels a pending one: a typed
 * message or shell command, a model switch (the /model command and model cycling included,
 * which pi shows this extension as model_select, never as input) and a thinking-level
 * change each clear it — the extension's handlers call this part's clear for each. A turn
 * that answers on the pane clears it too, at turn_end: a custom-message turn such as a
 * Notice may start while the timer waits (after another pane cleared the marks, say) and
 * answer. Then the pane is no longer stopped for usage, so no stale timer is left waiting
 * to fire days later behind a weekly reset. And at fire time the timer sends nothing unless
 * the session is still stopped for usage — its branch's last assistant message is still
 * this role's used-up error, which also means its model is still chain/<role> — so a turn
 * this extension cannot cancel for, or a command it cannot observe, cannot leave an
 * unrequested resume turn behind it. The timer then ends quietly, with no resume_fired
 * line. The timer sends from its own callback, outside any session handler. The session
 * handlers only record the stop and arm the timer. The stop itself needs no record of its
 * own. It already is the branch's last assistant message. When a session starts again on
 * that branch — a resumed session, or /reload, which the Factory's install step does to
 * Manager panes — session_start reads that last message and, while the session's model is
 * still chain/<role>, arms the timer again from the shared file's marks. On that re-arm, a
 * Chain account with no mark counts as due now and wins over a marked account: at the stop
 * every account carried a mark, so a missing one means another pane answered on that account
 * and cleared it. A seat marked unavailable with no used-up mark is the exception: it never
 * carried a used-up mark to be cleared, so its missing mark says nothing about usage coming
 * back and never counts as due now. The resume fires at once naming that account instead
 * of waiting for a later reset or never resuming at all.
 *
 * One narrow gap is accepted, and nothing is persisted for it. A stop the person aborted at
 * the settle boundary, or cancelled by a shell command or a thinking-level change, still
 * leaves the used-up error as the branch's last assistant message. A later reload or resume
 * on that branch re-arms the timer even though the person stopped or cancelled it. The
 * timer is cleared on session_shutdown, so a print-mode run that stopped for usage still
 * exits at once.
 */
import { errorMessage } from "../files.mjs";
import type { ExtensionAPI, ExtensionContext, AgentSettledEvent, InputEvent } from "@earendil-works/pi-coding-agent";
import { refreshChainsIfChanged } from "./chains.js";
import type { LiveChains } from "./chains.js";
import {
	branchOf,
	hasModel,
	isExcludedSeat,
	isUsedUpStop,
	routingSeatOf,
} from "./seat-choice.js";
import type { PendingUsageStops } from "./seat-choice.js";
import { limitKeyOf } from "./usage-limits.js";
import { capturedOf, marksOf, readAccountsFile, sessionKeyOf, unavailableMarksOf } from "./shared-file.js";
import type { CapturedContext } from "./shared-file.js";
import { logRoutingEvent } from "./routing-log.js";
import type { RoutingSeat } from "./routing-log.js";
import { reportOnce } from "./reporting.js";

/** The longest delay one setTimeout accepts (about 24.8 days): a reset further out re-arms itself when this runs out. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * One pane's pending timed resume: its timer, the role and account whose reset time it waits
 * for, that time, the account's seat for the routing lines, and what the fire needs from the
 * settling session — its ctx, to ask whether it is idle when the timer fires, and the mode
 * and session id read while that ctx was live, for the routing line. The ctx is held only
 * until the timer fires or session shutdown clears it, and a use that finds it stale (the
 * session was replaced) drops the resume instead of throwing.
 */
type ResumeTimer = {
	timer: ReturnType<typeof setTimeout>;
	role: string;
	account: string;
	resetsAt: number;
	seat: RoutingSeat;
	ctx: ExtensionContext;
	captured: CapturedContext;
};

/** Pending resume timers, one per pane, by session id. */
type ResumeTimers = Map<string, ResumeTimer>;

/**
 * One extension's timed-resume state for every pane: the timers waiting to fire and the usage
 * stops waiting for their settle. The two travel together through the handlers that record a
 * stop, arm its timer and cancel it, so they are held as one value rather than passed as two.
 */
export type ResumeState = { timers: ResumeTimers; stops: PendingUsageStops };

/**
 * The role this session is stopped for usage on, when it is: its model is still that Chain
 * role and its branch's last assistant message is the route's used-up error for the role.
 * Anything answered after that error — a successful answer, an aborted one — means the
 * session is not stopped for usage now, and the role it names is none.
 */
export const usageStopRoleOf = (ctx: ExtensionContext, live: LiveChains): string | undefined => {
	const model = ctx.model;

	if (!model || model.provider !== "chain" || !live.holders[model.id]) {return undefined;}

	const branch = branchOf(ctx);

	if (!branch) {return undefined;}

	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "message" || entry.message.role !== "assistant") {continue;}

		// Only the branch's last assistant message can be the stop: anything answered after
		// it — including an aborted answer — means the session is not stopped for usage now.
		return entry.message.stopReason === "error" && isUsedUpStop(entry.message.errorMessage, model.id) ? model.id : undefined;
	}

	return undefined;
};

/** Clear one pane's pending resume timer, when it has one. */
export const clearResumeTimer = (timers: ResumeTimers, sessionKey: string): void => {
	const pending = timers.get(sessionKey);

	if (pending === undefined) {return;}

	clearTimeout(pending.timer);
	timers.delete(sessionKey);
};

/** Clear the pending resume timer of the session this context belongs to, when it has one. */
export const clearResumeTimerFor = (resumes: ResumeState, ctx: ExtensionContext): void => {
	clearResumeTimer(resumes.timers, sessionKeyOf(ctx));
};

/** Forget one session's pending resume state at session shutdown: its recorded stop and its timer, so a print-mode run that stopped for usage still exits at once. */
export const forgetResume = (resumes: ResumeState, sessionKey: string): void => {
	resumes.stops.delete(sessionKey);
	clearResumeTimer(resumes.timers, sessionKey);
};

/**
 * Cancel one session's pending resume timer for input from the person: anything the
 * person types — in the TUI, or as an RPC prompt — means the person has taken the
 * pane back, and their message starts its own run. Input from any other source
 * leaves the timer standing.
 */
export const clearResumeForInput = (event: InputEvent, resumes: ResumeState, ctx: ExtensionContext): void => {
	if (event.source === "interactive" || event.source === "rpc") {clearResumeTimerFor(resumes, ctx);}
};

/**
 * Cancel one session's pending resume timer for a model switch, unless the model
 * selected is still the Chain role the timer waits for: pi shows /model, model
 * cycling and a restore as model_select, never as input, so input alone cannot
 * cancel for them. Re-selecting the same Chain role keeps its timer; any other
 * model — a direct model picked with /model, a cycled-to model, another role —
 * means the person has taken the pane elsewhere, so the pending resume is
 * cancelled, as a typed message cancels it.
 */
export const clearResumeForModelSelect = (
	resumes: ResumeState,
	ctx: ExtensionContext,
	model: { provider: string; id: string },
): void => {
	const sessionKey = sessionKeyOf(ctx);
	const pending = resumes.timers.get(sessionKey);

	if (!pending) {return;}

	if (model.provider === "chain" && model.id === pending.role) {return;}

	clearResumeTimer(resumes.timers, sessionKey);
};

/**
 * Arm one pane's resume timer to fire at its reset time, replacing any timer it already had.
 * The timer alone does not hold the process open: a session that ends clears it on
 * session_shutdown, so a print-mode run exits at once either way. A reset further out than
 * one timer accepts re-arms itself when the first firing finds the time has not come yet.
 * Firing while the session is not idle, or through a stale ctx, sends nothing: the session
 * is running or gone, and a run of its own that runs out again arms the next timer. Firing
 * also sends nothing unless the session is still stopped for usage on this role: a turn
 * that answered after the stop — a Notice turn, say — or a switch off this Chain means
 * the resume would be work nobody asked for, so the timer ends quietly, no line written.
 */
const armResumeTimer = (pi: ExtensionAPI, live: LiveChains, timers: ResumeTimers, sessionKey: string, resume: Omit<ResumeTimer, "timer">): void => {
	const fire = (): void => {
		if (timers.get(sessionKey)?.resetsAt !== resume.resetsAt) {return;}

		if (Date.now() < resume.resetsAt) {
			armResumeTimer(pi, live, timers, sessionKey, resume);

			return;
		}

		timers.delete(sessionKey);

		let idle: boolean;

		try {
			idle = resume.ctx.isIdle();
		} catch {
			return;
		}

		if (!idle) {return;}

		// Still stopped for usage on this role means the branch's last assistant message is
		// still the used-up error and the model is still chain/<role>. Anything else — a
		// turn that answered after the stop, a command no handler here saw switching the
		// session off this Chain — gets no turn and no resume_fired line.
		let stoppedRole: string | undefined;

		try {
			stoppedRole = usageStopRoleOf(resume.ctx, live);
		} catch {
			return;
		}

		if (stoppedRole !== resume.role) {return;}

		logRoutingEvent({ event: "resume_fired", role: resume.role, mode: resume.captured.mode, session: resume.captured.session, from: null, to: resume.seat, resetsAt: resume.resetsAt });

		try {
			pi.sendMessage(
				{ customType: "chains", content: `Usage is back on ${resume.account}; carrying on`, display: true },
				{ triggerTurn: true },
			);
		} catch (error) {
			reportOnce(`chains: cannot send the timed resume for ${resume.account}: ${errorMessage(error)}`, resume.captured.mode);
		}
	};

	const timer = setTimeout(fire, Math.min(Math.max(resume.resetsAt - Date.now(), 0), MAX_TIMER_MS));

	timer.unref();
	timers.set(sessionKey, { ...resume, timer });
};

/**
 * Start the one resume timer for a session that stopped with every entry used up, for the
 * earliest reset time among its Chain's accounts, and write its resume_timer_set line. The
 * earliest account is the one the resume message names when the timer fires. At the settle
 * that follows the stop, no timer starts when no account of the Chain carries a mark:
 * nothing is known to come back. On the session_start re-derive instead, a Chain account
 * with no mark counts as due now and wins over a marked account's later reset time: at the
 * stop every account carried a mark, so a missing one means another pane answered on that
 * account and cleared it, and waiting for the remaining marks — or, when every mark was
 * cleared, for nothing at all — would leave the pane stopped while usage is back.
 * A seat the route cannot use is the exception: one marked unavailable, one outside
 * its Token Harbor plan, or one whose model this folder does not have. Such a seat
 * never counts as due now — for a marked seat its missing mark says nothing about usage
 * coming back, and a seat outside the plan or without its model can take no request
 * whatever its usage — and a used-up reset time that has already passed contributes
 * nothing from it either, because that time coming does not make the seat usable:
 * arming a timer for a past time would fire at once, re-stop on the same marks, and
 * fire again without end. An expired mark now stays in the shared file until a request
 * answers on its login (pi-chains-okq.28.5), so this guard is what keeps such a mark
 * from arming that loop; a plan refusal does not clear it either, because it is not
 * an answer. An unavailable mark carries no reset time and sets no timer of its own;
 * a used-up mark on another seat of the role still sets the timer at its reset time,
 * as at the settle, and so does a used-up mark with a reset time still ahead on such
 * a seat itself.
 */
export const scheduleResumeTimer = (
	pi: ExtensionAPI,
	resumes: ResumeState,
	live: LiveChains,
	ctx: ExtensionContext,
	role: string,
	missingMark: "due now" | "when marked",
): void => {
	refreshChainsIfChanged(live, ctx, role);

	const entries = live.holders[role]?.entries;

	if (!entries) {return;}

	const file = readAccountsFile(ctx.mode);
	const marks = marksOf(file);
	const unavailable = unavailableMarksOf(file);
	const now = Date.now();
	let earliest: { account: string; resetsAt: number; seat: RoutingSeat } | undefined;

	for (const [entry, item] of entries.entries()) {
		for (const [seat, seatAccount] of item.seats.entries()) {
			const account = limitKeyOf(ctx.modelRegistry, seatAccount, item.model);
			const at = { entry, seat };
			const unusableSeat = isExcludedSeat(unavailable, entries, at) || !hasModel(ctx.modelRegistry, entries, at);
			const markedReset = marks[account]?.resetsAt;
			let resetsAt: number | undefined;

			if (markedReset !== undefined) {
				if (!(unusableSeat && markedReset <= now)) {resetsAt = markedReset;}
			} else if (missingMark === "due now" && !unusableSeat) {
				resetsAt = now;
			}

			if (resetsAt !== undefined && (earliest === undefined || resetsAt < earliest.resetsAt)) {
				earliest = { account, resetsAt, seat: routingSeatOf(entries, at) };
			}
		}
	}

	if (earliest === undefined) {return;}

	const sessionKey = sessionKeyOf(ctx);
	const captured = capturedOf(ctx);

	clearResumeTimer(resumes.timers, sessionKey);
	armResumeTimer(pi, live, resumes.timers, sessionKey, { role, account: earliest.account, resetsAt: earliest.resetsAt, seat: earliest.seat, ctx, captured });
	logRoutingEvent({ event: "resume_timer_set", role, ...captured, from: null, to: earliest.seat, resetsAt: earliest.resetsAt });
};

/**
 * At a settle, arm the one resume timer for a run that ended because every entry was
 * used up: take the stop recorded at agent_before_settle and, unless the person
 * aborted the run, start the timer for its role. An aborted settle, or one no
 * used-up stop preceded, sets no timer. The recorded stop is consumed either way, so
 * a later settle cannot arm from it twice.
 */
export const armResumeForSettle = (
	event: AgentSettledEvent,
	pi: ExtensionAPI,
	resumes: ResumeState,
	live: LiveChains,
	ctx: ExtensionContext,
): void => {
	const sessionKey = sessionKeyOf(ctx);
	const pendingStop = resumes.stops.get(sessionKey);

	resumes.stops.delete(sessionKey);

	if (pendingStop && !event.aborted) {scheduleResumeTimer(pi, resumes, live, ctx, pendingStop.role, "when marked");}
};
