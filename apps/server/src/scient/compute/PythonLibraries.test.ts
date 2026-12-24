// oxlint-disable effecttsgo/node-builtin-import -- runs a real Python on fake package metadata.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  INSTALLED_SCRIPT,
  environmentChanges,
  explainInstallFailure,
  planInstall,
  planPackageDestination,
  withRequirement,
} from "./PythonLibraries.ts";

describe("planInstall", () => {
  // Python writes text with CRLF on Windows.
  const present = ["numpy\t2.3.4", "python-dateutil\t4.0.0", "torch\t2.9.0+cu121"].join("\r\n");

  it("installs only what the kernel lacks, a local build standing for its public version", () => {
    const resolved = [
      "numpy==2.3.4",
      "pandas==3.1.1",
      "Python_DateUtil==4.0.0",
      "    # via pandas",
      "torch==2.9.0",
      "tzdata==2026.6",
    ].join("\n");
    expect(planInstall(present, resolved)).toEqual({
      missing: ["pandas==3.1.1", "tzdata==2026.6"],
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
    python: { prefix: string; basePrefix?: string; conda?: boolean },
    facts: Partial<typeof project> = {},
    requested: "auto" | "environment" | "scient" = "auto",
  ) =>
    planPackageDestination(
      { basePrefix: python.prefix, conda: false, ...python },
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
      because: "it is a virtual environment outside this project",
    });
    expect(plan({ prefix: "/work/study-other/.venv", basePrefix: "/usr" })).toMatchObject({
      into: "scient",
    });
  });

  it("installs into the project's own venv, recorded where the project declares dependencies", () => {
    const venv = { prefix: "/work/study/.venv", basePrefix: "/usr" };
    expect(plan(venv, { pyproject: true, uvLock: true })).toEqual({
      into: "environment",
      manager: "uv-add",
      records: "pyproject.toml and uv.lock",
    });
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

  it("compares Windows paths without regard to case", () => {
    expect(
      planPackageDestination(
        { prefix: "C:\\Work\\Study\\.venv", basePrefix: "C:\\Python313", conda: false },
        { root: "c:\\work\\study", pyproject: true, uvLock: true, requirements: false },
        "auto",
        NodePath.win32,
        true,
      ),
    ).toMatchObject({ into: "environment", manager: "uv-add" });
  });
});

describe("withRequirement", () => {
  it("adds the package with the version installed, in the file's own line endings", () => {
    expect(withRequirement("numpy>=2\r\npandas\r\n", "pyyaml", "6.0.3")).toBe(
      "numpy>=2\r\npandas\r\npyyaml>=6.0.3\r\n",
    );
    expect(withRequirement("numpy", "torch", "2.9.0+cu121")).toBe("numpy\ntorch>=2.9.0\n");
    expect(withRequirement("", "pymupdf", null)).toBe("pymupdf\n");
  });

  it("leaves a file that already names the package, however it is spelled", () => {
    expect(withRequirement("PyYAML==6.0\n", "pyyaml", "6.0.3")).toBeNull();
    expect(
      withRequirement("python_dateutil>=2 ; python_version>'3'\n", "python-dateutil", "2"),
    ).toBeNull();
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
    expect(explainInstallFailure("x", "something else")).toBe("something else");
  });
});

describe("environmentChanges", () => {
  it("lists what an install added and the versions it replaced", () => {
    expect(
      environmentChanges("numpy\t2.1.3\npip\t26.1\n", "numpy\t2.5.5\npandas\t3.1.2\npip\t26.1\n"),
    ).toEqual({ added: ["pandas==3.1.2"], changed: ["numpy 2.1.3 -> 2.5.5"] });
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
