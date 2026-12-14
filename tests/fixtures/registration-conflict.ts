/**
 * The pi edge that throws on model registration after start-up, as a stale runtime does when
 * Archon shares one loaded extension between the nodes of a Run and an earlier node's disposed
 * session has invalidated it: pi's extension API then throws on (un)registration.
 *
 * This fixture stands at that edge through pi's own provider registration: it registers a
 * physical model "extra" under the "chain" provider, which no Chains file names at load. When a
 * Chains edit later adds a role "extra", pi refuses the virtual-model registration for it —
 * "Virtual model chain/extra conflicts with a physical model" — exactly as the stale runtime
 * throws partway through a re-read's registrations. The physical model itself is never selected:
 * no request reaches it, and the Chains extension's registered-model list excludes the chain
 * provider either way.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function registrationConflict(pi: ExtensionAPI): void {
	pi.registerProvider("chain", {
		name: "Chains test conflicting chain model",
		api: "chains-test",
		apiKey: "test-key",
		baseUrl: "http://localhost:0",
		models: [
			{
				id: "extra",
				name: "Extra",
				reasoning: true,
				thinkingLevelMap: { max: "max" },
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 4096,
			},
		],
		streamSimple: () => createAssistantMessageEventStream(),
	});
}
