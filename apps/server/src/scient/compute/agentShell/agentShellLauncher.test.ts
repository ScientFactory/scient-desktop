// @effect-diagnostics nodeBuiltinImport:off -- runs the generated shims and launcher as real processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { agentShellLauncherSource } from "./agentShellLauncher.ts";
import {
  AgentShellRun,
  agentShellLayout,
  agentShellRoutesFile,
  agentShellShimFiles,
  type AgentShellLayout,
} from "./agentShellFiles.ts";

const WINDOWS = NodeProcess.platform === "win32";
const decodeRun = Schema.decodeUnknownSync(AgentShellRun);

/** SCIENT_TEST_PYTHON, else a real python3/python on PATH (never the Microsoft Store alias). */
const findPython = (): string | null => {
  const configured = NodeProcess.env.SCIENT_TEST_PYTHON;
  if (configured) return configured;
  for (const folder of (NodeProcess.env.PATH ?? "").split(NodePath.delimiter)) {
    if (!folder || /WindowsApps/iu.test(folder)) continue;
    for (const name of WINDOWS ? ["python.exe"] : ["python3", "python"]) {
      const candidate = NodePath.join(folder, name);
      if (NodeFS.existsSync(candidate)) return candidate;
    }
  }
  return null;
};

const PYTHON = findPython();

describe.runIf(PYTHON !== null)("agent shell launcher with a real interpreter", () => {
  let root: string;
  let layout: AgentShellLayout;
  let project: string;
  let elsewhere: string;
  let onPath: string;
  let journal: string;

  const writeRoutes = (input: { enabled?: boolean; projectPython?: string | null }) =>
    NodeFS.writeFileSync(
      layout.routes,
      agentShellRoutesFile({
        enabled: input.enabled ?? true,
        defaultPython: null,
        projects: [
          {
            projectId: "project-1",
            root: project,
            python: input.projectPython === undefined ? PYTHON : input.projectPython,
          },
        ],
        layout,
        platform: NodeProcess.platform,
      }),
    );

  beforeEach(() => {
    root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agent-shell-")));
    layout = agentShellLayout(NodePath.join(root, "compute"), NodeProcess.platform);
    project = NodePath.join(root, "project");
    elsewhere = NodePath.join(root, "elsewhere");
    onPath = NodePath.join(root, "path-python");
    journal = NodePath.join(layout.runs, "project-1");
    for (const folder of [layout.bin, project, elsewhere, onPath])
      NodeFS.mkdirSync(folder, { recursive: true });
    NodeFS.writeFileSync(layout.launcher, agentShellLauncherSource);
    for (const file of agentShellShimFiles(layout, NodeProcess.platform))
      NodeFS.writeFileSync(NodePath.join(layout.bin, file.name), file.contents, {
        mode: file.executable ? 0o755 : 0o644,
      });
    NodeFS.writeFileSync(layout.bootstrap, PYTHON!);
    writeRoutes({});
    // The interpreter the shell would find without the shim folder.
    if (WINDOWS)
      NodeFS.writeFileSync(NodePath.join(onPath, "python3.cmd"), "@echo PATH-PYTHON %*\r\n");
    else
      NodeFS.writeFileSync(NodePath.join(onPath, "python3"), '#!/bin/sh\necho PATH-PYTHON "$@"\n', {
        mode: 0o755,
      });
  });

  afterEach(() => {
    NodeFS.rmSync(root, { recursive: true, force: true });
  });

  const run = (
    args: ReadonlyArray<string>,
    options: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv } = {},
  ) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(NodeProcess.env))
      if (!/^(PATH|T3CODE_THREAD_ID|SCIENT_SHELL_PYTHON_RUN|VIRTUAL_ENV)$/iu.test(name))
        env[name] = value;
    const system = WINDOWS
      ? [NodePath.join(NodeProcess.env.SystemRoot ?? "C:\\Windows", "System32")]
      : ["/usr/bin", "/bin"];
    env.PATH = [layout.bin, onPath, ...system].join(NodePath.delimiter);
    env.T3CODE_THREAD_ID = "thread-1";
    Object.assign(env, options.env);
    const spawnOptions = {
      cwd: options.cwd ?? project,
      env,
      encoding: "utf8" as const,
      timeout: 60_000,
      ...(options.input === undefined
        ? { stdio: ["ignore", "pipe", "pipe"] as Array<"ignore" | "pipe"> }
        : { input: options.input }),
    };
    // Through cmd.exe as PowerShell would, so the .cmd shim is what runs.
    const result = WINDOWS
      ? NodeChildProcess.spawnSync(
          "cmd.exe",
          ["/d", "/s", "/c", `"python3 ${args.map((arg) => `"${arg}"`).join(" ")}"`],
          { ...spawnOptions, windowsVerbatimArguments: true },
        )
      : NodeChildProcess.spawnSync(NodePath.join(layout.bin, "python3"), args, spawnOptions);
    return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  };

  const runs = () =>
    NodeFS.existsSync(journal)
      ? NodeFS.readdirSync(journal)
          .toSorted()
          .map((name) =>
            decodeRun(JSON.parse(NodeFS.readFileSync(NodePath.join(journal, name), "utf8"))),
          )
      : [];

  const ROUTED =
    "import os; print('routed' if os.environ.get('SCIENT_SHELL_PYTHON_RUN') else 'not routed')";

  it("runs a program from stdin in the project's interpreter and notes it", () => {
    const code = `${ROUTED}\nprint(6 * 7)\n`;
    const result = run(["-"], { input: code });
    expect(result).toMatchObject({ status: 0, stdout: expect.stringMatching(/^routed\r?\n42$/u) });
    const [noted, ...rest] = runs();
    expect(rest).toEqual([]);
    expect(noted).toMatchObject({
      kind: "stdin",
      route: "project",
      code,
      codeTruncated: false,
      threadId: "thread-1",
      exitCode: 0,
      invokedAs: "python3",
    });
  });

  it("keeps the exit status and notes -c code", () => {
    const result = run(["-c", "import sys; sys.exit(7)"]);
    expect(result.status).toBe(7);
    expect(runs()).toMatchObject([
      { kind: "command", code: "import sys; sys.exit(7)", exitCode: 7 },
    ]);
  });

  it("routes runs a routed run starts without noting them again", () => {
    const result = run([
      "-c",
      "import subprocess; print(subprocess.run('python3 -c pass', shell=True).returncode)",
    ]);
    expect(result).toMatchObject({ status: 0, stdout: "0" });
    expect(runs()).toHaveLength(1);
  });

  it("leaves modules, other folders, an activated environment and the off switch to PATH", () => {
    expect(run(["-m", "json.tool"]).stdout).toBe("PATH-PYTHON -m json.tool");
    expect(run(["-c", "pass"], { cwd: elsewhere }).stdout).toBe("PATH-PYTHON -c pass");
    expect(run(["-c", "pass"], { env: { VIRTUAL_ENV: elsewhere } }).stdout).toBe(
      "PATH-PYTHON -c pass",
    );
    writeRoutes({ enabled: false });
    expect(run(["-c", "pass"]).stdout).toBe("PATH-PYTHON -c pass");
    writeRoutes({ projectPython: null });
    expect(run(["-c", "pass"]).stdout).toBe("PATH-PYTHON -c pass");
    expect(runs()).toEqual([]);
  });

  it("steps aside without a bootstrap interpreter", () => {
    NodeFS.rmSync(layout.bootstrap);
    const result = run(["-c", "pass"]);
    // cmd.exe searches PATH for python3.exe only, so the fake .cmd interpreter is not found there.
    if (WINDOWS) expect(result.status).toBe(9009);
    else expect(result.stdout).toBe("PATH-PYTHON -c pass");
    expect(runs()).toEqual([]);
  });
});
