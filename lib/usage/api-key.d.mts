import type { JsonObject } from "../files.d.mts";
import type { CheckOutcome, ProviderContext } from "./reader.d.mts";

/** One key as pi reads it, or why it could not be had: no key stands there, the key command failed, or it timed out. */
export type ResolvedKey = { key: string } | { problem: "missing" | "command-failed" | "command-timed-out" };

/** A stored key value as a raw key string, where it is a non-empty string. */
export declare function rawKeyOf(value: unknown): string | undefined;

/** One login entry's raw key as pi spends it: its `key`, or its `access` where it holds no key. */
export declare function entryKeyOf(entry: JsonObject | undefined): string | undefined;

/** One login entry's own `env` object, where it stands one: its string values. */
export declare function entryEnvOf(entry: JsonObject | undefined): Record<string, string> | undefined;

/** A stored value (never a `!command`) with its `$NAME`/`${NAME}` references interpolated as pi interpolates them, or undefined when a reference has no value. */
export declare function templateValueOf(
	raw: string,
	env: Record<string, string | undefined>,
	entryEnv?: Record<string, string>,
): string | undefined;

/** Resolve one raw key value (text, a template, or a `!command`) the way pi resolves a stored config value. */
export declare function resolveApiKey(
	raw: unknown,
	context: ProviderContext,
	options?: { entryEnv?: Record<string, string> },
): Promise<ResolvedKey>;

/** One login's key in pi's order: its stored credential, then its model-list `apiKey`, then the provider's environment variable where one is named. */
export declare function resolveLoginKey(context: ProviderContext, name: string, options?: { envName?: string }): Promise<ResolvedKey>;

/** The base URLs a login uses: its model-list (`models.json`) base URL alone where one stands, otherwise every address known for it; empty where no address is known. */
export declare function baseUrlsOfLogin(context: ProviderContext, name: string): Array<string>;

/** The signed-out or failed outcome a key that could not be had earns, in the provider's own words; undefined where the key was had. */
export declare function keyProblemOutcome(
	resolved: ResolvedKey,
	providerLabel: string,
	missingReason: string,
): Extract<CheckOutcome, { state: "signed-out" | "failed" }> | undefined;
