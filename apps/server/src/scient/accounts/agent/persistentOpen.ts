import {
  type AccountsError,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts";
import { Effect } from "effect";
import { AccountsService, fail, type AccountSessionScope } from "../AccountsService.ts";
import { isChromeProfileId } from "../../browser/ChromeTabs.ts";
import { UNKNOWN_RUN, UNKNOWN_RUN_REFUSAL } from "../taskPinRules.ts";

const bindingKey = (parts: ReadonlyArray<string | undefined>) => JSON.stringify(parts);

export interface PersistentOpen {
  readonly scientPersistentKey?: string;
}

const supported = (id: string) => id !== INCOGNITO_BROWSER_PROFILE_ID && !isChromeProfileId(id);

/** Resolve the job once, before a profile list, approval or browser operation can suspend. */
const keyFor = Effect.fn("AccountsAgent.keyFor")(function* (scope: AccountSessionScope) {
  const task = scope.scheduledTaskId;
  // This marker denies permission when a run can't be identified. It's never a durable task id.
  if (task === UNKNOWN_RUN) return undefined;
  // A scheduled task's preflight has no project attached. Its execution must resolve the same key.
  if (task) return (profileId: string) => "task:" + bindingKey([task, profileId]);
  const selfJob =
    scope.selfJob ??
    (scope.runId
      ? (yield* (yield* AccountsService).signInAttempts).privateSignIns.jobTag(scope)
      : undefined);
  return selfJob
    ? (profileId: string) => bindingKey(["self", scope.projectId, selfJob, profileId])
    : undefined;
});

/** A job's account reads cannot fall back to an unbound private or external browser. */
export const accountReadBindings = Effect.fn("AccountsAgent.readBindings")(function* (
  scope: AccountSessionScope,
) {
  const key = yield* keyFor(scope);
  return {
    keyed: key !== undefined,
    forProfile: (profileId: string): Effect.Effect<PersistentOpen, AccountsError> => {
      if (scope.scheduledTaskId === UNKNOWN_RUN)
        return Effect.fail(fail("denied", UNKNOWN_RUN_REFUSAL));
      if (!key) return Effect.succeed({});
      if (!supported(profileId))
        return Effect.fail(fail("denied", "This job needs a persistent Scient browser profile."));
      return Effect.succeed({ scientPersistentKey: key(profileId) });
    },
  };
});

/**
 * Server-only. The durable store is local to this environment. A key never chooses or authorizes
 * a profile. Compute it after Accounts chooses one, including on a resumed paper job.
 */
export const persistentOpen = Effect.fn("AccountsAgent.persistentOpen")(function* (
  scope: AccountSessionScope,
  selected?: string,
): Effect.fn.Return<PersistentOpen, never, AccountsService> {
  const profileId = selected ?? DEFAULT_BROWSER_PROFILE_ID;
  if (!supported(profileId)) return {};
  const key = yield* keyFor(scope);
  return key ? { scientPersistentKey: key(profileId) } : {};
});
