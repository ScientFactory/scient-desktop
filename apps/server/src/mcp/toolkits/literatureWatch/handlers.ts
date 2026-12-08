import {
  LiteratureWatchPublishError,
  literatureWatchOfScheduledTask,
  literatureWatchRecentTriage,
  literatureWatchUnreadCount,
  type LiteratureWatchHeader,
} from "@scientfactory/scient-sources";
import {
  listLiteratureWatches,
  LiteratureWatchBriefingNotFoundError,
  LiteratureWatchNotFoundError,
  readLiteratureWatchBriefing,
  readLiteratureWatchHeader,
  readLiteratureWatchRun,
  readRecentLiteratureWatchBriefings,
} from "@scientfactory/scient-sources/literature-watch-store";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import {
  LiteratureWatchRunError,
  literatureWatchAbstracts,
  literatureWatchSettingsVersion,
  literatureWatchTitles,
  publishLiteratureWatch,
  startLiteratureWatchRun,
} from "../../../scient/sources/literatureWatch/LiteratureWatchOperations.ts";
import {
  changeLibraryLiteratureWatch,
  createLibraryLiteratureWatch,
  LiteratureWatchOperationError,
  probeLibraryLiteratureWatch,
  updateLibraryLiteratureWatch,
} from "../../../scient/sources/literatureWatch/LiteratureWatchRoutes.ts";
import { requestMetadata } from "../../../scient/sources/metadataHttp.ts";
import { keyedBatchLookup, readResearchKeys } from "../../../scient/sources/researchKeys.ts";
import { SourceIdentifierBatchLookup } from "../../../scient/sources/SourceIdentifierAdd.ts";
import { resolveWholeLibrary } from "../sources/handlers.ts";
import { ScientSourcesToolError } from "../sources/tools.ts";
import {
  ScientLiteratureWatchToolkit,
  type ScientWatchesInput,
  type WatchManageInput,
} from "./tools.ts";

const fail = (code: ScientSourcesToolError["code"], message: string) =>
  new ScientSourcesToolError({ code, message });
const isWatchOperationError = Schema.is(LiteratureWatchOperationError);

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof LiteratureWatchNotFoundError ||
      error instanceof LiteratureWatchBriefingNotFoundError
        ? fail("not-found", error.message)
        : error instanceof LiteratureWatchPublishError ||
            error instanceof LiteratureWatchRunError ||
            (error instanceof Error && error.message.startsWith("That run"))
          ? fail("operation-failed", error.message)
          : fail("operation-failed", "The literature watch operation could not be completed."),
  });

function summarize(watch: LiteratureWatchHeader) {
  const last = watch.briefingIndex[0];
  return {
    watchId: watch.watchId,
    title: watch.title,
    everyDays: watch.everyDays,
    paused: watch.paused === true,
    ...(last ? { lastBriefingAt: last.publishedAt } : {}),
    briefings: watch.briefingIndex.length,
    unread: literatureWatchUnreadCount(watch.briefingIndex),
  };
}

const readWatches = Effect.fn("LiteratureWatchToolkit.read")(function* (
  input: typeof ScientWatchesInput.Type,
) {
  const { library } = yield* resolveWholeLibrary("read");
  if (input.probe) {
    const probed = yield* probeLibraryLiteratureWatch(input.probe).pipe(
      Effect.mapError((error) => fail("operation-failed", error.message)),
    );
    return { probe: probed.services };
  }
  if (!input.watchId) {
    const { watches, issues } = yield* attempt(() => listLiteratureWatches(library));
    return { watches: watches.map(summarize), ...(issues.length ? { issues } : {}) };
  }
  const watchId = input.watchId;
  if (input.briefingId) {
    const briefing = yield* attempt(() =>
      readLiteratureWatchBriefing(library, watchId, input.briefingId!),
    );
    const offset = input.offset ?? 0;
    const total = briefing.items.length;
    const end = offset + (input.limit ?? 8);
    return {
      briefing: { ...briefing, items: briefing.items.slice(offset, end) },
      total,
      ...(end < total ? { nextOffset: end } : {}),
    };
  }
  const watch = yield* attempt(() => readLiteratureWatchHeader(library, watchId));
  const [open, recentBriefings] = yield* Effect.all([
    attempt(() => readLiteratureWatchRun(library, watchId)),
    attempt(() => readRecentLiteratureWatchBriefings(library, watch, 6)),
  ]);
  return {
    watch: {
      ...summarize(watch),
      request: watch.request,
      ...(watch.details ? { details: watch.details } : {}),
      queries: watch.queries,
      settingsVersion: literatureWatchSettingsVersion(watch),
      covered: { ...watch.covered },
      ...(watch.lastRun ? { lastRun: watch.lastRun } : {}),
      briefingHistory: watch.briefingIndex,
      recentTriage: literatureWatchRecentTriage(recentBriefings),
      ...(open ? { openRunId: open.runId } : {}),
    },
  };
});

/** Guard: scheduled watch rounds publish recommendations; they never modify watches or triage. */
const rejectInsideScheduledWatchRound = Effect.fn("LiteratureWatchToolkit.rejectScheduledRound")(
  function* () {
    const { threadId } = yield* AgentInvocationContext.AgentInvocationContext;
    const projections = yield* ProjectionStoreV2;
    const originError = () =>
      fail("operation-failed", "Could not verify the current watch request.");
    const { run } = yield* projections
      .getRunningTurnContext(threadId)
      .pipe(Effect.mapError(originError));
    if (!run) return yield* originError();
    const message = yield* projections
      .getRunMessage(threadId, run.id)
      .pipe(Effect.mapError(originError));
    if (!message) return yield* originError();
    if (message.scheduledTaskId && literatureWatchOfScheduledTask(message.scheduledTaskId)) {
      return yield* fail(
        "operation-failed",
        "Scheduled watch rounds publish recommendations. Manage a watch from a user request.",
      );
    }
  },
);

const callerRunner = Effect.fn("LiteratureWatchToolkit.callerRunner")(function* () {
  const scope = yield* AgentInvocationContext.AgentInvocationContext;
  const shell = yield* (yield* ProjectionStoreV2)
    .getThreadShell(scope.threadId)
    .pipe(Effect.mapError(() => fail("operation-failed", "Could not read this thread.")));
  if (shell === null) return yield* fail("operation-failed", "Could not read this thread.");
  return {
    projectId: shell.projectId,
    modelSelection: shell.modelSelection,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
  };
});

const manageWatch = Effect.fn("LiteratureWatchToolkit.manage")(function* (
  input: typeof WatchManageInput.Type,
) {
  yield* rejectInsideScheduledWatchRound();
  const { library } = yield* resolveWholeLibrary("write");
  const { change } = input;

  if (change.action === "create") {
    const runner = yield* callerRunner();
    const created = yield* createLibraryLiteratureWatch({
      library,
      root: library.root,
      definition: {
        title: change.title,
        request: change.request,
        ...(change.details ? { details: change.details } : {}),
        queries: change.queries,
        everyDays: change.everyDays,
      },
      actor: "agent",
      ...(change.paused !== undefined ? { paused: change.paused } : {}),
      ...(change.runNow !== undefined ? { runNow: change.runNow } : {}),
      runner,
    }).pipe(Effect.mapError((error) => fail("operation-failed", error.message)));
    return {
      watchId: created.watchId,
      created: true,
      firstRunStarted: created.firstRunStarted,
    };
  }

  const watchId = input.watchId;
  if (!watchId) return yield* fail("operation-failed", "Pass watchId for this action.");

  if (change.action === "update") {
    return yield* updateLibraryLiteratureWatch(library, watchId, change.ifMatch, change.patch).pipe(
      Effect.mapError((error) => fail("operation-failed", error.message)),
    );
  }
  if (
    change.action === "pause" ||
    change.action === "resume" ||
    change.action === "run-now" ||
    change.action === "delete"
  ) {
    return yield* changeLibraryLiteratureWatch(
      library,
      watchId,
      { action: change.action },
      async () => [],
      "agent",
    ).pipe(
      Effect.mapError((error) =>
        fail(
          "operation-failed",
          isWatchOperationError(error) ? error.message : "The watch could not be changed.",
        ),
      ),
    );
  }

  const needsLookup = change.action === "keep" || change.action === "keep-many";
  const resolveIdentifiers = needsLookup
    ? yield* keyedBatchLookup(yield* SourceIdentifierBatchLookup)
    : async () => [];
  return yield* changeLibraryLiteratureWatch(
    library,
    watchId,
    change,
    resolveIdentifiers,
    "agent",
  ).pipe(
    Effect.mapError((error) =>
      fail(
        "operation-failed",
        isWatchOperationError(error) ? error.message : "The watch could not be changed.",
      ),
    ),
  );
});

const runWatch = Effect.fn("LiteratureWatchToolkit.run")(function* (input: {
  readonly watchId: string;
  readonly runId?: string;
  readonly offset?: number;
  readonly abstractsFor?: ReadonlyArray<string>;
  readonly fullAbstract?: boolean;
}) {
  const { library } = yield* resolveWholeLibrary("write");
  const keys = yield* readResearchKeys();
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const run = yield* attempt(() =>
    startLiteratureWatchRun(library, input.watchId, {
      request: requestMetadata,
      keys,
      now,
    }),
  );
  if (input.runId && input.runId !== run.runId) {
    return yield* fail(
      "operation-failed",
      `Run ${input.runId} is no longer open; this is a new run (${run.runId}). Start its titles from offset 0.`,
    );
  }
  const head = {
    runId: run.runId,
    ...(!input.runId && run.instructions ? { instructions: run.instructions } : {}),
    services: run.services,
    candidates: run.candidates.length,
    alreadySeen: run.alreadySeen,
  };
  if (input.abstractsFor) {
    const ids = input.fullAbstract ? input.abstractsFor.slice(0, 10) : input.abstractsFor;
    const abstracts = yield* attempt(() =>
      literatureWatchAbstracts(library, run, ids, input.fullAbstract === true),
    );
    return { ...head, abstracts };
  }
  const page = yield* attempt(() => literatureWatchTitles(library, run, input.offset ?? 0));
  return { ...head, ...page };
});

const publishWatch = Effect.fn("LiteratureWatchToolkit.publish")(function* (input: {
  readonly watchId: string;
  readonly runId: string;
  readonly summary?: string;
  readonly picks: ReadonlyArray<{
    readonly candidateId: string;
    readonly why: string;
    readonly details: ReadonlyArray<string>;
    readonly evidence: "title" | "abstract" | "full-text";
  }>;
}) {
  const { library } = yield* resolveWholeLibrary("write");
  const picks = input.picks.map((pick) => ({
    ...pick,
    why: pick.why.trim(),
    details: pick.details.map((line) => line.trim()).filter(Boolean),
  }));
  const blank = picks.find((pick) => !pick.why);
  if (blank) return yield* fail("operation-failed", `${blank.candidateId} needs a why.`);
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const { briefing } = yield* attempt(() =>
    publishLiteratureWatch(library, {
      watchId: input.watchId,
      runId: input.runId,
      picks,
      ...(input.summary ? { summary: input.summary } : {}),
      now,
    }),
  );
  return {
    briefingId: briefing.briefingId,
    picks: briefing.items.length,
    screened: briefing.screened,
    ...(briefing.unscreened ? { unscreened: briefing.unscreened } : {}),
  };
});

export const ScientLiteratureWatchToolkitHandlersLive = ScientLiteratureWatchToolkit.toLayer(
  Effect.gen(function* () {
    const projections = yield* ProjectionStoreV2;
    const tasks = yield* ScheduledTaskService;
    const withServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(ProjectionStoreV2, projections),
        Effect.provideService(ScheduledTaskService, tasks),
      );
    return {
      scient_watches: readWatches,
      scient_watch_manage: (input: Parameters<typeof manageWatch>[0]) =>
        withServices(manageWatch(input)),
      scient_watch_run: runWatch,
      scient_watch_publish: publishWatch,
    };
  }),
);
