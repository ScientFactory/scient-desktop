import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import {
  AccountsError,
  type AccountId,
  type AccountSummary,
  type AccountTarget,
  type PaperAsked,
  type PaperItem,
  type PaperRequest,
} from "@t3tools/contracts/scient/accounts";
import {
  ThreadId,
  type EnvironmentId,
  type ProjectId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import { parseUrl } from "@t3tools/shared/url";
import { publisherOf, universitiesOf, universityDetails } from "@t3tools/shared/scientPaperLinks";
import { groupOf, universityGroups } from "@t3tools/shared/scientUniversityGroups";
import { signedOutOnPurpose } from "@t3tools/shared/scientAccountSignIn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Random from "effect/Random";
import * as Semaphore from "effect/Semaphore";
import { AccountsService, type AccountSessionScope } from "../accounts/AccountsService.ts";
import { defaultPaperProfile, fetchFromPage, type FetchResult } from "./paperFetch.ts";
import {
  additionalCopies,
  articleAddress,
  registeredPdf,
  lookUpPaper,
  openAccessPdf,
  type Paper,
  type PaperVersion,
} from "./paperLookup.ts";
import {
  buttonSteps,
  routeSteps,
  routeUniversities,
  routeLogin,
  takeFallback,
  withButtonSteps,
  type RouteStep,
  type WorkedRoute,
} from "./paperRoutes.ts";
import { persistentOpen } from "../accounts/agent/persistentOpen.ts";
import { checkAccounts, lookBeforeFetch } from "../accounts/checkAccounts.ts";
import { throughUniversity } from "./universityFetches.ts";
import { fileVerdict, readPdfFacts } from "./pdfCheck.ts";
import { readResearchKeys } from "../sources/researchKeys.ts";
import { HANDOFF_WAIT_MS, ROUTE_DEADLINE_MS, withRouteDeadline } from "./paperRouteDeadline.ts";

/** Publishers read rapid downloads as misuse, sometimes of a whole university. */
const PUBLISHER_PAUSE_MS = { min: 10_000, max: 20_000 };
const MOST_TABS = 3;
/** Free copies and lookups at once; a list can hold thousands. */
const MOST_LOOKUPS = 4;
/** Refusals in a row at a publisher before Scient backs off, doubling from the first pause. */
const REFUSALS_BEFORE_PAUSE = 3;
const FIRST_REFUSAL_PAUSE_MS = 15 * 60 * 1000;
const LONGEST_REFUSAL_PAUSE_MS = 4 * 60 * 60 * 1000;
/**
 * The requester retains the original browser permission ceiling. Profile and account
 * controls are checked again for each attempt.
 */
export interface PaperRequester {
  readonly environmentId: EnvironmentId;
  /** The conversation that asked, when an agent did; the user's own request has none. */
  readonly threadId?: ThreadId;
  readonly projectId?: ProjectId;
  /** The scheduled task the asking run serves: its pin binds the sign-ins papers use. */
  readonly scheduledTaskId?: string;
  /** The agent run that asked, so a sign-in it meets can reach that run's person privately. */
  readonly runId?: RunId;
  readonly selfJob?: string;
  /** False for an agent the user keeps out of the browser: free copies only. */
  readonly browser: boolean;
}

export type Needed = Omit<PaperRequest, "count">;

export type PaperOutcome =
  | {
      readonly state: "saved";
      readonly paper: Paper;
      readonly bytes?: Uint8Array;
      readonly path?: string;
      readonly route: NonNullable<PaperItem["route"]>;
      readonly published: boolean;
      readonly version: PaperVersion;
      /** The university it came through. */
      readonly through?: string;
    }
  | { readonly state: "not-found" | "no-access"; readonly message: string; readonly paper?: Paper }
  | {
      readonly state: "needs-you";
      readonly message: string;
      readonly needed: Needed;
      readonly paper: Paper;
    };

interface Lane {
  readonly permit: Semaphore.Semaphore;
  lastFetch: number;
  refusals: number;
  pausedUntil: number;
  /** Human-only publisher gates, per browser profile: each profile keeps its own cookies. */
  readonly checks: Map<string, Needed>;
  worked:
    | (WorkedRoute & { session?: { profileId: string; environmentId: EnvironmentId } })
    | undefined;
}
const lanes = new Map<string, Lane>();
export const laneFor = (site: string) => {
  const known = lanes.get(site);
  if (known) return known;
  const lane: Lane = {
    permit: Semaphore.makeUnsafe(1),
    lastFetch: 0,
    refusals: 0,
    pausedUntil: 0,
    checks: new Map(),
    worked: undefined,
  };
  lanes.set(site, lane);
  return lane;
};
/** The way that last reached a paper at this publisher, which article browsing tries first too. */
export const workedAt = (site: string) => lanes.get(site)?.worked;
const tabs = Semaphore.makeUnsafe(MOST_TABS);
/** In addition to active pages, allow one batch of tabs waiting for a person. */
const liveTabs = Semaphore.makeUnsafe(2 * MOST_TABS);
const lookups = Semaphore.makeUnsafe(MOST_LOOKUPS);
/** One sign-in serves every paper, so the first to find it missing stops the others asking. */
const signInHolds = new Map<AccountId, Needed>();

/** Publishers backing off at the moment, for whoever is watching the queue. */
export const pausedPublishers = (now: number) =>
  [...lanes].flatMap(([site, lane]) =>
    lane.pausedUntil > now ? [{ site, until: lane.pausedUntil }] : [],
  );

/** The user acted, so what waited on them may try again; a sign-in releases its account only. */
export const clearHolds = (signedIn?: AccountId) => {
  if (signedIn !== undefined) {
    signInHolds.delete(signedIn);
    return;
  }
  signInHolds.clear();
  for (const lane of lanes.values()) lane.checks.clear();
};

/** Lets these requests be tried again, and no others: another project's wait stays. */
export const releaseHolds = (needs: ReadonlyArray<Needed>) => {
  for (const need of needs)
    if (need.kind === "sign-in" && need.accountId) signInHolds.delete(need.accountId);
    else if ((need.kind === "check" || need.kind === "terms") && need.site && need.profileId) {
      const checks = lanes.get(need.site)?.checks;
      const held = checks?.get(need.profileId);
      if (held?.kind === need.kind && held.tabId === need.tabId) checks?.delete(need.profileId);
    }
};

export const PAPERS_THREAD = ThreadId.make("scient-paper-get");

/** The conversation an attempt acts for; no one is there to answer a card. */
const scopeOf = (requester: PaperRequester): AccountSessionScope => ({
  threadId: requester.threadId ?? PAPERS_THREAD,
  projectId: requester.projectId,
  unattended: true,
  ...(requester.scheduledTaskId === undefined
    ? {}
    : { scheduledTaskId: requester.scheduledTaskId }),
  ...(requester.runId === undefined ? {} : { runId: requester.runId }),
  ...(requester.selfJob ? { selfJob: requester.selfJob } : {}),
});

/** How an attempt runs beyond who asked. */
export interface AttemptOptions {
  /** A sign-in may have been under way when the last attempt stopped: look, never type again. */
  readonly passive?: boolean;
  /** Runs just before Scient starts a sign-in for this paper, so a restart knows it may have. */
  readonly onSignIn?: Effect.Effect<void, AccountsError>;
}

/** Debounce Activity entries only. Each use must still satisfy the current controls and task pin. */
const REUSE_MS = 60_000;
const audited = new Map<string, { readonly allowed: boolean; readonly at: number }>();
const usesNoted = new Map<string, number>();

const decisionKey = (requester: PaperRequester, id: string, action: string) =>
  JSON.stringify([
    requester.threadId,
    requester.projectId,
    requester.runId,
    requester.scheduledTaskId,
    id,
    action,
  ]);

/**
 * Whether this request may use an account or a browser profile now. The user's own may use any;
 * an agent's, what its conversation may use without asking, approvals it was given included.
 */
const mayUse = Effect.fn("Papers.mayUse")(function* (
  requester: PaperRequester,
  target: AccountTarget,
  action: "sign-in" | "open-profile",
) {
  if (requester.threadId === undefined) return true;
  const accounts = yield* AccountsService;
  const id = target.type === "account" ? target.accountId : target.profileId;
  if (requester.selfJob && !(yield* accounts.signInAttempts).privateSignIns.job(scopeOf(requester)))
    return false;
  const key = decisionKey(requester, id, action);
  const now = yield* Clock.currentTimeMillis;
  const known = audited.get(key);
  if (known && now - known.at < REUSE_MS) {
    const permitted = yield* Effect.isSuccess(accounts.authorizeUse(scopeOf(requester), target));
    if (known.allowed === permitted) return permitted;
  }
  const allowed = yield* accounts.authorize(scopeOf(requester), target, action).pipe(
    Effect.map(({ decision }) => decision === "allowed"),
    Effect.orElseSucceed(() => false),
  );
  if (audited.size >= 256) {
    for (const [id, row] of audited) if (now - row.at >= REUSE_MS) audited.delete(id);
    if (audited.size >= 256) audited.clear();
  }
  audited.set(key, { allowed, at: now });
  return allowed;
});

/** Whether this use is the first of its kind this minute, so a long list adds one Activity row. */
const firstUseIn = Effect.fn("Papers.firstUseIn")(function* (
  account: AccountSummary,
  ok: boolean,
  requester: PaperRequester,
) {
  const key = [requester.threadId, account.accountId, ok].join("|");
  const now = yield* Clock.currentTimeMillis;
  const last = usesNoted.get(key);
  if (last !== undefined && now - last < REUSE_MS) return false;
  usesNoted.set(key, now);
  return true;
});

/** A sign-in can keep its tab while giving the next paper the publisher and a worker.
 * Before fetching again, rejoin the same paced line. Scope closure handles interruption
 * both in the page load and while waiting to rejoin. */
const inLane = Effect.fn("Papers.inLane")(function* <A, E, R>(
  lane: Lane,
  work: (pause: Effect.Effect<void>, resume: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) {
  const lifetime = yield* Effect.scope;
  let turn: Scope.Closeable | undefined;
  let hasTab = false;
  const enter = Effect.gen(function* () {
    while (!turn) {
      const lease = yield* Scope.fork(lifetime);
      yield* lane.permit.takeScoped(1).pipe(Scope.provide(lease));
      const pause = yield* Random.nextBetween(PUBLISHER_PAUSE_MS.min, PUBLISHER_PAUSE_MS.max);
      const now = yield* Clock.currentTimeMillis;
      const wait = Math.max(lane.lastFetch + pause, lane.pausedUntil) - now;
      if (wait > 0) yield* Effect.sleep(wait);
      if (!hasTab) {
        hasTab = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (!(yield* liveTabs.takeIfAvailable(1))) return false;
            yield* Scope.addFinalizer(lifetime, liveTabs.release(1));
            return true;
          }),
        );
        if (!hasTab) {
          // All pages are occupied. Their owners may need this publisher to finish.
          yield* Scope.close(lease, Exit.void);
          yield* liveTabs.withPermits(1)(Effect.void);
          continue;
        }
      }
      yield* tabs.takeScoped(1).pipe(Scope.provide(lease));
      yield* Scope.addFinalizer(
        lease,
        Effect.map(Clock.currentTimeMillis, (done) => {
          lane.lastFetch = done;
        }),
      );
      turn = lease;
    }
  });
  const pause = Effect.suspend(() => {
    if (!turn) return Effect.void;
    const lease = turn;
    turn = undefined;
    return Scope.close(lease, Exit.void);
  });
  yield* enter;
  return yield* work(pause, enter);
}, Effect.scoped);

export const noteRefusal = (lane: Lane, now: number) => {
  lane.refusals += 1;
  const over = lane.refusals - REFUSALS_BEFORE_PAUSE;
  if (over >= 0)
    lane.pausedUntil = now + Math.min(FIRST_REFUSAL_PAUSE_MS * 2 ** over, LONGEST_REFUSAL_PAUSE_MS);
};

const firstPdf = Effect.fn("Papers.firstPdf")(function* (
  paper: Paper,
  copies: Paper["openAccess"],
) {
  for (const copy of copies) {
    const bytes = yield* openAccessPdf(copy);
    if (bytes && (yield* verdict(paper, bytes)) === "the-paper")
      return { bytes, version: copy.version };
  }
  return undefined;
});

const verdict = (paper: Paper, bytes: Uint8Array, amongOthers = false) =>
  readPdfFacts(bytes).pipe(Effect.map((facts) => fileVerdict(paper, facts, amongOthers)));

interface Reached extends Omit<RouteStep, "url"> {
  readonly signInTo?: AccountSummary;
  readonly result: Exclude<FetchResult, { status: "saved" }>;
}

const profileOf = (account: AccountSummary | undefined) =>
  account && universityDetails(account.details)?.profileId;

/** A publisher form alone says nothing about the university session. */
const signInTarget = (account: AccountSummary | undefined, result: Reached["result"]) => {
  if (!account || signedOutOnPurpose(account.signIn) || result.signInBlock === "signed-out")
    return undefined;
  if (result.universityPrompt === account.accountId) return account;
  // An identified login may have stopped before updating its last known state.
  if (result.signInAccountId) {
    if (result.signInBlock || !universityDetails(account.details)) return account;
    const state = account.signIn?.state;
    return state && state !== "unknown" && state !== "signed-in" ? account : undefined;
  }
  return account.signIn?.state === "signed-out" ? account : undefined;
};

/** Every route this request may use now, in the order most likely to work. */
const tryRoutes = Effect.fn("Papers.tryRoutes")(function* (
  paper: Paper,
  requester: PaperRequester,
  resume?: Needed,
  passive = false,
  onSignIn?: Effect.Effect<void, AccountsError>,
) {
  const accounts = yield* AccountsService;
  const { accounts: known } = yield* accounts.snapshot;
  const article = paper.articleUrl ?? paper.landingUrl;
  const publisher = publisherOf(article);
  // APA's DOI landing address redirects to the same site that serves its PDFs.
  const site = publisher === "doi.apa.org" ? "psycnet.apa.org" : publisher;
  const lane = laneFor(site);
  const fallback = yield* defaultPaperProfile;
  const resumeProfile =
    resume?.kind === "terms" || resume?.kind === "check" ? resume.profileId : undefined;
  const profileFor = (account: AccountSummary) => profileOf(account) ?? DEFAULT_BROWSER_PROFILE_ID;
  const opens = (profileId: string) =>
    mayUse(requester, { type: "profile", profileId }, "open-profile");
  const usable = new Map<AccountId, boolean>();
  const through = Effect.fn("Papers.through")(function* (account: AccountSummary) {
    const decided = usable.get(account.accountId);
    if (decided !== undefined) return decided;
    const allowed =
      (yield* mayUse(requester, { type: "account", accountId: account.accountId }, "sign-in")) &&
      (yield* opens(profileFor(account)));
    usable.set(account.accountId, allowed);
    return allowed;
  });
  // Who may be used is decided first, so ranking, the limit of two and one address per profile
  // only ever choose among universities this request may go through.
  const all = universitiesOf(known);
  const eligible = new Set<AccountId>();
  for (const row of all) if (yield* through(row)) eligible.add(row.accountId);
  const mayGo = (rows: ReadonlyArray<AccountSummary>) =>
    rows.filter((row) => !universityDetails(row.details) || eligible.has(row.accountId));
  // Each one's state is looked at first, so the route order starts where it works now.
  const looked = routeUniversities(mayGo(known), lane.worked);
  yield* Effect.forEach(
    looked,
    (row) =>
      persistentOpen(scopeOf(requester), profileFor(row)).pipe(
        Effect.flatMap(({ scientPersistentKey }) =>
          lookBeforeFetch(row, requester.environmentId, scientPersistentKey),
        ),
      ),
    {
      discard: true,
    },
  );
  const connected =
    looked.length === 0
      ? looked
      : routeUniversities(mayGo((yield* accounts.snapshot).accounts), lane.worked);
  // A campus session lives in a university's profile: the publisher opens in the first one allowed.
  let publisherProfile: Option.Option<string | undefined> = Option.none();
  const forPublisher = Effect.gen(function* () {
    if (Option.isSome(publisherProfile)) return publisherProfile.value;
    if (resumeProfile !== undefined) {
      const allowed = yield* opens(resumeProfile);
      const chosen = allowed ? resumeProfile : undefined;
      publisherProfile = Option.some(chosen);
      return chosen;
    }
    let chosen: string | undefined;
    // Prefer the last successful university profile if it is still eligible for this request.
    const last =
      lane.worked?.session?.environmentId === requester.environmentId
        ? lane.worked.session.profileId
        : undefined;
    const profiles = new Set(connected.map(profileFor));
    if (last && profiles.has(last) && (yield* opens(last))) chosen = last;
    for (const profile of profiles)
      if (!chosen && (yield* opens(profile))) {
        chosen = profile;
        break;
      }
    if (chosen === undefined && (yield* opens(fallback))) chosen = fallback;
    publisherProfile = Option.some(chosen);
    return chosen;
  });
  const holdOn = (step: RouteStep, profileId: string) =>
    (step.account && signInHolds.get(step.account.accountId)) ?? lane.checks.get(profileId);
  const steps = [...routeSteps(paper, connected, lane.worked)];
  const missed: Reached[] = [];
  const underway: Array<Effect.Effect<void>> = [];
  let checked: Needed | undefined;
  const groups = universityGroups(known);
  const logins = new Set<string>();
  const verified = new Set<AccountId>();
  const retries = new Set<RouteStep>();
  let original: RouteStep | undefined;
  for (const step of steps) {
    if (step.account && !(yield* through(step.account))) continue;
    const profileId = step.account ? profileFor(step.account) : yield* forPublisher;
    if (profileId === undefined) continue;
    if (resumeProfile !== undefined && profileId !== resumeProfile) continue;
    const heldBefore = holdOn(step, profileId);
    if (heldBefore) {
      if (heldBefore.kind === "check" || heldBefore.kind === "terms") checked = heldBefore;
      continue;
    }
    // Routes reaching one login page in one profile are one try.
    const login = routeLogin(step, profileId);
    if (login && logins.has(login) && !retries.has(step)) continue;
    // Checked again on its turn, which can come much later: another paper may have met a sign-in
    // or a check meanwhile, and the user may have changed what this conversation may use.
    const turn = yield* inLane(lane, (pause, resumeTurn) =>
      Effect.gen(function* () {
        const allowedNow = Effect.gen(function* () {
          const held = holdOn(step, profileId);
          if (held) return { held } as const;
          const scope = scopeOf(requester);
          if (requester.threadId !== undefined) {
            if (requester.selfJob && !(yield* accounts.signInAttempts).privateSignIns.job(scope))
              return { withdrawn: true } as const;
            if (
              step.account &&
              !(yield* Effect.isSuccess(
                accounts.authorizeUse(
                  scope,
                  { type: "account", accountId: step.account.accountId },
                  { since: step.account },
                ),
              ))
            )
              return { withdrawn: true } as const;
            if (
              !(yield* Effect.isSuccess(
                accounts.authorizeUse(scope, { type: "profile", profileId }),
              ))
            )
              return { withdrawn: true } as const;
          }
          // Signed out while this paper waited: its route is no longer the person's to open.
          const university =
            step.account &&
            (yield* accounts.snapshot).accounts.find(
              (row) => row.accountId === step.account!.accountId,
            );
          if (
            step.account &&
            (!university ||
              profileFor(university) !== profileId ||
              signedOutOnPurpose(university.signIn))
          )
            return { withdrawn: true } as const;
          return { university } as const;
        });
        const allowed = yield* allowedNow;
        if (!("university" in allowed)) return allowed;
        const { university } = allowed;
        let interrupted: Exclude<typeof allowed, { readonly university: unknown }> | undefined;
        // Opening an article with an existing session never spends a login retry.
        // Only a second route actually asking for authentication takes the budget.
        if (login) logins.add(login);
        let busy = false;
        const load = fetchFromPage({
          url: step.url,
          profileId,
          caller: {
            kind: "paper",
            scope: scopeOf(requester),
            requester,
            onBusy: (settled) => {
              busy = true;
              underway.push(settled);
            },
          },
          accept: (bytes, amongOthers) => verdict(paper, bytes, amongOthers),
          afterSignIn: Effect.gen(function* () {
            yield* resumeTurn;
            const current = yield* allowedNow;
            if ("university" in current) return true;
            interrupted = current;
            return false;
          }),
          ...(university
            ? {
                university,
                admitSignIn: Effect.suspend(() => {
                  if (original) return takeFallback(original);
                  original = step;
                  return Effect.succeed(true);
                }),
              }
            : {}),
          ...(passive || retries.has(step) ? { passive: true } : {}),
          ...(resume?.kind === "terms" && resume.profileId === profileId && resume.tabId
            ? { termsTabId: resume.tabId }
            : {}),
          ...(onSignIn ? { beforeSignIn: onSignIn } : {}),
        }).pipe(
          Effect.catchIf(
            (error) => error.reason === "unavailable",
            () =>
              Effect.succeed<FetchResult>({
                status: "no-access",
                reason: "unavailable" as const,
                profileId,
                openUrl: step.url,
                message: "The page could not be opened. Try again later.",
              }),
          ),
          // Only an agent run's sign-in can be handed to its person, who then gets their time.
          (route) =>
            withRouteDeadline(
              route,
              requester.threadId !== undefined && requester.runId !== undefined,
              ROUTE_DEADLINE_MS,
              pause,
            ),
        );
        // A Sign out stops a load through its university before it clears the sessions.
        const ran = step.account
          ? yield* throughUniversity(step.account.accountId, load)
          : Option.some(yield* load);
        if (Option.isNone(ran)) return { withdrawn: true } as const;
        if (interrupted) return interrupted;
        const fetched = ran.value;
        let signInTo: AccountSummary | undefined;
        // Held before the lane is let go, so the next paper doesn't meet the same wall.
        if (Option.isSome(fetched) && fetched.value.status !== "saved") {
          const met = fetched.value;
          const id = met.signInAccountId ?? step.account?.accountId;
          if (met.reason === "sign-in" && id && !busy)
            signInTo = signInTarget(
              (yield* accounts.snapshot).accounts.find((row) => row.accountId === id),
              met,
            );
          // A university picker can reappear with an active session. Check it once before
          // pausing other papers, then repeat the route without allowing another password.
          if (
            !passive &&
            signInTo &&
            university &&
            met.universityPrompt === university.accountId &&
            signInTo.accountId === university.accountId &&
            ["signed-in", "unknown"].includes(signInTo.signIn?.state ?? "unknown") &&
            !verified.has(university.accountId)
          ) {
            const accountId = university.accountId;
            const check = yield* throughUniversity(
              accountId,
              checkAccounts(
                { accountId, glance: true, verifyUniversity: true },
                requester.environmentId,
                (yield* persistentOpen(scopeOf(requester), profileFor(university)))
                  .scientPersistentKey,
              ).pipe(Effect.timeoutOption("20 seconds")),
            );
            if (Option.isNone(check)) return { withdrawn: true } as const;
            if (Option.isSome(check.value) && check.value.value.verified === accountId) {
              verified.add(accountId);
              const retry = { ...step };
              retries.add(retry);
              steps.splice(steps.indexOf(step) + 1, 0, retry);
              return { retry: true } as const;
            }
          }
          if (signInTo)
            signInHolds.set(signInTo.accountId, {
              kind: "sign-in",
              site: signInTo.name,
              profileId,
              accountId: signInTo.accountId,
            });
          if (met.reason === "bot-check" || met.reason === "terms")
            lane.checks.set(profileId, {
              kind: met.reason === "terms" ? "terms" : "check",
              site,
              openUrl: met.openUrl,
              profileId,
              ...(met.tabId ? { tabId: met.tabId } : {}),
            });
        }
        return { fetched, signInTo } as const;
      }),
    );
    if ("held" in turn) {
      if (turn.held.kind === "check" || turn.held.kind === "terms") checked = turn.held;
      continue;
    }
    if ("retry" in turn) continue;
    if ("withdrawn" in turn) {
      if (step.account) usable.set(step.account.accountId, false);
      continue;
    }
    const result: FetchResult = Option.isSome(turn.fetched)
      ? turn.fetched.value
      : {
          status: "no-access",
          reason: "timed-out",
          message: `${site} took too long to answer.`,
          openUrl: step.url,
          profileId,
        };
    yield* Effect.logInfo("paper route", {
      publisher: site,
      route: step.route,
      status: result.status,
      ...(result.status === "saved" ? {} : { reason: result.reason }),
    });
    if (
      step.account &&
      requester.threadId !== undefined &&
      (yield* firstUseIn(step.account, result.status === "saved", requester))
    )
      yield* accounts.recordUse({
        target: { type: "account", accountId: step.account.accountId },
        action: "sign-in",
        threadId: requester.threadId,
        ...(requester.projectId === undefined ? {} : { projectId: requester.projectId }),
        outcome: result.status === "saved" ? "ok" : "error",
      });
    if (result.status === "saved") {
      lane.refusals = 0;
      lane.worked = {
        route: step.route,
        accountId: step.account?.accountId,
        ...(step.route === "publisher"
          ? { session: { profileId, environmentId: requester.environmentId } }
          : {}),
      };
      const through = step.account && groupOf(groups, step.account.accountId);
      return { saved: result, route: step.route, ...(through ? { through: through.name } : {}) };
    }
    if (result.reason === "timed-out" || result.reason === "unavailable") {
      missed.push({ ...step, result });
      continue;
    }
    // A journal no rule knows still shows its own way in, and the university goes next.
    if (result.institutionUrl)
      steps.splice(
        0,
        steps.length,
        ...withButtonSteps(
          steps,
          steps.indexOf(step),
          buttonSteps(result.institutionUrl, article, connected, steps),
        ),
      );
    if (result.reason === "refused") noteRefusal(lane, yield* Clock.currentTimeMillis);
    missed.push({ ...step, ...(turn.signInTo ? { signInTo: turn.signInTo } : {}), result });
  }
  return {
    saved: undefined,
    route: undefined,
    tried: {
      missed,
      underway,
      // One whose access was withdrawn while the paper waited is the access decision's.
      universities: connected.filter(({ accountId }) => usable.get(accountId) !== false),
      withheld: all.filter(({ accountId }) => usable.get(accountId) === false),
      signedOut: all.find((row) => eligible.has(row.accountId) && signedOutOnPurpose(row.signIn)),
      checked,
      site,
      lane,
    } satisfies Tried,
  };
});

interface Tried {
  readonly underway?: ReadonlyArray<Effect.Effect<void>>;
  readonly missed: ReadonlyArray<Reached>;
  /** The universities this request could go through. */
  readonly universities: ReadonlyArray<AccountSummary>;
  readonly signedOut?: AccountSummary | undefined;
  /** Connected universities this conversation may not use now. */
  readonly withheld: ReadonlyArray<AccountSummary>;
  /** A human-only gate another paper met in the profile this one would use. */
  readonly checked: Needed | undefined;
  readonly site: string;
  readonly lane: Lane;
}

/** A missing link can be recovered. Leave checks and refusals to the publisher. */
const canTryRegistered = ({ missed, checked }: Tried) => {
  if (
    checked ||
    missed.some(
      ({ result, signInTo }) =>
        signInTo || ["terms", "bot-check", "refused"].includes(result.reason),
    )
  )
    return false;
  if (
    missed.some(({ result }) => ["unclear", "not-a-paper", "institution"].includes(result.reason))
  )
    return true;
  return (
    missed.some(({ result }) => result.reason === "paywall") &&
    !missed.some(
      ({ account, result }) =>
        account && (result.reason === "paywall" || result.reason === "preview"),
    )
  );
};

const connectionLost = ({ result }: Reached) => result.reason === "unavailable";

/**
 * The publisher answered, but the connection was lost on every way through a university, where the
 * access is. A publisher that refused is not asked again.
 */
const universityUnreached = ({ missed }: Tried) => {
  const through = missed.filter(({ account }) => account);
  return (
    through.length > 0 &&
    through.every(connectionLost) &&
    !missed.some(({ result }) => result.reason === "refused")
  );
};

/** An answer about this article, which no lost connection on another try takes back. */
const settles = ({ account, result }: Reached) =>
  result.reason === "refused" ||
  (account !== undefined && (result.reason === "paywall" || result.reason === "preview"));

/** A try's result with the answers an earlier or alternate one got. */
const withAnswers = (
  reached: Effect.Success<ReturnType<typeof tryRoutes>>,
  other: Effect.Success<ReturnType<typeof tryRoutes>> | undefined,
) =>
  reached.tried && other?.tried
    ? {
        ...reached,
        tried: {
          ...reached.tried,
          missed: [...reached.tried.missed, ...other.tried.missed.filter(settles)],
        },
      }
    : reached;

/** What the person is asked; it tells an agent the paper goes on by itself. */
const waitsFor = (paper: Paper, needed: Needed, why: string) =>
  ({
    state: "needs-you",
    paper,
    needed,
    message: `${why} Scient resumes this paper automatically. Continue other work without repeating the request or opening the page yourself.`,
  }) as const;

/** Why no route reached the paper, as the one thing that could change that. */
export const nextMove = (
  paper: Paper,
  { missed, universities, withheld, checked, site, lane, signedOut }: Tried,
): Exclude<PaperOutcome, { state: "saved" }> => {
  const terms = missed.find(({ result }) => result.reason === "terms");
  if (terms || checked?.kind === "terms") {
    const needed: Needed = terms
      ? {
          kind: "terms",
          site,
          openUrl: terms.result.openUrl,
          profileId: terms.result.profileId,
          ...(terms.result.tabId ? { tabId: terms.result.tabId } : {}),
        }
      : checked!;
    if (terms) lane.checks.set(terms.result.profileId, needed);
    return waitsFor(paper, needed, `${site} needs the user to review and accept its terms.`);
  }
  const signIn = missed.find(({ signInTo }) => signInTo)?.signInTo;
  const held = universities.flatMap(({ accountId }) => signInHolds.get(accountId) ?? [])[0];
  if (signIn || held) {
    const needed: Needed = held ?? {
      kind: "sign-in",
      site: signIn?.name,
      accountId: signIn?.accountId,
    };
    return waitsFor(paper, needed, `Waiting for the user to sign in to ${needed.site}.`);
  }
  const check = missed.find(({ result }) => result.reason === "bot-check");
  const needed: Needed | undefined = check
    ? {
        kind: "check",
        site,
        openUrl: check.result.openUrl,
        profileId: check.result.profileId,
        ...(check.result.tabId ? { tabId: check.result.tabId } : {}),
      }
    : checked;
  if (needed) {
    if (check) lane.checks.set(check.result.profileId, needed);
    return waitsFor(paper, needed, `${site} wants a person to pass its check once.`);
  }
  if (missed.length > 0 && missed.every(({ result }) => result.reason === "timed-out"))
    return {
      state: "no-access",
      paper,
      message: `${site} took too long to answer. Try this paper again later.`,
    };
  if (universities.length === 0) {
    if (signedOut)
      return waitsFor(
        paper,
        {
          kind: "sign-in",
          accountId: signedOut.accountId,
          site: signedOut.name,
          profileId: profileOf(signedOut) ?? DEFAULT_BROWSER_PROFILE_ID,
        },
        `Signed out of ${signedOut.name}. Waiting for the user to sign in.`,
      );
    const kept = withheld[0];
    return kept
      ? waitsFor(
          paper,
          { kind: "access", site: kept.name, accountId: kept.accountId },
          `No free copy. ${kept.name} is connected, but this conversation may not use it; the user can turn it on for agents from the papers' line in this chat.`,
        )
      : waitsFor(
          paper,
          { kind: "university" },
          "No free copy. Waiting for the user to connect their university.",
        );
  }
  if (missed.some(({ account, result }) => account && result.reason === "sign-in"))
    return {
      state: "no-access",
      paper,
      message: "A sign-in page appeared. Couldn't verify access to this article.",
    };
  const reached = missed.find(
    ({ account, result }) =>
      account && (result.reason === "paywall" || result.reason === "preview"),
  );
  const issue = missed.find(
    ({ account, result }) => account && result.reason !== "paywall" && result.reason !== "preview",
  );
  return {
    state: "no-access" as const,
    paper,
    message: reached?.account
      ? `${reached.account.name} could not provide this PDF. Journal access varies by article and subscription.`
      : (issue?.result.message ??
        missed[0]?.result.message ??
        `${site} gave no PDF for this paper.`),
  };
};

/**
 * A paper's PDF: a copy already in the project, the published free copy, the routes through the
 * user's access, then any other free copy (an accepted manuscript or preprint).
 */
export const fetchOnePaper = Effect.fn("Papers.fetchOne")(function* (
  asked: PaperAsked & { readonly needed?: Needed | undefined },
  requester: PaperRequester,
  savedBefore: (
    paper: Paper,
  ) => Effect.Effect<{ readonly path: string; readonly version: PaperVersion } | undefined>,
  options: AttemptOptions = {},
) {
  const { passive = false, onSignIn } = options;
  const keys = yield* readResearchKeys().pipe(lookups.withPermits(1));
  const found = yield* Effect.gen(function* () {
    const paper = yield* lookUpPaper(asked, keys);
    // Library records and agent links often supply the resolver itself, which is
    // neither the article for the proxy nor the publisher to pace.
    const host = asked.url && parseUrl(asked.url)?.hostname;
    if (!paper?.doi || (asked.url && host !== "doi.org" && host !== "dx.doi.org")) return paper;
    const articleUrl = yield* articleAddress(paper.doi);
    if (articleUrl === null) return { ...paper, unregistered: true };
    return articleUrl ? { ...paper, articleUrl } : paper;
  }).pipe(lookups.withPermits(1));
  if (!found?.landingUrl)
    return {
      state: "not-found" as const,
      message: "This paper has no DOI or link to find it by.",
    } satisfies PaperOutcome;
  const paper: Paper = found;
  const before = yield* savedBefore(paper);
  if (before)
    return {
      state: "saved" as const,
      paper,
      path: before.path,
      route: "saved-before" as const,
      published: before.version === "published",
      version: before.version,
    } satisfies PaperOutcome;
  const { free, otherCopies } = yield* Effect.gen(function* () {
    const published = (copies: Paper["openAccess"]) =>
      firstPdf(
        paper,
        copies.filter((copy) => copy.version === "published"),
      );
    const listed = yield* published(paper.openAccess);
    if (listed) return { free: listed, otherCopies: [] };
    const more = yield* additionalCopies(paper, keys);
    return {
      free: yield* published(more),
      otherCopies: [...paper.openAccess, ...more].filter((copy) => copy.version !== "published"),
    };
  }).pipe(lookups.withPermits(1));
  if (free)
    return {
      state: "saved" as const,
      paper,
      bytes: free.bytes,
      route: "open-access" as const,
      published: true,
      version: "published",
    } satisfies PaperOutcome;
  const primary =
    requester.browser && !("unregistered" in found)
      ? yield* tryRoutes(paper, requester, asked.needed, passive, onSignIn)
      : undefined;
  let reached = primary;
  if (primary?.tried && paper.doi && canTryRegistered(primary.tried)) {
    const pdf = yield* registeredPdf(paper.doi, paper.articleUrl ?? paper.landingUrl).pipe(
      lookups.withPermits(1),
    );
    if (pdf) {
      const alternate = yield* tryRoutes(
        { ...paper, articleUrl: pdf },
        requester,
        asked.needed,
        true,
        onSignIn,
      );
      const decides =
        alternate.saved ||
        alternate.tried.checked ||
        alternate.tried.missed.some(
          ({ result, signInTo }) =>
            signInTo || result.reason === "bot-check" || result.reason === "terms",
        );
      reached = decides ? withAnswers(alternate, primary) : withAnswers(primary, alternate);
    }
  }
  const fallback = yield* Effect.cached(firstPdf(paper, otherCopies).pipe(lookups.withPermits(1)));
  // Another attempt already owns this login. Try the remaining routes and free copies first.
  // Only a passive check can follow it, with fresh account, profile and project decisions.
  if (!reached?.saved && primary?.tried?.underway.length && !(yield* fallback)) {
    yield* Effect.all(primary.tried.underway, { concurrency: "unbounded", discard: true }).pipe(
      Effect.timeoutOption(HANDOFF_WAIT_MS + ROUTE_DEADLINE_MS),
    );
    reached = withAnswers(yield* tryRoutes(paper, requester, asked.needed, true), reached);
  }
  if (reached?.saved)
    return {
      state: "saved" as const,
      paper,
      bytes: reached.saved.bytes,
      route: reached.route,
      published: true,
      version: "published",
      ...("through" in reached && reached.through ? { through: reached.through } : {}),
    } satisfies PaperOutcome;
  const other = yield* fallback;
  if (other)
    return {
      state: "saved" as const,
      paper,
      bytes: other.bytes,
      route: "open-access" as const,
      published: false,
      version: other.version,
    } satisfies PaperOutcome;
  if ("unregistered" in found)
    return {
      state: "not-found" as const,
      message: `DOI ${paper.doi} is not registered. Check the DOI and try again.`,
      paper,
    } satisfies PaperOutcome;
  if (!reached)
    return {
      state: "no-access" as const,
      paper,
      message: "No free copy, and this conversation may not use the browser.",
    } satisfies PaperOutcome;
  const next = nextMove(paper, reached.tried);
  // Preserve the queue's bounded browser recovery after trying the other routes and free copies.
  // A paper that waits for the person for another reason goes on waiting for them.
  const { missed } = reached.tried;
  if (
    (missed.length > 0 && missed.every(connectionLost)) ||
    (next.state === "no-access" && universityUnreached(reached.tried))
  )
    return yield* new AccountsError({
      reason: "unavailable",
      message: "The page could not be opened. Try again later.",
    });
  return next;
});
