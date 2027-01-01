# Agent shell Python

> For maintainers. Agents with Compute get checkout-specific shell guidance.
> The additional launcher is experimental, macOS and Linux only, off by default.
> Compare it using `scientificComputing.agentShellPython` in `settings.json` and
> restart the dev app between conditions.

## Explicit interpreter lookup

Before shell Python for a project, agents can ask `scient_compute_inventory` with
`pythonOnly: true`. This refreshes Python for the thread's verified checkout,
including a worktree. It reads discovery data without running Python. Use the
returned default as one executable path even for modules. A broken selection
has a null default and a problem. A folder change needs a fresh lookup.

For a shell dependency, restore the checkout's environment from its own
requirements. For a matching Compute session, `scient_compute_setup` with
`into: environment` refuses to write outside a directly owned project venv.
Packages added in Scient's own directory only appear in Compute. Verify the
import in the original context. Leave existing notebook sessions on their kernel.

## Problem

Agents run Python in their own shell about ten times as often as through
[Scient Compute](./scient-compute.md) (measured December 2026):

| Population               | Shell Python commands | Compute runs |
| ------------------------ | --------------------- | ------------ |
| Real users (40 installs) | 13,572                | ~1,300 (16)  |
| Owner's Mac              | ~90,900               | 1,121        |

76% of the shell commands are `python3 - <<EOF` heredocs and 10% are `python3 -c`. Two costs follow:

- **Wrong interpreter.** Shell Python is whatever comes first on PATH, often Homebrew Python
  without the project's packages. On the owner's Mac 107 shell runs ended in
  `ModuleNotFoundError`; on real users' machines agents ran `pip install` 120 times.
- **No record.** Compute records code, data read and interpreter. The shell records nothing
  beyond the transcript.

## Optional automatic routing

With the setting on at startup, the provider host environment
(`ProviderInstanceRegistryHydration`) gets `<computeDir>/agent-shell/bin` first on PATH. That
folder holds `python` and `python3` sh shims. A shim runs a small launcher with a bootstrap
interpreter (`-I -S`, standard library only). The launcher:

1. Reads `routes.json`, which `AgentShellPython.layerRoutes` writes from Compute's own runtime
   inspection: the machine's choice and each registered project and worktree's, so the shell gets the interpreter
   `scient_compute_run` would use.
2. Decides what CPython would run from the arguments. It routes only code: a program on stdin,
   `-c`, and a script inside the project. `-m`, prompts, `--version`, scripts outside the project,
   an activated virtual environment (`VIRTUAL_ENV`) and a project whose environment Compute would
   refuse all run the interpreter PATH would have found, with the same arguments.
3. For a run inside a project, writes one JSON file to `agent-shell/runs/<projectId>/`: code
   (64 KiB cap), kind, arguments, folder, interpreter and thread (`T3CODE_THREAD_ID`). Runs that a
   routed run starts are routed but not noted again. Environment variables are never recorded. A note has status `requested`.
   A failed handoff attempts to change it to `exec-failed` before trying PATH.
   Neither status proves completion.
4. Replaces itself with the chosen interpreter (`exec`), arguments unchanged.

Anything the launcher cannot decide, or any error of its own, runs the PATH interpreter. Turning
the setting off takes effect at once in running agents, because the shims step aside without a
bootstrap interpreter. Turning it on reaches agents started after Scient restarts. The journal
keeps the newest 2,000 runs per project; nothing in the app reads it yet.

## Constraints

- **Replace, never wrap.** With the interpreter as a child process, `kill -9` or a timeout in
  `subprocess.run` ends the launcher and leaves the interpreter running, and `<(...)` arguments
  do not reach it. Because of this a note has no exit status or duration: it is written first.
- **Login shells may move the shims.** macOS startup files can put Homebrew first.
  Keep Codex login behavior intact for every command. Explicit executable paths
  work independently of PATH.
- **A `.zshenv` that puts a Python folder first still wins.** So would an agent that uses
  an absolute path.
- **A project on a network drive may stop answering.** The launcher never looks at registered
  folders, and the refresh asks a separate process where each one is before the server reads it.
- **Many Macs have `python3` and no `python`.** The `python` shim makes tools find one, so when it
  steps aside it falls back to `python3`.
- **`pip` stays where it was**, by decision: `python3 -m pip` uses the PATH interpreter. When code
  here runs in another environment, the launcher says so on stderr before pip starts and names
  `scient_compute_setup`, which adds to a project's own `.venv`. Without that notice an agent in a
  live test tried `--break-system-packages` on Homebrew Python. Compare environments, not resolved
  paths: a `.venv` python links to the one it was made from. A bare `pip` is not intercepted.
- **Privacy.** Code can hold pasted secrets. Notes are readable by this person only and must stay
  out of cloud sync, conversation export and results unless the owner decides otherwise.
- **Windows is out.** PowerShell and cmd.exe need a `.cmd` beside each shim, and cmd.exe expands
  `%NAME%` in arguments before a `.cmd` sees them, which `python.exe` never does. Supporting
  Windows needs a small native executable.

## Which agents

| Agent                                | Gets the shims  | How that is known                                                                   |
| ------------------------------------ | --------------- | ----------------------------------------------------------------------------------- |
| Claude Code, Scient Agent            | Yes             | Earlier live Mac runs                                                               |
| Codex                                | Depends on PATH | Login startup may reorder it                                                        |
| Antigravity, ACP registry agents, Pi | Expected        | Read from source: built from `HostProcess.Environment`                              |
| OMP, Droid, Cursor, OpenCode v2      | No              | Read from source: start from the server's own `process.env` or outside the registry |
| User terminal                        | No              | Deliberately: the person's own terminal                                             |

Starting through the shims added about 30 ms to each run on a Mac.

## Known gaps

- A script outside the project keeps PATH Python, including one an agent writes to `/tmp`.
- Scient Agent's shell has no `T3CODE_THREAD_ID`, so its notes name no thread.
- Packages added through `PythonLibraries` are on a Compute kernel's path, not the shell's.
- A project `.venv` without a package that Homebrew Python had now fails where it used to work.
  That matches Compute.
- The optional shim can take a refresh cycle to notice a new checkout or `.venv`. Until then the shell uses the
  previous choice.
  it restarts.

## Before a wider rollout

The owner still has to decide the default per platform, where shell runs would appear for
researchers and how one-liners are filtered out, how long notes are kept, and which analytics to
add. Compare `ModuleNotFoundError` and `pip install` counts before and after trying it.

Rejected: a separate `scient-python` command (agents already prefer the shell ten to one), the
interpreter's own folder on PATH (exposes its `pip`, records nothing, and one Codex process serves
several projects), and a `sitecustomize` hook (cannot see programs on stdin).
