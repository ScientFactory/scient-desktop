import {
  overleafFilesystemRefusalText,
  ScientOverleafOperationError,
  type ScientOverleafPublication,
  type ScientOverleafRefusal,
  type ScientOverleafRestoreResult,
  type ScientOverleafSyncResult,
  type ScientOverleafUndoResult,
} from "@t3tools/contracts/scientOverleaf";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  EnvironmentHttpApi,
  type EnvironmentInternalError,
} from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { failEnvironmentInternal } from "../../auth/http.ts";
import { scopedRequest } from "../http/scopedRequest.ts";
import type {
  OverleafAdopted,
  OverleafPublication,
  OverleafRestoreResult,
} from "./OverleafCoordinator.ts";
import {
  OVERLEAF_ACTIONABLE_ERRORS,
  OverleafSync,
  overleafRefusalReason,
  type OverleafCaller,
  type OverleafEditorUnsavedError,
  type OverleafUndoOutcome,
  type OverleafSyncOutcome,
} from "./OverleafSync.ts";
import type { ConflictChoice } from "./syncRules.ts";

/**
 * Errors a person or agent can act on leave as a fixed reason with a plain
 * message (contract section 11). Anything else is an internal error, logged on
 * the server; Git's own text and the token never reach the client.
 */
type TaggedFailure = { readonly _tag: string; readonly message: string };

/** An interrupted earlier sync that was settled first, as clients see it. */
const settledApplyView = (
  settled: Pick<OverleafAdopted, "outcome" | "interrupted" | "markerPaths">,
) => ({
  outcome: settled.outcome,
  interrupted: settled.interrupted.length,
  markerPaths: settled.markerPaths,
});

const operationError = (error: TaggedFailure) =>
  new ScientOverleafOperationError({
    reason: overleafRefusalReason(error),
    message: overleafFilesystemRefusalText(overleafRefusalReason(error)) ?? error.message,
    // An editor that could not save is named, so the screen can say which.
    ...(error._tag === "OverleafEditorUnsavedError"
      ? {
          paths: (error as unknown as OverleafEditorUnsavedError).failures.map(
            (failure) => failure.path,
          ),
        }
      : {}),
  });

const mapErrors = <A, E extends TaggedFailure, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catch(
      (error): Effect.Effect<never, ScientOverleafOperationError | EnvironmentInternalError> =>
        OVERLEAF_ACTIONABLE_ERRORS.has(error._tag)
          ? Effect.fail(operationError(error))
          : failEnvironmentInternal("scient_overleaf_operation_failed", error),
    ),
  );

/** The fields that name a refusal's files, in the order a sentence names them. */
const REFUSAL_NAMES = ["path", "onDisk", "other", "first", "second", "from", "to"] as const;

export const refusalView = (
  refusal: { readonly reason: string } & object,
): ScientOverleafRefusal => {
  const fields = refusal as Record<string, unknown>;
  const names = [
    ...new Set([
      ...REFUSAL_NAMES.flatMap((name) =>
        typeof fields[name] === "string" ? [fields[name] as string] : [],
      ),
      ...(Array.isArray(fields.paths)
        ? fields.paths.filter((path): path is string => typeof path === "string")
        : []),
    ]),
  ];
  return {
    reason: refusal.reason,
    ...(typeof fields.path === "string" ? { path: fields.path } : {}),
    ...(names.length > 1 ? { paths: names } : {}),
    ...(typeof fields.message === "string" ? { message: fields.message } : {}),
  };
};

const publicationView = (publication: OverleafPublication): ScientOverleafPublication => ({
  _tag: publication._tag,
  ...("reason" in publication ? { reason: publication.reason } : {}),
  ...("attemptNumber" in publication ? { attemptNumber: publication.attemptNumber } : {}),
});

export const settledView = (settled: OverleafAdopted | null) =>
  settled === null ? null : settledApplyView(settled);

/** An undo as clients see it: what it put back and skipped, how it ended, and its sync. */
export const undoView = (result: OverleafUndoOutcome): ScientOverleafUndoResult => {
  switch (result._tag) {
    case "undone":
      return {
        _tag: "undone",
        restored: result.restored,
        removed: result.removed,
        recreated: result.recreated,
        skipped: result.skipped,
        outcome: result.adopted?.outcome ?? null,
        sync: result.sync._tag === "not-synced" ? result.sync : syncView(result.sync),
      };
    case "not-eligible":
      return { _tag: "not-eligible", reason: result.reason };
    case "refused":
      return { _tag: "refused", refusal: refusalView(result.refusal) };
    case "duplicate":
      return { _tag: "duplicate" };
    case "cancelled":
      return { _tag: "cancelled" };
  }
};

/** A kept-copy restore as clients see it: a restore that ran says how its apply ended. */
export const restoreView = (result: OverleafRestoreResult): ScientOverleafRestoreResult =>
  result._tag === "restored"
    ? { _tag: "restored", outcome: result.adopted.outcome }
    : { _tag: result._tag };

export const syncView = (outcome: OverleafSyncOutcome): ScientOverleafSyncResult => {
  switch (outcome._tag) {
    case "synced":
      return {
        _tag: "synced",
        review: outcome.review,
        outcome: outcome.adopted.outcome,
        interrupted: outcome.adopted.interrupted.length,
        markerPaths: outcome.adopted.markerPaths,
        publication: publicationView(outcome.publication),
        retried: outcome.retried,
        settled: settledView(outcome.settled),
        activity: outcome.activity,
        linkedElsewhere: outcome.linkedElsewhere,
      };
    case "needs-decision":
      return {
        _tag: "needs-decision",
        review: outcome.review,
        retried: outcome.retried,
        settled: settledView(outcome.settled),
        activity: outcome.activity,
        linkedElsewhere: outcome.linkedElsewhere,
      };
    case "refused":
      return {
        _tag: "refused",
        refusal: refusalView(outcome.refusal),
        retried: outcome.retried,
        settled: settledView(outcome.settled),
      };
    case "duplicate":
      return { _tag: "duplicate", category: outcome.receipt.resultCategory };
    case "unsettled":
      return {
        _tag: "unsettled",
        reason: outcome.reason,
        retried: outcome.retried,
        settled: settledView(outcome.settled),
      };
    case "cancelled":
      return {
        _tag: "cancelled",
        stage: outcome.stage,
        retried: outcome.retried,
        settled: settledView(outcome.settled),
      };
  }
};

const choicesOf = (
  choices: ReadonlyArray<{ readonly key: string; readonly choice: ConflictChoice }> | undefined,
) =>
  choices === undefined ? undefined : new Map(choices.map((entry) => [entry.key, entry.choice]));

const workspace = (workspaceRoot: string): OverleafCaller => ({ _tag: "workspace", workspaceRoot });

/** The caller's workspace and the connection a request names. */
const onConnection = <C>(payload: {
  readonly workspaceRoot: string;
  readonly connectionId: C;
}) => ({
  caller: workspace(payload.workspaceRoot),
  connectionId: payload.connectionId,
});

/**
 * Overleaf sync over HTTP. Reading the token's presence, connections, status,
 * kept copies and the sends Undo can put back needs the read scope; previewing,
 * connecting, syncing, recovering, restoring, undoing, disconnecting, relinking
 * and changing the token need operate scope. The service resolves the workspace and checks the binding.
 */
export const scientOverleafHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "scientOverleaf",
  Effect.fnUntraced(function* (handlers) {
    const overleaf = yield* OverleafSync;
    const read = <A, E, R>(name: string, body: () => Effect.Effect<A, E, R>) =>
      scopedRequest(name, AuthOrchestrationReadScope, body);
    const operate = <A, E, R>(name: string, body: () => Effect.Effect<A, E, R>) =>
      scopedRequest(name, AuthOrchestrationOperateScope, body);
    return (
      handlers
        .handle("tokenStatus", ({ endpoint }) => read(endpoint.name, () => overleaf.tokenStatus))
        .handle("saveToken", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              yield* mapErrors(overleaf.saveToken(payload.token));
              return yield* overleaf.tokenStatus;
            }),
          ),
        )
        .handle("removeToken", ({ endpoint }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              yield* mapErrors(overleaf.removeToken);
              return yield* overleaf.tokenStatus;
            }),
          ),
        )
        .handle("list", ({ endpoint, payload }) =>
          read(endpoint.name, () =>
            Effect.gen(function* () {
              const caller = workspace(payload.workspaceRoot);
              const connections = yield* mapErrors(overleaf.list(caller));
              const unreadableRecords = yield* mapErrors(overleaf.unreadableRecords(caller));
              return { connections, unreadableRecords };
            }),
          ),
        )
        .handle("connect", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const result = yield* mapErrors(
                overleaf.connect({
                  caller: workspace(payload.workspaceRoot),
                  folder: payload.folder,
                  create: payload.create,
                  project: payload.project,
                  requestId: payload.requestId,
                }),
              );
              return result._tag === "connected"
                ? {
                    _tag: "done" as const,
                    connection: result.connection,
                    reconnected: result.reconnected,
                  }
                : result;
            }),
          ),
        )
        .handle("status", ({ endpoint, payload }) =>
          read(endpoint.name, () => mapErrors(overleaf.status(onConnection(payload)))),
        )
        .handle("diff", ({ endpoint, payload }) =>
          read(endpoint.name, () =>
            mapErrors(overleaf.diff({ ...onConnection(payload), reviewId: payload.reviewId })),
          ),
        )
        // Preparing may finish an interrupted apply, which writes the folder.
        .handle("preview", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const choices = choicesOf(payload.choices);
              const result = yield* mapErrors(
                overleaf.preview({
                  ...onConnection(payload),
                  ...(choices ? { choices } : {}),
                  ...(payload.files ? { files: payload.files } : {}),
                }),
              );
              switch (result._tag) {
                case "review":
                  return { ...result, settled: settledView(result.settled) };
                case "refused":
                  return {
                    _tag: "refused" as const,
                    refusal: refusalView(result.refusal),
                    settled: settledView(result.settled),
                  };
                case "recovered":
                  return { _tag: "recovered" as const };
              }
            }),
          ),
        )
        .handle("sync", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const choices = choicesOf(payload.choices);
              const outcome = yield* mapErrors(
                overleaf.sync({
                  ...onConnection(payload),
                  requestId: payload.requestId,
                  ...(choices ? { choices } : {}),
                  ...(payload.reviewedRemote ? { reviewedRemote: payload.reviewedRemote } : {}),
                  ...(payload.files ? { files: payload.files } : {}),
                }),
              );
              return syncView(outcome);
            }),
          ),
        )
        .handle("recover", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const result = yield* mapErrors(overleaf.recover(onConnection(payload)));
              return {
                recovered: result._tag === "recovered",
                accepted: result.attempts?.accepted ?? null,
                unresolved: result.attempts?.unresolved ?? null,
              };
            }),
          ),
        )
        .handle("setAsideUnreadable", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            mapErrors(
              overleaf.setAsideUnreadable({
                caller: workspace(payload.workspaceRoot),
                recordId: payload.recordId,
                acceptUnfinished: payload.acceptUnfinished === true,
              }),
            ),
          ),
        )
        .handle("keptCopies", ({ endpoint, payload }) =>
          read(endpoint.name, () =>
            Effect.gen(function* () {
              const copies = yield* mapErrors(overleaf.keptCopies(onConnection(payload)));
              return { copies };
            }),
          ),
        )
        .handle("restoreKept", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const result = yield* mapErrors(
                overleaf.restoreKept({
                  ...onConnection(payload),
                  requestId: payload.requestId,
                  applyId: payload.applyId,
                  kept: payload.kept,
                  keptRevision: payload.keptRevision,
                  currentRevision: payload.currentRevision,
                }),
              );
              return restoreView(result);
            }),
          ),
        )
        .handle("undoableSends", ({ endpoint, payload }) =>
          read(endpoint.name, () =>
            Effect.gen(function* () {
              const sends = yield* mapErrors(overleaf.undoableSends(onConnection(payload)));
              return { sends };
            }),
          ),
        )
        .handle("undo", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            Effect.gen(function* () {
              const result = yield* mapErrors(
                overleaf.undo({
                  ...onConnection(payload),
                  requestId: payload.requestId,
                  attemptNumber: payload.attemptNumber,
                  ...(payload.files ? { files: payload.files } : {}),
                }),
              );
              return undoView(result);
            }),
          ),
        )
        .handle("disconnect", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            mapErrors(
              overleaf.disconnect({ ...onConnection(payload), requestId: payload.requestId }),
            ),
          ),
        )
        .handle("cancel", ({ endpoint, payload }) =>
          operate(endpoint.name, () => mapErrors(overleaf.cancel(onConnection(payload)))),
        )
        .handle("remoteState", ({ endpoint, payload }) =>
          read(endpoint.name, () => mapErrors(overleaf.remoteState(onConnection(payload)))),
        )
        .handle("relink", ({ endpoint, payload }) =>
          operate(endpoint.name, () =>
            mapErrors(
              overleaf.relink({
                ...onConnection(payload),
                folder: payload.folder,
                requestId: payload.requestId,
              }),
            ),
          ),
        )
    );
  }),
);
