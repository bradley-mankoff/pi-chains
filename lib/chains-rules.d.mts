/** The Chains file's reserved top-level key: move thresholds by account, never a role. */
export declare const ACCOUNTS_KEY: string;

/**
 * The thinking levels a Chain entry may use, copied from pi-ai's
 * ModelThinkingLevel rather than imported. A pi upgrade that adds a level
 * must add it here too.
 */
export declare const THINKING_LEVELS: readonly ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** One thinking level a Chain entry may use. */
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** The API an account's Claude models use through pi-claude-bridge. */
export declare const CLAUDE_BRIDGE_API: string;

/** The API a built-in Claude account's models use. */
export declare const ANTHROPIC_API: string;

/** The APIs a Claude account's models use. */
export declare const CLAUDE_APIS: ReadonlySet<string>;

/** The API a Codex account's models use. */
export declare const CODEX_API: string;

/** The API a Muse Code login's models use. */
export declare const MUSE_CODE_API: string;

/** The other API that takes a service tier. */
export declare const OPENAI_RESPONSES_API: string;

/** The APIs that take a service tier. */
export declare const TIER_APIS: ReadonlySet<string>;

/** The base URL prefix that names an OpenCode Go account. */
export declare const OPENCODE_GO_BASE_URL_PREFIX: string;

/** The default move-at percent for a Claude account. */
export declare const CLAUDE_MOVE_THRESHOLD: number;

/** The default move-at percent for a Codex account. */
export declare const CODEX_MOVE_THRESHOLD: number;

/** The default move-at percent for an OpenCode Go account. */
export declare const OPENCODE_GO_MOVE_THRESHOLD: number;

/** The default move-at percent for an account on no known API. */
export declare const FALLBACK_MOVE_AT: number;

/** One account's default move-at percent, from the APIs and base URLs its models are known by. */
export declare function defaultMoveAtPercent(apis: Iterable<string>, baseUrls: Iterable<string>): number;

/** One JSON value: the files hold only JSON. */
export type JsonValue = string | number | boolean | null | Array<JsonValue> | { [key: string]: JsonValue };

/** One JSON object from a file: field values are JSON, never functions. */
export type JsonObject = { [key: string]: JsonValue };

/** Whether a value is a plain JSON object. */
export declare function isObject(value: unknown): value is JsonObject;

/** Whether a value is a move-at percent: a number from 1 to 100. */
export declare function isPercent(value: unknown): value is number;

/** Assign one own data property, even for a key named "__proto__". */
export declare function setOwn<T>(object: Record<string, T>, key: string, value: T): void;

/** What a caught value reports: an Error's message, else the value written out. */
export declare function errorMessage(error: unknown): string;

/** Read one JSON file as an object, or the reason it is not one. A missing file is an empty object. */
export declare function readJsonObject(path: string): { file: JsonObject } | { problem: string };

/** The folder a Chains file lives in, after resolving links. */
export declare function chainsFileDir(path: string): string;

/** Whether a string can name one folder or file beside others. */
export declare function isPathSegment(value: string): boolean;

/** The owner and repo a git origin names as owner/repo, when it names them. */
export declare function ownerRepoOfOrigin(origin: string): { owner: string; repo: string } | undefined;

/** The project file beside the Mac's Chains file for one folder name or owner/repo pair. */
export declare function projectChainsPath(macPath: string, segments: Array<string>): string | undefined;

/** One Chain entry as read: its model bare, its seats in full, its thinking level, and its fast switch when it has one. */
export type ChainEntry = { model: string; thinking: ThinkingLevel; seats: Array<string>; fast?: boolean };

/** One Chain entry in the form the Chains file stores it. */
export type StoredChainEntry = { model: string; thinking: ThinkingLevel; seats?: Array<string>; fast?: boolean };

/** Read one stored Chain entry, beside any non-boolean "fast" value written out for the caller to report. */
export declare function readEntry(value: unknown): { entry: ChainEntry; nonBooleanFast: string | undefined } | undefined;


/** One stored Chain in canonical stored form: its valid entries only, or undefined when no valid entry remains. */
export declare function canonicalStoredChain(value: unknown): Array<StoredChainEntry> | undefined;

/** The Mac's Chains as parsed: its Chains, the roles it names with an empty list, and every role it names. */
export type MacChains = { chains: Record<string, Array<ChainEntry>>; emptyRoles: Array<string>; namedRoles: Array<string> };

/** One project's Chains as parsed: its valid Chains, the roles it removes, its malformed roles, and every role it names. */
export type ProjectChains = { chains: Record<string, Array<ChainEntry>>; removals: Array<string>; malformedRoles: Array<string>; namedRoles: Array<string> };

/** The effective Chains: the merged Chains, the roles among them with no entries, and every role the files name. */
export type EffectiveChains = { chains: Record<string, Array<ChainEntry>>; emptyRoles: Array<string>; effectiveRoles: Array<string> };

/**
 * One stored Chains file's roles as parsed: its Chains, the roles it names with an empty list
 * (empty in the Mac's file, removals in a project's), its malformed roles beside the problem and
 * warning each produced, with no file prefix, and every role it names.
 */
export type ParsedStoredChains = {
	chains: Record<string, Array<ChainEntry>>;
	emptyRoles: Array<string>;
	removals: Array<string>;
	malformedRoles: Array<string>;
	namedRoles: Array<string>;
	problems: Array<string>;
	warnings: Array<string>;
};

/** Parse one stored Chains file's roles, in Mac or project scope as `projectScope` says. */
export declare function parseStoredChains(file: JsonObject, projectScope: boolean): ParsedStoredChains;

/** Merge a project's parsed Chains over the Mac's. */
export declare function mergeProjectChains(mac: MacChains, project: ProjectChains | undefined): EffectiveChains;

/** The effective Chains file for one project scope, as stored, keeping keys the merge does not manage. */
export declare function effectiveChainsFile(macFile: JsonObject, projectFile: JsonObject): JsonObject;
