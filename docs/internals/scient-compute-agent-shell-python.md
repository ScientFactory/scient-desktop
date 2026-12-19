# Agent shell Python (proposal)

> For maintainers. Status: prototype behind `scientificComputing.agentShellPython`, off by default.
> The owner decides the rollout; see [Decisions for the owner](#decisions-for-the-owner).

## Problem

Agents run Python in their own shell about ten times as often as through
[Scient Compute](./scient-compute.md):

| Population               | Shell Python commands | Compute runs |
| ------------------------ | --------------------- | ------------ |
| Real users (40 installs) | 13,572                | ~1,300 (16)  |
| Owner's Mac              | ~90,900               | 1,121        |

76% of the shell commands are `python3 - <<EOF` heredocs and 10% are `python3 -c`. Most are
legitimate shell work (inspecting files, editing, git), but some are analysis that should be
reproducible. Two costs follow:

- **Wrong interpreter.** Shell Python is whatever is first on PATH: Homebrew Python without
  pandas on a Mac; on Windows often the Microsoft Store alias or nothing (`python3` usually does
  not exist). On the owner's Mac 107 shell runs ended in `ModuleNotFoundError`; on real users'
  machines agents ran `pip install` 120 times, into whichever Python that was.
- **No record.** Compute records code, data read and interpreter. The shell records nothing
  beyond the transcript.

## What the prototype does

When the setting is on at startup, the provider registry's host environment
(`ProviderInstanceRegistryHydration`) gets `<computeDir>/agent-shell/bin` first on PATH. That
folder holds `python` and `python3` shims (sh; on Windows also `.cmd`). A shim runs a small
launcher with a bootstrap interpreter (`-I -S`, standard library only). The launcher:

1. Reads `routes.json`, which `AgentShellPython.layerRoutes` writes from Compute's own runtime
   inspection (`ComputeRpcGateway.inspectRuntimes`): the machine's choice and each project's
   choice, so the shell gets the interpreter `scient_compute_run` would use.
2. Decides what CPython would run from the arguments. It routes only code: a program on stdin
   (`-` or piped), `-c`, and a script inside the project. `-m`, the REPL, `--version`, scripts
   outside the project, an activated virtual environment (`VIRTUAL_ENV`) and a project whose
   environment Compute would refuse all run the interpreter PATH would have found without the
   shim folder, with the same arguments. So `python -m pip`, MCP servers started with
   `python -m ...`, `uv run`/`poetry run` and skill scripts keep today's behavior.
3. Runs the chosen interpreter with the arguments unchanged and returns its exit status (on
   POSIX, dies of the same signal).
4. For a run inside a project, writes one JSON file to `agent-shell/runs/<projectId>/`: code
   (64 KiB cap), kind, arguments, cwd, interpreter, thread (`T3CODE_THREAD_ID`, which Claude,
   Codex, the ACP providers, Pi and Muse already set), exit status and duration. Runs that a
   routed run starts are routed but not noted again. Environment variables are never recorded.

Anything the launcher cannot decide, or any error of its own, falls back to the PATH
interpreter. Without a bootstrap interpreter (the setting turned off, or none found) the shims
step aside without starting Python. Turning the setting off takes effect at once in running
agents; turning it on reaches agents started after Scient restarts.

The journal keeps the newest 2,000 runs per project. Nothing reads it in the app yet.

Files under `<computeDir>/agent-shell/` (`agentShellFiles.ts`):

- `bin/`: the shims and the `.scient-shell-python` marker; the only folder added to PATH. The
  marker lets shim and launcher skip their own folder however PATH spells it.
- `scient_shell_python.py`: the launcher (`agentShellLauncher.ts`).
- `bootstrap`: the interpreter that runs the launcher. Absent means the shims step aside.
- `routes.json`: the switch, the machine's choice, and each project's root, interpreter and journal.
- `runs/<projectId>/`: one JSON file per noted run.

### Coverage by provider

Read from source, not run end to end:

| Provider                                     | Covered | Why                                                     |
| -------------------------------------------- | ------- | ------------------------------------------------------- |
| Claude, Codex, Antigravity, ACP registry, Pi | Yes     | Build their env from `HostProcess.Environment`.         |
| Scient Agent, OMP, Droid                     | No      | `agentProcessEnvironment` reads `process.env` directly. |
| Cursor (shared SDK worker), OpenCode v2      | No      | Spawned from the host env outside the registry.         |
| User terminal                                | No      | Deliberately: the person's own terminal.                |

Scient Agent is one of the main agents, so covering it (passing `HostProcess.Environment` as
`baseEnv`) is the first follow-up.

## Evidence from this prototype (Windows 11, this machine)

Tested for real with a portable CPython 3.12 and synthetic state:

- **Git Bash** (Claude Code's shell): `python3 - <<EOF` ran in the project interpreter and was
  noted with its thread; `-c` with `& | >` in the code, quoted arguments with spaces, exit
  status 7, `python3 -m json.tool` (stayed on PATH Python) and a run outside the project (stayed
  on PATH Python) all behaved as without the shim.
- **An extensionless shim alone breaks PowerShell.** With only `bin/python` (no `.cmd`),
  PowerShell resolved `python` to it and Windows opened a "Pick an app" dialog. With a `.cmd`
  beside it, PowerShell and cmd.exe pick the `.cmd`, and Git Bash still picks the sh shim. So
  every shim on Windows needs its `.cmd`.
- **The `.cmd` changes argument handling.** From Windows PowerShell 5.1, `python -c
  "print('100%% done %PATH% x')"` printed the literal text with `python.exe` but expanded
  `%PATH%` through `python.cmd`. cmd.exe expands any _defined_ `%NAME%` (`%PATH%`, `%TEMP%`,
  `%CD%`, `%DATE%`...) before the batch file runs. `python -c 'print("a & b")'` failed the same
  way with and without the shim (PowerShell 5.1's own quoting). PowerShell 7.3+ passes such
  arguments correctly to an `.exe` but not to a `.cmd`, so there the shim would break them; not
  verified here (no pwsh installed).
- Piping a program to `python -` from PowerShell and exit codes through the `.cmd` worked.
- Timings on this machine were too noisy to quote (seven agents were building at once). The
  cost per run is one extra interpreter start with `-I -S` and, on POSIX, one `sh` exec. On a
  Mac that is typically tens of milliseconds; it should be measured before rollout.

## Options

| Option                                                    | Fixes wrong interpreter         | Records | Risk                                                                                                                                                                         |
| --------------------------------------------------------- | ------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Shadow `python`/`python3`, route code, note runs**   | Yes, for the forms agents use   | Yes     | Changes a command agents rely on; Windows `.cmd` quirks; double interpreter start                                                                                            |
| B. Only a `scient-python` command                         | Only when agents choose it      | Yes     | None to existing commands; adoption depends on guidance, and agents already prefer shell over Compute 10:1                                                                   |
| C. Put the chosen interpreter's folder on PATH (env only) | Yes, but one choice per process | No      | Exposes `pip` and other scripts of that environment, including Scient-managed Python's immutable generation; Codex, Cursor and OpenCode v2 share one process across projects |
| D. `sitecustomize`/`PYTHONPATH` recording hook            | No                              | Partly  | Cannot see stdin programs (the parser reads them after `site`), shadows an environment's own `sitecustomize`, ignored under `-I`/`-E`, changes `sys.path` for user code      |
| E. Do nothing; rely on guidance                           | No                              | No      | None; the 107 failures and stray `pip install`s continue                                                                                                                     |

B is cheap and safe and could ship alongside A as the explicit name (`scient-python`), but on
its own it repeats Compute's adoption problem. C fixes the interpreter more cheaply on Windows
(a real `python.exe`, no `.cmd`) but records nothing and cannot follow per-project choices in
shared agent processes. D does not route and misses 76% of the code.

## Recommendation

Build **A**, scoped as the prototype does, **off by default**, and roll it out per platform:

1. macOS and Linux: dogfood on the owner's Mac, compare `ModuleNotFoundError` and `pip install`
   counts before and after, measure overhead, then consider default on.
2. Windows: keep off until the `.cmd` is replaced by a small native trampoline `.exe` (which
   passes the command line through untouched) or the owner accepts the `.cmd` quirks above for
   Git Bash coverage.

Record every routed run, but show only analysis by default (see below), so 90,000 inspection
one-liners do not bury the history.

## How a researcher would see it (not built)

- Compute history gains a **Shell runs** filter beside sessions and file runs, reading the
  journal through `compute.runHistory` (a new source in the contracts union).
- A row shows the code, interpreter, chat (thread link), exit status and duration, with
  **Open in Console** (run it again in Compute) and **Save as script**.
- Hidden by default: short runs that import only the standard library and touch no data file.
  This needs the files-read signal below.

## Risks

- **Changing what `python3` means to agents.** Mitigated by routing only code and only to the
  interpreter Compute would use, and by stepping aside on any doubt. A project `.venv` without a
  package that Homebrew Python had will now fail where it used to work; that matches Compute.
- **Privacy.** The code is already in the agent transcript; the journal is local under the
  compute state folder. Heredocs can contain pasted secrets. The journal must stay out of cloud
  sync, conversation export and results unless the owner decides otherwise.
- **Never break the shell.** Shims are rewritten only when Scient changes them (cmd.exe reads a
  running batch file by offset). Settings and choices change only data files.
- **Signals.** The launcher forwards SIGTERM/SIGHUP/SIGQUIT and lets terminal Ctrl+C reach the
  interpreter directly. A SIGKILL of the launcher orphans the interpreter; agents usually kill
  the process tree.
- **Scient started from an agent shell** (development) would find the shims on PATH during
  runtime discovery; discovery should skip folders holding `.scient-shell-python`.

## Known gaps in the prototype

- Threads in worktrees run outside the project root, so they get the machine's choice and are
  not noted. Routes should include each project's worktree roots.
- Packages added through `PythonLibraries` are on a Compute kernel's path, not the shell's.
- Files read are not recorded. That needs an audit hook inside the interpreter, for example a
  `sitecustomize` added only for routed runs and chained to the environment's own.
- New projects wait for the next refresh (5 minutes) and use the machine's choice until then.

## Decisions for the owner

1. Ship A at all, and the default per platform (recommended: off; Mac/Linux dogfood first).
2. Windows: build a native trampoline, accept the `.cmd` quirks, or leave Windows off.
3. Whether to also ship `scient-python` as an explicit name (option B).
4. Scope of routing: keep `-m` (including `pip`) on PATH Python, or route `-m` too.
5. Whether an inherited `VIRTUAL_ENV` or conda base should win over Compute's choice (prototype:
   `VIRTUAL_ENV` wins; conda follows Compute).
6. Where shell runs appear (Compute history filter as above) and the default noise filter.
7. Retention (prototype: 2,000 runs per project) and whether journals may leave the machine.
8. Analytics hooks, none added: route decision and reason, fallback count, exit status
   distribution, launcher overhead, journal size.
