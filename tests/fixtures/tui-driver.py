"""Drive one pi TUI session in a real terminal, for the Chains tests.

Usage: python3 tui-driver.py <prompt> <answered-by> <pi args...>

Forks pi under a pseudo-terminal, types the prompt once pi's footer shows the
editor is ready, and stops pi once the answering text is on screen. It also stops
as soon as pi is gone, rather than spinning on pi's closed terminal until its own
deadline. Everything the terminal showed, stdout and stderr together, is written
to stdout. Exits 0 when the answer was seen, 1 when pi never answered within
30 seconds.

A pseudo-terminal is the only way pi enters its TUI mode: with stdin or stdout
not a terminal it runs in print mode instead, where ctx.mode is never "tui".
Node has no pseudo-terminal of its own, so this driver stands in for the
terminal a person would type into. It holds no Chains logic: it only types,
waits for the words it was told to wait for, and reports what the screen showed.
"""

import os
import pty
import select
import signal
import sys
import time

prompt, answered_by, pi_args = sys.argv[1], sys.argv[2], sys.argv[3:]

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
sent = False
settle_deadline = None
settle_seconds = float(os.environ.get("CHAINS_TEST_TUI_SETTLE_MS", "0") or 0) / 1000
deadline = time.time() + 30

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
    elif pi_gone():
        # Checked only once nothing is left to read, so pi's last words are kept.
        break
    elif ready:
        # The terminal is at its end but pi has not exited: wait instead of
        # spinning on a select that keeps reporting the closed terminal ready.
        time.sleep(0.2)

    if not sent and b"commands" in output:
        time.sleep(0.3)
        os.write(fd, f"{prompt}\r".encode())
        sent = True

    if sent and answered_by.encode() in output:
        # A test may keep pi running a little past the answer, so a status it publishes
        # when a shown reset time passes still lands before pi stops.
        if settle_deadline is None:
            settle_deadline = time.time() + settle_seconds
        if time.time() >= settle_deadline:
            break

if not pi_gone():
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)

sys.stdout.buffer.write(output)
sys.stdout.buffer.flush()
sys.exit(0 if answered_by.encode() in output else 1)
