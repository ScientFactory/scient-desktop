/**
 * Must never fail a command that works without it: what it cannot decide runs the PATH interpreter.
 * It replaces itself (`exec`), so signals, exit status and open files are the interpreter's own.
 */
export const agentShellLauncherSource = String.raw`# Scient agent shell Python. Scient writes this file and replaces any edit.
#
# Runs as: <bootstrap python> -I -S scient_shell_python.py <python|python3> <arguments...>
# It runs code in the interpreter Scient Compute chose for the project the shell is in, with the
# arguments unchanged, and notes the run in that project's shell-run journal. Anything it cannot
# decide runs the interpreter PATH would have found without this folder.
import json
import os
import signal
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MARKER = ".scient-shell-python"
TEXT_LIMIT = 64 * 1024
# Set for the interpreter this starts, so the runs it starts in turn are routed but not noted.
PARENT_RUN = "SCIENT_SHELL_PYTHON_RUN"


def inside(path, root):
    # Both have links resolved already. Never look at the roots themselves: one on a network drive
    # that went away would stall Python in every project.
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def program(args):
    """What CPython would run for these arguments, as (kind, value)."""
    i = 0
    interactive = False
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
            if flag == "i":
                interactive = True
            j += 1
        else:
            i += 1
    if i < len(args) and args[i] != "-":
        return "script", args[i]
    # A prompt, or a caller that feeds -i line by line: reading ahead would hang it.
    return ("interactive", None) if interactive or os.isatty(0) else ("stdin", None)


def on_path(name):
    """The interpreter the shell would have found without this folder."""
    found = find(name)
    # Many Macs have no python, so a tool that looked for it first went on to python3.
    return find("python3") if found is None and name == "python" else found


def find(name):
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        if not folder or os.path.isfile(os.path.join(folder, MARKER)):
            continue
        full = os.path.join(folder, name)
        if os.path.isfile(full) and os.access(full, os.X_OK):
            return full
    return None


def environment_of(python):
    """Where its packages go: a virtual environment's python links to the one it was made from."""
    folder = os.path.dirname(os.path.dirname(os.path.abspath(python)))
    if os.path.isfile(os.path.join(folder, "pyvenv.cfg")):
        return os.path.realpath(folder)
    return os.path.realpath(python)


def route_for(cwd):
    """(python, project or None) Compute would use here; (None, None) when routing is off."""
    with open(os.path.join(HERE, "routes.json"), encoding="utf-8") as handle:
        routes = json.load(handle)
    if not isinstance(routes, dict) or routes.get("version") != 1 or routes.get("enabled") is not True:
        return None, None
    # An environment activated in this shell, or before Scient started, is the person's choice.
    if os.environ.get("VIRTUAL_ENV"):
        return None, None
    project = None
    for candidate in routes.get("projects") or []:
        root = candidate.get("root") if isinstance(candidate, dict) else None
        if isinstance(root, str) and inside(cwd, root):
            if project is None or len(root) > len(project["root"]):
                project = candidate
    route = project if project is not None else routes.get("default")
    python = route.get("python") if isinstance(route, dict) else None
    if not isinstance(python, str) or not os.path.isfile(python) or not os.access(python, os.X_OK):
        return None, None
    return python, project


def decode(data):
    return data[:TEXT_LIMIT].decode("utf-8", "replace"), len(data) > TEXT_LIMIT


def stdin_source():
    """The program on stdin, left there for the interpreter to read."""
    try:
        start = os.lseek(0, 0, os.SEEK_CUR)
    except OSError:
        start = None
    if start is not None:
        with os.fdopen(os.dup(0), "rb") as handle:
            data = handle.read(TEXT_LIMIT + 1)
        os.lseek(0, start, os.SEEK_SET)
        return decode(data)
    # A pipe can be read once, so its contents move to an unnamed file the interpreter reads.
    import tempfile

    head = b""
    with tempfile.TemporaryFile(buffering=0) as copy:
        try:
            while True:
                chunk = os.read(0, 65536)
                if not chunk:
                    break
                rest = memoryview(chunk)
                while rest:
                    rest = rest[copy.write(rest) :]
                if len(head) <= TEXT_LIMIT:
                    head += chunk
            copy.seek(0)
            os.dup2(copy.fileno(), 0)
        except OSError as error:
            # Part of the program has left the pipe, and the rest alone is a different program.
            sys.exit("Scient could not pass this program on to Python: %s" % error)
    return decode(head)


def source_of(kind, value, cwd):
    if kind == "stdin":
        return stdin_source()
    if kind == "command":
        return decode(value.encode("utf-8", "surrogateescape"))
    if not os.path.isfile(os.path.join(cwd, value)):
        # A named pipe gives its contents once, to the interpreter.
        return "", False
    with open(os.path.join(cwd, value), "rb") as handle:
        return decode(handle.read(TEXT_LIMIT + 1))


def note(project, entry):
    journal = project["journal"]
    # Code can hold pasted secrets: readable by this person only.
    os.makedirs(journal, mode=0o700, exist_ok=True)
    name = "%013d-%s.json" % (entry["startedAtMs"], entry["runId"])
    temporary = os.path.join(journal, "." + name + ".tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(entry, handle)
    os.replace(temporary, os.path.join(journal, name))


def replace_with(python, args):
    # Python ignores these at startup, and an ignored signal stays ignored across exec.
    for name in ("SIGPIPE", "SIGXFSZ"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), signal.SIG_DFL)
    os.execv(python, [python] + args)


def main():
    invoked, args = sys.argv[1], sys.argv[2:]
    started = time.time()
    fallback = on_path(invoked)
    try:
        cwd = os.getcwd()
        kind, value = program(args)
        python, project = route_for(cwd)
        if python is not None and kind == "module" and value == "pip" and "install" in args:
            if fallback is not None and environment_of(fallback) != environment_of(python):
                sys.stderr.write(
                    "Scient: this pip belongs to %s, but code run with %s here uses %s and will"
                    " not see what it installs. Add the package with the scient_compute_setup"
                    " tool and run the code with scient_compute_run instead.\n"
                    % (fallback, invoked, python)
                )
                sys.stderr.flush()
        if kind not in ("command", "stdin", "script") or (value is None and kind != "stdin"):
            python = None
        elif kind == "script" and (
            project is None or not inside(os.path.realpath(os.path.join(cwd, value)), project["root"])
        ):
            python = None
    except Exception:
        python = None
    if python is not None:
        entry = None
        if project is not None and not os.environ.get(PARENT_RUN):
            try:
                run_id = os.urandom(8).hex()
                code, truncated = source_of(kind, value, cwd)
                if code:
                    entry = {
                        "schemaVersion": 2,
                        "status": "requested",
                        "runId": run_id,
                        "startedAtMs": int(started * 1000),
                        "cwd": cwd,
                        "invokedAs": invoked,
                        "interpreter": python,
                        "kind": kind,
                        "arguments": None if kind == "command" else args,
                        "script": os.path.join(cwd, value) if kind == "script" else None,
                        "code": code,
                        "codeTruncated": truncated,
                        "threadId": os.environ.get("T3CODE_THREAD_ID") or None,
                    }
                    note(project, entry)
                    os.environ[PARENT_RUN] = run_id
            except Exception:
                pass
        try:
            replace_with(python, args)
        except OSError as error:
            # A launch request is never proof of completion. Record the failed handoff and
            # leave the shell's fallback outside the journal, like any other PATH invocation.
            if entry is not None:
                os.environ.pop(PARENT_RUN, None)
                try:
                    note(project, dict(entry, status="exec-failed"))
                except Exception:
                    pass
            sys.stderr.write("Scient: could not launch %s (%s). Trying shell Python.\n" % (python, error))
    if fallback is None:
        sys.stderr.write("%s: command not found\n" % invoked)
        return 127
    replace_with(fallback, args)


if __name__ == "__main__":
    sys.exit(main())
`;
