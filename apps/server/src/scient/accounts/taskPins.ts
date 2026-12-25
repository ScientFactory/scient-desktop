/**
 * Scheduled tasks pinned to one sign-in, in its profile, on this computer, checked before each run.
 * A run signed out, out of reach of its site, or whose check failed waits on its pin (`waitingFor`)
 * for `taskResume.ts`, which replays it once per sign-in seen working after the wait began.
 */
import type {
  AccountNeedsYou,
  AccountSignInState,
  AccountSummary,
  BrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { loginUserKey } from "@t3tools/shared/scientLoginIdentity";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import {
  agentAccessOff,
  effectiveProfile,
  inScope,
  signedOutOnPurpose,
} from "./AccountDecisions.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { AccountsService } from "./AccountsService.ts";
import { awaitsPerson } from "./awaitPerson.ts";
import { lookBeforeRun } from "./checkAccounts.ts";
import {
  otherWays,
  pinBinds,
  pinInUse,
  PINNED_ELSEWHERE,
  pinnedAs,
  profileOf,
  samePin,
  stillPinned,
  taskNeedId,
  UNREADABLE_PIN,
  usernameOf,
  waitReason,
  WAITS_FOR_CHECK,
} from "./taskPinRules.ts";
import {
  withCredentialAnalytics,
  type CredentialEvents,
} from "../../telemetry/CredentialAnalytics.ts";
import {
  accountCredential,
  withAccountSignal,
} from "../../telemetry/AccountCredentialAnalytics.ts";

/** Worked; signed out; signed in but not allowed (or not the same sign-in); couldn't reach. */
export type PinClass = NonNullable<TaskPin["last"]>;

/** The wait a run's class leaves; a refused run owes no replay, and one that went through none. */
const waitFor = (found: PinClass): TaskPin["waitingFor"] =>
  found === "signed-out" ? "sign-in" : found === "unreachable" ? "computer" : undefined;

/**
 * The pin for a row as it is now, on this computer, made from `projectId`. Undefined for a row
 * with no username yet: its identity couldn't be checked at each run.
 */
export const pinFor = (
  scheduledTaskId: string,
  account: AccountSummary,
  environmentId: string,
  projectId: ProjectId | undefined,
  /** This sign-in alone, not any confirmed way into its account. */
  only = false,
): TaskPin | undefined =>
  usernameOf(account)
    ? {
        scheduledTaskId,
        ...pinnedAs(account),
        environmentId,
        ...(projectId === undefined ? {} : { projectId }),
        ...(only ? {} : { anyWay: true as const }),
      }
    : undefined;

export type PinVerdict =
  | { readonly class: Exclude<PinClass, "worked">; readonly reason: string }
  | { readonly class: "look"; readonly account: AccountSummary };

/** What can be told before any visit; `look` means only the site can say. */
export function pinVerdict(input: {
  readonly pin: TaskPin;
  readonly account: AccountSummary | undefined;
  readonly environmentId: string;
  readonly projectId: ProjectId;
  readonly agentAccess: boolean;
  readonly needsYou: ReadonlyArray<AccountNeedsYou>;
  readonly profiles: ReadonlyArray<BrowserProfileRecord>;
}): PinVerdict {
  const { pin, account } = input;
  const notAllowed = (reason: string) => ({ class: "not-allowed" as const, reason });
  if (pin.environmentId !== input.environmentId)
    return notAllowed("It is pinned to a sign-in on another computer.");
  if (account === undefined || account.details.kind !== "website")
    return notAllowed("Its sign-in was removed.");
  if (profileOf(account) !== pin.profileId)
    return notAllowed(`${account.name} moved to another browser profile.`);
  if (loginUserKey(pin.username) !== loginUserKey(usernameOf(account)))
    return notAllowed(`${account.name} now signs in as someone else.`);
  const { name } = account;
  if (!stillPinned(pin, account))
    return notAllowed(`${name} now signs in at another address of its site.`);
  if (agentAccessOff(input.agentAccess, account.controls.access))
    return notAllowed(`${account.name} is off for agents.`);
  if (!inScope(account.controls.scope, input.projectId))
    return notAllowed(`${account.name} isn't available in this task's project.`);
  const profile = effectiveProfile(input.profiles, pin.profileId);
  if (agentAccessOff(input.agentAccess, profile.access) || !inScope(profile.scope, input.projectId))
    return notAllowed(`${account.name} is in a browser profile this task can't use.`);
  const signedOut = { class: "signed-out" as const, reason: `${account.name} is signed out.` };
  if (input.needsYou.some((need) => need.needId === `sign-in:${account.accountId}`))
    return signedOut;
  if (signedOutOnPurpose(account.signIn)) return signedOut;
  return { class: "look", account };
}

/** A reachable page with no identity evidence cannot satisfy a named pin. */
export const lookClass = (state: AccountSignInState, unreachable: boolean): PinClass => {
  switch (state) {
    case "signed-in":
      return "worked";
    case "signed-out":
    case "needs-you":
    case "password-rejected":
    case "code-rejected":
      return "signed-out";
    case "limited":
      return "not-allowed";
    case "failed":
      return "unreachable";
    case "unknown":
      return unreachable ? "unreachable" : "not-allowed";
  }
};

/** The same record field for field: a run that changes nothing writes, and publishes, nothing. */
const sameRecord = (a: TaskPin, b: TaskPin) => {
  const keys = Object.keys(a) as Array<keyof TaskPin>;
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
  );
};

/** A run, or a trigger change, that would open Accounts while nobody can answer its dialog. */
export const AWAITS_PERSON: unique symbol = Symbol("AWAITS_PERSON");

/** The scheduler asks this before each run; a reason means the run doesn't go ahead. */
export class ScheduledRunGate extends Context.Service<
  ScheduledRunGate,
  {
    readonly beforeRun: (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">,
    ) => Effect.Effect<string | typeof AWAITS_PERSON | undefined>;
    /**
     * Whether the task has a pin, readable or not: a pinned task never becomes webhook-run, and
     * its occurrences never steer another prompt's turn.
     */
    readonly pinned?: (taskId: string) => Effect.Effect<boolean | typeof AWAITS_PERSON>;
    /** Runs a trigger edit as the task's only pin or trigger edit (`withTaskEdit`). */
    readonly withTaskEdit?: <A, E, R>(
      taskId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** A run `beforeRun` let through that then didn't start, paused meanwhile: its wait goes back. */
    readonly notStarted?: (taskId: string) => Effect.Effect<void>;
  }
>()("t3/scient/accounts/taskPins/ScheduledRunGate") {}

/**
 * Why a run didn't go ahead when its pin was read but the check itself then failed: it waits, it
 * never runs unchecked. The scheduler records it as the run's error; telemetry reads it as
 * `internal_error`.
 */
export const CHECK_FAILED =
  "Scient couldn't check this task's sign-in, so it didn't run. It runs once Scient can check it.";

/** The task whose save lets go of its account: its pin goes once that save is in. */
export const LettingGo = Context.Reference<string | undefined>(
  "t3/scient/accounts/taskPins/LettingGo",
  { defaultValue: () => undefined },
);

/** Why a pinned task can't be made webhook-run: a delivery it blocked could never be replayed. */
export const PINNED_WEBHOOK =
  "This task uses a pinned sign-in, and a webhook task can't. Unpin it first.";

/** What one run's check found, for its `credential.check`. */
export interface PinCheck {
  pin?: TaskPin;
  account?: AccountSummary | undefined;
  found?: PinClass | typeof AWAITS_PERSON | "unreadable" | "unpinned";
  looked?: boolean;
  /** The pin couldn't be read (the run goes ahead) or its check failed (the run waits). */
  errored?: boolean;
}

/** A check's `credential.check` fields; none for a task with no pin. */
export function pinCheckFields(
  check: PinCheck,
  runProceeds: boolean,
): CredentialEvents["credential.check"] | undefined {
  const looked = check.looked ?? false;
  if (check.errored) return { outcome: "error", verdict: "internal_error", looked, runProceeds };
  const fail = (verdict: CredentialEvents["credential.check"]["verdict"]) =>
    ({ outcome: "fail", verdict, looked, runProceeds }) as const;
  switch (check.found) {
    case undefined:
      return undefined;
    case AWAITS_PERSON:
      return fail("awaits_person");
    case "unreadable":
      return fail("unreadable");
    case "unpinned":
      return { outcome: "skipped", verdict: "not_allowed", looked, runProceeds };
    case "worked":
      return { outcome: "pass", verdict: "worked", looked, runProceeds };
    case "signed-out":
      return fail("signed_out");
    case "not-allowed":
      return fail("not_allowed");
    case "unreachable":
      return fail("unreachable");
  }
}

const SCHEDULED_SIGNAL = { raisedBy: "scheduled_task", detectedBy: "scheduled_check" } as const;

export const scheduledRunGateLayer = Layer.effect(
  ScheduledRunGate,
  Effect.gen(function* () {
    const accounts = yield* AccountsService;
    const environment = yield* ServerEnvironment;
    const broker = yield* PreviewAutomationBroker;
    /** The wait each task's run in its gate settled; a run holds its task's slot until it ends. */
    const settled = new Map<string, { readonly before: TaskPin; readonly after: TaskPin }>();
    /** Whether a run of `task` may use `row` and its profile with nobody there to ask. */
    const usable = (task: Pick<ScheduledTask, "projectId" | "threadId">, row: AccountSummary) => {
      const scope = {
        projectId: task.projectId,
        unattended: true,
        ...(task.threadId === null ? {} : { threadId: task.threadId }),
      };
      return Effect.all([
        accounts.authorizeUse(scope, { type: "account", accountId: row.accountId }),
        accounts.authorizeUse(scope, { type: "profile", profileId: profileOf(row) }),
      ]).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => !awaitsPerson(error),
          () => Effect.succeed(false),
        ),
      );
    };
    /** What one sign-in says of a run; `insteadOf` the chosen one, a look that never signs in. */
    const decideOn = Effect.fn("ScheduledRunGate.decideOn")(function* (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId">,
      pin: TaskPin,
      check: PinCheck,
      insteadOf?: AccountSummary,
    ) {
      const environmentId = yield* environment.getEnvironmentId;
      const currentVerdict = accounts.snapshot.pipe(
        Effect.map((snapshot) => {
          const account = snapshot.accounts.find((row) => row.accountId === pin.accountId);
          check.account = account;
          return pinVerdict({
            pin,
            account,
            environmentId,
            projectId: task.projectId,
            agentAccess: snapshot.agentAccess,
            needsYou: snapshot.needsYou ?? [],
            profiles: snapshot.profiles,
          });
        }),
      );
      const verdict = yield* currentVerdict;
      if (verdict.class !== "look") return verdict;
      // Nobody is there to answer an approval, so only what is allowed already is looked at.
      const unasked = {
        class: "not-allowed" as const,
        reason: `${verdict.account.name} or its browser profile asks before agents use it, and nobody is there to answer a scheduled run. Allow it in Accounts & secrets.`,
      };
      if (!(yield* usable(task, verdict.account))) return unasked;
      const look = yield* lookBeforeRun(verdict.account, environmentId, task.id, insteadOf).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provideService(PreviewAutomationBroker, broker),
      );
      check.looked = check.looked || look.looked;
      const found = lookClass(look.state, look.unreachable);
      const name = verdict.account.name;
      if (look.state === "unknown" && !look.unreachable)
        return {
          class: "not-allowed" as const,
          stops: true,
          awaiting: look.unverified ? ("identity" as const) : ("check" as const),
          reason: look.unverified
            ? `Couldn't verify the pinned account on ${name}. Sign in with the saved login in its profile or change the pin.`
            : `Couldn't check the sign-in on ${name}.`,
        };
      if (found === "worked") {
        const current = yield* currentVerdict;
        if (current.class !== "look") return current;
        return (yield* usable(task, current.account)) ? { class: "worked" as const } : unasked;
      }
      return {
        class: found,
        stops: found === "not-allowed",
        reason:
          found === "unreachable"
            ? `Scient couldn't reach ${name} from this computer, so it waits. The sign-in is not affected.`
            : found === "not-allowed"
              ? `${name} is limiting access from this network.`
              : `${name} is signed out.`,
      };
    });
    /**
     * The chosen sign-in, with its one renewal. When it is signed out, out of reach or not this
     * run's to use, and the person allowed any way into the account, the others already signed in
     * that it may use: looked at, never signed in to. `using`: the one seen to be that person.
     * Someone else in the chosen one, or nobody certain, stops the run whatever else is saved.
     */
    const decide = Effect.fn("ScheduledRunGate.decide")(function* (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId">,
      pin: TaskPin,
      check: PinCheck,
    ) {
      const chosen = yield* decideOn(task, pin, check);
      const account = check.account;
      if (account === undefined) return chosen;
      if (!pin.anyWay || pin.environmentId !== (yield* environment.getEnvironmentId)) return chosen;
      if (chosen.class === "worked" || ("stops" in chosen && chosen.stops)) return chosen;
      for (const way of otherWays(pin, yield* accounts.snapshot)) {
        const state = way.signIn?.state;
        if (state !== undefined && state !== "signed-in" && state !== "unknown") continue;
        const using = pinnedAs(way);
        const found = yield* decideOn(task, { ...pin, ...using }, check, account);
        if (found.class !== "worked") continue;
        if (pinInUse({ ...pin, using }, yield* accounts.snapshot) === undefined) continue;
        return { ...found, using };
      }
      check.account = account;
      return chosen;
    });
    const nowIso = Clock.currentTimeMillis.pipe(
      Effect.map((ms) => DateTime.formatIso(DateTime.makeUnsafe(ms))),
    );
    /** The one Needs you of a task whose wait no sign-in entry covers; its Sign in repairs it. */
    const taskNeed = (
      task: Pick<ScheduledTask, "id" | "threadId" | "title">,
      accountId: TaskPin["accountId"],
      detail: string,
    ) =>
      accounts
        .setNeedsYou({
          needId: taskNeedId(task.id),
          name: task.title.slice(0, 120).trim(),
          detail: detail.slice(0, 200).trim(),
          action: "sign-in",
          accountId,
          ...(task.threadId === null ? {} : { threadId: task.threadId }),
        })
        .pipe(withAccountSignal(accountId, SCHEDULED_SIGNAL));
    /**
     * A check that failed leaves its pin waiting, so a later sign-in replays the run. Best effort:
     * the failure may be Accounts itself. A wait already kept keeps its own reason and its ask.
     */
    const waitOnFailedCheck = Effect.fn("ScheduledRunGate.waitOnFailedCheck")(function* (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">,
    ) {
      const at = yield* nowIso;
      let started: TaskPin | undefined;
      yield* accounts.updateTaskPin(task.id, (current) => {
        if (current === undefined || !pinBinds(current, task.projectId)) return current;
        if (current.waiting !== undefined) return current;
        const { replayedFor: _used, ...rest } = current;
        started = { ...rest, waiting: at, waitingFor: "check" };
        return started;
      });
      if (started !== undefined) yield* taskNeed(task, started.accountId, WAITS_FOR_CHECK);
    }, Effect.exit);
    const checkPinned = Effect.fn("ScheduledRunGate.checkPinned")(function* (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">,
      pin: TaskPin,
      check: PinCheck,
    ) {
      const verdict = yield* decide(task, pin, check);
      check.found = verdict.class;
      const waitingFor =
        "awaiting" in verdict && verdict.awaiting !== undefined
          ? verdict.awaiting
          : waitFor(verdict.class);
      const at = yield* nowIso;
      let asked = false;
      let matched = false;
      let removed = false;
      let settledNow: { readonly before: TaskPin; readonly after: TaskPin } | undefined;
      // A wait counts from the first such run and names the latest reason; any other run settles
      // it, and with it the sign-in a replay used. Only onto the pin this verdict was about: a
      // repin meanwhile keeps its own. A run that changes nothing writes nothing.
      yield* accounts.updateTaskPin(task.id, (current) => {
        if (current === undefined) {
          removed = true;
          return current;
        }
        if (!samePin(current, pin)) return current;
        matched = true;
        // A sign-in wait a sign-in answered, whose replay found it signed out again, is a new
        // wait: that sign-in settled its entry, so it asks anew, once. Any other wait asked already.
        // Only the replay itself, which read the claim: another run still in its gate when the
        // sign-in came decided on what it saw before.
        const answered =
          waitingFor === "sign-in" &&
          waitReason(current) === "sign-in" &&
          pin.replayedFor !== undefined &&
          current.replayedFor === pin.replayedFor;
        asked = waitingFor !== undefined && waitReason(current) === waitingFor && !answered;
        const { waiting, waitingFor: _was, replayedFor, using: checked, ...rest } = current;
        const since = answered ? undefined : waiting;
        // Only a check that worked changes what runs use: a run going on keeps what was checked.
        const using = verdict.class === "worked" ? "using" in verdict && verdict.using : checked;
        const next: TaskPin = {
          ...rest,
          last: verdict.class,
          ...(using ? { using } : {}),
          ...(waitingFor === undefined
            ? {}
            : {
                waiting: since ?? at,
                waitingFor,
                ...(since === undefined || replayedFor === undefined ? {} : { replayedFor }),
              }),
        };
        if (sameRecord(current, next)) return current;
        if (waitingFor === undefined && current.waiting !== undefined)
          settledNow = { before: current, after: next };
        return next;
      });
      if (removed) {
        // Nothing there, or something that doesn't read, which is never leave to run.
        const unreadable = (yield* accounts.taskPinOf(task.id)) === "unreadable";
        check.found = unreadable ? "unreadable" : "unpinned";
        return unreadable ? UNREADABLE_PIN : undefined;
      }
      if (!matched) {
        check.found = "not-allowed";
        return "The pinned sign-in changed during the check. Run the task again.";
      }
      if (settledNow !== undefined) settled.set(task.id, settledNow);
      // Asked once per wait: a Dismiss holds until the task waits anew or for another reason.
      if (
        verdict.class !== "worked" &&
        "awaiting" in verdict &&
        verdict.awaiting !== undefined &&
        !asked
      )
        yield* taskNeed(task, pin.accountId, verdict.reason);
      if (waitingFor === "computer" && !asked)
        yield* taskNeed(
          task,
          pin.accountId,
          `Waiting to reach ${
            (yield* accounts.snapshot).accounts.find((row) => row.accountId === pin.accountId)
              ?.name ?? "its site"
          } from this computer`,
        );
      if (verdict.class === "signed-out" && !asked)
        yield* accounts
          .setNeedsYou({
            needId: `sign-in:${pin.accountId}`,
            name:
              (yield* accounts.snapshot).accounts.find((row) => row.accountId === pin.accountId)
                ?.name ?? "Sign-in",
            detail: "Waiting for you to sign in",
            action: "sign-in",
            accountId: pin.accountId,
            ...(task.threadId === null ? {} : { threadId: task.threadId }),
          })
          .pipe(withAccountSignal(pin.accountId, SCHEDULED_SIGNAL));
      return verdict.class === "worked" ? undefined : verdict.reason;
    });
    const checkBeforeRun = Effect.fn("ScheduledRunGate.check")(function* (
      task: Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">,
      check: PinCheck,
    ) {
      settled.delete(task.id);
      // Both kinds in one read, after the saved state loaded: a cold start knows its pins. Accounts
      // that can't be read at all let the run go: every sign-in and profile it would use is
      // refused at use (`authorize`, `authorizeUse`, `forSession`) behind the same store.
      // Never between a task's save and its account's (`saveTaskAs`).
      const pin = yield* accounts.withTaskEdit(task.id, accounts.taskPinOf(task.id)).pipe(
        Effect.catchIf(awaitsPerson, () => Effect.succeed(AWAITS_PERSON)),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                check.errored = true;
              }).pipe(
                Effect.andThen(
                  Effect.logWarning("Scheduled run couldn't read its pin", {
                    taskId: task.id,
                    cause,
                  }),
                ),
                Effect.as(undefined),
              ),
        ),
      );
      if (pin === AWAITS_PERSON || pin === "unreadable") {
        check.found = pin;
        return pin === AWAITS_PERSON ? AWAITS_PERSON : UNREADABLE_PIN;
      }
      if (pin === undefined) return undefined;
      check.pin = pin;
      if (!pinBinds(pin, task.projectId)) {
        check.found = "not-allowed";
        return PINNED_ELSEWHERE;
      }
      // A pin read, then a check that fails, a defect included, can't vouch for it: the run waits.
      return yield* checkPinned(task, pin, check).pipe(
        Effect.catchIf(awaitsPerson, () =>
          Effect.sync((): typeof AWAITS_PERSON => {
            check.found = AWAITS_PERSON;
            return AWAITS_PERSON;
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                check.errored = true;
              }).pipe(
                Effect.andThen(
                  Effect.logWarning("Scheduled run check failed", { taskId: task.id, cause }),
                ),
                Effect.andThen(waitOnFailedCheck(task)),
                Effect.as(CHECK_FAILED),
              ),
        ),
      );
    });
    // Back onto the pin exactly as this gate left it; a write since then keeps its own.
    const notStarted = Effect.fn("ScheduledRunGate.notStarted")(function* (taskId: string) {
      const run = settled.get(taskId);
      if (run === undefined) return;
      settled.delete(taskId);
      const { waiting, waitingFor, replayedFor } = run.before;
      yield* accounts
        .updateTaskPin(taskId, (current) =>
          current === undefined || !sameRecord(current, run.after)
            ? current
            : {
                ...current,
                ...(waiting === undefined ? {} : { waiting }),
                ...(waitingFor === undefined ? {} : { waitingFor }),
                ...(replayedFor === undefined ? {} : { replayedFor }),
              },
        )
        .pipe(Effect.ignore);
    });
    return ScheduledRunGate.of({
      beforeRun: Effect.fn("ScheduledRunGate.beforeRun")(function* (
        task: Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">,
      ) {
        const check: PinCheck = {};
        const answer = yield* checkBeforeRun(task, check);
        const fields = pinCheckFields(check, answer === undefined);
        // Before its pin or row is read, a check is about no known sign-in: its verdict only.
        if (fields !== undefined)
          yield* withCredentialAnalytics((credentials) =>
            credentials.record(
              "credential.check",
              check.account === undefined ? undefined : accountCredential(check.account),
              fields,
            ),
          );
        return answer;
      }),
      notStarted,
      withTaskEdit: accounts.withTaskEdit,
      // Unreadable Accounts counts as pinned: the change can wait, a lost replay can't.
      pinned: Effect.fn("ScheduledRunGate.pinned")(function* (taskId) {
        if ((yield* LettingGo) === taskId) return false;
        return yield* accounts.taskPinOf(taskId).pipe(
          Effect.map((pin): boolean | typeof AWAITS_PERSON => pin !== undefined),
          Effect.catchIf(awaitsPerson, () => Effect.succeed(AWAITS_PERSON)),
          Effect.orElseSucceed(() => true),
        );
      }),
    });
  }),
);
