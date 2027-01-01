// oxlint-disable effecttsgo/node-builtin-import -- gated native qualification of owned process trees.
import * as NodeProcess from "node:process";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { DuplexProcessHandle } from "@scientfactory/execution";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeProjectId,
  ComputeSessionId,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  type ComputeSessionRecord,
} from "@scientfactory/compute";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";

import * as ServerConfig from "../../config.ts";
import * as OwnedLocalEndpoints from "../../localEndpoints/OwnedLocalEndpointRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as LocalAnalysisStore from "../analysis/LocalAnalysisStore.ts";
import * as LocalDuplexProcess from "../execution/LocalDuplexProcess.ts";
import * as LocalExecutionProcess from "../execution/LocalExecutionProcess.ts";
import * as LocalComputeStore from "./LocalComputeStore.ts";
import * as ScientificRuntimePreferences from "./ScientificRuntimePreferences.ts";
import { ComputeSessionService, layerWithRuntimeBindings } from "./ComputeSessionService.ts";
import { pythonRuntimeBinding } from "./PythonComputeRuntime.ts";
import { matlabRuntimeBinding } from "./MatlabComputeRuntime.ts";

// Local only: no CI runner has Python and a licensed MATLAB together. Before changing how Compute
// sessions share or end processes, run from apps/server with both set (the Python needs
// jupyter_client and ipykernel): SCIENT_TEST_PYTHON=<python> SCIENT_TEST_MATLAB=<matlab>
// vp test run src/scient/compute/ConcurrentCompute.integration.test.ts
const PYTHON = NodeProcess.env.SCIENT_TEST_PYTHON;
const MATLAB = NodeProcess.env.SCIENT_TEST_MATLAB;
const QUALIFICATION_REPORT_PATH = NodeProcess.env.SCIENT_COMPUTE_QUALIFICATION_REPORT;
const PROJECT = ComputeProjectId.make("native-concurrent-compute");
const encodeQualificationMeasurement = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const afterSessionReceipt = Effect.fn("ConcurrentCompute.afterSessionReceipt")(function* <A, E, R>(
  service: ComputeSessionService["Service"],
  read: Effect.Effect<A | null, E, R>,
) {
  const changes = yield* service.subscribeSessions({ projectId: PROJECT });
  const value = yield* changes.pipe(
    Stream.mapEffect(() => read),
    Stream.filter((value) => value !== null),
    Stream.runHead,
  );
  if (Option.isNone(value)) return yield* Effect.die("Compute receipt stream ended.");
  return value.value;
}, Effect.scoped);

const awaitRuntimeEntry = (file: string) =>
  Effect.callback<void>((resume) => {
    const inspect = () => {
      try {
        if (NodeFS.readFileSync(file, "utf8") === "running") finish(Effect.void);
      } catch (cause) {
        if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT"))
          finish(Effect.die(cause));
      }
    };
    const watcher = NodeFS.watch(NodePath.dirname(file), (_event, name) => {
      if (name === NodePath.basename(file)) inspect();
    });
    const finish = (effect: Effect.Effect<void>) => {
      watcher.close();
      resume(effect);
    };
    watcher.on("error", (cause) => finish(Effect.die(cause)));
    inspect();
    return Effect.sync(() => watcher.close());
  });

/** Measurements only: inspect descendants of this test's exact bridge PIDs. */
function ownedProcesses(roots: ReadonlyArray<number>) {
  if (NodeProcess.platform === "win32") return [];
  const rows = NodeChildProcess.execFileSync("ps", ["-axo", "pid=,ppid=,rss="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, rss] = line.trim().split(/\s+/u).map(Number);
      return { pid: pid!, parent: parent!, rss: rss! };
    });
  const ids = new Set(roots);
  for (;;) {
    const previous = ids.size;
    for (const row of rows) if (ids.has(row.parent)) ids.add(row.pid);
    if (ids.size === previous) break;
  }
  return rows.filter((row) => ids.has(row.pid));
}

describe.runIf(Boolean(PYTHON && MATLAB))("native independent Compute contexts", () => {
  it.live(
    "runs two Python and two MATLAB namespaces concurrently and closes only their owned processes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-compute-parallel-project-",
        });
        const state = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-compute-parallel-state-",
        });
        const sessions: ComputeSessionRecord[] = [];
        let ownedPids: number[] = [];
        const exits = new Map<number, DuplexProcessHandle["exitCode"]>();
        const observedDuplex = Layer.effect(
          LocalDuplexProcess.DuplexProcess,
          Effect.gen(function* () {
            const delegate = yield* LocalDuplexProcess.DuplexProcess;
            return LocalDuplexProcess.DuplexProcess.of({
              start: (request) =>
                delegate.start(request).pipe(
                  Effect.tap((handle) =>
                    Effect.sync(() => {
                      exits.set(handle.pid, handle.exitCode);
                    }),
                  ),
                ),
            });
          }),
        ).pipe(Layer.provide(LocalDuplexProcess.layer));
        const layer = layerWithRuntimeBindings(
          Effect.all([pythonRuntimeBinding, matlabRuntimeBinding]),
        ).pipe(
          Layer.provide(
            ScientificRuntimePreferences.layer.pipe(
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(LocalAnalysisStore.layer),
            ),
          ),
          Layer.provide(LocalComputeStore.layer),
          Layer.provide(LocalExecutionProcess.layer),
          Layer.provide(observedDuplex),
          Layer.provide(OwnedLocalEndpoints.layer),
          Layer.provide(ServerConfig.layerTest(cwd, state)),
          Layer.provide(NodeServices.layer),
        );
        yield* Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const plan = [
            { id: "python-a", language: "python", executable: PYTHON! },
            { id: "python-b", language: "python", executable: PYTHON! },
            { id: "matlab-a", language: "matlab", executable: MATLAB! },
            { id: "matlab-b", language: "matlab", executable: MATLAB! },
          ];
          const startedAt = yield* Clock.currentTimeMillis;
          sessions.push(
            ...(yield* Effect.forEach(
              plan,
              (entry) =>
                service.startSession({
                  projectId: PROJECT,
                  sessionId: ComputeSessionId.make(entry.id),
                  languageId: ComputeLanguageId.make(entry.language),
                  label: entry.id,
                  workingDirectory: cwd,
                  configuredExecutable: entry.executable,
                }),
              { concurrency: 2 },
            )),
          );
          expect(
            new Set(sessions.map((session) => session.identity?.transportProcessId)).size,
          ).toBe(4);
          const roots = sessions.flatMap((session) =>
            session.identity?.transportProcessId == null
              ? []
              : [session.identity.transportProcessId],
          );
          const processes = ownedProcesses(roots);
          ownedPids = processes.map((row) => row.pid);
          const measurement = {
            sessions: sessions.length,
            startupMs: (yield* Clock.currentTimeMillis) - startedAt,
            ownedProcessCount: processes.length,
            totalRssMiB: Math.round(processes.reduce((sum, row) => sum + row.rss, 0) / 1024),
            sessionRssMiB: sessions.map((session) => ({
              languageId: session.languageId,
              rssMiB: Math.round(
                ownedProcesses(
                  session.identity?.transportProcessId == null
                    ? []
                    : [session.identity.transportProcessId],
                ).reduce((sum, row) => sum + row.rss, 0) / 1024,
              ),
            })),
          };
          yield* Effect.logInfo("Native Compute baseline", measurement);
          if (QUALIFICATION_REPORT_PATH)
            yield* fs.writeFileString(
              QUALIFICATION_REPORT_PATH,
              yield* encodeQualificationMeasurement(measurement),
            );
          const submit = (session: ComputeSessionRecord, suffix: string, code: string) =>
            service.submitExecution({
              projectId: PROJECT,
              sessionId: session.sessionId,
              expectedGeneration: session.generation,
              executionId: ComputeExecutionId.make(`${session.sessionId}-${suffix}`),
              code,
              source: { _tag: "console" },
            });
          const finished = (session: ComputeSessionRecord, suffix: string) =>
            afterSessionReceipt(
              service,
              service.listExecutions({ projectId: PROJECT, sessionId: session.sessionId }).pipe(
                Effect.map((rows) => {
                  const row = rows.find(
                    (candidate) =>
                      candidate.request.executionId === `${session.sessionId}-${suffix}`,
                  );
                  return row?.result && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(row.result.status)
                    ? row
                    : null;
                }),
              ),
            );
          yield* Effect.forEach(
            sessions,
            (session, index) =>
              submit(
                session,
                "hold",
                session.languageId === "python"
                  ? `import time\nfrom pathlib import Path\nunique_value = ${index}\nPath('started-${index}').write_text('running')\ntime.sleep(120)`
                  : `unique_value = ${index}; fid = fopen('started-${index}', 'w'); fprintf(fid, 'running'); fclose(fid); pause(120);`,
              ),
            { concurrency: "unbounded" },
          );
          yield* afterSessionReceipt(
            service,
            service
              .listSessions({ projectId: PROJECT })
              .pipe(
                Effect.map((rows) =>
                  rows.filter((row) => row.activity === "busy").length === 4 ? true : null,
                ),
              ),
          );
          // "running" is admission; MATLAB Engine may buffer stdout until completion.
          // A test-owned file proves that each runtime entered its long-running code.
          for (let index = 0; index < sessions.length; index += 1)
            yield* awaitRuntimeEntry(`${cwd}/started-${index}`);
          // Pending code belongs to each namespace. Stop A must not run its queue or stop B.
          yield* Effect.forEach(
            sessions,
            (session, index) =>
              submit(
                session,
                "queued",
                session.languageId === "python"
                  ? `assert unique_value == ${index}\nprint('ISOLATED')`
                  : `assert(unique_value == ${index}); disp('ISOLATED');`,
              ),
            { concurrency: "unbounded" },
          );
          expect(
            (yield* service.listSessions({ projectId: PROJECT })).filter(
              (session) => session.activity === "busy",
            ),
          ).toHaveLength(4);
          for (const index of [0, 2]) {
            const session = sessions[index]!;
            expect(
              (yield* service.stopSession({
                projectId: PROJECT,
                sessionId: session.sessionId,
                expectedGeneration: session.generation,
              })).status,
            ).toBe("stopped");
            expect((yield* finished(session, "hold")).result?.status).toBe("cancelled");
            expect((yield* finished(session, "queued")).result?.status).toBe("cancelled");
          }
          for (const index of [1, 3]) {
            const session = sessions[index]!;
            expect(
              (yield* service.getSession({ projectId: PROJECT, sessionId: session.sessionId }))
                ?.status,
            ).toBe("ready");
            yield* service.interruptSession({
              projectId: PROJECT,
              sessionId: session.sessionId,
              expectedGeneration: session.generation,
            });
            expect((yield* finished(session, "hold")).result?.status).toBe("cancelled");
            expect((yield* finished(session, "queued")).result?.status, session.sessionId).toBe(
              "succeeded",
            );
            const outputs = yield* service.listOutputs({
              projectId: PROJECT,
              sessionId: session.sessionId,
              executionId: ComputeExecutionId.make(`${session.sessionId}-queued`),
            });
            expect(
              outputs.outputs.some(
                (output) => output._tag === "stream" && output.text.includes("ISOLATED"),
              ),
            ).toBe(true);
          }
        }).pipe(
          Effect.provide(layer),
          Effect.scoped,
          Effect.ensuring(
            Effect.suspend(() =>
              Effect.all([...exits.values()], { concurrency: "unbounded" }),
            ).pipe(
              Effect.orDie,
              Effect.andThen(
                // Always check cleanup, even when a native behavior assertion fails.
                // The service scope has closed; never kill arbitrary processes to make this pass.
                Effect.sync(() =>
                  expect(
                    ownedPids.every((pid) => {
                      try {
                        NodeProcess.kill(pid, 0);
                        return false;
                      } catch {
                        return true;
                      }
                    }),
                  ).toBe(true),
                ),
              ),
            ),
          ),
        );
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, Logger.layer([Logger.consolePretty()]))),
        Effect.scoped,
      ),
  );
});
