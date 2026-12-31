/**
 * The routing log.
 *
 * Every routing decision is also written to one routing log shared by every pi session on the
 * Mac, beside the accounts file: ${XDG_STATE_HOME:-~/.local/state}/pi-chains/routing.jsonl. One
 * JSON line a routing event: a fall after an account ran out, a fall after any other error, a climb
 * back on any request but a pi retry (the line names the request's reason), a mark set, a mark
 * cleared, a planned mark set, a planned mark cleared, a planned move, a retry probe claimed, a
 * resume timer set, a resume fired, an unavailable mark set, an unavailable mark cleared and a Chains
 * file re-read that validated.
 * Each line names the time, the event, the session, the role, the account and model the session
 * left and the account and model it moved to, and the reset time when there is one. A mark_set
 * line also names why the login was refused (its reason), whether the reset time was given or
 * guessed (resetSource), and the provider's raw reason name where it gave one (rawReason)
 * beside its reason; it never carries the whole refusal event, which can hold account
 * details. Lines older than 30 days are dropped when the log is written. Appending holds a
 * lock beside the log, so
 * sessions in different pi processes neither lose nor interleave each other's lines. A write
 * that fails is reported once, as a failed accounts write is, and never stops a request.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { acquireFileLock, errorMessage, isObject, writeFileInOneMove } from "../files.mjs";
import { accountsPath } from "./shared-file.js";
import { reportOnce } from "./reporting.js";
import type { ResetSource } from "./usage-limits.js";

/** The service tier Codex fast mode sends a request at: the only tier pi-chains ever sets. */
export type ServiceTier = "priority";

/** One seat a routing line names: the account a session reached a model through, and the model. */
export type RoutingSeat = { account: string; model: string };

/** The kind of routing event one log line records: a fall, a climb back, a mark set or cleared, a planned mark set or cleared, a retry probe, a resume timer set or fired, or a Chains file re-read that validated — its reason naming any roles the re-read added or removed when it re-registered them. */
export type RoutingEventKind =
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
	resetSource?: ResetSource;
	rawReason?: string;
	utilization?: number;
	windowId?: string;
	serviceTier?: ServiceTier;
};

/**
 * What one routing event's caller knows: the event's kind and the seats it moved between. It
 * carries the mode and session id read from the caller's ctx, never the ctx itself, so a
 * routing line written after that ctx went stale (a usage reading applied when it arrives,
 * after the session was disposed) still names its session and never throws.
 */
export type RoutingEventDetails = {
	event: RoutingEventKind;
	role: string;
	mode: ExtensionContext["mode"] | undefined;
	session: string | null;
	from: RoutingSeat | null;
	to: RoutingSeat | null;
	reason?: string;
	resetsAt?: number;
	resetSource?: ResetSource;
	rawReason?: string;
	utilization?: number;
	windowId?: string;
	serviceTier?: ServiceTier;
};

/** How long a routing line stays in the log: lines older than this are dropped when the log is written. */
const ROUTING_LOG_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

/** How long a writer waits to take the routing log's lock before appending without it, so its line is not lost. */
const ROUTING_LOG_LOCK_WAIT_MS = 10_000;

/** How old the routing log's lock must be before a writer takes it as abandoned and removes it. */
const ROUTING_LOG_LOCK_STALE_MS = 10_000;

/** The Mac's routing log: one file beside the accounts file, shared by every pi session. */
const routingLogPath = (): string => join(dirname(accountsPath()), "routing.jsonl");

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
 * Append one routing line to the shared log, dropping lines older than ROUTING_LOG_MAX_AGE first.
 * The lock keeps several pi processes from losing or interleaving each other's lines while the
 * aged lines are rewritten away. A failed write is reported once and never thrown to the request.
 */
const writeRoutingLog = (routingLine: RoutingLine, now: number, mode?: ExtensionContext["mode"]): void => {
	const path = routingLogPath();

	try {
		mkdirSync(dirname(path), { recursive: true });
		const lockPath = `${path}.lock`;
		const locked = acquireFileLock(lockPath, ROUTING_LOG_LOCK_WAIT_MS, ROUTING_LOG_LOCK_STALE_MS);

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
				writeFileInOneMove(path, kept.length > 0 ? `${kept.join("\n")}\n` : "");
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
export const logRoutingEvent = (details: RoutingEventDetails): void => {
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

	if (details.resetSource !== undefined) {line.resetSource = details.resetSource;}

	if (details.rawReason !== undefined) {line.rawReason = details.rawReason;}

	if (details.utilization !== undefined) {line.utilization = details.utilization;}

	if (details.windowId !== undefined) {line.windowId = details.windowId;}

	if (details.serviceTier !== undefined) {line.serviceTier = details.serviceTier;}

	writeRoutingLog(line, now, details.mode);
};
