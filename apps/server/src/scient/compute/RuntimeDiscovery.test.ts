// oxlint-disable effecttsgo/node-builtin-import -- one case reads a real link the way the host does.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  condaPrefixes,
  enumeratePythonRuntimes,
  makeNodeRuntimeDiscoveryHost,
  parseWindowsInstallRoots,
  parseWindowsPythonRegistry,
} from "./RuntimeDiscovery.ts";
import { fakeDiscoveryContext, fakeDiscoveryHost } from "./RuntimeDiscoveryTestHost.ts";

const summary = (runtimes: ReturnType<typeof enumeratePythonRuntimes>) =>
  runtimes.map((runtime) => [runtime.executable, runtime.source, runtime.origin, runtime.problem]);

describe("Python discovery on macOS and Linux", () => {
  it("finds every PATH match, managers, conda environments and Homebrew without launching", () => {
    const host = fakeDiscoveryHost({
      files: [
        "/usr/local/Cellar/python@3.13/3.13.1/bin/python3",
        "/opt/homebrew/bin/python3",
        "/home/ada/.pyenv/versions/3.11.9/bin/python",
        "/home/ada/.local/share/uv/python/cpython-3.13.1-macos-aarch64-none/bin/python3",
        "/home/ada/miniforge3/bin/python",
        "/home/ada/miniforge3/conda-meta/history",
        "/home/ada/miniforge3/envs/analysis/bin/python",
        "/home/ada/miniforge3/envs/analysis/conda-meta/history",
        "/home/ada/miniforge3/envs/r-only/conda-meta/history",
        "/srv/shared/env/bin/python",
        "/srv/shared/env/conda-meta/history",
      ],
      text: { "/home/ada/.conda/environments.txt": "/srv/shared/env\n" },
      links: { "/usr/local/bin/python3": "/usr/local/Cellar/python@3.13/3.13.1/bin/python3" },
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("darwin", host, { PATH: "/usr/local/bin:/opt/homebrew/bin" }),
      { projectRoot: null, windowsRegistrations: [] },
    );
    expect(summary(runtimes)).toEqual([
      ["/usr/local/bin/python3", "path", "Homebrew", null],
      ["/opt/homebrew/bin/python3", "path", "Homebrew", null],
      ["/home/ada/.pyenv/versions/3.11.9/bin/python", "conventional", "pyenv", null],
      [
        "/home/ada/.local/share/uv/python/cpython-3.13.1-macos-aarch64-none/bin/python3",
        "conventional",
        "uv",
        null,
      ],
      ["/home/ada/miniforge3/bin/python", "conventional", "conda: base", null],
      ["/home/ada/miniforge3/envs/analysis/bin/python", "conventional", "conda: analysis", null],
      ["/srv/shared/env/bin/python", "conventional", "conda: env", null],
    ]);
  });

  it("names a shared link by what it points to, not by the folder it sits in", () => {
    const framework = "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3";
    const host = fakeDiscoveryHost({
      files: [framework],
      links: { "/usr/local/bin/python3": framework },
    });
    const runtimes = enumeratePythonRuntimes(fakeDiscoveryContext("darwin", host, {}), {
      projectRoot: null,
      windowsRegistrations: [],
    });
    expect(runtimes[0]).toMatchObject({
      executable: "/usr/local/bin/python3",
      origin: "python.org",
    });
  });

  it("finds a versioned Homebrew Python, whose plain python3 is not in its bin", () => {
    const host = fakeDiscoveryHost({
      files: ["/opt/homebrew/opt/python@3.12/bin/python3.12"],
      links: {},
    });
    const runtimes = enumeratePythonRuntimes(fakeDiscoveryContext("darwin", host, {}), {
      projectRoot: null,
      windowsRegistrations: [],
    });
    expect(runtimes.map((runtime) => runtime.executable)).toEqual([
      "/opt/homebrew/opt/python@3.12/bin/python3.12",
    ]);
  });

  it("treats a lone venv/ as the project's, and several as choices it does not assume", () => {
    const venv = (name: string) => ({
      [`/p/${name}/pyvenv.cfg`]: "home = /usr/bin\n",
    });
    const files = ["/usr/bin/python3", "/p/venv/bin/python", "/p/tools/bin/python"];
    const lone = enumeratePythonRuntimes(
      fakeDiscoveryContext("linux", fakeDiscoveryHost({ files, text: venv("venv") })),
      { projectRoot: "/p", windowsRegistrations: [] },
    );
    expect(lone[0]).toMatchObject({ executable: "/p/venv/bin/python", source: "project" });
    const several = enumeratePythonRuntimes(
      fakeDiscoveryContext(
        "linux",
        fakeDiscoveryHost({ files, text: { ...venv("venv"), ...venv("tools") } }),
      ),
      { projectRoot: "/p", windowsRegistrations: [] },
    );
    expect(several.filter((runtime) => runtime.source === "project")).toEqual([]);
    expect(several.map((runtime) => runtime.origin)).toEqual(
      expect.arrayContaining(["venv/", "tools/"]),
    );
  });

  it("finds environments kept outside the project, and conda environments with no Python", () => {
    const host = fakeDiscoveryHost({
      files: [
        "/home/ada/.virtualenvs/lab/bin/python",
        "/home/ada/.cache/pypoetry/virtualenvs/demo-py3.12/bin/python",
        "/home/ada/miniforge3/envs/r-only/conda-meta/history",
      ],
      text: {
        "/home/ada/.virtualenvs/lab/pyvenv.cfg": "home = /usr/bin\n",
        "/home/ada/.cache/pypoetry/virtualenvs/demo-py3.12/pyvenv.cfg": "home = /usr/bin\n",
      },
    });
    const context = fakeDiscoveryContext("linux", host);
    expect(
      enumeratePythonRuntimes(context, { projectRoot: null, windowsRegistrations: [] }).map(
        (runtime) => runtime.origin,
      ),
    ).toEqual(["virtualenv: lab", "Poetry: demo-py3.12"]);
    expect(condaPrefixes(context)).toEqual([
      { prefix: "/home/ada/miniforge3/envs/r-only", origin: "conda: r-only" },
    ]);
  });

  it("keeps a fresh worktree independent of the main checkout and finds its new environment", () => {
    const discover = (extra: string[]) => {
      const host = fakeDiscoveryHost({
        files: ["/main/.venv/bin/python", "/usr/bin/python3", ...extra],
      });
      return summary(
        enumeratePythonRuntimes(fakeDiscoveryContext("linux", host, { PATH: "/usr/bin" }), {
          projectRoot: "/main/trees/new",
          windowsRegistrations: [],
        }),
      );
    };
    expect(discover([])).toEqual([["/usr/bin/python3", "path", "System", null]]);
    const local = "/main/trees/new/.venv/bin/python";
    expect(discover([local])[0]).toEqual([local, "project", ".venv", null]);
    const conda = "/main/trees/new/.conda/bin/python";
    expect(discover([conda, "/main/trees/new/.conda/conda-meta/history"])[0]).toEqual([
      conda,
      "project",
      ".conda",
      null,
    ]);
  });

  it("puts project environments first and keeps a broken one visible with its cause", () => {
    const host = fakeDiscoveryHost({
      files: [
        "/usr/bin/python3",
        "/p/.pixi/envs/default/bin/python",
        "/p/.pixi/envs/default/conda-meta/x",
      ],
      text: { "/p/.venv/pyvenv.cfg": "home = /old/python/bin\nversion = 3.12.1\n" },
      links: { "/p/.venv/bin/python": "/old/python/bin/python3" },
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("linux", host, { PATH: "/usr/bin" }),
      { projectRoot: "/p", windowsRegistrations: [] },
    );
    expect(summary(runtimes)).toEqual([
      [
        "/p/.venv/bin/python",
        "project",
        ".venv",
        "Its base Python at /old/python/bin is gone. Recreate the environment.",
      ],
      ["/p/.pixi/envs/default/bin/python", "project", "pixi: default", null],
      ["/usr/bin/python3", "path", "System", null],
    ]);
  });

  it("keeps a virtualenv distinct from the base Python its interpreter links to", () => {
    const host = fakeDiscoveryHost({
      files: ["/opt/homebrew/bin/python3"],
      text: { "/p/.venv/pyvenv.cfg": "home = /opt/homebrew/bin\n" },
      links: {
        "/p/.venv/bin/python": "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3": "/opt/homebrew/bin/python3",
      },
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("darwin", host, { PATH: "/usr/local/bin:/opt/homebrew/bin" }),
      { projectRoot: "/p", windowsRegistrations: [] },
    );
    expect(runtimes.map((runtime) => runtime.executable)).toEqual([
      "/p/.venv/bin/python",
      "/usr/local/bin/python3",
    ]);
  });

  it("lists the developer tools' Python, never macOS's python3 launcher", () => {
    const shim = fakeDiscoveryHost({ files: ["/usr/bin/python3"] });
    const context = (host: ReturnType<typeof fakeDiscoveryHost>) =>
      fakeDiscoveryContext("darwin", host, { PATH: "/usr/bin" });
    expect(
      enumeratePythonRuntimes(context(shim), { projectRoot: null, windowsRegistrations: [] }),
    ).toEqual([]);
    const tools = fakeDiscoveryHost({
      files: ["/usr/bin/python3", "/Library/Developer/CommandLineTools/usr/bin/python3"],
    });
    expect(
      enumeratePythonRuntimes(context(tools), { projectRoot: null, windowsRegistrations: [] }).map(
        (runtime) => runtime.executable,
      ),
    ).toEqual(["/Library/Developer/CommandLineTools/usr/bin/python3"]);
  });

  it("finds Pythons when the GUI launch lost the shell PATH", () => {
    const host = fakeDiscoveryHost({ files: ["/opt/homebrew/bin/python3"] });
    expect(
      summary(
        enumeratePythonRuntimes(fakeDiscoveryContext("darwin", host, { PATH: "/usr/bin:/bin" }), {
          projectRoot: null,
          windowsRegistrations: [],
        }),
      ),
    ).toEqual([["/opt/homebrew/bin/python3", "conventional", "Homebrew", null]]);
  });
});

describe("Python discovery on Windows", () => {
  const local = "C:\\Users\\ada\\AppData\\Local";
  const windowsApps = `${local}\\Microsoft\\WindowsApps`;

  it("marks Store shortcuts and still finds launcher-registered Python outside PATH", () => {
    const host = fakeDiscoveryHost({
      separator: "\\",
      files: [
        `${windowsApps}\\python.exe`,
        `${local}\\Programs\\Python\\Python312\\python.exe`,
        "D:\\Tools\\Python311\\python.exe",
        "C:\\Projects\\study\\.venv\\Scripts\\python.exe",
      ],
      text: {
        "C:\\Projects\\study\\.venv\\pyvenv.cfg": `home = ${local}\\Programs\\Python\\Python312\n`,
      },
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("win32", host, { Path: windowsApps, LOCALAPPDATA: local }),
      {
        projectRoot: "C:\\Projects\\study",
        windowsRegistrations: ["D:\\Tools\\Python311\\python.exe"],
      },
    );
    expect(summary(runtimes)).toEqual([
      ["C:\\Projects\\study\\.venv\\Scripts\\python.exe", "project", ".venv", null],
      [
        `${windowsApps}\\python.exe`,
        "path",
        "Microsoft Store",
        expect.stringContaining("Microsoft Store shortcut"),
      ],
      ["D:\\Tools\\Python311\\python.exe", "conventional", "Python launcher", null],
      [`${local}\\Programs\\Python\\Python312\\python.exe`, "conventional", "python.org", null],
    ]);
  });

  it("trusts Store aliases when a Store Python is installed, and dedupes case-insensitively", () => {
    const host = fakeDiscoveryHost({
      separator: "\\",
      files: [
        `${windowsApps}\\python.exe`,
        `${local}\\Packages\\PythonSoftwareFoundation.Python.3.12_qbz5n2kfra8p0\\x`,
        "C:\\Python312\\python.exe",
      ],
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("win32", host, {
        Path: `${windowsApps};C:\\Python312;c:\\python312`,
        LOCALAPPDATA: local,
      }),
      { projectRoot: null, windowsRegistrations: ["c:\\PYTHON312\\python.exe"] },
    );
    expect(summary(runtimes)).toEqual([
      [`${windowsApps}\\python.exe`, "path", "Microsoft Store", null],
      ["C:\\Python312\\python.exe", "path", "Python launcher", null],
    ]);
  });

  // The registry names the package's own folder; the alias on PATH is what people run.
  it("lists a Store Python once, by the alias on PATH", () => {
    const family = "PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0";
    const packaged =
      "C:\\Program Files\\WindowsApps\\PythonSoftwareFoundation.Python.3.13_3.13.3824.0_x64__qbz5n2kfra8p0\\python3.13.exe";
    const host = fakeDiscoveryHost({
      separator: "\\",
      files: [
        `${windowsApps}\\python.exe`,
        `${windowsApps}\\${family}\\python.exe`,
        `${local}\\Packages\\${family}\\x`,
        packaged,
      ],
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("win32", host, { Path: windowsApps, LOCALAPPDATA: local }),
      { projectRoot: null, windowsRegistrations: [packaged] },
    );
    expect(summary(runtimes)).toEqual([
      [`${windowsApps}\\python.exe`, "path", "Microsoft Store", null],
    ]);
  });

  // Both packages install `python.exe` in WindowsApps, and nothing readable says whose it is.
  it("keeps the Store Python listed when the Python install manager may own the alias", () => {
    const packaged =
      "C:\\Program Files\\WindowsApps\\PythonSoftwareFoundation.Python.3.13_3.13.3824.0_x64__qbz5n2kfra8p0\\python3.13.exe";
    const host = fakeDiscoveryHost({
      separator: "\\",
      files: [
        `${windowsApps}\\python.exe`,
        `${local}\\Packages\\PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0\\x`,
        `${local}\\Packages\\PythonSoftwareFoundation.PythonManager_qbz5n2kfra8p0\\x`,
        packaged,
      ],
    });
    const runtimes = enumeratePythonRuntimes(
      fakeDiscoveryContext("win32", host, { Path: windowsApps, LOCALAPPDATA: local }),
      { projectRoot: null, windowsRegistrations: [packaged] },
    );
    expect(runtimes.map((runtime) => runtime.executable)).toEqual([
      `${windowsApps}\\python.exe`,
      packaged,
    ]);
  });

  // Windows cannot follow an app execution alias, so to Node it is a link that leads nowhere.
  it("takes a link it cannot follow for a program only in a WindowsApps folder", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-store-alias-"));
    try {
      const host = makeNodeRuntimeDiscoveryHost("win32", {});
      const link = (name: string) => {
        const path = NodePath.join(root, name);
        NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
        NodeFS.symlinkSync(NodePath.join(root, "missing"), path, "junction");
        return path;
      };
      expect(host.kind(link("a\\Microsoft\\WindowsApps\\python.exe"))).toBe("file");
      expect(host.kind(link("a\\Tools\\python.exe"))).toBeNull();
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads PEP 514 registrations from reg query output", () => {
    const output = [
      "HKEY_CURRENT_USER\\Software\\Python\\PythonCore\\3.12",
      "    DisplayName    REG_SZ    Python 3.12 (64-bit)",
      "",
      "HKEY_CURRENT_USER\\Software\\Python\\PythonCore\\3.12\\InstallPath",
      "    (Default)    REG_SZ    C:\\Users\\ada\\AppData\\Local\\Programs\\Python\\Python312\\",
      "    ExecutablePath    REG_SZ    C:\\Users\\ada\\AppData\\Local\\Programs\\Python\\Python312\\python.exe",
      "",
      "HKEY_CURRENT_USER\\Software\\Python\\ContinuumAnalytics\\Anaconda39-64\\InstallPath",
      "    (Default)    REG_SZ    D:\\Anaconda3",
    ].join("\r\n");
    expect(parseWindowsPythonRegistry(output)).toEqual([
      "C:\\Users\\ada\\AppData\\Local\\Programs\\Python\\Python312\\python.exe",
      "D:\\Anaconda3\\python.exe",
    ]);
  });
});

describe("Windows install roots", () => {
  it("reads the folder each installer recorded", () => {
    const output = [
      "HKEY_LOCAL_MACHINE\\Software\\R-core\\R",
      "    InstallPath    REG_SZ    D:\\Tools\\R-4.6.2",
      "    Current Version    REG_SZ    4.6.2",
      "HKEY_LOCAL_MACHINE\\Software\\R-core\\R\\4.6.2",
      "    InstallPath    REG_SZ    D:\\Tools\\R-4.6.2",
      "HKEY_LOCAL_MACHINE\\Software\\R-core\\R\\4.5.0",
      "    InstallPath    REG_SZ    C:\\Program Files\\R\\R-4.5.0",
    ].join("\r\n");
    expect(parseWindowsInstallRoots(output, "InstallPath")).toEqual([
      "D:\\Tools\\R-4.6.2",
      "C:\\Program Files\\R\\R-4.5.0",
    ]);
  });
});
