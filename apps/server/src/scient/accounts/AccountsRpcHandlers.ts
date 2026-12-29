import { pinTask, saveTaskAs } from "./pinTask.ts";
import type { AccountsSaveTaskInput } from "@t3tools/contracts/scient/accountRpcs";
import type { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type {
  ScheduledTaskError,
  ScheduledTaskMutationResult,
} from "@t3tools/contracts/scheduledTask";
import {
  AccountsError,
  type AccountId,
  type AccountFilledTab,
  type AccountLinkKeyInput,
  type AccountSaveInput,
  type ProfileSharedWith,
  type AccountSpeechConsumer,
  type AccountsSnapshot,
  type AccountRestoreKeptKeysInput,
  type AccountPaperForSourceInput,
  type AccountPaperForSourceResult,
  type PaperItem,
  type PaperQueueInput,
  type PaperQueueContinueInput,
  type PaperQueueRequestInput,
  type Institution,
  type AccountTabCodeInput,
  type UniversityBrowseInput,
  type UniversitySignOutInput,
  type UniversitySignOutResult,
  type AccountPlainKey,
  type AccountPlainKeyInput,
  type AccountsCheckInput,
  type AccountsPinTaskInput,
} from "@t3tools/contracts/scient/accounts";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  type BrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import { WS_METHODS, WsAccountsRpcGroup } from "@t3tools/contracts/rpc";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { PreviewManager } from "../../preview/Manager.ts";
import { isGoogleSessionRow } from "./AccountDecisions.ts";
import { endedWebsiteSessions } from "./websiteSessions.ts";
import { checkAccounts, userRunInvocation } from "./checkAccounts.ts";
import {
  continuePapersAsUser,
  continueWaitingPapers,
  getPaperForSource,
  listPapersAsUser,
  requestPapersAsUser,
} from "../papers/getPaper.ts";
import { AccountAgentService } from "./agent/AccountAgentService.ts";
import { openThroughUniversity, takeUniversityRoute } from "./universityBrowsing.ts";
import { signOutUniversity } from "./universitySignOut.ts";
import { searchUniversities } from "../papers/universityDirectory.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { codeSourcesReadable } from "./signIn/codeSourcesHelper.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import type { ScientRpcObservers } from "../ScientRpcObservers.ts";
import * as Queue from "effect/Queue";
import { makeSignInAttempts } from "./agent/signInAttempts.ts";
import type { SignInDevice } from "./agent/PrivateSignIns.ts";
import { AccountsService, type AccountsServiceShape } from "./AccountsService.ts";
import { checkKey } from "./keyCheck.ts";
import { observeHujiTrial } from "./hujiDiagnostics.ts";
import { prepareHuji, reportHujiFailure, type PreparedSignIn } from "./hujiSetup.ts";
import { keepFromPage } from "./twoFactorSetup.ts";
import { RemoteSessions, type AccountsCallerSession } from "./remoteSessions.ts";
import type { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import {
  accountKind,
  accountSaveFacts,
  signInHealth,
  withNeedEnded,
} from "../../telemetry/AccountCredentialAnalytics.ts";
import { withCredentialAnalytics } from "../../telemetry/CredentialAnalytics.ts";
import { observeFeature } from "../extensions/connectors/observedFeature.ts";
import {
  deliveredCopies,
  keyConsumers,
  keyCredential,
  transferCredential,
} from "./accountCredentialAnalytics.ts";

/**
 * The applied revision each computer last confirmed, by profile, for this server's life: a
 * confirmation counts only the copies it newly applied.
 */
const confirmedRevisions = new Map<string, number>();

const isAccountsError = Schema.is(AccountsError);

/** Another computer's copies need the socket's own session. */
const withCaller = <A>(
  caller: AccountsCallerSession | undefined,
  use: (
    remote: RemoteSessions["Service"],
    caller: AccountsCallerSession,
  ) => Effect.Effect<A, AccountsError>,
) =>
  caller === undefined
    ? Effect.fail(
        new AccountsError({ reason: "denied", message: "This connection can't send sign-ins." }),
      )
    : withRemoteSessions((remote) => use(remote, caller));

/** The server-lifetime receiver; older test harnesses and servers without a browser have none. */
/** The chats with a tab open in a profile, from this server's tabs. */
const openTabsIn = (profileId: string) =>
  Effect.serviceOption(PreviewManager).pipe(
    Effect.flatMap((manager) =>
      Option.isSome(manager) ? manager.value.profileTabs(profileId) : Effect.succeed([]),
    ),
    Effect.map((tabs) => [...new Set(tabs.map(({ threadId }) => ThreadId.make(threadId)))]),
  );

const withRemoteSessions = <A>(
  use: (remote: RemoteSessions["Service"]) => Effect.Effect<A, AccountsError>,
) =>
  Effect.serviceOption(RemoteSessions).pipe(
    Effect.flatMap((remote) =>
      Option.isSome(remote)
        ? use(remote.value)
        : Effect.fail(
            new AccountsError({
              reason: "unavailable",
              message: "This computer can't receive sign-ins.",
            }),
          ),
    ),
  );

/** What the server sees of a tab before a fill: on the page's origin, elsewhere, or unknown. */
/** Without Accounts there are no pins, so a task edit needs no lock. */
const untouchedEdit = <A, E, R>(_taskId: string, effect: Effect.Effect<A, E, R>) => effect;

export type TabShows = "origin" | "elsewhere" | "unknown";

/**
 * This computer's desktop (its desktop sign-in) fills as it always has. Any other paired client
 * fills as before too, recorded in Activity with the client and the page: telling a paired desktop
 * from another client needs pairing to record the kind of device. A tab on another page gets nothing.
 */
const fillDecision = (caller: AccountsCallerSession | undefined, shows: TabShows) =>
  shows === "elsewhere"
    ? Effect.fail(
        new AccountsError({ reason: "denied", message: "The tab no longer shows this page." }),
      )
    : Effect.succeed({
        recordAs:
          caller?.subject === "desktop-bootstrap"
            ? undefined
            : (caller?.client ?? "another client"),
      });

/** The person's own sign-ins and typing; absent where Accounts runs without a browser. */
const accountAgent = Effect.serviceOption(AccountAgentService);

import { ownerSignInLink, type LinkBrowser } from "./agent/ownerSignInLink.ts";

export const makeAccountsRpcHandlers = ({
  accounts,
  analytics,
  caller,
  signInDevice,
  linkBrowser,
  observeRpcEffect,
  observeRpcStream,
  check,
  linkKey,
  paperForSource,
  papers,
  pageSealKey,
  pinTask,
  saveTask,
  plainKeys,
  restoreKeptKeys,
  speechConsumers,
  surface,
  tabShows,
}: Pick<ScientRpcObservers, "observeRpcEffect" | "observeRpcStream"> & {
  /** Records each Accounts action's outcome; absent in tests and servers without analytics. */
  readonly analytics?: AnalyticsService["Service"] | undefined;
  /** The connecting client's surface, credited with the actions it starts. */
  readonly surface?: string | undefined;
  /** Reads a tab's page through the browser host; absent where the server has no browser. */
  readonly tabShows?: (tab: AccountFilledTab, origin: string) => Effect.Effect<TabShows>;
  readonly accounts: AccountsServiceShape;
  /** The page-sealing key this backend shares with the desktop that runs it; none otherwise. */
  readonly pageSealKey?: Buffer | undefined;
  readonly speechConsumers?: Effect.Effect<readonly AccountSpeechConsumer[]>;
  /** The socket's authenticated session; another computer's copies are bound to it. */
  readonly caller?: AccountsCallerSession;
  /** A proof-bound owner on this host. Re-evaluate trust for each request. */
  readonly linkBrowser?: LinkBrowser;
  readonly signInDevice?: Effect.Effect<SignInDevice | undefined>;
  readonly check: (
    input: AccountsCheckInput,
  ) => Effect.Effect<
    { checked: number; skipped?: number; alreadyRunning?: boolean },
    AccountsError
  >;
  /** Sets or clears the account a scheduled task runs as. */
  readonly pinTask: (input: AccountsPinTaskInput) => Effect.Effect<object, AccountsError>;
  readonly saveTask: (
    input: AccountsSaveTaskInput,
  ) => Effect.Effect<
    ScheduledTaskMutationResult,
    AccountsError | ScheduledTaskError | EnvironmentAuthorizationError
  >;
  readonly linkKey: (input: AccountLinkKeyInput) => Effect.Effect<void, AccountsError>;
  readonly restoreKeptKeys: (
    input: AccountRestoreKeptKeysInput,
  ) => Effect.Effect<void, AccountsError>;
  readonly paperForSource: (
    input: AccountPaperForSourceInput,
  ) => Effect.Effect<typeof AccountPaperForSourceResult.Type, AccountsError>;
  readonly papers: {
    readonly request: (input: PaperQueueRequestInput) => Effect.Effect<object, AccountsError>;
    readonly continue: (
      input: PaperQueueContinueInput,
    ) => Effect.Effect<{ readonly tabId?: PreviewTabId }, AccountsError>;
    readonly list: (
      input: PaperQueueInput,
    ) => Effect.Effect<ReadonlyArray<PaperItem>, AccountsError>;
    readonly signInAsPerson: (input: PreparedSignIn) => Effect.Effect<
      {
        readonly tabId: PreviewTabId;
        readonly threadId: ThreadId;
        readonly finished?: true;
        readonly hujiSetupVersion?: string;
      },
      AccountsError
    >;
    /** A code box in the person's own tab: the code handler answers it there. */
    readonly tabCode: (
      input: AccountTabCodeInput,
    ) => Effect.Effect<{ readonly watching: boolean }, AccountsError>;
    readonly universityBrowse: (
      input: UniversityBrowseInput,
    ) => Effect.Effect<{ readonly routed: boolean }, AccountsError>;
    readonly universitySignOut: (
      input: UniversitySignOutInput,
    ) => Effect.Effect<UniversitySignOutResult, AccountsError>;
    readonly universities: (
      query: string,
    ) => Effect.Effect<ReadonlyArray<Institution>, AccountsError>;
  };
  /** The client's `roots` are ignored: the server scans its own projects. */
  readonly plainKeys: {
    readonly find: () => Effect.Effect<ReadonlyArray<AccountPlainKey>, AccountsError>;
    readonly keep: (input: AccountPlainKeyInput) => Effect.Effect<void, AccountsError>;
  };
}) => {
  // A server without the desktop's page-seal key can't open a capture: it doesn't offer one.
  const withPageSeal = (snapshot: AccountsSnapshot): AccountsSnapshot =>
    pageSealKey !== undefined || !snapshot.pendingFeatures?.includes("page-seal")
      ? snapshot
      : {
          ...snapshot,
          pendingFeatures: snapshot.pendingFeatures.filter((feature) => feature !== "page-seal"),
        };
  const withSpeechConsumers = (raw: AccountsSnapshot) => {
    const snapshot = withPageSeal(raw);
    return speechConsumers
      ? Effect.map(speechConsumers, (consumers) => ({ ...snapshot, speechConsumers: consumers }))
      : Effect.succeed(snapshot);
  };
  const signInAsPerson = (input: PreparedSignIn) => {
    const attempt = prepareHuji(input, pageSealKey).pipe(
      Effect.flatMap((ready) =>
        papers
          .signInAsPerson(ready)
          .pipe(Effect.mapError((error) => reportHujiFailure(ready, error))),
      ),
    );
    return input.hujiSetup
      ? observeHujiTrial(analytics, input.hujiSetup.sealed ? "guided" : "import", attempt)
      : attempt;
  };
  const observedSessions = new Set<string>();
  const attributes = { "rpc.aggregate": "accounts" };
  const observe = <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
    observeRpcEffect(method, effect, attributes);
  /** For the methods that answer `{}` once they succeed. */
  const observeEmpty = <E, R>(method: string, effect: Effect.Effect<unknown, E, R>) =>
    observe(method, Effect.as(effect, {}));
  const observed = observeFeature(analytics);
  const feature = (name: string, variant?: string) =>
    observed(name, {
      ...(variant === undefined ? {} : { variant }),
      ...(surface === undefined ? {} : { surface }),
    });
  /**
   * A filled row's kind and sign-in health, read from the row as held: never a snapshot, which
   * would make every fill wait on Accounts' lock and checks.
   */
  const fillFacts = (accountId: AccountId) =>
    (analytics === undefined || accounts.summaryOf === undefined
      ? Effect.undefined
      : accounts.summaryOf(accountId)
    ).pipe(
      Effect.map((row) =>
        row === undefined
          ? {}
          : { accountKind: accountKind(row.details), signInState: signInHealth(row.signIn) },
      ),
    );
  /** Right after start, key consumers wait for Accounts' first read of them, for at most 10 s. */
  const consumersKnown = accounts.snapshot.pipe(
    Effect.filterOrElse(
      (snapshot) => snapshot.keyConsumersIncomplete !== true,
      (snapshot) =>
        accounts.changes.pipe(
          Stream.filter((next) => next.keyConsumersIncomplete !== true),
          Stream.runHead,
          Effect.timeoutOption("10 seconds"),
          Effect.map((read) => Option.getOrElse(Option.flatten(read), () => snapshot)),
        ),
    ),
  );
  /** A key saved over while custom models, transcription or agents still use it. */
  const keyReplaced = (input: AccountSaveInput) => {
    const accountId = input.accountId;
    if (accountId === undefined || input.details.kind !== "api-key" || !input.secrets.token)
      return Effect.void;
    const details = input.details;
    return withCredentialAnalytics((credentials) =>
      consumersKnown.pipe(
        Effect.flatMap((snapshot) => {
          const use = keyConsumers(snapshot, accountId);
          return use.consumers === 0
            ? Effect.void
            : credentials.record(
                "credential.key",
                keyCredential(accountId, { details }, { dictation: use.transcriptionOnly }),
                { action: "replaced_in_use", consumers: use.consumers },
              );
        }),
        Effect.ignore,
      ),
    ).pipe(Effect.forkDetach, Effect.asVoid);
  };
  /** The sender's side: another computer confirmed applying copies this computer sent. */
  const copiesSent = (profileId: BrowserProfileId, share: ProfileSharedWith) =>
    withCredentialAnalytics((credentials) =>
      Effect.gen(function* () {
        const key = `${profileId}\u0000${share.environmentId}`;
        const from = confirmedRevisions.get(key) ?? 0;
        if (share.applied <= from) return;
        const delivered = deliveredCopies(
          yield* accounts.profileSendLog(profileId),
          from,
          share.applied,
        );
        confirmedRevisions.set(key, share.applied);
        if (delivered === undefined) return;
        yield* credentials.record(
          "credential.transfer",
          transferCredential(profileId, share.environmentId),
          { stage: "sent", ...delivered },
        );
      }).pipe(Effect.ignore),
    );
  return WsAccountsRpcGroup.of({
    [WS_METHODS.accountsPasswordStore]: (input) =>
      observe(WS_METHODS.accountsPasswordStore, accounts.passwordStore(input)),
    [WS_METHODS.accountsSnapshot]: (input) =>
      observe(
        WS_METHODS.accountsSnapshot,
        Effect.gen(function* () {
          yield* accounts.migrateCustomModelKeys ?? Effect.void;
          const snapshot = yield* accounts.snapshot;
          const ended = endedWebsiteSessions(
            snapshot.accounts,
            input.browserSessions ?? [],
            observedSessions,
            yield* Clock.currentTimeMillis,
            input.browserSessionSourceId,
            input.defaultProfileId,
          );
          const withCompatibilityManagedElsewhere = (value: typeof snapshot) =>
            input.omitExternalIdentities === true
              ? Effect.succeed(value)
              : accounts.externalIdentities.pipe(
                  Effect.map(({ identities }) => ({
                    ...value,
                    managedElsewhere: [
                      ...identities,
                      ...(value.managedElsewhere ?? []).filter(
                        (row) =>
                          row.kind !== "github" ||
                          !identities.some((ext) => ext.kind === row.kind && ext.id === row.id),
                      ),
                    ],
                  })),
                  Effect.orElseSucceed(() => value),
                );
          if (ended.length > 0) {
            // Kept like any other look at the site, so every reader sees the session end.
            yield* Effect.forEach(
              ended,
              (accountId) =>
                accounts.recordCheck(accountId, { state: "signed-out" }).pipe(Effect.ignore),
              { discard: true },
            );
          }
          const current = ended.length > 0 ? yield* accounts.snapshot : snapshot;
          const result = yield* withSpeechConsumers(current).pipe(
            Effect.flatMap(withCompatibilityManagedElsewhere),
          );
          if (!input.verifyVault) return result;
          const verified = yield* accounts.verifyVault;
          const keychainCheck = accounts.probeVault ? yield* accounts.probeVault : undefined;
          return {
            ...result,
            stores: {
              ...result.stores,
              scient: {
                ...result.stores.scient,
                verified,
                ...(keychainCheck ? { keychainCheck } : {}),
              },
            },
          };
        }),
      ),
    [WS_METHODS.accountsExternalIdentities]: () =>
      observe(WS_METHODS.accountsExternalIdentities, accounts.externalIdentities),
    [WS_METHODS.accountsSubscribeChanges]: () =>
      observeRpcStream(
        WS_METHODS.accountsSubscribeChanges,
        accounts.changes.pipe(Stream.mapEffect(withSpeechConsumers)),
        attributes,
      ),
    [WS_METHODS.accountsSave]: (input) =>
      observe(
        WS_METHODS.accountsSave,
        observed("accounts.save", {
          ...accountSaveFacts(input),
          ...(surface === undefined ? {} : { surface }),
        })(accounts.save(input)).pipe(Effect.tap(() => keyReplaced(input))),
      ),
    [WS_METHODS.accountsRemove]: (input) =>
      observe(
        WS_METHODS.accountsRemove,
        accounts.remove(input.accountId, input.updatedAt, input.operationId),
      ),
    [WS_METHODS.accountsRestore]: (input) =>
      observeEmpty(WS_METHODS.accountsRestore, accounts.restore(input.accountId, input.removalId)),
    [WS_METHODS.accountsTest]: (input) =>
      observe(
        WS_METHODS.accountsTest,
        feature("accounts.test")(
          checkKey(input.accountId).pipe(
            Effect.map((result) => ({ result })),
            Effect.provideService(AccountsService, accounts),
          ),
        ),
      ),
    [WS_METHODS.accountsCheck]: (input) => observe(WS_METHODS.accountsCheck, check(input)),
    [WS_METHODS.accountsSignInSeen]: (input) =>
      observeEmpty(
        WS_METHODS.accountsSignInSeen,
        accounts
          .recordUse(
            {
              target: { type: "account", accountId: input.accountId },
              action: "sign-in",
              signInOutcome: input.outcome,
              ...(input.outcome === "password-rejected" && input.explicit
                ? { lastPage: { refused: true } }
                : {}),
              ...(input.outcome === "failed" ? { passwordReturned: true } : {}),
              outcome: input.outcome === "signed-in" ? "ok" : "error",
              // The person submitted the saved password on the site themselves.
              byPerson: true,
              ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
            },
            undefined,
            true,
          )
          .pipe(
            Effect.tap(() =>
              Effect.gen(function* () {
                // For a bound fill the service checks the actual session before notifying papers.
                if (input.outcome !== "signed-in" || input.attempt !== undefined) return;
                const { browserSignIns } = yield* accounts.signInAttempts;
                if (browserSignIns) yield* Queue.offer(browserSignIns, input.accountId);
              }),
            ),
          ),
      ),
    [WS_METHODS.accountsGoogleSessionsSeen]: (input) =>
      observe(WS_METHODS.accountsGoogleSessionsSeen, accounts.googleSessionsSeen(input)),
    [WS_METHODS.accountsSessionsSeen]: (input) =>
      observe(WS_METHODS.accountsSessionsSeen, accounts.sessionsSeen(input)),
    [WS_METHODS.accountsKeepTyped]: (input) =>
      observe(
        WS_METHODS.accountsKeepTyped,
        accountAgent.pipe(
          Effect.flatMap((agent) =>
            Option.isNone(agent) ? Effect.succeed({ kept: false }) : agent.value.keepTyped(input),
          ),
        ),
      ),
    [WS_METHODS.accountsSessionEnded]: (input) =>
      observe(
        WS_METHODS.accountsSessionEnded,
        Effect.gen(function* () {
          const row = (yield* accounts.snapshot).accounts.find(
            (account) => account.accountId === input.accountId,
          );
          // Google answers for its own rows; a page that bounced says nothing about them.
          if (row === undefined || isGoogleSessionRow(row)) return {};
          yield* accounts.recordCheck(input.accountId, { state: "signed-out" });
          return {};
        }),
      ),
    [WS_METHODS.accountsUndoPassword]: (input) =>
      observe(WS_METHODS.accountsUndoPassword, accounts.undoPasswordUpdate(input.undoId)),
    [WS_METHODS.accountsCheckCodeSources]: () =>
      observe(
        WS_METHODS.accountsCheckCodeSources,
        accounts.checkCodeSources.pipe(
          Effect.map((readable) => ({ messagesNeedAccess: !readable })),
        ),
      ),
    [WS_METHODS.accountsSetCodeSources]: (input) =>
      observe(
        WS_METHODS.accountsSetCodeSources,
        accounts.setCodeSources(input).pipe(
          // Messages and Mail are read only on a Mac: elsewhere nothing needs macOS's access.
          Effect.flatMap((mac) =>
            mac && input.messages ? codeSourcesReadable() : Effect.succeed(true),
          ),
          Effect.map((readable) => ({ messagesNeedAccess: !readable })),
        ),
      ),
    [WS_METHODS.accountsPaperForSource]: (input) =>
      observe(
        WS_METHODS.accountsPaperForSource,
        feature("papers.get", "source")(paperForSource(input)),
      ),
    [WS_METHODS.accountsPapersRequest]: (input) =>
      observeEmpty(
        WS_METHODS.accountsPapersRequest,
        feature("papers.get", "request")(papers.request(input)),
      ),
    [WS_METHODS.accountsPapersContinue]: (input) =>
      observe(WS_METHODS.accountsPapersContinue, papers.continue(input)),
    [WS_METHODS.accountsPapersList]: (input) =>
      observe(WS_METHODS.accountsPapersList, papers.list(input)),
    [WS_METHODS.accountsSignInAsPerson]: (input) =>
      observe(
        WS_METHODS.accountsSignInAsPerson,
        feature("university.sign_in", "as_person")(signInAsPerson(input)),
      ),
    [WS_METHODS.accountsTabCode]: (input) =>
      observe(WS_METHODS.accountsTabCode, papers.tabCode(input)),
    [WS_METHODS.accountsPageKeep]: (input) =>
      observe(
        WS_METHODS.accountsPageKeep,
        keepFromPage(input, pageSealKey).pipe(Effect.provideService(AccountsService, accounts)),
      ),
    [WS_METHODS.accountsPending]: (input) =>
      observe(WS_METHODS.accountsPending, accounts.pending(input)),
    [WS_METHODS.accountsUniversitySignIn]: (input) =>
      observe(
        WS_METHODS.accountsUniversitySignIn,
        feature("university.sign_in", "legacy_rpc")(signInAsPerson(input)),
      ),
    [WS_METHODS.accountsUniversitySignOut]: (input) =>
      observe(WS_METHODS.accountsUniversitySignOut, papers.universitySignOut(input)),
    [WS_METHODS.accountsUniversityBrowse]: (input) =>
      observe(WS_METHODS.accountsUniversityBrowse, papers.universityBrowse(input)),
    [WS_METHODS.accountsUniversitySearch]: (input) =>
      observe(WS_METHODS.accountsUniversitySearch, papers.universities(input.query)),
    [WS_METHODS.accountsPlainKeys]: () => observe(WS_METHODS.accountsPlainKeys, plainKeys.find()),
    [WS_METHODS.accountsKeepPlainKey]: (input) =>
      observeEmpty(WS_METHODS.accountsKeepPlainKey, plainKeys.keep(input)),
    [WS_METHODS.accountsLinkKey]: (input) =>
      observeEmpty(WS_METHODS.accountsLinkKey, feature("accounts.key.link")(linkKey(input))),
    [WS_METHODS.accountsRestoreKeptKeys]: (input) =>
      observeEmpty(WS_METHODS.accountsRestoreKeptKeys, restoreKeptKeys(input)),
    [WS_METHODS.accountsUnlinkKey]: (input) =>
      observeEmpty(WS_METHODS.accountsUnlinkKey, accounts.setKeyLink(input)),
    [WS_METHODS.accountsSetControls]: (input) =>
      observe(WS_METHODS.accountsSetControls, accounts.setControls(input)),
    [WS_METHODS.accountsMoveVaultToKeychain]: () =>
      observeEmpty(
        WS_METHODS.accountsMoveVaultToKeychain,
        caller?.subject === "desktop-bootstrap"
          ? accounts.moveVaultToKeychain
          : Effect.fail(
              new AccountsError({
                reason: "denied",
                message: "Open Accounts on this computer's desktop to change protection.",
              }),
            ),
      ),
    [WS_METHODS.accountsSetAgentAccess]: (input) =>
      observeEmpty(WS_METHODS.accountsSetAgentAccess, accounts.setAgentAccess(input.enabled)),
    [WS_METHODS.accountsSetRenewAutomatically]: (input) =>
      observeEmpty(
        WS_METHODS.accountsSetRenewAutomatically,
        accounts.setRenewAutomatically(input.enabled),
      ),
    [WS_METHODS.accountsSort]: (input) =>
      observeEmpty(WS_METHODS.accountsSort, accounts.sort(input)),
    [WS_METHODS.accountsPinTask]: (input) =>
      observeEmpty(WS_METHODS.accountsPinTask, pinTask(input)),
    [WS_METHODS.accountsSaveTask]: (input) => observe(WS_METHODS.accountsSaveTask, saveTask(input)),
    [WS_METHODS.accountsProfileUpdate]: (input) =>
      observeEmpty(WS_METHODS.accountsProfileUpdate, accounts.updateProfile(input)),
    [WS_METHODS.accountsProfileRemove]: (input) =>
      observeEmpty(WS_METHODS.accountsProfileRemove, accounts.removeProfile(input.profileId)),
    [WS_METHODS.accountsProfilesClaim]: (input) =>
      observe(WS_METHODS.accountsProfilesClaim, accounts.claimProfileStore(input)),
    [WS_METHODS.accountsProfilesStoreDone]: (input) =>
      observeEmpty(WS_METHODS.accountsProfilesStoreDone, accounts.profileStoreDone(input)),
    [WS_METHODS.accountsProfilesUndo]: (input) =>
      observe(
        WS_METHODS.accountsProfilesUndo,
        accounts.undoProfileOperation(input.operationId, undefined),
      ),
    [WS_METHODS.accountsProfilesOperate]: (input) =>
      observe(
        WS_METHODS.accountsProfilesOperate,
        accounts.operateProfile(input, undefined, openTabsIn(input.profileId)),
      ),
    [WS_METHODS.accountsProfilesReport]: (input) =>
      observeEmpty(
        WS_METHODS.accountsProfilesReport,
        accounts.reportProfiles(
          input.profiles,
          input.computer && input.sources
            ? { computer: input.computer, sources: input.sources }
            : undefined,
        ),
      ),
    [WS_METHODS.accountsMainFilled]: (input) =>
      observeEmpty(WS_METHODS.accountsMainFilled, accounts.mainFilled(input)),
    [WS_METHODS.accountsProfileSignedOut]: (input) =>
      observe(
        WS_METHODS.accountsProfileSignedOut,
        accounts
          .profileSignedOut(input.profileId, input.site)
          .pipe(Effect.map((revision) => ({ revision }))),
      ),
    [WS_METHODS.accountsMainWithdrawn]: (input) =>
      observe(
        WS_METHODS.accountsMainWithdrawn,
        accounts.mainWithdrawn(input.sites).pipe(Effect.map((revision) => ({ revision }))),
      ),
    [WS_METHODS.accountsProfileResend]: (input) =>
      observe(
        WS_METHODS.accountsProfileResend,
        accounts
          .profileResend(input.profileId, input.operationId)
          .pipe(Effect.map((revision) => ({ revision }))),
      ),
    [WS_METHODS.accountsProfileSendLog]: (input) =>
      observe(WS_METHODS.accountsProfileSendLog, accounts.profileSendLog(input.profileId)),
    [WS_METHODS.accountsProfileShared]: (input) =>
      observeEmpty(
        WS_METHODS.accountsProfileShared,
        accounts
          .profileShared(input.profileId, input.share)
          .pipe(Effect.tap(() => copiesSent(input.profileId, input.share))),
      ),
    [WS_METHODS.accountsProfilesUnshared]: (input) =>
      observeEmpty(
        WS_METHODS.accountsProfilesUnshared,
        accounts.profilesUnshared(input.environmentId, input.forgetKey === true),
      ),
    [WS_METHODS.accountsSessionsBind]: (input) =>
      observe(
        WS_METHODS.accountsSessionsBind,
        withCaller(caller, (remote, session) => remote.bind(session, input)),
      ),
    [WS_METHODS.accountsSessionsForget]: (input) =>
      observe(
        WS_METHODS.accountsSessionsForget,
        withRemoteSessions((remote) => remote.forgetSender(input.source)),
      ),
    [WS_METHODS.accountsSenderKey]: (input) =>
      observe(
        WS_METHODS.accountsSenderKey,
        accounts
          .senderKey(input.environmentId)
          .pipe(Effect.map((key) => (key === undefined ? {} : { key: Redacted.make(key) }))),
      ),
    [WS_METHODS.accountsKeepSenderKey]: (input) =>
      observeEmpty(
        WS_METHODS.accountsKeepSenderKey,
        accounts.keepSenderKey(input.environmentId, Redacted.value(input.key)),
      ),
    [WS_METHODS.accountsSessionsReceive]: (input) =>
      observe(
        WS_METHODS.accountsSessionsReceive,
        withCaller(caller, (remote, session) => remote.receive(session, input)),
      ),
    [WS_METHODS.accountsSessionsApplied]: (input) =>
      observe(
        WS_METHODS.accountsSessionsApplied,
        withCaller(caller, (remote, session) => remote.applied(session, input)),
      ),
    [WS_METHODS.accountsSessionsWithdraw]: (input) =>
      observe(
        WS_METHODS.accountsSessionsWithdraw,
        withCaller(caller, (remote, session) => remote.withdraw(session, input)),
      ),
    [WS_METHODS.accountsSessionsList]: (input) =>
      observe(
        WS_METHODS.accountsSessionsList,
        withRemoteSessions((remote) => remote.list(input.profileId)),
      ),
    [WS_METHODS.accountsSessionsSignOutLocal]: (input) =>
      observe(
        WS_METHODS.accountsSessionsSignOutLocal,
        withRemoteSessions((remote) => remote.signOutLocal(input.profileId, input.site)),
      ),
    [WS_METHODS.accountsMainBackfilled]: (input) =>
      observeEmpty(WS_METHODS.accountsMainBackfilled, accounts.mainBackfilled(input.profileIds)),
    [WS_METHODS.accountsProfileRetire]: (input) =>
      observeEmpty(
        WS_METHODS.accountsProfileRetire,
        accounts.retireProfile(input.profileId, "undo" in input ? "undo" : { name: input.name }),
      ),
    [WS_METHODS.accountsMainFolded]: (input) =>
      observeEmpty(WS_METHODS.accountsMainFolded, accounts.mainFolded(input.profiles)),
    [WS_METHODS.accountsSessionsQualify]: () =>
      observe(
        WS_METHODS.accountsSessionsQualify,
        withRemoteSessions((remote) => remote.qualify()),
      ),
    [WS_METHODS.accountsProfileChoose]: (input) =>
      observeEmpty(WS_METHODS.accountsProfileChoose, accounts.chooseProfile(input)),
    [WS_METHODS.accountsHandoffShow]: (input) =>
      observeEmpty(WS_METHODS.accountsHandoffShow, accounts.showHandoff(input.handoffId)),
    [WS_METHODS.accountsSignInLink]: (input) =>
      observe(
        WS_METHODS.accountsSignInLink,
        Effect.gen(function* () {
          const device = signInDevice && (yield* signInDevice);
          if (!linkBrowser || (caller?.subject !== "desktop-bootstrap" && !device))
            return { state: "unavailable" } as const;
          return yield* ownerSignInLink(
            accounts,
            linkBrowser,
            input,
            device?.trusted ?? Effect.succeed(true),
          );
        }),
      ),
    [WS_METHODS.accountsHandoffAccess]: (input) =>
      observe(
        WS_METHODS.accountsHandoffAccess,
        Effect.gen(function* () {
          const device = signInDevice && (yield* signInDevice);
          if (!device) return { state: "unavailable" } as const;
          const { privateSignIns } = yield* accounts.signInAttempts;
          return yield* privateSignIns.access(input, device);
        }),
      ),
    [WS_METHODS.accountsHandoffCancel]: (input) =>
      observeEmpty(WS_METHODS.accountsHandoffCancel, accounts.cancelHandoff(input.handoffId)),
    [WS_METHODS.accountsNeedsYouDismiss]: (input) =>
      observeEmpty(
        WS_METHODS.accountsNeedsYouDismiss,
        accounts.clearNeedsYou(input.needId).pipe(withNeedEnded(input.needId, "dismissed")),
      ),
    [WS_METHODS.accountsHandoffInsertCode]: (input) =>
      observeEmpty(
        WS_METHODS.accountsHandoffInsertCode,
        accounts.insertHandoffCode(input.handoffId, "code" in input ? input.code : input.codeId),
      ),
    [WS_METHODS.accountsHandoffUseSaved]: (input) =>
      observeEmpty(
        WS_METHODS.accountsHandoffUseSaved,
        accounts.useSavedInHandoff(input.handoffId, input.revision),
      ),
    [WS_METHODS.accountsApprovalRespond]: (input) =>
      observeEmpty(
        WS_METHODS.accountsApprovalRespond,
        accounts.respondApproval(input.approvalId, input.decision),
      ),
    [WS_METHODS.accountsActivity]: (input) =>
      observe(
        WS_METHODS.accountsActivity,
        accounts.activity({
          ...(input.target ? { target: input.target } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        }),
      ),
    [WS_METHODS.accountsKeychainCandidates]: (input) =>
      observe(WS_METHODS.accountsKeychainCandidates, accounts.keychainCandidates(input.query)),
    [WS_METHODS.accountsOnePasswordConnect]: (input) =>
      observe(WS_METHODS.accountsOnePasswordConnect, accounts.connectOnePassword(input)),
    [WS_METHODS.accountsOnePasswordDisconnect]: () =>
      observe(WS_METHODS.accountsOnePasswordDisconnect, accounts.disconnectOnePassword),
    [WS_METHODS.accountsImportPasswords]: (input) =>
      observe(
        WS_METHODS.accountsImportPasswords,
        feature("accounts.passwords.import")(accounts.importPasswords(input)),
      ),
    [WS_METHODS.accountsMatchSignIn]: (input) =>
      observe(WS_METHODS.accountsMatchSignIn, accounts.matchSignIn(input)),
    [WS_METHODS.accountsNeverAsk]: (input) =>
      observeEmpty(WS_METHODS.accountsNeverAsk, accounts.neverAsk(input)),
    [WS_METHODS.accountsDetails]: (input) =>
      observe(
        WS_METHODS.accountsDetails,
        caller?.subject === "desktop-bootstrap" && accounts.personalDetails
          ? feature(
              "accounts.personal_details",
              input.action,
            )(
              accounts.personalDetails.run(input).pipe(
                Effect.tap((result) =>
                  Effect.gen(function* () {
                    if (input.action !== "insert" && input.action !== "release") return;
                    const { privateSignIns } = yield* accounts.signInAttempts;
                    if (input.action === "release") {
                      privateSignIns.releaseDetails(input.tabId, input.token);
                      return;
                    }
                    const item = result.items.find((row) => row.id === input.id);
                    if (input.projectId && item?.projects.includes(input.projectId)) return;
                    if (!privateSignIns.holdDetails(input.tabId, input.token))
                      return yield* new AccountsError({
                        reason: "denied",
                        message: "Finish signing in before filling this field.",
                      });
                  }),
                ),
              ),
            )
          : Effect.fail(
              new AccountsError({
                reason: "denied",
                message: "Open Personal details in the desktop app on this computer.",
              }),
            ),
      ),
    [WS_METHODS.accountsReveal]: (input) =>
      observe(
        WS_METHODS.accountsReveal,
        accounts.reveal(input.accountId, input.field, input.version, input.verificationViewId),
      ),
    [WS_METHODS.accountsUsePassword]: (input) =>
      observe(
        WS_METHODS.accountsUsePassword,
        accounts.usePassword(input.accountId, input.version, input.sharedWith),
      ),
    [WS_METHODS.accountsRemovePasswordVersion]: (input) =>
      observe(
        WS_METHODS.accountsRemovePasswordVersion,
        accounts.removePasswordVersion(input.accountId, input.version),
      ),
    [WS_METHODS.accountsRestorePasswordVersion]: (input) =>
      observeEmpty(
        WS_METHODS.accountsRestorePasswordVersion,
        accounts.restorePasswordVersion(input.undoId),
      ),
    [WS_METHODS.accountsRememberHujiId]: (input) =>
      observe(
        WS_METHODS.accountsRememberHujiId,
        feature("accounts.fill")(accounts.rememberHujiId(input.origin, input.id, input.email)),
      ),
    [WS_METHODS.accountsFillValues]: (input) =>
      observe(
        WS_METHODS.accountsFillValues,
        // Whether the row's sign-in last worked: are broken sign-ins still used?
        fillFacts(input.accountId).pipe(
          Effect.flatMap((facts) =>
            observed("accounts.fill", {
              ...facts,
              ...(surface === undefined ? {} : { surface }),
            })(
              (input.tab && tabShows
                ? tabShows(input.tab, input.origin)
                : Effect.succeed<TabShows>("unknown")
              ).pipe(
                Effect.flatMap(
                  Effect.fnUntraced(function* (shows) {
                    const { recordAs } = yield* fillDecision(caller, shows);
                    const routed =
                      !input.autoSubmit ||
                      !input.tab?.universityProfileId ||
                      (shows === "origin" &&
                        takeUniversityRoute(
                          input.tab,
                          input.accountId,
                          yield* Clock.currentTimeMillis,
                        ));
                    return yield* accounts.fillValues(
                      input.accountId,
                      input.origin,
                      input.tab,
                      recordAs,
                      input.autoSubmit === true && routed,
                      input.hujiTab === true,
                    );
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
  });
};

const missingService = Effect.fail(
  new AccountsError({
    reason: "unavailable",
    message: "Scient Accounts is unavailable on this server.",
  }),
);

/** Every call fails the same way on a server without Accounts. */
const unavailable = Effect.fn("AccountsService.unavailable")(function* () {
  return yield* missingService;
});

/** What the user runs themselves through the browser, which RPC handlers otherwise don't need. */
export const accountsUserRunsForRpc = Effect.gen(function* () {
  const broker = yield* Effect.serviceOption(PreviewAutomationBroker);
  const agent = yield* Effect.serviceOption(AccountAgentService);
  const accounts = yield* accountsForRpc;
  const environment = yield* ServerEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  /** The account a person chose for a task, as saved now. */
  const taskAccount = Effect.fnUntraced(function* ({
    accountId,
    only,
  }: Pick<AccountsPinTaskInput, "accountId" | "only">) {
    const { accounts: rows } = yield* accounts.snapshot;
    const account =
      accountId === null ? undefined : rows.find((row) => row.accountId === accountId);
    if (accountId !== null && account === undefined)
      return yield* new AccountsError({
        reason: "not-found",
        message: "This account no longer exists.",
      });
    return {
      account,
      environmentId: yield* environment.getEnvironmentId,
      only: only === true,
    };
  });
  const run = <
    A,
    E,
    R extends AccountsService | PreviewAutomationBroker | FileSystem.FileSystem | Path.Path,
  >(
    effect: (environmentId: EnvironmentId) => Effect.Effect<A, E, R>,
  ) =>
    Option.isNone(broker)
      ? Effect.fail(
          new AccountsError({ reason: "unavailable", message: "The browser is unavailable." }),
        )
      : environment.getEnvironmentId.pipe(
          Effect.flatMap(effect),
          Effect.provideService(AccountsService, accounts),
          Effect.provideService(PreviewAutomationBroker, broker.value),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
  return {
    tabShows: (tab: AccountFilledTab, origin: string) =>
      Option.isNone(broker)
        ? Effect.succeed<TabShows>("unknown")
        : environment.getEnvironmentId.pipe(
            Effect.flatMap((environmentId) =>
              broker.value.invoke<PreviewAutomationStatus>({
                scope: userRunInvocation(tab.threadId, environmentId),
                operation: "status",
                input: {},
                tabId: tab.tabId,
                timeoutMs: 2_000,
                updateCurrentTab: false,
              }),
            ),
            Effect.map((status): TabShows => {
              if (status.tabId !== tab.tabId || !status.url || !URL.canParse(status.url))
                return "unknown";
              if (tab.universityProfileId) {
                const current = status.tabs?.find((item) => item.tabId === tab.tabId);
                if (
                  !current ||
                  (current.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== tab.universityProfileId
                )
                  return "elsewhere";
              }
              return new URL(status.url).origin === new URL(origin).origin ? "origin" : "elsewhere";
            }),
            Effect.orElseSucceed((): TabShows => "unknown"),
          ),
    // A check can find sessions back, so papers waiting on the user go on. A glance leaves them:
    // a paper that goes on may sign in elsewhere, and a glance never signs in.
    check: (input: AccountsCheckInput) =>
      run((environmentId) =>
        checkAccounts(input, environmentId).pipe(
          Effect.tap(({ restored, verified }) =>
            continueWaitingPapers(environmentId, verified ?? restored ?? []),
          ),
          Effect.map(({ verified: _, restored: _restored, ...result }) => result),
        ),
      ),
    pinTask: Effect.fn("AccountsRpc.pinTask")(
      function* ({ scheduledTaskId, was, as, undo, ...runsAs }: AccountsPinTaskInput) {
        return yield* pinTask({ scheduledTaskId, was, as, undo, ...(yield* taskAccount(runsAs)) });
      },
      Effect.provideService(AccountsService, accounts),
    ),
    saveTask: Effect.fn("AccountsRpc.saveTask")(
      function* ({ task, was, as, ...runsAs }: AccountsSaveTaskInput) {
        return yield* saveTaskAs({ task, was, as, ...(yield* taskAccount(runsAs)) });
      },
      Effect.provideService(AccountsService, accounts),
    ),
    paperForSource: (input: AccountPaperForSourceInput) =>
      run((environmentId) =>
        getPaperForSource(input, environmentId).pipe(
          Effect.mapError((error) =>
            isAccountsError(error)
              ? error
              : new AccountsError({
                  reason: "unavailable",
                  message: "The PDF could not be fetched.",
                }),
          ),
        ),
      ),
    papers: {
      signInAsPerson: (input: PreparedSignIn) =>
        Option.isNone(agent)
          ? Effect.fail(
              new AccountsError({ reason: "unavailable", message: "The browser is unavailable." }),
            )
          : run((environmentId) => agent.value.signInAsPerson(input, environmentId)),
      tabCode: (input: AccountTabCodeInput) =>
        Option.isNone(agent)
          ? Effect.succeed({ watching: false })
          : run((environmentId) => agent.value.watchTabCode(input, environmentId)),
      universitySignOut: (input: UniversitySignOutInput) =>
        run((environmentId) => signOutUniversity(input, environmentId)),
      universityBrowse: (input: UniversityBrowseInput) =>
        run((environmentId) =>
          accounts.snapshot.pipe(
            Effect.flatMap((snapshot) => openThroughUniversity(input, environmentId, snapshot)),
            Effect.orElseSucceed(() => ({ routed: false })),
          ),
        ),
      request: (input: PaperQueueRequestInput) =>
        run((environmentId) => requestPapersAsUser(input, environmentId)),
      continue: (input: PaperQueueContinueInput) =>
        run((environmentId) => continuePapersAsUser(input, environmentId)),
      list: ({ root }: PaperQueueInput) =>
        run((environmentId) => listPapersAsUser(root, environmentId)),
      universities: (query: string) =>
        searchUniversities(query).pipe(Effect.provide(FetchHttpClient.layer)),
    },
  };
});

export const accountsForRpc = Effect.serviceOption(AccountsService).pipe(
  Effect.map(
    Option.getOrElse(() =>
      AccountsService.of({
        signInAttempts: Effect.succeed(makeSignInAttempts()),
        passwordStore: unavailable,
        snapshot: missingService,
        verifyVault: Effect.succeed(false),
        apiKeys: missingService,
        openWithoutPrompt: missingService,
        unattendedWaitsForPerson: Effect.succeed(false),
        externalIdentities: missingService,
        changes: Stream.empty,
        save: unavailable,
        remove: unavailable,
        discard: unavailable,
        restore: unavailable,
        agentRestore: unavailable,
        test: unavailable,
        recordCheck: unavailable,
        googleSessionsSeen: unavailable,
        sessionsSeen: unavailable,
        keepTyped: unavailable,
        keepFound: unavailable,
        takeBackupCode: unavailable,
        holdPending: unavailable,
        pending: unavailable,
        setCodeSources: unavailable,
        agentEdit: unavailable,
        agentControls: unavailable,
        agentRemove: unavailable,
        agentSaveOffer: unavailable,
        checkCodeSources: unavailable(),
        undoPasswordUpdate: unavailable,
        codeSourcesOn: Effect.succeed(false),
        codeSourcesVersion: Effect.succeed(0),
        macCodesOn: Effect.succeed(false),
        codeSourceOn: Effect.fn("AccountsService.codeSourceOn")(() => Effect.succeed(false)),
        registerCodeReader: Effect.fn("AccountsService.registerCodeReader")(() => Effect.void),
        readConnectedCodes: Effect.fn("AccountsService.readConnectedCodes")(() =>
          Effect.succeed([]),
        ),
        setKeyLink: unavailable,
        setControls: unavailable,
        moveVaultToKeychain: unavailable(),
        setAgentAccess: unavailable,
        setRenewAutomatically: unavailable,
        sort: unavailable,
        renewAutomatically: Effect.succeed(false),
        updateProfile: unavailable,
        removeProfile: unavailable,
        profileStoreDone: unavailable,
        claimProfileStore: unavailable,
        desktopWriteCheck: Effect.fn("AccountsService.desktopWriteCheck")(() =>
          Effect.succeed({ ok: false, message: "Accounts isn't open." }),
        ),
        attachProfileStore: Effect.fn("AccountsService.attachProfileStore")(() => Effect.void),
        purgeProfiles: Effect.void,
        admitProfileTab: Effect.fn("AccountsService.admitProfileTab")(function* <A, E, R>(
          _profileId: BrowserProfileId,
          _threadId: ThreadId,
          open: Effect.Effect<A, E, R>,
        ) {
          return yield* open;
        }),
        browserSources: Effect.succeed([]),
        undoProfileOperation: unavailable,
        operateProfile: unavailable,
        reportProfiles: unavailable,
        chooseProfile: unavailable,
        mainFilled: unavailable,
        profileSignedOut: unavailable,
        mainWithdrawn: unavailable,
        profileResend: unavailable,
        profileSendLog: unavailable,
        profileShared: unavailable,
        profilesUnshared: unavailable,
        receivedProfiles: Effect.succeed([]),
        remoteSenders: Effect.succeed([]),
        setRemoteSender: unavailable,
        senderKey: unavailable,
        keepSenderKey: unavailable,
        updateReceived: unavailable,
        mainBackfilled: unavailable,
        mainFolded: unavailable,
        retireProfile: unavailable,
        setHandoff: unavailable,
        removeHandoff: Effect.fn("AccountsService.removeHandoff")(() => Effect.void),
        attempts: Effect.succeed([]),
        setAttempt: Effect.fn("AccountsService.setAttempt")(() => Effect.void),
        removeAttempt: Effect.fn("AccountsService.removeAttempt")(() => Effect.void),
        setSignInEnd: Effect.fn("AccountsService.setSignInEnd")(() => Effect.void),
        renameIfUnchanged: unavailable,
        beginSignOut: unavailable,
        settleSignOut: unavailable,
        supersedeSignOuts: Effect.fn("AccountsService.supersedeSignOuts")(() => Effect.void),
        setPaperQueue: Effect.fn("AccountsService.setPaperQueue")(() => Effect.void),
        handoffCancelled: Effect.fn("AccountsService.handoffCancelled")(() =>
          Effect.succeed(false),
        ),
        cancelHandoff: unavailable,
        insertHandoffCode: unavailable,
        claimHandoffCode: Effect.fn("AccountsService.claimHandoffCode")(() =>
          Effect.succeed(false),
        ),
        releaseHandoffCode: Effect.fn("AccountsService.releaseHandoffCode")(() => Effect.void),
        setNeedsYou: unavailable,
        rememberSignOut: unavailable,
        signedOut: Effect.succeed([]),
        signOutSequence: Effect.succeed(0),
        signOutsSince: Effect.fn("AccountsService.signOutsSince")(() => Effect.succeed([])),
        notSignedInSince: Effect.fn("AccountsService.notSignedInSince")(() => Effect.succeed([])),
        unlessSignedOutSince: Effect.fn("AccountsService.unlessSignedOutSince")(
          <E>(_account: unknown, _sequence: number, publish: Effect.Effect<void, E>) =>
            publish.pipe(Effect.as(true)),
        ),
        renewedAt: Effect.succeed({}),
        renewed: unavailable,
        taskPins: Effect.succeed([]),
        unreadableTaskPins: Effect.succeed([]),
        addCodeNotice: Effect.fn("AccountsService.addCodeNotice")(() =>
          Effect.succeed("unavailable"),
        ),
        codeNoticeDelivered: Effect.fn("AccountsService.codeNoticeDelivered")(() => Effect.void),
        codeNoticeCleared: Effect.fn("AccountsService.codeNoticeCleared")(() => Effect.void),
        settleCodeNotice: Effect.fn("AccountsService.settleCodeNotice")(() => Effect.void),
        withTaskEdit: untouchedEdit,
        taskPinOf: Effect.fn("AccountsService.taskPinOf")(() => Effect.undefined),
        signInFactors: Effect.succeed({}),
        deferredRenewals: Effect.succeed([]),
        setRenewalDeferred: Effect.fn("AccountsService.setRenewalDeferred")(() => Effect.void),
        noteSignInFactor: Effect.fn("AccountsService.noteSignInFactor")(() => Effect.void),
        codeSenders: Effect.fn("AccountsService.codeSenders")(() =>
          Effect.succeed(new Set<string>()),
        ),
        noteCodeSender: Effect.fn("AccountsService.noteCodeSender")(() => Effect.void),
        updateTaskPin: unavailable,
        clearNeedsYou: unavailable,
        chosenHandoffCode: Effect.fn("AccountsService.chosenHandoffCode")(() => Effect.undefined),
        useSavedInHandoff: unavailable,
        savedRequested: Effect.fn("AccountsService.savedRequested")(() => Effect.undefined),
        showHandoff: unavailable,
        respondApproval: unavailable,
        activity: unavailable,
        keychainCandidates: unavailable,
        connectOnePassword: unavailable,
        disconnectOnePassword: missingService,
        importPasswords: unavailable,
        fillValues: unavailable,
        rememberHujiId: unavailable,
        reveal: unavailable,
        usePassword: unavailable,
        removePasswordVersion: unavailable,
        restorePasswordVersion: unavailable,
        neverAsk: unavailable,
        startCard: Effect.fn("AccountsService.startCard")(() => Effect.void),
        recordCard: Effect.fn("AccountsService.recordCard")(() => Effect.void),
        passwordVersion: Effect.fn("AccountsService.passwordVersion")(() => Effect.undefined),
        rowVersion: Effect.fn("AccountsService.rowVersion")(() => Effect.undefined),
        takeFallback: Effect.fn("AccountsService.takeFallback")(() => Effect.succeed(false)),
        returnFallback: Effect.fn("AccountsService.returnFallback")(() => Effect.void),
        signInBudget: Effect.fn("AccountsService.signInBudget")(() => Effect.undefined),
        peek: Effect.fn("AccountsService.peek")(() =>
          Effect.succeed({ decision: "denied", reason: "off" } as const),
        ),
        filledTab: Effect.fn("AccountsService.filledTab")(() => Effect.undefined),
        matchSignIn: unavailable,
        forSession: unavailable,
        authorize: unavailable,
        authorizeUse: unavailable,
        resolveBound: unavailable,
        listBindable: unavailable,
        resolveCustomModelAccountKey: unavailable,
        resolveTextGeneratorKey: unavailable,
        resolveSpeechKey: unavailable,
        resolveSecrets: unavailable,
        recordUse: Effect.fn("AccountsService.recordUse")(function* () {}),
      }),
    ),
  ),
);
