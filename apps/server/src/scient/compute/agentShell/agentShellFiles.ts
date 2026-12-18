// @effect-diagnostics nodeBuiltinImport:off -- shim paths are built for a given platform, not the host's.
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

/**
 * Files under `<computeDir>/agent-shell/` (see docs/internals/scient-compute-agent-shell-python.md).
 * Shims change only with Scient itself; settings and choices change only `routes.json` and
 * `bootstrap`, because cmd.exe reads a running batch file by offset.
 */
export const AGENT_SHELL_FOLDER = "agent-shell";
/** Present in `bin/`, so neither shim nor launcher ever finds itself when stepping aside. */
export const AGENT_SHELL_MARKER = ".scient-shell-python";
export const AGENT_SHELL_COMMANDS = ["python", "python3"] as const;
export const AGENT_SHELL_ROUTES_VERSION = 1;
/** Runs kept per project; older ones are removed when routes are refreshed. */
export const AGENT_SHELL_RUNS_KEPT = 2000;

export interface AgentShellLayout {
  readonly root: string;
  readonly bin: string;
  readonly launcher: string;
  readonly bootstrap: string;
  readonly routes: string;
  readonly runs: string;
}

const pathFor = (platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.win32 : NodePath.posix;

export const agentShellLayout = (
  computeDir: string,
  platform: NodeJS.Platform,
): AgentShellLayout => {
  const path = pathFor(platform);
  const root = path.join(computeDir, AGENT_SHELL_FOLDER);
  return {
    root,
    bin: path.join(root, "bin"),
    launcher: path.join(root, "scient_shell_python.py"),
    bootstrap: path.join(root, "bootstrap"),
    routes: path.join(root, "routes.json"),
    runs: path.join(root, "runs"),
  };
};

export interface AgentShellFile {
  readonly name: string;
  readonly contents: string;
  readonly executable: boolean;
}

/** Single-quoted for sh; Git Bash on Windows reads `C:/...` paths, so separators go forward. */
const shQuote = (value: string, platform: NodeJS.Platform) =>
  `'${(platform === "win32" ? value.replaceAll("\\", "/") : value).replaceAll("'", `'\\''`)}'`;

const shShim = (command: string, layout: AgentShellLayout, platform: NodeJS.Platform) => {
  const bootstrap = shQuote(layout.bootstrap, platform);
  return [
    "#!/bin/sh",
    `# Scient agent shell Python (${command}). Scient writes this file and replaces any edit.`,
    "# Runs code in the interpreter Scient Compute chose for this project, through",
    "# scient_shell_python.py. Without that interpreter, the next one on PATH runs.",
    "boot=",
    `[ -r ${bootstrap} ] && IFS= read -r boot < ${bootstrap}`,
    'if [ -n "$boot" ] && [ -f "$boot" ]; then',
    `  exec "$boot" -I -S ${shQuote(layout.launcher, platform)} ${command} "$@"`,
    "fi",
    "set -f",
    "IFS=:",
    "for dir in $PATH; do",
    `  [ -f "$dir/${AGENT_SHELL_MARKER}" ] && continue`,
    `  if [ -f "$dir/${command}" ] && [ -x "$dir/${command}" ]; then exec "$dir/${command}" "$@"; fi`,
    "done",
    `echo "${command}: command not found" >&2`,
    "exit 127",
    "",
  ].join("\n");
};

/** cmd.exe expands `%` even inside quotes, so paths double it. */
const cmdQuote = (value: string) => `"${value.replaceAll("%", "%%")}"`;

/**
 * PowerShell and cmd.exe need a `.cmd` beside each extensionless shim: given only the extensionless
 * file, PowerShell hands it to Windows to open, which shows a "Pick an app" dialog. cmd.exe expands
 * defined `%NAME%` variables in the arguments before this file runs, which `python.exe` never saw.
 */
const cmdShim = (command: string, layout: AgentShellLayout) =>
  [
    "@echo off",
    `rem Scient agent shell Python (${command}). Scient writes this file and replaces any edit.`,
    "setlocal",
    'set "SCIENT_SHELL_BOOT="',
    `if exist ${cmdQuote(layout.bootstrap)} set /p SCIENT_SHELL_BOOT=<${cmdQuote(layout.bootstrap)}`,
    "if not defined SCIENT_SHELL_BOOT goto fallback",
    'if not exist "%SCIENT_SHELL_BOOT%" goto fallback',
    `"%SCIENT_SHELL_BOOT%" -I -S ${cmdQuote(layout.launcher)} ${command} %*`,
    "exit /b %ERRORLEVEL%",
    ":fallback",
    'set "SCIENT_SHELL_FOUND="',
    // Only `.exe` is searched, and the shim folder holds none, so this never finds itself.
    `for %%I in (${command}.exe) do set "SCIENT_SHELL_FOUND=%%~$PATH:I"`,
    "if not defined SCIENT_SHELL_FOUND goto missing",
    '"%SCIENT_SHELL_FOUND%" %*',
    "exit /b %ERRORLEVEL%",
    ":missing",
    `echo '${command}' is not recognized as an internal or external command, operable program or batch file. 1>&2`,
    "exit /b 9009",
    "",
  ].join("\r\n");

/** Files for `bin/`. Windows gets the sh shims too, for agents whose shell is Git Bash. */
export const agentShellShimFiles = (
  layout: AgentShellLayout,
  platform: NodeJS.Platform,
): ReadonlyArray<AgentShellFile> => [
  { name: AGENT_SHELL_MARKER, contents: "", executable: false },
  ...AGENT_SHELL_COMMANDS.flatMap((command) => [
    { name: command, contents: shShim(command, layout, platform), executable: true },
    ...(platform === "win32"
      ? [{ name: `${command}.cmd`, contents: cmdShim(command, layout), executable: false }]
      : []),
  ]),
];

const isPathKey = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? name.toUpperCase() === "PATH" : name === "PATH";

const withShimFirst = (bin: string, current: string | undefined, platform: NodeJS.Platform) => {
  const delimiter = platform === "win32" ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return platform === "win32" ? trimmed.toLowerCase() : trimmed;
  };
  const rest = (current ?? "")
    .split(delimiter)
    .filter((entry) => entry.length > 0 && normalize(entry) !== normalize(bin));
  return [bin, ...rest].join(delimiter);
};

/**
 * The environment with `bin` first on PATH. PATH is read through on every access, because the
 * provider host environment refreshes PATH after launch (`providerHostEnvironment`) and drivers
 * keep the object they were given.
 */
export const withAgentShellPath = (
  env: NodeJS.ProcessEnv,
  bin: string,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv => {
  const key = Object.keys(env).findLast((name) => isPathKey(name, platform)) ?? "PATH";
  const next: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(env)) if (!isPathKey(name, platform)) next[name] = env[name];
  Object.defineProperty(next, key, {
    enumerable: true,
    configurable: true,
    get: () => withShimFirst(bin, env[key], platform),
    set: (value: string | undefined) => {
      Object.defineProperty(next, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    },
  });
  return next;
};

export interface AgentShellProjectRoute {
  readonly projectId: string;
  readonly root: string;
  /** Null when Compute would refuse to run (a broken project environment): the shell steps aside. */
  readonly python: string | null;
}

export const agentShellRoutesFile = (input: {
  readonly enabled: boolean;
  readonly defaultPython: string | null;
  readonly projects: ReadonlyArray<AgentShellProjectRoute>;
  readonly layout: AgentShellLayout;
  readonly platform: NodeJS.Platform;
}): string => {
  const path = pathFor(input.platform);
  return `${JSON.stringify(
    {
      version: AGENT_SHELL_ROUTES_VERSION,
      enabled: input.enabled,
      default: input.defaultPython === null ? null : { python: input.defaultPython },
      projects: input.projects.map((project) => ({
        root: project.root,
        python: project.python,
        journal: path.join(input.layout.runs, project.projectId),
      })),
    },
    null,
    2,
  )}\n`;
};

/** Any interpreter can run the launcher; the machine's choice first, then a project's. */
export const agentShellBootstrap = (
  defaultPython: string | null,
  projects: ReadonlyArray<AgentShellProjectRoute>,
): string | null =>
  defaultPython ?? projects.find((project) => project.python !== null)?.python ?? null;

/** One noted run, as the launcher writes it. */
export const AgentShellRun = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  runId: Schema.String,
  startedAtMs: Schema.Number,
  durationMs: Schema.Number,
  cwd: Schema.String,
  invokedAs: Schema.String,
  interpreter: Schema.String,
  route: Schema.Literals(["project", "default"]),
  kind: Schema.Literals(["command", "stdin", "script"]),
  arguments: Schema.NullOr(Schema.Array(Schema.String)),
  script: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  codeTruncated: Schema.Boolean,
  threadId: Schema.NullOr(Schema.String),
  exitCode: Schema.Number,
});
export type AgentShellRun = typeof AgentShellRun.Type;

/** Journal file names sort by start time (`<13-digit ms>-<run id>.json`). */
export const isAgentShellRunFile = (name: string) => /^\d{13}-[0-9a-f]+\.json$/u.test(name);
