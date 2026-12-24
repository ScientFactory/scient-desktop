// oxlint-disable effecttsgo/node-builtin-import -- real uv and Python in a temporary project.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as LocalExecutionProcess from "../execution/LocalExecutionProcess.ts";
import { sanitizeComputeEnvironment } from "./ComputeEnvironmentPolicy.ts";
import { makePythonLibraries } from "./PythonLibraries.ts";

/**
 * Adds packages with real uv (`SCIENT_TEST_UV`) for a real Python (`SCIENT_TEST_PYTHON`), which it
 * never writes to: one project gets a venv of its own, another has none. Downloads from the index.
 */
const UV = NodeProcess.env.SCIENT_TEST_UV;
const PYTHON = NodeProcess.env.SCIENT_TEST_PYTHON;

const venvPython = (venv: string) =>
  NodeProcess.platform === "win32"
    ? NodePath.join(venv, "Scripts", "python.exe")
    : NodePath.join(venv, "bin", "python");

describe.runIf(UV !== undefined && PYTHON !== undefined)("adding Python packages for real", () => {
  it.effect(
    "installs into a project's own venv and records it, and beside any other Python",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-libraries-"));
        const computeDir = NodePath.join(root, "compute");
        const project = NodePath.join(root, "study");
        const bare = NodePath.join(root, "bare");
        try {
          NodeFS.mkdirSync(project, { recursive: true });
          NodeFS.mkdirSync(computeDir);
          NodeFS.mkdirSync(bare, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(project, "requirements.txt"), "numpy\n");
          const venv = NodeChildProcess.spawnSync(
            UV!,
            ["venv", "--python", PYTHON!, "--no-config", NodePath.join(project, ".venv")],
            { encoding: "utf8", env: { ...NodeProcess.env, UV_PYTHON_DOWNLOADS: "never" } },
          );
          expect(venv.status, venv.stderr).toBe(0);
          const processes = yield* LocalExecutionProcess.ExecutionProcess;
          const { environment } = sanitizeComputeEnvironment(
            Object.fromEntries(
              Object.entries(NodeProcess.env).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
              ),
            ),
          );
          const libraries = makePythonLibraries({
            computeDir,
            processes,
            environment,
            uv: async () => UV!,
          });

          const inProject = yield* libraries.add({
            executable: venvPython(NodePath.join(project, ".venv")),
            projectRoot: project,
            distribution: "six",
            into: "auto",
          });
          expect(inProject).toMatchObject({
            into: "environment",
            recorded: "requirements.txt",
            installed: [expect.stringMatching(/^six==/u)],
          });
          expect(NodeFS.readFileSync(NodePath.join(project, "requirements.txt"), "utf8")).toMatch(
            /^numpy\nsix>=\d/u,
          );

          // The venv is still the project's, but an explicit choice leaves it as it is.
          const kept = yield* libraries.add({
            executable: venvPython(NodePath.join(project, ".venv")),
            projectRoot: project,
            distribution: "idna",
            into: "scient",
          });
          expect(kept).toMatchObject({ into: "scient", recorded: null });

          // The host may already include tzdata. The new venv belongs to the other project
          // and lacks tzdata, so this exercises a real addition beside a shared interpreter.
          const beside = yield* libraries.add({
            executable: venvPython(NodePath.join(project, ".venv")),
            projectRoot: bare,
            distribution: "tzdata",
            into: "auto",
          });
          expect(beside).toMatchObject({
            into: "scient",
            recorded: null,
            installed: [expect.stringMatching(/^tzdata==/u)],
          });
          expect(beside.note).toContain("Nothing in the project records it");
          const refused = yield* Effect.flip(
            libraries.add({
              executable: PYTHON!,
              projectRoot: bare,
              distribution: "tzdata",
              into: "environment",
            }),
          );
          expect(refused.message).toContain("Scient installs only into a virtual environment");
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(LocalExecutionProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
    5 * 60_000,
  );

  /** A project with its own venv holding `installed`, and the libraries service for it. */
  const project = Effect.fn("project")(function* (root: string, installed: ReadonlyArray<string>) {
    const folder = NodePath.join(root, "study");
    NodeFS.mkdirSync(folder, { recursive: true });
    const computeDir = NodePath.join(root, "compute");
    NodeFS.mkdirSync(computeDir);
    const environment = Object.fromEntries(
      Object.entries(NodeProcess.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    const uv = (...args: ReadonlyArray<string>) => {
      const ran = NodeChildProcess.spawnSync(UV!, args, {
        cwd: folder,
        encoding: "utf8",
        env: { ...environment, UV_PYTHON_DOWNLOADS: "never" },
      });
      expect(ran.status, ran.stderr).toBe(0);
      return ran.stdout;
    };
    const venv = NodePath.join(folder, ".venv");
    const python = venvPython(venv);
    uv("venv", "--python", PYTHON!, "--no-config", venv);
    if (installed.length > 0) uv("pip", "install", "--python", python, ...installed);
    const processes = yield* LocalExecutionProcess.ExecutionProcess;
    const libraries = makePythonLibraries({
      computeDir,
      processes,
      environment: sanitizeComputeEnvironment(environment).environment,
      uv: async () => UV!,
    });
    return {
      uv,
      python,
      file: (name: string) => NodePath.join(folder, name),
      versions: () => uv("pip", "freeze", "--python", python).trim().split(/\r?\n/u),
      add: (distribution: string) =>
        libraries.add({ executable: python, projectRoot: folder, distribution, into: "auto" }),
    };
  });
  const inTemporaryRoot = <A, E, R>(use: (root: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-libraries-"))),
      use,
      (root) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
    ).pipe(
      Effect.scoped,
      Effect.provide(LocalExecutionProcess.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    );

  it.effect(
    "keeps what the project pins and has, and files it must not append to",
    () =>
      inTemporaryRoot((root) =>
        Effect.gen(function* () {
          const study = yield* project(root, ["six==1.16.0"]);
          const requirements = study.file("requirements.txt");

          // python-dateutil needs six, which stays; idna is listed at an older version.
          NodeFS.writeFileSync(requirements, "six\r\nidna==3.6\r\n");
          yield* study.add("python-dateutil");
          expect(study.versions()).toContain("six==1.16.0");
          expect(NodeFS.readFileSync(requirements, "utf8")).toMatch(
            /^six\r\nidna==3\.6\r\npython-dateutil>=[\d.]+\r\n$/u,
          );
          const listed = yield* study.add("idna");
          expect(listed.installed).toEqual(["idna==3.6"]);
          expect(listed.note).toContain("requirements.txt already lists it");

          // Asking for what conflicts changes neither the environment nor the file.
          const before = study.versions();
          const pinned = "idna==3.6\nsix==1.17.0\n";
          NodeFS.writeFileSync(requirements, pinned);
          const refused = yield* Effect.flip(study.add("six"));
          expect(refused.message).toContain("conflict with what this project pins");
          expect(study.versions()).toEqual(before);
          expect(NodeFS.readFileSync(requirements, "utf8")).toBe(pinned);

          // PowerShell's redirect writes UTF-16: installed, but the file is left byte for byte.
          const utf16 = Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from("tomli==2.0.1\r\n", "utf16le"),
          ]);
          NodeFS.writeFileSync(requirements, utf16);
          const left = yield* study.add("iniconfig");
          expect(left).toMatchObject({ recorded: null });
          expect(left.note).toContain("left requirements.txt alone because it is not UTF-8");
          expect(NodeFS.readFileSync(requirements).equals(utf16)).toBe(true);
          expect((yield* study.add("tomli")).installed).toEqual(["tomli==2.0.1"]);
        }),
      ),
    5 * 60_000,
  );

  it.effect(
    "records an add in a uv project, and refuses one that would replace a package",
    () =>
      inTemporaryRoot((root) =>
        Effect.gen(function* () {
          const study = yield* project(root, []);
          NodeFS.writeFileSync(
            study.file("pyproject.toml"),
            '[project]\nname = "study"\nversion = "0.1.0"\nrequires-python = ">=3.10"\ndependencies = ["six==1.16.0"]\n',
          );
          study.uv("sync", "--python", study.python);
          study.uv("pip", "install", "--python", study.python, "iniconfig==2.0.0");
          const added = yield* study.add("tomli");
          expect(added).toMatchObject({
            into: "environment",
            recorded: "pyproject.toml and uv.lock",
            installed: [expect.stringMatching(/^tomli==/u)],
          });
          expect(NodeFS.readFileSync(study.file("pyproject.toml"), "utf8")).toContain('"tomli>=');
          // What the lock does not know stays.
          expect(study.versions()).toContain("iniconfig==2.0.0");

          const manifests = () =>
            ["pyproject.toml", "uv.lock"].map((name) =>
              NodeFS.readFileSync(study.file(name), "utf8"),
            );
          const before = { manifests: manifests(), versions: study.versions() };
          // The lock would take a newer iniconfig than the one installed by hand.
          const replaced = yield* Effect.flip(study.add("iniconfig"));
          expect(replaced.message).toMatch(/nothing was changed: iniconfig 2\.0\.0 would become/u);
          expect({ manifests: manifests(), versions: study.versions() }).toEqual(before);

          study.uv("pip", "install", "--python", study.python, "six==1.17.0");
          const drifted = yield* Effect.flip(study.add("idna"));
          expect(drifted.message).toContain("six 1.17.0 would become 1.16.0");
          expect(study.versions()).toContain("six==1.17.0");
          expect(manifests()).toEqual(before.manifests);
        }),
      ),
    5 * 60_000,
  );
});
