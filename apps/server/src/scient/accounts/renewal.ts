import {
  GOOGLE_SITE,
  type AccountId,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  hasSavedSignIn,
  loginHeld,
  loginIndex,
  restoresAlone,
  signInStopped,
} from "@t3tools/shared/scientAccountSignIn";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { siteUnder } from "@t3tools/shared/scientSiteMatch";
import * as Cause from "effect/Cause";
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
import { checkAddress } from "./checkAddress.ts";
import { mayAskCode, personActive, type SignInFactor } from "./signInCodes.ts";
import { signedOutHere } from "./signOuts.ts";
import { pinBinds, waitReason } from "./taskPinRules.ts";

/** One row a turn, so the sites never see a burst of visits from this computer. */
const TURN = "10 minutes";
/** A row last seen working this long ago is due a look. */
const DUE_MS = 24 * 60 * 60 * 1000;
/** A university found signed out that Scient can sign back in to alone is tried this often. */
const RESTORE_MS = 60 * 60 * 1000;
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
 * The rows due a turn, used ones first, then the longest unseen: a stop that lifted (`loginHeld`),
 * a row a day past being seen working or renewed, a university in `restoring` an hour past renewal.
 * Any other look never dates a row, or each look would put its renewal off.
 */
export function dueRenewals(
  accounts: ReadonlyArray<AccountSummary>,
  now: number,
  renewedAt: Readonly<Record<string, string>>,
  restoring: ReadonlySet<string> = new Set(),
) {
  const logins = loginIndex(accounts);
  const due = (account: AccountSummary) => {
    if (loginHeld(account, logins.of(account).newest, now)) return false;
    const renewed = renewedOf(account, renewedAt);
    const { signIn } = account;
    if (signIn === undefined) return account.lastUsedAt !== undefined && now - renewed >= DUE_MS;
    if (signInStopped(signIn) && renewed < Date.parse(signIn.at)) return true;
    // Signed out on purpose, a turn would do nothing.
    if (signedOutOnPurpose(signIn)) return false;
    if (signIn.state === "signed-in")
      return now - Math.max(Date.parse(signIn.at), renewed) >= DUE_MS;
    return now - renewed >= (restoring.has(account.accountId) ? RESTORE_MS : DUE_MS);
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
 * What a turn's row is looked at for: an ended university session Scient can open again alone, a
 * row found signed out while nobody was there, a pinned task's wait, or its own renewal.
 */
const LANES = ["ended", "waiting", "pinned", "due"] as const;
type RenewalLane = (typeof LANES)[number];

/**
 * This turn's rows, a row in its first lane only; `lookOnly` with nobody at a window for a row that
 * may send a code. Lanes take turns from the one after the last (`lastLane`), so rows that keep
 * coming back in one never hold up another. Auto-renew off: only looks.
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
  /** The lane the last turn's row came from. */
  readonly lastLane?: RenewalLane | undefined;
}) {
  // Judged across the login's copies, as the engine does: a hold on any copy holds them all, and
  // one keeping a single session is only looked at, since signing in would end the person's own.
  const logins = loginIndex(input.accounts);
  /** Rows that keep coming back take turns: the one renewed longest ago first. */
  const longestWaiting = (a: AccountSummary, b: AccountSummary) => {
    const [left, right] = [renewedOf(a, input.renewedAt), renewedOf(b, input.renewedAt)];
    return left === right ? 0 : left < right ? -1 : 1;
  };
  // A deferred row stays waiting through a look that couldn't tell (the site unreachable).
  const waiting =
    input.personActive && input.renewAutomatically
      ? input.accounts
          .toSorted(longestWaiting)
          .filter(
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
        checkAddress(account) !== undefined &&
        !loginHeld(account, logins.of(account).newest, input.now) &&
        (renewed < Date.parse(since) || input.now - renewed >= PIN_WAIT_LOOK_MS)
      );
    })
    // A browser that can't be reached records no turn, so the same row wins again, but only until
    // `MOST_MISSES` records one.
    .toSorted(longestWaiting);
  const restoring = new Set(
    input.accounts
      .filter(
        (account) =>
          account.signIn?.state === "signed-out" &&
          universityDetails(account.details) !== undefined &&
          restoresAlone(
            account,
            {
              accounts: input.accounts,
              renewAutomatically: input.renewAutomatically,
              signInFactors: input.factors,
            },
            input.now,
          ),
      )
      .map(({ accountId }) => accountId as string),
  );
  const due = dueRenewals(input.accounts, input.now, input.renewedAt, restoring);
  const ended = due.filter(({ accountId }) => restoring.has(accountId)).toSorted(longestWaiting);
  const lanes: Record<RenewalLane, ReadonlyArray<AccountSummary>> = {
    ended,
    waiting,
    pinned: pinWaited,
    due,
  };
  const next = input.lastLane === undefined ? 0 : LANES.indexOf(input.lastLane) + 1;
  const laneOf = new Map<AccountSummary, RenewalLane>();
  for (const lane of LANES)
    for (const account of lanes[lane]) if (!laneOf.has(account)) laneOf.set(account, lane);
  const rows = [...LANES.slice(next), ...LANES.slice(0, next)].flatMap((lane) =>
    lanes[lane].filter((account) => laneOf.get(account) === lane),
  );
  return rows.map((account) => {
    const kept = logins.of(account).oneSession;
    const away = !input.personActive && mayAskCode(input.factors[account.accountId]);
    return {
      account,
      // A task may wait on a password never used here: its first look never types it.
      lookOnly: !input.renewAutomatically || kept || away || !worthChecking(account),
      defers: input.renewAutomatically && !kept,
      lane: laneOf.get(account)!,
    };
  });
}

const ERROR_KINDS = new Set(["TypeError", "RangeError", "ReferenceError", "SyntaxError"]);
/** A frame in a file on this computer: `at name (/path/file.ts:1:2)` or `at file:///path/file.ts:1:2`. */
const CODE_FRAME =
  /^\s+at (?:.* \()?(?:file:\/\/|node:|\/|[A-Z]:[\\/])[^()?#]*?([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/u;

/**
 * What broke, for the trace: a known kind of error and the code files it passed through. Never the
 * message, which can quote a page's address, and which opens the stack.
 */
export const crashSite = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  if (!(error instanceof Error)) return "unknown";
  const stack = error.stack ?? "";
  const message = stack.indexOf(error.message);
  const frames =
    message === -1
      ? []
      : stack
          .slice(message + error.message.length)
          .split("\n")
          .slice(1);
  const files = frames.flatMap((frame) => CODE_FRAME.exec(frame)?.[1] ?? []);
  return [ERROR_KINDS.has(error.name) ? error.name : "Error", ...files.slice(0, 4)].join(" ");
};

/**
 * A defect ends only what it broke. `Effect.ignore` lets one through, and it would end the loop, and
 * with it every renewal, until the server restarts.
 */
const survives = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      (Cause.hasDies(cause) || Cause.hasInterrupts(cause)
        ? Effect.logWarning(`A sign-in renewal broke: ${crashSite(cause)}`)
        : Effect.void
      ).pipe(Effect.as(undefined)),
    ),
  );

/**
 * Keeps sign-ins alive from the server, whether or not a window is open: each turn looks at the
 * most overdue row in its own profile and, if signed out, signs in once as Scient's own upkeep.
 * Each completed turn is recorded on the row, so the schedule survives restarts; a browser that
 * can't be reached, or a row whose look breaks, is tried again next turn, a few times.
 */
export const accountRenewalLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment;
    const services = yield* Effect.context<
      AccountsService | PreviewAutomationBroker | ScheduledTaskService
    >();
    const misses = new Map<AccountId, number>();
    let lastLane: RenewalLane | undefined;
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
        lastLane,
      });
      for (const { account, lookOnly, defers, lane } of rows) {
        if (yield* signedOutHere(account)) continue;
        lastLane = lane;
        const environmentId = yield* environment.getEnvironmentId;
        const seen = yield* survives(renewAccount(account, environmentId, lookOnly));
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
    }).pipe(survives, Effect.withSpan("AccountsRenewal.turn"));
    yield* forkParked(
      Effect.sleep(TURN).pipe(
        Effect.andThen(turn),
        Effect.forever,
        Effect.provideContext(services),
      ),
    );
  }),
);
