// oxlint-disable effecttsgo/node-builtin-import -- Runs the rendered launcher in a real cmd.exe.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { renderCliShim } from "./DesktopCliShim.ts";

const directories: Array<string> = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const tempRoot = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cli-shim-"));
  directories.push(root);
  return root;
};

const writeExecutable = (path: string, content: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content, { mode: 0o755 });
};

const runWindows = (shim: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) => {
  const quoted = args.map((argument) => `"${argument.replaceAll('"', '\\"')}"`).join(" ");
  return NodeChildProcess.spawnSync(
    process.env.ComSpec ?? `${process.env.SystemRoot}\\System32\\cmd.exe`,
    ["/d", "/s", "/c", `""${shim}" ${quoted}"`],
    {
      encoding: "utf8",
      windowsVerbatimArguments: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        ...env,
      },
    },
  );
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "renderCliShim Windows execution",
  () => {
    it("runs canonical and legacy batch commands with exact quoted arguments and Scient profiles", () => {
      const root = tempRoot();
      const home = NodePath.join(root, "Scient José's profile");
      const entry = NodePath.join(root, "App (x86) & 100% !keep!", "José's entry.mjs");
      NodeFS.mkdirSync(NodePath.dirname(entry), { recursive: true });
      NodeFS.writeFileSync(
        entry,
        "console.log(JSON.stringify({node:process.env.ELECTRON_RUN_AS_NODE,launcher:process.env.T3CODE_DESKTOP_CLI_LAUNCHER,cli:process.env.T3CODE_CLI_PATH,home:process.env.SCIENT_NEXT_HOME,args:process.argv.slice(2)}));process.exitCode=3;",
      );
      const args = ["app", "space argument", 'single \' and "double" quotes', "", "José"];
      for (const name of ["scient.cmd", "t3.cmd"]) {
        const shim = NodePath.join(home, "bin", name);
        writeExecutable(
          shim,
          renderCliShim({
            target: { kind: "windows", executable: process.execPath, entry },
            shimPath: shim,
            t3Home: home,
          }),
        );
        const result = runWindows(shim, args, { T3CODE_HOME: "C:\\unrelated-t3" });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(3);
        expect(JSON.parse(result.stdout.trim())).toEqual({
          node: "1",
          launcher: "1",
          cli: shim,
          home,
          args,
        });
        const override = NodePath.join(root, "explicit Scient profile");
        const overridden = runWindows(shim, args, { SCIENT_NEXT_HOME: override });
        expect(overridden.status, overridden.stderr).toBe(3);
        expect(JSON.parse(overridden.stdout.trim())).toEqual({
          node: "1",
          launcher: "1",
          cli: shim,
          home: override,
          args,
        });
      }
    });

    it("returns 127 when the installed Windows executable is gone", () => {
      const root = tempRoot();
      const shim = NodePath.join(root, "scient.cmd");
      writeExecutable(
        shim,
        renderCliShim({
          target: {
            kind: "windows",
            executable: NodePath.join(root, "missing Scient.exe"),
            entry: NodePath.join(root, "missing entry.mjs"),
          },
          shimPath: shim,
          t3Home: NodePath.join(root, "profile"),
        }),
      );
      expect(runWindows(shim, ["--version"]).status).toBe(127);
    });
  },
);
