import { describe, expect, it } from "@effect/vitest";

import {
  AGENT_SHELL_MARKER,
  agentShellBootstrap,
  agentShellCodexArgs,
  agentShellLayout,
  agentShellRoutesFile,
  agentShellShimFiles,
  agentShellSupported,
  isAgentShellRunFile,
  withAgentShellPath,
} from "./agentShellFiles.ts";

describe("agent shell files", () => {
  describe("PATH", () => {
    it("puts the shim folder first once, and reads the host PATH on every access", () => {
      const host: NodeJS.ProcessEnv = { PATH: "/opt/bin:/shims/bin/:/usr/bin", HOME: "/home/a" };
      const env = withAgentShellPath(host, "/shims/bin");
      expect(env.PATH).toBe("/shims/bin:/opt/bin:/usr/bin");
      expect(env.HOME).toBe("/home/a");
      // The provider host environment refreshes PATH after launch; drivers keep this object.
      host.PATH = "/login/bin:/usr/bin";
      expect(env.PATH).toBe("/shims/bin:/login/bin:/usr/bin");
      expect({ ...env }.PATH).toBe("/shims/bin:/login/bin:/usr/bin");
    });

    it("lets a spawner overwrite PATH", () => {
      const env = withAgentShellPath({ PATH: "/usr/bin" }, "/shims/bin");
      env.PATH = "/only";
      expect(env.PATH).toBe("/only");
    });
  });

  it("keeps Codex out of a login shell only when its PATH has the shims", () => {
    const { bin } = agentShellLayout("/Users/a b/compute");
    expect(agentShellCodexArgs(withAgentShellPath({ PATH: "/usr/bin" }, bin))).toEqual([
      "-c",
      "allow_login_shell=false",
    ]);
    expect(agentShellCodexArgs({ PATH: "/usr/bin:/bin" })).toEqual([]);
    expect(agentShellCodexArgs({})).toEqual([]);
  });

  describe("shims", () => {
    it("supports macOS and Linux only", () => {
      expect(
        ["darwin", "linux", "win32"].map((name) => agentShellSupported(name as never)),
      ).toEqual([true, true, false]);
    });

    it("writes one quoted sh shim per command", () => {
      const files = agentShellShimFiles(agentShellLayout("/Users/o'neil/compute"));
      expect(files.map((file) => file.name)).toEqual([AGENT_SHELL_MARKER, "python", "python3"]);
      const sh = files.find((file) => file.name === "python3")!.contents;
      expect(sh).toContain(
        String.raw`'/Users/o'\''neil/compute/agent-shell/scient_shell_python.py' python3 "$@"`,
      );
      // Stepping aside skips the shim folder by its marker, however PATH spells it.
      expect(sh).toContain(`[ -f "$dir/${AGENT_SHELL_MARKER}" ] && continue`);
    });
  });

  describe("routes", () => {
    it("names a journal per project and picks a bootstrap interpreter", () => {
      const layout = agentShellLayout("/state/compute");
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
