// oxlint-disable effecttsgo/node-builtin-import -- shims are POSIX only, whatever host builds or tests them.
import * as NodePathPosix from "node:path/posix";

import * as Schema from "effect/Schema";

/**
 * Files under `<computeDir>/agent-shell/` (see docs/internals/scient-compute-agent-shell-python.md).
 * macOS and Linux only. Shims change only with Scient itself; settings and choices change only
 * `routes.json` and `bootstrap`.
 */
const AGENT_SHELL_FOLDER = "agent-shell";
/** Present in `bin/`, so neither shim nor launcher ever finds itself when stepping aside. */
export const AGENT_SHELL_MARKER = ".scient-shell-python";
const AGENT_SHELL_COMMANDS = ["python", "python3"] as const;
const AGENT_SHELL_ROUTES_VERSION = 1;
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

export const agentShellLayout = (computeDir: string): AgentShellLayout => {
  const root = NodePathPosix.join(computeDir, AGENT_SHELL_FOLDER);
  return {
    root,
    bin: NodePathPosix.join(root, "bin"),
    launcher: NodePathPosix.join(root, "scient_shell_python.py"),
    bootstrap: NodePathPosix.join(root, "bootstrap"),
    routes: NodePathPosix.join(root, "routes.json"),
    runs: NodePathPosix.join(root, "runs"),
  };
};

/** Agents on Windows would need `.cmd` shims, which change how arguments reach Python. */
export const agentShellSupported = (platform: NodeJS.Platform) => platform !== "win32";

export interface AgentShellFile {
  readonly name: string;
  readonly contents: string;
  readonly executable: boolean;
}

const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const shShim = (command: string, layout: AgentShellLayout) => {
  const bootstrap = shQuote(layout.bootstrap);
  const launcher = shQuote(layout.launcher);
  return [
    "#!/bin/sh",
    `# Scient agent shell Python (${command}). Scient writes this file and replaces any edit.`,
    "# Runs code in the interpreter Scient Compute chose for this project, through",
    "# scient_shell_python.py. Without that interpreter, the next one on PATH runs.",
    "boot=",
    `[ -r ${bootstrap} ] && IFS= read -r boot < ${bootstrap}`,
    // Nothing falls back after `exec`, so check everything it needs.
    `if [ -f "$boot" ] && [ -x "$boot" ] && [ -r ${launcher} ]; then`,
    `  exec "$boot" -I -S ${launcher} ${command} "$@"`,
    "fi",
    "set -f",
    "IFS=:",
    // Many Macs have no python, so a tool that looked for it first went on to python3.
    `for name in ${command === "python" ? "python python3" : command}; do`,
    "  for dir in $PATH; do",
    `    [ -f "$dir/${AGENT_SHELL_MARKER}" ] && continue`,
    '    if [ -f "$dir/$name" ] && [ -x "$dir/$name" ]; then exec "$dir/$name" "$@"; fi',
    "  done",
    "done",
    `echo "${command}: command not found" >&2`,
    "exit 127",
    "",
  ].join("\n");
};

/** Files for `bin/`. */
export const agentShellShimFiles = (layout: AgentShellLayout): ReadonlyArray<AgentShellFile> => [
  { name: AGENT_SHELL_MARKER, contents: "", executable: false },
  ...AGENT_SHELL_COMMANDS.map((command) => ({
    name: command,
    contents: shShim(command, layout),
    executable: true,
  })),
];

const withShimFirst = (bin: string, current: string | undefined) => {
  const normalize = (entry: string) => entry.replace(/\/+$/u, "");
  const rest = (current ?? "")
    .split(":")
    .filter((entry) => entry.length > 0 && normalize(entry) !== normalize(bin));
  return [bin, ...rest].join(":");
};

/**
 * The environment with `bin` first on PATH. PATH is read through on every access, because the
 * provider host environment refreshes PATH after launch (`providerHostEnvironment`) and drivers
 * keep the object they were given.
 */
export const withAgentShellPath = (env: NodeJS.ProcessEnv, bin: string): NodeJS.ProcessEnv => {
  const next: NodeJS.ProcessEnv = { ...env };
  Object.defineProperty(next, "PATH", {
    enumerable: true,
    configurable: true,
    get: () => withShimFirst(bin, env.PATH),
    set: (value: string | undefined) => {
      Object.defineProperty(next, "PATH", {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    },
  });
  return next;
};

/** The shim folder on this PATH, if any. */
export const agentShellBinOnPath = (env: NodeJS.ProcessEnv) =>
  (env.PATH ?? "").split(":").find((entry) => entry.endsWith(`/${AGENT_SHELL_FOLDER}/bin`));

/** The `routes.json` beside a shim folder. */
export const agentShellRoutesBeside = (bin: string) =>
  NodePathPosix.join(NodePathPosix.dirname(bin), "routes.json");

export interface AgentShellProjectRoute {
  readonly projectId: string;
  /** With links resolved, as the launcher sees its working directory. */
  readonly root: string;
  /** Null when Compute would refuse to run (a broken project environment): the shell steps aside. */
  readonly python: string | null;
}

export const agentShellRoutesFile = (input: {
  readonly enabled: boolean;
  readonly defaultPython: string | null;
  readonly projects: ReadonlyArray<AgentShellProjectRoute>;
  readonly layout: AgentShellLayout;
}): string =>
  `${JSON.stringify(
    {
      version: AGENT_SHELL_ROUTES_VERSION,
      enabled: input.enabled,
      default: input.defaultPython === null ? null : { python: input.defaultPython },
      projects: input.projects.map((project) => ({
        root: project.root,
        python: project.python,
        journal: NodePathPosix.join(input.layout.runs, project.projectId),
      })),
    },
    null,
    2,
  )}\n`;

/** Any interpreter can run the launcher; the machine's choice first, then a project's. */
export const agentShellBootstrap = (
  defaultPython: string | null,
  projects: ReadonlyArray<AgentShellProjectRoute>,
): string | null =>
  defaultPython ?? projects.find((project) => project.python !== null)?.python ?? null;

/** One noted run, as the launcher writes it just before the interpreter takes over. */
export const AgentShellRun = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  runId: Schema.String,
  startedAtMs: Schema.Number,
  cwd: Schema.String,
  invokedAs: Schema.String,
  interpreter: Schema.String,
  kind: Schema.Literals(["command", "stdin", "script"]),
  arguments: Schema.NullOr(Schema.Array(Schema.String)),
  script: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  codeTruncated: Schema.Boolean,
  threadId: Schema.NullOr(Schema.String),
});
export type AgentShellRun = typeof AgentShellRun.Type;

/** Journal file names sort by start time (`<13-digit ms>-<run id>.json`). */
export const isAgentShellRunFile = (name: string) => /^\d{13}-[0-9a-f]+\.json$/u.test(name);
