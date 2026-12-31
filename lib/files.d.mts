/** One JSON value: the files hold only JSON. */
export type JsonValue = string | number | boolean | null | Array<JsonValue> | { [key: string]: JsonValue };

/** One JSON object from a file: field values are JSON, never functions. */
export type JsonObject = { [key: string]: JsonValue };

/** Whether a value is a plain JSON object. */
export declare function isObject(value: unknown): value is JsonObject;

/** What a caught value reports: an Error's message, else the value written out. */
export declare function errorMessage(error: unknown): string;

/** Read one JSON file as an object, or the reason it is not one. A missing file is an empty object. */
export declare function readJsonObject(path: string): { file: JsonObject } | { problem: string };

/**
 * Write text to a file in one move: a temporary file beside it, renamed over it, so no reader sees half of it.
 * `mode`, when given, is set on the temporary file before the rename, so the file at `path`
 * never stands readable by others for a moment.
 */
export declare function writeFileInOneMove(path: string, text: string, mode?: number): void;

/**
 * Take a lock beside a file, waiting while another process holds it and taking a lock left by a
 * process that died. False when the lock is never taken within `waitMs`; a lock older than
 * `staleMs` counts as abandoned.
 */
export declare function acquireFileLock(lockPath: string, waitMs: number, staleMs: number): boolean;
