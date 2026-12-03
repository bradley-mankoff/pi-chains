# pi-chains

Chains for pi: one model per role that falls back through an ordered list of models when a request fails, marking an account used up when it runs out of usage.

The Chains file is `PI_CHAINS_FILE` when it names an existing file, else `<agent dir>/chains.json`, where the agent dir is `PI_CODING_AGENT_DIR` when set and `~/.pi/agent` otherwise. A `PI_CHAINS_FILE` that names no file falls through to the agent folder, so a pane before its first copy still runs on the Mac-wide Chains; any other problem with that file is reported with that path and registers nothing from the agent folder. The used-up account marks are kept in `${XDG_STATE_HOME:-~/.local/state}/pi-chains/accounts.json`, one file for every pi session on the Mac whatever its agent dir. A used-up account is tried again once its mark is 15 minutes old (`RETRY_AFTER` in `extensions/chains.ts`): the first request that reaches it writes the try to the file before the request goes out, so other sessions skip it for another 15 minutes. A request that answers removes the mark, and one that runs out again marks the account afresh. So a plan upgrade or an early reset is noticed within 15 minutes, with no step from the person.

Moved out of the Factory (github.com/bradley-mankoff/factory) at its commit 9aaed8d on 2026-11-08, because pi extensions and herdr plugins are tools of the Human's own setup rather than parts of the Factory (Factory Bead fac-qpv.8). The Factory installs it as a dependency.

Install: `pi install git:github.com/bradley-mankoff/pi-chains`

Development: `npm run lint` lints the code (Cloudflare Oxlint preset plus the vendored anti-slop rules in `lint/anti-slop/`); `npm test` runs the tests.
