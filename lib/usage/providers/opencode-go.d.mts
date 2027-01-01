import type { ProviderPart } from "../reader.d.mts";

/** Whether one base URL is OpenCode Go's own: https://opencode.ai/inference/go or the older https://opencode.ai/zen/go, each alone or followed by `/` and more. */
export declare function isOpenCodeGoBaseUrl(baseUrl: string): boolean;

/** The OpenCode Go provider part: one login per pi login on its base URL, watched by the rolling five-hour window. */
export declare const openCodeGoProvider: ProviderPart;
