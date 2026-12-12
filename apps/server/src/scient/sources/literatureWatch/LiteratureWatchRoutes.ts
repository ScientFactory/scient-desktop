// @effect-diagnostics globalDate:off -- Promise-based store code with ISO timestamps.
import {
  LITERATURE_WATCH_SERVICES,
  literatureWatchUnreadCount,
  triageLiteratureWatchBriefingItem,
  updateLiteratureWatchDefinition,
  type LiteratureWatchDefinition,
  type LiteratureWatchHeader,
  type LiteratureWatchQueries,
  type LiteratureWatchSettingsPatch,
  type ScientSourceActor,
} from "@scientfactory/scient-sources";
import type { ScientLibraryLocation } from "@scientfactory/scient-sources/library-root";
import {
  changeLiteratureWatchBriefing,
  changeLiteratureWatchHeader,
  createLiteratureWatch,
  deleteLiteratureWatch,
  listLiteratureWatches,
  LiteratureWatchBriefingNotFoundError,
  LiteratureWatchNotFoundError,
  readLiteratureWatchBriefing,
  readLiteratureWatchHeader,
} from "@scientfactory/scient-sources/literature-watch-store";
import type {
  ScientLiteratureWatchChange,
  ScientLiteratureWatchChangeResult,
  ScientLiteratureWatchKeepOutcome,
  ScientLiteratureWatchSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import { requestMetadata } from "../metadataHttp.ts";
import { readResearchKeys } from "../researchKeys.ts";
import {
  addScientSourcesByIdentifier,
  type ResolveSourceIdentifierBatch,
} from "../SourceIdentifierAdd.ts";
import {
  literatureWatchItemEntry,
  literatureWatchSettingsVersion,
} from "./LiteratureWatchOperations.ts";
import {
  deleteLiteratureWatchSchedule,
  ensureLiteratureWatchSchedule,
  literatureWatchRunStatus,
  literatureWatchTaskId,
  LiteratureWatchRunner,
  resolveDefaultWatchRunner,
  runLiteratureWatchNow,
  syncLiteratureWatchSchedule,
  withLiteratureWatchScheduleMutation,
} from "./LiteratureWatchSchedule.ts";
import { probeWatchQueries } from "./watchSearch.ts";

export class LiteratureWatchOperationError extends Schema.TaggedError<LiteratureWatchOperationError>()(
  "LiteratureWatchOperationError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new LiteratureWatchOperationError({
        message:
          cause instanceof LiteratureWatchNotFoundError ||
          cause instanceof LiteratureWatchBriefingNotFoundError
            ? cause.message
            : "The watch could not be changed.",
        cause,
      }),
  });

function summarizeHeader(watch: LiteratureWatchHeader): ScientLiteratureWatchSummary {
  const last = watch.briefingIndex[0];
  return {
    watchId: watch.watchId,
    title: watch.title,
    everyDays: watch.everyDays,
    paused: watch.paused === true,
    ...(last ? { lastBriefingAt: last.publishedAt } : {}),
    unread: literatureWatchUnreadCount(watch.briefingIndex),
  };
}

async function keepBriefingCandidate(
  library: ScientLibraryLocation,
  watchId: string,
  briefingId: string,
  candidateId: string,
  resolveIdentifiers: ResolveSourceIdentifierBatch,
  now: Date,
  actor: ScientSourceActor,
): Promise<{
  readonly kept: ScientLiteratureWatchKeepOutcome;
  readonly itemConflict?: true;
}> {
  const briefing = await readLiteratureWatchBriefing(library, watchId, briefingId);
  const item = briefing.items.find((entry) => entry.candidate.candidateId === candidateId);
  if (!item) return { kept: { outcome: "not-found" } };
  const entry = literatureWatchItemEntry(item.candidate);
  if (!entry) return { kept: { outcome: "not-found" } };
  const [added] = await addScientSourcesByIdentifier({
    root: library,
    entries: [entry],
    actor,
    enrich: true,
    resolveIdentifiers,
  });
  const sourceId = added?.sourceId ?? null;
  if (added?.possibleMatch) return { kept: { outcome: "ambiguous" } };
  if (!added || !sourceId || (added.outcome !== "imported" && added.outcome !== "duplicate")) {
    return {
      kept: { outcome: added?.outcome === "identifier-not-found" ? "not-found" : "unavailable" },
    };
  }
  let conflict = false;
  await changeLiteratureWatchBriefing(
    library,
    watchId,
    briefingId,
    (current) => {
      const latest = current.items.find((row) => row.candidate.candidateId === candidateId);
      if (!latest || JSON.stringify(latest.triage) !== JSON.stringify(item.triage)) {
        conflict = true;
        return current;
      }
      if (latest.triage?.action === "kept" && latest.triage.sourceId === sourceId) return current;
      return triageLiteratureWatchBriefingItem(current, candidateId, {
        triage: { action: "kept", at: now.toISOString(), by: actor, sourceId },
      });
    },
    now,
  );
  return {
    kept: { outcome: added.outcome, sourceId },
    ...(conflict ? { itemConflict: true as const } : {}),
  };
}

type BriefingChange = Extract<
  ScientLiteratureWatchChange,
  { readonly action: "opened" | "keep" | "keep-many" | "dismiss" | "clear" | "note" }
>;

async function applyBriefingChange(
  library: ScientLibraryLocation,
  watchId: string,
  change: BriefingChange,
  resolveIdentifiers: ResolveSourceIdentifierBatch,
  now: Date,
  actor: ScientSourceActor,
): Promise<ScientLiteratureWatchChangeResult> {
  if (change.action === "opened") {
    await changeLiteratureWatchBriefing(
      library,
      watchId,
      change.briefingId,
      (briefing) => (briefing.openedAt ? briefing : { ...briefing, openedAt: now.toISOString() }),
      now,
    );
    return {};
  }
  if (change.action === "keep") {
    return keepBriefingCandidate(
      library,
      watchId,
      change.briefingId,
      change.candidateId,
      resolveIdentifiers,
      now,
      actor,
    );
  }
  if (change.action === "keep-many") {
    const results: Array<{ readonly candidateId: string } & ScientLiteratureWatchKeepOutcome> = [];
    for (const candidateId of new Set(change.candidateIds)) {
      const outcome = await keepBriefingCandidate(
        library,
        watchId,
        change.briefingId,
        candidateId,
        resolveIdentifiers,
        now,
        actor,
      );
      results.push({ candidateId, ...outcome.kept });
    }
    return { keptMany: results };
  }
  await changeLiteratureWatchBriefing(
    library,
    watchId,
    change.briefingId,
    (briefing) =>
      triageLiteratureWatchBriefingItem(
        briefing,
        change.candidateId,
        change.action === "note"
          ? { note: change.note.trim() || null, noteBy: actor }
          : {
              triage:
                change.action === "dismiss"
                  ? { action: "dismissed", at: now.toISOString(), by: actor }
                  : null,
            },
      ),
    now,
  );
  return {};
}

async function setLiteratureWatchPaused(
  library: ScientLibraryLocation,
  watchId: string,
  paused: boolean,
  now: Date,
): Promise<LiteratureWatchHeader> {
  return changeLiteratureWatchHeader(library, watchId, (watch) => {
    const { paused: _paused, ...rest } = watch;
    return { ...rest, ...(paused ? { paused: true as const } : {}), updatedAt: now.toISOString() };
  });
}

type RunnerSource = { readonly root: string } | { readonly runner: unknown };
const isWatchRunner = Schema.is(LiteratureWatchRunner);

const requireWatchRunner = Effect.fn("LiteratureWatch.requireRunner")(function* (
  source: RunnerSource,
) {
  const runner = "runner" in source ? source.runner : yield* resolveDefaultWatchRunner(source.root);
  if (!isWatchRunner(runner)) {
    return yield* new LiteratureWatchOperationError({
      message: "Open a project and select a model, then try again.",
    });
  }
  return runner;
});

const changeWatchSchedule = Effect.fn("LiteratureWatch.changeSchedule")(function* (
  library: ScientLibraryLocation,
  watchId: string,
  action: "pause" | "resume" | "delete" | "run-now",
  now: Date,
  source: RunnerSource,
) {
  // Older watches could be saved without a project or model. Only bind one when the user asks to run it.
  if (action === "resume" || action === "run-now") {
    const current = yield* attempt(() => readLiteratureWatchHeader(library, watchId));
    if (!isWatchRunner(current.runner)) {
      const runner = yield* requireWatchRunner(source);
      yield* attempt(() =>
        changeLiteratureWatchHeader(library, watchId, (watch) => ({ ...watch, runner })),
      );
    }
  }
  switch (action) {
    case "pause":
    case "resume": {
      const paused = action === "pause";
      const watch = yield* attempt(() => setLiteratureWatchPaused(library, watchId, paused, now));
      yield* syncLiteratureWatchSchedule(watch, paused);
      return {};
    }
    case "delete": {
      yield* attempt(async () => {
        try {
          await deleteLiteratureWatch(library, watchId);
        } catch (error) {
          if (!(error instanceof LiteratureWatchNotFoundError)) throw error;
        }
      });
      return yield* deleteLiteratureWatchSchedule(watchId).pipe(
        Effect.as({}),
        Effect.orElseSucceed(() => ({ scheduleCleanupPending: true as const })),
      );
    }
    case "run-now": {
      const watch = yield* attempt(() => readLiteratureWatchHeader(library, watchId));
      yield* ensureLiteratureWatchSchedule(watch);
      if (!(yield* runLiteratureWatchNow(watchId))) {
        return yield* new LiteratureWatchOperationError({ message: "The run did not start." });
      }
      return {};
    }
  }
}, withLiteratureWatchScheduleMutation);

const watchTasks = Effect.fn("LiteratureWatch.tasks")(function* () {
  const { tasks } = yield* (yield* ScheduledTaskService)
    .list()
    .pipe(Effect.orElseSucceed(() => ({ tasks: [] })));
  return (watchId: string) => tasks.find((task) => task.id === literatureWatchTaskId(watchId));
});

/** O(N headers) list with unread briefing counts and run status. Reads change nothing. */
export const listLibraryLiteratureWatches = Effect.fn("LiteratureWatch.listForLibrary")(function* (
  library: ScientLibraryLocation,
) {
  const listed = yield* attempt(() => listLiteratureWatches(library));
  const taskOf = yield* watchTasks();
  const watches = yield* Effect.forEach(listed.watches, (header) =>
    literatureWatchRunStatus(header, taskOf(header.watchId)).pipe(
      Effect.map((status) => ({
        ...summarizeHeader(header),
        paused: status.paused,
        ...(status.running ? { running: true as const } : {}),
        ...(status.nextRunAt ? { nextRunAt: status.nextRunAt } : {}),
        ...(status.unfinished ? { unfinished: true } : {}),
      })),
    ),
  );
  return {
    unread: watches.reduce((count, entry) => count + entry.unread, 0),
    watches,
    ...(listed.issues.length > 0 ? { unreadable: listed.issues.length } : {}),
  };
});

/** One watch header + lightweight briefing index + the single requested/latest briefing. */
export const readLibraryLiteratureWatch = Effect.fn("LiteratureWatch.readForLibrary")(function* (
  library: ScientLibraryLocation,
  watchId: string,
  briefingId?: string,
) {
  const header = yield* attempt(() => readLiteratureWatchHeader(library, watchId));
  const targetBriefingId = briefingId ?? header.briefingIndex[0]?.briefingId;
  const briefing = targetBriefingId
    ? yield* attempt(() => readLiteratureWatchBriefing(library, watchId, targetBriefingId)).pipe(
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  const task = (yield* watchTasks())(watchId);
  const status = yield* literatureWatchRunStatus(header, task);
  return {
    watch: {
      ...summarizeHeader(header),
      request: header.request,
      ...(header.details ? { details: header.details } : {}),
      services: LITERATURE_WATCH_SERVICES.filter((service) => header.queries[service]),
      queries: header.queries,
      settingsVersion: literatureWatchSettingsVersion(header),
      ...(task?.threadId ? { threadId: task.threadId } : {}),
      running: status.running,
      paused: status.paused,
      ...(status.nextRunAt ? { nextRunAt: status.nextRunAt } : {}),
      ...(status.unfinished ? { unfinished: true } : {}),
      ...(header.lastRun?.error ? { lastRunError: header.lastRun.error } : {}),
      briefings: header.briefingIndex,
      ...(briefing ? { briefing } : {}),
    },
  };
});

/** Live 30-day dry-run query probe for calibrating queries before saving. */
export const probeLibraryLiteratureWatch = Effect.fn("LiteratureWatch.probe")(function* (input: {
  readonly queries: LiteratureWatchQueries;
  readonly days?: number;
}) {
  if (!LITERATURE_WATCH_SERVICES.some((service) => input.queries[service]?.trim())) {
    return yield* new LiteratureWatchOperationError({
      message: "Enter a query for at least one database.",
    });
  }
  const keys = yield* readResearchKeys();
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const services = yield* attempt(() =>
    probeWatchQueries(input.queries, {
      request: requestMetadata,
      keys,
      now,
      ...(input.days ? { days: input.days } : {}),
    }),
  );
  return { services };
});

/** Validate the runner before persisting a watch or reporting creation to the caller. */
export const createLibraryLiteratureWatch = Effect.fn("LiteratureWatch.create")(function* (input: {
  readonly library: ScientLibraryLocation;
  readonly root: string;
  readonly definition: LiteratureWatchDefinition;
  readonly actor: ScientSourceActor;
  readonly paused?: boolean;
  readonly runNow?: boolean;
  readonly runner?: unknown;
}) {
  if (!LITERATURE_WATCH_SERVICES.some((service) => input.definition.queries[service]?.trim())) {
    return yield* new LiteratureWatchOperationError({
      message: "Add a query for at least one database.",
    });
  }
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const runner = yield* requireWatchRunner(input);
  const created = yield* attempt(() =>
    createLiteratureWatch(input.library, {
      definition: input.definition,
      actor: input.actor,
      now,
      ...(input.paused ? { paused: true } : {}),
      runner,
    }),
  );
  yield* syncLiteratureWatchSchedule(created, input.paused === true).pipe(
    Effect.mapError(
      (cause) =>
        new LiteratureWatchOperationError({
          message: "The watch was saved, but its schedule could not be set.",
          cause,
        }),
    ),
  );
  const shouldRunNow = !input.paused && input.runNow !== false;
  const firstRunStarted = shouldRunNow
    ? yield* runLiteratureWatchNow(created.watchId).pipe(Effect.orElseSucceed(() => false))
    : false;
  return { watchId: created.watchId, firstRunStarted };
}, withLiteratureWatchScheduleMutation);

export const updateLibraryLiteratureWatch = Effect.fn("LiteratureWatch.updateSettings")(function* (
  library: ScientLibraryLocation,
  watchId: string,
  ifMatch: string,
  patch: LiteratureWatchSettingsPatch,
) {
  const now = DateTime.toDateUtc(yield* DateTime.now);
  let conflict = false;
  let emptyQueries = false;
  const updated = yield* attempt(() =>
    changeLiteratureWatchHeader(library, watchId, (watch) => {
      if (literatureWatchSettingsVersion(watch) !== ifMatch) {
        conflict = true;
        return watch;
      }
      const { details, ...rest } = patch;
      const { details: previous, ...current } = watch;
      const reporting = details === undefined ? previous : details;
      const definition: LiteratureWatchDefinition = {
        title: rest.title ?? current.title,
        request: rest.request ?? current.request,
        ...(reporting ? { details: reporting } : {}),
        queries: rest.queries ?? current.queries,
        everyDays: rest.everyDays ?? current.everyDays,
      };
      if (!LITERATURE_WATCH_SERVICES.some((service) => definition.queries[service]?.trim())) {
        emptyQueries = true;
        return watch;
      }
      if (literatureWatchSettingsVersion(definition) === ifMatch) return watch;
      const { header, retuned } = updateLiteratureWatchDefinition(watch, definition, now);
      return { header, retuneSeen: retuned };
    }),
  );
  if (conflict) {
    return { settingsConflict: true as const };
  }
  if (emptyQueries) {
    return yield* new LiteratureWatchOperationError({
      message: "Add a query for at least one database.",
    });
  }
  yield* syncLiteratureWatchSchedule(updated).pipe(
    Effect.mapError(
      (cause) =>
        new LiteratureWatchOperationError({
          message: "The watch changed, but its schedule could not be updated.",
          cause,
        }),
    ),
  );
  return { settingsVersion: literatureWatchSettingsVersion(updated) };
}, withLiteratureWatchScheduleMutation);

export const changeLibraryLiteratureWatch = Effect.fn("LiteratureWatch.changeFromLibrary")(
  function* (
    library: ScientLibraryLocation,
    watchId: string,
    change: ScientLiteratureWatchChange,
    resolveIdentifiers: ResolveSourceIdentifierBatch,
    actor: ScientSourceActor = "user",
    source: RunnerSource = { root: library.root },
  ) {
    const now = DateTime.toDateUtc(yield* DateTime.now);
    switch (change.action) {
      case "update": {
        const result: ScientLiteratureWatchChangeResult = yield* updateLibraryLiteratureWatch(
          library,
          watchId,
          change.ifMatch,
          change.patch,
        );
        return result;
      }
      case "pause":
      case "resume":
      case "delete":
      case "run-now": {
        const result: ScientLiteratureWatchChangeResult = yield* changeWatchSchedule(
          library,
          watchId,
          change.action,
          now,
          source,
        );
        return result;
      }
      default: {
        const result: ScientLiteratureWatchChangeResult = yield* attempt(() =>
          applyBriefingChange(library, watchId, change, resolveIdentifiers, now, actor),
        );
        return result;
      }
    }
  },
);
