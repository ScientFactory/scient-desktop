import {
  GOOGLE_SITE,
  type AccountId,
  type AccountSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import {
  hasSavedSignIn,
  loginHeld,
  loginIndex,
  signInStopped,
} from "@t3tools/shared/scientAccountSignIn";
import { siteUnder } from "@t3tools/shared/scientSiteMatch";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { signedOutOnPurpose } from "./AccountDecisions.ts";
import { AccountsService } from "./AccountsService.ts";
import { recordRenewal } from "./agent/guardedSignIn.ts";
import { renewAccount, worthChecking } from "./checkAccounts.ts";
import { mayAskCode, personActive, type SignInFactor } from "./signInCodes.ts";
import { signedOutHere } from "./signOuts.ts";
import { pinBinds, waitReason } from "./taskPinRules.ts";

/** One row a turn, so the sites never see a burst of visits from this computer. */
const TURN = "10 minutes";
/** A row last seen this long ago is due a look. */
const DUE_MS = 24 * 60 * 60 * 1000;
/** Turns in a row the browser couldn't be reached for a row before it waits its day. */
const MOST_MISSES = 3;
/** A row a scheduled task waits on for this computer or a check is looked at again this often. */
const PIN_WAIT_LOOK_MS = 60 * 60 * 1000;

/** Google answers for its own sessions, and refuses sign-ins it didn't see a person make. */
const googleRow = (account: AccountSummary) =>
  account.details.kind === "website" &&
  account.details.sites.some((site) => siteUnder(site, GOOGLE_SITE));
const renewedOf = (account: AccountSummary, renewedAt: Readonly<Record<string, string>>) =>
  Date.parse(renewedAt[account.accountId] ?? "") || Number.NEGATIVE_INFINITY;

/**
 * For each row a pinned task waits on to reach its site or for a check, when the latest such wait
 * began: the look that finds the row signed in is what resumes the task (`taskResume.ts`). A task
 * that is paused, gone, or no longer bound by its pin wouldn't replay, so its wait asks no look.
 */
export function pinWaitsOf(
  pins: ReadonlyArray<TaskPin>,
  tasks: ReadonlyArray<Pick<ScheduledTask, "id" | "enabled" | "projectId">>,
) {
  const since: Record<string, string> = {};
  for (const pin of pins) {
    const reason = waitReason(pin);
    if (reason !== "computer" && reason !== "check") continue;
    const task = tasks.find((candidate) => candidate.id === pin.scheduledTaskId);
    if (task === undefined || !task.enabled || !pinBinds(pin, task.projectId)) continue;
    const kept = since[pin.accountId];
    if (kept === undefined || Date.parse(pin.waiting!) > Date.parse(kept))
      since[pin.accountId] = pin.waiting!;
  }
  return since;
}

/**
 * The rows due a turn, most overdue first. A row whose login any copy holds (`loginHeld`) isn't
 * due; one whose own stop has lifted is due at once unless renewal tried it since; any other a day
 * after its own last look or renewal, or, never seen, once used. Google is left to Google. Rows
 * with uses come first, then the longest unseen.
 */
export function dueRenewals(
  accounts: ReadonlyArray<AccountSummary>,
  now: number,
  renewedAt: Readonly<Record<string, string>>,
) {
  const logins = loginIndex(accounts);
  const due = (account: AccountSummary) => {
    if (loginHeld(account, logins.of(account).newest, now)) return false;
    const renewed = renewedOf(account, renewedAt);
    const { signIn } = account;
    if (signIn === undefined) return account.lastUsedAt !== undefined && now - renewed >= DUE_MS;
    if (signInStopped(signIn) && renewed < Date.parse(signIn.at)) return true;
    return now - Math.max(Date.parse(signIn.at), renewed) >= DUE_MS;
  };
  return accounts
    .filter(
      (account) =>
        account.details.kind === "website" &&
        !googleRow(account) &&
        worthChecking(account) &&
        due(account),
    )
    .toSorted(
      (a, b) =>
        Number(b.lastUsedAt !== undefined) - Number(a.lastUsedAt !== undefined) ||
        (a.signIn?.at ?? "").localeCompare(b.signIn?.at ?? ""),
    );
}

/**
 * This turn's rows; `lookOnly` with nobody at a window for a row that may send a code. Rows found
 * signed out go first once someone is back, then one row a task waits on (`pinWaits`, ahead of due
 * renewals unless the last turn went to one: `pinWaitedLast`). Auto-renew off: only looks.
 */
export function renewalTurn(input: {
  readonly accounts: ReadonlyArray<AccountSummary>;
  readonly now: number;
  readonly renewedAt: Readonly<Record<string, string>>;
  readonly deferred: ReadonlySet<string>;
  readonly personActive: boolean;
  /** The second step each row's last sign-in met (`signInFactors`). */
  readonly factors: Readonly<Record<string, SignInFactor>>;
  readonly renewAutomatically: boolean;
  /** `pinWaitsOf` the task pins. */
  readonly pinWaits?: Readonly<Record<string, string>>;
  /** The last turn went to a row a pinned task waits on. */
  readonly pinWaitedLast?: boolean;
}) {
  // Judged across the login's copies, as the engine does: a hold on any copy holds them all, and
  // one keeping a single session is only looked at, since signing in would end the person's own.
  const logins = loginIndex(input.accounts);
  // A deferred row stays waiting through a look that couldn't tell (the site unreachable).
  const waiting =
    input.personActive && input.renewAutomatically
      ? input.accounts.filter(
          (account) =>
            input.deferred.has(account.accountId) &&
            (account.signIn?.state === "signed-out" ||
              account.signIn?.state === "unknown" ||
              account.signIn?.state === "needs-you") &&
            !loginHeld(account, logins.of(account).newest, input.now) &&
            !logins.of(account).oneSession,
        )
      : [];
  const pinWaited = input.accounts
    .filter((account) => {
      const since = input.pinWaits?.[account.accountId];
      if (since === undefined) return false;
      const renewed = renewedOf(account, input.renewedAt);
      return (
        account.details.kind === "website" &&
        !googleRow(account) &&
        worthChecking(account) &&
        !loginHeld(account, logins.of(account).newest, input.now) &&
        (renewed < Date.parse(since) || input.now - renewed >= PIN_WAIT_LOOK_MS)
      );
    })
    // A browser that can't be reached records no turn, so the same row wins again, but only until
    // `MOST_MISSES` records one.
    .toSorted((a, b) => {
      const [left, right] = [renewedOf(a, input.renewedAt), renewedOf(b, input.renewedAt)];
      return left === right ? 0 : left < right ? -1 : 1;
    })
    .slice(0, 1);
  const due = dueRenewals(input.accounts, input.now, input.renewedAt);
  const listed = new Set<string>();
  const rows = [
    ...waiting,
    ...(input.pinWaitedLast === true ? [...due, ...pinWaited] : [...pinWaited, ...due]),
  ].filter((account) => !listed.has(account.accountId) && listed.add(account.accountId));
  return rows.map((account) => {
    const kept = logins.of(account).oneSession;
    const away = !input.personActive && mayAskCode(input.factors[account.accountId]);
    return {
      account,
      lookOnly: !input.renewAutomatically || kept || away,
      defers: input.renewAutomatically && !kept,
      /** Listed for a pinned task's wait, not for its own renewal. */
      ...(pinWaited.includes(account) && !waiting.includes(account) ? { pinWait: true } : {}),
    };
  });
}

/**
 * Keeps sign-ins alive from the server, whether or not a window is open: each turn looks at the
 * most overdue row in its own profile and, if signed out, signs in once as Scient's own upkeep.
 * Each completed turn is recorded on the row, so the schedule survives restarts; a browser that
 * can't be reached is tried again next turn, a few times.
 */
export const accountRenewalLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment;
    const services = yield* Effect.context<
      AccountsService | PreviewAutomationBroker | ScheduledTaskService
    >();
    const misses = new Map<AccountId, number>();
    /** The last turn went to a row a pinned task waits on: the next gives a due renewal its turn. */
    let pinWaitedLast = false;
    /** Rows whose signed-out spell already reported that the setting stopped their renewal. */
    const blocked = new Set<AccountId>();
    const turn = Effect.gen(function* () {
      const accounts = yield* AccountsService;
      // Unattended: never opens a store whose key would ask the person. Closed, the turn waits for
      // the change its first foreground use publishes (at most a turn) and asks again.
      while (!(yield* accounts.openWithoutPrompt))
        yield* accounts.changes.pipe(Stream.take(1), Stream.runDrain, Effect.timeoutOption(TURN));
      const snapshot = yield* accounts.snapshot;
      const now = yield* Clock.currentTimeMillis;
      const renewAutomatically = yield* accounts.renewAutomatically;
      const pins = yield* accounts.taskPins;
      const pinWaits = pins.some((pin) => pin.waiting !== undefined)
        ? pinWaitsOf(pins, (yield* (yield* ScheduledTaskService).list()).tasks)
        : {};
      const rows = renewalTurn({
        accounts: snapshot.accounts,
        now,
        renewedAt: yield* accounts.renewedAt,
        deferred: new Set(yield* accounts.deferredRenewals),
        personActive: yield* personActive,
        factors: yield* accounts.signInFactors,
        renewAutomatically,
        pinWaits,
        pinWaitedLast,
      });
      for (const { account, lookOnly, defers, pinWait } of rows) {
        if (yield* signedOutHere(account)) continue;
        pinWaitedLast = pinWait === true;
        const seen = yield* renewAccount(account, yield* environment.getEnvironmentId, lookOnly);
        // Found signed out with a password it would have typed: the person's setting stopped it,
        // once per signed-out spell. Nothing was sent, so it is no attempt.
        if (
          !renewAutomatically &&
          seen === "signed-out" &&
          hasSavedSignIn(account) &&
          !signedOutOnPurpose(account.signIn)
        ) {
          if (!blocked.has(account.accountId))
            yield* recordRenewal(
              account,
              { trigger: "background", outcome: "blocked_by_policy" },
              false,
            );
          blocked.add(account.accountId);
        } else if (seen !== undefined && seen !== "unknown") blocked.delete(account.accountId);
        const looked = seen !== undefined;
        const after = (yield* accounts.snapshot).accounts.find(
          (row) => row.accountId === account.accountId,
        );
        // Kept until a turn with someone there settles it: a look that couldn't be made, or
        // couldn't tell (unreachable, unclear), keeps it.
        // Looked at only, or signed in with nobody there and left needing them (a code box the
        // saved key isn't known to answer): first once someone is back.
        if (
          defers &&
          ((lookOnly && after?.signIn?.state === "signed-out") ||
            (!lookOnly && after?.signIn?.state === "needs-you" && !(yield* personActive)))
        )
          yield* accounts.setRenewalDeferred(account.accountId, true);
        else if (!lookOnly && looked && seen !== "unknown")
          yield* accounts.setRenewalDeferred(account.accountId, false);
        const missed = looked ? 0 : (misses.get(account.accountId) ?? 0) + 1;
        if (missed > 0 && missed < MOST_MISSES) misses.set(account.accountId, missed);
        else {
          misses.delete(account.accountId);
          // Dated when the turn began, so a stop this turn recorded still gets its own retry.
          yield* accounts.renewed(account.accountId, DateTime.formatIso(DateTime.makeUnsafe(now)));
        }
        return;
      }
    }).pipe(Effect.ignore, Effect.withSpan("AccountsRenewal.turn"));
    yield* forkParked(
      Effect.sleep(TURN).pipe(
        Effect.andThen(turn),
        Effect.forever,
        Effect.provideContext(services),
      ),
    );
  }),
);
