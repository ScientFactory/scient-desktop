import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { rememberBounded } from "./BoundedMap.ts";
import { workspacePreparationAttribution } from "./FailureAttribution.ts";
import { makeOperationAnalytics } from "./OperationAnalytics.ts";

export type WorkspacePreparationTrigger = "user" | "agent" | "automation";

export type WorkspacePreparationEnd =
  | { readonly _tag: "completed" }
  | { readonly _tag: "cancelled" }
  | { readonly _tag: "failed"; readonly error: unknown };

/**
 * One `worktree-provision` operation per new thread or delegated task that asked for its own
 * worktree: from preparation's start to the agent being handed the checkout, or the failed step
 * and its typed cause (a refused symlink, a git failure, a missing base). Keys are local only.
 */
export const makeWorkspacePreparationAnalytics = Effect.gen(function* () {
  const observe = yield* makeOperationAnalytics;
  const started = new Map<string, { startedAt: number; trigger: WorkspacePreparationTrigger }>();
  const base = (
    key: string,
    entry: { startedAt: number; trigger: WorkspacePreparationTrigger },
  ) => ({
    key: `worktree|${key}`,
    operationKind: "worktree-provision" as const,
    startedAt: entry.startedAt,
    trigger: entry.trigger,
  });
  return {
    start: (key: string, trigger: WorkspacePreparationTrigger) =>
      Effect.gen(function* () {
        const entry = { startedAt: yield* Clock.currentTimeMillis, trigger };
        rememberBounded(started, key, entry, 1_000);
        yield* observe({ ...base(key, entry), status: "active" });
      }),
    finish: (key: string, end: WorkspacePreparationEnd) =>
      Effect.gen(function* () {
        const entry = started.get(key);
        if (entry === undefined) return;
        started.delete(key);
        const finishedAt = yield* Clock.currentTimeMillis;
        if (end._tag !== "failed") {
          yield* observe({ ...base(key, entry), status: end._tag, finishedAt });
          return;
        }
        const { failureStep, platformMethod, platformReason, ...attribution } =
          workspacePreparationAttribution(end.error);
        yield* observe({
          ...base(key, entry),
          status: "failed",
          finishedAt,
          attribution,
          details: {
            ...(failureStep === undefined ? {} : { failureStep }),
            ...(platformMethod === undefined ? {} : { platformMethod }),
            ...(platformReason === undefined ? {} : { platformReason }),
          },
        });
      }),
  };
});
