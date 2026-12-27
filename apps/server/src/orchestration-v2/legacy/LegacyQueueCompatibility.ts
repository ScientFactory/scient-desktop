import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScientThreadQueueOperationError } from "@t3tools/contracts/environmentHttp";
import type {
  ScientThreadQueueListRequest,
  ScientThreadQueueControlRequest,
  ScientThreadQueueSnapshot,
} from "@t3tools/contracts/scientThreadQueue";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../../config.ts";
import { listScientThreadQueue } from "../../scient/threadQueue/Store.ts";
import { readQueue } from "./LegacyQueueLedger.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import { ThreadManagementService } from "../ThreadManagementService.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

type Request =
  | { readonly method: "list"; readonly payload: ScientThreadQueueListRequest }
  | { readonly method: "control"; readonly payload: ScientThreadQueueControlRequest };

type Dependencies =
  | OrchestratorV2
  | ThreadManagementService
  | EventSinkV2
  | SqlClient.SqlClient
  | ServerConfig;

/** Old queue transports read native runs. SQL documents are admission staging only. */
export const makeLegacyQueueCompatibility = Effect.gen(function* () {
  const services = yield* Effect.context<Dependencies>();
  const orchestrator = yield* OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const sink = yield* EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  // An edit changes a run's model and its message together, so both come from one snapshot.
  const readQueuedRuns = Effect.fn("LegacyQueueCompatibility.readQueuedRuns")(
    function* (threadId: ThreadId) {
      const records = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued"],
      });
      const runs = records.runs.filter((run) => run.status === "queued");
      const legacyRuns = runs.filter((run) => run.legacyQueue !== undefined);
      const messages = yield* orchestrator.getMessagesById(
        threadId,
        legacyRuns.map((run) => run.userMessageId),
      );
      return { runs, legacyRuns, messages };
    },
    (effect) => sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly),
  );
  const execute = Effect.fn("LegacyQueueCompatibility.execute")(function* (request: Request) {
    const { threadId } = request.payload;
    if (request.method === "list") {
      const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
      if (thread.deletedAt !== null)
        return yield* new ScientThreadQueueOperationError({
          message: "The thread no longer exists.",
        });
      const recoveryError = () =>
        new ScientThreadQueueOperationError({
          message:
            "Saved queued work requires recovery and has been retained. Keep your recovery backup and restart Scient to retry admission. If this persists, request recovery support before sending these messages again.",
        });
      const document = yield* readQueue(threadId).pipe(Effect.mapError(() => recoveryError()));
      if (document.items.length > 0) return yield* recoveryError();
      if (!document.migrated) {
        const config = yield* ServerConfig;
        const legacy = yield* Effect.tryPromise({
          try: () =>
            listScientThreadQueue({
              stateDir: config.stateDir,
              threadId,
            }),
          catch: () => recoveryError(),
        });
        if (legacy.items.length > 0) return yield* recoveryError();
      }
    } else {
      // Keep all run statuses so repeated extract/stash still finds its cancelled run.
      const { thread, runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
      if (thread.deletedAt !== null)
        return yield* new ScientThreadQueueOperationError({
          message: "The thread no longer exists.",
        });
      if (thread.archivedAt !== null)
        return yield* new ScientThreadQueueOperationError({
          message: "Unarchive the thread first.",
        });
      const commandId = CommandId.make(`legacy-queue-api:${yield* randomUuidV4}`);
      const ownedRuns = runs.filter((run) => run.legacyQueue !== undefined);
      const payload = request.payload;
      const action = payload.action;
      if (action === "resume") {
        yield* threads.dispatch({ type: "queue.resume", commandId, threadId });
      } else {
        const run = ownedRuns.find((run) => run.legacyQueue?.queueItemId === payload.queueItemId);
        if (run === undefined)
          return yield* new ScientThreadQueueOperationError({
            message: "The queued message has already started or was removed.",
          });
        if (action === "extract" || action === "stash") {
          const editToken = payload.editToken;
          if (!editToken)
            return yield* new ScientThreadQueueOperationError({
              message: "An edit identity is required.",
            });
          yield* orchestrator.dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make(
              `legacy-extract:${threadId}:${payload.queueItemId}:${editToken}`,
            ),
            threadId,
            runId: run.id,
            ...(payload.expectedUpdatedAt !== undefined
              ? { expectedUpdatedAt: DateTime.makeUnsafe(payload.expectedUpdatedAt) }
              : {}),
          });
        } else if (action === "send") {
          yield* threads.dispatch({
            type: "queued-run.start",
            commandId,
            threadId,
            runId: run.id,
          });
        } else if (action === "steer") {
          const active = runs.find((candidate) =>
            ["starting", "running", "waiting"].includes(candidate.status),
          );
          if (active === undefined)
            return yield* new ScientThreadQueueOperationError({
              message: "There is no active run to steer.",
            });
          yield* threads.dispatch({
            type: "queued-message.promote-to-steer",
            commandId,
            threadId,
            queuedRunId: run.id,
            targetRunId: active.id,
          });
        } else {
          return yield* new ScientThreadQueueOperationError({
            message: "Extract this message into an ordinary draft to edit it.",
          });
        }
      }
    }

    const { runs: queuedRuns, legacyRuns, messages } = yield* readQueuedRuns(threadId);
    const revision = yield* sink.latestSequence({ threadId });
    return {
      threadId,
      revision,
      nativeQueue: true,
      awaitingCompletion: queuedRuns.some((run) => run.queueHeld === true),
      paused: null,
      items: legacyRuns
        .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
        .flatMap((run) => {
          const message = messages.get(run.userMessageId);
          if (message === undefined) return [];
          return [
            {
              ...run.legacyQueue!,
              threadId,
              messageId: message.id,
              text: message.text,
              attachments: message.attachments,
              modelSelection: run.modelSelection,
              ...(message.context === undefined ? {} : { context: message.context }),
              ...(message.composerSnapshot === undefined
                ? {}
                : { composerSnapshot: message.composerSnapshot }),
              ...(message.selectedScientSkillNames === undefined
                ? {}
                : { selectedScientSkillNames: message.selectedScientSkillNames }),
              state: "waiting" as const,
              createdAt: DateTime.formatIso(message.createdAt),
              updatedAt: DateTime.formatIso(message.updatedAt),
            },
          ];
        }),
    } satisfies ScientThreadQueueSnapshot;
  });
  return {
    execute: (request: Request) => execute(request).pipe(Effect.provideContext(services)),
  };
});
