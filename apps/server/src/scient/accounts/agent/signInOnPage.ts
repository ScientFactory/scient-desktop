import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Queue from "effect/Queue";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { pageIdentityContradicts, signInsForPage } from "@t3tools/shared/scientAccountSignIn";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { authorizationDecision } from "../AccountDecisions.ts";
import { AccountsService, type AccountSessionScope } from "../AccountsService.ts";
import { pinBinds, pinInUse, pinRefusal, UNKNOWN_RUN } from "../taskPinRules.ts";
import { previewInvoker } from "./broker.ts";
import { guardedSignIn } from "./guardedSignIn.ts";
import { accountReadBindings, type PersistentOpen } from "./persistentOpen.ts";
import { classifyProfilePage } from "./profileClassification.ts";
import { ProfileDetection, profileDetectionScript } from "./profileDetection.ts";

const decodePage = Schema.decodeUnknownEffect(ProfileDetection);

interface SignInPage {
  readonly requestedUrl: string;
  readonly pageUrl: string;
  readonly tabId: PreviewTabId;
  readonly profileId: string | undefined;
  readonly persistent?: PersistentOpen | undefined;
}

/** Navigation may have no open request. A supplied binding must still belong to this job and tab. */
export const pageBinding = Effect.fn("AccountsAgent.pageBinding")(function* (
  scope: AccountSessionScope,
  { profileId, persistent }: Pick<SignInPage, "profileId" | "persistent">,
) {
  const bindings = yield* accountReadBindings(scope);
  if (bindings.keyed && !profileId) return null;
  const resolved = yield* bindings.forProfile(profileId ?? DEFAULT_BROWSER_PROFILE_ID);
  return persistent && persistent.scientPersistentKey !== resolved.scientPersistentKey
    ? null
    : resolved;
});

/** A task pin or a login already filled in this tab binds the choice. A stale choice never falls back. */
export const selectedPageLogin = Effect.fn("AccountsAgent.selectedPageLogin")(function* (
  scope: AccountSessionScope,
  input: SignInPage,
  environmentId: EnvironmentId,
) {
  const accounts = yield* AccountsService;
  if (scope.scheduledTaskId === UNKNOWN_RUN) return null;
  const saved = scope.scheduledTaskId
    ? yield* accounts.taskPinOf(scope.scheduledTaskId)
    : undefined;
  if (saved === "unreadable") return null;
  const pinned = saved && pinBinds(saved, scope.projectId) ? saved : undefined;
  const pin = pinned?.using ? pinInUse(pinned, yield* accounts.snapshot) : pinned;
  if (pinned && !pin) return null;
  const filled = yield* accounts.filledTab(scope.threadId, input.tabId);
  const chosen =
    filled && URL.parse(filled.url)?.origin === URL.parse(input.pageUrl)?.origin
      ? filled.accountId
      : undefined;
  const accountId = pin?.accountId ?? chosen;
  if (!accountId) return undefined;
  if (chosen && chosen !== accountId) return null;
  const { accounts: rows } = yield* accounts.forSession(scope);
  const row = rows.find((account) => account.accountId === accountId);
  if (!row || row.details.kind !== "website") return null;
  if (
    pin &&
    (pin.environmentId !== environmentId ||
      pin.profileId !== input.profileId ||
      pinRefusal(pin, { type: "account", accountId }, row))
  )
    return null;
  return { accountId, pinned: !!pin, details: row.details };
});

export const unverifiedLogin = (pinned = false) =>
  `Scient couldn't verify the ${pinned ? "pinned" : "selected"} sign-in on the requested page. Check the account before continuing.`;

const siteOfPage = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;

/** The sign-in copied from the desktop no longer works here, and no row of this computer's fits. */
export const refusedCopyNote = (
  input: { readonly requestedUrl: string; readonly copiedFrom: string },
  unattended: boolean,
) => {
  const site = siteOfPage(input.requestedUrl);
  return unattended
    ? `${site} refused the sign-in copied from ${input.copiedFrom}, and nobody is here to sign in on this computer. Stop and say so; the user sees it in Accounts.`
    : `${site} refused the sign-in copied from ${input.copiedFrom}. Call scient_account_add with kind website and site ${site}: the user signs in once on this computer in a card, and it stays here.`;
};

/**
 * Signs in on a login page with the saved sign-in for this page or the page the agent asked for,
 * so an agent never chains list, find and sign-in. Only Allowed accounts: an Ask account waits for
 * the agent to ask, by calling the sign-in tool. Undefined when there is nothing to say.
 */
export const signInOnPage = Effect.fn("AccountsAgent.signInOnPage")(function* (
  scope: AccountSessionScope,
  input: SignInPage,
) {
  const accounts = yield* AccountsService;
  const session = yield* accounts.forSession(scope);
  if (!session.agentAccess) return undefined;
  const invocation = yield* AgentInvocationContext;
  const selected = yield* selectedPageLogin(scope, input, invocation.environmentId);
  const unverified = unverifiedLogin(selected?.pinned);
  if (selected === null) return { note: unverified };
  const persistent = yield* pageBinding(scope, input);
  if (!persistent) return { note: unverified };
  const profileId = input.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const decided = (url: string, decision: "allowed" | "ask") =>
    signInsForPage(session.accounts, url, profileId, {
      expected: selected?.accountId,
      pageUrl: input.pageUrl,
    }).filter(
      (account) => authorizationDecision(true, account.controls, scope).decision === decision,
    );
  const onPage = decided(input.pageUrl, "allowed");
  const allowedHere = onPage.length > 0 ? onPage : decided(input.requestedUrl, "allowed");
  if (allowedHere.length > 1)
    return {
      note: `This page needs a sign-in and several saved accounts fit. Call scient_account_sign_in with the one to use: ${allowedHere
        .map((account) => `${account.accountId} (${account.name})`)
        .join(", ")}.`,
    };
  const allowed = allowedHere[0];
  if (!allowed) {
    const ask = [...decided(input.pageUrl, "ask"), ...decided(input.requestedUrl, "ask")][0];
    return ask
      ? {
          note: `This page needs a sign-in. Call scient_account_sign_in with ${ask.accountId} (${ask.name}) to ask the user.`,
        }
      : selected
        ? { note: unverified }
        : undefined;
  }
  const result = yield* guardedSignIn({
    page: { tabId: input.tabId },
    signIn: allowed,
    caller: { kind: "page", scope },
  });
  if (result.outcome !== "signed-in" || !result.tabId)
    return {
      note: `This page needs a sign-in. ${result.message ?? "Signing in with the saved account did not finish."}${
        result.outcome === "needs-user"
          ? ` Call scient_account_sign_in with ${allowed.accountId} on this tab, which asks the user privately.`
          : ""
      }`,
    };
  // The sign-in itself checked that the page names nobody else.
  const { browserSignIns } = yield* accounts.signInAttempts;
  if (browserSignIns) yield* Queue.offer(browserSignIns, result.accountId ?? allowed.accountId);
  const tabId = result.tabId;
  const done = `Signed in with ${allowed.name}.`;
  const but = (status: PreviewAutomationStatus | undefined, problem: string) => ({
    ...(status ? { status } : {}),
    note: `${done} ${problem}`,
  });
  const broker = yield* PreviewAutomationBroker;
  const invoke = previewInvoker(broker, invocation, { updateCurrentTab: false, persistent });
  // A sign-in often ends on the site's home page, not on what the agent asked for.
  const current = yield* invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (!current || current.tabId !== tabId || current.control?.owner === "human")
    return but(undefined, "The tab changed since. Check it before continuing.");
  const opened =
    current.url === input.requestedUrl
      ? current
      : yield* invoke<PreviewAutomationStatus>("navigate", { url: input.requestedUrl }, tabId).pipe(
          Effect.orElseSucceed(() => undefined),
        );
  if (!opened || opened.loadError) return but(opened ?? current, "The requested page didn't load.");
  const page = yield* invoke("accountWaitForLoad", {}, tabId).pipe(
    Effect.andThen(invoke<unknown>("evaluate", { expression: profileDetectionScript }, tabId)),
    Effect.flatMap(decodePage),
    Effect.orElseSucceed(() => undefined),
  );
  if (!page) return { status: opened, note: done };
  if (
    allowed.details.kind === "website" &&
    pageIdentityContradicts(allowed.details.username, page.identity)
  )
    return { status: opened, note: unverified };
  if (page.limited) return but(opened, "The site is limiting requests now.");
  const seen = classifyProfilePage(input.requestedUrl, page);
  return seen === "sign-in"
    ? but(opened, "The requested page still asks for a sign-in.")
    : seen === "denied"
      ? but(opened, "The requested page shows access denied.")
      : { status: opened, note: done };
});
