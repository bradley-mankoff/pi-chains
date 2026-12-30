/** Run one program with no input, a time limit and a cap on its output; never throws and never blocks. */
export declare function runProgram(
	command: string,
	args: Array<string>,
	options?: { timeoutMs?: number; maxOutputBytes?: number },
): Promise<{ status: number | null; stdout: string; problem?: string }>;
