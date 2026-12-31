/**
 * chains: one selectable pi model per role, each running on its Chain.
 *
 * This file only connects pi's events to the parts under lib/chain/: Chains and role
 * registration (lib/chain/chains.ts), seat choice and falling after a failure
 * (lib/chain/seat-choice.ts), early moves (lib/chain/early-moves.ts), resuming after a
 * reset (lib/chain/resuming.ts), usage readings, the shared marks file, usage limits
 * read from failures, the footer texts and the routing log. What stays here is the
 * wiring between them: recording a provider answer's readings and refusals through the
 * footer and readings parts, publishing both footer texts at a session's start and on a
 * model switch through the registration part, and calling the parts in order at a turn's
 * end, a settle, an input and a session's start, as described at each handler.
 */
import type {
	ExtensionAPI,
	ExtensionContext,
	AgentSettledEvent,
	InputEvent,
	InputEventResult,
	ModelSelectEvent,
	SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { abortOpenUsageChecks } from "../lib/chain/readings.js";
import {
	clearServingSeat,
	clearUsageStatus,
	publishModelStatus,
	publishUsageStatus,
	recordAnswer,
	recordStreamAnswer,
} from "../lib/chain/footer.js";
import { capturedOf, sessionIdOf, sessionKeyOf } from "../lib/chain/shared-file.js";
import { beforeProviderRequest, beforeSettle, dropSessionPendingRefusals, turnEnded } from "../lib/chain/seat-choice.js";
import {
	applyReaderReadingsFor,
	forgetSessionSummaries,
	loadLiveChains,
	onSessionBeforeCompact,
	onSessionBeforeTree,
	onSessionCompact,
	onSessionCompactFailed,
	onSessionTree,
	publishCurrentFooterStatuses,
	register,
	rememberSelectionBeforeSwitch,
	writeRegisteredModels,
} from "../lib/chain/chains.js";
import type { LiveChains } from "../lib/chain/chains.js";
import { afterPlannedMoveSettled, applyPlannedMark, beforeAgentStart, preparePlannedMove } from "../lib/chain/early-moves.js";
import type { PendingPlannedMoves } from "../lib/chain/early-moves.js";
import { armResumeForSettle, clearResumeForInput, clearResumeForModelSelect, clearResumeTimerFor, forgetResume, scheduleResumeTimer, usageStopRoleOf } from "../lib/chain/resuming.js";
import type { ResumeState } from "../lib/chain/resuming.js";

/**
 * At session start: write the folder's registered-model list, publish both footer
 * texts for the model now selected, and arm the timed resume again when this session
 * stopped for usage in an earlier life (lib/chain/resuming.ts works out when). A
 * fresh session has no such stop, so it arms nothing.
 */
const onSessionStart = async (
	_event: SessionStartEvent,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
	live: LiveChains,
	resumes: ResumeState,
): Promise<void> => {
	// Every extension has registered its models by session start, so this folder's
	// registered-model list is complete now, extension models included.
	writeRegisteredModels(ctx);
	// Both footer texts describe the seat the next request will go to from the start, before
	// any request; the model text says when it names the seat.
	await publishCurrentFooterStatuses(ctx, live, applyPlannedMark);

	const role = usageStopRoleOf(ctx, live);

	if (role) {scheduleResumeTimer(pi, resumes, live, ctx, role, "due now");}
};

/**
 * When a turn ends and the session has settled idle: arm the resume timer for a
 * recorded used-up stop unless the person aborted (lib/chain/resuming.ts), then
 * prepare a planned move this session owes (lib/chain/early-moves.ts) and give its
 * compaction card the turn the early-moves part waits for. A move already prepared
 * at the input event is left alone, so the add-on is asked only once per move.
 */
const onAgentSettled = async (
	event: AgentSettledEvent,
	ctx: ExtensionContext,
	live: LiveChains,
	pending: PendingPlannedMoves,
	pi: ExtensionAPI,
	resumes: ResumeState,
): Promise<void> => {
	armResumeForSettle(event, pi, resumes, live, ctx);

	// The usage reader's saved numbers apply before a move is prepared. An account whose
	// answers never reach the readings part (Muse Code, Antigravity) and a held login have
	// their due check started beside this ask — at session start and in the router too, so
	// a session with no screen saves its first check during its first answer rather than
	// starting one here for shutdown to stop. Neither waits for a check, and a check that
	// lands after this settle still applies its reading and redraws the footer.
	await applyReaderReadingsFor(ctx, live, applyPlannedMark);

	const prepared = await preparePlannedMove(pi, ctx, live, pending);

	await afterPlannedMoveSettled(prepared);
};

/**
 * When pi selects a new model — the /model command, model cycling, or a restore — the
 * footer texts follow the selection at once and a pending resume is cancelled unless
 * the model selected is still the Chain role it waits for (lib/chain/resuming.ts), pi
 * showing these commands as model_select, never as input, so input alone cannot cancel
 * for them. Selecting the model already selected raises no model_select, so the seat
 * held for it stays.
 */
const onModelSelect = async (
	event: ModelSelectEvent,
	ctx: ExtensionContext,
	resumes: ResumeState,
	live: LiveChains,
): Promise<void> => {
	// Remember what was selected before this switch, for a compaction announcement that
	// settles a different selection than the live one (lib/chain/chains.ts).
	rememberSelectionBeforeSwitch(ctx, event.previousModel);

	// The displays follow the selection at once: a hand-picked model, or another role.
	// The usage text switches to the new model's account before any request goes out on
	// it, and clears when the new model maps to no account; on a Chain role both texts
	// switch to its predicted next seat at once.
	await publishCurrentFooterStatuses(ctx, live, applyPlannedMark, event.model);
	clearResumeForModelSelect(resumes, ctx, event.model);
};

/**
 * At a new message from the person: cancel a pending resume timer when the person
 * typed it (interactive or RPC), apply the usage reader's saved numbers and republish
 * the usage status, then prepare a planned move this session owes and has not had prepared
 * (lib/chain/early-moves.ts). The move's note and routing line wait for the run to
 * start, in beforeAgentStart.
 */
const onInput = async (
	event: InputEvent,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
	live: LiveChains,
	pending: PendingPlannedMoves,
	resumes: ResumeState,
): Promise<InputEventResult | undefined> => {
	clearResumeForInput(event, resumes, ctx);

	const captured = capturedOf(ctx);

	// The usage reader's saved numbers may have moved since the last event: its planned
	// marks apply before this message's planned move is worked out. The ask reads the saved
	// answer only and never waits for a check.
	await applyReaderReadingsFor(ctx, live, applyPlannedMark);
	publishUsageStatus(captured.session ?? "");

	const prepared = await preparePlannedMove(pi, ctx, live, pending);

	return prepared ? { action: "continue" } : undefined;
};

export default function chains(pi: ExtensionAPI): void {
	const { live, errors } = loadLiveChains(pi);

	// The router's usage-reader ask applies planned marks through early moves; wiring it in
	// here keeps the registration part from importing early moves (which imports it).
	live.applyPlannedMark = applyPlannedMark;
	const holders = live.holders;
	const lastRouted = live.lastRouted;

	const pendingMoves: PendingPlannedMoves = new Map();
	const resumes: ResumeState = { timers: new Map(), stops: new Map() };

	for (const [role, holder] of Object.entries(holders)) {register(live, role, holder);}

	for (const error of errors) {console.error(error);}

	pi.on("session_start", (event, ctx) => onSessionStart(event, ctx, pi, live, resumes));
	pi.on("turn_end", (event, ctx) => {
		publishModelStatus(ctx);
		turnEnded(event, ctx, holders, () => clearResumeTimerFor(resumes, ctx));
	});
	// A summary that gets through proves its login works: the seat expected to serve it is
	// remembered before it is made and cleared when it lands, for a compaction and a branch
	// summary alike. A failed or cancelled compaction drops the remembered seat and clears
	// nothing, so its login stays marked until a request answers on it.
	pi.on("session_before_compact", (event, ctx) => onSessionBeforeCompact(event, ctx, holders));
	pi.on("session_compact", (event, ctx) => onSessionCompact(event, ctx));
	pi.on("session_compact_failed", (_event, ctx) => onSessionCompactFailed(ctx));
	pi.on("session_before_tree", (event, ctx) => onSessionBeforeTree(event, ctx, holders));
	pi.on("session_tree", (event, ctx) => onSessionTree(event, ctx));
	// A new turn drops every refusal this session still holds: one held at a turn's start
	// belongs to an earlier request (a hand-picked or aborted one no settle consumed),
	// and a later failure must be described by its own request alone.
	pi.on("turn_start", (_event, ctx) => dropSessionPendingRefusals(sessionKeyOf(ctx)));
	pi.on("agent_before_settle", (event, ctx) => beforeSettle(event, ctx, holders, resumes.stops));
	pi.on("after_provider_response", (event, ctx) => recordAnswer(ctx, lastRouted, event.headers, event.status, live.moveThresholds, Date.now(), applyPlannedMark));
	pi.on("provider_stream_event", (event, ctx) => recordStreamAnswer(event, ctx, live.moveThresholds, Date.now(), applyPlannedMark));
	pi.on("before_provider_request", (event, ctx) => beforeProviderRequest(event, ctx, lastRouted));
	pi.on("input", (event, ctx) => onInput(event, ctx, pi, live, pendingMoves, resumes));
	// The person typing a command pi never shows as input cancels a pending resume timer
	// too: a model switch (above), a shell command typed with !, and a thinking-level
	// change (the /think command, or cycling levels) all mean the pane is theirs again.
	pi.on("model_select", (event, ctx) => onModelSelect(event, ctx, resumes, live));
	pi.on("user_bash", (_event, ctx) => clearResumeTimerFor(resumes, ctx));
	pi.on("thinking_level_select", (event, ctx) => {
		clearResumeTimerFor(resumes, ctx);
		publishModelStatus(ctx, event.level);
	});
	pi.on("agent_settled", (event, ctx) => onAgentSettled(event, ctx, live, pendingMoves, pi, resumes));
	pi.on("before_agent_start", (event, ctx) => beforeAgentStart(event, ctx, live, pendingMoves));
	pi.on("session_shutdown", (_event, ctx) => {
		const sessionKey = sessionIdOf(ctx) ?? "";

		pendingMoves.delete(sessionKey);

		dropSessionPendingRefusals(sessionKey);

		clearServingSeat(sessionKey);
		forgetSessionSummaries(sessionKey);
		clearUsageStatus(sessionKey);
		forgetResume(resumes, sessionKey);
		// Stop the usage reader's open checks in this process: a print-mode run ends here, and a
		// check that outlived its session would hold the process open until its own limit (and
		// then apply its reading through a stale ctx). Stopped, its reading is dropped and the
		// run exits at once.
		abortOpenUsageChecks();
	});
}
