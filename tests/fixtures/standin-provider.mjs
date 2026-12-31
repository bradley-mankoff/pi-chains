/**
 * A stand-in provider part for the usage reader, added by a test with no change in the
 * Chain extension (pi-chains-okq.24.14): one login for each pi login named `standin-*`,
 * checked against a stand-in service address (a test names it with
 * PI_CHAINS_STANDIN_USAGE_URL, else the dead stand-in address below, which the test
 * provider in tests/fixtures/test-provider.ts answers from the payload file it is
 * given). Its answers carry no usage numbers the extension reads, so it declares
 * `answersCarryUsage: false`, and its models speak the `standin-api` API, which it
 * declares as `api`. The window an early move watches is the five-hour one.
 */
const DEFAULT_USAGE_URL = "https://standin.invalid/usage";

/** The stand-in provider part: one login per `standin-*` pi login, watched by its five-hour window. */
export const standInProvider = {
	id: "standin",
	watchWindowId: "five_hour",
	api: "standin-api",
	answersCarryUsage: false,

	findLogins: async (context) => {
		const names = [...context.authByName.keys()].filter((name) => name.startsWith("standin-")).sort((left, right) => left.localeCompare(right));

		return names.map((name) => ({ id: `standin:${name}`, piLogins: [name], name }));
	},

	check: async (login, context) => {
		const entry = context.authByName.get(login.name ?? "");
		const key = typeof entry?.key === "string" && entry.key.length > 0 ? entry.key : typeof entry?.access === "string" && entry.access.length > 0 ? entry.access : undefined;

		if (key === undefined) {
			return { state: "signed-out", reason: "no stand-in key in pi's auth.json" };
		}

		const url = context.env.PI_CHAINS_STANDIN_USAGE_URL || DEFAULT_USAGE_URL;
		const fetched = await context.fetchJson(url, { Authorization: `Bearer ${key}`, Accept: "application/json" });

		if (!("body" in fetched)) {
			return fetched;
		}

		const body = fetched.body;
		const percentUsed =
			typeof body === "object" && body !== null && typeof body.percentUsed === "number" && Number.isFinite(body.percentUsed) ? body.percentUsed : undefined;
		const resetsAt =
			typeof body === "object" && body !== null && typeof body.resetsAt === "string" ? Date.parse(body.resetsAt) : Number.NaN;

		if (percentUsed === undefined) {
			return { state: "failed", reason: "the stand-in reply had no usage window" };
		}

		return { state: "good", windows: [{ id: "five_hour", percentUsed, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }] };
	},
};
