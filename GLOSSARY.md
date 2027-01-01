# Words

The words pi-chains uses in its code, its README and its Beads.

- **Login**: one signed-in provider entry in pi, such as `claude-bridge`, `codex-a` or `opencode-go`. The code also calls it an account. Two pi entries can stand for one subscription, as `anthropic` and `claude-bridge` do for Claude; they then share one usage.
- **Seat**: one model reached through one login.
- **Chain**: the ordered list of models one role runs on.
- **Usage reader**: the bottom layer of pi-chains, and the only code that asks a provider how much of a login is used. It is a module and a command. It needs no pi session and knows nothing of Chains.
- **Chain extension**: the top layer of pi-chains, the pi extension that chooses the seat and moves down the Chain. It asks the usage reader for numbers, and leaves to pi-cached-compaction whether a conversation is compacted before a move.
- **Reading**: one number the usage reader holds for a login: how much of one window is used, when that window resets and when the number was checked; for a paid-down login its balance and when that was checked, and for Token Harbor also whether its free allowance is spent and when it comes back.
- **Usage history**: the file of past readings the usage reader only ever adds to, one line for each change, so that the true cost of a subscription can be worked out later. The saved readings beside it hold only the latest.
- **Window**: the period a limit covers: five hours, a week or a month.
- **Reset credit**: an unused reset that Codex has given a seat, with a title and an expiry, which the person can spend once to empty the seat's limits. The usage reader lists them and never spends one.
- **Check**: asking a provider for a login's readings.
- **Early move**: leaving a login on purpose because its window is nearly used. pi-cached-compaction is asked first, and compacts the conversation when it is large enough. The code calls the mark behind it a planned mark.
- **Used up**: a login whose provider has refused a request because a limit is spent. It is skipped until the reset time the provider gave, or for 20 minutes when it gave none or when the workspace is out of credits or at its spending cap.
