"""Test-only kernel that hangs on its first start as ipykernel can when a port is taken.

ipykernel then waits to close the sockets it did bind, so it is alive, deaf and
in its own process group. Every later start is a real kernel.
"""

import json
import os
import pathlib
import runpy
import signal
import sys
import time

pid_file = pathlib.Path(sys.argv.pop(1))
if pid_file.exists():
    runpy.run_module("ipykernel_launcher", run_name="__main__", alter_sys=True)
else:
    for name in ("SIGINT", "SIGTERM", "SIGHUP"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), signal.SIG_IGN)
    pid_file.write_text(str(os.getpid()))
    connection = json.loads(pathlib.Path(sys.argv[sys.argv.index("-f") + 1]).read_text())
    print(
        "zmq.error.ZMQError: Address already in use (addr='tcp://127.0.0.1:%d')"
        % connection["control_port"],
        file=sys.stderr,
        flush=True,
    )
    time.sleep(600)
