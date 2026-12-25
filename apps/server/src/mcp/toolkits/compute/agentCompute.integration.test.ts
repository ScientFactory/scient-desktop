import * as NodeProcess from "node:process";

import { initializeScientProject } from "@scientfactory/project-init";
import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeSessionId,
} from "@t3tools/contracts/scient-compute";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../../config.ts";
import * as OwnedLocalEndpoints from "../../../localEndpoints/OwnedLocalEndpointRegistry.ts";
import * as WorkspaceEntries from "../../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as LocalDuplexProcess from "../../../scient/execution/LocalDuplexProcess.ts";
import * as LocalExecutionProcess from "../../../scient/execution/LocalExecutionProcess.ts";
import * as ComputeSessionService from "../../../scient/compute/ComputeSessionService.ts";
import { makeComputeRpcGateway } from "../../../scient/compute/ComputeRpcGateway.ts";
import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import * as LocalComputeStore from "../../../scient/compute/LocalComputeStore.ts";
import * as PythonComputeRuntime from "../../../scient/compute/PythonComputeRuntime.ts";
import { layerKnownWorkspacesAllowAll } from "../../../scient/workspace/knownWorkspaces.testkit.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import {
  listScientComputeSessions,
  readScientComputeOutput,
  runScientCompute,
  runScientComputeFile,
} from "./handlers.ts";

const TEST_PYTHON = NodeProcess.env.SCIENT_TEST_PYTHON;
const TEST_THRESHOLD_PROJECT = NodeProcess.env.SCIENT_TEST_THRESHOLD_PROJECT;

describe.runIf(Boolean(TEST_PYTHON))("agent compute tools", () => {
  it.live("runs code in the agent's own session and returns text, errors and figures", () =>
    Effect.gen(function* () {
      if (!TEST_PYTHON) return yield* Effect.die("SCIENT_TEST_PYTHON is not set.");
      const fs = yield* FileSystem.FileSystem;
      const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "scient-agent-compute-" });
      const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "scient-agent-state-" });
      yield* Effect.promise(() => initializeScientProject({ root: projectRoot }));
      const config = ServerConfig.layerTest(projectRoot, stateRoot);
      const computeLayer = PythonComputeRuntime.layer.pipe(
        Layer.provide(LocalComputeStore.layer),
        Layer.provide(LocalExecutionProcess.layer),
        Layer.provide(LocalDuplexProcess.layer),
        Layer.provide(OwnedLocalEndpoints.layer),
        Layer.provide(config),
        Layer.provide(NodeServices.layer),
      );
      const workspaceLayer = WorkspaceFileSystem.layer.pipe(
        Layer.provide(layerKnownWorkspacesAllowAll),
        Layer.provide(WorkspacePaths.layer),
        Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
        Layer.provide(config),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const compute = yield* ComputeSessionService.ComputeSessionService;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const gateway = makeComputeRpcGateway({
          workspaceResolver: computeWorkspaceResolverForTest,
          compute,
          workspaceFileSystem,
          serverSettings: {
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              scientificComputing: {
                schemaVersion: 1,
                languages: { python: { executable: TEST_PYTHON } },
              },
            }),
          },
        });
        const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(projectRoot);
        const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(ComputeMcpGateway, {
              ...gateway,
              notebookOutputs: () => Effect.die("not used"),
              runNotebookFresh: () => Effect.die("not used"),
              notebookFreshStatus: () => Effect.die("not used"),
              stopNotebookFresh: () => Effect.die("not used"),
              waitNotebookFresh: () => Effect.die("not used"),
              notebookAlternatives: () => Effect.die("not used"),
              readNotebook: () => Effect.die("not used"),
              readNotebookOutput: () => Effect.die("not used"),
              editNotebook: () => Effect.die("not used"),
              recordNotebookRun: () => Effect.die("not used"),
              flushNotebook: () => Effect.die("not used"),
              getFileRun: () => Effect.die("not used"),
              inspectFileRuntimes: () => Effect.die("not used"),
              resultHandoffChoices: () => Effect.die("not used"),
              exportResultPackage: () => Effect.die("not used"),
              verifyResultPackage: () => Effect.die("not used"),
              resolveResults: () => Effect.die("not used"),
              listResults: () => Effect.die("not used"),
              resultOutputContent: () => Effect.die("not used"),
              resultSetup: () => Effect.die("not used"),
              resultHistory: () => Effect.die("not used"),
              compareResults: () => Effect.die("not used"),
              placeResultFigure: () => Effect.die("not used"),
              rerunResults: () => Effect.die("not used"),
              checkResults: () => Effect.die("not used"),
              placeLatexResult: () => Effect.die("not used"),
              latexResultFiles: () => Effect.die("not used"),
              startFileRun: () => Effect.die("not used"),
              subscribeFileRuns: () => Effect.die("not used"),
              readFile: workspaceFileSystem.readFile,
              searchEntries: () => Effect.succeed({ entries: [], truncated: false }),
              profileDataset: () => Effect.die("not used"),
              previewDataView: () => Effect.die("not used"),
              saveDataView: () => Effect.die("not used"),
              materializeDataView: () => Effect.die("not used"),
              saveSessionFile: () => Effect.die("not used"),
              resultPublication: () => Effect.succeed({ _tag: "unavailable" as const }),
              readOutput: (ref, kind) =>
                Effect.gen(function* () {
                  const resolved =
                    kind === "image"
                      ? yield* compute.resolveOutputImage(ref)
                      : yield* compute.resolveOutputResource(ref);
                  if (resolved === null) return null;
                  return {
                    mediaType: resolved.mediaType,
                    bytes: yield* fs.readFile(resolved.path).pipe(Effect.orDie),
                  };
                }),
            }),
            Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
            Effect.provideService(AgentInvocationContext, {
              environmentId: workspace.binding.environmentId,
              threadId: ThreadId.make("thread-agent-compute"),
              providerSessionId: "provider-session-agent-compute",
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              capabilities: new Set(["compute"] as const),
              issuedAt: 1,
              workspace,
            }),
          );

        const first = yield* provide(runScientCompute({ code: "x = 6 * 7\nprint(x)" }));
        expect(first.run.status).toBe("succeeded");
        expect(first.run.output).toBe("42");
        expect(first.session.owner).toBe("agent (this chat)");

        // Same session: state persists between agent runs.
        const second = yield* provide(runScientCompute({ code: "x + 1" }));
        expect(second.session.session).toBe(first.session.session);
        expect(second.run.output).toBe("43");

        const failed = yield* provide(runScientCompute({ code: "1 / 0" }));
        expect(failed.run.status).toBe("failed");
        expect(failed.run.output).toContain("ZeroDivisionError");

        const figure = yield* provide(
          runScientCompute({
            code: "import matplotlib.pyplot as plt\nplt.plot([1, 3, 2])\nplt.show()",
          }),
        );
        expect(figure.run.figures).toBe(1);
        expect(figure.images?.[0]?.mediaType).toBe("image/png");
        // Shown figures also carry a PDF, so they can be saved as vector graphics.
        const { outputs } = yield* gateway.listOutputs({
          cwd: projectRoot,
          sessionId: ComputeSessionId.make(figure.session.session),
          executionId: ComputeExecutionId.make(figure.run.run),
        });
        expect(
          outputs.flatMap((output) =>
            "bundle" in output ? output.bundle.representations.map((entry) => entry.mediaType) : [],
          ),
        ).toContain("application/pdf");

        const progress = yield* provide(
          runScientCompute({
            code: "import sys, time\nfor i in range(3):\n    sys.stdout.write(f'\\r{i}')\n    time.sleep(0.4)\nprint('\\ndone')",
            waitSeconds: 0,
          }),
        );
        expect(progress.run.status).not.toBe("succeeded");
        const finished = yield* provide(
          readScientComputeOutput({ session: progress.session.session, waitSeconds: 30 }),
        );
        expect(finished.run.status).toBe("succeeded");
        expect(finished.run.output).toBe("2\ndone");

        const { sessions } = yield* provide(listScientComputeSessions());
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.recentRuns.at(-1)?.source).toBe("agent (this chat): code");

        const fixture = TEST_THRESHOLD_PROJECT;
        const path = fixture ? "threshold.py" : "saved.py";
        if (fixture) {
          yield* fs.copyFile(`${fixture}/threshold.py`, `${projectRoot}/threshold.py`);
          yield* fs.copy(`${fixture}/data`, `${projectRoot}/data`);
        } else {
          yield* fs.writeFileString(
            `${projectRoot}/saved.py`,
            "from pathlib import Path\nPath('metrics.json').write_text('42')\nprint(42)\n",
          );
        }
        const file = yield* provide(runScientComputeFile({ path }));
        expect(file.run.status).toBe("succeeded");
        expect(file.run.output).toContain(fixture ? "'recall': 0.8" : "42");
        // The runtime names only figure and table writes itself; the project watch reports others
        // as changed files.
        const touched = [...file.wrote, ...("changed" in file ? (file.changed ?? []) : [])];
        expect(touched).toContain(fixture ? "results/metrics.json" : "metrics.json");
        if (fixture) expect(touched).toContain("results/confusion.csv");
        // A saved script runs from a clean start, not in the chat's session.
        const clean = "session" in file ? file.session.session : "";
        expect(clean).not.toBe("");
        expect(clean).not.toBe(first.session.session);
        const retrieved = yield* provide(
          readScientComputeOutput({
            session: clean,
            run: file.run.run,
          }),
        );
        expect("wrote" in retrieved && retrieved.wrote).toEqual(file.wrote);
        const history = yield* gateway.listAllExecutions({
          cwd: projectRoot,
          sessionId: ComputeSessionId.make(clean),
        });
        expect(history.at(-1)?.request).toMatchObject({
          source: { _tag: "document", origin: "file", path, bufferState: "saved" },
          actor: { _tag: "agent", threadId: "thread-agent-compute" },
        });
        expect(history.at(-1)?.request.source).toHaveProperty("revision", expect.any(String));
        yield* fs.writeFileString(`${projectRoot}/leans.py`, "print(x)\n");
        const leansClean = yield* provide(runScientComputeFile({ path: "leans.py" }));
        expect(leansClean.run.status).toBe("failed");
        expect(leansClean.run.output).toContain("NameError");
        const leansInSession = yield* provide(
          runScientComputeFile({ path: "leans.py", session: first.session.session }),
        );
        expect(leansInSession.run.status).toBe("succeeded");
        expect(leansInSession.run.output).toBe("42");
        const researcher = yield* gateway.startSession({
          cwd: projectRoot,
          sessionId: ComputeSessionId.make("researcher-session"),
          languageId: ComputeLanguageId.make("python"),
          executable: null,
          owner: { _tag: "file", path },
        });
        const other = yield* provide(runScientComputeFile({ path, session: researcher.sessionId }));
        expect(other.run.status).toBe("succeeded");
        const page = yield* gateway.runHistory({ cwd: projectRoot, path, limit: 1 });
        expect(page.runs.map(({ execution }) => execution.request.executionId)).toEqual([
          other.run.run,
        ]);
        expect(page.next).not.toBeNull();
        if (page.next === null) return yield* Effect.die("No run history cursor.");
        const older = yield* gateway.runHistory({
          cwd: projectRoot,
          filter: path.toUpperCase(),
          limit: 1,
          before: page.next,
        });
        expect(older.runs.map(({ execution }) => execution.request.executionId)).toEqual([
          file.run.run,
        ]);
        expect(older.next).toBeNull();
        const copy = "marker = 17\nprint(marker * 3)\n";
        yield* fs.writeFileString(`${projectRoot}/copy.py`, copy);
        const pasted = yield* provide(runScientCompute({ code: copy }));
        expect(pasted.run.source).toBe("agent (this chat): file of copy.py");
        const pastedHistory = yield* gateway.runHistory({
          cwd: projectRoot,
          filter: "copy.py",
          limit: 1,
        });
        expect(pastedHistory.runs[0]?.execution.request.source).toMatchObject({
          origin: "file",
          path: "copy.py",
          bufferState: "saved",
          revision: expect.any(String),
        });
        yield* fs.writeFileString(`${projectRoot}/duplicate.py`, copy);
        const ambiguous = yield* provide(runScientCompute({ code: copy }));
        expect(ambiguous.run.source).toBe("agent (this chat): code");
        const configuredPath = fixture ? path : "parameterized.py";
        if (!fixture) {
          yield* fs.writeFileString(`${projectRoot}/input.txt`, "fixture\n");
          yield* fs.writeFileString(
            `${projectRoot}/parameterized.py`,
            "import json, os\nprint(json.loads(os.environ['SCIENT_PARAMETERS'])['threshold'])\n",
          );
        }
        const setup = {
          parameters: { threshold: "0.7", label: '"control"', flags: "[true,null]", legacy: "0.7" },
          inputs: [fixture ? "data/predictions.csv" : "input.txt"],
        };
        const configured = yield* provide(
          runScientComputeFile({
            path: configuredPath,
            parameters: { threshold: 0.7, label: "control", flags: [true, null], legacy: "0.7" },
            inputs: setup.inputs,
          }),
        );
        expect(configured.run).toMatchObject({ ...setup, status: "succeeded" });
        expect(configured.run.output).toContain(fixture ? "'precision': 0.75" : "0.7");
        if (fixture) expect(configured.wrote).toContain("results/metrics.json");
        const configuredHistory = yield* gateway.runHistory({
          cwd: projectRoot,
          filter: configuredPath,
          limit: 1,
        });
        expect(configuredHistory.runs[0]?.execution.request).toMatchObject(setup);
        expect(configuredHistory.runs[0]?.session).toMatchObject({ lifetime: "fresh" });
        expect(
          (yield* provide(
            runScientCompute({ code: "import os; print(os.getenv('SCIENT_PARAMETERS'))" }),
          )).run.output,
        ).toContain("None");
      }).pipe(Effect.provide(Layer.mergeAll(computeLayer, workspaceLayer)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
