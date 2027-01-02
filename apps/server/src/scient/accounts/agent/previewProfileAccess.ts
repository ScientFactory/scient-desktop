import * as Option from "effect/Option";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { requireThreadMcpCapability } from "../../../mcp/McpInvocationContext.ts";
import { scientInvocationForMcp } from "../../../mcp/ScientMcpInvocation.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { accountSessionScope } from "./scope.ts";
import {
  AccountsError,
  defaultBrowserProfileRecord,
  verificationCheckboxEnabled,
} from "@t3tools/contracts/scient/accounts";
import {
  type BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { pickBrowserProfile, profileRows } from "@t3tools/shared/scientBrowserProfileChoice";
import { onUniversitySignIn } from "../signInTabs.ts";
import { historyHeld } from "../signIn/privateHistory.ts";
import { authorizationDecision } from "../AccountDecisions.ts";
import {
  AccountsService,
  type AccountSessionScope,
  type SessionAccounts,
} from "../AccountsService.ts";

export const profileIds = (status: PreviewAutomationStatus) => [
  ...new Set([
    ...(status.profiles?.map((profile) => profile.id) ?? []),
    ...(status.tabs?.flatMap((tab) => (tab.profileId ? [tab.profileId] : [])) ?? []),
  ]),
];

/** Hidden: no profile, an Off or out-of-scope one, or any while agent access is off. */
const profileVisible = (session: SessionAccounts) => (id: string | undefined) =>
  session.agentAccess &&
  session.profiles.some((profile) => profile.profileId === id && profile.access !== "off");

/** Which of these profiles the session may see, as a predicate. */
const visibleProfiles = Effect.fn("AccountsAgent.visibleProfiles")(function* (
  scope: AccountSessionScope,
  ids: ReadonlyArray<BrowserProfileId>,
) {
  const accounts = yield* AccountsService;
  return profileVisible(yield* accounts.forSession(scope, ids));
});

/** The account check before a browser action used the action's whole budget; nothing was sent. */
export class PreviewAccountCheckTimeoutError extends Schema.TaggedError<PreviewAccountCheckTimeoutError>()(
  "PreviewAccountCheckTimeoutError",
  {
    operation: PreviewAutomationOperation,
    timeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
  },
) {
  override get message(): string {
    return `Checking browser profile access used the whole ${this.timeoutMs}ms for ${this.operation}, so nothing was sent to the browser. Try again, or pass a larger timeoutMs.`;
  }
}

/** The refusal for a hidden profile or its tabs. */
export const profileUnavailable = () =>
  new AccountsError({
    reason: "denied",
    message:
      "This browser profile is unavailable to this session. Change its access in Settings → Accounts & secrets.",
  });

/**
 * Of the tabs asked about, those whose contents are the user's while they sign in: an attempt's
 * tab, a university's own sign-in pages, whose address can carry the sign-in's state, and a
 * person's tab back on a page that may still show a code Scient typed. No agent reads, drives or
 * lists them.
 */
const privateTabs = Effect.fn("AccountsAgent.privateTabs")(function* (
  tabIds: ReadonlyArray<string | null | undefined>,
) {
  const accounts = yield* AccountsService;
  const { privateSignIns } = yield* accounts.signInAttempts;
  const signingIn = new Set<string>((yield* accounts.attempts).map((attempt) => attempt.tabId));
  // Asked now, whatever the tab's navigation said before, of the asked tabs only.
  const asked = new Set(tabIds);
  const marked = [...(yield* accounts.signInAttempts).privateHistory.keys()].filter(
    (tabId) => asked.has(tabId) && !signingIn.has(tabId),
  );
  const held = yield* Effect.forEach(marked, historyHeld, { concurrency: "unbounded" });
  marked.forEach((tabId, index) => held[index] && signingIn.add(tabId));
  const { accounts: rows } = yield* accounts.snapshot;
  return (tab: { readonly tabId: string; readonly url?: string | null | undefined }) =>
    privateSignIns.holdsDetails(tab.tabId) ||
    signingIn.has(tab.tabId) ||
    (typeof tab.url === "string" && onUniversitySignIn(rows, tab.url));
});

/** The refusal for a private tab. A university's page can show with no sign-in under way to wait for. */
const signingInHere = Effect.fn("AccountsAgent.signingInHere")(function* (tab: {
  readonly tabId: string;
  readonly url?: string | null | undefined;
}) {
  const accounts = yield* AccountsService;
  const attempted = (yield* accounts.attempts).some((attempt) => attempt.tabId === tab.tabId);
  return yield* new AccountsError({
    reason: "denied",
    message:
      !attempted && tab.url && onUniversitySignIn((yield* accounts.snapshot).accounts, tab.url)
        ? "This tab is on a university sign-in page, which stays private to the user. You can use the tab again once it leaves that page. If it stays there, ask the user to sign in on it."
        : "The user is signing in on this tab. Wait for scient_account_sign_in.",
  });
});

/**
 * The preview tabs this session may see: in a profile it may use, and none a user signs in on. A
 * row's address and title are the manager's, read whenever the tab last moved, so no check proves
 * them clear; a tab with private history keeps its row without them (its status reads them).
 */
export const visiblePreviewSessions = Effect.fn("AccountsAgent.visiblePreviewSessions")(function* (
  scope: AccountSessionScope,
  sessions: ReadonlyArray<PreviewSessionSnapshot>,
) {
  const visible = yield* visibleProfiles(
    scope,
    sessions.flatMap((session) => (session.profileId ? [session.profileId] : [])),
  );
  const hidden = yield* privateTabs(sessions.map((session) => session.tabId));
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  return sessions.flatMap((session) =>
    visible(session.profileId) &&
    !hidden({
      tabId: session.tabId,
      url: "url" in session.navStatus ? session.navStatus.url : undefined,
    })
      ? [
          privateHistory.has(session.tabId)
            ? { ...session, navStatus: { _tag: "Idle" as const } }
            : session,
        ]
      : [],
  );
});

/** Why {@link visiblePreviewSessions} keeps this tab from the session: its profile, or a sign-in on it. */
export const hiddenSessionRefusal = Effect.fn("AccountsAgent.hiddenSessionRefusal")(function* (
  scope: AccountSessionScope,
  { profileId, tabId, navStatus }: PreviewSessionSnapshot,
) {
  const visible = yield* visibleProfiles(scope, profileId ? [profileId] : []);
  if (!visible(profileId)) return yield* profileUnavailable();
  return yield* signingInHere({ tabId, url: "url" in navStatus ? navStatus.url : undefined });
});

export const authorizePreviewTab = Effect.fn("AccountsAgent.authorizePreviewTab")(function* (
  scope: AccountSessionScope,
  status: PreviewAutomationStatus,
  tabId: PreviewTabId | undefined,
) {
  const accounts = yield* AccountsService;
  const session = yield* accounts.forSession(scope, profileIds(status));
  const tab = status.tabs?.find((item) => item.tabId === (tabId ?? status.tabId));
  // A tab that isn't there says nothing about access. The browser answers for one with no tab at
  // all; only an older one names a tab without listing it.
  if (!tab && (status.tabs || status.tabId === null))
    return yield* new AccountsError({
      reason: "not-found",
      message: tabId
        ? `Browser tab ${tabId} is not open in this conversation. The user may have opened the page again in a new one. Call preview_status for the open tabs.`
        : "No browser tab is in use here. Pass a tabId that preview_status lists, or call preview_open.",
    });
  if (!tab || !profileVisible(session)(tab.profileId)) return yield* profileUnavailable();
  // What the user types while signing in is theirs: no agent reads or drives that tab, the one
  // that started the sign-in included, and a university's own sign-in pages stay closed after.
  if ((yield* accounts.signInAttempts).privateSignIns.holdsDetails(tab.tabId))
    return yield* new AccountsError({
      reason: "denied",
      message:
        "This tab was handed to the user to fill personal details. Leave it to them to finish.",
    });
  if ((yield* privateTabs([tab.tabId]))(tab)) return yield* signingInHere(tab);
  // Autofill fills every tab for the user; a tab holding a sign-in this agent may not use stays
  // closed to it while it shows that site (a page may change its address without clearing the
  // form), so the agent cannot read the filled password.
  const filled = yield* accounts.filledTab(scope.threadId, tab.tabId);
  const site = (url: string | null | undefined) =>
    url && URL.canParse(url) ? new URL(url).origin : url;
  if (
    filled &&
    site(filled.url) === site(tab.url) &&
    !session.accounts.some(
      (account) =>
        account.accountId === filled.accountId &&
        authorizationDecision(session.agentAccess, account.controls, scope).decision === "allowed",
    )
  )
    return yield* new AccountsError({
      reason: "denied",
      message:
        "The user signed in on this tab with an account you may not use. Use another tab for this site.",
    });
  return tab;
});

export const filterPreviewProfiles = Effect.fn("AccountsAgent.filterPreviewProfiles")(function* (
  scope: AccountSessionScope,
  status: PreviewAutomationStatus,
) {
  const session = yield* (yield* AccountsService).forSession(scope, profileIds(status));
  const allowed = profileVisible(session);
  const hidden = yield* privateTabs([status.tabId, ...(status.tabs ?? []).map((tab) => tab.tabId)]);
  const profiles = status.profiles?.filter((profile) => allowed(profile.id));
  const tabs = status.tabs?.filter((tab) => allowed(tab.profileId) && !hidden(tab));
  const { defaultProfileId, ...rest } = status;
  const current = status.tabs?.find((tab) => tab.tabId === status.tabId);
  // The current tab's address and title are hidden the same way as its row.
  const shown =
    status.tabId === null ||
    (allowed(current?.profileId) && !hidden({ tabId: status.tabId, url: status.url }));
  const profile = session.profiles.find((row) => row.profileId === current?.profileId);
  const consent =
    shown &&
    status.available &&
    status.visible &&
    !status.loading &&
    !status.loadError &&
    !scope.unattended &&
    scope.scheduledTaskId === undefined &&
    !status.profileWarning &&
    current?.visible &&
    current.ownedByCaller &&
    current.owner === "agent" &&
    status.control?.owner === "agent" &&
    status.control.ownedByCaller &&
    status.url?.startsWith("https://") &&
    current.url === status.url &&
    profile &&
    verificationCheckboxEnabled(profile) &&
    authorizationDecision(session.agentAccess, profile, scope).decision === "allowed";
  return {
    ...(shown
      ? rest
      : {
          available: status.available,
          visible: status.visible,
          tabId: null,
          url: null,
          title: null,
          loading: false,
        }),
    ...(consent
      ? {
          accountsNote: [
            status.accountsNote,
            "While this tab is visible and yours, this browser profile allows one simple verification checkbox click if the site and your rules allow it. Leave human-only checks, puzzles, repeats, terms and sign-in approvals to the user.",
          ]
            .filter(Boolean)
            .join(" "),
        }
      : {}),
    ...(tabs === undefined ? {} : { tabs }),
    ...(profiles === undefined ? {} : { profiles }),
    ...(defaultProfileId !== undefined && allowed(defaultProfileId) ? { defaultProfileId } : {}),
  };
});

export const authorizePreviewProfile = Effect.fn("AccountsAgent.authorizePreviewProfile")(
  function* (
    scope: AccountSessionScope,
    status: PreviewAutomationStatus,
    input: PreviewAutomationOpenInput,
    action: "open-profile" | "browser-session" = "open-profile",
  ) {
    const accounts = yield* AccountsService;
    const existing =
      input.reuseExistingTab !== false
        ? status.tabs?.find((tab) => tab.tabId === (input.tabId ?? status.tabId))
        : undefined;
    // Opening reuses a tab only while no one signs in on it.
    if (existing && (yield* privateTabs([existing.tabId]))(existing))
      return yield* signingInHere(existing);
    const profile =
      input.profileId === undefined
        ? undefined
        : status.profiles?.find(
            (item) => item.id === input.profileId || item.name === input.profileId,
          );
    const choosing = existing?.profileId === undefined && input.profileId === undefined;
    const known = choosing
      ? yield* accounts.forSession(
          scope,
          status.profiles?.map((item) => item.id),
        )
      : undefined;
    // Without a named profile, the same order as the user's own tabs: their switch for this site
    // here, this conversation's or the project's profile while it has a row for the site, else
    // Main, then the default.
    const profileId =
      existing?.profileId ??
      profile?.id ??
      (known
        ? pickBrowserProfile({
            url: input.url,
            threadId: scope.threadId,
            projectId: scope.projectId,
            profiles: (status.profiles ?? []).flatMap((item) => {
              const record = known.profiles.find((entry) => entry.profileId === item.id);
              return known.agentAccess &&
                record &&
                authorizationDecision(known.agentAccess, record, scope).decision === "allowed"
                ? [item.id]
                : [];
            }),
            // Only rows the agent may use keep a pairing.
            rows: profileRows(
              known.accounts.filter(
                (account) =>
                  authorizationDecision(known.agentAccess, account.controls, scope).decision !==
                  "denied",
              ),
            ),
            choices: known.profileChoices,
            defaultProfileId: status.defaultProfileId ?? DEFAULT_BROWSER_PROFILE_ID,
          }).profileId
        : undefined);
    if (profileId === undefined)
      return yield* new AccountsError({
        reason: "denied",
        message:
          "The browser profile could not be resolved. Read preview_status and choose an available profile.",
      });
    const decision = yield* accounts.authorize(scope, { type: "profile", profileId }, action);
    if (decision.decision === "denied") return yield* profileUnavailable();
    const session = yield* accounts.forSession(
      scope,
      status.profiles?.map((profile) => profile.id),
    );
    const record =
      session.profiles.find((item) => item.profileId === profileId) ??
      defaultBrowserProfileRecord(profileId);
    if (action === "browser-session" && !record.scriptSignIn)
      return yield* new AccountsError({
        reason: "denied",
        message:
          "Script sign-ins are disabled for this browser profile in Settings → Accounts & secrets.",
      });
    return { profileId, record };
  },
);

const previewAccountScope = Effect.fn("AccountsAgent.previewScope")(function* () {
  const scope = yield* requireThreadMcpCapability("preview");
  return yield* accountSessionScope().pipe(
    Effect.provideService(AgentInvocationContext, scientInvocationForMcp(scope)),
  );
});

export const withPreviewAccounts = Effect.fn("AccountsAgent.withPreviewAccounts")(function* <
  A,
  E,
  R,
>(
  fallback: Effect.Effect<A, E, R>,
  action: (scope: AccountSessionScope) => Effect.Effect<A, E | AccountsError, R | AccountsService>,
) {
  const accounts = yield* Effect.serviceOption(AccountsService);
  if (Option.isNone(accounts)) return yield* fallback;
  const projections = yield* Effect.serviceOption(ProjectionStoreV2);
  if (Option.isNone(projections))
    return yield* new AccountsError({
      reason: "unavailable",
      message: "The account session could not be resolved.",
    });
  const scope = yield* previewAccountScope().pipe(
    Effect.provideService(ProjectionStoreV2, projections.value),
  );
  return yield* action(scope).pipe(Effect.provideService(AccountsService, accounts.value));
});

export const recordProfileUse = Effect.fn("AccountsAgent.recordProfileUse")(function* <A, E, R>(
  scope: AccountSessionScope,
  profileId: import("@t3tools/contracts/browserProfile").BrowserProfileId,
  operation: Effect.Effect<A, E, R>,
) {
  const accounts = yield* AccountsService;
  return yield* operation.pipe(
    Effect.onExit((exit) =>
      accounts.recordUse({
        target: { type: "profile", profileId },
        action: "open-profile",
        threadId: scope.threadId,
        ...(scope.projectId === undefined ? {} : { projectId: scope.projectId }),
        outcome: exit._tag === "Success" ? "ok" : "error",
      }),
    ),
  );
});
