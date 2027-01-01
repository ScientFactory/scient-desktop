/** What a task pin allows, read wherever an account is used: the scheduler and Accounts alike. */
import {
  confirmedWays,
  connectorService,
  servicesOf,
  signInAddress,
  type IdentityConnector,
} from "@t3tools/shared/scientAccountIdentity";
import { pageIdentityContradicts } from "@t3tools/shared/scientAccountSignIn";
import { sitesNest, siteUnder } from "@t3tools/shared/scientSiteMatch";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type {
  AccountSummary,
  AccountTarget,
  AccountNeedsYou,
  AccountSet,
  AccountSignInState,
  AccountTaskPin,
  AccountWayRef,
} from "@t3tools/contracts/scient/accounts";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { loginUserKey, loginSiteKey } from "@t3tools/shared/scientLoginIdentity";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { authorizationDecision, isGoogleSessionRow } from "./AccountDecisions.ts";
import { TaskPin } from "./AccountPersistence.ts";
import { checkAddress } from "./checkAddress.ts";

export const profileOf = (account: AccountSummary) =>
  ("profileId" in account.details ? account.details.profileId : undefined) ??
  DEFAULT_BROWSER_PROFILE_ID;

export const usernameOf = (account: AccountSummary) =>
  account.details.kind === "website" ? account.details.username : undefined;

/** The one sign-in a pin or its `using` names, as `row` is now. */
export const pinnedAs = (row: AccountSummary) => ({
  accountId: row.accountId,
  profileId: profileOf(row),
  username: usernameOf(row) ?? "",
  ...(row.details.kind === "website"
    ? { address: signInAddress(row.details), sites: siteKeys(row.details) }
    : {}),
});
type PinnedSignIn = NonNullable<TaskPin["using"]>;

const siteKeys = ({ sites }: { readonly sites: ReadonlyArray<string> }) =>
  sites.map((site) => loginSiteKey(site) ?? site);

/** Whether `row` still is the sign-in `pin` names. It may open more sites since, never others. */
export const stillPinned = (
  pin: PinnedSignIn,
  row: AccountSummary | undefined,
): row is AccountSummary => {
  if (row?.details.kind !== "website") return false;
  const sites = siteKeys(row.details);
  return (
    row.accountId === pin.accountId &&
    profileOf(row) === pin.profileId &&
    loginUserKey(pin.username) === loginUserKey(usernameOf(row)) &&
    (pin.address === undefined || pin.address === signInAddress(row.details)) &&
    (pin.sites ?? []).every((site) => sites.includes(site))
  );
};

/** Whether the task is still in the project it was pinned in. Moved since, it runs as nobody. */
export const pinBinds = (pin: TaskPin, projectId: ProjectId | undefined) =>
  pin.projectId === undefined || pin.projectId === projectId;

/** The same sign-in pinned the same way, whatever the pin last recorded about its runs. */
export const samePin = (a: TaskPin, b: TaskPin) =>
  a.accountId === b.accountId &&
  a.profileId === b.profileId &&
  a.environmentId === b.environmentId &&
  a.username === b.username &&
  a.projectId === b.projectId &&
  a.address === b.address &&
  JSON.stringify(a.sites) === JSON.stringify(b.sites) &&
  a.anyWay === b.anyWay;

/** The saved rows, and what the person said about them, that a pin's other ways are read from. */
export interface PinnedAmong {
  readonly accounts: ReadonlyArray<AccountSummary>;
  readonly accountSets?: ReadonlyArray<AccountSet> | undefined;
}

/** Whether `row` opens every site `chosen` does, at the same address where both name one. */
const opensAll = (chosen: AccountSummary, row: AccountSummary) => {
  if (chosen.details.kind !== "website" || row.details.kind !== "website") return false;
  const { sites, loginUrl } = row.details;
  const [here, there] = [chosen.details.loginUrl, loginUrl];
  return (
    chosen.details.sites.every((site) =>
      sites.some(
        (own) =>
          loginSiteKey(own) === loginSiteKey(site) ||
          (!own.includes("://") && siteUnder(site, own)),
      ),
    ) &&
    (here === undefined ||
      there === undefined ||
      loginSiteKey(here) !== loginSiteKey(there) ||
      signInAddress(chosen.details) === signInAddress(row.details))
  );
};

/** Whether a look at one of the two could show the other: their sites, or the page asked, meet. */
const showTogether = (one: AccountSummary, other: AccountSummary) => {
  if (one.details.kind !== "website" || other.details.kind !== "website") return false;
  const asked = checkAddress(one);
  return (
    sitesNest(one.details.sites, other.details.sites) ||
    (asked !== undefined && asked === checkAddress(other))
  );
};

/**
 * The other sign-ins a run of `pin` may use when its chosen one doesn't work: confirmed the same
 * account, opening the same sites, and allowed without asking. None once the chosen one changed. A
 * look reads a username off a page, so none either that another sign-in kept here and shown there
 * has too, not said to be this account: another tenant's, as far as a look can tell.
 */
export function otherWays(
  pin: TaskPin,
  { accounts, accountSets }: PinnedAmong,
): ReadonlyArray<AccountSummary> {
  if (!pin.anyWay) return [];
  const chosen = accounts.find((row) => row.accountId === pin.accountId);
  if (!stillPinned(pin, chosen)) return [];
  const confirmed = new Set(
    confirmedWays({ accounts, sets: accountSets })({
      type: "account",
      accountId: pin.accountId,
    }).flatMap((way) => (way.type === "account" ? [way.accountId] : [])),
  );
  const hasNamesake = (row: AccountSummary) =>
    accounts.some(
      (other) =>
        !confirmed.has(other.accountId) &&
        loginUserKey(usernameOf(other)) === loginUserKey(usernameOf(row)) &&
        (showTogether(chosen, other) || showTogether(row, other)),
    );
  return accounts.filter(
    (row) =>
      row !== chosen &&
      confirmed.has(row.accountId) &&
      row.details.kind === "website" &&
      !row.details.institution &&
      !row.details.proxyUrl &&
      Boolean(usernameOf(row)) &&
      // Its state is what Google last said of the profile; no look can say it still is.
      !isGoogleSessionRow(row) &&
      authorizationDecision(true, row.controls, {
        projectId: pin.projectId as ProjectId | undefined,
        unattended: true,
      }).decision === "allowed" &&
      opensAll(chosen, row) &&
      !hasNamesake(row),
  );
}

/**
 * Whether a connector the person sorted, itself or by a row it uses, is not, as far as they said, the pinned sign-in's account,
 * at a service the task runs at: put with another, set apart, or signed in again since. One they
 * never sorted stays usable; when the pin or its row can't be read, any they sorted is refused.
 */
export function connectorIsSomeoneElse(
  pin: TaskPin | "unreadable",
  { accounts, accountSets }: PinnedAmong,
  connector: IdentityConnector,
): boolean {
  const inUse = pin === "unreadable" ? undefined : pinInUse(pin, { accounts, accountSets });
  // A saved sign-in it uses is held to the pin as any other is, on a copy already running too.
  if (
    accounts.some(
      (row) =>
        row.details.kind === "website" &&
        connector.usesAccounts?.includes(row.accountId) &&
        !(inUse && stillPinned(inUse, row)),
    )
  )
    return true;
  const isIt = (way: AccountWayRef) =>
    way.type === "connector" && way.connectorId === connector.connectorId;
  const own = accountSets?.find(({ ways }) => ways.some(({ way }) => isIt(way)));
  // One they didn't sort is whoever its rows are: every key it sends, since any may be another's.
  const said = own
    ? [{ set: own, is: isIt }]
    : (connector.usesAccounts ?? []).flatMap((id) => {
        const is = (way: AccountWayRef) => way.type === "account" && way.accountId === id;
        const set = accountSets?.find(({ ways }) => ways.some(({ way }) => is(way)));
        return set ? [{ set, is }] : [];
      });
  // Source Control tells us its login even before anyone sorts this connector.
  // A handle and an email are not comparable. For those the explicit sorting below decides.
  if (connector.auth.type === "source-control") {
    if (!inUse) return true;
    const current = accounts.find(({ accountId }) => accountId === inUse.accountId);
    if (!stillPinned(inUse, current)) return true;
    if (
      servicesOf([current]).includes(connectorService(connector)) &&
      pageIdentityContradicts(inUse.username, connector.auth.account)
    )
      return true;
  }
  if (said.length === 0) return false;
  if (pin === "unreadable") return true;
  const row = accounts.find(({ accountId }) => accountId === pin.accountId);
  if (!stillPinned(pin, row)) return true;
  const pinned = confirmedWays({ accounts, connectors: [connector], sets: accountSets })({
    type: "account",
    accountId: row.accountId,
  });
  const at = servicesOf([row]);
  return said.some(({ set, is }) => {
    if (pinned.some(is)) return false;
    const beside = accounts.filter(({ accountId }) =>
      set.ways.some(({ way }) => way.type === "account" && way.accountId === accountId),
    );
    const services = [connectorService(connector), ...(set.services ?? []), ...servicesOf(beside)];
    return at.some((service) => services.includes(service));
  });
}

/**
 * The pin as its runs use it: the chosen sign-in, or the other way its last check verified. None
 * when that way no longer is one: a run is then refused, never moved to a sign-in nobody checked.
 */
export function pinInUse(pin: TaskPin, among: PinnedAmong): TaskPin | undefined {
  const { using, ...chosen } = pin;
  if (using === undefined) return pin;
  const row = otherWays(pin, among).find((way) => way.accountId === using.accountId);
  return stillPinned(using, row) ? { ...chosen, ...using } : undefined;
}

const SIGNED_OUT: ReadonlySet<AccountSignInState | undefined> = new Set([
  "signed-out",
  "needs-you",
  "password-rejected",
  "code-rejected",
] as const);
/** What a task's Needs you says while a look at its sign-in is still owed. */
export const WAITS_FOR_CHECK = "Waiting: Scient couldn't check its sign-in";

/**
 * Pins whose chosen sign-in this write removed, moved to another way into the same account when
 * the person allowed any. One with none stays, and its task stops, as a locked one does. A run
 * going on now stays bound to what was checked for it: only a check lets one use the new sign-in.
 * What still asks the person about a wait asks about the new one; what they dismissed stays so.
 */
export function withPinsMoved<
  S extends {
    readonly accounts: ReadonlyArray<{ readonly summary: AccountSummary }>;
    readonly accountSets?: ReadonlyArray<AccountSet> | undefined;
    readonly taskPins?: ReadonlyArray<unknown> | undefined;
    readonly needsYou?: ReadonlyArray<AccountNeedsYou> | undefined;
  },
>(before: S, after: S): S {
  if (!after.taskPins?.length || before.accounts === after.accounts) return after;
  const kept = new Set(after.accounts.map(({ summary }) => summary.accountId));
  const among = {
    accounts: before.accounts.map(({ summary }) => summary),
    accountSets: before.accountSets,
  };
  let moved = false;
  let needsYou = after.needsYou ?? [];
  const taskPins = after.taskPins.map((entry) => {
    const pin = Option.getOrUndefined(decodePin(entry));
    if (!pin?.anyWay || kept.has(pin.accountId)) return entry;
    const ways = otherWays(pin, among).filter(({ accountId }) => kept.has(accountId));
    const next = ways.find(({ accountId }) => accountId === pin.using?.accountId) ?? ways[0];
    if (next === undefined) return entry;
    moved = true;
    // Seen signed out, the new one is what the task waits for. Not looked at yet, a look comes first.
    const signInWait = waitReason(pin) === "sign-in";
    const toCheck = signInWait && !SIGNED_OUT.has(next.signIn?.state);
    const taskNeed = taskNeedId(pin.scheduledTaskId);
    const asked = before.needsYou?.find(
      ({ needId }) => needId === (signInWait ? `sign-in:${pin.accountId}` : taskNeed),
    );
    if (asked) {
      const needId = signInWait && !toCheck ? `sign-in:${next.accountId}` : taskNeed;
      needsYou = [
        ...needsYou.filter((need) => need.needId !== needId),
        {
          ...asked,
          needId,
          accountId: next.accountId,
          ...(signInWait ? { name: next.name } : {}),
          ...(toCheck ? { detail: WAITS_FOR_CHECK } : {}),
        },
      ];
    }
    const { using, ...rest } = pin;
    const checked = using ?? {
      accountId: pin.accountId,
      profileId: pin.profileId,
      username: pin.username,
      ...(pin.address === undefined ? {} : { address: pin.address }),
      ...(pin.sites === undefined ? {} : { sites: pin.sites }),
    };
    return {
      ...rest,
      ...pinnedAs(next),
      ...(stillPinned(checked, next) ? {} : { using: checked }),
      ...(toCheck ? { waitingFor: "check" as const } : {}),
    };
  });
  return moved ? { ...after, taskPins, ...(needsYou.length ? { needsYou } : {}) } : after;
}

/**
 * Why a pinned run may not use `target`: a website sign-in or browser profile other than its pin,
 * or the pinned row once it is no longer the same sign-in. API keys and other rows aren't bound.
 */
export function pinRefusal(
  pin: TaskPin,
  target: AccountTarget,
  row: AccountSummary | undefined,
): string | undefined {
  if (target.type === "profile")
    return target.profileId === pin.profileId
      ? undefined
      : "This scheduled task runs only in its pinned browser profile.";
  if (row !== undefined && row.details.kind !== "website") return undefined;
  if (target.accountId !== pin.accountId)
    return "This scheduled task runs only as its pinned sign-in.";
  if (!stillPinned(pin, row)) return "This scheduled task's pinned sign-in changed. Pin it again.";
  return undefined;
}

const decodePin = Schema.decodeUnknownOption(TaskPin);

/** A stored pin that can't be read: its task stays blocked until it is pinned again. */
export interface UnreadablePin {
  readonly scheduledTaskId: string;
  readonly accountId: string | undefined;
}

/**
 * The stored pins, each read on its own: an older or broken one never stops Accounts loading.
 * `nameless`: an entry that names no task, so it may be any task's pin.
 */
export function readTaskPins(stored: ReadonlyArray<unknown> | undefined) {
  const pins: TaskPin[] = [];
  const unreadable: UnreadablePin[] = [];
  let nameless = false;
  for (const entry of stored ?? []) {
    const pin = decodePin(entry);
    if (Option.isSome(pin)) {
      pins.push(pin.value);
      continue;
    }
    const raw =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    if (typeof raw.scheduledTaskId === "string" && raw.scheduledTaskId !== "")
      unreadable.push({
        scheduledTaskId: raw.scheduledTaskId,
        accountId: typeof raw.accountId === "string" ? raw.accountId : undefined,
      });
    else nameless = true;
  }
  return { pins, unreadable, nameless };
}

/**
 * One task's pin as stored: its own, `unreadable` (its entry doesn't read, or an entry that names
 * no task may be its pin) until it is pinned again, or none. The scheduler's admission, its
 * trigger changes and each use of an account all read this one answer.
 */
export function taskPinIn(
  stored: ReadonlyArray<unknown> | undefined,
  scheduledTaskId: string,
): TaskPin | "unreadable" | undefined {
  const read = readTaskPins(stored);
  if (read.unreadable.some((pin) => pin.scheduledTaskId === scheduledTaskId)) return "unreadable";
  const pin = read.pins.find((kept) => kept.scheduledTaskId === scheduledTaskId);
  return pin ?? (read.nameless ? "unreadable" : undefined);
}

/** Its task was moved, so whose sign-in it is there is for the person to say. */
export const PINNED_ELSEWHERE =
  "This scheduled task moved to another project. Choose the account it runs as again.";
export const UNREADABLE_PIN = "This scheduled task's pin couldn't be read. Pin it again.";
/** Its run was checked on a way into the account that is one no longer. */
export const WAY_GONE =
  "The sign-in this scheduled task was using is no longer available to it. Its next run checks again.";

/** Who a pin runs its task as, and how: what an edit or an Undo says it saw. */
export const pinMark = (pin: TaskPin) =>
  JSON.stringify([
    pin.accountId,
    pin.profileId,
    loginUserKey(pin.username),
    pin.address ?? "",
    pin.sites ?? [],
    pin.environmentId,
    pin.projectId ?? "",
    pin.anyWay === true,
  ]);

/** The pins as the person's clients show them. */
export function shownTaskPins(
  stored: ReadonlyArray<unknown>,
  accounts: ReadonlyArray<AccountSummary>,
): ReadonlyArray<AccountTaskPin> {
  const { pins, unreadable } = readTaskPins(stored);
  return [
    ...pins.map((pin) => {
      const row = accounts.find((each) => each.accountId === pin.accountId);
      const still = stillPinned(pin, row);
      return {
        scheduledTaskId: pin.scheduledTaskId,
        // Someone else's by now, the row is not who the task runs as.
        ...(row === undefined || still ? { accountId: pin.accountId } : {}),
        anyWay: pin.anyWay === true,
        // One an earlier build made reads as it would be made now.
        mark: pinMark(still ? { ...pin, ...pinnedAs(row) } : pin),
        environmentId: pin.environmentId,
        ...(pin.waiting === undefined ? {} : { waiting: pin.waiting }),
      };
    }),
    ...unreadable.map(({ scheduledTaskId }) => ({ scheduledTaskId, anyWay: false, mark: "" })),
  ];
}

/** A waiting task's own Needs you, for a wait no sign-in entry covers (`waitingFor` other). */
export const taskNeedId = (scheduledTaskId: string) =>
  `scheduled-task:${scheduledTaskId}`.slice(0, 200);

/** Why a waiting pin waits; a wait an earlier build kept was always for a sign-in. */
export const waitReason = (pin: TaskPin) =>
  pin.waiting === undefined ? undefined : (pin.waitingFor ?? "sign-in");

/**
 * The scheduled task of a run whose records couldn't be read: any pin may bind it, so it uses no
 * website sign-in or browser profile at all.
 */
export const UNKNOWN_RUN = "scient:run-unknown";
export const UNKNOWN_RUN_REFUSAL =
  "Scient couldn't tell whether this run belongs to a pinned scheduled task, so it used no sign-in.";
