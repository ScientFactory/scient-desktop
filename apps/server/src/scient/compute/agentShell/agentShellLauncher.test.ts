// oxlint-disable effecttsgo/node-builtin-import -- runs the generated shims and launcher as real processes.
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
  agentShellSupported,
  type AgentShellLayout,
} from "./agentShellFiles.ts";

const decodeRun = Schema.decodeUnknownSync(AgentShellRun);

/** SCIENT_TEST_PYTHON, else a real python3 on PATH. */
const findPython = (): string | null => {
  if (!agentShellSupported(NodeProcess.platform)) return null;
  const configured = NodeProcess.env.SCIENT_TEST_PYTHON;
  if (configured) return configured;
  for (const folder of (NodeProcess.env.PATH ?? "").split(NodePath.delimiter)) {
    const candidate = NodePath.join(folder, "python3");
    if (folder && NodeFS.existsSync(candidate)) return candidate;
  }
  return null;
};

const PYTHON = findPython();
/** How that interpreter names itself when run directly; a framework build on a Mac differs. */
const ITSELF =
  PYTHON === null
    ? ""
    : NodeChildProcess.spawnSync(PYTHON, ["-c", "import sys; print(sys.executable)"], {
        encoding: "utf8",
      }).stdout.trim();

describe.runIf(PYTHON !== null)("agent shell launcher with a real interpreter", () => {
  let root: string;
  let layout: AgentShellLayout;
  let project: string;
  let elsewhere: string;
  let onPath: string;
  let journal: string;

  const writeRoutes = (input: {
    enabled?: boolean;
    projectPython?: string | null;
    projectRoot?: string;
  }) =>
    NodeFS.writeFileSync(
      layout.routes,
      agentShellRoutesFile({
        enabled: input.enabled ?? true,
        defaultPython: null,
        projects: [
          {
            projectId: "project-1",
            root: input.projectRoot ?? project,
            python: input.projectPython === undefined ? PYTHON : input.projectPython,
          },
        ],
        layout,
      }),
    );

  beforeEach(() => {
    root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agent-shell-")));
    layout = agentShellLayout(NodePath.join(root, "compute state"));
    project = NodePath.join(root, "project");
    elsewhere = NodePath.join(root, "elsewhere");
    onPath = NodePath.join(root, "path-python");
    journal = NodePath.join(layout.runs, "project-1");
    for (const folder of [layout.bin, project, elsewhere, onPath])
      NodeFS.mkdirSync(folder, { recursive: true });
    NodeFS.writeFileSync(layout.launcher, agentShellLauncherSource);
    for (const file of agentShellShimFiles(layout))
      NodeFS.writeFileSync(NodePath.join(layout.bin, file.name), file.contents, {
        mode: file.executable ? 0o755 : 0o644,
      });
    NodeFS.writeFileSync(layout.bootstrap, PYTHON!);
    writeRoutes({});
    // The interpreter the shell would find without the shim folder. There is no `python`.
    NodeFS.writeFileSync(NodePath.join(onPath, "python3"), '#!/bin/sh\necho PATH-PYTHON "$@"\n', {
      mode: 0o755,
    });
  });

  afterEach(() => {
    NodeFS.rmSync(root, { recursive: true, force: true });
  });

  const environment = (extra: NodeJS.ProcessEnv = {}) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(NodeProcess.env))
      if (!/^(PATH|T3CODE_THREAD_ID|SCIENT_SHELL_PYTHON_RUN|VIRTUAL_ENV)$/u.test(name))
        env[name] = value;
    // No system folders, which hold a `python` on some machines and not on others.
    env.PATH = [layout.bin, onPath].join(NodePath.delimiter);
    env.T3CODE_THREAD_ID = "thread-1";
    return Object.assign(env, extra);
  };

  /** Runs one command line in bash, as agents do. */
  const shell = (command: string, options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
    const result = NodeChildProcess.spawnSync("/bin/bash", ["-c", command], {
      cwd: options.cwd ?? project,
      env: environment(options.env),
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim(),
    };
  };

  const runs = () =>
    NodeFS.existsSync(journal)
      ? NodeFS.readdirSync(journal)
          .toSorted()
          .map((name) =>
            decodeRun(JSON.parse(NodeFS.readFileSync(NodePath.join(journal, name), "utf8"))),
          )
      : [];

  it("runs a heredoc in the project's interpreter and notes it", () => {
    const code = "import sys\nprint(sys.executable)\nprint(6 * 7, repr(sys.stdin.read()))\n";
    const result = shell(`python3 - one <<'EOF'\n${code}EOF`);
    expect(result).toMatchObject({ status: 0, stdout: `${ITSELF}\n42 ''` });
    expect(runs()).toMatchObject([
      {
        status: "requested",
        kind: "stdin",
        code,
        codeTruncated: false,
        arguments: ["-", "one"],
        threadId: "thread-1",
        invokedAs: "python3",
        interpreter: PYTHON,
      },
    ]);
    // Code can hold pasted secrets.
    const [name] = NodeFS.readdirSync(journal);
    expect(NodeFS.statSync(NodePath.join(journal, name!)).mode & 0o077).toBe(0);
  });

  it("marks a rejected exec as failed before handing the command to PATH", () => {
    const broken = NodePath.join(project, "broken");
    NodeFS.writeFileSync(broken, "#!/no-such-interpreter\n", { mode: 0o755 });
    writeRoutes({ projectPython: broken });
    const result = shell("python3 -c pass");
    expect(result).toMatchObject({ status: 0, stdout: "PATH-PYTHON -c pass" });
    expect(result.stderr).toContain("could not launch");
    expect(runs()).toMatchObject([{ interpreter: broken, status: "exec-failed" }]);
  });

  it("runs a piped program longer than both the pipe and the note", () => {
    NodeFS.writeFileSync(
      NodePath.join(project, "long.py"),
      `${"# padding\n".repeat(20_000)}print('end')\n`,
    );
    expect(
      shell('while IFS= read -r line; do echo "$line"; done < long.py | python3'),
    ).toMatchObject({ status: 0, stdout: "end" });
    expect(runs()).toMatchObject([{ kind: "stdin", codeTruncated: true }]);
  });

  it("does not run the rest of a program it could not pass on whole", () => {
    NodeFS.writeFileSync(NodePath.join(project, "long.py"), "print('ran')\n".repeat(20_000));
    const result = shell('program=$(<long.py); printf "%s" "$program" | (ulimit -f 1; python3 -)');
    expect(result).toMatchObject({ status: 1, stdout: "" });
    expect(result.stderr).toContain("could not pass this program on");
  });

  it("keeps the exit status and notes -c code and project scripts", () => {
    NodeFS.writeFileSync(NodePath.join(project, "job.py"), "import sys\nprint(sys.argv[1:])\n");
    expect(shell("python -c 'import sys; sys.exit(7)'").status).toBe(7);
    expect(shell("python3 job.py --n 'a b'").stdout).toBe("['--n', 'a b']");
    expect(runs()).toMatchObject([
      { kind: "command", code: "import sys; sys.exit(7)" },
      { kind: "script", script: NodePath.join(project, "job.py") },
    ]);
  });

  it("is the interpreter itself, so a kill reaches it and inherited files stay open", () => {
    const killed = shell(
      "python3 -c 'import os, sys, time; print(os.getpid(), flush=True); time.sleep(60)' > pid & job=$!; until [ -s pid ]; do :; done; echo $job; kill -9 $job; wait $job; echo $?",
    );
    const pid = NodeFS.readFileSync(NodePath.join(project, "pid"), "utf8").trim();
    expect(killed.stdout.split("\n")).toEqual([pid, "137"]);
    expect(
      shell("python3 -c 'import sys; print(open(sys.argv[1]).read())' <(echo inner)"),
    ).toMatchObject({ status: 0, stdout: "inner" });
  });

  it("routes runs a routed run starts without noting them again", () => {
    const result = shell(
      `python3 -c 'import subprocess; print(subprocess.run(["python3", "-c", "import sys; print(sys.executable)"], capture_output=True, text=True).stdout)'`,
    );
    expect(result).toMatchObject({ status: 0, stdout: ITSELF });
    expect(runs()).toHaveLength(1);
  });

  it("finds the project from a folder reached through a link", () => {
    const link = NodePath.join(root, "link");
    NodeFS.symlinkSync(project, link);
    expect(shell("python3 -c 'print(1)'", { cwd: link }).stdout).toBe("1");
    expect(runs()).toHaveLength(1);
  });

  it("never looks at another project's folder, which may be on a drive that went away", () => {
    const trace = NodePath.join(root, "trace.py");
    NodeFS.writeFileSync(
      trace,
      [
        "import os, runpy, sys",
        "looked = []",
        "for name in ('stat', 'lstat', 'readlink', 'open', 'listdir'):",
        "    def watch(path, *args, _real=getattr(os, name), **more):",
        "        looked.append(str(path))",
        "        return _real(path, *args, **more)",
        "    setattr(os, name, watch)",
        "os.execv = lambda *_: (print([p for p in looked if 'gone' in p]), sys.exit(0))",
        "sys.argv = sys.argv[1:]",
        "runpy.run_path(sys.argv[0], run_name='__main__')",
      ].join("\n"),
    );
    writeRoutes({ projectRoot: NodePath.join(root, "gone") });
    const result = NodeChildProcess.spawnSync(
      PYTHON!,
      [trace, layout.launcher, "python3", "--version"],
      { cwd: project, env: environment(), encoding: "utf8" },
    );
    expect(result).toMatchObject({ status: 0, stdout: "[]\n" });
  });

  it("leaves modules, prompts, other folders, an activated environment and the off switch to PATH", () => {
    expect(shell("python3 -m json.tool").stdout).toBe("PATH-PYTHON -m json.tool");
    expect(shell("python3 -i -q").stdout).toBe("PATH-PYTHON -i -q");
    expect(shell("python3 -c pass", { cwd: elsewhere }).stdout).toBe("PATH-PYTHON -c pass");
    expect(shell("python3 -c pass", { env: { VIRTUAL_ENV: elsewhere } }).stdout).toBe(
      "PATH-PYTHON -c pass",
    );
    writeRoutes({ enabled: false });
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    writeRoutes({ projectPython: null });
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    expect(runs()).toEqual([]);
  });

  it("says when pip installs where this project's code does not run", () => {
    const result = shell("python3 -m pip install pandas");
    expect(result.stdout).toBe("PATH-PYTHON -m pip install pandas");
    expect(result.stderr).toContain(`this pip belongs to ${NodePath.join(onPath, "python3")}`);
    expect(shell("python3 -m pip list").stderr).toBe("");
    writeRoutes({ projectPython: NodePath.join(onPath, "python3") });
    expect(shell("python3 -m pip install pandas").stderr).toBe("");
  });

  it("tells a virtual environment from the Python it was made from and links to", () => {
    const venv = NodePath.join(project, ".venv");
    NodeFS.mkdirSync(NodePath.join(venv, "bin"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(venv, "pyvenv.cfg"), "");
    NodeFS.symlinkSync(NodePath.join(onPath, "python3"), NodePath.join(venv, "bin", "python3"));
    writeRoutes({ projectPython: NodePath.join(venv, "bin", "python3") });
    expect(shell("python3 -m pip install pandas").stderr).toContain("scient_compute_setup");
  });

  it("runs python3 for python where PATH has no python", () => {
    expect(shell("python -m json.tool").stdout).toBe("PATH-PYTHON -m json.tool");
    NodeFS.rmSync(layout.bootstrap);
    expect(shell("python -c pass").stdout).toBe("PATH-PYTHON -c pass");
  });

  it("steps aside without a bootstrap interpreter or with unreadable routes", () => {
    NodeFS.writeFileSync(layout.routes, "{");
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    const broken = NodePath.join(root, "broken-python");
    NodeFS.writeFileSync(broken, "", { mode: 0o644 });
    NodeFS.writeFileSync(layout.bootstrap, broken);
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    NodeFS.writeFileSync(layout.bootstrap, PYTHON!);
    NodeFS.rmSync(layout.launcher);
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    NodeFS.rmSync(layout.bootstrap);
    expect(shell("python3 -c pass").stdout).toBe("PATH-PYTHON -c pass");
    expect(runs()).toEqual([]);
  });
});
