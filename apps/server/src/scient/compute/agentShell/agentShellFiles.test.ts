import { describe, expect, it } from "@effect/vitest";

import {
  AGENT_SHELL_MARKER,
  agentShellBootstrap,
  agentShellLayout,
  agentShellRoutesFile,
  agentShellShimFiles,
  isAgentShellRunFile,
  withAgentShellPath,
} from "./agentShellFiles.ts";

describe("agent shell files", () => {
  describe("PATH", () => {
    it("puts the shim folder first once, and reads the host PATH on every access", () => {
      const host: NodeJS.ProcessEnv = { PATH: "/opt/bin:/shims/bin/:/usr/bin", HOME: "/home/a" };
      const env = withAgentShellPath(host, "/shims/bin", "linux");
      expect(env.PATH).toBe("/shims/bin:/opt/bin:/usr/bin");
      expect(env.HOME).toBe("/home/a");
      // The provider host environment refreshes PATH after launch; drivers keep this object.
      host.PATH = "/login/bin:/usr/bin";
      expect(env.PATH).toBe("/shims/bin:/login/bin:/usr/bin");
      expect({ ...env }.PATH).toBe("/shims/bin:/login/bin:/usr/bin");
    });

    it("keeps the Windows spelling of Path and compares folders without case", () => {
      const env = withAgentShellPath(
        { Path: String.raw`C:\Tools;c:\state\compute\agent-shell\BIN\;C:\Windows` },
        String.raw`C:\State\compute\agent-shell\bin`,
        "win32",
      );
      expect(Object.keys(env)).toEqual(["Path"]);
      expect(env.Path).toBe(String.raw`C:\State\compute\agent-shell\bin;C:\Tools;C:\Windows`);
    });

    it("lets a spawner overwrite PATH", () => {
      const env = withAgentShellPath({ PATH: "/usr/bin" }, "/shims/bin", "darwin");
      env.PATH = "/only";
      expect(env.PATH).toBe("/only");
    });
  });

  describe("shims", () => {
    it("writes sh shims on macOS and Linux, and a .cmd beside each on Windows", () => {
      const posix = agentShellShimFiles(agentShellLayout("/state/compute", "darwin"), "darwin");
      expect(posix.map((file) => file.name)).toEqual([AGENT_SHELL_MARKER, "python", "python3"]);
      const windows = agentShellShimFiles(
        agentShellLayout(String.raw`C:\Users\A B\state\compute`, "win32"),
        "win32",
      );
      expect(windows.map((file) => file.name)).toEqual([
        AGENT_SHELL_MARKER,
        "python",
        "python.cmd",
        "python3",
        "python3.cmd",
      ]);
    });

    it("quotes paths for sh and cmd.exe", () => {
      const posix = agentShellShimFiles(
        agentShellLayout("/Users/o'neil/compute", "darwin"),
        "darwin",
      );
      const sh = posix.find((file) => file.name === "python3")!.contents;
      expect(sh).toContain(
        String.raw`'/Users/o'\''neil/compute/agent-shell/scient_shell_python.py' python3 "$@"`,
      );
      // Stepping aside skips the shim folder by its marker, however PATH spells it.
      expect(sh).toContain(`[ -f "$dir/${AGENT_SHELL_MARKER}" ] && continue`);

      const layout = agentShellLayout(String.raw`C:\Users\100%\compute`, "win32");
      const windows = agentShellShimFiles(layout, "win32");
      const cmd = windows.find((file) => file.name === "python.cmd")!.contents;
      expect(cmd).toContain(
        String.raw`"C:\Users\100%%\compute\agent-shell\scient_shell_python.py" python %*`,
      );
      expect(cmd).toContain("\r\n");
      // Git Bash reads forward slashes.
      const gitBash = windows.find((file) => file.name === "python")!.contents;
      expect(gitBash).toContain("'C:/Users/100%/compute/agent-shell/bootstrap'");
    });
  });

  describe("routes", () => {
    it("names a journal per project and picks a bootstrap interpreter", () => {
      const layout = agentShellLayout("/state/compute", "linux");
      const projects = [
        { projectId: "p1", root: "/work/a", python: null },
        { projectId: "p2", root: "/work/b", python: "/work/b/.venv/bin/python" },
      ];
      const routes = JSON.parse(
        agentShellRoutesFile({
          enabled: true,
          defaultPython: null,
          projects,
          layout,
          platform: "linux",
        }),
      );
      expect(routes).toEqual({
        version: 1,
        enabled: true,
        default: null,
        projects: [
          { root: "/work/a", python: null, journal: "/state/compute/agent-shell/runs/p1" },
          {
            root: "/work/b",
            python: "/work/b/.venv/bin/python",
            journal: "/state/compute/agent-shell/runs/p2",
          },
        ],
      });
      expect(agentShellBootstrap(null, projects)).toBe("/work/b/.venv/bin/python");
      expect(agentShellBootstrap("/managed/bin/python", projects)).toBe("/managed/bin/python");
      expect(agentShellBootstrap(null, [])).toBeNull();
    });

    it("recognizes journal files by name only", () => {
      expect(isAgentShellRunFile("1797612452240-774c53e569a2adeb.json")).toBe(true);
      expect(isAgentShellRunFile(".1797612452240-774c53e569a2adeb.json.tmp")).toBe(false);
      expect(isAgentShellRunFile("notes.json")).toBe(false);
    });
  });
});
