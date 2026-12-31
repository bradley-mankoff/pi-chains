"""Drive one pi TUI session in a real terminal, for the Chains tests.

Usage: python3 tui-driver.py <prompt> <answered-by> <pi args...>

Forks pi under a pseudo-terminal, types the prompt once pi's footer shows the
editor is ready, and stops pi once the answering text is on screen. It also stops
as soon as pi is gone, rather than spinning on pi's closed terminal until its own
deadline. Everything the terminal showed, stdout and stderr together, is written
to stdout. Exits 0 when the answer was seen, 1 when pi never answered within
30 seconds.

CHAINS_TEST_TUI_STEPS may name a JSON list of further [prompt, answering text]
pairs to type in the same session after the first, each once the previous step's
answering text is on screen and the terminal has gone quiet, as it does when the
turn has settled and the editor is ready again (the footer hint is not redrawn
then, so its words do not return).

CHAINS_TEST_TUI_QUIT_AFTER_ANSWER=1 asks pi to quit itself (/quit, as a person
leaving would) once the settle past the answer is up, instead of killing it:
the driver then reports success only if pi is gone within five seconds, so a
session held open by a timer that outlives it fails instead of passing.

A pseudo-terminal is the only way pi enters its TUI mode: with stdin or stdout
not a terminal it runs in print mode instead, where ctx.mode is never "tui".
Node has no pseudo-terminal of its own, so this driver stands in for the
terminal a person would type into. It holds no Chains logic: it only types,
waits for the words it was told to wait for, and reports what the screen showed.
"""

import json
import os
import pty
import select
import signal
import sys
import time

prompt, answered_by, pi_args = sys.argv[1], sys.argv[2], sys.argv[3:]

steps = [[prompt, answered_by], *json.loads(os.environ.get("CHAINS_TEST_TUI_STEPS") or "[]")]

pid, fd = pty.fork()

if pid == 0:
    os.execvpe("pi", ["pi", *pi_args], os.environ)


def pi_gone():
    try:
        waited_pid, _status = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        # An earlier call already collected pi's exit.
        return True

    return waited_pid == pid


output = b""
step = 0
sent = False
search_from = 0
last_data_at = time.time()
answered = False
settle_deadline = None
settle_seconds = float(os.environ.get("CHAINS_TEST_TUI_SETTLE_MS", "0") or 0) / 1000
quit_after_answer = os.environ.get("CHAINS_TEST_TUI_QUIT_AFTER_ANSWER") == "1"
quit_deadline = None
# A test that watches a real minute pass names its own deadline in milliseconds;
# every other session keeps the thirty seconds above.
deadline = time.time() + float(os.environ.get("CHAINS_TEST_TUI_DEADLINE_MS", "30000") or 30000) / 1000

while time.time() < deadline:
    ready, _, _ = select.select([fd], [], [], 0.2)
    data = b""

    if ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            pass

    if data:
        output += data
        last_data_at = time.time()
    elif pi_gone():
        # Checked only once nothing is left to read, so pi's last words are kept.
        break
    elif ready:
        # The terminal is at its end but pi has not exited: wait instead of
        # spinning on a select that keeps reporting the closed terminal ready.
        time.sleep(0.2)

    step_prompt, step_answered_by = steps[step]

    ready = b"commands" in output[search_from:] if step == 0 else time.time() - last_data_at >= 0.7

    if not sent and ready:
        time.sleep(0.3)
        os.write(fd, f"{step_prompt}\r".encode())
        sent = True
        search_from = len(output)

    if sent:
        found = output.find(step_answered_by.encode(), search_from)

        if found != -1:
            if step + 1 < len(steps):
                step += 1
                sent = False
                search_from = found + len(step_answered_by.encode())
            else:
                answered = True
                # A test may keep pi running a little past the answer, so a status it publishes
                # when a shown reset time passes still lands before pi stops.
                if settle_deadline is None:
                    settle_deadline = time.time() + settle_seconds
                if time.time() >= settle_deadline:
                    if quit_after_answer and quit_deadline is None:
                        # Ask pi to leave as a person would, and give its exit five
                        # seconds: gone by then is the prompt exit the test judges.
                        os.write(fd, b"/quit\r")
                        quit_deadline = time.time() + 5
                    elif quit_deadline is not None:
                        if pi_gone():
                            break
                        if time.time() >= quit_deadline:
                            answered = False
                            break
                    else:
                        break

if not pi_gone():
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)

sys.stdout.buffer.write(output)
sys.stdout.buffer.flush()
sys.exit(0 if answered else 1)
