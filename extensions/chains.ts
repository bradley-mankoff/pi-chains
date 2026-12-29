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
 * A mark is per account, not per model (GLOSSARY.md, `Account`): models on one account share
 * its limit. The exceptions are OpenCode Go and Token Harbor logins, which each have two limits:
 * OpenCode Go's paid Go limit and the free-model limit, whose models' ids end in "-free", and
 * Token Harbor's Pass allowance and the free allowance for models whose ids end in ":free".
 * A free model's used-up mark and retry are kept under "<account>:free", and the paid meter's
 * planned marks never reach it, so a paid-limit mark leaves the free models available and a
 * free-limit mark leaves the paid ones. When a request fails because the account has run out,
 * this extension marks that account used up in
 * ${XDG_STATE_HOME:-~/.local/state}/pi-chains/accounts.json, shared by every pi session on the
 * Mac, with the reset time the provider's message gives or twenty minutes when it gives none
 * (pi-chains-c9r: a Codex seat answered again 20 minutes after its mark).
 * It then continues the session from agent_before_settle, so the next request goes to the next
 * seat or the next entry of the Chain. An expired mark is ignored.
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
 * A mark also records when the account was last tried. A used-up account whose mark is at least
 * RETRY_AFTER old is due a retry: the first request that reaches it claims the retry by writing
 * its triedAt to now before the request goes out, so other sessions skip it for RETRY_AFTER. A
 * request that answers removes the mark. One that runs out again marks the account afresh. So a
 * plan upgrade or an early reset is noticed within RETRY_AFTER, with no step from the person.
 *
 * An account can also carry a planned mark, which means its 5-hour window is nearly spent rather
 * than spent. Every Claude and Codex answer reports that window through pi's after_provider_response
 * event: Claude through pi-claude-bridge's anthropic-ratelimit-unified headers (5h-utilization as a
 * fraction, 5h-reset), Codex through its x-codex primary and secondary headers, where the 5-hour
 * window is the one whose length is 300 minutes, never the one in a named position. OpenCode Go
 * reports no usage in its response headers, and the opencode.allowance field each of its responses
 * carries is only that one request's share of the monthly allowance in dollars, with no cumulative
 * rolling percent and no reset time. It cannot say how much of the 5-hour window is spent across
 * every session on every Mac. Its usage service (GET https://opencode.ai/inference/go/v1/usage)
 * publishes exactly that — a rolling meter of percent spent and resetsAt beside the weekly and
 * monthly ones. An OpenCode Go answer starts one fetch of that service, with the account's own
 * key, and its rolling and weekly meters are read (the monthly one never is): the rolling
 * reading writes the planned mark below, and the weekly one is read only so the footer status
 * can show whichever window is more used. The fetch never blocks the answer: pi awaits this
 * event before the answer streams. The fetch runs beside it with a 5-second timeout, at most
 * once a minute per account. The rolling reading writes the planned mark whenever it arrives,
 * taking effect on the session's next request. A slow or hung service delays nothing, and Escape is
 * never held up by it. Everything the reading needs is captured from the handler's ctx while it
 * is live, session shutdown aborts the fetch, and the chain that applies it cannot throw. A
 * reading that arrives after its session was disposed never crashes the process. The fetch is still the one extra request this reading costs. The
 * service is the only source that gives the rolling percent. An account is an OpenCode Go account by
 * its models' base URL, which starts with https://opencode.ai/inference/go/ (the models on this
 * Mac use /openai/v1, /anthropic, /google/v1beta and /systemone/v1 under it), never by its name
 * or its API, since its models speak several APIs. Such an account is read only through the usage
 * service, never through the Claude or Codex header path. An answer with no reading — no key, a
 * failed fetch, no rolling or weekly meter — changes nothing
 * and reports nothing, as an answer with no usage headers does for Claude and Codex. The one
 * exception is the footer status below, which says the account's usage is unknown.
 *
 * A Token Harbor login is known the same way, by its models' base URL starting with
 * https://tokenharbor.ai/, never by its name. Token Harbor does not document the wording of
 * its refusal when a Pass's allowance is spent, so when a request on one of its logins fails
 * this extension reads Token Harbor's free allowance check (GET
 * https://tokenharbor.ai/api/cli/free-tier with the login's key): plan_exhausted says the Pass
 * allowance is spent, exhausted the separate free allowance for models whose id ends in
 * ":free", and reset_at when both come back. If the allowance the failed model draws on is
 * spent, that allowance alone is marked used up until reset_at and the Chain falls to its next
 * seat or entry as for any usage limit; otherwise, or when the check cannot be read, a refusal
 * in the observed does-not-exist or lack-access wording marks that login and model unavailable
 * (below), and any other failure stays an ordinary one. The check is made only after a failed
 * request, never for the footer or on a timer: the footer reads Token Harbor's weekly use from
 * usage-bar's file, as it does for every login usage-bar covers. A refusal whose code
 * model_not_in_plan marks
 * nothing, because the Pass is fine: the Chain falls to its next seat or entry, one plain line
 * says the model is not included in the person's Token Harbor plan (once per model per
 * process), and that model on that login is skipped for the rest of the process, until the
 * Chains file changes or pi restarts. Token Harbor's two 402 refusals are told apart by their
 * code, never by their shared status.
 *
 * The pane publishes one footer status under the key chains-usage, describing whatever model
 * the pane is using at that moment: the account's name, how much of one of its windows is spent
 * in percent and when that window resets ("claude-bridge 5h 42% · resets 19:30"), colored
 * green, orange or red by how full the window shown is, or "<account> 5h usage unknown" in
 * gray when the account is known but no reading for it is still ahead of its reset time. The
 * window shown is the one more used at that moment — the weekly one (named "wk") when its
 * percent used is higher than the five-hour one's (named "5h"), otherwise the five-hour one,
 * so a tie and an unknown weekly reading each keep the five-hour text. A reset more than a day
 * away also names its weekday ("resets Thu 19:30"); one within a day shows only the time. The
 * choice is made again each time the text is published, so the shown window changes as the
 * readings change. Weekly readings come from the same sources as five-hour ones: usage-bar's
 * file (its weekly item) while the file is current, otherwise the 7-day headers of a Claude
 * answer, the 10,080-minute window of a Codex answer, or OpenCode Go's weekly meter. Planned
 * moves keep following the five-hour window alone; a weekly reading never writes a planned
 * mark. The account follows the model in use. On a Chain role the two footer texts change
 * together at the moment the router sends a request to a seat: where the router chooses the
 * seat, before the request goes out, it records the session's serving seat — role, login,
 * model and thinking level, keyed by session id so sessions sharing a process never show each
 * other's seat. That one record is written on every routed request for the Chain role the
 * session is on, in every mode (terminal, print, JSON and RPC), though only a terminal session
 * publishes the texts. A direct request an extension makes for a role the session is not on —
 * the pane is on another role or on a hand-picked model — leaves the record and both texts
 * untouched. Both texts are then published from the record, on a first request, a fall to
 * another seat in the middle of a turn and a climb back up the Chain alike, whether or not the
 * login's provider reports its response, which the Muse Code and Antigravity bridges never do.
 * Between requests both texts keep naming the last seat used, and when every seat of a Chain
 * fails both keep naming the last one tried, until another model or role is selected.
 * Selecting one clears the record, and on a Chain role a predicted seat then takes its place
 * in the same record: the seat the next request would go to, by the same choice the router
 * makes for a new message from the person, skipping used-up and planned accounts, stored as
 * predicted so the record tells it from a seat a request was really sent to, and never taking
 * a session's turn on a group of logins. The router's choice replaces the prediction as soon
 * as a request goes out. A usage reading is credited to the login whose answer carried it, and a
 * late reading for an earlier login never changes the login shown; a login with no reading
 * shows usage unknown, as below. Before the first routed request the account is the one the
 * Chain would send that request to, by that same choice; the predicted seat is set at session
 * start and on a model switch, before any request goes out, and both texts are published from
 * it — the model text's form below decides when its arrow shows. For a model picked by hand the
 * account is the model's provider, when pi-chains can map the model to an account: a Claude or
 * Codex API, a Muse Code API, an OpenCode Go base URL, or Antigravity. A Muse Code login has no
 * usage pi-chains can read (Meta offers no usage endpoint), so its footer reads usage unknown
 * in gray; Antigravity shows usage unknown until a later reading covers it. An answer on such a
 * hand-picked model records its reading exactly as a routed answer does — Claude or Codex
 * headers, or the OpenCode Go usage check — into the same per-account readings, so it shows its
 * percent after it answers and its five-hour reading feeds the planned marks below. A model
 * pi-chains cannot map to an account, no model, and a Chain with no account that may take the
 * next request clear the status rather than leave a stale account showing. The planned move
 * reads the account's five-hour reading,
 * recorded before either it or the status uses it, so they never disagree on that window.
 * Publishing the status adds no provider request of its own. The numbers are the ones an
 * answer already carried (OpenCode Go's are the usage check this extension already makes).
 * When the reset time of the window a status shows passes, that window turns unknown until a
 * new reading arrives, and the text falls back to the other window's reading when it has one,
 * else to unknown. Only a TUI session publishes — a
 * session with no interface (print or RPC mode) publishes nothing and is not failed by it —
 * because chains draws no footer itself. Pi shows the status on its own third footer line,
 * and a footer add-on can place the chains-usage key wherever it likes.
 *
 * Beside it, the pane publishes a second footer status under the key chains-model: the whole
 * model display pi's own footer shows, as plain text in gray — "(chain) pm" for the role alone
 * when the conversation holds no successful answer yet and when no seat may take a request,
 * "(chain) pm → claude-opus-5-5 • high" once a request has gone to that seat (the arrow names
 * the serving seat's model and thinking level, published from the same record as the usage text
 * at the moment the router sends the request, so a fallback or a climb replaces it then, in the
 * middle of a turn as much as at its end, and the last seat tried stays named when every seat
 * fails). Before any request, the arrow instead names the predicted next seat — its model and
 * thinking level — when the conversation already holds a successful answer, whichever role or
 * hand-picked model gave it, including on a role that has not itself answered yet; with no such
 * answer the role stands alone until the first request goes out, while the usage text beside it
 * already names the predicted seat's login. "(provider) model • <level>" is the form for a model
 * picked by hand, with "• thinking off" for a reasoning model at the off level. It updates at
 * session start, on a model switch and a thinking-level change, when the router sends a request
 * to a seat, before each run and at each turn's end — publishing from the serving seat record,
 * predicted or routed, rather than from the latest successful answer. With no
 * model it clears the status, and only a TUI session publishes it, as the usage status does.
 * pi-chains still draws no footer: a footer add-on places the chains-model key wherever it likes.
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
 * the $10/month plan. A reading at or above that threshold writes a
 * planned mark for that account into the same shared file,
 * under "planned", with the reset time the reading gives. A later reading below the threshold, or
 * the reset time passing, clears it. The router treats an account with a planned mark as unable to
 * take a request while any other seat or entry of the Chain can — falling, the climb back and
 * staying on a new message from the person all skip it — but a request inside the running turn
 * (a continuation after a tool result, a retry, or a direct request) stays on the seat that
 * answered last even when that account carries a planned mark. The turn finishes on the account
 * that answered last. An account with nowhere else to go keeps working. A planned mark gets no
 * retry probe, and a used-up mark on the same account takes precedence over it. Weekly and
 * monthly windows are never read here, and accounts on other APIs keep today's behaviour.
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
 * Every routing decision is also written to one routing log shared by every pi session on the
 * Mac, beside the accounts file: ${XDG_STATE_HOME:-~/.local/state}/pi-chains/routing.jsonl. One
 * JSON line a routing event: a fall after an account ran out, a fall after any other error, a climb
 * back on any request but a pi retry (the line names the request's reason), a mark set, a mark
 * cleared, a planned mark set, a planned mark cleared, a planned move, a retry probe claimed, a
 * resume timer set, a resume fired, an unavailable mark set, an unavailable mark cleared and a Chains
 * file re-read that validated.
 * Each line names the time, the event, the session, the role, the account and model the session
 * left and the account and model it moved to, and the reset time when there is one. Lines older
 * than 30 days are dropped when the log is written. Appending holds a lock beside the log, so
 * sessions in different pi processes neither lose nor interleave each other's lines. A write
 * that fails is reported once, as a failed accounts write is, and never stops a request.
 *
 * A seat whose provider refuses its model with the exact wording model '<id>' does not exist or
 * you lack access, case-insensitively and naming that seat's own model where an id is present, is
 * no ordinary failure: this extension marks that one login and model unavailable in the same
 * shared accounts file, in its own "unavailable" map beside the used-up marks and with the time
 * the seat was last tried, writes the provider's original refusal text only as the reason on its
 * routing-log line beside the mark, and continues the session on the next seat or entry without the
 * five-minute cooldown for that seat. If that mark cannot be written, the failure is reported
 * once and the refusal falls as an ordinary failure instead, with the cooldown, so the
 * continuation cannot reselect the refused seat. Every session on this Mac then skips that seat when
 * choosing where a request goes — at the first routing of a request, in the fall after an error, on a
 * planned move, on a climb back and in the footer's next-account preview — while the same login's
 * other models and the same model's other seats stay usable. Fifteen minutes after the seat was last
 * tried it comes back through the same retry shape a used-up account uses: the first request that
 * reaches it writes its try time to the shared file before the request goes out, claiming the probe,
 * so every other session keeps skipping the seat while the claim stands; a successful probe removes
 * the mark (an unavailable_mark_cleared line) and later sessions use the seat again, and a failed
 * probe leaves the seat marked with the claimed try time, due again fifteen minutes after that try.
 * A planned move never lands on a marked seat and neither does the footer's preview name one, claim
 * or no claim: neither is the request that claims the probe, and a request carrying a planned move
 * does not claim one on the way to its destination. A role whose every seat is marked unavailable
 * stops with the same used-up stop the router throws when every entry is used up, naming each
 * marked seat, and an unavailable mark sets no resume timer of its own: the next request after
 * the probe interval may claim a probe, while a used-up mark in the same role keeps its
 * reset-time resume. Restarting pi does not clear a mark, and editing
 * the Chains file does not clear one either. The first time in a pi process that seat choice skips a
 * marked seat, claims its retry probe, or a refusal first marks the seat, one plain warning line
 * names the role, the unavailable login and model, that its provider refused it as
 * does-not-exist or lack-access, and the next seat or model taking over (or that every seat in the
 * role is unavailable, when none can take the request); the announced set lives only in that
 * process, so a repeat in the session adds no further warning line for that seat, even after a
 * successful probe clears the mark and a later refusal marks the seat again, and a fresh session
 * shows the line again. The warning
 * wording is not one pi's retry rules retry. A refusal naming a different model,
 * any other wording and every ordinary failure mark no seat unavailable. On a Token Harbor seat
 * its model-not-in-plan code keeps precedence over this classification, and its spent-allowance
 * check keeps its own, so such a refusal gains no unavailable mark.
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
 * slashes. An entry with "seats" names the model alone, because every seat serves it. The
 * accounts file is a JSON object whose "accounts" holds each used-up provider, when it resets
 * and when it was last tried, { "accounts": { "codex-a": { "resetsAt": "...", "triedAt": "..." } } },
 * whose "planned" holds each account past its 5-hour threshold, when that window resets and the
 * reading that marked it, { "planned": { "codex-a": { "resetsAt": "...", "utilization": 95 } } },
 * whose "unavailable" holds each login and model its provider refused as does-not-exist or
 * lack-access, with when the seat was last tried,
 * { "unavailable": { "test/alpha": { "triedAt": "..." } } }, and whose "seatTurns" counts the
 * sessions that have started on a seat. A mark with no triedAt was written before triedAt
 * existed, and counts as tried long ago.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	ACCOUNTS_KEY,
	ANTHROPIC_API,
	CLAUDE_APIS,
	CLAUDE_BRIDGE_API,
	CODEX_API,
	MUSE_CODE_API,
	OPENCODE_GO_BASE_URL_PREFIX,
	TIER_APIS,
	defaultMoveAtPercent,
	errorMessage,
	isObject,
	isPercent,
	isPathSegment,
	mergeProjectChains,
	ownerRepoOfOrigin,
	parseStoredChains,
	projectChainsPath,
	readJsonObject,
} from "../lib/chains-rules.mjs";
import type { ChainEntry, JsonObject, ParsedStoredChains, THINKING_LEVELS } from "../lib/chains-rules.mjs";
import type {
	AgentBeforeSettleEvent,
	AgentBeforeSettleEventResult,
	AgentSettledEvent,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeProviderRequestEvent,
	ExtensionAPI,
	ExtensionContext,
	ExtensionMode,
	InputEvent,
	InputEventResult,
	ModelSelectEvent,
	ModelRouteReason,
	SessionStartEvent,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";

type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * One entry of a Chain (GLOSSARY.md): one model at one thinking level, reached through one or
 * more seats. A plain entry has one seat, its provider; a seat group has one account per seat.
 */
type Entry = ChainEntry;

type Chain = Array<Entry>;

type Chains = Record<string, Chain>;

/** Where one seat sits in a Chain: the entry, and the seat within it. */
type SeatRef = { entry: number; seat: number };

/** When an account's usage comes back, and when a session last tried it, in epoch milliseconds. */
type Mark = { resetsAt: number; triedAt?: number };

type Marks = Record<string, Mark>;

/** An account past its 5-hour move threshold: when the window resets, and the reading in percent that marked it. */
type PlannedMark = { resetsAt: number; utilization?: number };

/** When a seat its provider refused was last tried, in epoch milliseconds. An unavailable mark carries no reset time, because the provider names none. */
type UnavailableMark = { triedAt?: number };

type UnavailableMarks = Record<string, UnavailableMark>;

type PlannedMarks = Record<string, PlannedMark>;

/** The shared accounts file: the used-up marks, the planned marks, the unavailable marks and the seat turns, plus any fields a later version keeps. */
type SharedFile = JsonObject;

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

/** Each account's move threshold in percent, from the Chains file's reserved "accounts" key: accounts it does not name keep their provider's default. */
type MoveThresholds = Record<string, number>;

/** The wall clock a time zone shows at an instant, in pieces. */
type ZoneParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/** A retry a session claimed: its account, and the triedAt it wrote to the shared file. seatKey is set when the claim also covers a marked seat's probe, naming that seat by login and model. */
type Claim = { account: string; triedAt: number; seatKey?: string };

/** What a session keeps on its branch between requests: its turn at the seats, and the retry or probe it claimed. */
type RouterState = { turn?: number; claim?: Claim };

/** The service tier Codex fast mode sends a request at: the only tier pi-chains ever sets. */
type ServiceTier = "priority";

/** The request the router last sent: its role, account, model, the API and base URL its models use, and the tier it goes out at, if any. */
type RoutedRequest = { role: string; account: string; model: string; api: string; provider: string; baseUrl: string; serviceTier: ServiceTier | undefined };

/** The request the router last sent, kept where the response handler can attribute a reading to it. */
type LastRoutedHolder = { current: RoutedRequest | undefined };

/**
 * The seat a session's footer texts name: its role, the login (the seat's provider name as the
 * Chains file writes it), the model (its id, with no provider) and the Chain entry's thinking
 * level. The router records it when it chooses the seat, before the request goes out, and both
 * footer texts are published from it from then on, so they name the same seat whether or not the
 * login's provider reports its response. Before any request, the seat the next request would go
 * to is predicted at session start and on a switch to the role and stored in this same value,
 * with `predicted` set so the record tells a prediction from a seat a request was really sent
 * to; the router's choice replaces it as soon as a request goes out. One value per session,
 * keyed by session id, so sessions sharing a process never show each other's seat.
 */
type ServingSeat = { role: string; login: string; model: string; thinking: ThinkingLevel; predicted: boolean };

/** Each session's serving seat, by session id: written where the router chooses a seat for the role the session is on and where the next seat is predicted for that role, and cleared when another model or role is selected. */
const servingSeats = new Map<string, ServingSeat>();

/** The session's serving seat, when `model` is the Chain role it was recorded for. */
const servingSeatOf = (sessionKey: string, model: { provider: string; id: string }): ServingSeat | undefined => {
	const serving = servingSeats.get(sessionKey);

	return serving && model.provider === "chain" && model.id === serving.role ? serving : undefined;
};

/**
 * One usage window's reading: how much of the window is spent, in percent, and when it resets.
 * `color` is the ANSI color the footer draws it in when the reading names one, as usage-bar's
 * file does; undefined draws the band the percent falls in.
 */
type WindowReading = { percent: number; resetsAt: number; color?: string };

/**
 * One 5-hour reading: a window reading plus `threshold`, the planned-move percent it is judged
 * against. Planned moves keep following the five-hour window alone.
 */
type FiveHourReading = WindowReading & { threshold: number };

/**
 * One weekly (7-day) reading: a window reading with no move threshold. It never writes a
 * planned mark and is read only so the footer status can show whichever window is more used.
 */
type WeeklyReading = WindowReading;

/** Both windows one provider answer (or usage check) reports, each read on its own so either can be absent without losing the other. */
type AnswerReadings = { fiveHour: FiveHourReading | undefined; weekly: WeeklyReading | undefined };

/**
 * The footer status key this extension publishes its usage under: pi shows it on its
 * own third footer line, and a footer add-on that places status keys (such as pi-footer)
 * finds it by this key alone. The text is plain text with its own ANSI color.
 */
const USAGE_STATUS_KEY = "chains-usage";

/**
 * The footer status key this extension publishes its model display under: the whole display
 * pi's own footer shows today, such as "(chain) pm → claude-opus-5-5 • high". A footer add-on
 * that replaces pi's footer finds it by this key alone and places it where pi's footer did.
 * The text is plain text in gray, the way pi's footer dims the display it replaces.
 */
const MODEL_STATUS_KEY = "chains-model";

/** ANSI escapes for the status text: a fg color by band, gray for unknown, and the reset that ends either. Orange has no standard ANSI code, so it takes the 256-color palette's. */
const ANSI_RESET = "\u001b[0m";
const ANSI_GREEN = "\u001b[32m";
const ANSI_ORANGE = "\u001b[38;5;208m";
const ANSI_RED = "\u001b[31m";
const ANSI_GRAY = "\u001b[90m";

/** One seat a routing line names: the account a session reached a model through, and the model. */
type RoutingSeat = { account: string; model: string };

/** The kind of routing event one log line records: a fall, a climb back, a mark set or cleared, a planned mark set or cleared, a retry probe, a resume timer set or fired, or a Chains file re-read that validated — its reason naming any roles the re-read added or removed when it re-registered them. */
type RoutingEventKind =
	| "climb_back"
	| "fall_after_error"
	| "fall_after_usage_limit"
	| "mark_cleared"
	| "mark_set"
	| "planned_mark_cleared"
	| "planned_mark_set"
	| "planned_move"
	| "retry_probe"
	| "resume_fired"
	| "resume_timer_set"
	| "chains_reloaded"
	| "unavailable_mark_cleared"
	| "unavailable_mark_set";

/** One routing log line: one routing event, with the session, role and seats it moved between. */
type RoutingLine = {
	time: string;
	event: RoutingEventKind;
	session: string | null;
	role: string;
	from: RoutingSeat | null;
	to: RoutingSeat | null;
	reason?: string;
	resetsAt?: string;
	utilization?: number;
	serviceTier?: ServiceTier;
};

/**
 * What one routing event's caller knows: the event's kind and the seats it moved between. It
 * carries the mode and session id read from the caller's ctx, never the ctx itself, so a
 * routing line written after that ctx went stale (a usage reading applied when it arrives,
 * after the session was disposed) still names its session and never throws.
 */
type RoutingEventDetails = {
	event: RoutingEventKind;
	role: string;
	mode: ExtensionMode | undefined;
	session: string | null;
	from: RoutingSeat | null;
	to: RoutingSeat | null;
	reason?: string;
	resetsAt?: number;
	utilization?: number;
	serviceTier?: ServiceTier;
};

/**
 * The mode and session id read from a handler's ctx while it is still live, held as plain values
 * because the ctx may be stale by the time they are used: a usage reading applied when its fetch
 * arrives, after the session was disposed, when any use of that ctx throws. These never throw,
 * so a late reading may still write its planned mark — it belongs to the account, not the session.
 */
type CapturedContext = { mode: ExtensionContext["mode"] | undefined; session: string | null };

/**
 * How far ahead an account is marked when its usage-limit message names no reset time. Twenty minutes:
 * Bead pi-chains-c9r saw a Codex seat marked for the one-hour default answer again 20 minutes later,
 * so an hour outlived the outage by 40 minutes. The 15-minute retry (RETRY_AFTER) still probes sooner.
 */
const DEFAULT_RESET = 20 * 60 * 1000;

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

/** How long a routing line stays in the log: lines older than this are dropped when the log is written. */
const ROUTING_LOG_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

/** The longest delay one setTimeout accepts (about 24.8 days): a reset further out re-arms itself when this runs out. */
const MAX_TIMER_MS = 2_147_483_647;

/** How long a writer waits to take the routing log's lock before appending without it, so its line is not lost. */
const ROUTING_LOG_LOCK_WAIT_MS = 10_000;

/** How old the routing log's lock must be before a writer takes it as abandoned and removes it. */
const ROUTING_LOG_LOCK_STALE_MS = 10_000;

/**
 * How long a used-up account is skipped after it was last tried. Fifteen minutes: a plan upgrade or an
 * early reset is noticed within that time, and a trial that runs out again waits as long before the next.
 * Not a setting: the Human chose the number.
 */
const RETRY_AFTER = 15 * 60 * 1000;

/** The service tier Codex fast mode sends a request at, on either API that takes one. */
const PRIORITY_TIER: ServiceTier = "priority";

/** The tier an entry goes out at: the priority tier when it asks for fast mode on an API that takes one, and no tier otherwise. */
const serviceTierOf = (entry: Entry, api: string | undefined): ServiceTier | undefined =>
	entry.fast === true && api !== undefined && TIER_APIS.has(api) ? PRIORITY_TIER : undefined;

/** How long an OpenCode Go usage fetch may run before it is aborted and its reading dropped: a slow service never delays a session. */
const OPENCODE_GO_USAGE_TIMEOUT_MS = 5000;

/** How often at most one account's usage service is fetched, in this pi process: answers in a tool loop do not each spend a fetch. */
const OPENCODE_GO_USAGE_INTERVAL_MS = 60_000;

/** When each account's usage service was last fetched, in this pi process, keyed by account. */
const openCodeGoUsageFetchedAt = new Map<string, number>();

/**
 * The usage fetches in flight, by the session that started each. Aborted on session shutdown,
 * so a print-mode run whose last answer started a slow fetch exits at once instead of being
 * held open by the fetch's socket (or its stand-in) until the fetch's own timeout, and a
 * reading from a finished session is dropped rather than applied through its stale ctx.
 */
const pendingOpenCodeGoUsageFetches = new Map<string, Set<AbortController>>();

/** Abort one session's usage fetches still in flight: that session is gone, so its fetches are dropped and hold nothing open. */
const abortPendingOpenCodeGoUsageFetches = (sessionKey: string): void => {
	const pending = pendingOpenCodeGoUsageFetches.get(sessionKey);

	pendingOpenCodeGoUsageFetches.delete(sessionKey);

	if (pending === undefined) {return;}

	for (const controller of pending) {controller.abort();}
};

/**
 * OpenCode Go's usage service: the only source that publishes its rolling 5-hour percent spent
 * and reset time across every session on every Mac, beside the weekly and monthly meters.
 */
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

/** Token Harbor's base URL prefix: a Token Harbor login is known by its models' base URL, never by its name. */
const TOKEN_HARBOR_BASE_URL_PREFIX = "https://tokenharbor.ai/";

/** Token Harbor's free allowance check: read-only and free, called only after a failed request on one of its logins. */
const TOKEN_HARBOR_ALLOWANCE_URL = "https://tokenharbor.ai/api/cli/free-tier";

/** How long Token Harbor's allowance check may take before it is dropped: a slow check never holds a turn past this. */
const TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS = 5000;

/** Token Harbor's refusal code for a model the person's Pass does not include. Its other 402 refusal, a spent Pass, is told apart by its own code, never by the shared status. */
const TOKEN_HARBOR_MODEL_NOT_IN_PLAN_CODE = "model_not_in_plan";

/**
 * The code Token Harbor's refusal names in its JSON body, read by pattern so the body's nesting
 * does not matter. Undefined when the body names none. The HTTP status is never read: both of
 * Token Harbor's refusals are 402.
 */
const tokenHarborErrorCode = (message: string): string | undefined => /"code"\s*:\s*"([^"]+)"/.exec(message)?.[1];

/**
 * Whether a refusal is the observed muse-sdk wording for a model the login cannot use: model
 * '<id>' does not exist or you lack access, case-insensitively. Where the wording carries an id,
 * the id must name this seat's own model; a refusal naming a different model, and every other
 * wording, is not this refusal and stays an ordinary failure. No other provider's wording is
 * classified here.
 */
const isUnavailableRefusal = (message: string, model: string): boolean => {
	const match = /model\s+(?:'([^']+)'\s+)?does not exist or you lack access/i.exec(message);

	return match !== null && (match[1] === undefined || match[1].toLowerCase() === model.toLowerCase());
};

/** The reported length of the 5-hour window, in minutes, by which Codex names it. */
const FIVE_HOUR_WINDOW_MINUTES = 300;

/** How far ahead a 5-hour reading without a readable reset time puts the reset: one window from the reading. */
const FIVE_HOUR_MS = FIVE_HOUR_WINDOW_MINUTES * 60 * 1000;

/** The reported length of the 7-day (weekly) window, in minutes, by which Codex names it. */
const WEEKLY_WINDOW_MINUTES = 10_080;

/** How far ahead a weekly reading without a readable reset time puts the reset: one window from the reading. */
const WEEK_MS = WEEKLY_WINDOW_MINUTES * 60 * 1000;

/** One day in milliseconds: a reset further than this away names its weekday in the footer status. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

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

/** The Mac's used-up account marks: one file for every pi session, whatever its agent folder. */
const accountsPath = (): string =>
	join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "pi-chains", "accounts.json");

/** The Mac's routing log: one file beside the accounts file, shared by every pi session. */
const routingLogPath = (): string => join(dirname(accountsPath()), "routing.jsonl");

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
 * The final usage-limit messages the providers send (tests/fixtures/usage-limits.json has the
 * recorded ones and where they came from). A rate-limit warning such as Claude's
 * "Claude subscription rate limit reached (five_hour) — resets at 7:30:00 PM" is not here:
 * the bridge sends it before the account is used up, and pi retries it normally.
 */
const USAGE_LIMIT_MESSAGES: Array<RegExp> = [
	// Codex's "The usage limit has been reached", and OpenCode Go's "Monthly usage limit reached".
	/usage limit/i,
	// claude-bridge's final message.
	/quota exceeded/i,
	/spend limit/i,
	// The Antigravity bridge's final message when the Gemini plan's weekly quota runs out. agy
	// also sends a bare RESOURCE_EXHAUSTED for problems that are not the person's quota, which
	// stays an ordinary failure: only this wording names a quota that ran out.
	/Antigravity quota exhausted/i,
	// Meta's Muse Code plan, reached through pi-muse-subscription: its 5-hour and weekly
	// allowances are one account-wide quota. The bridge passes Meta's text on as the request's
	// error message, with the reset as an ISO time in the text when it names one; a plain
	// "Rate limit exceeded." and the bridge's "Muse Code is not signed in" stay ordinary failures.
	/Subscription quota exhausted/i,
	// The error types in pi-ai's NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN, and the
	// available-balance text its comment names for OpenCode Go's rolling and weekly limits.
	/GoUsageLimitError|FreeUsageLimitError|available balance/i,
];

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

/** The suffix of the key a login's free-model limit is marked under, for OpenCode Go and Token Harbor alike. */
const FREE_LIMIT_SUFFIX = ":free";

/** Whether a limit key is a login's free-model limit, the ":free" key, rather than the login's own. */
const isFreeLimitKey = (key: string): boolean => key.endsWith(FREE_LIMIT_SUFFIX);

/** What the limit key needs of pi's model registry: the base URL of an account's model. */
type ModelLookup = { find(provider: string, id: string): { baseUrl?: string } | undefined };

/**
 * The key a model's usage limit is marked under. Every account has one limit for all its models, so
 * its key is its name; OpenCode Go and Token Harbor each have two, the paid (or Pass) limit and the
 * free-model limit, so their free models are marked under "<account>:free" and leave the paid key
 * alone, and the paid models leave the free key alone. A login's kind is its models' base URL,
 * never its name: OpenCode Go's free models' ids end in "-free", Token Harbor's in ":free".
 */
const limitKeyOf = (registry: ModelLookup, account: string, model: string): string => {
	const baseUrl = registry.find(account, model)?.baseUrl ?? "";

	const freeModel =
		(baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX) && model.endsWith("-free")) ||
		(baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX) && model.endsWith(FREE_LIMIT_SUFFIX));

	return freeModel ? `${account}${FREE_LIMIT_SUFFIX}` : account;
};

/** A limit key in words: an account's name, or "<account>'s free-model limit" for its ":free" key, which is no account. */
const limitLabel = (key: string): string => (isFreeLimitKey(key) ? `${key.slice(0, -FREE_LIMIT_SUFFIX.length)}'s free-model limit` : key);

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

// One report per process, so a broken file does not fill a Run's log on every request.
const reported = new Set<string>();

/**
 * Report a problem once, unless the session runs in the TUI: a mid-session stderr write lands
 * where the cursor is, over the input box, until the next render wipes it, while the
 * display:true chat message already tells the TUI user. Print, json and rpc keep stderr, their
 * only channel. A skipped TUI report is not marked, so a later session in another mode still
 * reports it.
 */
const reportOnce = (problem: string, mode?: ExtensionMode): void => {
	if (mode === "tui") {return;}

	if (reported.has(problem)) {return;}

	reported.add(problem);
	console.error(problem);
};

/**
 * Report a problem where the session can see it: a warning line in the pane in the TUI,
 * where a mid-session stderr write would land over the input box, and stderr in print,
 * json and rpc sessions.
 */
const reportWarning = (problem: string, ctx: ExtensionContext): void => {
	if (ctx.mode === "tui") {
		try {
			ctx.ui.notify(problem, "warning");
		} catch {
			// A report that cannot be shown never stops the request.
		}

		return;
	}

	console.error(problem);
};

/** Read the accounts file's unparsed contents, so a write keeps any other fields in it. */
const readAccountsFile = (mode?: ExtensionMode): SharedFile => {
	const read = readJsonObject(accountsPath());

	if (!("problem" in read)) {return read.file;}

	reportOnce(`chains: ${read.problem}; treating every account as having usage`, mode);

	return {};
};

/**
 * One account's mark from the file, or undefined when the value is not a readable reset time. A mark
 * whose triedAt is missing or unreadable has no triedAt, so it counts as tried long ago.
 */
const readMark = (value: unknown): Mark | undefined => {
	if (!isObject(value) || typeof value.resetsAt !== "string") {return undefined;}

	const resetsAt = Date.parse(value.resetsAt);

	if (!Number.isFinite(resetsAt)) {return undefined;}

	const triedAt = typeof value.triedAt === "string" ? Date.parse(value.triedAt) : Number.NaN;

	return { resetsAt, triedAt: Number.isFinite(triedAt) ? triedAt : undefined };
};

const marksOf = (file: SharedFile) => {
	const marks: Marks = {};

	if (isObject(file.accounts)) {
		for (const [account, value] of Object.entries(file.accounts)) {
			const mark = readMark(value);

			if (mark !== undefined) {marks[account] = mark;}
		}
	}

	return marks;
};

const isUsedUp = (marks: Marks, account: string, now: number): boolean =>
	marks[account] !== undefined && marks[account].resetsAt > now;

/** One account's planned mark from the file, or undefined when the value is not a readable reset time. */
const readPlannedMark = (value: unknown): PlannedMark | undefined => {
	if (!isObject(value) || typeof value.resetsAt !== "string") {return undefined;}

	const resetsAt = Date.parse(value.resetsAt);

	if (!Number.isFinite(resetsAt)) {return undefined;}

	const utilization = typeof value.utilization === "number" && Number.isFinite(value.utilization) ? value.utilization : undefined;

	return utilization === undefined ? { resetsAt } : { resetsAt, utilization };
};

const plannedMarksOf = (file: SharedFile) => {
	const planned: PlannedMarks = {};

	if (isObject(file.planned)) {
		for (const [account, value] of Object.entries(file.planned)) {
			const mark = readPlannedMark(value);

			if (mark !== undefined) {planned[account] = mark;}
		}
	}

	return planned;
};

/** One seat's unavailable mark from the file, or undefined when the value is not a readable mark. A mark whose triedAt is missing or unreadable has no triedAt, so it counts as tried long ago. */
const readUnavailableMark = (value: unknown): UnavailableMark | undefined => {
	if (!isObject(value)) {return undefined;}

	const triedAt = typeof value.triedAt === "string" ? Date.parse(value.triedAt) : Number.NaN;

	return Number.isFinite(triedAt) ? { triedAt } : {};
};

const unavailableMarksOf = (file: SharedFile) => {
	const unavailable: UnavailableMarks = {};

	if (isObject(file.unavailable)) {
		for (const [key, value] of Object.entries(file.unavailable)) {
			const mark = readUnavailableMark(value);

			if (mark !== undefined) {unavailable[key] = mark;}
		}
	}

	return unavailable;
};

/** Whether an account carries a planned mark whose 5-hour window has not yet reset. */
const isPlanned = (planned: PlannedMarks, account: string, now: number): boolean =>
	planned[account] !== undefined && planned[account].resetsAt > now;

/** Whether a mark was last tried at least RETRY_AFTER ago, or carries no readable try time and so counts as tried long ago. */
const isTriedLongAgo = (triedAt: number | undefined, now: number): boolean => triedAt === undefined || now - triedAt >= RETRY_AFTER;

/** Whether a used-up account is due a retry: it has not been tried in the last RETRY_AFTER. */
const isDue = (marks: Marks, account: string, now: number): boolean => {
	const mark = marks[account];

	if (mark === undefined || mark.resetsAt <= now) {return false;}

	return isTriedLongAgo(mark.triedAt, now);
};

/** Whether a request may go to an account now: it has usage, or it is used up but due a retry. */
const isAvailable = (marks: Marks, account: string, now: number): boolean =>
	!isUsedUp(marks, account, now) || isDue(marks, account, now);

/** Write text to a file in one move: a temporary file beside it, renamed over it, so no reader sees half of it. */
const writeFileInOneMove = (path: string, text: string): void => {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;

	writeFileSync(temp, text);
	renameSync(temp, path);
};

/** Replace the shared file in one move, so another agent never reads half of it. */
const writeSharedFile = (file: SharedFile): void => {
	writeFileInOneMove(accountsPath(), `${JSON.stringify(file, null, 2)}\n`);
};

/**
 * Mark one account used up, keeping the other accounts and fields, and dropping expired marks. The
 * request that ran out was a try, so the mark's triedAt is now and the next retry waits RETRY_AFTER.
 */
const markUsedUp = (account: string, resetsAt: number, mode?: ExtensionMode): void => {
	const file = readAccountsFile(mode);
	const accounts = isObject(file.accounts) ? { ...file.accounts } : {};
	const now = Date.now();

	for (const [key, value] of Object.entries(accounts)) {
		const mark = readMark(value);

		if (mark === undefined || mark.resetsAt <= now) {delete accounts[key];}
	}

	accounts[account] = { resetsAt: new Date(resetsAt).toISOString(), triedAt: new Date(now).toISOString() };
	writeSharedFile({ ...file, accounts });
};

/**
 * Mark one seat unavailable, keeping the other marks and fields. A seat with no mark, or with a
 * mark carrying no readable try time, gets the time its refusal settled as its triedAt: that
 * request was a try. A seat already marked with a try time keeps that triedAt, because a probe
 * claim wrote that time before the probe request went out, and a probe that fails with the same
 * refusal wording must leave the claimed try time standing: the seat is due again RETRY_AFTER
 * after the claim, not after its settlement.
 */
const markUnavailable = (key: string, mode?: ExtensionMode): void => {
	const file = readAccountsFile(mode);
	const unavailable = isObject(file.unavailable) ? { ...file.unavailable } : {};
	const existing = readUnavailableMark(unavailable[key]);

	unavailable[key] = { triedAt: new Date(existing?.triedAt ?? Date.now()).toISOString() };
	writeSharedFile({ ...file, unavailable });
};

/** Remove one account's mark, keeping the other accounts and fields: a request that answered proves usage. */
const clearMark = (account: string, mode?: ExtensionMode): boolean => {
	const file = readAccountsFile(mode);

	if (!isObject(file.accounts) || file.accounts[account] === undefined) {return false;}

	const accounts = { ...file.accounts };
	delete accounts[account];
	writeSharedFile({ ...file, accounts });

	return true;
};

/** Remove one seat's unavailable mark, keeping the other marks and fields: a request that answered proves the model is usable again. Returns whether a mark was removed, so the caller logs the clearing once. */
const clearUnavailableMark = (key: string, mode?: ExtensionMode): boolean => {
	const file = readAccountsFile(mode);

	if (!isObject(file.unavailable) || file.unavailable[key] === undefined) {return false;}

	const unavailable = { ...file.unavailable };
	delete unavailable[key];
	writeSharedFile({ ...file, unavailable });

	return true;
};

/**
 * Write one account's planned mark, keeping the other accounts, fields and planned marks and dropping
 * planned marks whose reset time has passed. Returns whether the account had no live planned mark
 * already, so the caller logs a mark being set once, not on every reading past the threshold.
 */
const setPlannedMark = (account: string, resetsAt: number, utilization: number, mode?: ExtensionMode): boolean => {
	const file = readAccountsFile(mode);
	const planned = isObject(file.planned) ? { ...file.planned } : {};
	const now = Date.now();

	const existing = readPlannedMark(planned[account]);
	const wasPlanned = existing !== undefined && existing.resetsAt > now;

	for (const [key, value] of Object.entries(planned)) {
		const mark = readPlannedMark(value);

		if (mark === undefined || mark.resetsAt <= now) {delete planned[key];}
	}

	planned[account] = { resetsAt: new Date(resetsAt).toISOString(), utilization };
	writeSharedFile({ ...file, planned });

	return !wasPlanned;
};

/**
 * Remove one account's planned mark, keeping everything else. Returns whether a live planned mark was
 * there to clear, so the caller logs a clearing once. A mark whose reset time has passed is already
 * cleared in effect — the router logs and drops it when it first finds it expired, before any
 * reading from that account can arrive — so this removes its entry without a line of its own.
 */
const clearPlannedMark = (account: string, mode?: ExtensionMode): boolean => {
	const file = readAccountsFile(mode);

	if (!isObject(file.planned) || file.planned[account] === undefined) {return false;}

	const wasPlanned = isPlanned(plannedMarksOf(file), account, Date.now());
	const planned = { ...file.planned };
	delete planned[account];
	writeSharedFile({ ...file, planned });

	return wasPlanned;
};

/**
 * Remove the planned marks whose reset time has passed, among the accounts named, keeping everything
 * else. Returns each expired mark with its account, so the caller writes one planned_mark_cleared
 * routing line per mark. The entries leave the shared file here, so no later session finds them
 * again and logs a second line for the same expiry.
 */
const clearExpiredPlannedMarks = (
	accounts: ReadonlySet<string>,
	mode?: ExtensionMode,
): Array<{ account: string; mark: PlannedMark }> => {
	const file = readAccountsFile(mode);

	if (!isObject(file.planned)) {return [];}

	const now = Date.now();
	const planned = { ...file.planned };
	const expired: Array<{ account: string; mark: PlannedMark }> = [];

	for (const account of accounts) {
		const mark = readPlannedMark(planned[account]);

		if (mark !== undefined && mark.resetsAt <= now) {
			expired.push({ account, mark });
			delete planned[account];
		}
	}

	if (expired.length === 0) {return [];}

	writeSharedFile({ ...file, planned });

	return expired;
};

/**
 * Claim a retry of a due account: its mark's triedAt becomes now, so the sessions that read the file
 * next skip the account for RETRY_AFTER. A write that fails is reported and the request still goes,
 * which costs one extra trial and never a session's work: the same trade takeTurn makes.
 */
const claimRetry = (account: string, now: number, mode?: ExtensionMode): Claim | undefined => {
	try {
		const file = readAccountsFile(mode);
		const accounts = isObject(file.accounts) ? file.accounts : {};
		const mark = accounts[account];

		if (!isObject(mark)) {return undefined;}

		writeSharedFile({ ...file, accounts: { ...accounts, [account]: { ...mark, triedAt: new Date(now).toISOString() } } });

		return { account, triedAt: now };
	} catch (error) {
		reportOnce(`chains: cannot claim a retry of ${account} in ${accountsPath()}: ${errorMessage(error)}`, mode);

		return undefined;
	}
};

/**
 * Claim a due probe of a marked seat: its mark's triedAt becomes now before the request goes out, so
 * the sessions that read the file next skip the seat for RETRY_AFTER, and a failed probe leaves the
 * claimed try time standing. Returns whether the claim was written. A write that fails is reported
 * and the request still goes, as for a claimed retry. */
const claimUnavailableRetry = (key: string, now: number, mode?: ExtensionMode): boolean => {
	try {
		const file = readAccountsFile(mode);
		const unavailable = isObject(file.unavailable) ? file.unavailable : {};
		const mark = unavailable[key];

		if (!isObject(mark)) {return false;}

		writeSharedFile({ ...file, unavailable: { ...unavailable, [key]: { ...mark, triedAt: new Date(now).toISOString() } } });

		return true;
	} catch (error) {
		reportOnce(`chains: cannot claim a probe of ${key} in ${accountsPath()}: ${errorMessage(error)}`, mode);

		return false;
	}
};

/** A turn, or a count of turns, as the shared file and the branch store it: a whole number from zero. */
const readTurn = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

/**
 * The Mac's count of sessions that started on a seat, and this session's turn at them. The
 * count lives in the shared file so sessions in different processes take turns; a session's
 * turn is the count's value before its own, and two seats give alternate turns. Two sessions
 * that start at the same instant can take the same turn, which costs a turn's evenness and
 * never a session's work.
 */
const takeTurn = (mode?: ExtensionMode): number => {
	const file = readAccountsFile(mode);
	const turns = readTurn(file.seatTurns) ?? 0;

	try {
		writeSharedFile({ ...file, seatTurns: turns + 1 });
	} catch (error) {
		reportOnce(`chains: cannot write the seat turns to ${accountsPath()}: ${errorMessage(error)}`, mode);
	}

	return turns;
};

/** The wall clock a time zone shows at an instant, in pieces. */
const zoneParts = (date: Date, timeZone: string): ZoneParts => {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	}).formatToParts(date);

	const part = (type: string): number => Number(parts.find((piece) => piece.type === type)?.value);

	return {
		year: part("year"),
		month: part("month"),
		day: part("day"),
		hour: part("hour"),
		minute: part("minute"),
		second: part("second"),
	};
};

/** How far the zone's clock is from UTC at an instant, in milliseconds. */
const zoneOffset = (date: Date, timeZone: string): number => {
	const parts = zoneParts(date, timeZone);

	return (
		Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) -
		Math.floor(date.getTime() / 1000) * 1000
	);
};

/** The instant at which the zone's clock reads this wall time. */
const zonedTime = (year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date => {
	const wall = Date.UTC(year, month - 1, day, hour, minute);
	let at = wall - zoneOffset(new Date(wall), timeZone);
	// A second pass lands the right side of a daylight-saving change.
	at = wall - zoneOffset(new Date(at), timeZone);

	return new Date(at);
};

/**
 * The time zone a message names in parentheses, when it names a real one, else this Mac's
 * zone: a parenthesis with a slash in it is not necessarily a time zone.
 */
const zoneOf = (message: string): string => {
	const local = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
	const named = /\(([A-Za-z]+\/[A-Za-z_+-]+)\)/.exec(message)?.[1];

	if (!named) {return local;}

	try {
		new Intl.DateTimeFormat("en-US", { timeZone: named });

		return named;
	} catch {
		return local;
	}
};

/** One letter of a reset length, d, h, m or s, in milliseconds. */
const unitMs = (unit: string): number => {
	switch (unit.toLowerCase()) {
		case "d": return 86_400_000;
		case "h": return 3_600_000;
		case "m": return 60_000;
		default: return 1000;
	}
};

/**
 * The length a message says usage comes back in, "resets in 1d 4h", "resets in 16h 9m" or
 * Antigravity's run-together "resets in 153h38m14s", in milliseconds: days, hours, minutes and
 * seconds in any combination. Undefined when it names none.
 */
const resetLengthOf = (message: string): number | undefined => {
	const named = /resets?\s+in\s+((?:\d+\s*[dhms](?![a-z])\s*)+)/i.exec(message)?.[1];

	if (!named) {return undefined;}

	let total = 0;

	for (const part of named.matchAll(/(\d+)\s*([dhms])(?![a-z])/gi)) {
		total += Number(part[1]) * unitMs(part[2]);
	}

	return total;
};

/** When usage comes back: the time or length the provider's message names, else DEFAULT_RESET from now. */
const resetAfter = (message: string, now: number): number => {
	// An ISO time in the text is exact, so it wins: Muse Code's refusal names its reset this way
	// ("Your usage window resets at 2026-12-20T19:36:00.000Z."), since its structured reset field
	// never reaches pi through the bridge.
	const iso = /resets?\s+at\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\b/i.exec(message)?.[1];

	if (iso !== undefined) {
		const at = Date.parse(iso);

		if (Number.isFinite(at)) {return at;}
	}

	const length = resetLengthOf(message);

	if (length !== undefined) {return now + length;}

	const clock = /resets?(?:\s+at)?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)/i.exec(message);

	if (!clock) {return now + DEFAULT_RESET;}

	const timeZone = zoneOf(message);
	const today = zoneParts(new Date(now), timeZone);
	const hour = (Number(clock[1]) % 12) + (clock[3].toLowerCase() === "pm" ? 12 : 0);
	const minute = Number(clock[2]);
	let at = zonedTime(today.year, today.month, today.day, hour, minute, timeZone);

	if (at.getTime() <= now) {at = zonedTime(today.year, today.month, today.day + 1, hour, minute, timeZone);}

	return at.getTime();
};

const isUsageLimit = (message: string): boolean => USAGE_LIMIT_MESSAGES.some((pattern) => pattern.test(message));

/** One header's number, by its lower-cased name: header names arrive in any case. */
const headerNumber = (headers: Record<string, string>, name: string): number | undefined => {
	const value = headers[name];

	if (value === undefined) {return undefined;}

	const number = Number(value);

	return Number.isFinite(number) ? number : undefined;
};

/**
 * When a window resets, from the value a provider sends for it — a header, for Claude and
 * Codex, or a usage meter, for OpenCode Go: epoch seconds (or epoch milliseconds, or a date
 * string), else one window from the reading (`windowMs`, the five-hour window by default, a
 * week for a weekly reading).
 */
const resetOf = (value: unknown, now: number, windowMs: number = FIVE_HOUR_MS): number => {
	const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;

	if (Number.isFinite(number) && number > 0) {return number > 10_000_000_000 ? Math.round(number) : Math.round(number * 1000);}

	if (typeof value === "string") {
		const parsed = Date.parse(value);

		if (Number.isFinite(parsed)) {return parsed;}
	}

	return now + windowMs;
};

/** A Claude unified utilization as a percent spent: a fraction, or already a percent past 1. */
const claudePercentOf = (utilization: number): number => (utilization > 1 ? utilization : utilization * 100);

/**
 * Both window readings in one provider answer, each read on its own so either can be absent
 * without losing the other: the 5-hour reading, which carries the account's planned-move
 * threshold, and the weekly (7-day) reading, read only for the footer status's choice between
 * the two windows and never driving a planned move. The API decides which headers mean what
 * and which provider's default threshold the 5-hour reading carries, never the account's name
 * — the account's own entry under "accounts" overrides that default: Claude accounts speak a
 * Claude API (anthropic-messages, or claude-bridge through pi-claude-bridge) and report each
 * window's utilization as a fraction in its unified headers; Codex accounts speak the Codex
 * API and report each window as a percent with its length, the 5-hour window being the
 * 300-minute one and the weekly one the 10,080-minute one, in either slot, found by length
 * and never by slot alone. Another API reports neither window.
 */
const readingsFromAnswerHeaders = (
	api: string,
	account: string,
	moveThresholds: MoveThresholds,
	rawHeaders: Record<string, string>,
	now: number,
): AnswerReadings => {
	// Header names arrive in any case, so they are read here by lower-case name.
	const headers: Record<string, string> = {};

	for (const [name, value] of Object.entries(rawHeaders)) {headers[name.toLowerCase()] = value;}


	// The account's own threshold when "accounts" names it; each branch below falls back to its provider's default.
	const accountThreshold = moveThresholds[account];

	if (CLAUDE_APIS.has(api)) {
		const threshold = accountThreshold ?? defaultMoveAtPercent([api], []);
		const fiveHourUtilization = headerNumber(headers, "anthropic-ratelimit-unified-5h-utilization");
		const weeklyUtilization = headerNumber(headers, "anthropic-ratelimit-unified-7d-utilization");

		return {
			fiveHour: fiveHourUtilization === undefined ? undefined : { percent: claudePercentOf(fiveHourUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-5h-reset"], now), threshold },
			weekly: weeklyUtilization === undefined ? undefined : { percent: claudePercentOf(weeklyUtilization), resetsAt: resetOf(headers["anthropic-ratelimit-unified-7d-reset"], now, WEEK_MS) },
		};
	}

	if (api === CODEX_API) {
		let fiveHour: FiveHourReading | undefined;
		let weekly: WeeklyReading | undefined;

		for (const slot of ["primary", "secondary"]) {
			const percent = headerNumber(headers, `x-codex-${slot}-used-percent`);

			if (percent === undefined) {continue;}

			const windowMinutes = headerNumber(headers, `x-codex-${slot}-window-minutes`);
			const resetValue = headers[`x-codex-${slot}-reset-at`];

			if (windowMinutes === FIVE_HOUR_WINDOW_MINUTES) {fiveHour = { percent, resetsAt: resetOf(resetValue, now), threshold: accountThreshold ?? defaultMoveAtPercent([api], []) };}

			if (windowMinutes === WEEKLY_WINDOW_MINUTES) {weekly = { percent, resetsAt: resetOf(resetValue, now, WEEK_MS) };}
		}

		return { fiveHour, weekly };
	}

	return { fiveHour: undefined, weekly: undefined };
};

/**
 * Each account's latest 5-hour reading from pi-chains' own sources in this pi process, keyed by account: the answers' headers and
 * OpenCode Go's usage check. usage-bar's file takes precedence while it is current and covers the account (fiveHourReadingOf).
 */
const fiveHourReadings = new Map<string, FiveHourReading>();

/**
 * Each account's latest weekly reading from pi-chains' own sources in this pi process, keyed by account: the answers' headers and
 * OpenCode Go's usage check. usage-bar's file takes precedence while it is current and covers the account (weeklyReadingOf).
 */
const weeklyReadings = new Map<string, WeeklyReading>();

/**
 * How to publish one session's footer status, captured from its handler ctx while that ctx is
 * live: setStatus may still be called after the handler returns (a late OpenCode Go reading,
 * or the timer a shown reset time sets), when the ctx itself may be stale. Calling through
 * the captured ctx throws that stale-ctx error instead, which the publisher catches.
 */
type UsageStatusPublisher = (text: string | undefined) => void;

/**
 * One session's footer status: the account it currently describes (undefined when the model in
 * use maps to no account, so publishing clears the status), how to publish it, and the timer
 * that turns a shown reset time to unknown when it passes.
 */
type UsageStatus = { account: string | undefined; publisher: UsageStatusPublisher; timer: ReturnType<typeof setTimeout> | undefined };

/** Each session's footer status, by session id. */
const usageStatuses = new Map<string, UsageStatus>();

/** A JSON text read as an object, or undefined when it does not parse or is not an object. */
const jsonObjectOrUndefined = (text: string): JsonObject | undefined => {
	let value: unknown;

	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}

	return isObject(value) ? value : undefined;
};

/** A path's stats, or undefined when nothing is there to stat. */
const statOrUndefined = (path: string) => {
	try {
		return statSync(path);
	} catch {
		return undefined;
	}
};

/**
 * usage-bar's snapshot file, the one reader of account usage on a Mac where usage-bar runs (the bars standard):
 * $XDG_STATE_HOME/bars/usage-bar.json, or ~/.local/state/bars/usage-bar.json when XDG_STATE_HOME is unset.
 */
const usageBarPath = (): string => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "bars", "usage-bar.json");

/**
 * One read of usage-bar's file, identified by its path, modification time and size, so a file that has changed is read again and an
 * unchanged one is not. `madeAt` is when the snapshot was made (its generatedAt, or the file's modification time when it names none),
 * `refreshMs` how often usage-bar refreshes it (undefined when the file names no valid refreshSeconds), `fiveHourByAccount` each
 * account its meters sections cover with that account's five-hour reading, and `weeklyByAccount` the same for its weekly reading.
 */
type UsageBarVersion = { key: string; madeAt: number; refreshMs: number | undefined; fiveHourByAccount: Map<string, FiveHourReading>; weeklyByAccount: Map<string, WeeklyReading> };

/** The file version this process last read, and the key of the version whose readings it last applied to the planned marks. */
type UsageBarState = { version?: UsageBarVersion; appliedKey?: string };

const usageBarState: UsageBarState = {};

/** The ANSI color of each color word usage-bar writes (its severity bands: green, orange, red). A word not listed here draws the band its percent falls in. */
const USAGE_BAR_COLORS = new Map<string, string>([
	["green", ANSI_GREEN],
	["orange", ANSI_ORANGE],
	["red", ANSI_RED],
]);

/** The ANSI color a usage-bar color word names, or undefined when it names none — no word, or a word outside green/orange/red — so the caller falls back to the band the percent falls in. */
const usageBarColorOf = (colorWord: string | undefined): string | undefined => (colorWord === undefined ? undefined : USAGE_BAR_COLORS.get(colorWord));

/**
 * The planned-move threshold a usage-bar section's logins default to, by the kind of login the section is: OpenCode Go's, a Codex seat's
 * (`codex:<pi auth key>`), or a Claude login's. These are the defaults the answers' readings use, so a login reads the same from either source.
 */
const usageBarDefaultThreshold = (sectionId: string): number => {
	if (sectionId === "opencode-go") {return defaultMoveAtPercent([], [OPENCODE_GO_BASE_URL_PREFIX]);}

	if (sectionId.startsWith("codex:")) {return defaultMoveAtPercent([CODEX_API], []);}

	if (sectionId === "claude") {return defaultMoveAtPercent([ANTHROPIC_API], []);}

	return defaultMoveAtPercent([], []);
};

/** One meter item of one section, by its id, as usage-bar writes it: its fraction used, its reset time and its color word. Undefined when the section has none it can read. */
const usageBarMeterOf = (items: Array<unknown>, id: string): { percent: number; resetsAt: number; color: string | undefined } | undefined => {
	const item = items.find((candidate) => isObject(candidate) && candidate.id === id);

	if (!isObject(item)) {return undefined;}

	const { fraction, resetsAt, value } = item;

	if (typeof fraction !== "number" || !Number.isFinite(fraction) || typeof resetsAt !== "string") {return undefined;}

	const resetMs = Date.parse(resetsAt);

	if (!Number.isFinite(resetMs)) {return undefined;}

	return { percent: fraction * 100, resetsAt: resetMs, color: isObject(value) && typeof value.color === "string" ? value.color : undefined };
};

/** The text of a usage-bar file as one version: its five-hour and weekly readings by account. A text that is not bar-snapshot/1 holds none. */
const parseUsageBarFile = (text: string, key: string, mtimeMs: number): UsageBarVersion => {
	const fiveHourByAccount = new Map<string, FiveHourReading>();
	const weeklyByAccount = new Map<string, WeeklyReading>();
	const parsed = jsonObjectOrUndefined(text);

	if (parsed === undefined || parsed.schema !== "bar-snapshot/1" || !Array.isArray(parsed.sections)) {
		return { key, madeAt: mtimeMs, refreshMs: undefined, fiveHourByAccount, weeklyByAccount };
	}

	const generated = typeof parsed.generatedAt === "string" ? Date.parse(parsed.generatedAt) : Number.NaN;
	const refreshSeconds = parsed.refreshSeconds;
	const refreshMs = typeof refreshSeconds === "number" && Number.isFinite(refreshSeconds) && refreshSeconds > 0 ? refreshSeconds * 1000 : undefined;

	for (const section of parsed.sections) {
		if (!isObject(section) || section.kind !== "meters" || !Array.isArray(section.piProviders) || !Array.isArray(section.items)) {continue;}

		const fiveHourMeter = usageBarMeterOf(section.items, "five_hour");
		const weeklyMeter = usageBarMeterOf(section.items, "weekly");

		if (fiveHourMeter === undefined && weeklyMeter === undefined) {continue;}

		const threshold = usageBarDefaultThreshold(typeof section.id === "string" ? section.id : "");

		for (const account of section.piProviders) {
			if (typeof account !== "string") {continue;}

			if (fiveHourMeter !== undefined) {fiveHourByAccount.set(account, { percent: fiveHourMeter.percent, resetsAt: fiveHourMeter.resetsAt, threshold, color: usageBarColorOf(fiveHourMeter.color) });}

			if (weeklyMeter !== undefined) {weeklyByAccount.set(account, { percent: weeklyMeter.percent, resetsAt: weeklyMeter.resetsAt, color: usageBarColorOf(weeklyMeter.color) });}
		}
	}

	return { key, madeAt: Number.isFinite(generated) ? generated : mtimeMs, refreshMs, fiveHourByAccount, weeklyByAccount };
};

/** usage-bar's file now, read again only when its identity changed; undefined when the file is missing or cannot be read. */
const usageBarFileNow = (): UsageBarVersion | undefined => {
	const path = usageBarPath();
	const stats = statOrUndefined(path);

	if (stats === undefined) {
		usageBarState.version = undefined;

		return undefined;
	}

	const key = `${path}\u0000${stats.mtimeMs}\u0000${stats.size}`;

	if (usageBarState.version?.key === key) {return usageBarState.version;}

	let text: string;

	try {
		text = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}

	usageBarState.version = parseUsageBarFile(text, key, stats.mtimeMs);

	return usageBarState.version;
};

/**
 * usage-bar's file as one version, while it is current: its age under twice its refreshSeconds, the age
 * measured from its generatedAt. Undefined when the file is missing, is not bar-snapshot/1, or is stale.
 */
const currentUsageBarVersion = (now: number): UsageBarVersion | undefined => {
	const version = usageBarFileNow();

	if (version === undefined || version.refreshMs === undefined) {return undefined;}

	return now - version.madeAt < 2 * version.refreshMs ? version : undefined;
};

/**
 * The five-hour reading an account's footer status and planned move use: usage-bar's while its file is current and covers the account, else
 * pi-chains' own from the answers. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
const fiveHourReadingOf = (account: string, now: number): FiveHourReading | undefined =>
	currentUsageBarVersion(now)?.fiveHourByAccount.get(account) ?? fiveHourReadings.get(account);

/**
 * The weekly reading an account's footer status uses: usage-bar's while its file is current and covers the account, else
 * pi-chains' own from the answers. A reading whose reset time has passed is still returned; the caller reads it as unknown.
 */
const weeklyReadingOf = (account: string, now: number): WeeklyReading | undefined =>
	currentUsageBarVersion(now)?.weeklyByAccount.get(account) ?? weeklyReadings.get(account);

/**
 * Apply usage-bar's file to the planned marks: when the file has changed since this process last applied it and is current, each account it
 * covers gets its five-hour reading applied as one of pi-chains' own readings is, so its planned mark follows the file's number. The routing
 * lines name usage-bar as the role. A file that has not changed since its last application changes nothing, so the marks are not rewritten
 * on every session event.
 */
const applyUsageBarFile = (captured: CapturedContext, moveThresholds: MoveThresholds, now: number): void => {
	const version = usageBarFileNow();

	if (version === undefined || version.key === usageBarState.appliedKey) {return;}

	usageBarState.appliedKey = version.key;

	const fiveHourByAccount = currentUsageBarVersion(now)?.fiveHourByAccount;

	if (fiveHourByAccount === undefined) {return;}

	for (const [account, reading] of fiveHourByAccount) {
		applyPlannedMark({ ...reading, threshold: moveThresholds[account] ?? reading.threshold }, { role: "usage-bar", account, model: "" }, captured);
	}
};

/**
 * The ANSI color of a percent spent, by the bands usage-bar colors its windows with: its
 * `severity` in ~/Developer/projects/usage-bar/Sources/UsageBar/ContentView.swift (lines
 * 229-233), the canonical source, is green below 60 percent, orange from 60, red from 85,
 * and gray for unknown (handled where a reading is missing, not here).
 */
const usageColorOf = (percent: number): string => (percent >= 85 ? ANSI_RED : percent >= 60 ? ANSI_ORANGE : ANSI_GREEN);

/** One window a footer's text can show: its name in the text ("5h" or "wk") and its reading. */
type ShownWindow = { label: "5h" | "wk"; reading: WindowReading };

/**
 * The window a login's footer status shows right now: the weekly one when its percent used is
 * higher than the five-hour one's, otherwise the five-hour one — so a tie, an unknown weekly
 * reading and an unknown five-hour reading each keep the five-hour window, and a login with
 * only a weekly reading shows that. A reading whose reset time has passed counts as unknown,
 * so a passed weekly reset turns that window unknown and the choice falls back to the other.
 * The choice is made again on every call, so the shown window changes as the readings change.
 */
const shownWindowOf = (account: string, now: number): ShownWindow | undefined => {
	const fiveHour = fiveHourReadingOf(account, now);
	const weekly = weeklyReadingOf(account, now);
	const fiveHourLive = fiveHour !== undefined && fiveHour.resetsAt > now ? fiveHour : undefined;
	const weeklyLive = weekly !== undefined && weekly.resetsAt > now ? weekly : undefined;

	if (weeklyLive !== undefined && (fiveHourLive === undefined || weeklyLive.percent > fiveHourLive.percent)) {return { label: "wk", reading: weeklyLive };}

	return fiveHourLive !== undefined ? { label: "5h", reading: fiveHourLive } : undefined;
};

/** The weekday names a reset more than a day away shows before its time, by the day's number. */
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * When a shown window resets, as a status shows it: its weekday and its time in local time
 * ("Thu 19:30") when the reset is more than a day away, else its time alone ("19:30").
 */
const resetLabelOf = (resetsAt: number, now: number): string => {
	const reset = new Date(resetsAt);
	const time = `${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`;

	return resetsAt - now > ONE_DAY_MS ? `${WEEKDAY_NAMES[reset.getDay()]} ${time}` : time;
};

/**
 * The footer status text for one account: "<account> 5h <percent>% · resets <HH:MM>", or with
 * "wk" for the weekly window when it is the more used one (shownWindowOf), its reset naming
 * the weekday when it is more than a day away, in the shown window's band color — or the color
 * its reading names, as usage-bar's file does. Else "<account> 5h usage unknown" in gray when
 * neither window has a reading still ahead of its reset time. A reading whose reset time has
 * passed counts as unknown until a new one arrives, so the text never shows a reset time in
 * the past as if it were still ahead.
 */
const usageStatusText = (account: string, shown: ShownWindow | undefined, now: number): string => {
	if (shown === undefined) {return `${ANSI_GRAY}${account} 5h usage unknown${ANSI_RESET}`;}

	const { label, reading } = shown;
	const percent = Math.round(reading.percent);

	return `${reading.color ?? usageColorOf(percent)}${account} ${label} ${percent}% \u00b7 resets ${resetLabelOf(reading.resetsAt, now)}${ANSI_RESET}`;
};

/**
 * Publish one session's footer status for the account it currently describes, clearing the
 * status when it describes none, and re-arm the timer that turns the text to unknown when
 * the shown reset time passes. It never throws: a publisher called through a stale ctx
 * throws pi's stale-ctx error, and that becomes no status, never a crashed answer or a
 * crashed late reading.
 */
const publishUsageStatus = (sessionKey: string): void => {
	const status = usageStatuses.get(sessionKey);

	if (status === undefined) {return;}

	if (status.timer !== undefined) {
		clearTimeout(status.timer);
		status.timer = undefined;
	}

	const now = Date.now();
	let shown: ShownWindow | undefined;

	try {
		let text: string | undefined;

		if (status.account !== undefined) {
			shown = shownWindowOf(status.account, now);
			text = usageStatusText(status.account, shown, now);
		}

		status.publisher(text);
	} catch {
		return;
	}

	if (shown !== undefined) {
		const timer = setTimeout(() => {
			status.timer = undefined;
			publishUsageStatus(sessionKey);
		}, shown.reading.resetsAt - now);

		timer.unref();
		status.timer = timer;
	}
};

/** Record which account a session's footer status describes and how to publish it, captured while its ctx is live. A timer already armed for the session survives, so shutdown can still clear it. */
const registerUsageStatusPublisher = (sessionKey: string, account: string | undefined, publisher: UsageStatusPublisher): void => {
	usageStatuses.set(sessionKey, { account, publisher, timer: usageStatuses.get(sessionKey)?.timer });
};

/** Forget one session's footer status and its reset timer: the session is gone, so nothing may publish for it again. */
const clearUsageStatus = (sessionKey: string): void => {
	const status = usageStatuses.get(sessionKey);

	if (status?.timer !== undefined) {clearTimeout(status.timer);}

	usageStatuses.delete(sessionKey);
};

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

/** Whether an account is held back by a live planned mark: skipped while another seat may take the request, unless a used-up mark takes precedence for its retry probe. */
const isPlannedBlocked = (planned: PlannedMarks, marks: Marks, account: string, now: number): boolean =>
	isPlanned(planned, account, now) && !isUsedUp(marks, account, now);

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

/** Whether one routing line is older than the log keeps, by the time the line itself names. A line with no readable time is kept. */
const isAgedOutOfRoutingLog = (line: string, now: number): boolean => {
	let parsed: unknown;

	try {
		parsed = JSON.parse(line);
	} catch {
		return false;
	}

	if (!isObject(parsed) || typeof parsed.time !== "string") {return false;}

	const at = Date.parse(parsed.time);

	return Number.isFinite(at) && at < now - ROUTING_LOG_MAX_AGE;
};

/**
 * Take the routing log's lock, a folder beside the log only one writer can create, waiting while
 * another pi process holds it and taking a lock left by a process that died. Returns false when
 * the lock is never taken in time: the caller then appends without pruning, so its line is not lost.
 */
const acquireRoutingLogLock = (lockPath: string): boolean => {
	const deadline = Date.now() + ROUTING_LOG_LOCK_WAIT_MS;

	for (;;) {
		try {
			mkdirSync(lockPath);

			return true;
		} catch (error) {
			if (!isObject(error) || error.code !== "EEXIST") {throw error;}
		}

		try {
			if (Date.now() - statSync(lockPath).mtimeMs > ROUTING_LOG_LOCK_STALE_MS) {
				rmSync(lockPath, { recursive: true, force: true });
				continue;
			}
		} catch {
			// The holder released the lock between the failed create and this look; the wait below retries.
		}

		if (Date.now() >= deadline) {return false;}

		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
	}
};

/**
 * Append one routing line to the shared log, dropping lines older than ROUTING_LOG_MAX_AGE first.
 * The lock keeps several pi processes from losing or interleaving each other's lines while the
 * aged lines are rewritten away. A failed write is reported once and never thrown to the request.
 */
const writeRoutingLog = (routingLine: RoutingLine, now: number, mode?: ExtensionMode): void => {
	const path = routingLogPath();

	try {
		mkdirSync(dirname(path), { recursive: true });
		const lockPath = `${path}.lock`;
		const locked = acquireRoutingLogLock(lockPath);

		try {
			const text = `${JSON.stringify(routingLine)}\n`;

			if (!locked) {
				appendFileSync(path, text);

				return;
			}

			let existing = "";

			try {
				existing = readFileSync(path, "utf8");
			} catch (error) {
				if (!isObject(error) || error.code !== "ENOENT") {throw error;}
			}

			const lines = existing.split("\n").filter(Boolean);
			const kept = lines.filter((existingLine) => !isAgedOutOfRoutingLog(existingLine, now));

			if (kept.length !== lines.length) {
				const temp = `${path}.${process.pid}.tmp`;
				writeFileSync(temp, kept.length > 0 ? `${kept.join("\n")}\n` : "");
				renameSync(temp, path);
			}

			appendFileSync(path, text);
		} finally {
			if (locked) {rmSync(lockPath, { recursive: true, force: true });}
		}
	} catch (error) {
		reportOnce(`chains: cannot write the routing log ${path}: ${errorMessage(error)}`, mode);
	}
};

/** Write one routing event to the shared log. It never throws: no request waits on the log. */
const logRoutingEvent = (details: RoutingEventDetails): void => {
	const now = Date.now();

	const line: RoutingLine = {
		time: new Date(now).toISOString(),
		event: details.event,
		session: details.session,
		role: details.role,
		from: details.from,
		to: details.to,
	};

	if (details.reason !== undefined) {line.reason = details.reason;}

	if (details.resetsAt !== undefined) {line.resetsAt = new Date(details.resetsAt).toISOString();}

	if (details.utilization !== undefined) {line.utilization = details.utilization;}

	if (details.serviceTier !== undefined) {line.serviceTier = details.serviceTier;}

	writeRoutingLog(line, now, details.mode);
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

					return mark === undefined
						? `${limitLabel(limitKey)} is unavailable`
						: `${limitLabel(limitKey)} resets at ${new Date(mark.resetsAt).toISOString()}`;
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
			// mark on the same account takes precedence, so its retry probe is not held back by the
			// planned one. When nothing else can take the request the planned account is used below,
			// rather than failing. Staying inside a running turn is the one exception, below.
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
				const previousServing = servingSeats.get(sessionKey);
				const servingSeat: ServingSeat = { role, login: account, model: entry.model, thinking: entry.thinking, predicted: false };

				servingSeats.set(sessionKey, servingSeat);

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

	if (isUsedUp(marks, limitKey, now) && !isAvailable(marks, limitKey, now)) {return `${limitLabel(limitKey)} is used up ${untilAbout(marks[limitKey].resetsAt)}`;}

	if (isPlanned(planned, limitKey, now)) {return `${account} is near its five-hour limit ${untilAbout(planned[limitKey].resetsAt)}`;}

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

/** One OpenCode Go usage meter (its rolling or its weekly one): its percent spent and its reset time. Undefined when the meter holds no percent. */
const openCodeGoMeter = (meter: unknown, now: number, windowMs: number): WindowReading | undefined => {
	if (!isObject(meter)) {return undefined;}

	const { percent, resetsAt } = meter;

	if (typeof percent !== "number" || !Number.isFinite(percent)) {return undefined;}

	return { percent, resetsAt: resetOf(resetsAt, now, windowMs) };
};

/**
 * An OpenCode Go account's readings from its usage service, fetched with the account's own key:
 * its rolling meter as the five-hour reading (the one that drives planned moves) and its weekly
 * meter as the weekly reading (read only so the footer status can show whichever window is more
 * used); the monthly meter beside them is never read. Each meter is read on its own, so a
 * missing rolling percent still gives the weekly reading and the other way round. Undefined when
 * the service gives no readings at all — no key for the account, or a failed or refused fetch —
 * and a missing reading changes nothing and reports nothing, as an answer with no usage headers
 * does for Claude and Codex.
 *
 * It takes only what the handler captured while its ctx was live — the key lookup already
 * started, the account's threshold, and the fetch's abort signal — never the ctx itself: the fetch
 * may settle after the session was disposed, when any use of that ctx throws pi's stale-ctx
 * error, and that must become no reading, never an unhandled rejection.
 * The signal aborts the fetch at its timeout, and session shutdown aborts it sooner.
 */
const openCodeGoReadings = async (
	apiKeyLookup: Promise<string | undefined>,
	threshold: number,
	now: number,
	signal: AbortSignal,
): Promise<AnswerReadings | undefined> => {
	try {
		const apiKey = await apiKeyLookup;

		if (!apiKey || signal.aborted) {return undefined;}

		const response = await fetch(OPENCODE_GO_USAGE_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal,
		});

		if (!response.ok) {return undefined;}

		const payload: unknown = await response.json();

		if (!isObject(payload)) {return undefined;}

		const { usage } = payload;

		if (!isObject(usage)) {return undefined;}

		const rolling = openCodeGoMeter(usage.rolling, now, FIVE_HOUR_MS);
		const weekly = openCodeGoMeter(usage.weekly, now, WEEK_MS);

		return {
			fiveHour: rolling === undefined ? undefined : { ...rolling, threshold },
			weekly,
		};
	} catch {
		return undefined;
	}
};

/** Token Harbor's allowance check as read: whether the Pass allowance and the free allowance are spent, and when both reset. */
type TokenHarborAllowance = { planExhausted: boolean; freeExhausted: boolean; resetAt: number | undefined };

/**
 * One answer of Token Harbor's allowance check: its two spent flags and reset time, each read only
 * when it has the documented shape (a true flag is spent, an unreadable reset time is undefined).
 * Undefined when the answer is not a JSON object at all.
 */
const readTokenHarborAllowance = (payload: unknown): TokenHarborAllowance | undefined => {
	if (!isObject(payload)) {return undefined;}

	const resetAt = typeof payload.reset_at === "string" ? Date.parse(payload.reset_at) : Number.NaN;

	return {
		planExhausted: payload.plan_exhausted === true,
		freeExhausted: payload.exhausted === true,
		resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
	};
};

/**
 * Token Harbor's free allowance check, fetched with the login's own key: GET
 * https://tokenharbor.ai/api/cli/free-tier answers with plan_exhausted (the Pass allowance is
 * spent), exhausted (the free allowance, for models whose id ends in ":free", is spent) and
 * reset_at, when both come back. Undefined when the key cannot be had, the fetch fails or times
 * out, or the answer cannot be read: the caller then treats the failure as an ordinary one,
 * exactly as it does when both allowances have room. It bounds itself with
 * TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS, so a caller just awaits it. It reads no ctx: the key lookup
 * is the caller's, started while its ctx is live.
 */
const fetchTokenHarborAllowance = async (apiKeyLookup: Promise<string | undefined>): Promise<TokenHarborAllowance | undefined> => {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), TOKEN_HARBOR_ALLOWANCE_TIMEOUT_MS);

	try {
		const apiKey = await apiKeyLookup;

		if (!apiKey) {return undefined;}

		const response = await fetch(TOKEN_HARBOR_ALLOWANCE_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: controller.signal,
		});

		if (!response.ok) {return undefined;}

		return readTokenHarborAllowance(await response.json());
	} catch {
		return undefined;
	} finally {
		clearTimeout(timeout);
	}
};

/**
 * Apply one five-hour reading to the planned mark of the account it is attributed to, judged
 * against the reading's own threshold: at or above the threshold it writes the account's
 * planned mark, so every session's next request leaves the account; below it, it clears the
 * mark. Setting and clearing each write one routing line for `attribution.role`, with
 * `{ account: attribution.account, model: attribution.model }` as the line's `from` seat (and
 * its `to` seat when clearing). A failed write is reported once and never thrown into the
 * response being read.
 *
 * Recording the reading as the account's latest is each caller's work before it calls here,
 * and the two callers differ. `applyAnswerReadings` records an answer's five-hour reading in
 * `fiveHourReadings` for `attribution.account` — the account the router sent that request to,
 * carried by the `RoutedRequest` it passes — and then republishes that session's footer status
 * from the same account's readings. `applyUsageBarFile` instead passes
 * `{ role: "usage-bar", account, model: "" }` for each account usage-bar's current file covers,
 * with the account's move threshold substituted into the reading; it records nothing in
 * `fiveHourReadings`, because `fiveHourReadingOf` reads the current file version itself. This
 * function therefore only writes or clears the planned mark and its routing line: it records
 * no reading and publishes no status.
 *
 * It reads nothing from a handler ctx: `captured` holds the mode and session id taken while
 * that ctx was live, because an OpenCode Go reading is applied when its fetch arrives, which
 * may be after the session was disposed and its ctx went stale. The catch reports through the
 * same captured mode, so it cannot throw a second, stale-ctx error of its own.
 */
const applyPlannedMark = (reading: FiveHourReading, attribution: Pick<RoutedRequest, "role" | "account" | "model">, captured: CapturedContext): void => {
	const routingSeat: RoutingSeat = { account: attribution.account, model: attribution.model };

	try {
		if (reading.percent >= reading.threshold) {
			if (setPlannedMark(attribution.account, reading.resetsAt, reading.percent, captured.mode)) {
				logRoutingEvent({ event: "planned_mark_set", role: attribution.role, mode: captured.mode, session: captured.session, from: routingSeat, to: null, resetsAt: reading.resetsAt, utilization: reading.percent });
			}
		} else if (clearPlannedMark(attribution.account, captured.mode)) {
			logRoutingEvent({ event: "planned_mark_cleared", role: attribution.role, mode: captured.mode, session: captured.session, from: routingSeat, to: routingSeat, resetsAt: reading.resetsAt, utilization: reading.percent });
		}
	} catch (error) {
		reportOnce(`chains: cannot update the planned mark on ${attribution.account} in ${accountsPath()}: ${errorMessage(error)}`, captured.mode);
	}
};

/**
 * Apply one answer's own readings for the account the router sent the request to: each becomes
 * that account's latest reading of its window, the five-hour one's planned mark applies (a
 * weekly reading never writes one), and the footer status is redrawn from both together, so
 * its choice between the windows sees the same answer's two readings at once.
 */
const applyAnswerReadings = (readings: AnswerReadings, routedRequest: RoutedRequest, captured: CapturedContext): void => {
	if (readings.fiveHour !== undefined) {fiveHourReadings.set(routedRequest.account, readings.fiveHour);}

	if (readings.weekly !== undefined) {weeklyReadings.set(routedRequest.account, readings.weekly);}

	if (readings.fiveHour !== undefined) {applyPlannedMark(readings.fiveHour, routedRequest, captured);}

	publishUsageStatus(captured.session ?? "");
};

/**
 * One provider answer's readings (its five-hour window's and its weekly window's), attributed to
 * the account the router sent that request to, or, for a model picked by hand, to the account
 * that model maps to (handPickedAccountOf): a hand-picked model's answer records its readings
 * exactly as a routed answer does, into the same per-account readings, so they feed both the
 * footer status and — the five-hour one alone — the planned marks. A hand-picked
 * model that maps to no account records nothing, as its status shows nothing.
 * A successful answer on its own never touches a planned mark: those clear used-up marks
 * (onTurnEnd), and an account past its threshold answered successfully by definition.
 *
 * An OpenCode Go account — known by its models' base URL — starts a usage-service fetch beside
 * the answer and returns at once: pi awaits this handler before the answer streams, so awaiting
 * the fetch would delay every answer by a service round trip and hang the turn outright if the
 * service stalled. The fetch is throttled to once a minute per account and carries a 5-second
 * timeout; session shutdown aborts it at once, so a finished session is never held open by it.
 * Everything the fetch's reading needs is captured here, while the handler's ctx is live — the
 * routed request, the mode and session id, the account's threshold and its key lookup, started
 * now — because the reading arrives later, possibly after disposal made the ctx stale. The
 * chain ends in a catch that cannot throw, so a late reading can write its planned mark (it
 * belongs to the account) but never crash the process as an unhandled rejection. Every other
 * account's reading comes from this answer's headers, as before.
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

	// This answer came from this account, so its reading is credited to routed.account below.
	// The login shown is the serving seat's, routed or predicted, when the record holds one for
	// this role: a late reading for an earlier login (an OpenCode Go fetch arriving after a
	// fall, say) never changes the login the footer names, and sessions sharing a process never
	// show each other's seat. The publisher is captured while the ctx is live and publishes only
	// in TUI mode: a session with no interface (print or RPC) publishes no status, and an
	// OpenCode Go reading applied after the handler returns publishes through the same captured
	// publisher.
	const shownAccount = servingSeatOf(sessionKey, model)?.login ?? routed.account;

	registerUsageStatusPublisher(sessionKey, shownAccount, usageStatusPublisherOf(ctx, captured));

	// usage-bar's file is read first. While it is current and covers this login, its five-hour
	// reading is the one this answer's headers and OpenCode Go's usage check would supply, so
	// the planned move follows the file and no usage check is sent: an answer's headers are
	// still read for a weekly reading when the file names no weekly item for the login, since
	// reading headers that already arrived costs no request.
	applyUsageBarFile(captured, moveThresholds, now);

	const usageBarVersion = currentUsageBarVersion(now);
	const coveredByUsageBar = usageBarVersion?.fiveHourByAccount.has(routed.account) ?? false;
	const weeklyCoveredByUsageBar = usageBarVersion?.weeklyByAccount.has(routed.account) ?? false;

	// An OpenCode Go account is known by its models' base URL, and its readings come only from its
	// usage service on a successful answer, never from headers its models' APIs report.
	if (routed.baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX)) {
		if (coveredByUsageBar) {
			publishUsageStatus(sessionKey);

			return;
		}

		if (event.status < 200 || event.status >= 300) {return;}

		const fetchedAt = openCodeGoUsageFetchedAt.get(routed.account);

		if (fetchedAt !== undefined && now - fetchedAt < OPENCODE_GO_USAGE_INTERVAL_MS) {
			publishUsageStatus(sessionKey);

			return;
		}

		openCodeGoUsageFetchedAt.set(routed.account, now);

		const controller = new AbortController();
		const pending = pendingOpenCodeGoUsageFetches.get(sessionKey) ?? new Set<AbortController>();

		pending.add(controller);
		pendingOpenCodeGoUsageFetches.set(sessionKey, pending);

		// The fetch's own timeout, on a timer that alone does not hold the process open: the
		// fetch's socket (or a shutdown's abort) is what ends it, never a session waiting on it.
		const timeout = setTimeout(() => controller.abort(), OPENCODE_GO_USAGE_TIMEOUT_MS);
		timeout.unref();

		// The account's key lookup, started now while the ctx is live; awaiting this promise when
		// the fetch runs never touches the ctx again.
		const apiKeyLookup = apiKeyLookupOf(ctx, routed.provider);

		const threshold = moveThresholds[routed.account] ?? defaultMoveAtPercent([], [routed.baseUrl]);

		void openCodeGoReadings(apiKeyLookup, threshold, now, controller.signal)
			.then((readings) => {
				// A fetch aborted by session shutdown drops its readings, even if a stand-in
				// service answers anyway: the next answer fetches again after the interval.
				if (!controller.signal.aborted) {
					if (readings) {applyAnswerReadings(readings, routed, captured);}
					else {publishUsageStatus(sessionKey);}
				}
			})
			.catch(() => undefined)
			.finally(() => {
				clearTimeout(timeout);
				pending.delete(controller);

				// Only this fetch's own set: shutdown may have cleared the map and a newer
				// fetch (a reloaded session) registered a fresh set under the same key.
				if (pending.size === 0 && pendingOpenCodeGoUsageFetches.get(sessionKey) === pending) {
					pendingOpenCodeGoUsageFetches.delete(sessionKey);
				}
			});

		return;
	}

	const readings = readingsFromAnswerHeaders(routed.api, routed.account, moveThresholds, event.headers, now);

	if (coveredByUsageBar) {
		// The file's five-hour reading drives the planned move and the footer; this answer's
		// headers supply only a weekly reading the file does not name for this login.
		if (readings.weekly !== undefined && !weeklyCoveredByUsageBar) {weeklyReadings.set(routed.account, readings.weekly);}

		publishUsageStatus(sessionKey);

		return;
	}

	if (readings.fiveHour !== undefined || readings.weekly !== undefined) {applyAnswerReadings(readings, routed, captured);}
	else {publishUsageStatus(sessionKey);}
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
	// leaving that timer would fire an unrequested resume turn at the reset time.
	if (answered) {clearResumeTimerFor(resumes, ctx);}

	const model = ctx.model;

	if (!model || model.provider !== "chain") {return;}

	const entries = holders[model.id]?.entries;

	if (!entries) {return;}

	if (!answered) {return;}

	const seat = seatRefOf(entries, message);

	if (!seat) {return;}

	try {
		const answeredSeat = routingSeatOf(entries, seat);
		const cleared = clearMark(limitAt(ctx.modelRegistry, entries, seat), ctx.mode);

		if (cleared) {
			logRoutingEvent({ event: "mark_cleared", role: model.id, ...capturedOf(ctx), from: answeredSeat, to: answeredSeat });
		}

		// A successful probe answer removes the seat's unavailable mark the same way, visible to every
		// session at its next request: the refusal was intermittent, or the model is reachable again.
		if (clearUnavailableMark(seatKey(entries, seat), ctx.mode)) {
			logRoutingEvent({ event: "unavailable_mark_cleared", role: model.id, ...capturedOf(ctx), from: answeredSeat, to: answeredSeat });
		}
	} catch (error) {
		reportOnce(`chains: cannot clear the mark on ${limitAt(ctx.modelRegistry, entries, seat)} in ${accountsPath()}: ${errorMessage(error)}`, ctx.mode);
	}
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
 * The model display pi's own footer shows, as the chains-model text, for the model a
 * handler's ctx selects now: the provider in parentheses, the model or role id,
 * " • <level>" for a reasoning model (" • thinking off" at the off level), and for a
 * Chain role, " → <model> • <level>" naming its serving seat. Pi shows the provider only
 * when several are available and the line fits; the status always shows it, so a footer
 * add-on can place the display whole. Its thinking level is the level the handler was called
 * for when it names one (a thinking-level change), else the ctx's. The model and level named
 * after the arrow are always the serving seat's, never the latest successful answer's: a
 * routed seat's arrow shows from the moment its request goes out, and a seat that failed stays
 * named from the record until another request is routed or another model or role is selected.
 * A predicted seat's arrow shows only when the conversation already holds a successful answer,
 * whichever role or hand-picked model gave it — with none, the role stands alone until the
 * first request goes out, while the usage text already names the predicted seat's login — and
 * with no serving seat at all, as when no seat may take a request, the role stands alone too.
 * The text is gray, in pi-chains' own ANSI, as the usage status is. Undefined when no model is
 * selected, or the ctx has gone stale, so publishing becomes a clear that never throws.
 */
const modelStatusTextOf = (ctx: ExtensionContext, thinkingLevel?: ThinkingLevel): string | undefined => {
	const model = selectedModelOf(ctx);

	if (!model) {return undefined;}

	let level: ThinkingLevel | undefined = thinkingLevel;

	if (level === undefined) {
		try {
			level = ctx.thinkingLevel;
		} catch {
			level = undefined;
		}
	}

	let text = `(${model.provider}) ${model.id}`;

	if (model.reasoning === true) {
		text += level === undefined || level === "off" ? " • thinking off" : ` • ${level}`;
	}

	if (model.provider === "chain") {
		const serving = servingSeatOf(sessionKeyOf(ctx), model);

		if (serving && (!serving.predicted || latestSuccessfulAnswerOf(branchOf(ctx) ?? []))) {
			text += ` → ${serving.model} • ${serving.thinking}`;
		}
	}

	return `${ANSI_GRAY}${text}${ANSI_RESET}`;
};

/**
 * Publish one session's chains-model status from its ctx, clearing it when no model is
 * selected. Only a TUI session publishes: a session with no interface (print or RPC mode)
 * publishes nothing, as the usage status does. It never throws, so a stale ctx or a status
 * pi refuses becomes no status, never a stopped session.
 */
const publishModelStatus = (ctx: ExtensionContext, thinkingLevel?: ThinkingLevel): void => {
	if (modeOf(ctx) !== "tui") {return;}

	try {
		ctx.ui.setStatus(MODEL_STATUS_KEY, modelStatusTextOf(ctx, thinkingLevel));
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
 * The account a hand-picked model runs on: its provider, when pi-chains can map the model to an
 * account — a Claude or Codex API (the accounts whose answers carry 5-hour readings), a Muse
 * Code API (whose plan offers no usage endpoint, so its usage stays unknown), an OpenCode Go or
 * Token Harbor base URL (their accounts are known by that URL, never by name), or Antigravity, whose usage
 * comes from outside pi-chains and is unknown until a reading covers it. Undefined for any
 * other model, so the status clears instead of naming an account pi-chains knows nothing about.
 */
const handPickedAccountOf = (model: { provider: string; api: string; baseUrl?: string }): string | undefined => {
	if (model.provider === "antigravity") {return model.provider;}

	if (model.api === ANTHROPIC_API || model.api === CLAUDE_BRIDGE_API || model.api === CODEX_API || model.api === MUSE_CODE_API) {return model.provider;}

	const baseUrl = model.baseUrl ?? "";

	if (baseUrl.startsWith(OPENCODE_GO_BASE_URL_PREFIX)) {return model.provider;}

	if (baseUrl.startsWith(TOKEN_HARBOR_BASE_URL_PREFIX)) {return model.provider;}

	return undefined;
};

/**
 * The seat turn the next session to reach a seat group would take, read from the shared file
 * without taking it: the preview a fresh pane shows is the choice the router will make when
 * the request goes out, and taking the turn early would spend it on a pane that may never
 * send the request — the router still takes its own turn, and stores it on the branch, when
 * it routes. A session that starts between this peek and that route takes the intervening
 * turn instead, so the preview can name the other seat; the text corrects itself when the
 * router sends the request, to the seat it chose.
 */
const peekSeatTurn = (mode: ExtensionMode | undefined): number => readTurn(readAccountsFile(mode).seatTurns) ?? 0;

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
	mode: ExtensionMode | undefined,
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

	servingSeats.delete(sessionKey);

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
				servingSeats.set(sessionKey, { role: model.id, login: account, model: seatModel, thinking, predicted: true });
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
 * The planned move this session owes on the person's next message, when the seat that answered
 * last carries a live planned mark (and no used-up mark, which takes precedence) and another
 * seat or entry may take the request. The last successful answer on the branch names that seat,
 * so a session idle on the account when another session's reading set the mark is found the same
 * way as one whose own last turn set it. Undefined when the session has no such seat, or nowhere
 * else to go.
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
	const mark = planned[account];

	if (!mark || mark.resetsAt <= now) {return undefined;}

	const marks = marksOf(file);

	if (isUsedUp(marks, account, now)) {return undefined;}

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
 * cleared, for nothing at all — would leave the pane stopped while usage is back. A seat
 * marked unavailable is the exception: it never carried a used-up mark to be cleared, so
 * its missing mark says nothing about usage coming back, and it never counts as due now;
 * and a used-up reset time that has already passed contributes nothing from it either,
 * because usage being back does not unmark the seat — arming a timer for a past time
 * would fire at once, re-stop on the same mark, and fire again without end. An
 * unavailable mark carries no reset time and sets no timer of its own; a used-up mark
 * on another seat of the role still sets the timer at its reset time, as at the settle,
 * and so does a used-up mark with a reset time still ahead on the marked seat itself.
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
			const markedUnavailable = isUnavailableSeat(unavailable, entries, at);
			const markedReset = marks[account]?.resetsAt;
			let resetsAt: number | undefined;

			if (markedReset !== undefined) {
				if (!(markedUnavailable && markedReset <= now)) {resetsAt = markedReset;}
			} else if (missingMark === "due now" && !markedUnavailable) {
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
	// any request; modelStatusTextOf says when the model text names it.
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
	// stands, predicted or routed; modelStatusTextOf says when the text names that seat.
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
 * Mark one seat's usage limit used up until `resetsAt`, log the mark, and ask pi for one more
 * request so the next seat or entry answers. Undefined when the mark cannot be written:
 * without it the next request would reach the same used-up account again, so the turn stops.
 */
const markSeatUsedUp = (ctx: ExtensionContext, role: string, entries: Chain, seat: SeatRef, resetsAt: number): AgentBeforeSettleEventResult | undefined => {
	const limitKey = limitAt(ctx.modelRegistry, entries, seat);

	try {
		markUsedUp(limitKey, resetsAt, ctx.mode);
	} catch (error) {
		// Without the mark the next request would reach the same used-up account again.
		if (ctx.mode !== "tui") {
			console.error(`chains: cannot mark ${limitKey} used up in ${accountsPath()}: ${errorMessage(error)}; stopping`);
		}

		return undefined;
	}

	logRoutingEvent({ event: "mark_set", role, ...capturedOf(ctx), from: routingSeatOf(entries, seat), to: null, resetsAt });

	const resetsAtText = new Date(resetsAt).toISOString();

	if (ctx.mode !== "tui") {
		console.error(`chains: ${limitLabel(limitKey)} is used up until ${resetsAtText}; continuing on chain/${role}, on the next seat or the next entry`);
	}

	return {
		entries: [
			{
				type: "custom_message",
				customType: "chains",
				content: `chain/${role}: ${isFreeLimitKey(limitKey) ? "" : "the account "}${limitLabel(limitKey)} is used up until ${resetsAtText}. Carry on with the work; the session continues on the same model on the next seat, and moves down the Chain only when every seat is used up.`,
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

		return markSeatUsedUp(ctx, model.id, entries, seat, allowance?.resetAt ?? Date.now() + DEFAULT_RESET);
	}

	if (!isUsageLimit(last.errorMessage)) {return fallOrSkipUnavailableSeat(event, ctx, model.id, entries, seat, last.errorMessage);}

	return markSeatUsedUp(ctx, model.id, entries, seat, resetAfter(last.errorMessage, Date.now()));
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
	pi.on("agent_before_settle", (event, ctx) => onBeforeSettle(event, ctx, holders, resumes));
	pi.on("after_provider_response", (event, ctx) => onProviderResponse(event, ctx, lastRouted, live.moveThresholds));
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
		servingSeats.delete(sessionKey);
		clearUsageStatus(sessionKey);
		resumes.stops.delete(sessionKey);
		clearResumeTimer(resumes.timers, sessionKey);
		// Abort this session's usage fetches still in flight: a print-mode run ends here, and a fetch that
		// outlived its session would hold the process open until its timeout (and then apply its
		// reading through a stale ctx). Aborted, its reading is dropped and the run exits at once.
		abortPendingOpenCodeGoUsageFetches(sessionKey);
	});
}
