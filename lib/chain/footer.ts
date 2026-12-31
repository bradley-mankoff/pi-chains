/**
 * The footer texts: the two statuses a pane publishes, under chains-usage and chains-model.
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
 * readings change. Weekly readings come from the same sources as five-hour ones, all of
 * them the usage reader's numbers: the 7-day headers of a Claude answer, the 10,080-minute
 * window of a Codex answer, or a reader check's weekly window. Planned
 * moves follow each login's watched window alone, so a weekly reading on a five-hour login
 * never writes a planned mark while a weekly-watched login's weekly reading does. The
 * account follows the model in use. On a Chain role the two footer texts change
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
 * Selecting one clears the record, and on a Chain role a predicted seat may then take its place
 * in the same record (lib/chain/chains.ts works it out by the same choice the router makes,
 * skipping used-up and planned accounts, and never taking a session's turn on a group of
 * logins): stored as predicted so the record tells it from a seat a request was really sent
 * to, and replaced by the router's choice as soon as a request goes out. A usage reading is
 * credited to the login whose answer carried it, and a late reading for an earlier login
 * never changes the login shown; a login with no reading shows usage unknown, as below.
 * Before the first routed request both texts are published from that predicted record — the
 * model text's form below decides when its arrow shows. For a model picked by hand the
 * account is the model's provider, when the usage reader knows a login for that provider
 * whose login watches a five-hour or weekly window (by its pi login name, or by the API
 * its models speak) or its models speak a Claude or Codex API. A balance-only login the
 * reader knows, such as OpenRouter's, watches neither window and gets no status. Muse
 * Code and Antigravity show usage unknown in gray until the usage reader's check of
 * their maker's own program covers them. An answer on such a hand-picked model records
 * its reading exactly as a routed answer does — Claude or Codex headers, or the usage
 * reader's check — into the same per-account readings, so it shows its percent after it
 * answers and its watched window's reading feeds the planned marks. A model with no login
 * watching a five-hour or weekly window, no model, and a Chain with no account that may
 * take the next request clear the status rather than leave a stale account showing. The
 * planned move reads the account's watched-window reading,
 * recorded before either it or the status uses it, so they never disagree on that window.
 * Publishing the status adds no provider request of its own: asking the reader is the
 * readings part's work beside an answer, never this publishing's, and never waits. A pane
 * with a screen is given one more ask to make: the Chains part registers a callback this
 * part runs while the pane is open, idle or busy, timed for when the number it shows comes
 * due at the reader (once a minute, however long the check that renews it took to land),
 * asking the reader for the accounts the Chains part last registered for the pane — renewed
 * whenever the router registers a seat, so an edit to the Chains file is followed — (the
 * reader's own timing rules keep every pane together to one check a
 * minute for each login), and this part then republishes — which redraws the text only when
 * it changed, as every publish here does. A number more than three minutes old, because
 * checks are failing and nothing renews it, ends its text with its age ("8m old", "1h4m
 * old") until a good check renews it and the age leaves again. The minute timer is unref'd,
 * so it never keeps pi from exiting, and it is cleared with the session.
 * When the reset time of the window a status shows passes, that window turns unknown until a
 * new reading arrives, and the text falls back to the other window's reading when it has one,
 * else to unknown. Only a TUI session publishes — a
 * session with no interface (print or RPC mode) publishes nothing, keeps no minute timer and
 * is not failed by it — because chains draws no footer itself. Pi shows the status on its own
 * third footer line, and a footer add-on can place the chains-usage key wherever it likes.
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
 * Beside the texts, this part records a provider answer's readings for the footer
 * (recordAnswer and recordStreamAnswer below): an answer is attributed to the seat the
 * router sent it to, or to a hand-picked model's account; its Codex refusal is held by
 * seat choice for the settle, and its readings are recorded through
 * lib/chain/readings.ts, which applies the planned mark through early moves.
 */
import { CODEX_API } from "../chains-rules.mjs";
import type { ThinkingLevel } from "../chains-rules.mjs";
import type { ExtensionContext, ProviderStreamEvent } from "@earendil-works/pi-coding-agent";
import { ANSI_GRAY, ANSI_GREEN, ANSI_ORANGE, ANSI_RED, ANSI_RESET, codexRateLimitsHeadersOf, fiveHourReadingOf, handPickedAccountOf, recordProviderResponse, weeklyReadingOf } from "./readings.js";
import type { ApplyPlannedMark, LastRoutedHolder, MoveThresholds, RoutedRequest, WindowReading } from "./readings.js";
import { capturedOf, modeOf, selectedModelOf, sessionKeyOf } from "./shared-file.js";
import { codexRefusalOf } from "./usage-limits.js";
import type { CapturedContext } from "./shared-file.js";
import { branchOf, holdResponseRefusal, holdStreamRefusal, latestSuccessfulAnswerOf, localTimeOf } from "./seat-choice.js";

/**
 * The seat a session's footer texts name: its role, the login (the seat's provider name as the
 * Chains file writes it), the model (its id, with no provider) and the Chain entry's thinking
 * level. The router records it when it chooses the seat, before the request goes out, and both
 * footer texts are published from it from then on, so they name the same seat whether or not the
 * login's provider reports its response. Before any request, the seat the next request would go
 * to is predicted (by lib/chain/chains.ts) and stored in this same value,
 * with `predicted` set so the record tells a prediction from a seat a request was really sent
 * to; the router's choice replaces it as soon as a request goes out. One value per session,
 * keyed by session id, so sessions sharing a process never show each other's seat.
 */
export type ServingSeat = { role: string; login: string; model: string; thinking: ThinkingLevel; predicted: boolean };

/** Each session's serving seat, by session id: written where the router chooses a seat for the role the session is on and where the next seat is predicted for that role, and cleared when another model or role is selected. */
const servingSeats = new Map<string, ServingSeat>();

/** The session's serving seat, when `model` is the Chain role it was recorded for. */
export const servingSeatOf = (sessionKey: string, model: { provider: string; id: string }): ServingSeat | undefined => {
	const serving = servingSeats.get(sessionKey);

	return serving && model.provider === "chain" && model.id === serving.role ? serving : undefined;
};

/**
 * Record one session's serving seat, replacing the one it held, and return the seat replaced:
 * undefined when it held none. The router reads the replaced seat to say whether the seat it is
 * about to send to is new enough to announce.
 */
export const replaceServingSeat = (sessionKey: string, seat: ServingSeat): ServingSeat | undefined => {
	const previous = servingSeats.get(sessionKey);

	servingSeats.set(sessionKey, seat);

	return previous;
};

/** Forget one session's serving seat: the session is gone, or another model or role was selected. */
export const clearServingSeat = (sessionKey: string): void => {
	servingSeats.delete(sessionKey);
};


/**
 * The footer status key pi-chains publishes its usage under: pi shows it on its
 * own third footer line, and a footer add-on that places status keys (such as pi-footer)
 * finds it by this key alone. The text is plain text with its own ANSI color.
 */
export const USAGE_STATUS_KEY = "chains-usage";

/**
 * The footer status key pi-chains publishes its model display under: the whole display
 * pi's own footer shows today, such as "(chain) pm → claude-opus-5-5 • high". A footer add-on
 * that replaces pi's footer finds it by this key alone and places it where pi's footer did.
 * The text is plain text in gray, the way pi's footer dims the display it replaces.
 */
export const MODEL_STATUS_KEY = "chains-model";

/** One day in milliseconds: a reset further than this away names its weekday in the footer status. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a pane with a screen waits between asks of the usage reader, in milliseconds: one
 * minute, as the person agreed (the Spec's departure from the screens page). A test shortens
 * it through PI_CHAINS_USAGE_TEST_FOOTER_REFRESH_MS so an idle pane can be watched asking
 * again without waiting a minute.
 */
const FOOTER_REFRESH_MS = 60_000;

/**
 * How old a shown number may be before its age joins the text, in milliseconds: more than
 * three minutes, which a check landing on the minute never reaches, so the age marks a
 * number checks have stopped renewing.
 */
const STALE_NUMBER_MS = 3 * 60_000;

/** The pane's ask interval: the test-shortened minute where a test set one, else the minute. */
const footerRefreshMsOf = (): number => {
	const shortened = Number(process.env.PI_CHAINS_USAGE_TEST_FOOTER_REFRESH_MS);

	return Number.isFinite(shortened) && shortened > 0 ? shortened : FOOTER_REFRESH_MS;
};

/**
 * How to ask the usage reader on a pane's minute timer, supplied by the caller that knows the
 * session's accounts (lib/chain/chains.ts) while this part only schedules it: publishing a
 * status still asks nothing itself, and a session with no screen is given no such callback,
 * so it keeps no minute timer. It may settle however late; the timer re-arms only after it
 * does, so a slow ask never overlaps the next.
 */
export type UsageStatusRefresh = () => void | Promise<void>;

/**
 * How to publish one session's footer status, captured from its handler ctx while that ctx is
 * live: setStatus may still be called after the handler returns (a late usage-reader reading,
 * or the timer a shown reset time sets), when the ctx itself may be stale. Calling through
 * the captured ctx throws that stale-ctx error instead, which the publisher catches.
 */
export type UsageStatusPublisher = (text: string | undefined) => void;

/**
 * One session's footer status: the account it currently describes (undefined when the model in
 * use maps to no account, so publishing clears the status), how to publish it, the timer
 * that turns a shown reset time to unknown when it passes, the minute timer that asks the
 * reader again once a minute while the pane is open, idle or busy (with the callback it
 * runs; renewing that callback keeps a running timer's due time), and the last text
 * actually published, so a pane is redrawn only when its text changes.
 */
type UsageStatus = {
	account: string | undefined;
	publisher: UsageStatusPublisher;
	timer: ReturnType<typeof setTimeout> | undefined;
	refreshTimer: ReturnType<typeof setTimeout> | undefined;
	refresh: UsageStatusRefresh | undefined;
	published: { text: string | undefined } | undefined;
};

/** Each session's footer status, by session id. */
const usageStatuses = new Map<string, UsageStatus>();

/**
 * The ANSI color of a percent spent: green below 60 percent, orange from 60, red from 85,
 * and gray for unknown (handled where a reading is missing, not here). These are the bands
 * the menu-bar app colors its windows with, kept here so a pane and the menu bar agree.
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
	const fiveHour = fiveHourReadingOf(account);
	const weekly = weeklyReadingOf(account);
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
	const time = localTimeOf(resetsAt);

	return resetsAt - now > ONE_DAY_MS ? `${WEEKDAY_NAMES[new Date(resetsAt).getDay()]} ${time}` : time;
};

/**
 * How old a shown number is, as the text ends with it once it is more than three minutes old:
 * whole minutes below an hour ("8m old"), hours and the minutes past them at an hour and
 * more ("1h4m old"), never seconds. Undefined while the number is three minutes old or
 * fresher, and after a good check renews it the age leaves the text again.
 */
const ageLabelOf = (checkedAt: number, now: number): string | undefined => {
	const ageMs = now - checkedAt;

	if (!(ageMs > STALE_NUMBER_MS)) {return undefined;}

	const minutes = Math.floor(ageMs / 60_000);

	return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m old` : `${minutes}m old`;
};

/**
 * The footer status text for one account: "<account> 5h <percent>% · resets <HH:MM>", or with
 * "wk" for the weekly window when it is the more used one (shownWindowOf), its reset naming
 * the weekday when it is more than a day away, in the band color of how full that window is. Else "<account> 5h usage unknown" in gray when
 * neither window has a reading still ahead of its reset time. A reading whose reset time has
 * passed counts as unknown until a new one arrives, so the text never shows a reset time in
 * the past as if it were still ahead. A number more than three minutes old — checks failing,
 * so nothing has renewed it — ends with its age (ageLabelOf) until a good check renews it.
 */
const usageStatusText = (account: string, shown: ShownWindow | undefined, now: number): string => {
	if (shown === undefined) {return `${ANSI_GRAY}${account} 5h usage unknown${ANSI_RESET}`;}

	const { label, reading } = shown;
	const percent = Math.round(reading.percent);
	const age = ageLabelOf(reading.checkedAt, now);

	return `${usageColorOf(percent)}${account} ${label} ${percent}% \u00b7 resets ${resetLabelOf(reading.resetsAt, now)}${age === undefined ? "" : ` \u00b7 ${age}`}${ANSI_RESET}`;
};

/**
 * Publish one session's footer status for the account it currently describes, clearing the
 * status when it describes none — but only when the text changed since the one last
 * published for this session, so the many asks and answers that land on the same text
 * redraw nothing — and re-arm the timer that turns the text to unknown when the shown reset
 * time passes. It never throws: a publisher called through a stale ctx throws pi's
 * stale-ctx error, and that becomes no status (and nothing marked published, so the next
 * publish tries again), never a crashed answer or a crashed late reading.
 */
export const publishUsageStatus = (sessionKey: string): void => {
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

		if (status.published === undefined || status.published.text !== text) {
			status.publisher(text);
			status.published = { text };
		}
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

/**
 * How long until a session's next minute ask: timed for when the number it shows comes due
 * at the reader — one interval (plus a small buffer, so the ask's own time to reach the
 * reader's due decision puts it past the minute) after that number was checked — rather
 * than one interval after the ask that last ran. An ask that starts a check settles only
 * when the check lands (the caller's waited ask), and the reading it lands carries that
 * landing as its checked time, so the next ask falls due a minute after the landing
 * however long the check took; an ask timed from its own start would instead find the
 * landed number just short of a minute old, start nothing, and check again a minute
 * after that. With no number showing, or the shown one's due time already past (checks
 * failing leave its checked time behind), the next ask is one interval out, so a failing
 * provider is asked on the minute and never spun on.
 */
const refreshDelayOf = (sessionKey: string, now: number): number => {
	const interval = footerRefreshMsOf();
	const status = usageStatuses.get(sessionKey);
	const shown = status?.account !== undefined ? shownWindowOf(status.account, now) : undefined;

	if (shown === undefined) {return interval;}

	const dueAt = shown.reading.checkedAt + interval + Math.min(1000, Math.max(1, Math.floor(interval / 10)));

	return dueAt > now ? dueAt - now : interval;
};

/**
 * Arm one session's minute timer: when the shown number comes due (refreshDelayOf) it runs
 * the session's refresh callback (the caller's waited ask of the usage reader), then arms
 * itself again, so a pane asks once a minute for as long as it is open, idle or busy, and a
 * slow ask never piles a second one on itself. The timer is unref'd, so it never keeps pi
 * from exiting, and it is cleared with the session (clearUsageStatus), so it never outlives
 * its session.
 */
const armFooterRefresh = (sessionKey: string): void => {
	const status = usageStatuses.get(sessionKey);

	if (status === undefined || status.refresh === undefined) {return;}

	if (status.refreshTimer !== undefined) {clearTimeout(status.refreshTimer);}

	// The callback and the entry are read back from the map when the timer fires, never held
	// from arm time: registering a publisher again (every answer does) replaces the session's
	// entry object, and the timer must go on running the current entry's callback.
	const now = Date.now();
	const delay = refreshDelayOf(sessionKey, now);

	const timer = setTimeout(() => {
		const current = usageStatuses.get(sessionKey);

		if (current === undefined || current.refresh === undefined) {return;}

		current.refreshTimer = undefined;
		void Promise.resolve()
			.then(() => current.refresh?.())
			.catch(() => undefined)
			.finally(() => {
				const still = usageStatuses.get(sessionKey);

				if (still !== undefined && still.refresh !== undefined) {armFooterRefresh(sessionKey);}
			});
	}, delay);

	timer.unref();
	status.refreshTimer = timer;
};

/**
 * Record which account a session's footer status describes and how to publish it, captured
 * while its ctx is live, and optionally the callback its minute timer runs. Timers already
 * armed for the session and the last text published survive a re-registration that gives no
 * callback (an answer re-recording the publisher), so shutdown can still clear them and an
 * unchanged text is still not redrawn. A callback given while a timer is already running
 * replaces the callback but keeps the timer and its due time: the router renews the callback
 * at every routed request, and re-arming from each one would push the ask back forever on a
 * busy pane whose requests come closer together than the minute, so its old number would
 * stand for as long as the work runs. A callback given with no timer running (the first arm,
 * or one fired and asking meanwhile, whose settle re-arms) arms it timed for when the shown
 * number comes due. An explicit null clears the timer, as a session with no screen or
 * nothing to ask about is given.
 */
export const registerUsageStatusPublisher = (
	sessionKey: string,
	account: string | undefined,
	publisher: UsageStatusPublisher,
	refresh?: UsageStatusRefresh | null,
): void => {
	const previous = usageStatuses.get(sessionKey);

	// A callback renewing a running timer keeps that timer and its due time (see above):
	// only a callback with no timer running arms a fresh one, and an explicit null clears it.
	const keepTimer = refresh !== undefined && refresh !== null && previous?.refreshTimer !== undefined;

	const status: UsageStatus = {
		account,
		publisher,
		timer: previous?.timer,
		refreshTimer: refresh === undefined || keepTimer ? previous?.refreshTimer : undefined,
		refresh: refresh === undefined ? previous?.refresh : (refresh ?? undefined),
		published: previous?.published,
	};

	usageStatuses.set(sessionKey, status);

	if (refresh !== undefined && !keepTimer) {
		if (previous?.refreshTimer !== undefined) {clearTimeout(previous.refreshTimer);}

		if (refresh !== null) {armFooterRefresh(sessionKey);}
	}
};

/** Forget one session's footer status, its reset timer and its minute timer: the session is gone, so nothing may ask or publish for it again. */
export const clearUsageStatus = (sessionKey: string): void => {
	const status = usageStatuses.get(sessionKey);

	if (status?.timer !== undefined) {clearTimeout(status.timer);}

	if (status?.refreshTimer !== undefined) {clearTimeout(status.refreshTimer);}

	usageStatuses.delete(sessionKey);
};

/**
 * The model display pi's own footer shows, as the chains-model text: the provider in parentheses,
 * the model or role id, " • <level>" for a reasoning model (" • thinking off" at the off level),
 * and for a Chain role, " → <model> • <level>" naming its serving seat when `showServing` says so.
 * The model and level named after the arrow are always the serving seat's, never the latest
 * successful answer's: a routed seat's arrow shows from the moment its request goes out, and a
 * seat that failed stays named from the record until another request is routed or another model
 * or role is selected. A predicted seat's arrow shows only when `showServing` says the
 * conversation already holds a successful answer — with none, the role stands alone until the
 * first request goes out, while the usage text already names the predicted seat's login — and
 * with no serving seat at all, as when no seat may take a request, the role stands alone too.
 * The text is gray, in pi-chains' own ANSI, as the usage status is. Whether `showServing` holds
 * is the caller's to work out from the session's branch, because only it can read that branch.
 */
export const modelStatusText = (
	model: { provider: string; id: string; reasoning?: boolean },
	level: ThinkingLevel | undefined,
	serving: ServingSeat | undefined,
	showServing: boolean,
): string => {
	let text = `(${model.provider}) ${model.id}`;

	if (model.reasoning === true) {
		text += level === undefined || level === "off" ? " • thinking off" : ` • ${level}`;
	}

	if (serving && showServing) {text += ` → ${serving.model} • ${serving.thinking}`;}

	return `${ANSI_GRAY}${text}${ANSI_RESET}`;
};

/**
 * How to publish one session's usage status from a live ctx, captured while the ctx is live
 * and publishing only in TUI mode: a session with no interface publishes no status, and a
 * caller through a stale ctx sees publishUsageStatus swallow the stale-ctx error.
 */
export const usageStatusPublisherOf = (ctx: ExtensionContext, captured: CapturedContext): UsageStatusPublisher => (text) => {
	if (captured.mode !== "tui") {return;}

	ctx.ui.setStatus(USAGE_STATUS_KEY, text);
};

/**
 * Publish one session's chains-model status from its ctx, clearing it when no model is
 * selected. Only a TUI session publishes: a session with no interface (print or RPC mode)
 * publishes nothing, as the usage status does. It never throws, so a stale ctx or a status
 * pi refuses becomes no status, never a stopped session. The text itself is this part's;
 * this adapter only reads what it needs from the live ctx: the model,
 * its thinking level, the session's serving seat, and whether a predicted seat may be named —
 * only when the conversation already holds a successful answer, which only this ctx's branch
 * can say.
 */
export const publishModelStatus = (ctx: ExtensionContext, thinkingLevel?: ThinkingLevel): void => {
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
 * Record one answer's readings for the request it came from, publishing the session's
 * usage status from them. This answer came from this account, so its reading is
 * credited to routed.account. The login shown is the serving seat's, routed or
 * predicted, when the record holds one for this role: a late reading for an earlier
 * login (a late usage-reader reading arriving after a fall, say) never changes the login the
 * footer names, and sessions sharing a process never show each other's seat. The
 * publisher is captured while the ctx is live and publishes only in TUI mode: a
 * session with no interface (print or RPC) publishes no status, and a usage-reader
 * reading applied after the handler returns publishes through the same captured
 * publisher. The readings themselves are recordProviderResponse's in
 * lib/chain/readings.ts, which also owns the reader asks beside an answer, the
 * timing rules inside the reader, and the reader's open checks stopped at
 * session shutdown; `applyPlannedMark` is early moves' set-or-clear for a watched-window
 * reading, passed through to it.
 */
const recordRoutedAnswer = (
	ctx: ExtensionContext,
	routed: RoutedRequest,
	headers: Record<string, string>,
	status: number,
	moveThresholds: MoveThresholds,
	now: number,
	captured: CapturedContext,
	sessionKey: string,
	applyPlannedMark: ApplyPlannedMark,
): void => {
	const shownAccount = (ctx.model ? servingSeatOf(sessionKey, ctx.model)?.login : undefined) ?? routed.account;

	registerUsageStatusPublisher(sessionKey, shownAccount, usageStatusPublisherOf(ctx, captured));

	recordProviderResponse({
		routed,
		headers,
		status,
		captured,
		moveThresholds,
		now,
		publishStatus: () => publishUsageStatus(sessionKey),
		applyPlannedMark,
	});
};

/**
 * One provider answer, attributed to the account the router sent that request to, or,
 * for a model picked by hand, to the account that model maps to
 * (handPickedAccountOf): a hand-picked model's answer records its readings exactly as
 * a routed answer does, into the same per-account readings, so they feed both the
 * footer status and — the watched one alone — the planned marks. A hand-picked
 * model that maps to no account records nothing, as its status shows nothing. A Codex
 * answer over HTTP also holds its refusal headers for this request's settle (seat
 * choice reads them there); a later refusal event for the same request merges into
 * them. Only the choice of request happens here; the readings are recorded by
 * recordRoutedAnswer above.
 */
export const recordAnswer = (
	ctx: ExtensionContext,
	lastRouted: LastRoutedHolder,
	headers: Record<string, string>,
	status: number,
	moveThresholds: MoveThresholds,
	now: number,
	applyPlannedMark: ApplyPlannedMark,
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

	const captured: CapturedContext = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	// A Codex answer over HTTP carries its windows and reason name in its response headers:
	// hold them for this request's settle, where they describe its mark if it was refused.
	if (routed.api === CODEX_API) {holdResponseRefusal(sessionKey, routed.provider, routed.model, headers);}

	recordRoutedAnswer(ctx, routed, headers, status, moveThresholds, now, captured, sessionKey, applyPlannedMark);
};

/**
 * One raw provider stream event, before pi reduces it to an answer or an error
 * sentence. A Codex refusal event is read here, while pi still carries its reset
 * time, its windows and its reason: its windows go through recordRoutedAnswer exactly
 * as an HTTP answer's headers do, and the refusal itself is held by the event's own
 * provider and model until this session's settle describes the mark from it. Beside a
 * successful answer, a Codex rate_limits event carries the answer's windows instead
 * of response headers (the connection reports no HTTP response at all): its headers
 * go through that same recording, so a window is known by its length, and its
 * five-hour reading is saved to the usage reader and sets the planned mark
 * and the footer status exactly as an HTTP answer's does. It is a reading only —
 * nothing is held for a settle, since no refusal rode on it. The login is each
 * event's own, never the last routed seat, so two sessions sharing one process never
 * use each other's refusal or reading. Any other event is not this handler's:
 * pi-chains opens no request of its own and changes nothing in pi to hear it. It
 * holds no ctx past this call, and a reading it records may still publish after the
 * session was disposed, through the publisher captured while the ctx was live.
 */
export const recordStreamAnswer = (
	event: ProviderStreamEvent,
	ctx: ExtensionContext,
	moveThresholds: MoveThresholds,
	now: number,
	applyPlannedMark: ApplyPlannedMark,
): void => {
	if (event.api !== CODEX_API) {return;}

	const refusal = codexRefusalOf(event.data, now);
	const rateLimitHeaders = refusal === undefined ? codexRateLimitsHeadersOf(event.data) : undefined;

	if (refusal === undefined && rateLimitHeaders === undefined) {return;}

	const captured = capturedOf(ctx);
	const sessionKey = captured.session ?? "";

	if (refusal !== undefined) {holdStreamRefusal(sessionKey, event.provider, event.model, refusal);}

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
	recordRoutedAnswer(ctx, routed, refusal?.headers ?? rateLimitHeaders ?? {}, refusal?.status ?? 200, moveThresholds, now, captured, sessionKey, applyPlannedMark);
};
