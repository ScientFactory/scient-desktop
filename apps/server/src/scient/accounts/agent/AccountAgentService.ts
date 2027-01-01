import type { PreparedSignIn } from "../hujiSetup.ts";
import { HUJI_TRIAL_THREAD } from "../hujiTrial.ts";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  AccountsError,
  type AccountId,
  type AccountKeyCheck,
  type AccountSignInState,
  type AccountSummary,
  type AccountTarget,
  type BrowserProfileRecord,
  type AccountKeepTypedInput,
  type AccountTabCodeInput,
} from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { confirmedWays } from "@t3tools/shared/scientAccountIdentity";
import { HUJI_SIGN_IN_FIELDS } from "@t3tools/shared/scientLoginIdentity";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { signInHeld } from "@t3tools/shared/scientAccountSignIn";
import {
  AccountsService,
  fail,
  typedDigest,
  type AccountSessionScope,
} from "../AccountsService.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { PreviewManager } from "../../../preview/Manager.ts";
import { isUniversitySignInService } from "../signInTabs.ts";

const isAccountsError = Schema.is(AccountsError);
import { AccountCookies, netscapeCookieJar } from "./cookies.ts";
import { accountGrant, profileGrant } from "../accessChanges.ts";
import { AccountSessionFiles, credentialContents, shellQuote } from "./sessionFiles.ts";
import { accountRequest } from "./request.ts";
import { classifyDetail } from "@t3tools/shared/scientDetailSuggestions";
import { authorizePreviewTab, profileIds } from "./previewProfileAccess.ts";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import { observeFeature } from "../../extensions/connectors/observedFeature.ts";
import { accountSessionScope } from "./scope.ts";
import { profileOf } from "../taskPinRules.ts";
import { accountReadBindings } from "./persistentOpen.ts";
import { authorizePreviewProfile } from "./previewProfileAccess.ts";
import { ScientAccountsToolkit } from "./tools.ts";
import { accountUsage, authorize, withAccountUse } from "./accountUse.ts";
import { fillField } from "./fillField.ts";
import {
  guardedSignIn,
  keepTyped,
  settleKeptOnClose,
  switchedOffFor,
  type SignInAttempt,
} from "./guardedSignIn.ts";
import { recordSignInEnd } from "./signInEnds.ts";
import { answerTabCode, tabCodeLogin } from "./tabCodes.ts";
import { codeSenderSites } from "../signIn/mailCodes.ts";
import { continueWaitingPapers } from "../../papers/getPaper.ts";
import { lookAtAccount, userRunInvocation } from "../checkAccounts.ts";
import { keyOutcome } from "../keyRefusals.ts";
import { checkKey } from "../keyCheck.ts";
import { findProfiles } from "./findProfiles.ts";
import { addAccount } from "./accountAdd.ts";
import { manageAccount, manageBrowserProfiles } from "./accountManage.ts";
import { withCardAllowance } from "./cardAllowance.ts";
import { setUpConnector } from "./connectorSetup.ts";
import {
  addConnector,
  checkConnector,
  controlConnector,
  copyConnector,
  listConnectors,
  saveConnector,
} from "./connectorAuthoring.ts";
import { previewInvoker } from "./broker.ts";
import { getPaper, paperStatus, queuePapers } from "../../papers/getPaper.ts";

const decodeCookies = Schema.decodeUnknownEffect(AccountCookies);
const encodeCookies = Schema.encodeEffect(Schema.fromJsonString(AccountCookies));

const getAccount = Effect.fn("AccountsAgent.getAccount")(function* (
  scope: AccountSessionScope,
  accountId: AccountId,
) {
  const accounts = yield* AccountsService;
  const session = yield* accounts.forSession(scope);
  const account = session.accounts.find((item) => item.accountId === accountId);
  if (!account || !session.agentAccess)
    return yield* fail("denied", "This account is unavailable to this session.");
  return account;
});

/** Where an agent with the user's mail can look for the code a sign-in waits for. */
const codeHint = (account: AccountSummary, result: SignInAttempt) =>
  result.codeSince === undefined || account.details.kind !== "website"
    ? {}
    : {
        code: {
          from: codeSenderSites(account.details.sites),
          sentAfter: DateTime.formatIso(DateTime.makeUnsafe(result.codeSince)),
        },
      };

const checkOne = Effect.fn("AccountsAgent.check")(function* ({
  accountId,
}: {
  readonly accountId: AccountId;
}) {
  const accounts = yield* AccountsService;
  const scope = yield* accountSessionScope();
  const bindings = yield* accountReadBindings(scope);
  const session = yield* accounts.forSession(scope);
  const account = session.agentAccess
    ? session.accounts.find((item) => item.accountId === accountId)
    : undefined;
  if (!account) return yield* fail("not-found", "Use an account from scient_accounts_list.");
  // A cached result may belong to the desktop's session in this same profile.
  const websiteState = (row: AccountSummary, observed?: AccountSignInState) =>
    (bindings.keyed ? observed : row.signIn?.state) ?? "unknown";
  // Only what this agent may use now, without asking: Off, Ask and its profile are not looked at.
  const access = yield* effectiveAccess(account, session, scope);
  if (access.effective !== "allowed")
    return {
      state: account.details.kind === "website" ? websiteState(account) : account.status,
      reason: `${access.why}: not checked.`,
    };
  // A key's service is asked whether it accepts the key; a value that only reads isn't "works".
  let keyCheck: AccountKeyCheck | undefined;
  let observed: AccountSignInState | undefined;
  const reason =
    account.details.kind === "website"
      ? yield* lookAtAccount(
          account,
          scope,
          (yield* bindings.forProfile(profileOf(account))).scientPersistentKey,
        ).pipe(
          Effect.map((state) => {
            observed = state;
            return undefined;
          }),
          Effect.catch((error) => Effect.succeed(error.message)),
        )
      : yield* checkKey(accountId, undefined, scope).pipe(
          Effect.map((result) => {
            keyCheck = result;
            return result === "refused"
              ? "Its service refused the key."
              : result === "readable"
                ? "The saved value reads; its service has no check Scient can run."
                : undefined;
          }),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
  const after =
    (yield* accounts.snapshot).accounts.find((item) => item.accountId === accountId) ?? account;
  const detail = reason ?? after.signIn?.detail ?? after.statusMessage;
  return {
    // A key's saved value can read fine while its service refuses it: a refusal is said.
    state:
      after.details.kind === "website"
        ? websiteState(after, observed)
        : after.signIn?.state === "failed" || keyCheck === "refused"
          ? "refused"
          : after.status,
    ...(detail ? { reason: detail } : {}),
    ...(after.secrets.password?.verifiedAt
      ? { lastWorked: after.secrets.password.verifiedAt }
      : {}),
    ...(after.details.kind === "website" && after.details.profileId
      ? { profileId: after.details.profileId }
      : {}),
    ...(signInHeld(after, yield* Clock.currentTimeMillis) ? { held: true } : {}),
  };
});

export const accountAgentOperations = {
  // check_all looks at each account as the agent's own Check does: it never signs in.
  scient_account_manage: (input: Parameters<typeof manageAccount>[0]) =>
    manageAccount(input, (accountId) => checkOne({ accountId })),
  scient_browser_profiles: manageBrowserProfiles,
  scient_account_check: checkOne,
  scient_personal_details: Effect.fn("AccountsAgent.details")(function* (input: {
    type?: string | undefined;
    informationProfile?: string | undefined;
    field?: string | undefined;
    task?: string | undefined;
    tabId?: PreviewTabId | undefined;
    query?: string | undefined;
    id?: string | undefined;
    offset?: number | undefined;
    accountId?: string | undefined;
    profileId?: string | undefined;
  }) {
    const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
    const requestedKind = input.field ? classifyDetail({ label: input.field }) : undefined;
    return yield* observeFeature(
      requestedKind === "id" || requestedKind === "signature" ? undefined : analytics,
    )("accounts.detail_lookup", {
      variant: input.field ? "field" : input.id ? "chosen" : input.query ? "query" : "browse",
    })(
      Effect.gen(function* () {
        const scope = yield* accountSessionScope();
        const accounts = yield* AccountsService;
        if (!scope.projectId || !accounts.personalDetails)
          return yield* fail("denied", "Open a project to use shared personal details.");
        const invocation = yield* AgentInvocationContext;
        const tabId = input.field ? input.tabId : undefined;
        if (tabId && !invocation.capabilities.has("preview"))
          return yield* fail("denied", "Browser access required.");
        const broker = invocation.capabilities.has("preview")
          ? Option.getOrUndefined(yield* Effect.serviceOption(PreviewAutomationBroker))
          : undefined;
        const status = broker
          ? yield* broker
              .invoke<PreviewAutomationStatus>({
                scope: invocation,
                operation: "status",
                input: {},
                ...(tabId ? { tabId } : {}),
                updateCurrentTab: false,
              })
              .pipe(Effect.orElseSucceed(() => undefined))
          : undefined;
        if (tabId && !status) return yield* fail("unavailable", "Cannot check the active tab.");
        const session = yield* accounts.forSession(scope, status ? profileIds(status) : undefined);
        if (!session.agentAccess)
          return yield* fail("denied", "Agent access to Accounts is turned off.");
        const visibleProfiles = new Set<string>(
          session.profiles.filter((p) => p.access !== "off").map((p) => p.profileId),
        );
        const eligible = session.accounts.filter(
          (account) =>
            account.controls.access !== "off" &&
            (account.details.kind !== "website" ||
              !account.details.profileId ||
              visibleProfiles.has(account.details.profileId)),
        );
        const visibleAccounts = new Set<string>(eligible.map((a) => a.accountId));
        if (
          (input.accountId && !visibleAccounts.has(input.accountId)) ||
          (input.profileId && !visibleProfiles.has(input.profileId))
        )
          return yield* fail("denied", "That linked account or profile is unavailable.");
        const options = { ...input, visibleProfiles, visibleAccounts };
        if (input.field) {
          const hint = { label: input.field, ...(input.task ? { task: input.task } : {}) };
          const kind = classifyDetail(hint);
          if (!kind) return { count: 0, matches: [], reason: "unsupported" };
          if (kind === "id" || kind === "signature")
            return {
              count: 0,
              matches: [],
              reason: "manual",
              guidance:
                "IDs and signatures cannot be shared with projects or retrieved by agents. Ask the owner to focus the field in Scient, select a saved item if available, review the destination and approve Fill once or Attach once. Never request a value in chat. Do not submit.",
            };
          let origin = "",
            profileId: string = input.profileId ?? "";
          if (input.tabId && status) {
            const tab = yield* authorizePreviewTab(scope, status, input.tabId);
            origin = URL.parse(tab.url ?? "")?.origin ?? "";
            profileId = tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
          }
          if (input.profileId && input.tabId && profileId !== input.profileId)
            return yield* fail("denied", "The tab uses a different browser profile.");
          const context = { origin, profileId, accounts: eligible };
          return yield* accounts.personalDetails.find(scope.projectId, input.query ?? "", {
            ...options,
            suggestion: { hint, context },
          });
        }
        return yield* accounts.personalDetails.find(scope.projectId, input.query ?? "", options);
      }),
      (result) => ({
        result:
          result.reason === "manual"
            ? "manual"
            : !result.count
              ? "none"
              : result.count > 1
                ? "ambiguous"
                : "unique",
        basis: result.reason ?? "none",
      }),
    );
  }),
  scient_accounts_list: Effect.fn("AccountsAgent.list")(function* () {
    const accounts = yield* AccountsService;
    const scope = yield* accountSessionScope();
    const invocation = yield* AgentInvocationContext;
    const broker = yield* PreviewAutomationBroker;
    const browser = invocation.capabilities.has("preview")
      ? yield* broker
          .invoke<PreviewAutomationStatus>({
            scope: invocation,
            operation: "status",
            input: {},
            updateCurrentTab: false,
          })
          .pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    const session = yield* accounts.forSession(
      scope,
      browser?.profiles?.map((profile) => profile.id),
    );
    const effective = session.agentAccess
      ? new Map(
          yield* Effect.forEach(session.accounts, (account) =>
            Effect.map(
              effectiveAccess(account, session, scope),
              (access) => [account.accountId, access] as const,
            ),
          ),
        )
      : new Map();
    const now = yield* Clock.currentTimeMillis;
    const saved = yield* accounts.snapshot.pipe(Effect.orElseSucceed(() => undefined));
    const health = new Map(
      (saved?.passwordHealth ?? []).map((entry) => [entry.accountId, entry.finding] as const),
    );
    const confirmed = confirmedWays({ accounts: session.accounts, sets: saved?.accountSets });
    const sameAccount = (account: AccountSummary) => {
      const others = confirmed({ type: "account", accountId: account.accountId }).flatMap((way) =>
        way.type === "account" && way.accountId !== account.accountId ? [way.accountId] : [],
      );
      return others.length ? { sameAccount: others } : {};
    };
    return {
      accounts: session.agentAccess
        ? session.accounts.map((account) => ({
            accountId: account.accountId,
            name: account.name,
            kind: account.details.kind,
            sites: "sites" in account.details ? account.details.sites : [],
            // A site can hold several accounts, and only this tells them apart.
            ...(account.controls.access !== "off" &&
            "username" in account.details &&
            account.details.username
              ? { username: account.details.username }
              : {}),
            access: account.controls.access,
            readable: account.controls.visibility === "readable",
            status: account.status,
            usage: accountUsage(account),
            ...(account.signIn ? { signIn: account.signIn.state } : {}),
            ...(account.signIn?.detail ? { reason: account.signIn.detail } : {}),
            ...(account.secrets.password?.verifiedAt
              ? { lastWorked: account.secrets.password.verifiedAt }
              : {}),
            ...(account.details.kind === "website" && account.details.profileId
              ? { profileId: account.details.profileId }
              : {}),
            ...sameAccount(account),
            ...(signInHeld(account, now) ? { held: true } : {}),
            ...(account.secrets.totp ? { twoFactor: true } : {}),
            ...(account.secrets["recovery"]?.left
              ? { backupCodes: account.secrets["recovery"].left }
              : {}),
            ...(health.has(account.accountId)
              ? { passwordHealth: health.get(account.accountId)! }
              : {}),
            ...effective.get(account.accountId),
          }))
        : [],
      profiles: session.agentAccess
        ? session.profiles
            .filter((profile) => profile.profileId !== INCOGNITO_BROWSER_PROFILE_ID)
            .map((profile) => ({
              profileId: profile.profileId,
              name:
                browser?.profiles?.find((item) => item.id === profile.profileId)?.name ??
                profile.source?.profileName ??
                profile.profileId,
              ...(profile.source?.email ? { email: profile.source.email } : {}),
              usage:
                profile.access === "off"
                  ? []
                  : profile.scriptSignIn
                    ? ["preview_open", "scient_account_browser_session"]
                    : ["preview_open"],
              access: profile.access,
              scriptSignIn: profile.scriptSignIn,
            }))
        : [],
      // Read only: no agent tool turns it on or off; the person does, in Accounts.
      renewAutomatically: yield* accounts.renewAutomatically,
    };
  }),
  scient_account_credentials: Effect.fn("AccountsAgent.credentials")(function* ({
    accountId,
  }: {
    accountId: AccountId;
  }) {
    const scope = yield* accountSessionScope();
    return yield* withAccountUse(
      scope,
      { type: "account", accountId },
      "credentials",
      Effect.gen(function* () {
        const accounts = yield* AccountsService;
        const files = yield* AccountSessionFiles;
        const account = yield* getAccount(scope, accountId);
        if (account.controls.visibility !== "readable")
          return yield* fail(
            "denied",
            "This account is hidden. The user can make it readable in Settings → Accounts & secrets.",
          );
        // Recovery codes and the dedicated HUJI fields stay in the sign-in flow.
        const fields = Object.keys(account.secrets).filter(
          (field) => !["recovery", ...HUJI_SIGN_IN_FIELDS].includes(field),
        );
        const values = yield* accounts.resolveSecrets(accountId, fields);
        if (fields.some((field) => values[field] === undefined))
          return yield* fail("unavailable", "An account value is unavailable.");
        const issuance = yield* files.begin(scope.threadId);
        const content = yield* Effect.try({
          try: () => credentialContents(account, values, issuance.directory),
          catch: () =>
            fail("invalid-input", "The account cannot be represented safely in credential files."),
        });
        yield* accounts.authorizeUse(scope, { type: "account", accountId }, { since: account });
        const paths = yield* files.issue(
          issuance,
          [accountGrant(account)],
          Object.entries(content.files),
        );
        return { paths, usage: content.usage };
      }),
    );
  }, withCardAllowance),
  scient_account_fill: Effect.fn("AccountsAgent.fillTool")(function* ({
    accountId,
    ...input
  }: ToolInput<"scient_account_fill">) {
    const scope = yield* accountSessionScope();
    const bindings = yield* accountReadBindings(scope);
    return yield* withAccountUse(
      scope,
      { type: "account", accountId },
      "sign-in",
      Effect.flatMap(getAccount(scope, accountId), (account) =>
        Effect.gen(function* () {
          // An agent's fill is Scient typing by itself: the switch applies, as to its sign-ins.
          const off = yield* switchedOffFor(account.name);
          if (off !== undefined) return yield* fail("denied", off);
          return yield* fillField(
            scope,
            account,
            input,
            yield* bindings.forProfile(profileOf(account)),
          );
        }),
      ),
    );
  }, withCardAllowance),
  scient_account_sign_in: Effect.fn("AccountsAgent.signInTool")(function* ({
    accountId,
    tabId,
    code,
  }: ToolInput<"scient_account_sign_in">) {
    const scope = yield* accountSessionScope();
    const account = yield* getAccount(scope, accountId);
    const result = yield* guardedSignIn({
      page: { tabId },
      signIn: account,
      caller: { kind: "agent", scope },
      code,
    });
    // Papers waiting for this sign-in go on, as after the user's own.
    if (result.outcome === "signed-in")
      yield* continueWaitingPapers((yield* AgentInvocationContext).environmentId, accountId);
    const { codeSince: _codeSince, ...shown } = result;
    return { ...shown, ...codeHint(account, result) };
  }, withCardAllowance),
  scient_account_request: Effect.fn("AccountsAgent.request")(function* (
    input: ToolInput<"scient_account_request">,
  ) {
    const scope = yield* accountSessionScope();
    const accountId = input.accountId;
    return yield* withAccountUse(
      scope,
      { type: "account", accountId },
      "request",
      Effect.gen(function* () {
        const accounts = yield* AccountsService;
        const files = yield* AccountSessionFiles;
        const account = yield* getAccount(scope, accountId);
        if (account.details.kind !== "api-key")
          return yield* fail("invalid-input", "Choose an API key account for a request.");
        const details = account.details;
        const values = yield* accounts.resolveSecrets(accountId, ["token"]);
        if (!values.token) return yield* fail("unavailable", "The account key is unavailable.");
        // The store may have waited on a prompt: Off, a narrower scope or any edit since (sites,
        // permission, auth style, key) stops it; the request uses the row as it was authorized.
        yield* accounts.authorizeUse(scope, { type: "account", accountId }, { since: account });
        const services = yield* Effect.context<never>();
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            accountRequest(
              input,
              details.sites,
              account.controls.permission === "read-only",
              details.auth,
              Redacted.value(values.token!),
              signal,
              undefined,
              (url) =>
                Effect.runPromiseWith(services)(
                  accounts.authorizeUse(
                    scope,
                    { type: "account", accountId },
                    { since: account, origin: url.origin },
                  ),
                ),
            ),
          catch: (cause) =>
            isAccountsError(cause)
              ? cause
              : fail("denied", "The account request could not be completed."),
        });
        const outcome = keyOutcome(response);
        if (accounts.reportKeyUse && outcome) {
          const url = new URL(input.url);
          // A stable operation identity, without storing user-supplied URLs or query values.
          const id = typedDigest([input.method.toUpperCase(), url.origin, url.pathname].join("\0"));
          yield* accounts
            .reportKeyUse(
              accountId,
              { kind: "request", id },
              outcome,
              typedDigest(Redacted.value(values.token!)),
            )
            .pipe(Effect.exit);
        }
        const note =
          outcome === "invalid"
            ? {
                note: "The service reports an invalid key. Use scient_account_add with this accountId to replace it.",
              }
            : outcome === "permission"
              ? { note: "Access denied. Check permissions for this operation and resource." }
              : outcome === "refused"
                ? { note: "Authentication failed. Check the service and authentication settings." }
                : {};
        if (response.text && response.bytes.byteLength <= 256 * 1024)
          return {
            status: response.status,
            body: new TextDecoder().decode(response.bytes),
            ...note,
          };
        const path = (yield* files.issue(
          yield* files.begin(scope.threadId),
          [accountGrant(account)],
          [[`${accountId}-response`, response.bytes]],
        ))[0]!;
        return { status: response.status, path, ...note };
      }),
    );
  }, withCardAllowance),
  scient_account_find_profile: Effect.fn("AccountsAgent.findProfile")(function* (
    input: ToolInput<"scient_account_find_profile">,
  ) {
    const scope = yield* accountSessionScope();
    const invocation = yield* AgentInvocationContext;
    // One call checks a list: each page is tried as the earlier ones were, stopping at an opener.
    if (input.urls) {
      const pages = yield* Effect.forEach(input.urls, (url) =>
        findProfiles(scope, invocation, url, {
          profileIds: input.profileIds,
          stopAtFirstOpen: true,
        }).pipe(
          Effect.map((found) => {
            const best = found.profiles.find((profile) => profile.profileId === found.best);
            return {
              url,
              ...(best ? { best: best.profileId } : {}),
              ...(best?.account ? { account: best.account } : {}),
              ...(best?.unverifiedAccount ? { unverifiedAccount: best.unverifiedAccount } : {}),
              ...(best?.openUrl ? { openUrl: best.openUrl } : {}),
              profiles: found.profiles,
            };
          }),
        ),
      );
      const checked: ToolOutput<"scient_account_find_profile"> = {
        profiles: [],
        pages,
        next: "For a page with best, call preview_open with its openUrl (else its url), profileId set to best and reuseExistingTab false. A page without best needs a sign-in: open it and the person is asked.",
      };
      return checked;
    }
    const found = yield* findProfiles(scope, invocation, input.url ?? "", {
      profileIds: input.profileIds,
    });
    if (!found.best) {
      const missing: ToolOutput<"scient_account_find_profile"> = {
        ...found,
        next:
          found.uncheckedProfileIds || found.skipped
            ? "Check IDs and access in scient_accounts_list. For an Ask profile, use preview_open with its profileId and reuseExistingTab false to request approval."
            : "Check scient_accounts_list for a matching sign-in. If the user wants to sign in, use scient_account_sign_in. Otherwise check the URL and access with the user.",
      };
      return missing;
    }
    const opens: ToolOutput<"scient_account_find_profile"> = {
      ...found,
      next: "To continue, call preview_open with the best profile's openUrl (else the same URL), profileId set to best and reuseExistingTab false. Verify the signed-in identity before acting.",
    };
    return opens;
  }),
  scient_account_browser_session: Effect.fn("AccountsAgent.browserSession")(function* (
    input: ToolInput<"scient_account_browser_session">,
  ) {
    const scope = yield* accountSessionScope();
    const invocation = yield* AgentInvocationContext;
    if (!invocation.capabilities.has("preview"))
      return yield* fail("denied", "Browser access is disabled for this session.");
    if (
      !URL.canParse(input.url) ||
      new URL(input.url).protocol !== "https:" ||
      new URL(input.url).username ||
      new URL(input.url).password
    )
      return yield* fail("invalid-input", "Choose an HTTPS site for the browser session.");
    const accounts = yield* AccountsService;
    const broker = yield* PreviewAutomationBroker;
    const files = yield* AccountSessionFiles;
    const bindings = yield* accountReadBindings(scope);
    const account =
      input.accountId === undefined ? undefined : yield* getAccount(scope, input.accountId);
    if (
      account &&
      (account.details.kind !== "website" || !anySiteMatches(account.details.sites, input.url))
    )
      return yield* fail("denied", "The requested site does not match this website account.");
    const { accounts: rows } = yield* accounts.snapshot;
    // The session at a university's sign-in service opens its mail and records too.
    if (isUniversitySignInService(rows, input.url))
      return yield* fail("denied", "A university's sign-in stays in the browser.");
    // A sign-in under way on the site is the user's until it ends.
    const signingIn = new Set((yield* accounts.attempts).map((attempt) => attempt.accountId));
    if (
      rows.some(
        (row) =>
          signingIn.has(row.accountId) &&
          row.details.kind === "website" &&
          anySiteMatches(row.details.sites, input.url),
      )
    )
      return yield* fail("denied", "The user is signing in to this site. Wait for the sign-in.");
    const profileId =
      input.profileId ??
      (account?.details.kind === "website" ? account.details.profileId : undefined) ??
      (account && bindings.keyed ? profileOf(account) : undefined);
    const background = {
      updateCurrentTab: false,
      mapError: () => fail("unavailable", "The browser session could not be exported."),
    };
    const status = yield* previewInvoker<AccountsError>(
      broker,
      invocation,
      background,
    )<PreviewAutomationStatus>("status", {});
    const open = {
      ...(profileId === undefined ? {} : { profileId }),
      reuseExistingTab: false,
      open: false,
    };
    if (account)
      yield* authorize(scope, { type: "account", accountId: account.accountId }, "browser-session");
    const profile = yield* authorizePreviewProfile(scope, status, open, "browser-session");
    // Both grants as they stand once allowed: the files go if either changes.
    const granted = account ? yield* getAccount(scope, account.accountId) : undefined;
    const grants = [profileGrant(profile.record), ...(granted ? [accountGrant(granted)] : [])];
    const target: AccountTarget = { type: "profile", profileId: profile.profileId };
    const operation = Effect.gen(function* () {
      if (bindings.keyed && granted && profileOf(granted) !== profile.profileId)
        return yield* fail("denied", "This account's browser profile changed. Check it again.");
      const persistent = yield* bindings.forProfile(profile.profileId);
      const invoke = previewInvoker<AccountsError>(broker, invocation, {
        ...background,
        persistent,
      });
      // An owned desktop tab can have the same profile id and a different cookie jar.
      const existing =
        !bindings.keyed &&
        status.tabs?.find((tab) => tab.ownedByCaller && tab.profileId === profile.profileId);
      const opened = existing
        ? { tabId: existing.tabId }
        : yield* accounts.admitProfileTab(
            profile.profileId,
            scope.threadId,
            invoke<PreviewAutomationStatus>("open", { ...open, profileId: profile.profileId }),
          );
      if (!opened.tabId)
        return yield* fail("unavailable", "No browser tab is available for this profile.");
      const tabId = opened.tabId;
      if (bindings.keyed)
        yield* Effect.addFinalizer(() => invoke("close", {}, tabId).pipe(Effect.ignore));
      // While a sign-in runs or waits in the profile, any of its sites may be that sign-in's by
      // now, through any tab: none of the profile's sessions leaves it until the sign-in ends.
      if (
        (yield* accounts.attempts).some(
          (attempt) => attempt.profileId === undefined || attempt.profileId === profile.profileId,
        )
      )
        return yield* fail(
          "denied",
          "The user is signing in on this tab. Wait for scient_account_sign_in.",
        );
      const raw = yield* invoke<unknown>("accountCookies", { urls: [input.url] }, tabId);
      const cookies = yield* decodeCookies(raw).pipe(
        Effect.mapError(() => fail("unavailable", "The browser session could not be read.")),
      );
      const jar = yield* Effect.try({
        try: () => netscapeCookieJar(cookies),
        catch: () => fail("unsupported", "The browser session contains an unsupported cookie."),
      });
      yield* accounts.authorizeUse(scope, target);
      if (granted)
        yield* accounts.authorizeUse(
          scope,
          { type: "account", accountId: granted.accountId },
          { since: granted, origin: new URL(input.url).origin },
        );
      const name = `${profile.profileId}-cookies`;
      const paths = yield* files.issue(yield* files.begin(scope.threadId), grants, [
        [`${name}.txt`, jar],
        [
          `${name}.json`,
          yield* encodeCookies(cookies).pipe(
            Effect.mapError(() => fail("unavailable", "The browser session could not be encoded.")),
          ),
        ],
      ]);
      const jarPath = paths[0]!;
      return {
        paths,
        usage: `curl --cookie ${shellQuote(jarPath)} ${shellQuote(new URL(input.url).origin)}; Python: import http.cookiejar, requests; jar = http.cookiejar.MozillaCookieJar(${shellQuote(jarPath)}); jar.load(ignore_discard=True); requests.get(${shellQuote(new URL(input.url).origin)}, cookies=jar)`,
      };
    }).pipe(Effect.scoped);
    return yield* operation.pipe(
      Effect.onExit((exit) =>
        Effect.all(
          [
            accounts.recordUse({
              target,
              action: "browser-session",
              threadId: scope.threadId,
              ...(scope.projectId === undefined ? {} : { projectId: scope.projectId }),
              outcome: exit._tag === "Success" ? "ok" : "error",
            }),
            ...(account
              ? [
                  accounts.recordUse({
                    target: { type: "account", accountId: account.accountId },
                    action: "browser-session",
                    threadId: scope.threadId,
                    ...(scope.projectId === undefined ? {} : { projectId: scope.projectId }),
                    outcome: exit._tag === "Success" ? "ok" : "error",
                  }),
                ]
              : []),
          ],
          { discard: true },
        ),
      ),
    );
  }, withCardAllowance),
  scient_account_add: addAccount,
  scient_connector_setup: setUpConnector,
  scient_connector_list: listConnectors,
  scient_connector_add: addConnector,
  scient_connector_control: controlConnector,
  scient_connector_copy: copyConnector,
  scient_connector_check: checkConnector,
  scient_connector_save: saveConnector,
  scient_paper_get: getPaper,
  scient_papers_queue: queuePapers,
  scient_papers_status: paperStatus,
} satisfies Parameters<typeof ScientAccountsToolkit.toLayer>[0];
type ToolInput<K extends keyof typeof ScientAccountsToolkit.tools> = Schema.Schema.Type<
  (typeof ScientAccountsToolkit.tools)[K]["parametersSchema"]
>;
type ToolOutput<K extends keyof typeof ScientAccountsToolkit.tools> = Schema.Schema.Type<
  (typeof ScientAccountsToolkit.tools)[K]["successSchema"]
>;

/**
 * What applies to this session's use of an account, with why: the account's access in this
 * project and conversation, and for a website the browser profile that holds its session.
 */
const effectiveAccess = Effect.fn("AccountsAgent.effectiveAccess")(function* (
  account: AccountSummary,
  session: { readonly profiles: ReadonlyArray<BrowserProfileRecord> },
  scope: AccountSessionScope,
) {
  const accounts = yield* AccountsService;
  const decided = yield* accounts.peek(scope, { type: "account", accountId: account.accountId });
  if (decided.decision === "denied") return { effective: "off", why: "Off for agents" } as const;
  const profileId = account.details.kind === "website" ? account.details.profileId : undefined;
  if (profileId !== undefined) {
    const profile = session.profiles.find((item) => item.profileId === profileId);
    // Listed profiles are this session's: one missing is out of its project, or folded away.
    if (profile === undefined || profile.access === "off")
      return { effective: "off", why: "Its browser profile is off for agents here" } as const;
    const byProfile = yield* accounts.peek(scope, { type: "profile", profileId });
    if (byProfile.decision === "ask" && decided.decision === "allowed")
      return { effective: "ask", why: "Its browser profile asks the user first" } as const;
  }
  return decided.decision === "ask"
    ? ({ effective: "ask", why: "Asks the user first" } as const)
    : ({ effective: "allowed" } as const);
});

/**
 * The user's own sign-in to a row, beside their conversation: it runs on after the reply, which
 * names the tab when it needs to be shown. Shutdown interrupts the service-scoped run.
 */
const signInAsPerson = Effect.fn("AccountsAgent.signInAsPerson")(function* (
  scope: Scope.Scope,
  input: PreparedSignIn,
  environmentId: EnvironmentId,
) {
  const accounts = yield* AccountsService;
  const account = (yield* accounts.snapshot).accounts.find(
    (row) => row.accountId === input.accountId,
  );
  if (account?.details.kind !== "website")
    return yield* new AccountsError({
      reason: "invalid-input",
      message: "Choose a website or university to sign in to.",
    });
  if (input.hujiSetup) {
    const result = yield* guardedSignIn({
      signIn: account,
      caller: { kind: "person", hujiSetup: input.hujiSetup },
    }).pipe(
      Effect.provideService(
        AgentInvocationContext,
        userRunInvocation(HUJI_TRIAL_THREAD, environmentId),
      ),
    );
    if (result.outcome !== "signed-in" || !result.tabId)
      return yield* new AccountsError({
        reason: "unavailable",
        message: result.message ?? "Could not verify the HUJI setup. Nothing was saved.",
        hujiTrialStop: result.hujiTrialStop,
      });
    return {
      tabId: result.tabId,
      threadId: HUJI_TRIAL_THREAD,
      finished: true as const,
      ...(result.hujiSetupVersion ? { hujiSetupVersion: result.hujiSetupVersion } : {}),
    };
  }
  const quiet = input.quietUniversity && !input.tabId && universityDetails(account.details);
  let owner = input.threadId;
  const opened = yield* Deferred.make<PreviewTabId>();
  const reveal = (tabId: PreviewTabId) => Deferred.succeed(opened, tabId).pipe(Effect.asVoid);
  const services = yield* Effect.context<
    AccountsService | FileSystem.FileSystem | Path.Path | PreviewAutomationBroker
  >();
  const profileAnalytics = input.hujiSetupVersion
    ? Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService))
    : undefined;
  const started = performance.now();
  const signing = yield* guardedSignIn({
    signIn: account,
    ...(input.tabId ? { page: { tabId: input.tabId } } : {}),
    caller: {
      kind: "person",
      ...(input.hujiSetupVersion ? { hujiSetupVersion: input.hujiSetupVersion } : {}),
      onResume: (threadId) => {
        owner = threadId;
      },
      ...(quiet ? { onInteraction: reveal } : {}),
      afterSignIn: continueWaitingPapers(environmentId, account.accountId).pipe(
        Effect.provideContext(services),
      ),
      ...(input.discardIfUnfinished
        ? { discardIfUnfinished: input.madeAt ?? account.updatedAt }
        : {}),
    },
    ...(quiet ? {} : { onTab: reveal }),
  }).pipe(
    Effect.onExit((exit) => recordSignInEnd(account.accountId, exit)),
    Effect.onExit(
      (exit) =>
        profileAnalytics
          ?.record("feature.used", {
            feature: "accounts.huji_profile",
            durationMs: Math.round(performance.now() - started),
            outcome:
              exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)
                ? "cancelled"
                : exit._tag === "Success" && exit.value.outcome === "signed-in"
                  ? "ok"
                  : "error",
          })
          .pipe(Effect.ignoreCause()) ?? Effect.void,
    ),
    Effect.provideService(AgentInvocationContext, userRunInvocation(input.threadId, environmentId)),
    Effect.forkIn(scope),
  );
  return yield* Deferred.await(opened).pipe(
    Effect.map((tabId) => ({ tabId, threadId: owner })),
    Effect.raceFirst(
      Fiber.join(signing).pipe(
        Effect.flatMap((ended) =>
          quiet && ended.tabId && ended.outcome === "signed-in"
            ? Effect.succeed({
                tabId: ended.tabId,
                threadId: input.threadId,
                finished: true as const,
              })
            : Effect.fail(
                new AccountsError({
                  reason: "unavailable",
                  message:
                    ("message" in ended && ended.message) ||
                    "The browser could not open the sign-in.",
                }),
              ),
        ),
      ),
    ),
  );
});

/** The person's own sign-ins, and what they type in one Scient runs, for the server's life. */
export class AccountAgentService extends Context.Service<
  AccountAgentService,
  {
    readonly signInAsPerson: (
      input: PreparedSignIn,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      {
        readonly tabId: PreviewTabId;
        readonly threadId: ThreadId;
        readonly finished?: true;
        readonly hujiSetupVersion?: string;
      },
      AccountsError,
      PreviewAutomationBroker | FileSystem.FileSystem | Path.Path
    >;
    readonly keepTyped: (input: AccountKeepTypedInput) => Effect.Effect<{ readonly kept: boolean }>;
    /** A code box in the person's own tab: its code is answered there, once per tab at a time. */
    readonly watchTabCode: (
      input: AccountTabCodeInput,
      environmentId: EnvironmentId,
    ) => Effect.Effect<{ readonly watching: boolean }, never, PreviewAutomationBroker>;
  }
>()("t3/scient/accounts/agent/AccountAgentService") {}

export const layer = Layer.effect(
  AccountAgentService,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const accounts = yield* AccountsService;
    // A kept sign-in ends with its tab, however the tab went: the browser's closed event says so.
    const previews = yield* Effect.serviceOption(PreviewManager);
    if (Option.isSome(previews))
      yield* settleKeptOnClose(yield* previews.value.subscribeEvents).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.forkScoped,
      );
    /** The person's tabs whose code step is being answered, by thread and tab. */
    const watching = new Set<string>();
    const opening = new Map<AccountId, ReturnType<typeof signInAsPerson>>();
    return AccountAgentService.of({
      watchTabCode: Effect.fn("AccountAgentService.watchTabCode")(function* (
        input: AccountTabCodeInput,
        environmentId: EnvironmentId,
      ) {
        const tab = `${input.threadId}\u0000${input.tabId}`;
        const admitted = yield* Deferred.make<boolean>();
        // Reserving the tab and starting its handler are one step, and the handler alone clears
        // the reservation, however it ends: not admitted, answered, or interrupted while it looks.
        // A request given up while the tab is still being looked at takes the look with it.
        const watchingNow = yield* Effect.uninterruptibleMask((restore) =>
          Effect.suspend(() => {
            if (watching.has(tab)) return Effect.succeed(true);
            watching.add(tab);
            return tabCodeLogin(input).pipe(
              Effect.orElseSucceed(() => undefined),
              Effect.tap((found) => Deferred.succeed(admitted, found !== undefined)),
              Effect.flatMap((found) =>
                found === undefined ? Effect.void : answerTabCode(input, found),
              ),
              Effect.ignore,
              // Clear the reservation before answering "not admitted", so a request that follows
              // at once starts its own handler instead of seeing a reservation about to go.
              Effect.ensuring(
                Effect.sync(() => void watching.delete(tab)).pipe(
                  Effect.andThen(Deferred.succeed(admitted, false)),
                ),
              ),
              Effect.provideService(AccountsService, accounts),
              Effect.provideService(
                AgentInvocationContext,
                userRunInvocation(input.threadId, environmentId),
              ),
              Effect.forkIn(scope, { startImmediately: true }),
              Effect.flatMap((handler) =>
                restore(Deferred.await(admitted)).pipe(
                  Effect.onInterrupt(() => Fiber.interrupt(handler)),
                ),
              ),
            );
          }),
        );
        return { watching: watchingNow };
      }),
      signInAsPerson: Effect.fn("AccountAgentService.signInAsPerson")(function* (
        input: PreparedSignIn,
        environmentId: EnvironmentId,
      ) {
        if (input.hujiSetup) {
          if (
            opening.has(input.accountId) ||
            (yield* accounts.attempts).some((item) => item.accountId === input.accountId)
          )
            return yield* fail("conflict", "Finish the current sign-in before testing HUJI codes.");
          // A test cannot join a sign-in opened with different credentials.
          return yield* signInAsPerson(scope, input, environmentId).pipe(
            Effect.provideService(AccountsService, accounts),
          );
        }
        const start = yield* Effect.cached(
          Effect.gen(function* () {
            const current = (yield* accounts.attempts).find(
              (item) => item.state !== "pending" && item.accountId === input.accountId,
            );
            if (current?.state === "person")
              return { threadId: current.threadId, tabId: current.tabId };
            if (current)
              return yield* new AccountsError({
                reason: "conflict",
                message:
                  "Sign-in is already in progress. Finish it in the open tab or try again when it ends.",
              });
            return yield* signInAsPerson(scope, input, environmentId);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                opening.delete(input.accountId);
              }),
            ),
          ),
        );
        // Share presses through the first interaction or quiet completion.
        const running = opening.get(input.accountId) ?? start;
        opening.set(input.accountId, running);
        return yield* running.pipe(Effect.provideService(AccountsService, accounts));
      }),
      keepTyped: Effect.fn("AccountAgentService.keepTyped")(function* (
        input: AccountKeepTypedInput,
      ) {
        return yield* keepTyped(input).pipe(Effect.provideService(AccountsService, accounts));
      }),
    });
  }),
);
