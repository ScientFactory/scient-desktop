/**
 * The Python half of the agent shell route, run with `-I -S` (standard library only). It must
 * never fail a command that works without it: whatever it cannot decide runs the PATH interpreter.
 * Kept free of backticks and `${` so it can live in a raw template literal.
 */
export const agentShellLauncherSource = String.raw`# Scient agent shell Python. Scient writes this file and replaces any edit.
#
# Runs as: <bootstrap python> -I -S scient_shell_python.py <python|python3> <arguments...>
# It runs code in the interpreter Scient Compute chose for the project the shell is in, with the
# arguments unchanged, and notes the run in that project's shell-run journal. Anything it cannot
# decide runs the interpreter PATH would have found without this folder.
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MARKER = ".scient-shell-python"
WINDOWS = os.name == "nt"
TEXT_LIMIT = 64 * 1024
# Set for the interpreter this starts, so the runs it starts in turn are routed but not noted.
PARENT_RUN = "SCIENT_SHELL_PYTHON_RUN"


def canonical(path):
    return os.path.normcase(os.path.normpath(os.path.abspath(path)))


def inside(path, root):
    path, root = canonical(path), canonical(root)
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def program(args):
    """What CPython would run for these arguments, as (kind, value)."""
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "--":
            i += 1
            break
        if arg == "-" or not arg.startswith("-"):
            break
        if arg.startswith("--"):
            if arg in ("--help", "--version", "--help-env", "--help-xoptions", "--help-all"):
                return "info", None
            i += 2 if arg == "--check-hash-based-pycs" else 1
            continue
        j = 1
        while j < len(arg):
            flag = arg[j]
            if flag in "cmWX":
                rest = arg[j + 1 :]
                value = rest if rest else (args[i + 1] if i + 1 < len(args) else None)
                if flag == "c":
                    return "command", value
                if flag == "m":
                    return "module", value
                i += 1 if rest else 2
                break
            if flag in "hV?":
                return "info", None
            j += 1
        else:
            i += 1
    if i >= len(args):
        try:
            interactive = sys.stdin is None or sys.stdin.isatty()
        except Exception:
            interactive = True
        return ("interactive", None) if interactive else ("stdin", None)
    return ("stdin", None) if args[i] == "-" else ("script", args[i])


def on_path(name):
    """The interpreter the shell would have found without this folder."""
    names = [name + ext for ext in (".exe", ".bat", ".cmd")] if WINDOWS else [name]
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        if not folder or os.path.isfile(os.path.join(folder, MARKER)):
            continue
        for candidate in names:
            full = os.path.join(folder, candidate)
            if os.path.isfile(full) and (WINDOWS or os.access(full, os.X_OK)):
                return full
    return None


def choose(args, cwd):
    """(python or None, project or None, kind, value, reason)."""
    kind, value = program(args)
    with open(os.path.join(HERE, "routes.json"), encoding="utf-8") as handle:
        routes = json.load(handle)
    if not isinstance(routes, dict) or routes.get("version") != 1 or routes.get("enabled") is not True:
        return None, None, kind, value, "off"
    # An environment activated in this shell, or before Scient started, is the person's choice.
    if os.environ.get("VIRTUAL_ENV"):
        return None, None, kind, value, "activated-environment"
    if kind not in ("command", "stdin", "script") or (value is None and kind != "stdin"):
        return None, None, kind, value, "not-code"
    project = None
    for candidate in routes.get("projects") or []:
        root = candidate.get("root") if isinstance(candidate, dict) else None
        if isinstance(root, str) and inside(cwd, root):
            if project is None or len(root) > len(project["root"]):
                project = candidate
    if kind == "script" and (project is None or not inside(os.path.join(cwd, value), project["root"])):
        return None, None, kind, value, "script-outside-project"
    route = project if project is not None else routes.get("default")
    python = route.get("python") if isinstance(route, dict) else None
    if not isinstance(python, str) or not os.path.isfile(python):
        return None, None, kind, value, "no-runtime"
    return python, project, kind, value, "project" if project is not None else "default"


def text(data):
    if data is None:
        return None, False
    if isinstance(data, str):
        data = data.encode("utf-8", "surrogateescape")
    return data[:TEXT_LIMIT].decode("utf-8", "replace"), len(data) > TEXT_LIMIT


def script_text(path):
    try:
        with open(path, "rb") as handle:
            return text(handle.read(TEXT_LIMIT + 1))
    except Exception:
        return None, False


def note(project, entry):
    journal = project.get("journal")
    if not isinstance(journal, str):
        return
    os.makedirs(journal, exist_ok=True)
    name = "%013d-%s.json" % (entry["startedAtMs"], entry["runId"])
    temporary = os.path.join(journal, "." + name + ".tmp")
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(entry, handle, ensure_ascii=False)
    os.replace(temporary, os.path.join(journal, name))


def forward(child):
    if WINDOWS:
        return
    import signal

    def send(signum, _frame):
        try:
            child.send_signal(signum)
        except Exception:
            pass

    for name in ("SIGTERM", "SIGHUP", "SIGQUIT"):
        signum = getattr(signal, name, None)
        if signum is not None:
            try:
                signal.signal(signum, send)
            except Exception:
                pass


def main():
    invoked, args = sys.argv[1], sys.argv[2:]
    started = time.time()
    try:
        cwd = os.getcwd()
        python, project, kind, value, reason = choose(args, cwd)
    except Exception:
        cwd, python, project, kind, value, reason = None, None, None, "unknown", None, "error"
    if project is not None and os.environ.get(PARENT_RUN):
        project = None
    run_id = os.urandom(8).hex()
    source = None
    if python is not None and project is not None and kind == "stdin":
        try:
            source = sys.stdin.buffer.read()
        except Exception:
            python, project = None, None
    child = None
    if python is not None:
        env = None
        if project is not None:
            env = dict(os.environ)
            env[PARENT_RUN] = run_id
        try:
            stdin = subprocess.PIPE if source is not None else None
            child = subprocess.Popen([python] + args, stdin=stdin, env=env)
        except Exception:
            if source is not None:
                # Code already read from stdin cannot be handed to another interpreter.
                sys.stderr.write("%s: could not start %s\n" % (invoked, python))
                return 1
    if child is None:
        project = None
        python = on_path(invoked)
        if python is None:
            sys.stderr.write("%s: command not found\n" % invoked)
            return 9009 if WINDOWS else 127
        child = subprocess.Popen([python] + args)
    forward(child)
    pending = source
    while True:
        try:
            if pending is not None:
                pending = None
                child.communicate(source)
            status = child.wait()
            break
        except KeyboardInterrupt:
            # The console sent Ctrl+C to the interpreter as well; it decides what happens.
            continue
    if project is not None:
        try:
            script = os.path.join(cwd, value) if kind == "script" else None
            if kind == "command":
                code, truncated = text(value)
            elif kind == "stdin":
                code, truncated = text(source)
            else:
                code, truncated = script_text(script)
            note(
                project,
                {
                    "schemaVersion": 1,
                    "runId": run_id,
                    "startedAtMs": int(started * 1000),
                    "durationMs": int((time.time() - started) * 1000),
                    "cwd": cwd,
                    "invokedAs": invoked,
                    "interpreter": python,
                    "route": reason,
                    "kind": kind,
                    "arguments": None if kind == "command" else args,
                    "script": script,
                    "code": code,
                    "codeTruncated": truncated,
                    "threadId": os.environ.get("T3CODE_THREAD_ID") or None,
                    "exitCode": status,
                },
            )
        except Exception:
            pass
    return status


if __name__ == "__main__":
    status = main()
    if status < 0 and not WINDOWS:
        import signal

        # Die of the same signal, so the shell reports what it would have without this launcher.
        signal.signal(-status, signal.SIG_DFL)
        os.kill(os.getpid(), -status)
    sys.exit(status)
`;
