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

          const beside = yield* libraries.add({
            executable: PYTHON!,
            projectRoot: bare,
            distribution: "tzdata",
            into: "auto",
          });
          expect(beside).toMatchObject({ into: "scient", recorded: null });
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
});
