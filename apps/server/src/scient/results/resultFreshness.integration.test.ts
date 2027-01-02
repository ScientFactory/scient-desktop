import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { initializeScientProject } from "@scientfactory/project-init";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import * as OwnedLocalEndpoints from "../../localEndpoints/OwnedLocalEndpointRegistry.ts";
import { freshRunCall } from "../../telemetry/NotebookRunAnalytics.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { makeComputeNotebookOutputs } from "../compute/ComputeNotebookOutputs.ts";
import { makeComputeRpcGateway } from "../compute/ComputeRpcGateway.ts";
import { ComputeSessionService } from "../compute/ComputeSessionService.ts";
import { computeWorkspaceResolverForTest } from "../compute/ComputeWorkspaceTestUtils.ts";
import * as LocalComputeStore from "../compute/LocalComputeStore.ts";
import * as PythonComputeRuntime from "../compute/PythonComputeRuntime.ts";
import * as LocalDuplexProcess from "../execution/LocalDuplexProcess.ts";
import * as LocalExecutionProcess from "../execution/LocalExecutionProcess.ts";
import { makeNotebookRunJobs } from "../notebook/NotebookRunJobs.ts";
import { makeNotebookStore } from "../notebook/NotebookStore.ts";
import { makeNotebookRuns } from "../notebook/notebookRuns.ts";
import { layerKnownWorkspacesAllowAll } from "../workspace/knownWorkspaces.testkit.ts";
import { ComputeResults, layer as resultsLayer } from "./ComputeResults.ts";
import { makeResultOperations } from "./resultOperations.ts";
import { makeResultsReader } from "./resultRevisions.ts";

const python = NodeProcess.env.SCIENT_TEST_PYTHON;

const SCRIPT = `import csv, json, os
from pathlib import Path

import matplotlib.figure  # A library looks around the project folder for itself.

threshold = json.loads(os.environ.get("SCIENT_PARAMETERS", "{}")).get("threshold", 0.5)
if not 0 <= threshold <= 1:
    raise ValueError("threshold must be a number from 0 through 1")
with Path("data/predictions.csv").open(encoding="utf-8", newline="") as file:
    rows = [(float(row["score"]), int(row["label"])) for row in csv.DictReader(file)]
actual = lambda label: [sum(l == label and (s >= threshold) == hit for s, l in rows) for hit in (True, False)]
with Path(os.environ["SCIENT_RESULTS_DIR"], "confusion.csv").open("w", encoding="utf-8", newline="") as file:
    csv.writer(file, lineterminator="\\n").writerows([
        ["actual", "predicted_positive", "predicted_negative"],
        ["positive", *actual(1)],
        ["negative", *actual(0)],
    ])
`;
const notebook = (cells: ReadonlyArray<readonly [id: string, source: string, tags?: string[]]>) =>
  JSON.stringify({
    cells: cells.map(([id, source, tags]) => ({
      id,
      cell_type: "code",
      metadata: tags ? { tags } : {},
      execution_count: null,
      outputs: [],
      source,
    })),
    metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" } },
    nbformat: 4,
    nbformat_minor: 5,
  });

describe.runIf(Boolean(python))("recorded Python result freshness", () => {
  it.live("keeps script and notebook results current across unrelated root changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const instance = yield* fs.makeTempDirectoryScoped({ prefix: "scient-freshness-" });
      const cwd = `${instance}/project`;
      yield* fs.makeDirectory(`${cwd}/data`, { recursive: true });
      yield* fs.writeFileString(
        `${cwd}/data/predictions.csv`,
        "score,label\n0.9,1\n0.6,0\n0.4,1\n0.1,0\n",
      );
      yield* fs.writeFileString(`${cwd}/threshold.py`, SCRIPT);
      yield* fs.writeFileString(`${cwd}/uv.lock`, "version = 1\n");
      yield* Effect.promise(() => initializeScientProject({ root: cwd }));

      const config = ServerConfig.layerTest(cwd, `${instance}/state`);
      const compute = PythonComputeRuntime.layer.pipe(
        Layer.provide(LocalComputeStore.layer),
        Layer.provide(LocalExecutionProcess.layer),
        Layer.provide(LocalDuplexProcess.layer),
        Layer.provide(OwnedLocalEndpoints.layer),
        Layer.provide(config),
        Layer.provide(NodeServices.layer),
      );
      const paths = WorkspacePaths.layer;
      const files = WorkspaceFileSystem.layer.pipe(
        Layer.provide(layerKnownWorkspacesAllowAll),
        Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(paths))),
        Layer.provide(paths),
        Layer.provide(config),
        Layer.provide(NodeServices.layer),
      );
      const layers = Layer.mergeAll(
        compute,
        files,
        paths,
        config,
        resultsLayer.pipe(Layer.provide(compute), Layer.provide(config)),
      );
      yield* Effect.gen(function* () {
        const computeService = yield* ComputeSessionService;
        const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const { computeDir } = yield* ServerConfig.ServerConfig;
        const gateway = makeComputeRpcGateway({
          workspaceResolver: computeWorkspaceResolverForTest,
          compute: computeService,
          workspaceFileSystem: workspace,
          serverSettings: {
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              scientificComputing: {
                schemaVersion: 1,
                languages: { python: { executable: python! } },
              },
            }),
          },
        });
        const notebooks = makeNotebookRuns({
          computeDir,
          jobs: yield* makeNotebookRunJobs,
          workspacePaths: yield* WorkspacePaths.WorkspacePaths,
          gateway,
          notebooks: yield* makeNotebookStore,
          notebookOutputs: makeComputeNotebookOutputs({
            gateway,
            compute: computeService,
            fileSystem: fs,
          }),
        });
        const results = yield* ComputeResults;
        const operations = makeResultOperations({
          gateway,
          results,
          runNotebookFresh: notebooks.run,
          runtimeDescriptors: computeService.runtimeDescriptors,
          workspace,
        });
        const project = yield* gateway.project({ cwd });
        const reader = () => makeResultsReader({ computeDir }, project.projectId, project.root);
        const publish = Effect.fn("FreshnessTest.publish")(function* (
          scriptPath: string,
          expectedInputs: ReadonlyArray<string> = ["data/predictions.csv"],
          expectedDirectories: ReadonlyArray<string> = [],
        ) {
          const result = yield* operations.rerun({
            cwd,
            scriptPath,
            parameters: { threshold: "0.5" },
          });
          if (result._tag !== "published") return yield* Effect.die(result.message);
          const stored = (yield* Effect.promise(() => reader().revisions())).find(
            ({ revision }) => revision === result.summary.revision,
          );
          if (stored === undefined) return yield* Effect.die("Published revision was not stored.");
          // What a run reads back from its own writes is never an input.
          expect(stored.inputs.files.map(({ path }) => path).toSorted()).toEqual(expectedInputs);
          expect(stored.inputs.directories?.map(({ path }) => path) ?? []).toEqual(
            expectedDirectories,
          );
          return stored;
        });

        const script = yield* publish("threshold.py");
        expect(script.inputs.truncated).toBe(false);
        expect(script.inputs.outsideDataPaths).toEqual([]);
        const scriptSummary = yield* Effect.promise(() => reader().summary(script));
        expect(scriptSummary.inputCoverageIncomplete).toBeUndefined();
        expect(scriptSummary.inputs).toEqual(["data/predictions.csv"]);
        const confusion = yield* results.preview(project, script.revision, "confusion.csv");
        expect(confusion).toMatchObject({
          _tag: "table",
          columns: [
            { name: "actual", type: "text" },
            { name: "predicted_positive", type: "integer" },
            { name: "predicted_negative", type: "integer" },
          ],
        });
        yield* fs.writeFileString(`${cwd}/notes.md`, "An unrelated file.\n");
        yield* fs.makeDirectory(`${cwd}/assets/results`, { recursive: true });
        yield* fs.writeFileString(`${cwd}/log.txt`, "");
        yield* fs.writeFileString(
          `${cwd}/scratch.py`,
          SCRIPT +
            '\nPath("scratch.txt").write_text("scratch")\nassert Path("scratch.txt").read_text() == "scratch"\nlog = Path("log.txt")\nlog.write_text(log.read_text() + "run\\n")\n',
        );
        // A file a run read before changing it stays an input, unlike one it made.
        const scratch = yield* publish("scratch.py", ["data/predictions.csv", "log.txt"]);
        yield* fs.writeFileString(
          `${cwd}/threshold.ipynb`,
          notebook([
            ["parameters", "threshold = 0.5", ["parameters"]],
            ["analysis", SCRIPT],
            ["write-own", 'Path("own.txt").write_text("first")'],
            ["read-own", 'assert Path("own.txt").read_text() == "first"'],
            ["read-earlier", 'assert Path("scratch.txt").read_text() == "scratch"'],
            ["replace-earlier", 'Path("scratch.txt").write_text("updated after reading")'],
            ["read-again", 'assert Path("scratch.txt").read_text() == "updated after reading"'],
          ]),
        );
        const notebookRun = yield* publish("threshold.ipynb", [
          "data/predictions.csv",
          "scratch.txt",
        ]);
        expect(yield* fs.readFileString(`${cwd}/scratch.txt`)).toBe("updated after reading");
        yield* fs.writeFileString(
          `${cwd}/list-project.py`,
          SCRIPT + '\nassert "threshold.py" in os.listdir(".")\n',
        );
        const listed = yield* publish("list-project.py", ["data/predictions.csv"], ["."]);
        expect((yield* Effect.promise(() => reader().summary(listed))).causes).toEqual([]);
        yield* fs.writeFileString(`${cwd}/another.txt`, "Still unrelated.\n");
        expect((yield* Effect.promise(() => reader().summary(listed))).causes).toEqual([
          { kind: "input-changed", path: "." },
        ]);
        const legacy = {
          ...listed,
          inputs: { ...listed.inputs, directoryListingVersion: 2 as const },
        };
        const legacySummary = yield* Effect.promise(() => reader().summary(legacy));
        expect(legacySummary.causes).toEqual([]);
        expect(legacySummary.observedDirectories).toEqual([]);
        const causes = (revision: typeof script) =>
          Effect.promise(async () => (await reader().summary(revision)).causes);
        const changedByScript = { kind: "input-changed-during-run", path: "log.txt" };
        const changedByNotebook = { kind: "input-changed-during-run", path: "scratch.txt" };
        expect(yield* causes(script)).toEqual([]);
        expect(yield* causes(scratch)).toEqual([changedByScript]);
        expect(yield* causes(notebookRun)).toEqual([changedByNotebook]);
        yield* fs.remove(`${cwd}/uv.lock`);
        const lockfile = { kind: "lockfile-changed", path: "uv.lock" };
        expect(yield* causes(script)).toEqual([lockfile]);
        expect(yield* causes(scratch)).toEqual([changedByScript, lockfile]);
        expect(yield* causes(notebookRun)).toEqual([changedByNotebook, lockfile]);
        yield* fs.writeFileString(`${cwd}/data/predictions.csv`, "score,label\n0.9,1\n");
        expect(yield* causes(script)).toEqual([
          { kind: "input-changed", path: "data/predictions.csv" },
          lockfile,
        ]);
        const failed = yield* operations.rerun({
          cwd,
          scriptPath: "threshold.py",
          parameters: { threshold: "1.1" },
        });
        expect(failed._tag).toBe("failed");
        expect(freshRunCall(failed)).toEqual({ runStatus: "failed" });
        const failure = yield* Effect.promise(() => reader().lastAttempt("threshold.py"));
        if (failure === null) return yield* Effect.die("The failed attempt was not stored.");
        const output = yield* operations.attemptOutput({
          cwd,
          scriptPath: "threshold.py",
          finishedAt: failure.finishedAt,
        });
        expect(output.parameters).toEqual([
          { name: "threshold", value: "1.1", source: "override" },
        ]);
        expect(output.output.outputs).toContainEqual(
          expect.objectContaining({
            _tag: "diagnostic",
            diagnostic: expect.objectContaining({ errorName: "ValueError" }),
          }),
        );
      }).pipe(Effect.provide(layers));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
