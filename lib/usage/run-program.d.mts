/** The first of the given places that stands as a runnable program file, or undefined when none does: where a maker's program is looked for, in fixed places only. */
export declare function executableOf(candidates: Array<string>): string | undefined;

/** Where a maker's program may be found, in order: a test's stand-in place where the named environment variable sets one, else `~/.local/bin` then `/opt/homebrew/bin`. Never the shell's PATH. */
export declare function programCandidates(env: Record<string, string | undefined>, envName: string, name: string): Array<string>;

/** Run one program with no input, a time limit, additions to its environment, a working folder and a cap on each output stream; never throws and never blocks, and settles at its time limit whatever its output pipes still hold. Standard error comes back only so the caller can tell what a failed run meant; it is never shown or saved from here. */
export declare function runProgram(
	command: string,
	args: Array<string>,
	options?: { timeoutMs?: number; maxOutputBytes?: number; env?: Record<string, string>; cwd?: string },
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut?: boolean; problem?: string }>;

/** Run a maker's own usage program (`agy usage --json`, `muse usage --json`) once, at the first standing candidate, in a private temporary working folder removed afterwards, with no input and the usage programs' time limit unless the caller pinned one. The outcome carries `missing` where no candidate stands as a runnable program. */
export declare function runUsageProgram(
	context: { env: Record<string, string | undefined>; timeoutMs?: number },
	candidates: Array<string>,
	env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut?: boolean; problem?: string; missing?: boolean }>;
