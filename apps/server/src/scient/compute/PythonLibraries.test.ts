// oxlint-disable effecttsgo/node-builtin-import -- runs a real Python on fake package metadata.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import type { ExecutionProcessPort } from "@scientfactory/execution";
import { makeRuntimeFilesystem } from "@scientfactory/provider-runtime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  INSTALLED_SCRIPT,
  explainInstallFailure,
  makePythonLibraries,
  planInstall,
  planPackageDestination,
  planSync,
} from "./PythonLibraries.ts";

describe("planInstall", () => {
  // Python writes text with CRLF on Windows.
  const present = ["numpy\t2.3.4", "python-dateutil\t4.0.0", "torch\t2.9.0+cu121"].join("\r\n");

  it("installs only what the kernel lacks, a local build standing for its public version", () => {
    const lab = "lab-tools @ https://example.org/lab_tools-1.0-py3-none-any.whl";
    const resolved = [
      lab,
      "torch @ https://example.org/torch.whl",
      "numpy==2.3.4",
      "pandas==3.1.1",
      "Python_DateUtil==4.0.0",
      "    # via pandas",
      "torch==2.9.0",
      "tzdata==2026.6",
    ].join("\n");
    expect(planInstall(present, resolved)).toEqual({
      missing: [lab, "pandas==3.1.1", "tzdata==2026.6"],
      conflicts: [],
    });
  });

  it("refuses a resolution that needs another version of something installed", () => {
    expect(planInstall(present, "torch==3.0.0\ntorchvision==0.30.0").conflicts).toEqual([
      "torch 3.0.0, but this environment has 2.9.0+cu121",
    ]);
  });
});

describe("planPackageDestination", () => {
  const project = {
    root: "/work/study",
    pyproject: false,
    uvLock: false,
    requirements: false,
  };
  const plan = (
    python: { prefix: string; basePrefix?: string; conda?: boolean; scientOwned?: boolean },
    facts: Partial<typeof project> = {},
    requested: "auto" | "environment" | "scient" = "auto",
  ) =>
    planPackageDestination(
      { basePrefix: python.prefix, conda: false, scientOwned: false, ...python },
      { ...project, ...facts },
      requested,
      NodePath.posix,
      false,
    );

  it("never installs into a Python installation, a conda environment or a venv kept elsewhere", () => {
    expect(plan({ prefix: "/usr" })).toEqual({
      into: "scient",
      because: "it is the Python installation itself",
    });
    expect(plan({ prefix: "/opt/conda/envs/lab", conda: true })).toEqual({
      into: "scient",
      because: "it is a conda environment",
    });
    expect(plan({ prefix: "/work/study/.pixi/envs/default", conda: true })).toEqual({
      into: "scient",
      because: "it is a conda or pixi environment, which its own manager keeps",
    });
    expect(plan({ prefix: "/home/me/venvs/lab", basePrefix: "/usr" })).toEqual({
      into: "scient",
      because: "it is a virtual environment that is not directly in this project's folder",
    });
    for (const prefix of ["/work/study-other/.venv", "/work/study/other/.venv"]) {
      expect(plan({ prefix, basePrefix: "/usr" }, { requirements: true })).toMatchObject({
        into: "scient",
      });
    }
    expect(plan({ prefix: "/work/study/python", basePrefix: "/usr", scientOwned: true })).toEqual({
      into: "scient",
      because: "it is Scient's own managed Python",
    });
  });

  it("installs into the project's own venv, recorded where the project declares dependencies", () => {
    const venv = { prefix: "/work/study/.venv", basePrefix: "/usr" };
    for (const [path, root, prefix] of [
      [NodePath.posix, project.root, venv.prefix],
      [NodePath.win32, "c:\\work\\study", "C:\\Work\\Study\\.venv"],
    ] as const) {
      expect(
        planPackageDestination(
          { ...venv, prefix, conda: false, scientOwned: false },
          { ...project, root, pyproject: true, uvLock: true },
          "auto",
          path,
          path === NodePath.win32,
        ),
      ).toEqual({ into: "environment", manager: "uv-add", records: "pyproject.toml and uv.lock" });
    }
    expect(plan(venv, { requirements: true })).toEqual({
      into: "environment",
      manager: "uv-pip",
      records: "requirements.txt",
    });
    // A pyproject without uv.lock may belong to another tool, so Scient does not edit it.
    expect(plan(venv, { pyproject: true })).toEqual({
      into: "environment",
      manager: "uv-pip",
      records: null,
    });
    // uv add syncs .venv, so another project venv is installed into directly.
    expect(
      plan({ prefix: "/work/study/env", basePrefix: "/usr" }, { pyproject: true, uvLock: true }),
    ).toMatchObject({ manager: "uv-pip" });
  });

  it("follows an explicit choice, refusing to install into a Python that is not the project's", () => {
    const venv = { prefix: "/work/study/.venv", basePrefix: "/usr" };
    expect(plan(venv, {}, "scient")).toEqual({
      into: "scient",
      because: "you asked Scient to leave it as it is",
    });
    expect(plan({ prefix: "/usr" }, {}, "environment")).toHaveProperty(
      "refused",
      expect.stringContaining("this Python is the Python installation itself"),
    );
  });
});

describe("explainInstallFailure", () => {
  it("leads with what the agent can do, before uv's own words", () => {
    expect(
      explainInstallFailure(
        "fitz-not",
        "error: No solution found when resolving dependencies\n  cause: Because fitz-not was not found in the package registry and you require fitz-not, we can conclude that your requirements are unsatisfiable.",
      ),
    ).toMatch(/^The package index has no package named fitz-not\. Pass the name pip installs/u);
    expect(
      explainInstallFailure(
        "polars",
        "error: Failed to fetch: `https://pypi.org/simple/polars/`\n  cause: tcp connect error",
      ),
    ).toMatch(/^The package index could not be reached/u);
    expect(
      explainInstallFailure(
        "pandas",
        "error: No solution found when resolving dependencies\n  cause: Because pandas>=3 depends on numpy>=2 and you require numpy==1.26.4, ...",
      ),
    ).toMatch(/^pandas needs versions that conflict with packages this Python already has/u);
    // In the project's own environment, "use a project environment" would be no help.
    expect(
      explainInstallFailure(
        "pandas",
        "error: No solution found when resolving dependencies",
        "environment",
      ),
    ).toMatch(/^pandas needs versions that conflict with what this project pins or already has/u);
    expect(explainInstallFailure("x", "something else")).toBe("something else");
  });
});

describe("planSync", () => {
  it("tells what uv would add from what it would replace or remove", () => {
    expect(
      planSync([
        { name: "pandas", version: "3.1.2", action: "installed" },
        { name: "six", version: "1.17.0", action: "uninstalled" },
        { name: "six", version: "1.16.0", action: "installed" },
        { name: "idna", version: "3.22", action: "uninstalled" },
        // The project itself, rebuilt because its manifest changed.
        { name: "study", version: "0.1.0", action: "uninstalled" },
        { name: "study", version: "0.1.0", action: "installed" },
      ]),
    ).toEqual({
      missing: ["pandas==3.1.2"],
      replaced: ["six 1.17.0 would become 1.16.0", "idna 3.22 would be removed"],
    });
  });
});

const python = ["python3", "python"].find(
  (candidate) =>
    NodeChildProcess.spawnSync(candidate, ["-c", "import importlib.metadata"], { stdio: "ignore" })
      .status === 0,
);

describe.runIf(python !== undefined)("the installed-package listing", () => {
  it("pins a package installed from a path, as conda builds most packages", () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-installed-"));
    try {
      const site = NodePath.join(folder, "site");
      const conda = NodePath.join(site, "condabuilt-1.26.4.dist-info");
      const editable = NodePath.join(site, "localproj-0.1.0+dirty.dist-info");
      NodeFS.mkdirSync(conda, { recursive: true });
      NodeFS.mkdirSync(editable, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(conda, "METADATA"),
        "Metadata-Version: 2.1\nName: condabuilt\nVersion: 1.26.4\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(conda, "direct_url.json"),
        '{"dir_info": {}, "url": "file:///home/conda/feedstock_root/build_artifacts/work"}',
      );
      NodeFS.writeFileSync(
        NodePath.join(editable, "METADATA"),
        "Metadata-Version: 2.1\nName: localproj\nVersion: 0.1.0+dirty\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(editable, "direct_url.json"),
        '{"dir_info": {"editable": true}, "url": "file:///work/localproj"}',
      );
      const constraints = NodePath.join(folder, "constraints.txt");
      const present = NodePath.join(folder, "present.txt");
      const result = NodeChildProcess.spawnSync(
        python!,
        ["-I", "-c", INSTALLED_SCRIPT, constraints, present, site],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      const pins = NodeFS.readFileSync(constraints, "utf8").split(/\r?\n/u);
      expect(pins).toContain("condabuilt==1.26.4");
      expect(pins).toContain("localproj==0.1.0");
      expect(NodeFS.readFileSync(present, "utf8")).toMatch(/^condabuilt\t1\.26\.4$/mu);
    } finally {
      NodeFS.rmSync(folder, { recursive: true, force: true });
    }
  });
});

/**
 * A project with a venv, whose Python and uv answer from here: `sync` holds the packages each
 * `uv sync --dry-run` would change, in turn, and `resolved` what `uv pip compile` resolves.
 */
const fakeProject = (options: {
  readonly present?: string;
  readonly resolved?: string;
  readonly duringAdd?: (root: string) => void;
  readonly sync?: ReadonlyArray<ReadonlyArray<{ name: string; version: string; action: string }>>;
  readonly filesystem?: Parameters<typeof makePythonLibraries>[0]["filesystem"];
}) => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-libraries-fake-")),
  );
  const study = NodePath.join(root, "study");
  const venv = NodePath.join(study, ".venv");
  const computeDir = NodePath.join(root, "compute");
  for (const folder of [venv, computeDir]) NodeFS.mkdirSync(folder, { recursive: true });
  const ran: Array<string> = [];
  const plans = [...(options.sync ?? [])];
  const answer = (args: ReadonlyArray<string>, cwd: string) => {
    const after = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args[0] === "-I")
      return JSON.stringify({
        prefix: venv,
        basePrefix: root,
        version: "3.13.1",
        real: NodePath.join(root, "python"),
        conda: false,
      });
    if (args[0] === "-c") {
      NodeFS.writeFileSync(args[2]!, "");
      NodeFS.writeFileSync(args[3]!, options.present ?? "");
      return "";
    }
    ran.push(
      args.slice(0, args[0] === "pip" ? 2 : 1).join(" ") +
        (args.includes("--dry-run") ? " --dry-run" : ""),
    );
    if (args[1] === "compile") NodeFS.writeFileSync(after("--output-file"), options.resolved ?? "");
    if (args.includes("--target")) NodeFS.mkdirSync(after("--target"), { recursive: true });
    if (args[0] === "add") {
      for (const name of ["pyproject.toml", "uv.lock"])
        NodeFS.appendFileSync(NodePath.join(cwd, name), "# uv\n");
      options.duringAdd?.(study);
    }
    return args.includes("--dry-run") ? JSON.stringify({ sync: { changes: plans.shift() } }) : "";
  };
  const processes: ExecutionProcessPort = {
    start: ({ args, cwd }) =>
      Effect.sync(() => ({
        output: Stream.make({ stream: "stdout" as const, text: answer(args, cwd) }),
        exitCode: Effect.succeed(0),
        cancel: Effect.void,
      })),
  };
  const libraries = makePythonLibraries({
    computeDir,
    processes,
    environment: {},
    uv: async () => "uv",
    ...(options.filesystem === undefined ? {} : { filesystem: options.filesystem }),
  });
  return {
    ran,
    file: (name: string) => NodePath.join(study, name),
    add: (into: "auto" | "scient" = "auto") =>
      libraries.add({
        executable: NodePath.join(venv, "python"),
        projectRoot: study,
        distribution: "pandas",
        into,
      }),
    remove: Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  };
};

describe("adding to a uv project", () => {
  const replacement = [
    { name: "numpy", version: "2.3.4", action: "uninstalled" },
    { name: "numpy", version: "2.1.0", action: "installed" },
  ];
  const manifests = (project: ReturnType<typeof fakeProject>) =>
    ["pyproject.toml", "uv.lock"].map((name) => NodeFS.readFileSync(project.file(name), "utf8"));
  const uvProject = (options: Parameters<typeof fakeProject>[0]) => {
    const project = fakeProject(options);
    for (const name of ["pyproject.toml", "uv.lock"])
      NodeFS.writeFileSync(project.file(name), `${name}\n`);
    return project;
  };

  it.effect(
    "refuses an environment uv would sync back to the lock, before uv changes anything",
    () => {
      const project = uvProject({ sync: [replacement] });
      return Effect.gen(function* () {
        const refused = yield* Effect.flip(project.add());
        expect(refused.message).toContain("numpy 2.3.4 would become 2.1.0");
        expect(project.ran).toEqual(["sync --dry-run"]);
        expect(manifests(project)).toEqual(["pyproject.toml\n", "uv.lock\n"]);
      }).pipe(Effect.ensuring(project.remove));
    },
  );

  it.effect("keeps both files untouched when a proposed lock replaces an installed version", () => {
    const project = uvProject({ sync: [[], replacement] });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(project.add());
      expect(refused.message).toContain("nothing was changed: numpy 2.3.4 would become 2.1.0");
      expect(project.ran).toEqual(["sync --dry-run", "add", "sync --dry-run"]);
      expect(manifests(project)).toEqual(["pyproject.toml\n", "uv.lock\n"]);
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("keeps a concurrent edit when resolving the new lock", () => {
    const project = uvProject({
      sync: [[], []],
      duringAdd: (root) =>
        NodeFS.writeFileSync(NodePath.join(root, "pyproject.toml"), "# new edit\n"),
    });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(project.add());
      expect(refused.message).toContain("changed");
      expect(manifests(project)).toEqual(["# new edit\n", "uv.lock\n"]);
      expect(project.ran).not.toContain("sync");
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("reports a partial write if restoring the first file also fails", () => {
    let writes = 0;
    const project = uvProject({
      sync: [[], []],
      filesystem: {
        rename: async (from, to) => {
          if (++writes > 1) throw new Error("read-only");
          NodeFS.renameSync(from, to);
        },
      },
    });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(project.add());
      expect(refused.message).toContain("could not restore");
      expect(manifests(project)).toEqual(["pyproject.toml\n# uv\n", "uv.lock\n"]);
      expect(project.ran).not.toContain("sync");
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("syncs when uv only adds, and names both files", () => {
    const project = uvProject({
      sync: [[], [{ name: "pandas", version: "3.1.2", action: "installed" }]],
    });
    return Effect.gen(function* () {
      expect(yield* project.add()).toMatchObject({
        installed: ["pandas==3.1.2"],
        recorded: "pyproject.toml and uv.lock",
      });
      expect(project.ran.at(-1)).toBe("sync");
      expect(manifests(project)).toEqual(["pyproject.toml\n# uv\n", "uv.lock\n# uv\n"]);
    }).pipe(Effect.ensuring(project.remove));
  });
});

describe("adding to a project venv", () => {
  it.effect("installs nothing when the package needs another version of an installed one", () => {
    const project = fakeProject({
      present: "numpy\t2.3.4\n",
      resolved: "numpy==2.1.0\npandas==3.1.2\n",
    });
    return Effect.gen(function* () {
      NodeFS.writeFileSync(project.file("requirements.txt"), "numpy\n");
      const refused = yield* Effect.flip(project.add());
      expect(refused.message).toContain("numpy 2.1.0, but this environment has 2.3.4");
      expect(project.ran).toEqual(["pip compile"]);
      expect(NodeFS.readFileSync(project.file("requirements.txt"), "utf8")).toBe("numpy\n");
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("does not claim a package excluded by its environment marker was installed", () => {
    const project = fakeProject({ resolved: "" });
    return Effect.gen(function* () {
      NodeFS.writeFileSync(project.file("requirements.txt"), "pandas ; python_version < '2'\n");
      const refused = yield* Effect.flip(project.add());
      expect(refused.message).toContain("did not select pandas");
      expect(project.ran).toEqual(["pip compile"]);
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("refuses to install if it cannot check all the included pins", () => {
    const project = fakeProject({ resolved: "pandas==3.1.2\n" });
    return Effect.gen(function* () {
      const file = project.file("requirements.txt");
      const includes = Array.from({ length: 16 }, (_, i) => {
        const name = "pins-" + i + ".txt";
        NodeFS.writeFileSync(
          project.file(name),
          i === 15 ? "pandas==2.2.0 --hash=sha256:abc\n" : "",
        );
        return "-r " + name;
      });
      for (const text of [
        includes.join("\n"),
        "-r missing.txt",
        "-c ../outside.txt",
        "-r https://example.org/pins.txt",
      ]) {
        NodeFS.writeFileSync(file, text);
        const refused = yield* Effect.flip(project.add());
        expect(refused.message).toContain("requirements.txt");
        expect(project.ran).toEqual([]);
        expect(NodeFS.readFileSync(file, "utf8")).toBe(text);
      }
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("records it only in a file it can append to safely", () => {
    const project = fakeProject({ resolved: "pandas==3.1.2+cu121\n" });
    return Effect.gen(function* () {
      const file = project.file("requirements.txt");
      for (const [text, expected] of [
        ["\uFEFFnumpy\r\n", "\uFEFFnumpy\r\npandas>=3.1.2\r\n"],
        ["numpy", "numpy\npandas>=3.1.2\n"],
        ["", "pandas>=3.1.2\n"],
      ] as const) {
        NodeFS.writeFileSync(file, text);
        expect(yield* project.add()).toMatchObject({ recorded: "requirements.txt" });
        expect(NodeFS.readFileSync(file, "utf8")).toBe(expected);
      }

      NodeFS.writeFileSync(project.file("pinned.txt"), "pandas==3.1.2\n");
      NodeFS.writeFileSync(file, "-c pinned.txt\n");
      const constrained = yield* project.add();
      expect(constrained.recorded).toBe("requirements.txt");
      expect(NodeFS.readFileSync(file, "utf8")).toBe("-c pinned.txt\npandas>=3.1.2\n");

      NodeFS.writeFileSync(project.file("pinned.txt"), "six==1.17 --hash=sha256:abc\n");
      for (const protectedFile of ["--require-hashes\n", "-r pinned.txt\n", "-rpinned.txt\n"]) {
        NodeFS.writeFileSync(file, protectedFile);
        expect((yield* project.add()).recorded).toBeNull();
        expect(NodeFS.readFileSync(file, "utf8")).toBe(protectedFile);
      }
      const utf16 = Buffer.from("\uFEFFnumpy\r\n", "utf16le");
      NodeFS.writeFileSync(file, utf16);
      const kept = yield* project.add();
      expect(kept.recorded).toBeNull();
      expect(kept.note).toContain("left requirements.txt alone because it is not UTF-8 text");
      expect(NodeFS.readFileSync(file).equals(utf16)).toBe(true);
    }).pipe(Effect.ensuring(project.remove));
  });

  it.effect("waits out an antivirus lock when it publishes to Scient's own folder", () => {
    let refusals = 0;
    const project = fakeProject({
      resolved: "pandas==3.1.2\n",
      filesystem: makeRuntimeFilesystem({
        platform: "win32",
        sleep: () => Promise.resolve(),
        rename: async (from, to) => {
          if (refusals++ === 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          NodeFS.renameSync(from, to);
        },
      }),
    });
    return Effect.gen(function* () {
      expect(yield* project.add("scient")).toMatchObject({ installed: ["pandas==3.1.2"] });
      expect(refusals).toBe(2);
    }).pipe(Effect.ensuring(project.remove));
  });
});
