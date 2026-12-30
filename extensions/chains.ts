/**
 * chains: one selectable pi model per role, each running on its Chain.
 *
 * A Chain is the ordered list of models one role runs on, each with its thinking level
 * (GLOSSARY.md, fac-qpv.1). This extension reads the Chains file from PI_CHAINS_FILE when it
 * names an existing file, else from pi's agent folder, <agent dir>/chains.json, and registers
 * one virtual model per role under the "chain"
 * provider, such as chain/pm, chain/spec-review, chain/work and chain/scout. pi records the
 * virtual model as the session's selection and the physical model on every assistant
 * message, so a session shows which model actually answered.
 *
 * A project can override some of the Mac's roles without touching the Mac's Chains file. Beside
 * that file — after resolving links, so every pi folder linked to one Mac file shares the same
 * project files — a project's file at chains-projects/<owner>/<repo>.json (for a git origin that
 * names owner/repo) or chains-projects/<folder>.json (named by the main checkout's folder, when
 * the origin names no owner/repo) holds only the roles it overrides, in the Chains file's shape: such a
 * role replaces the Mac's role of the same name whole. An empty list removes the role for the
 * project. A role only the project names is added for it. A session finds its project from
 * its working folder's git origin, so a project's Manager, its Epic Managers' worktrees and its
 * Runs' clones all use the same file. A session outside any git repo uses the Mac's Chains alone.
 * Move-at percents stay Mac-only: a project's "accounts" key, if it has one, is ignored. Edits
 * to the project file are re-read at the session's next request, as edits to the Mac's file are.
 *
 * When a session starts in a pi folder, and again when a re-read of the Chains files registers
 * or unregisters a chain role, pi-chains writes that folder's registered-model list to
 * registered-models.json in the folder (pi's agent folder, as above): every model pi has
 * registered there whose provider has configured auth in that folder, by provider, model id
 * and the API it speaks, the chain roles themselves excluded, and no credential in it. A
 * model object can carry provider headers. Only those three fields are ever written.
 * pi-chains-config offers the models every given folder's list names, which is how a model an
 * extension registers at run time (such as pi-claude-bridge's)
 * becomes a choice there even though no models file names it, and stays one after the last role
 * naming it moves off it. A folder with no list yet — no session has started there since this
 * writing began — is read by pi-chains-config from its models files instead, offering only
 * the providers that folder can run (an account in its auth.json, or its own apiKey in its
 * models.json), as a list would. A failed write is
 * reported once and never stops the session.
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
 * model on a group of seats
 * (GLOSSARY.md, `Seat`), written with "seats": when a session's seat runs out it moves to
 * the same model on the next seat of the group, and only when every seat is used up does it
 * move down the Chain. A new session starts on the seat its turn names. The turns are
 * counted in the shared file, so sessions in different processes alternate, and the session
 * keeps its turn on its branch, so a retry or a fallback inside it takes no new turn.
 *
 * A seat whose model this pi folder does not have can take no request, whatever its account's
 * usage: the same choice passes it over as it passes a used-up seat, and nothing is marked used
 * up. One warning per read of the Chains file names the file, the role and the entry, so the
 * mistake is visible without stopping the session. When no entry of the role names a model the
 * folder has, the request fails with that message.
 *
 * When a request fails because the account has run out, this extension continues the session
 * from agent_before_settle, so the next request goes to the next
 * seat or the next entry of the Chain. When Codex refuses, pi hands this extension the raw
 * provider stream event before it reduces the refusal to one sentence, and over HTTP the
 * response headers carry the same windows and reason: the refusal is described once
 * (lib/chain/usage-limits.ts) from the most exact source it offers — its own reset time,
 * else the reset of a window it reports as full, else a time in the error text — and only
 * a refusal naming no time takes the twenty-minute guess, which every line about that
 * login then calls a guess. The refusal event's own login and model, never the last routed
 * seat, say which login it belongs to and which session's settle may use it. Once that
 * time has passed the login is tried again, even when the same refusal or a later reading
 * also left a planned mark whose window resets later: while the used-up mark still stands
 * in the file, the planned mark does not hold the login back, and the answer that clears
 * the used-up mark lets the planned move apply as before (pi-chains-okq.28.5). On pi's
 * normal Codex connection no HTTP response is reported at all: beside a successful
 * answer, a codex.rate_limits stream event carries the same windows, and they are read
 * through recordProviderResponse exactly as an HTTP answer's headers are
 * (lib/chain/readings.ts), so the footer shows a Codex login's usage and a nearly spent
 * five-hour window moves the next message early, with no usage-bar file.
 * When no entry is left, the request fails with a message naming each account and its reset
 * time. When a run ends that way — the route threw that used-up error and the turn then
 * settled without the person aborting it — that error message stays on the session's branch
 * as its last assistant message. The extension starts one in-process timer, in that
 * pane, for the earliest reset time among the
 * Chain's accounts: the time the provider's message gave, or twenty minutes after the mark
 * when it gave none. When the timer fires and the session is idle, the timer sends a custom
 * message through pi.sendMessage with triggerTurn whose visible text is "Usage is back on
 * <account>; carrying on", naming the account whose time came. That turn's request goes to
 * that account by the climb, and if it runs out again the new mark sets the next timer. No
 * request is sent while waiting. A run the person aborted with Escape sets no timer. Anything the person types cancels a pending one: a typed message or shell command, a
 * model switch (the /model command and model cycling included, which pi shows this
 * extension as model_select, never as input) and a thinking-level change each clear it.
 * A turn that answers on the pane clears it too, at turn_end: a custom-message turn such
 * as a Notice may start while the timer waits (after another pane cleared the marks, say)
 * and answer. Then the pane is no longer stopped for usage, so no stale timer is left
 * waiting to fire days later behind a weekly reset. And at fire time the timer sends
 * nothing unless the session is still stopped for usage — its branch's last assistant
 * message is still this role's used-up error, which also means its model is still
 * chain/<role> — so a turn this extension cannot cancel for, or a command it cannot
 * observe, cannot leave an unrequested resume turn behind it. The timer then ends quietly,
 * with no resume_fired line. The timer sends from its own callback,
 * outside any session handler; the router's serving announcement and a re-read's role
 * registration, both described below, are the other pi.* calls made outside one. The session
 * handlers only record the stop and arm the timer. The stop itself needs no
 * record of its own. It already is the branch's last assistant message. When a session
 * starts again on that branch — a resumed session, or /reload, which the Factory's install
 * step does to Manager panes — session_start reads that last message and, while the
 * session's model is still chain/<role>, arms the timer again from the shared file's
 * marks. On that re-arm, a Chain account with no mark counts as due now and wins over a
 * marked account: at the stop every account carried a mark, so a missing one means
 * another pane answered on that account and cleared it. A seat marked unavailable with
 * no used-up mark is the exception: it never carried a used-up mark to be cleared, so
 * its missing mark says nothing about usage coming back and never counts as due now.
 * The resume fires at once naming that account instead of waiting for a later reset or
 * never resuming at all.
 * One narrow gap is accepted, and nothing is persisted for it. A stop the person aborted
 * at the settle boundary, or cancelled by a shell command or a thinking-level change,
 * still leaves the used-up error as the branch's last assistant message. A later
 * reload or resume on that branch re-arms the timer even though the person stopped or
 * cancelled it. The timer is cleared on session_shutdown, so a print-mode run that
 * stopped for usage still exits at once.
 *
 * Beside the footer texts, pi-chains announces the serving seat on pi's event bus, on the
 * channel pi-chains:serving, at the moment the router sends a request to a seat and before
 * the answer arrives, so another extension can know which login is serving a session while
 * its answer is still being written. The announcement carries exactly five fields, all
 * text: sessionId (pi's id for the session), role (the Chain role as the Chains file writes
 * it), login (the seat's provider name as the Chains file writes it, such as claude-bridge),
 * model (the model's id with no provider in front of it) and thinking (the thinking level
 * of the Chain entry in use), read from the same serving-seat record the footer texts are
 * published from. It goes out when that record was empty or a prediction, or when the role,
 * login, model or thinking level differs from the seat it held: a session's first request,
 * the first after a reload or a session switch, a fall to another seat in the middle of a
 * turn, a climb back up the Chain and a return from a hand-picked model or another role
 * each announce once, and a turn that falls through several seats announces each one as its
 * request goes out, the last seat tried staying announced when every seat fails. A retry or
 * another request on the same seat announces nothing. The seat predicted for a pane that has
 * not sent a message yet is never announced, and neither is a hand-picked model nor a direct
 * request another extension makes for a role the session is not on. Terminal, print, JSON
 * and RPC sessions all announce, though the footer texts are published only in a terminal.
 * With no readable session id nothing is announced, and a listener that fails never stops
 * or changes a request.
 *
 * An account's
 * move threshold is the percent its own entry under the Chains file's reserved "accounts" key
 * names, when it names one ("accounts": { "codex-a": 98 } lets that account run to 98 percent). Otherwise
 * it is its provider's default: 95 percent for an account whose models use a Claude API —
 * anthropic-messages, or claude-bridge through pi-claude-bridge — the $100/month plan, 90 for one
 * whose models use the Codex API, the $20 to $25/month and business plans, and 95 for OpenCode Go,
 * the $10/month plan.
 *
 * The router treats an account with a planned mark as unable to
 * take a request while any other seat or entry of the Chain can — falling, the climb back and
 * staying on a new message from the person all skip it — but a request inside the running turn
 * (a continuation after a tool result, a retry, or a direct request) stays on the seat that
 * answered last even when that account carries a planned mark. The turn finishes on the account
 * that answered last. An account with nowhere else to go keeps working. A planned mark gets no
 * retry probe, and a used-up mark on the same account takes precedence over it while it
 * stands in the file — a live mark for its retry probe, and a mark whose time has passed
 * until a request answers on that account and clears it.
 *
 * Once that turn has ended and the session is idle (agent_settled, with ctx.isIdle()), pi-chains
 * asks pi-cached-compaction alone whether the conversation is compacted before the move, while
 * the answering model's cache is still warm. Pi awaits the settled handlers, so any compaction
 * the add-on makes finishes before the session goes idle for the person's next message, whose
 * request then routes past the planned account by the router's rules. A session that was already
 * idle on the account when another session's reading set the mark has no settled moment of its
 * own, so its next message asks the same way from the input event, waiting for the answer. The
 * ask is an event on pi's event bus, cached-compaction:before-model-change, carrying the session
 * id and the real models either side of the move as { provider, id } each — never the provider
 * named chain or a role's name — with a waitFor the listener calls once, before the emit returns,
 * with a promise of { compacted, reason? }. When waitFor was not called by the time emit returns
 * nobody is listening, so pi-chains compacts nothing itself and moves at once, leaving compaction
 * to pi at pi's own limit. Otherwise pi-chains waits for the answer at most five minutes and moves
 * whatever it is: a rejected promise, or an answer of another shape, counts as not compacted, and
 * with no readable session id nothing is announced and the session just moves. When the five
 * minutes run out pi-chains stops the compaction still running with ctx.abort() before it goes on,
 * because pi refuses a person's message while a compaction runs. ctx.abort() only signals: pi
 * counts the compaction as running until its request has unwound, so after the abort pi-chains
 * keeps waiting until the listener's promise settles, at most ten seconds more, and then goes on.
 * An answer that arrives after the five minutes still counts as not compacted, and the limit's
 * timer is cleared as soon as an answer arrives so it never keeps a finished process open.
 * Pi-chains reads none of the add-on's settings, holds no size rule of its own, and starts no
 * compaction or summary request of its own. The run the person's message starts then leaves a note
 * naming the account, its 5-hour reading and the seat or entry it continues on, saying whether the
 * conversation was compacted as the add-on answered, and writes one planned-move line to the shared
 * routing log.
 *
 * A conversation summary that gets through proves its login works, as an ordinary answer does,
 * so it clears the used-up and unavailable marks of the login and model that served it, each
 * clearing writing its usual routing line, and the person's next message goes through on that
 * login. For a summary pi makes itself — a compaction or a branch summary — that is the seat the
 * Chain chose for the summary request, remembered for this session when the router routes that
 * direct request, or the hand-picked model selected when pi announced the summary when no Chain
 * was involved, which pi sends its summary to itself. For one an extension makes, the request
 * goes outside the router to the physical model that answered last in the conversation being
 * summarized, as pi-cached-compaction sends its summary there, so that seat is remembered for
 * this session when pi announces the compaction or the tree navigation. Which maker a summary
 * had decides which of those seats is cleared, so a login that served nothing is never cleared
 * in its place. Which selection counts for a compaction and for a branch summary is stated
 * once, at SummaryCandidates below. A summary that fails or is cancelled
 * clears nothing, and a tree navigation with no summary entry clears nothing. The remembered seat is
 * keyed by session, so sessions sharing one process never clear each other's logins, and the
 * clearing works from the remembered login and model themselves, so switching model before or
 * during a summary —
 * to a hand-picked model, or to a role that does not list the seat that served it — never
 * leaves that login marked.
 *
 * A seat whose provider refuses its model with the exact wording model '<id>' does not exist or
 * you lack access, case-insensitively and naming that seat's own model where an id is present, is
 * no ordinary failure: this extension marks that one login and model unavailable in the shared
 * marks file (lib/chain/shared-file.ts), writes the provider's original refusal text only as the
 * reason on its routing-log line beside the mark, and continues the session on the next seat or
 * entry without the five-minute cooldown for that seat. If that mark cannot be written, the
 * failure is reported once and the refusal falls as an ordinary failure instead, with the
 * cooldown, so the continuation cannot reselect the refused seat. Every session on this Mac then
 * skips that seat when choosing where a request goes — at the first routing of a request, in the
 * fall after an error, on a planned move, on a climb back and in the footer's next-account
 * preview — while the same login's other models and the same model's other seats stay usable.
 * A planned move never lands on a marked seat and neither does the footer's preview name one, claim
 * or no claim: neither is the request that claims the probe, and a request carrying a planned move
 * does not claim one on the way to its destination. A role whose every seat is marked unavailable
 * stops with the same used-up stop the router throws when every entry is used up, naming each
 * marked seat, and an unavailable mark sets no resume timer of its own: the next request after
 * the probe interval may claim a probe, while a used-up mark in the same role keeps its
 * reset-time resume. The first time in a pi process that seat choice skips a marked
 * seat, claims its retry probe, or a refusal first marks the seat, one plain warning line
 * names the role, the unavailable login and model, that its provider refused it as
 * does-not-exist or lack-access, and the next seat or model taking over (or that every seat in the
 * role is unavailable, when none can take the request); the announced set lives only in that
 * process, so a repeat in the session adds no further warning line for that seat, even after a
 * successful probe clears the mark and a later refusal marks the seat again, and a fresh session
 * shows the line again. The warning wording is not one pi's retry rules retry.
 *
 * A request that fails for any other reason, such as a reset connection, an overloaded server or
 * a rate-limit warning, marks no account, because the account may still have usage. Instead this
 * extension skips that seat for FAILED_SEAT_COOLDOWN in this pi process. When an untried seat the
 * router would take for a new message (usage left, no planned block) remains in the turn, the
 * session continues on the next seat or entry, named in its notice. When no such seat remains,
 * the turn ends after that failed request with one line saying why each seat is unavailable, so a
 * Chain that fails or is held back everywhere ends instead of looping.
 *
 * Every role's model is registered when pi loads this extension, and the entries behind a
 * registered role live in a holder the router reads at each request: before routing, the
 * extension checks the Chains files' modification times and sizes against their last reads,
 * and when either changed it reads and validates the files again and replaces each registered
 * role's entries in its holder. An edit (a reordered Chain, a changed model, thinking level
 * or seat list) reaches every live pane at its next request, Run nodes included, with no
 * /reload. When a re-read changes the set of roles — from either file — it registers each added
 * role's model and unregisters each removed role's through pi's virtual-model registration,
 * which pi applies at once after start-up. A new role is usable within seconds. A removed role
 * leaves the model list. A session already on a removed role fails its next request with a
 * message naming the role. Registration after start-up can fail where Archon shares one loaded
 * extension between a Run's nodes and an earlier node's disposed session has invalidated pi's
 * runtime. A re-read updates every holder and the move thresholds first, and only then
 * registers or unregisters each role in its own try: a failure there is reported once naming
 * the role and saying /reload or a new session makes it usable, and never stops the rest of
 * the same save from taking effect. A role named with an empty list in the Mac's file registers
 * no model until entries appear. A role the edit empties leaves the same way as a removed one. A file
 * that fails validation keeps the last good entries for every role and is reported once per
 * change, as a malformed file is at load. A validated re-read that changed the role list
 * records that in its chains_reloaded routing line. The session handlers announce a planned
 * move on pi's event bus through the pi they were handed. The one pi.* call a re-read makes is the
 * (un)registration above, and the timed resume is sent by its timer callback, not by a handler.
 *
 * A broken file never stops a session: the extension reports it and the session keeps the
 * model it was going to use. A Mac with no file has no role to select until one is there.
 *
 * The file is a JSON object from a role to its Chain:
 *
 *   {
 *     "accounts": { "codex-a": 98, "claude-bridge": 97 },
 *     "pm": [
 *       { "model": "claude-bridge/claude-opus-5-5", "thinking": "medium" },
 *       { "model": "gpt-6.1-sol", "thinking": "high", "seats": ["codex-a", "codex-b"] }
 *     ]
 *   }
 *
 * "accounts" is reserved and is therefore never a role: it maps each account to the percent of its
 * 5-hour window at which sessions leave it on purpose, a number from 1 to 100, for accounts on
 * bigger plans that can run closer to their limit. An account it does not name keeps its provider's
 * default (Claude 95, Codex 90, OpenCode Go 95). An invalid value is reported like a malformed
 * role, that account gets its default, and no role is unregistered and no
 * session is stopped by it.
 *
 * An entry may also carry "fast": true or false, plain or seat-group alike, to choose the
 * service tier of the requests pi-chains routes to it. True sends a Codex request (one on
 * the openai-codex-responses or openai-responses API) at the priority tier, and any other
 * routed request to such a model carries no service_tier at all, even one another add-on
 * set. The Chains file decides the tier of every routed request. A model picked by hand
 * outside a role keeps its payload untouched. The tier is applied by rewriting the payload
 * in pi's before_provider_request event, because a route cannot carry one. It applies only to the
 * payload of the request the router chose last. A "fast" that is not true or false, or
 * true on an entry whose API has no tier, warns once per read of the Chains file, naming
 * the Chains file, the role and the entry's model and saying to remove fast from that
 * entry. Neither unregisters a role and both run at the normal tier. A routed request
 * sent at the priority tier names "serviceTier": "priority" on its routing line.
 *
 * An entry's model is "provider/model", the provider first, so a model id may itself contain
 * slashes. An entry with "seats" names the model alone, because every seat serves it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	ACCOUNTS_KEY,
	CODEX_API,
	TIER_APIS,
	isPercent,
	isPathSegment,
	mergeProjectChains,
	ownerRepoOfOrigin,
	parseStoredChains,
	projectChainsPath,
} from "../lib/chains-rules.mjs";
import { errorMessage, isObject, readJsonObject, writeFileInOneMove } from "../lib/files.mjs";
import type { ChainEntry, ParsedStoredChains, ThinkingLevel } from "../lib/chains-rules.mjs";
import type { JsonObject } from "../lib/files.mjs";
import {
	accountsPath,
	claimRetry,
	claimUnavailableRetry,
	clearExpiredPlannedMarks,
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
	readAccountsFile,
	readTurn,
	takeTurn,
	unavailableMarksOf,
} from "../lib/chain/shared-file.js";
import type { CapturedContext, Claim, Mark, Marks, PlannedMarks, UnavailableMarks } from "../lib/chain/shared-file.js";
import {
	TOKEN_HARBOR_BASE_URL_PREFIX,
	TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE,
	codexRefusalOf,
	fetchTokenHarborAllowance,
	isFreeLimitKey,
	isUnavailableRefusal,
	isUsageLimit,
	limitKeyOf,
	limitLabel,
	rawReasonOfHeaders,
	tokenHarborErrorCode,
	usageLimitDescription,
	usageLimitReasonOf,
} from "../lib/chain/usage-limits.js";
import type { ModelLookup, RefusalWindow, UsageLimitDescription, UsageLimitReason } from "../lib/chain/usage-limits.js";
import {
	abortPendingOpenCodeGoUsageFetches,
	applyUsageBarFile,
	codexRateLimitsHeadersOf,
	codexWindowsOf,
	handPickedAccountOf,
	recordProviderResponse,
} from "../lib/chain/readings.js";
import type { MoveThresholds } from "../lib/chain/readings.js";
import {
	MODEL_STATUS_KEY,
	USAGE_STATUS_KEY,
	clearServingSeat,
	clearUsageStatus,
	modelStatusText,
	publishUsageStatus,
	registerUsageStatusPublisher,
	replaceServingSeat,
	servingSeatOf,
} from "../lib/chain/footer.js";
import type { ServingSeat, UsageStatusPublisher } from "../lib/chain/footer.js";
import { logRoutingEvent } from "../lib/chain/routing-log.js";
import type { RoutingEventDetails, RoutingSeat, ServiceTier } from "../lib/chain/routing-log.js";
import { reportOnce, reportWarning } from "../lib/chain/reporting.js";
import type {
	AgentBeforeSettleEvent,
	AgentBeforeSettleEventResult,
	AgentSettledEvent,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeProviderRequestEvent,
	ExtensionAPI,
	ExtensionContext,
	InputEvent,
	InputEventResult,
	ModelSelectEvent,
	ModelRouteReason,
	ProviderStreamEvent,
	SessionBeforeCompactEvent,
	SessionBeforeTreeEvent,
	SessionCompactEvent,
	SessionStartEvent,
	SessionTreeEvent,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";

/**
 * One entry of a Chain (GLOSSARY.md): one model at one thinking level, reached through one or
 * more seats. A plain entry has one seat, its provider; a seat group has one account per seat.
 */
type Entry = ChainEntry;

type Chain = Array<Entry>;

type Chains = Record<string, Chain>;

/** Where one seat sits in a Chain: the entry, and the seat within it. */
type SeatRef = { entry: number; seat: number };

/**
 * One read of the Chains file: the Chains by role, each account's move threshold from "accounts",
 * the report for each malformed role or accounts entry, every role the file names, malformed
 * ones included, and the roles it names with an empty list — a role with no entries yet, which
 * registers no model and reports nothing — or the problem that kept the whole file from being
 * read as one JSON object.
 */
type ChainsRead =
	| { chains: Chains; emptyRoles: Array<string>; errors: Array<string>; moveThresholds: MoveThresholds; namedRoles: Array<string> }
	| { problem: string };

/** The current entries of one registered role. The router reads through this holder at each request, so a re-read Chains file replaces the entries in place and every live pane sees them at its next request. */
type ChainHolder = { entries: Chain };

/** Every registered role's holder, keyed by role. A re-read adds a holder for a role the edit added and drops one for a role it removed, registering and unregistering that role's model to match. */
type ChainsHolders = Record<string, ChainHolder>;

/** When the Chains file last changed, as its path, modification time and size name it. */
type ChainsFileStamp = { path: string; mtimeMs: number; size: number };

/**
 * One read of a project's Chains file: the roles it overrides beside the Mac's, the roles it
 * removes with an empty list, the roles whose own entry is malformed (so a re-read keeps their
 * holders instead of falling back to the Mac's entries), the report for each malformed role, and
 * every role the file names, removed ones included — or the problem that kept the whole file
 * from being read as one JSON object.
 */
type ProjectChainsRead =
	| { chains: Chains; errors: Array<string>; removals: Array<string>; malformedRoles: Array<string>; namedRoles: Array<string> }
	| { problem: string };

/**
 * One project's usable Chains: one read of its project file that a session can run on, beside
 * the path it was read from, so the file a role's entries came from travels with the Chains
 * themselves. A project file that cannot be read as one JSON object has no usable form here;
 * the problem is reported where the read happens (see normalisedProjectChains).
 */
type ProjectChains = {
	path: string;
	chains: Chains;
	errors: Array<string>;
	removals: Array<string>;
	malformedRoles: Array<string>;
	namedRoles: Array<string>;
};

/** The two Chains files a session reads: the Mac's file, and its project's usable Chains when it has one. */
type ChainsFiles = { macPath: string; project: ProjectChains | undefined };

/** Where a session's project is found from: its working folder, the project file that folder resolves to, and that file's stamp as last read. */
type ProjectLocation = { cwd: string; path: string | undefined; stamp: ChainsFileStamp | undefined };

/**
 * The live Chains: the holders a re-read replaces in place, each account's move threshold (mutated in
 * place, so the response handler holds the same object), the stamp of the Mac's Chains file as last
 * read, where the session's project is found from (its folder, its project file and that file's
 * stamp as last read, grouped as one location), and the
 * misplaced-"fast" warnings already shown for the files as last read, which a re-read clears,
 * and the file each role's current entries came from (the Mac's or its project's), so a warning
 * about an entry names the file holding that entry. It also holds the extension API and the last
 * routed request a re-read needs to register a role the edit added, because registration after
 * start-up is applied by pi at once.
 */
type LiveChains = {
	pi: ExtensionAPI;
	lastRouted: LastRoutedHolder;
	holders: ChainsHolders;
	sources: Record<string, string>;
	moveThresholds: MoveThresholds;
	stamp: ChainsFileStamp;
	project: ProjectLocation;
	fastWarnings: Set<string>;
	missingModelWarnings: Set<string>;
};

/** What a session keeps on its branch between requests: its turn at the seats, and the retry or probe it claimed. */
type RouterState = { turn?: number; claim?: Claim };

/** The request the router last sent: its role, account, model, the API and base URL its models use, and the tier it goes out at, if any. */
type RoutedRequest = { role: string; account: string; model: string; api: string; provider: string; baseUrl: string; serviceTier: ServiceTier | undefined };

/** The request the router last sent, kept where the response handler can attribute a reading to it. */
type LastRoutedHolder = { current: RoutedRequest | undefined };

/**
 * How long a seat that failed with an error other than a usage limit is skipped, in this pi process.
 * Five minutes: a dead endpoint, such as one a hotel network resets, is not retried before every
 * request, and a transient failure is retried soon after.
 */
const FAILED_SEAT_COOLDOWN = 5 * 60 * 1000;

/** Until when each seat that failed with a non-usage error is skipped, keyed by seatKey. */
const failedUntil = new Map<string, number>();

/**
 * What one request's refusal carried beyond its error text, held from the response or the
 * stream event that reported it until the settle that marks its login: the reset time the
 * refusal itself named, the windows it reported, and its raw reason name and reason.
 * Undefined fields name nothing. The event it came from is never kept.
 */
type PendingRefusal = {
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
const storeResponseRefusal = (session: string, provider: string, model: string, refusal: PendingRefusal): void => {
	pendingRefusals.set(pendingRefusalKey(session, provider, model), { refusal, eventMerged: false });
};

/**
 * Hold a stream refusal event's refusal for one seat of one session: merged into the
 * holding its own request's response opened, where the event names what the headers
 * did not (a reset time, windows, a reason name kept from the headers where the event
 * carries none of its own); replacing any other holding, which belongs to an earlier
 * request.
 */
const storeStreamRefusal = (session: string, provider: string, model: string, refusal: PendingRefusal): void => {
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

/**
 * One seat a conversation summary in flight may be served by, as plain values (role, login
 * and model). Which candidate serves a summary depends on who made it, which the successful
 * summary's event names: for one an extension made, it is the seat that answered last in
 * the conversation being summarized, where an extension sends its summary outside the
 * router; for one pi made, it is the seat the Chain chose for the summary's direct request,
 * or, when no Chain was involved, the hand-picked model selected when pi announced the
 * summary, which pi sends its summary to itself. The successful summary's handler clears
 * from the chosen candidate's values themselves, whatever model is selected by then, so
 * only that session's serving seat is cleared, and a failed or cancelled summary drops all
 * candidates without clearing anything.
 */
type SummarySeat = { role: string; login: string; model: string };

/**
 * The seats one summary in flight may be served by, by maker: answered last, hand-picked at
 * announcement, and routed by the Chain. Which maker a summary had is named by its successful
 * summary's event, and only the matching candidate is cleared, from its own login and model,
 * whatever is selected by then; a failed or cancelled summary drops all candidates.
 *
 * Which selection counts differs, because pi reads its summary model at different times. For
 * a compaction pi settles the model before it announces the compaction, so the role selected
 * at the announcement is the one a routed request is matched against (`announcedRole`), and
 * a hand-picked model selected then is the `selected` candidate. That selection is not always
 * the branch's last `model_change` entry: pi writes no entry for `--model` on a resumed
 * session, a tree move can leave the latest entry on the branch left behind, and pi never
 * repairs a physical-to-physical change. The live selection therefore stands in, unless a
 * switch during the announcement appended a `model_change` beyond the announcement event's
 * branch entries — then the selection before the first such switch is used, recorded from
 * that switch's `model_select` previousModel, with the event's last `model_change` entry as
 * a fallback when no switch was recorded. For a branch summary pi reads its model only after
 * the tree handlers have answered, so there the live selection at routing time is the one
 * matched, `announcedRole` stays unused, and the `selected` candidate is the hand-picked
 * model selected when pi-chains' handler runs. `announcement` names which pi announcement
 * is in flight.
 */
type SummaryCandidates = {
	answered?: SummarySeat;
	selected?: SummarySeat;
	routed?: SummarySeat;
	announcement?: "compaction" | "tree";
	announcedRole?: string;
};

const summarySeats = new Map<string, SummaryCandidates>();

/**
 * Per session, what was selected before each switch, keyed by how many `model_change`
 * entries the session's branch held just after that switch: pi appends the switch's entry
 * before it emits `model_select`, whose previousModel is the selection before it. A
 * compaction announcement compares its snapshot's count against the live branch's, so the
 * first switch during the announcement is the first recording past the snapshot's count.
 */
const selectionBeforeSwitch = new Map<string, Map<number, { provider: string; id: string }>>();

/** Drop one seat's held refusal for one session, leaving none behind for the next request. */
const dropPendingRefusal = (session: string, provider: string, model: string): void => {
	pendingRefusals.delete(pendingRefusalKey(session, provider, model));
};

/** Drop every held refusal of one session: at a new turn, and when the session ends. */
const dropSessionPendingRefusals = (session: string): void => {
	for (const key of pendingRefusals.keys()) {
		if (key.startsWith(`${session}\u0000`)) {pendingRefusals.delete(key);}
	}
};

/** Take one seat's pending refusal for one session, leaving none behind for the next request. */
const takePendingRefusal = (session: string, provider: string, model: string): PendingRefusal | undefined => {
	const held = pendingRefusals.get(pendingRefusalKey(session, provider, model));

	dropPendingRefusal(session, provider, model);

	return held?.refusal;
};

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

/** The longest delay one setTimeout accepts (about 24.8 days): a reset further out re-arms itself when this runs out. */
const MAX_TIMER_MS = 2_147_483_647;

/** The service tier Codex fast mode sends a request at, on either API that takes one. */
const PRIORITY_TIER: ServiceTier = "priority";

/** The tier an entry goes out at: the priority tier when it asks for fast mode on an API that takes one, and no tier otherwise. */
const serviceTierOf = (entry: Entry, api: string | undefined): ServiceTier | undefined =>
	entry.fast === true && api !== undefined && TIER_APIS.has(api) ? PRIORITY_TIER : undefined;

/** The channel on pi's event bus a planned move announces itself on, asking pi-cached-compaction whether to compact first. */
const BEFORE_MODEL_CHANGE_CHANNEL = "cached-compaction:before-model-change";

/** The channel on pi's event bus a routed request announces its serving seat on, for another extension that needs the login, model and thinking level a session's request goes to while its answer is still arriving. */
const SERVING_CHANNEL = "pi-chains:serving";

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

/**
 * How long one git command that finds a session's project may run before its answer is dropped
 * and the Mac's Chains stand alone. The command runs synchronously (spawnSync), so a slow git
 * blocks the caller for up to this long per call: finding a project makes up to three calls at
 * session load, and only again when the session's working folder changes.
 */
const GIT_COMMAND_TIMEOUT_MS = 5000;

/**
 * The Chains file: PI_CHAINS_FILE when it names an existing file, else pi's agent folder,
 * PI_CODING_AGENT_DIR when set and ~/.pi/agent otherwise. A PI_CHAINS_FILE that names no
 * file falls through to the agent folder, so a pane before its first copy still runs on the
 * Mac-wide Chains; any other problem with the PI_CHAINS_FILE file is reported with that
 * path and registers nothing from the agent folder.
 */
const chainsPath = (): string => {
	const overridePath = process.env.PI_CHAINS_FILE;

	if (overridePath && existsSync(overridePath)) {return overridePath;}

	return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "chains.json");
};

/** What one git command in a working folder printed, trimmed, or undefined when git is unavailable, the folder is in no repo, or the command failed. */
const gitText = (cwd: string, args: Array<string>): string | undefined => {
	try {
		const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: GIT_COMMAND_TIMEOUT_MS });

		if (result.status !== 0) {return undefined;}

		const text = result.stdout.trim();

		return text.length > 0 ? text : undefined;
	} catch {
		return undefined;
	}
};

/**
 * The project file for the project a working folder belongs to, beside the Mac's Chains file:
 * chains-projects/<owner>/<repo>.json when the repo's git origin names owner/repo, else
 * chains-projects/<folder>.json named by the main checkout's folder — a linked worktree's common
 * folder, never the worktree's own — so a project's Manager, its Epic Managers' worktrees and its
 * Runs' clones all find the same file. Undefined outside any git repo, where the Mac's Chains stand alone.
 */
const findProjectChainsPath = (cwd: string): string | undefined => {
	const top = gitText(cwd, ["rev-parse", "--show-toplevel"]);

	if (top === undefined) {return undefined;}

	const origin = gitText(cwd, ["remote", "get-url", "origin"]);
	const ownerRepo = origin !== undefined ? ownerRepoOfOrigin(origin) : undefined;

	if (ownerRepo !== undefined) {return projectChainsPath(chainsPath(), [ownerRepo.owner, ownerRepo.repo]);}

	const common = gitText(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const folder = common !== undefined && basename(common) === ".git" ? basename(dirname(common)) : basename(top);

	if (!isPathSegment(folder)) {return undefined;}

	return projectChainsPath(chainsPath(), [folder]);
};

/**
 * Where a physical model sits in a Chain, if it sits in one: the account that answered names its
 * seat.
 */
const seatRefOf = (entries: Chain, answered: { provider: string; model: string }): SeatRef | undefined => {
	for (const [entry, item] of entries.entries()) {
		const seat = item.seats.indexOf(answered.provider);

		if (seat >= 0 && item.model === answered.model) {return { entry, seat };}
	}

	return undefined;
};

/** The account a seat is reached through: each seat names one account. */
const accountAt = (entries: Chain, at: SeatRef): string => entries[at.entry].seats[at.seat];

/**
 * Whether this pi folder has the seat's model: its provider is installed and offers that model id.
 * A seat without its model can take no request, whatever its account's usage.
 */
const hasModel = (registry: ModelLookup, entries: Chain, at: SeatRef): boolean =>
	Boolean(registry.find(accountAt(entries, at), entries[at.entry].model));

/** The usage-limit key of one seat: its account's name, or the account's free-model key for a free model. */
const limitAt = (registry: ModelLookup, entries: Chain, at: SeatRef): string =>
	limitKeyOf(registry, accountAt(entries, at), entries[at.entry].model);

/** The base URL of one seat's model, the way its login's kind is known: OpenCode Go, Token Harbor or another. */
const baseUrlAt = (registry: ModelLookup, entries: Chain, at: SeatRef): string =>
	registry.find(accountAt(entries, at), entries[at.entry].model)?.baseUrl ?? "";

/** The reports a shared parse produced, each prefixed with the file it came from: its problems first, then its warnings. */
const reportsWithPath = (path: string, parsed: ParsedStoredChains): Array<string> => [
	...parsed.problems.map((problem) => `chains: ${path} ${problem}`),
	...parsed.warnings.map((warning) => `chains: ${path} ${warning}`),
];

/**
 * Read the Mac's Chains file: its Chains, its empty roles and its move thresholds, beside the
 * report for each malformed role, accounts entry or misplaced "fast". The roles themselves are
 * parsed by parseStoredChains in the shared module (lib/chains-rules.mjs), which both this
 * extension and the settings program read them by, so a value means the same thing in both. What
 * this read adds is the Mac's own reserve: "accounts" is never a role there either, its bad
 * entries are reported like a malformed role's and that account keeps its provider's default,
 * and every role still registers.
 */
const readChains = (path: string): ChainsRead => {
	const read = readJsonObject(path);

	if ("problem" in read) {return { problem: read.problem };}

	const parsed = parseStoredChains(read.file, false);
	const moveThresholds: MoveThresholds = {};
	const errors: Array<string> = [];

	if (ACCOUNTS_KEY in read.file) {
		const accounts = read.file[ACCOUNTS_KEY];

		if (!isObject(accounts)) {
			errors.push(`chains: ${path} "accounts" is not an object mapping each login to its move threshold in percent, a number from 1 to 100`);
		} else {
			for (const [account, threshold] of Object.entries(accounts)) {
				if (!isPercent(threshold)) {
					errors.push(`chains: ${path} "accounts" gives "${account}" the threshold ${JSON.stringify(threshold)}; a move threshold is a number from 1 to 100`);
					continue;
				}

				moveThresholds[account] = threshold;
			}
		}
	}

	errors.push(...reportsWithPath(path, parsed));

	return { chains: parsed.chains, emptyRoles: parsed.emptyRoles, errors, moveThresholds, namedRoles: parsed.namedRoles };
};

/**
 * Read a project's Chains file by the same shared parsing, in project scope: a role with a
 * non-empty list replaces the Mac's role of the same name whole, an empty list removes that role
 * for the project, and a malformed role is reported beside the others, which stand. Move-at
 * percents stay Mac-only, so a project's reserved "accounts" key is ignored whole, as the
 * shared parsing skips it.
 */
const readProjectChains = (path: string): ProjectChainsRead => {
	const read = readJsonObject(path);

	if ("problem" in read) {return { problem: read.problem };}

	const parsed = parseStoredChains(read.file, true);
	const errors = reportsWithPath(path, parsed);

	return { chains: parsed.chains, errors, removals: parsed.removals, malformedRoles: parsed.malformedRoles, namedRoles: parsed.namedRoles };
};

/**
 * One project file normalised at its read, in exactly one of three shapes a caller branches
 * on once: a usable project, carrying the reports its read produced on its own `errors` (its
 * malformed roles and warnings); an unreadable file, naming the problem that kept it from
 * being read as one JSON object; or no project file at all. Nothing is inferred from an absent
 * project or a reports list: an unreadable file says so in its `kind`, as its problem says why.
 */
type NormalisedProjectChains =
	| { kind: "usable"; project: ProjectChains }
	| { kind: "unreadable"; problem: string }
	| { kind: "none" };

/**
 * One project file read once into its usable form, or unreadable when it cannot be read as one
 * JSON object, or none when the session has no project file.
 */
const normalisedProjectChains = (path: string | undefined): NormalisedProjectChains => {
	if (path === undefined) {return { kind: "none" };}

	const read = readProjectChains(path);

	if ("problem" in read) {return { kind: "unreadable", problem: read.problem };}

	return { kind: "usable", project: { path, ...read } };
};

/** The file a role's effective entries came from: its project's file when the project overrides that role with a valid Chain, else the Mac's. */
const sourceOfRole = (role: string, files: ChainsFiles): string =>
	files.project !== undefined && role in files.project.chains ? files.project.path : files.macPath;

/** The "provider/model" a seat sends requests to, the key a failed seat is recorded under. */
const seatKey = (entries: Chain, at: SeatRef): string => `${accountAt(entries, at)}/${entries[at.entry].model}`;

/** The seat a SeatRef names, in the words a routing line uses: its account and its model. */
const routingSeatOf = (entries: Chain, at: SeatRef): RoutingSeat => ({ account: accountAt(entries, at), model: entries[at.entry].model });

/**
 * How to publish one session's usage status from a live ctx, captured while the ctx is live
 * and publishing only in TUI mode: a session with no interface publishes no status, and a
 * caller through a stale ctx sees publishUsageStatus swallow the stale-ctx error.
 */
const usageStatusPublisherOf = (ctx: ExtensionContext, captured: CapturedContext): UsageStatusPublisher => (text) => {
	if (captured.mode !== "tui") {return;}

	ctx.ui.setStatus(USAGE_STATUS_KEY, text);
};

/** Whether a seat is cooling after a failure with a non-usage error, until its cooldown ends. */
const isCoolingSeat = (entries: Chain, at: SeatRef, now: number): boolean => (failedUntil.get(seatKey(entries, at)) ?? 0) > now;

/** Whether a seat is skipped because its model is not in its Token Harbor login's plan, until the Chains file changes or pi restarts. Unlike a cooling seat, it is never taken as a last resort. */
const isNotInPlanSeat = (entries: Chain, at: SeatRef): boolean => notInPlanSeats.has(seatKey(entries, at));

/** Whether a seat carries a durable unavailable mark in the shared file, keyed by login and model as the cooldown and the not-in-plan record are. Unlike a cooling seat, it is not taken as a last resort. */
const isUnavailableSeat = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef): boolean =>
	unavailable[seatKey(entries, at)] !== undefined;

/** Whether a seat is excluded from routing altogether: its model is not in its Token Harbor login's plan, or it carries an unavailable mark. Unlike a cooling or used-up seat, an excluded seat is not taken as a last resort. unavailableReason still tells the two apart for the line that names why. A marked seat due its probe is still excluded here: this is the question the planned move and the footer's preview ask, and neither may take a marked seat, because neither is the request that claims the probe. The router and the fall after an error ask isUnavailableDue instead, and take the seat only to claim it. */
const isExcludedSeat = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef): boolean =>
	isNotInPlanSeat(entries, at) || isUnavailableSeat(unavailable, entries, at);

/** Whether a marked seat is due a probe: it was last tried at least RETRY_AFTER ago, as a used-up account is due its retry, or its mark carries no readable try time and so counts as tried long ago. Only the request that claims the probe may take such a seat. */
const isUnavailableDue = (unavailable: UnavailableMarks, entries: Chain, at: SeatRef, now: number): boolean => {
	const mark = unavailable[seatKey(entries, at)];

	return mark !== undefined && isTriedLongAgo(mark.triedAt, now);
};

/** Whether an account is held back by a live planned mark: skipped while another seat may take the request, unless a used-up mark still stands for it in the file — a live mark, so its retry probe is not held back, or a mark whose time has passed, so the login gets its try at the time its refusal gave and the planned mark that outlasts that time does not hold it back. The answer clears the mark, and the planned mark then applies as before (pi-chains-okq.28.5). This is the one place that rule lives. */
const isPlannedBlocked = (planned: PlannedMarks, marks: Marks, account: string, now: number): boolean =>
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
type SeatChosen = { chosen: SeatRef | undefined; climbFrom: SeatRef | undefined; passedOver: Array<SeatRef> };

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

/** The session a log line names, when the context names one. */
const sessionIdOf = (ctx: ExtensionContext): string | null => {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return null;
	}
};

/** The model a handler's ctx names, or undefined when none is selected or the ctx has gone stale. */
const selectedModelOf = (ctx: ExtensionContext): ExtensionContext["model"] => {
	try {
		return ctx.model;
	} catch {
		return undefined;
	}
};

/**
 * The mode a handler's ctx names, read while it is live: once pi has disposed the session the
 * same access throws its stale-ctx error, so anything that runs after that (a late usage
 * reading) must hold this plain value instead of the ctx.
 */
const modeOf = (ctx: ExtensionContext): ExtensionContext["mode"] | undefined => {
	try {
		return ctx.mode;
	} catch {
		return undefined;
	}
};

/** The mode and session id a handler's ctx names, read while it is live, as plain values that stay readable after the ctx goes stale. */
const capturedOf = (ctx: ExtensionContext): CapturedContext => ({ mode: modeOf(ctx), session: sessionIdOf(ctx) });

/**
 * An account's key lookup, started now while its ctx is live and returned as a promise that
 * rejects rather than throws: a caller that may run after the session is disposed awaits this
 * promise and never touches the ctx again.
 */
const apiKeyLookupOf = (ctx: ExtensionContext, account: string): Promise<string | undefined> => {
	try {
		return ctx.modelRegistry.getApiKeyForProvider(account);
	} catch (error) {
		return Promise.reject(error instanceof Error ? error : new Error(String(error)));
	}
};

/** Whether two file stamps name the same unchanged file, a missing project file counting as no stamp. */
const stampsEqual = (a: ChainsFileStamp | undefined, b: ChainsFileStamp | undefined): boolean =>
	a?.path === b?.path && a?.mtimeMs === b?.mtimeMs && a?.size === b?.size;

/** The Chains file's stamp: its path, modification time and size, with -1 for the time and size when the file is not there. */
const stampOfChainsFile = (path: string): ChainsFileStamp => {
	try {
		const stats = statSync(path);

		return { path, mtimeMs: stats.mtimeMs, size: stats.size };
	} catch {
		return { path, mtimeMs: -1, size: -1 };
	}
};

/**
 * Re-read the Chains files when either changed since the last read, and replace each registered
 * role's entries in its holder with the effective entries: the Mac's Chains with the project's
 * overrides in their place. Called at each route (and before a planned move is worked out, which
 * runs just before the route it prepares for). When the re-read changes the set of roles — a role
 * added, removed, or emptied in the Mac's file, from either file — each added role is registered
 * and each removed role unregistered through pi's virtual-model registration, which pi applies
 * at once after start-up, so the change reaches running sessions with no /reload; the
 * chains_reloaded line records it in its reason. The holders (an added role's included) and
 * the move thresholds are replaced before any registration is attempted, and each registration
 * or unregistration runs in its own try: registration can fail after start-up because Archon
 * shares one loaded extension between the nodes of a Run, and disposing an earlier node's
 * session invalidates pi's runtime (AgentSession.dispose calls _extensionRunner.invalidate,
 * after which assertActive throws on every pi.* call), so one role's failure is reported once
 * naming the role and saying /reload or a new session makes it usable, while the rest of the
 * same save — edited entries, new thresholds, other roles' registrations and removals — still
 * takes effect. A file that fails validation as a whole keeps
 * the last good entries for every role; a role whose own entry is malformed likewise keeps its
 * holder, while the valid roles still replace theirs. Each outcome is reported once per change,
 * not once per request: the stamps are taken before the read, so later requests see no change
 * until a file changes again. A validated re-read writes one chains_reloaded line. A failure to
 * re-read at all never stops the request. The project is found from the session's working
 * folder, recomputed only when that folder changes.
 */
const refreshChainsIfChanged = (live: LiveChains, ctx: ExtensionContext, role: string): void => {
	const captured = capturedOf(ctx);
	const path = chainsPath();

	if (ctx.cwd !== live.project.cwd) {
		live.project = { cwd: ctx.cwd, path: findProjectChainsPath(ctx.cwd), stamp: undefined };
	}

	const projectPath = live.project.path;
	const stamp = stampOfChainsFile(path);
	const projectStamp = projectPath === undefined ? undefined : stampOfChainsFile(projectPath);

	if (stampsEqual(stamp, live.stamp) && stampsEqual(projectStamp, live.project.stamp)) {return;}

	live.stamp = stamp;
	live.project = { ...live.project, stamp: projectStamp };

	// A changed Chains file may have fixed the model or the seat list, so every not-in-plan
	// seat is eligible again. The line already shown for one is not repeated (notInPlanAnnounced).
	notInPlanSeats.clear();

	// Once per change, the way a malformed file is reported at load.

	try {
		const read = readChains(path);

		if ("problem" in read) {
			reportWarning(`chains: ${read.problem}`, ctx);

			return;
		}

		const normalisedProject = normalisedProjectChains(projectPath);

		if (normalisedProject.kind === "unreadable") {
			reportWarning(`chains: ${normalisedProject.problem}`, ctx);

			return;
		}

		const project = normalisedProject.kind === "usable" ? normalisedProject.project : undefined;
		const files: ChainsFiles = { macPath: path, project };
		const effective = mergeProjectChains(read, project);

		// A misplaced "fast" on an API with no tier warns once per read, at the entry's first
		// route after the read, so a re-read clears the warnings already shown: a mistake still
		// in the file warns again on the next route, and one the edit removed stays silent. A
		// non-boolean "fast" needs no clearing here, because it travels through read.errors and
		// is reported with every re-read.
		live.fastWarnings.clear();
		live.missingModelWarnings.clear();

		// Added comes from the valid Chains, so a malformed new role is reported as malformed and
		// nothing else; removed comes from every role the effective files name, so a role still
		// named there, malformed or not, keeps its last good entries — except a role the files
		// now name with an empty list, which has no entries any more and leaves like a removed one.
		const added = Object.keys(effective.chains).filter((name) => !(name in live.holders));
		const removed = Object.keys(live.holders).filter((name) => !effective.effectiveRoles.includes(name) || effective.emptyRoles.includes(name));

		// Every holder and the move thresholds first, registrations second: an added role is
		// given its holder here, and only the registrations below can fail, so a failure cannot
		// leave holders after the added role on their old entries, keep the old thresholds, or
		// keep a removed role routing — the stamps above have already advanced, and no later
		// request would re-read this save.
		for (const [name, entries] of Object.entries(effective.chains)) {
			const holder = live.holders[name];

			live.sources[name] = sourceOfRole(name, files);

			if (holder) {
				holder.entries = entries;
			} else {
				live.holders[name] = { entries };
			}
		}

		for (const account of Object.keys(live.moveThresholds)) {delete live.moveThresholds[account];}

		Object.assign(live.moveThresholds, read.moveThresholds);

		for (const error of read.errors) {reportWarning(error, ctx);}

		if (normalisedProject.kind === "usable") {
			for (const error of normalisedProject.project.errors) {reportWarning(error, ctx);}
		}

		// Each added role is registered now, through pi's virtual-model registration, which pi
		// applies at once after start-up: the model appears in this session's list and routes
		// through the holder created above, with no /reload. Registration can fail here even
		// though it succeeded at load: Archon shares one loaded extension between the nodes of
		// a Run, and disposing an earlier node's session invalidates pi's runtime
		// (AgentSession.dispose calls _extensionRunner.invalidate, after which pi's assertActive
		// throws on every pi.* call), so a later node's re-read throws on registration. Each
		// role therefore registers in its own try, and a failure is reported once naming the
		// role; its holder above stands ready for the /reload or new session that registers it
		// for real, and no other role's registration waits on it.
		const reportRegistrationFailure = (verb: string, name: string, error: unknown, remedy: string): void => {
			reportWarning(
				`chains: cannot ${verb} role "${name}" (${errorMessage(error)}); run /reload or start a new session ${remedy}`,
				ctx,
			);
		};

		for (const name of added) {
			try {
				register(live, name, live.holders[name]);
			} catch (error) {
				reportRegistrationFailure("register", name, error, `to make role "${name}" usable`);
			}
		}

		// A role the edit removed leaves routing at once: its holder goes first, so no route
		// reads its last good entries again even when unregistration then fails, and its model
		// is unregistered in its own try, for the same stale-runtime reason as above. A session
		// already on it fails its next request naming the role (the router throws when its own
		// role was removed in this re-read; pi's dispatch names the unregistered model after it).
		for (const name of removed) {
			delete live.holders[name];
			delete live.sources[name];

			try {
				live.pi.unregisterVirtualModel("chain", name);
			} catch (error) {
				reportRegistrationFailure("unregister", name, error, `so role "${name}" leaves the model list`);
			}
		}

		const changes = [
			...added.map((name) => `adds role "${name}"`),
			...removed.map((name) => `removes role "${name}"`),
		].join(" and ");

		const reloadDetails: RoutingEventDetails = { event: "chains_reloaded", role, ...captured, from: null, to: null };

		if (changes.length > 0) {reloadDetails.reason = changes;}

		logRoutingEvent(reloadDetails);

		// The chain models were registered or unregistered again, so the folder's
		// registered-model list is written afresh, as at session start.
		if (changes.length > 0) {writeRegisteredModels(ctx);}
	} catch (error) {
		reportWarning(`chains: cannot re-read ${path}: ${errorMessage(error)}; keeping the last good Chains`, ctx);
	}
};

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
const announceMarkedUnavailableSeats = (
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

const register = (live: LiveChains, role: string, holder: ChainHolder): void => {
	const usedUpMessage = (registry: ModelLookup, entries: Chain, marks: Marks, planned: PlannedMarks, unavailable: UnavailableMarks, now: number): string => {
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

	live.pi.registerVirtualModel<RouterState>({
		provider: "chain",
		id: role,
		// The role names the model, so the Chains file stays the one place the roles are listed.
		name: `Chain: ${role}`,
		// The role offers only off: the virtual thinking level has no referent, because the router
		// ignores it and returns the Chain entry thinking for the physical request instead.
		thinkingLevels: ["off"],
		route(request, ctx) {
			refreshChainsIfChanged(live, ctx, role);

			// This re-read may have removed this very role and unregistered it: the request
			// fails naming the role instead of running on the holder's last good entries.
			if (live.holders[role] !== holder) {
				throw new Error(
					`chain/${role} was removed from the Chains file: role "${role}" is gone, so this request cannot run on it; choose another model`,
				);
			}

			const entries = holder.entries;
			// The file this role's entries came from, so a warning about an entry names the file
			// holding it — the project's file for a role it overrides, the Mac's otherwise.
			const sourcePath = live.sources[role] ?? chainsPath();
			const runnable = (at: SeatRef): boolean => hasModel(ctx.modelRegistry, entries, at);

			const missingModelMessage = (at: SeatRef): string =>
				`chains: ${sourcePath} gives "${role}" the model ${accountAt(entries, at)}/${entries[at.entry].model}, which this Mac does not have; add that provider's login or name another model`;

			// A seat whose model this folder lacks is one no request can take, so the choice below skips
			// it and the request moves on to the next seat or entry. The mistake is still shown, once per
			// read of the Chains file rather than on every request, so fixing the file is enough.
			for (const [entry, item] of entries.entries()) {
				for (const [seat, account] of item.seats.entries()) {
					const at = { entry, seat };

					if (runnable(at)) {continue;}

					const key = `${role}\u0000${entry}\u0000${seat}\u0000${account}\u0000${item.model}`;

					if (live.missingModelWarnings.has(key)) {continue;}

					live.missingModelWarnings.add(key);
					reportWarning(missingModelMessage(at), ctx);
				}
			}

			const now = Date.now();
			const file = readAccountsFile(ctx.mode);
			const marks = marksOf(file);
			const planned = plannedMarksOf(file);
			const unavailable = unavailableMarksOf(file);
			const claim = claimOf(request.state);

			// A planned mark whose reset time has passed is cleared when the router first finds it
			// expired: its entry leaves the shared file and one planned_mark_cleared line is logged,
			// as for a clearing by a later reading. A failed write never stops the request.
			try {
				const chainAccounts = new Set(entries.flatMap((entry) => entry.seats));

				for (const { account, mark } of clearExpiredPlannedMarks(chainAccounts, ctx.mode)) {
					const entryIndex = entries.findIndex((entry) => entry.seats.includes(account));

					const seat = routingSeatOf(entries, { entry: entryIndex, seat: entries[entryIndex].seats.indexOf(account) });

					const details: RoutingEventDetails = {
						event: "planned_mark_cleared",
						role,
						...capturedOf(ctx),
						from: seat,
						to: seat,
						resetsAt: mark.resetsAt,
					};

					if (mark.utilization !== undefined) {details.utilization = mark.utilization;}

					logRoutingEvent(details);
				}
			} catch (error) {
				reportOnce(`chains: cannot clear expired planned marks in ${accountsPath()}: ${errorMessage(error)}`, ctx.mode);
			}

			// The model that answered last, or the one a retry failed on. Staying on it keeps the
			// prompt cache, and a retry on the session's first request keeps the seat it started on.
			const last = (request.reason === "retry" ? request.failed?.model : undefined) ?? request.previous?.model;
			const previous = last ? seatRefOf(entries, { provider: last.provider, model: last.id }) : undefined;

			// An account with a live planned mark is skipped while any other seat or entry can take the
			// request, by staying on a new message, by falling and by climbing back alike; a used-up
			// mark still standing on the same account takes precedence, so neither its retry probe
			// nor the try its time has come due is held back by the planned one. When nothing else
			// can take the request the planned account is used below, rather than failing. Staying
			// inside a running turn is the one exception, below.
			const plannedBlocked = (at: SeatRef): boolean => isPlannedBlocked(planned, marks, limitAt(ctx.modelRegistry, entries, at), now);

			// The seat a planned move would continue this person's message on, when the seat that answered
			// last is held back by a live planned mark and another seat may take the move. A planned move
			// never lands on a marked seat, so a request carrying one does not claim a marked seat's probe
			// on the way there: the probe waits for a request that flows to the marked seat on its own.
			const moveDestination =
				previous && request.reason === "user" && plannedBlocked(previous)
					? plannedDestination(ctx.modelRegistry, entries, previous, marks, planned, unavailable, turnOf(request.state) ?? peekSeatTurn(ctx.mode), now)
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

				const account = limitAt(ctx.modelRegistry, entries, at);
				const ownRetry = request.reason === "retry" && claim?.account === account && marks[account]?.triedAt === claim.triedAt;
				const key = seatKey(entries, at);
				const ownProbeRetry = request.reason === "retry" && claim?.seatKey === key && unavailable[key]?.triedAt === claim.triedAt;

				return (
					(isAvailable(marks, account, now) || ownRetry) &&
					(!isUnavailableSeat(unavailable, entries, at) || (isUnavailableDue(unavailable, entries, at, now) && moveDestination === undefined) || ownProbeRetry)
				);
			};

			/** Whether a seat may take this request without leaning on a planned mark. */
			const mayTake = (at: SeatRef): boolean => mayTakeAccount(marks, planned, limitAt(ctx.modelRegistry, entries, at), now, hasUsage(at));

			// A seat that failed with a non-usage error is skipped until its cooldown ends, unless no other seat is left.
			const cooling = (at: SeatRef): boolean => isCoolingSeat(entries, at, now);
			// This session's turn at the seats, kept with the session so every request of it agrees:
			// a retry, or a fallback to the other seat, takes no new turn. It is taken from the
			// shared file the first time the session reaches an entry with more than one seat.
			const taken = turnOf(request.state);
			let turn = taken;

			const seatToStart = (entry: number): number => {
				if (entries[entry].seats.length === 1) {return 0;}

				turn ??= takeTurn(ctx.mode);

				return startingSeatOf(entries, entry, turn);
			};

			// On any request but a pi retry, climb back to the highest entry above the one that
			// answered last whose account may take the request: a message from the person, a
			// continuation partway through a long turn, a turn a custom message started and a direct
			// request alike, so a pane driven by Notices climbs as well as one the person types into.
			// A cold cache for that one request costs less than running on the fallback for the rest
			// of a long session. A pi retry of a request that just failed is the one exception: it
			// stays on the seat it failed on, so a transient error does not bounce between entries.
			// A person's message may climb onto a due retry probe, as today; any other request climbs
			// only to a seat with no used-up mark or whose mark's reset time has passed, so a
			// continuation partway through a turn does not jump to a still-marked account just to probe
			// it and bounce back if the probe fails. The probe still runs for requests that flow to
			// that account anyway, in the fresh and falling order below. Planned-blocked, cooling
			// seats never draw a climb, for any reason.
			// The climb only ever moves to a lower entry index, so moving between seats of the same
			// entry never counts as climbing, and a session already on the highest entry with usage
			// stays where it is. Within the entry climbed to, the seat is the session's turn, as for
			// a fresh entry.
			const mayClimb = (at: SeatRef): boolean =>
				!isNotInPlanSeat(entries, at) &&
				(request.reason === "user"
					? mayTake(at)
					: !isUnavailableSeat(unavailable, entries, at) &&
						!isUsedUp(marks, limitAt(ctx.modelRegistry, entries, at), now) &&
						!plannedBlocked(at));

			const { chosen, climbFrom, passedOver } = chooseSeat({
				entries,
				registry: ctx.modelRegistry,
				reason: request.reason,
				previous,
				mayTake,
				mayClimb,
				hasUsage,
				cooling,
				seatToStart,
			});

			if (chosen === undefined) {
				announceMarkedUnavailableSeats(ctx, role, entries, unavailable, undefined);
				const seats = entries.flatMap((entry, index) => entry.seats.map((_, seat): SeatRef => ({ entry: index, seat })));
				const firstMissing = seats.find((at) => !runnable(at));

				// A Chain with nothing this folder can run is reported plainly, as before; one whose
				// runnable entries are all used up keeps the used-up message.
				if (firstMissing !== undefined && !seats.some((at) => runnable(at))) {throw new Error(missingModelMessage(firstMissing));}

				throw new Error(usedUpMessage(ctx.modelRegistry, entries, marks, planned, unavailable, now));
			}

			const entry = entries[chosen.entry];
			const account = accountAt(entries, chosen);
			const model = ctx.modelRegistry.find(account, entry.model);

			if (!model) {throw new Error(missingModelMessage(chosen));}

			// The entry's tier, decided here where the model's API is known from the registry: a
			// fast entry on an API with no tier warns once per Chains file read, at its first route
			// after that read, and runs at the normal tier, so a setting that cannot work never
			// passes silently and no role is lost.
			const serviceTier = serviceTierOf(entry, model.api);

			if (entry.fast === true && serviceTier === undefined) {
				const key = `${role}\u0000${chosen.entry}\u0000${entry.model}`;

				if (!live.fastWarnings.has(key)) {
					live.fastWarnings.add(key);

					const problem = `chains: ${sourcePath} gives "${role}" fast: true on ${account}/${entry.model}, whose API ${model.api} has no service tier; remove fast from this entry`;

					reportWarning(problem, ctx);
				}
			}

			// The account this request goes to, so its answer's 5-hour reading can be attributed to it,
			// and its models' base URL, which is how an OpenCode Go account is known.
			live.lastRouted.current = { role, account, model: entry.model, api: model.api, provider: model.provider, baseUrl: model.baseUrl ?? "", serviceTier };

			// Pi sends a summary it makes itself as a direct request for the role this session
			// is on: remember this session's chosen seat as the routed candidate, so a pi-made
			// summary's success clears this seat's marks and no other session's — never the
			// process-wide last routed seat above. The first routed seat stands: pi resolves a
			// summary's model once, and a later direct request in this session while the summary
			// is in flight must not replace it. A direct request for a role this session is not
			// on is never a summary candidate, whenever it is made — inside another extension's
			// announcement handler, or while a summary is in flight. A direct request for this
			// session's own role that is no summary leaves the same memory behind, which the
			// next summary's announcement overwrites before anything clears from it.
			//
			// Which role counts as this session's own is stated at SummaryCandidates: the
			// announced role for a compaction in flight, the live selection otherwise.
			if (request.reason === "direct") {
				const key = sessionKeyOf(ctx);
				const held = summarySeats.get(key);
				const selected = selectedModelOf(ctx);

				const onSummaryRole = held?.announcement === "compaction"
					? role === held.announcedRole
					: selected?.provider === "chain" && selected.id === role;

				if (onSummaryRole && !held?.routed) {
					summarySeats.set(key, { ...held, routed: { role, login: account, model: entry.model } });
				}
			}

			// The one place a routed serving seat is written, replacing any prediction: the router
			// has chosen the seat and the request has not gone out, so both footer texts change
			// now, whether or not the login's provider ever reports its response. The record is
			// written in every mode; only the publishing is terminal-only. A direct request an
			// extension makes for a role the session is not on leaves the record and both texts
			// untouched, so the footer keeps describing the pane's own model. Neither publishing
			// function throws, so a status that cannot be published never stops the request.
			// The same write announces the seat on pi's event bus, before the request goes out,
			// when it differs from the record it replaces: that record was empty, was a prediction
			// (session start, a reload and every model or role selection leave one, or nothing),
			// or names another role, login, model or thinking level. A retry or a further request
			// on the seat already recorded therefore announces nothing, and a return from a
			// hand-picked model or another role announces again even on the same seat. With no
			// readable session id nothing is announced, and a listener that fails never stops or
			// changes the request.
			const selected = selectedModelOf(ctx);

			if (selected?.provider === "chain" && selected.id === role) {
				const sessionId = sessionIdOf(ctx);
				const sessionKey = sessionId ?? "";
				const servingSeat: ServingSeat = { role, login: account, model: entry.model, thinking: entry.thinking, predicted: false };
				const previousServing = replaceServingSeat(sessionKey, servingSeat);

				if (
					sessionId &&
					(previousServing === undefined ||
						previousServing.predicted ||
						previousServing.role !== servingSeat.role ||
						previousServing.login !== servingSeat.login ||
						previousServing.model !== servingSeat.model ||
						previousServing.thinking !== servingSeat.thinking)
				) {
					try {
						live.pi.events.emit(SERVING_CHANNEL, {
							sessionId,
							role: servingSeat.role,
							login: servingSeat.login,
							model: servingSeat.model,
							thinking: servingSeat.thinking,
						});
					} catch {
						// Pi already catches a failing listener and reports it without letting it reach
						// the emit. The emit itself throws once pi's runtime is invalidated, as when
						// Archon shares one loaded extension between a Run's nodes and disposes an
						// earlier node's session; pi has then dropped that runtime's listeners too, so
						// the announcement is lost and the request goes out as usual.
					}
				}

				publishModelStatus(ctx);
				registerUsageStatusPublisher(sessionKey, account, usageStatusPublisherOf(ctx, capturedOf(ctx)));
				publishUsageStatus(sessionKey);
			}

			// A climb back to a higher entry, where this route chose to go.
			if (climbFrom) {
				logRoutingEvent({ event: "climb_back", role, ...capturedOf(ctx), from: routingSeatOf(entries, climbFrom), to: routingSeatOf(entries, chosen), reason: request.reason, serviceTier });
			}

			// A continuation whose last assistant message failed is the request a fall moved to this seat:
			// agent_before_settle continued the session here, and this route chose where it went. A pi
			// retry is not a fall, and a climb on any non-retry request is logged only as a climb, not
			// also as a fall naming the higher entry it climbed to.
			if (request.reason === "continuation" && !climbFrom) {
				const failed = [...request.messages].reverse().find((message) => message.role === "assistant");

				if (failed && failed.role === "assistant" && failed.stopReason === "error" && failed.errorMessage) {
					const left = seatRefOf(entries, failed);

					if (left && (left.entry !== chosen.entry || left.seat !== chosen.seat)) {
						const usageLimit = isUsageLimit(failed.errorMessage);

						const details: RoutingEventDetails = {
							event: usageLimit ? "fall_after_usage_limit" : "fall_after_error",
							role,
							...capturedOf(ctx),
							from: routingSeatOf(entries, left),
							to: routingSeatOf(entries, chosen),
							serviceTier,
						};

						const leftAccount = limitAt(ctx.modelRegistry, entries, left);

						if (usageLimit && marks[leftAccount]) {details.resetsAt = marks[leftAccount].resetsAt;}

						logRoutingEvent(details);
					}
				}
			}

			// A due account is claimed before the request goes out, so the sessions that read the file next skip
			// it for RETRY_AFTER. A marked seat this request takes as its due probe is claimed the same way, so
			// every other session keeps skipping it while the claim stands.
			const limitKey = limitAt(ctx.modelRegistry, entries, chosen);
			const chosenKey = seatKey(entries, chosen);
			const retryClaim = isDue(marks, limitKey, now) ? claimRetry(limitKey, now, ctx.mode) : undefined;
			const probeClaim = isUnavailableDue(unavailable, entries, chosen, now) ? claimUnavailableRetry(chosenKey, now, ctx.mode) : false;

			let claimed = retryClaim;

			if (probeClaim) {
				claimed ??= { account: limitKey, triedAt: now };
				claimed.seatKey = chosenKey;
			}

			if (claimed !== undefined) {
				logRoutingEvent({
					event: "retry_probe",
					role,
					...capturedOf(ctx),
					from: previous ? routingSeatOf(entries, previous) : null,
					to: routingSeatOf(entries, chosen),
					serviceTier,
				});
			}

			announceMarkedUnavailableSeats(ctx, role, entries, unavailable, chosen, passedOver);

			// Store the turn and the claim only when this request takes them: every later request of the session
			// reads them back from the branch, and a request that already had them leaves the state alone.
			const state =
				claimed !== undefined || (turn !== undefined && turn !== taken) ? { turn, claim: claimed ?? claim } : undefined;

			return { model, thinkingLevel: entry.thinking, state };
		},
	});
};

/** The "until about HH:MM UTC" phrase for a reset time. */
const untilAbout = (at: number): string => `until about ${new Date(at).toISOString().slice(11, 16)} UTC`;

/** A reset time in local HH:MM, as the guessed-time wording shows it. */
const localTimeOf = (at: number): string => {
	const date = new Date(at);

	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

/** The given-time wording a held-back login takes in each line that names it: at the move, when every login is held back, and as a seat's unavailable reason. */
type HeldBackForm = "until" | "resets" | "about";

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

	if (isPlannedBlocked(planned, marks, limitKey, now)) {return `${account} is near its five-hour limit ${untilAbout(planned[limitKey].resetsAt)}`;}

	return `${account} is unavailable`;
};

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
 * One provider answer, attributed to the account the router sent that request to, or, for a
 * model picked by hand, to the account that model maps to (handPickedAccountOf): a hand-picked
 * model's answer records its readings exactly as a routed answer does, into the same per-account
 * readings, so they feed both the footer status and — the five-hour one alone — the planned
 * marks. A hand-picked model that maps to no account records nothing, as its status shows nothing.
 *
 * This handler only chooses the routed request and captures the footer publisher from the live
 * ctx; the readings themselves — usage-bar's file first, then the answer's headers or, for an
 * OpenCode Go account, its usage service — are recordProviderResponse's in lib/chain/readings.ts,
 * which also owns when usage-bar's file wins, the once-a-minute throttle, the fetch timeout and
 * its abort on session shutdown.
 */
const onProviderResponse = (
	event: { status: number; headers: Record<string, string> },
	ctx: ExtensionContext,
	lastRouted: LastRoutedHolder,
	moveThresholds: MoveThresholds,
): void => {
	const model = ctx.model;

	if (!model) {return;}

	let routed: RoutedRequest;

	if (model.provider === "chain") {
		const routedRequest = lastRouted.current;

		if (!routedRequest || routedRequest.role !== model.id) {return;}

		routed = { ...routedRequest };
	} else {
		const account = handPickedAccountOf(model);

		if (account === undefined) {return;}

		// No router sent this request, so there is no role and no tier: the routing lines a
		// reading writes name the hand-picked model by its account and model, as its seat does.
		routed = { role: "hand-picked", account, model: model.id, api: typeof model.api === "string" ? model.api : "", provider: model.provider, baseUrl: model.baseUrl ?? "", serviceTier: undefined };
	}

	const now = Date.now();
	// Captured while this ctx is live, for the reading this answer starts: an OpenCode Go
	// reading is applied whenever its fetch arrives, when this ctx may be stale.
	const captured: CapturedContext = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	// A Codex answer over HTTP carries its windows and reason name in its response headers:
	// hold them for this request's settle, where they describe its mark if it was refused.
	// A later refusal event for the same request merges into them.
	if (routed.api === CODEX_API) {
		const rawReason = rawReasonOfHeaders(event.headers);

		storeResponseRefusal(sessionKey, routed.provider, routed.model, {
			resetsAt: undefined,
			windows: codexWindowsOf(event.headers).map((window) => ({ percent: window.percent, resetsAt: window.resetsAt })),
			rawReason,
			reason: usageLimitReasonOf(rawReason),
		});
	}

	recordAnswer(routed, event.headers, event.status, ctx, moveThresholds, now, captured, sessionKey);
};

/**
 * Record one answer's readings for the request it came from, publishing the session's
 * footer status from them. This answer came from this account, so its reading is credited
 * to routed.account. The login shown is the serving seat's, routed or predicted, when the
 * record holds one for this role: a late reading for an earlier login (an OpenCode Go
 * fetch arriving after a fall, say) never changes the login the footer names, and sessions
 * sharing a process never show each other's seat. The publisher is captured while the ctx
 * is live and publishes only in TUI mode: a session with no interface (print or RPC)
 * publishes no status, and an OpenCode Go reading applied after the handler returns
 * publishes through the same captured publisher. Used for an answer's HTTP headers, for a
 * Codex refusal event's headers and for a Codex rate_limits event's headers alike, through
 * recordProviderResponse.
 */
const recordAnswer = (
	routed: RoutedRequest,
	headers: Record<string, string>,
	status: number,
	ctx: ExtensionContext,
	moveThresholds: MoveThresholds,
	now: number,
	captured: CapturedContext,
	sessionKey: string,
): void => {
	const shownAccount = (ctx.model ? servingSeatOf(sessionKey, ctx.model)?.login : undefined) ?? routed.account;

	registerUsageStatusPublisher(sessionKey, shownAccount, usageStatusPublisherOf(ctx, captured));

	recordProviderResponse({
		routed,
		headers,
		status,
		// The account's key lookup, started by readings only when its fetch is due, while this
		// ctx is still live; awaiting the promise it returns never touches the ctx again.
		apiKeyLookup: () => apiKeyLookupOf(ctx, routed.provider),
		captured,
		moveThresholds,
		now,
		publishStatus: () => publishUsageStatus(sessionKey),
	});
};

/**
 * One raw provider stream event, before pi reduces it to an answer or an error sentence.
 * A Codex refusal event is read here, while pi still carries its reset time, its windows
 * and its reason: its windows go through recordProviderResponse exactly as an HTTP
 * answer's headers do, and the refusal itself is held by the event's own provider and
 * model until this session's settle describes the mark from it. Beside a successful
 * answer, a Codex rate_limits event carries the answer's windows instead of response
 * headers (the connection reports no HTTP response at all): its headers go through that
 * same recordProviderResponse, so usage-bar's file still wins while it is current, a
 * window is known by its length, and its five-hour reading sets the planned mark and the
 * footer status exactly as an HTTP answer's does. It is a reading only — nothing is held
 * for a settle, since no refusal rode on it. The login is each event's own, never the last
 * routed seat, so two sessions sharing one process never use each other's refusal or
 * reading. Any other event is not this handler's: pi-chains opens no request of its own
 * and changes nothing in pi to hear it. It holds no ctx past this call, and a reading it
 * records may still publish after the session was disposed, through the publisher captured
 * while the ctx was live.
 */
const onProviderStreamEvent = (event: ProviderStreamEvent, ctx: ExtensionContext, live: LiveChains): void => {
	if (event.api !== CODEX_API) {return;}

	const now = Date.now();
	const refusal = codexRefusalOf(event.data, now);
	const rateLimitHeaders = refusal === undefined ? codexRateLimitsHeadersOf(event.data) : undefined;

	if (refusal === undefined && rateLimitHeaders === undefined) {return;}

	const captured = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	if (refusal !== undefined) {
		storeStreamRefusal(sessionKey, event.provider, event.model, {
			resetsAt: refusal.resetsAt,
			windows: codexWindowsOf(refusal.headers).map((window) => ({ percent: window.percent, resetsAt: window.resetsAt })),
			rawReason: refusal.rawReason,
			reason: refusal.reason,
		});
	}

	const model = ctx.model;

	if (!model) {return;}

	const registryModel = ctx.modelRegistry.find(event.provider, event.model);

	const routed: RoutedRequest = {
		role: model.provider === "chain" ? model.id : "hand-picked",
		account: event.provider,
		model: event.model,
		api: event.api,
		provider: event.provider,
		baseUrl: registryModel?.baseUrl ?? "",
		serviceTier: undefined,
	};

	// A rate_limits event beside an answer carries no refusal status: 200 names the answer
	// it arrived beside, as an HTTP answer's status would.
	recordAnswer(routed, refusal?.headers ?? rateLimitHeaders ?? {}, refusal?.status ?? 200, ctx, live.moveThresholds, now, captured, sessionKey);
};

/**
 * The tier of the request the router chose last, applied to its provider payload: pi passes
 * this event to the provider as its onPayload and sends the returned payload, because a
 * route's return value cannot carry a service tier. Only the routed request itself is
 * rewritten — the session must still be on that role, the payload's model must be the model
 * the router chose, and its API must take a tier — so a model picked by hand keeps its
 * payload (and the account add-on's tier) and an unrelated request made between the route and
 * the payload is left alone. A fast entry sets service_tier to the priority tier; any other
 * routed entry removes it, even one another add-on already set, so the Chains file decides
 * the tier of every routed request. Returning undefined leaves the payload as it was.
 */
const onBeforeProviderRequest = (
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
 * Clear one seat's used-up and unavailable marks, each clearing writing its usual routing
 * line: a request that got through on that seat proves its login has usage and its model is
 * usable again, visible to every session at its next request. Used at a turn's end for the
 * seat that answered and at a summary's end for the seat that served it. A write that fails
 * is reported once and never stops the session.
 */
const clearMarksOfSeat = (ctx: ExtensionContext, role: string, login: string, model: string): void => {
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

/**
 * At the end of a turn: a pending timed resume ends when an assistant message answered, and a mark on the
 * account that answered goes. An assistant message that finished without an error proves its account has
 * usage, so a mark on the account that answered is out of date: it was the retry that just answered, and
 * the mark goes. An unavailable mark on the seat that answered goes the same way (see the clearing below).
 * This runs at the end of each message's turn, not when the session settles: a turn with a
 * tool call sends its next request to the same account once the tool has run, and that request must already
 * see the account as having usage. A message that failed or was aborted clears nothing, and neither ends a
 * pending timed resume; a message that answered ends it, whatever model answered it. A planned mark is
 * left alone: the reading that wanted it marked may have arrived with this very answer, and only a later reading
 * below the threshold or the reset time passing clears it.
 */
const onTurnEnd = (event: TurnEndEvent, ctx: ExtensionContext, holders: ChainsHolders, resumes: ResumeState): void => {
	const { message } = event;
	const answered = message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted";

	// The turn has appended its answer. A Chain role's chains-model status publishes from its
	// serving seat record — predicted until its first routed request, then the last seat tried,
	// a fallback's or a climb's included, and the last one tried when every seat failed — not
	// from the latest successful answer.
	publishModelStatus(ctx);

	// A turn that answered ends any pending timed resume, on whatever model it answered: the
	// pane is no longer stopped for usage. A custom-message turn (a Notice) can answer while
	// a timer waits, without ever passing an input handler that would have cancelled it, and
	// leaving that timer would fire an unrequested resume turn at the reset time. It also
	// drops the answering seat's held refusal, on whatever model answered — a refusal a
	// hand-picked or summary request left held must not describe a later request's failure.
	if (answered) {
		clearResumeTimerFor(resumes, ctx);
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

/** This session's branch, when pi can hand it over. */
const branchOf = (ctx: ExtensionContext): ReturnType<ExtensionContext["sessionManager"]["getBranch"]> | undefined => {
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
const latestSuccessfulAnswerOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>) => {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "message" || entry.message.role !== "assistant") {continue;}

		if (entry.message.stopReason === "error" || entry.message.stopReason === "aborted") {continue;}

		return entry.message;
	}

	return undefined;
};

/**
 * The selection a branch's last model_change entry names, which a resume with `--model` or
 * a tree move can leave stale (see SummaryCandidates for when it is used). Undefined when
 * the branch names no selection.
 */
const latestSelectionOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>) => {
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];

		if (entry.type !== "model_change") {continue;}

		return { provider: entry.provider, id: entry.modelId };
	}

	return undefined;
};

/** How many model_change entries a branch holds. */
const modelChangeCountOf = (branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>): number => {
	let count = 0;

	for (const entry of branch) {
		if (entry.type === "model_change") {count++;}
	}

	return count;
};

/**
 * When a switch during a compaction announcement settled a different selection than the
 * live one, that settled selection (see SummaryCandidates for which selection counts);
 * undefined while nothing was switched, so the caller keeps the live selection.
 * Recordings at or before the event's count are dropped: their switches predate this
 * announcement.
 */
const announcedSelectionOf = (
	ctx: ExtensionContext,
	branchEntries: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>,
): { provider: string; id: string } | undefined => {
	const key = sessionKeyOf(ctx);
	const snapshotCount = modelChangeCountOf(branchEntries);
	const recorded = selectionBeforeSwitch.get(key);

	if (recorded) {
		for (const count of recorded.keys()) {
			if (count <= snapshotCount) {recorded.delete(count);}
		}

		if (recorded.size === 0) {selectionBeforeSwitch.delete(key);}
	}

	const branch = branchOf(ctx);

	if (!branch || modelChangeCountOf(branch) <= snapshotCount) {return undefined;}

	for (const previous of recorded?.values() ?? []) {
		return previous;
	}

	return latestSelectionOf(branchEntries);
};

/**
 * The role a summary seat is named under: the selected role when it lists that seat, else
 * the first role that does, else the selected role or "hand-picked". The clearing itself
 * needs only the login and model.
 */
const roleOfSummarySeat = (
	holders: ChainsHolders,
	selected: { provider: string; id: string } | undefined,
	login: string,
	model: string,
): string => {
	const seat = { provider: login, model };
	const selectedHolder = selected?.provider === "chain" ? holders[selected.id] : undefined;

	if (selected?.provider === "chain" && selectedHolder && seatRefOf(selectedHolder.entries, seat)) {return selected.id;}

	const containing = Object.entries(holders).find(([, holder]) => seatRefOf(holder.entries, seat) !== undefined)?.[0];

	if (containing !== undefined) {return containing;}

	return selected?.provider === "chain" ? selected.id : "hand-picked";
};

/**
 * Remember this session's candidate summary seats when pi announces a compaction or a tree
 * navigation. The answered candidate is the last answer in the conversation being
 * summarized, by its own login and model, whatever model is selected now — a hand-picked
 * physical model, or another role that does not list the seat that answered last, remembers
 * it the same way. The selected candidate is a hand-picked physical model itself, which pi
 * sends its own summary to when no Chain is involved. A summary pi makes on a Chain role
 * adds the routed candidate at the router (see the direct request there). Neither candidate
 * alone decides anything: the successful summary's event names its maker, and only the
 * matching candidate is cleared. For a compaction, `announced` stands in for the live
 * selection when a switch during the announcement settled it (see SummaryCandidates); a
 * tree navigation passes no `announced` and keeps the live selection.
 */
const rememberSummarySeat = (
	ctx: ExtensionContext,
	holders: ChainsHolders,
	answered: ReturnType<typeof latestSuccessfulAnswerOf>,
	announcement: "compaction" | "tree",
	announced?: { provider: string; id: string },
): void => {
	const key = sessionKeyOf(ctx);
	const liveSelection = selectedModelOf(ctx);

	const selected = announcement === "compaction" && announced ? announced : liveSelection;
	const candidates: SummaryCandidates = { announcement };

	if (answered) {
		candidates.answered = { role: roleOfSummarySeat(holders, selected, answered.provider, answered.model), login: answered.provider, model: answered.model };
	}

	if (selected && selected.provider !== "chain") {
		candidates.selected = { role: roleOfSummarySeat(holders, selected, selected.provider, selected.id), login: selected.provider, model: selected.id };
	}

	if (announcement === "compaction" && selected?.provider === "chain") {
		candidates.announcedRole = selected.id;
	}

	if (candidates.answered || candidates.selected || candidates.announcedRole) {
		summarySeats.set(key, candidates);
	} else {
		summarySeats.delete(key);
	}
};

/**
 * A summary got through: clear its serving seat's marks, as an ordinary answer does, and
 * forget every candidate. An extension's summary was served by the seat that answered last,
 * whatever else was routed since; a summary pi made was served by the seat the Chain chose,
 * or by the hand-picked model selected at its announcement when no Chain was involved. The
 * clearing works from the candidate's login and model themselves, not from whatever model
 * is selected by then, so switching model before or during the summary leaves nothing held
 * back. The memory is this session's own, so sessions sharing one process clear only their
 * own login.
 */
const clearSummarySeatMarks = (ctx: ExtensionContext, fromExtension: boolean): void => {
	const key = sessionKeyOf(ctx);
	const held = summarySeats.get(key);

	summarySeats.delete(key);

	if (!held) {return;}

	const seat = fromExtension ? held.answered : (held.routed ?? held.selected);

	if (seat) {clearMarksOfSeat(ctx, seat.role, seat.login, seat.model);}
};

/** After a compaction: a summary that got through clears its serving seat's marks. */
const onSessionCompact = (event: SessionCompactEvent, ctx: ExtensionContext): void => {
	clearSummarySeatMarks(ctx, event.fromExtension);
};

/** Before a compaction: remember the candidate seats, and the announced selection when a switch during the announcement settled it (see announcedSelectionOf). */
const onSessionBeforeCompact = (event: SessionBeforeCompactEvent, ctx: ExtensionContext, holders: ChainsHolders): void => {
	rememberSummarySeat(ctx, holders, latestSuccessfulAnswerOf(event.branchEntries), "compaction", announcedSelectionOf(ctx, event.branchEntries));
};

/**
 * Before tree navigation: remember the seat an extension's branch summary would go to, for
 * the navigation's end to clear. The branch being left behind is the conversation summarized;
 * when it holds no successful answer, the answer last in the whole branch stands in.
 */
const onSessionBeforeTree = (event: SessionBeforeTreeEvent, ctx: ExtensionContext, holders: ChainsHolders): void => {
	const branch = branchOf(ctx);
	const answered = latestSuccessfulAnswerOf(event.preparation.entriesToSummarize) ?? (branch ? latestSuccessfulAnswerOf(branch) : undefined);

	rememberSummarySeat(ctx, holders, answered, "tree");
};

/**
 * After a tree navigation: a branch summary that landed clears its seat's marks; a
 * navigation with no summary clears nothing. Recorded switch selections are dropped too:
 * their model_change counts belonged to the branch left behind.
 */
const onSessionTree = (event: SessionTreeEvent, ctx: ExtensionContext): void => {
	selectionBeforeSwitch.delete(sessionKeyOf(ctx));

	if (!event.summaryEntry) {
		summarySeats.delete(sessionKeyOf(ctx));

		return;
	}

	clearSummarySeatMarks(ctx, event.fromExtension === true);
};

/** This session's seat turn, when the router state pi keeps on its branch holds one. */
const sessionSeatTurnOf = (ctx: ExtensionContext, role: string): number | undefined => {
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

/**
 * Publish one session's chains-model status from its ctx, clearing it when no model is
 * selected. Only a TUI session publishes: a session with no interface (print or RPC mode)
 * publishes nothing, as the usage status does. It never throws, so a stale ctx or a status
 * pi refuses becomes no status, never a stopped session. The text itself is the footer part's
 * (lib/chain/footer.ts); this adapter only reads what it needs from the live ctx: the model,
 * its thinking level, the session's serving seat, and whether a predicted seat may be named —
 * only when the conversation already holds a successful answer, which only this ctx's branch
 * can say.
 */
const publishModelStatus = (ctx: ExtensionContext, thinkingLevel?: ThinkingLevel): void => {
	if (modeOf(ctx) !== "tui") {return;}

	const model = selectedModelOf(ctx);

	if (!model) {
		try {
			ctx.ui.setStatus(MODEL_STATUS_KEY, undefined);
		} catch {
			// A status that cannot be published never stops the session.
		}

		return;
	}

	let level: ThinkingLevel | undefined = thinkingLevel;

	if (level === undefined) {
		try {
			level = ctx.thinkingLevel;
		} catch {
			level = undefined;
		}
	}

	const serving = servingSeatOf(sessionKeyOf(ctx), model);
	const showServing = serving !== undefined && (!serving.predicted || latestSuccessfulAnswerOf(branchOf(ctx) ?? []) !== undefined);

	try {
		ctx.ui.setStatus(MODEL_STATUS_KEY, modelStatusText(model, level, serving, showServing));
	} catch {
		// A status that cannot be published never stops the session.
	}
};

/**
 * The seat a planned move continues on, in the order the router itself takes them for a new
 * message from the person: first a climb to a higher entry that may take the request, then the
 * rest of the answering seat's entry, then round the Chain. A seat may take the move when its
 * account has usage, it carries no live planned mark, and it is not cooling down after a
 * failure. Undefined when no other seat or entry may take the request, so the session keeps
 * using the planned account and neither compacts nor moves.
 */
const plannedDestination = (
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
const nextChainSeat = (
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

/**
 * Publish both of one session's footer texts for the model it is using now, at once and before
 * any request, from the one serving-seat record. Session start and a model switch call it, and
 * both begin the record afresh: any earlier seat is cleared, and for a Chain role the seat its
 * next request would go to (the seat its latest answer came from, climbed from as the router
 * climbs) is predicted and stored as predicted. When no seat may take a request the record
 * stays empty and the usage text clears with it, so the model text shows the role alone. For a
 * hand-picked model the usage account is its provider, when pi-chains can map it to one, and
 * the usage text clears when it cannot. The publisher is captured from this live ctx
 * and publishes only in TUI mode, so a reading applied later through the same publisher (an
 * OpenCode Go fetch) still finds the session's current account. It never throws.
 */
const publishCurrentFooterStatuses = (ctx: ExtensionContext, live: LiveChains, selectedModel?: ExtensionContext["model"]): void => {
	const model = selectedModel ?? selectedModelOf(ctx);

	const captured = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	clearServingSeat(sessionKey);

	// usage-bar's file may have changed: its planned marks apply before the account the Chain would route to is worked out.
	applyUsageBarFile(captured, live.moveThresholds, Date.now());

	let account: string | undefined;

	if (model?.provider === "chain") {
		refreshChainsIfChanged(live, ctx, model.id);

		const entries = live.holders[model.id]?.entries;

		if (entries && entries.length > 0) {
			const file = readAccountsFile(captured.mode);
			const branch = branchOf(ctx);
			const answered = branch ? latestSuccessfulAnswerOf(branch) : undefined;
			const previous = answered ? seatRefOf(entries, answered) : undefined;
			const chosen = nextChainSeat(ctx.modelRegistry, entries, marksOf(file), plannedMarksOf(file), unavailableMarksOf(file), previous, sessionSeatTurnOf(ctx, model.id), captured.mode);

			if (chosen) {
				const { model: seatModel, thinking } = entries[chosen.entry];

				account = accountAt(entries, chosen);
				replaceServingSeat(sessionKey, { role: model.id, login: account, model: seatModel, thinking, predicted: true });
			}
		}
	} else if (model) {
		account = handPickedAccountOf(model);
	}

	registerUsageStatusPublisher(sessionKey, account, usageStatusPublisherOf(ctx, captured));
	publishModelStatus(ctx);
	publishUsageStatus(sessionKey);
};

/** A planned move to leave a note for and log once, when the run the person's message starts begins. */
type PlannedMove = {
	role: string;
	from: RoutingSeat;
	to: RoutingSeat;
	resetsAt: number;
	utilization?: number;
	serviceTier?: ServiceTier;
	compacted: boolean;
};

/** Planned moves waiting for their run to start, by session id, so two sessions never share a note. */
type PendingPlannedMoves = Map<string, PlannedMove>;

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
 * The extension's header comment describes the event and the limits. The caller has checked that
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
const preparePlannedMove = async (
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

/** A run that ended because the route threw the used-up error for every entry, recorded at agent_before_settle until its agent_settled arms the resume timer. */
type PendingUsageStop = { role: string };

/** Usage stops waiting for their settle, by session id, so two sessions never share one. */
type PendingUsageStops = Map<string, PendingUsageStop>;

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
type ResumeState = { timers: ResumeTimers; stops: PendingUsageStops };

/** The key a pane's per-session state is filed under: its session id, or none. */
const sessionKeyOf = (ctx: ExtensionContext): string => sessionIdOf(ctx) ?? "";

/**
 * Whether an assistant error message is the route's used-up stop for this role: every entry used up, so the run ended there.
 * The route's other stop error, "cannot run" for a Chain held back only by models outside a Token Harbor plan, is deliberately
 * not one: no mark will bring those seats back, so no resume timer is armed for it.
 */
const isUsedUpStop = (errorMessage: string | undefined, role: string): boolean => errorMessage?.startsWith(`chain/${role} is used up`) ?? false;

/**
 * The role this session is stopped for usage on, when it is: its model is still that Chain
 * role and its branch's last assistant message is the route's used-up error for the role.
 * Anything answered after that error — a successful answer, an aborted one — means the
 * session is not stopped for usage now, and the role it names is none.
 */
const usageStopRoleOf = (ctx: ExtensionContext, live: LiveChains): string | undefined => {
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
const clearResumeTimer = (timers: ResumeTimers, sessionKey: string): void => {
	const pending = timers.get(sessionKey);

	if (pending === undefined) {return;}

	clearTimeout(pending.timer);
	timers.delete(sessionKey);
};

/** Clear the pending resume timer of the session this context belongs to, when it has one. */
const clearResumeTimerFor = (resumes: ResumeState, ctx: ExtensionContext): void => {
	clearResumeTimer(resumes.timers, sessionKeyOf(ctx));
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
const scheduleResumeTimer = (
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
 * Write this pi folder's registered-model list, registered-models.json in pi's agent folder:
 * every available model pi has registered there — getAvailable(), the models whose provider
 * has configured auth in this folder — by provider, model id and API, deduplicated and sorted,
 * the chain roles excluded because they are pi-chains' own virtual models, never a physical
 * model a Chain entry can name. Pi's whole built-in catalogue is registered whether or not
 * anyone is signed in for a provider, so listing getAll() would offer about seventeen hundred
 * models no pane in this folder can reach; an extension's provider with a configured account
 * (pi-claude-bridge's, say) stays listed. Only those three fields leave the registry: a model
 * object can carry provider headers, and a credential is never written. The list is written to a
 * temporary file beside it and renamed over it in one move, so no reader sees half of it. A failure
 * to read the registry or write the file is reported once and never stops the session: the
 * settings program falls back to the folder's models files while no list stands there.
 */
const writeRegisteredModels = (ctx: ExtensionContext): void => {
	const path = join(getAgentDir(), "registered-models.json");

	try {
		const listed = new Map<string, { provider: string; id: string; api?: string }>();

		for (const model of ctx.modelRegistry.getAvailable()) {
			if (typeof model.provider !== "string" || model.provider.length === 0 || model.provider === "chain") {continue;}

			if (typeof model.id !== "string" || model.id.length === 0) {continue;}

			const qualified = `${model.provider}/${model.id}`;

			if (!listed.has(qualified)) {
				listed.set(
					qualified,
					typeof model.api === "string" && model.api.length > 0
						? { provider: model.provider, id: model.id, api: model.api }
						: { provider: model.provider, id: model.id },
				);
			}
		}

		const models = [...listed.values()].sort((left, right) => `${left.provider}/${left.id}`.localeCompare(`${right.provider}/${right.id}`));

		writeFileInOneMove(path, `${JSON.stringify({ models }, null, 2)}\n`);
	} catch (error) {
		reportOnce(`chains: cannot write the registered-model list ${path}: ${errorMessage(error)}`, ctx.mode);
	}
};

/**
 * At session start, arm the timed resume again when this session stopped for usage in an
 * earlier life: its branch's last assistant message is the route's used-up error and its
 * model is still that Chain role. The timer comes from the shared file's marks, as at the
 * stop — except that a Chain account whose mark another pane has since cleared counts as
 * due now, so the resume fires at once on that account rather than waiting for a mark
 * that is still out or never firing when none remain — and writing its resume_timer_set
 * line is the only trace; nothing is sent until it fires. A fresh session has no such
 * message, so it arms nothing.
 */
const onSessionStart = (
	_event: SessionStartEvent,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
	live: LiveChains,
	resumes: ResumeState,
): void => {
	// Every extension has registered its models by session start, so this folder's
	// registered-model list is complete now, extension models included.
	writeRegisteredModels(ctx);
	// Both footer texts describe the seat the next request will go to from the start, before
	// any request; the model text says when it names the seat.
	publishCurrentFooterStatuses(ctx, live);

	const role = usageStopRoleOf(ctx, live);

	if (role) {scheduleResumeTimer(pi, resumes, live, ctx, role, "due now");}
};

/**
 * When a turn ends and the session has settled idle, ask pi-cached-compaction about a planned move
 * while the answering model's cache is still warm. This is the session whose own turn crossed the
 * threshold: pi awaits settled handlers before the session goes idle, so any compaction the
 * add-on makes runs before the person's next message, not after it. The move's note and routing
 * line wait for that message's run, in onBeforeAgentStart. A move already prepared at the input
 * event is left alone, so the add-on is asked only once per move.
 */
const onAgentSettled = async (
	event: AgentSettledEvent,
	ctx: ExtensionContext,
	live: LiveChains,
	pending: PendingPlannedMoves,
	pi: ExtensionAPI,
	resumes: ResumeState,
): Promise<void> => {
	const sessionKey = sessionKeyOf(ctx);
	const pendingStop = resumes.stops.get(sessionKey);

	resumes.stops.delete(sessionKey);

	// A run that ended because every entry was used up arms its one resume timer here, at the
	// settle, unless the person aborted it: an aborted settle, or one no used-up stop preceded,
	// sets no timer.
	if (pendingStop && !event.aborted) {scheduleResumeTimer(pi, resumes, live, ctx, pendingStop.role, "when marked");}

	const prepared = await preparePlannedMove(pi, ctx, live, pending);

	if (prepared?.compacted) {
		// The add-on lands its post-compaction card on a timer scheduled at compaction. Give that
		// timer its turn while this ctx is still active: returning at once lets it fire against a
		// stale ctx as print mode tears the session down, crashing a process that had finished well.
		await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
	}
};

/**
 * When pi selects a new model — the /model command, model cycling, or a restore — cancel
 * this session's pending resume timer unless the model selected is still the Chain role
 * the timer waits for. pi shows these commands as model_select, never as input, so input
 * alone cannot cancel for them. Selecting another model or role also clears the session's
 * serving seat, and on a Chain role the prediction for that role then takes its place in the
 * same record, so both texts name the seat the next request on it would go to. Selecting the
 * model already selected raises no model_select, so the seat held for it stays.
 */
const onModelSelect = (
	event: ModelSelectEvent,
	ctx: ExtensionContext,
	resumes: ResumeState,
	live: LiveChains,
): void => {
	const sessionKey = sessionKeyOf(ctx);

	// Remember what was selected before this switch, keyed by the branch's model_change
	// count just after it: pi appends the switch's entry before emitting this event, so
	// the count names this switch among the branch's. A compaction announcement reads the
	// first recording past its snapshot's count (see announcedSelectionOf).
	if (event.previousModel) {
		const branch = branchOf(ctx);

		if (branch) {
			let recorded = selectionBeforeSwitch.get(sessionKey);

			if (!recorded) {
				recorded = new Map();
				selectionBeforeSwitch.set(sessionKey, recorded);
			}

			recorded.set(modelChangeCountOf(branch), { provider: event.previousModel.provider, id: event.previousModel.id });
		}
	}

	// The displays follow the selection at once: a hand-picked model, or another role.
	// The usage text switches to the new model's account before any request goes out on
	// it, and clears when the new model maps to no account; on a Chain role both texts
	// switch to its predicted next seat at once.
	publishCurrentFooterStatuses(ctx, live, event.model);

	const pending = resumes.timers.get(sessionKey);

	if (!pending) {return;}

	// Re-selecting this same Chain role keeps its timer; any other model — a direct model
	// picked with /model, a cycled-to model, another role — means the person has taken the
	// pane elsewhere, so the pending resume is cancelled, as a typed message cancels it.
	if (event.model.provider === "chain" && event.model.id === pending.role) {return;}

	clearResumeTimer(resumes.timers, sessionKey);
};

/**
 * At a new message from the person, when the session was idle on an account past its threshold — the
 * mark set by another session's reading, so no settled moment of this session's followed it —
 * ask pi-cached-compaction first and wait for its answer, so any compaction it makes on the account
 * that answered last is done before this message's request goes out. A move already prepared when
 * this session's own turn ended (onAgentSettled) is not asked about again. The move's note and
 * routing line wait for the run to start, in onBeforeAgentStart. A message that arrives while the
 * session is streaming is left alone: asking then would interrupt the running turn, and the request routes
 * past the planned account by the router's own rules. Anything the person types also cancels a
 * pending resume timer, in onInput below, before any planned move is prepared.
 */
const onInput = async (
	event: InputEvent,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
	live: LiveChains,
	pending: PendingPlannedMoves,
	resumes: ResumeState,
): Promise<InputEventResult | undefined> => {
	// Anything the person types — in the TUI, or as an RPC prompt — cancels a pending resume
	// timer: the person has taken the pane back, and their message starts its own run.
	if (event.source === "interactive" || event.source === "rpc") {clearResumeTimerFor(resumes, ctx);}

	const captured = capturedOf(ctx);

	// usage-bar's file may have changed since the last event: its planned marks apply before this message's planned move is worked out.
	applyUsageBarFile(captured, live.moveThresholds, Date.now());
	publishUsageStatus(captured.session ?? "");

	const prepared = await preparePlannedMove(pi, ctx, live, pending);

	return prepared ? { action: "continue" } : undefined;
};

/**
 * When the run a new message starts begins, leave the planned move's note in the conversation
 * and write its one planned-move line to the shared routing log, naming the account, its 5-hour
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
const onBeforeAgentStart = (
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

	const reading = move.utilization !== undefined ? ` has reached ${Math.round(move.utilization)}% of its 5-hour window` : " is past its 5-hour move threshold";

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

	logRoutingEvent(details);

	return {
		message: {
			customType: "chains",
			content: `chain/${move.role}: the account ${move.from.account}${reading} (resets at ${new Date(move.resetsAt).toISOString()}). ${compacted} This is a notice, not a new task: carry on with the work the user asked for.`,
			display: true,
		},
	};
};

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
 * Mark an account whose final error says it ran out, then ask pi for one more request so
 * the next seat or the next entry answers. When the final error is the route's own used-up
 * error, every entry was used up, so the handler only records the stop for the timed resume
 * its settle arms. A Token Harbor login is known by its models' base URL, and its refusal
 * wording is not documented: for it, the free allowance check decides whether an allowance is
 * spent, whatever the error said, and a check with room (or one that cannot be read) leaves the
 * failure ordinary unless its wording is the observed does-not-exist refusal for that seat's
 * model, which marks the seat unavailable instead. The models are already registered; this handler only reads ctx, files
 * and, for a Token Harbor login, the allowance check, never pi.*. Its notice reaches a TUI
 * session as the display:true chat message below, so it stays off stderr there: in the
 * alternate screen a mid-session stderr write lands where the cursor is, over the input box,
 * until the next render wipes it. Other modes keep stderr, their only channel. The
 * file helpers take the session's mode for the same reason, so a broken shared file
 * or a failed write is also silent mid-session in the TUI.
 */
const onBeforeSettle = async (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
	holders: ChainsHolders,
	resumes: ResumeState,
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
		resumes.stops.set(sessionKeyOf(ctx), { role: model.id });

		return undefined;
	}

	const seat = seatRefOf(entries, last);

	if (!seat) {return undefined;}

	// Token Harbor's refusal wording is not documented, so its allowance check decides, not the
	// message: the check is read only here, after a failed request, never for the footer or a timer.
	if (baseUrlAt(ctx.modelRegistry, entries, seat).startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) {
		// Its two refusals share HTTP 402, so the code decides between them: a model outside
		// the plan marks nothing and is skipped, while any other refusal is settled by the check.
		if (tokenHarborErrorCode(last.errorMessage) === TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE) {
			return skipNotInPlanSeat(event, ctx, model.id, entries, seat, last.errorMessage);
		}

		const allowance = await fetchTokenHarborAllowance(apiKeyLookupOf(ctx, accountAt(entries, seat)));
		const limitKey = limitAt(ctx.modelRegistry, entries, seat);
		const spent = allowance !== undefined && (isFreeLimitKey(limitKey) ? allowance.freeExhausted : allowance.planExhausted);

		if (!spent) {
			// After the not-in-plan code check above and the allowance check here, a refusal in
			// the observed does-not-exist wording marks the seat unavailable instead of falling
			// as an ordinary failure. The not-in-plan and spent-allowance classifications keep
			// their precedence on a Token Harbor seat.
			return fallOrSkipUnavailableSeat(event, ctx, model.id, entries, seat, last.errorMessage);
		}

		// Through the one refusal description, as for every provider: the allowance
		// check's reset time counts only where it lies ahead, and a reset already past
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

export default function chains(pi: ExtensionAPI): void {
	const path = chainsPath();
	const read = readChains(path);
	// The session's project comes from its working folder at load, where no handler's ctx is at
	// hand yet; a re-read recomputes it from the handler's ctx if that folder ever differs.
	const initialProjectPath = findProjectChainsPath(process.cwd());
	const normalisedProject = normalisedProjectChains(initialProjectPath);

	const project = normalisedProject.kind === "usable" ? normalisedProject.project : undefined;

	const projectErrors =
		normalisedProject.kind === "usable"
			? normalisedProject.project.errors
			: normalisedProject.kind === "unreadable"
				? [`chains: ${normalisedProject.problem}`]
				: [];

	const files: ChainsFiles = { macPath: path, project };

	const chains: Chains = "problem" in read ? {} : mergeProjectChains(read, project).chains;

	const errors: Array<string> = "problem" in read ? [`chains: ${read.problem}`] : [...read.errors, ...projectErrors];

	const moveThresholds: MoveThresholds = "problem" in read ? {} : read.moveThresholds;

	const holders: ChainsHolders = Object.fromEntries(
		Object.entries(chains).map(([role, entries]): [string, ChainHolder] => [role, { entries }]),
	);

	const sources: Record<string, string> = Object.fromEntries(
		Object.keys(chains).map((role): [string, string] => [role, sourceOfRole(role, files)]),
	);

	const lastRouted: LastRoutedHolder = { current: undefined };

	const live: LiveChains = {
		pi,
		lastRouted,
		holders,
		sources,
		moveThresholds,
		stamp: stampOfChainsFile(path),
		project: {
			cwd: process.cwd(),
			path: initialProjectPath,
			stamp: initialProjectPath === undefined ? undefined : stampOfChainsFile(initialProjectPath),
		},
		fastWarnings: new Set<string>(),
		missingModelWarnings: new Set<string>(),
	};

	const pendingMoves: PendingPlannedMoves = new Map();
	const resumes: ResumeState = { timers: new Map(), stops: new Map() };

	for (const [role, holder] of Object.entries(holders)) {register(live, role, holder);}

	for (const error of errors) {console.error(error);}

	pi.on("session_start", (event, ctx) => onSessionStart(event, ctx, pi, live, resumes));
	pi.on("turn_end", (event, ctx) => onTurnEnd(event, ctx, holders, resumes));
	// A summary that gets through proves its login works: the seat expected to serve it is
	// remembered before it is made and cleared when it lands, for a compaction and a branch
	// summary alike. A failed or cancelled compaction drops the remembered seat and clears
	// nothing, so its login stays marked until a request answers on it.
	pi.on("session_before_compact", (event, ctx) => onSessionBeforeCompact(event, ctx, holders));
	pi.on("session_compact", (event, ctx) => onSessionCompact(event, ctx));
	pi.on("session_compact_failed", (_event, ctx) => {
		summarySeats.delete(sessionKeyOf(ctx));
	});
	pi.on("session_before_tree", (event, ctx) => onSessionBeforeTree(event, ctx, holders));
	pi.on("session_tree", (event, ctx) => onSessionTree(event, ctx));
	// A new turn drops every refusal this session still holds: one held at a turn's start
	// belongs to an earlier request (a hand-picked or aborted one no settle consumed),
	// and a later failure must be described by its own request alone.
	pi.on("turn_start", (_event, ctx) => dropSessionPendingRefusals(sessionIdOf(ctx) ?? ""));
	pi.on("agent_before_settle", (event, ctx) => onBeforeSettle(event, ctx, holders, resumes));
	pi.on("after_provider_response", (event, ctx) => onProviderResponse(event, ctx, lastRouted, live.moveThresholds));
	pi.on("provider_stream_event", (event, ctx) => onProviderStreamEvent(event, ctx, live));
	pi.on("before_provider_request", (event, ctx) => onBeforeProviderRequest(event, ctx, lastRouted));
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
	pi.on("before_agent_start", (event, ctx) => onBeforeAgentStart(event, ctx, live, pendingMoves));
	pi.on("session_shutdown", (_event, ctx) => {
		const sessionKey = sessionIdOf(ctx) ?? "";

		pendingMoves.delete(sessionKey);

		dropSessionPendingRefusals(sessionKey);

		clearServingSeat(sessionKey);
		summarySeats.delete(sessionKey);
		selectionBeforeSwitch.delete(sessionKey);
		clearUsageStatus(sessionKey);
		resumes.stops.delete(sessionKey);
		clearResumeTimer(resumes.timers, sessionKey);
		// Abort this session's usage fetches still in flight: a print-mode run ends here, and a fetch that
		// outlived its session would hold the process open until its timeout (and then apply its
		// reading through a stale ctx). Aborted, its reading is dropped and the run exits at once.
		abortPendingOpenCodeGoUsageFetches(sessionKey);
	});
}
