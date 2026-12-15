import {
  AccountsError,
  type AccountId,
  type AccountSummary,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { signInRefused, siteLimiting } from "../AccountDecisions.ts";
import { AccountsService, type AccountSessionScope } from "../AccountsService.ts";
import { profileOf } from "../taskPinRules.ts";
import { SignInDetection, signInDetectionScript } from "../signIn/detection.ts";
import { accountOtp } from "../signIn/totp.ts";
import { browserFailure, previewInvoker } from "./broker.ts";
import type { PersistentOpen } from "./persistentOpen.ts";
import { authorizePreviewTab } from "./previewProfileAccess.ts";

/** Only the agent sees whether a password worked, so a refused one must not be able to repeat. */
const PASSWORD_FILL_GAP_MS = 15 * 60 * 1000;
const passwordFills = new Map<AccountId, number>();

const decodeDetection = Schema.decodeUnknownEffect(SignInDetection);

const denied = (message: string) => new AccountsError({ reason: "denied", message });

/**
 * Types one saved value into the agent's own tab, on a page of the account's sites. The agent reads
 * the page and presses its buttons, in any language; the value never reaches it through this tool.
 */
export const fillField = Effect.fn("AccountsAgent.fillField")(function* (
  scope: AccountSessionScope,
  account: AccountSummary,
  input: {
    readonly field: "username" | "password" | "code";
    readonly tabId?: PreviewTabId | undefined;
    readonly selector?: string | undefined;
    readonly code?: string | undefined;
  },
  persistent: PersistentOpen,
) {
  const { details } = account;
  if (details.kind !== "website")
    return yield* denied("Only website and library accounts fill a page.");
  const now = yield* Clock.currentTimeMillis;
  if (persistent.scientPersistentKey && input.tabId?.startsWith("chrome:"))
    return yield* denied("Choose a tab in this account's persistent browser profile.");
  if (signInRefused(account) || siteLimiting(account, now))
    return {
      filled: false,
      message: "The site refused this sign-in or is limiting access. Tell the user.",
    };
  const accounts = yield* AccountsService;
  const broker = yield* PreviewAutomationBroker;
  const invocation = yield* AgentInvocationContext;
  const invoke = previewInvoker(broker, invocation, {
    persistent,
    mapError: browserFailure("The browser could not fill this field."),
  });
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, input.tabId);
  const tabId = input.tabId ?? status.tabId ?? undefined;
  const tab = status.tabs?.find((tab) => tab.tabId === tabId);
  if (!tab?.ownedByCaller) return yield* denied("Fill only your own browser tab.");
  const profileId = profileOf(account);
  if (
    persistent.scientPersistentKey &&
    (tab.profileId !== profileId || tab.tabId.startsWith("chrome:"))
  )
    return yield* denied("Choose a tab in this account's persistent browser profile.");
  yield* authorizePreviewTab(scope, status, tabId);
  const allowProfile = persistent.scientPersistentKey
    ? accounts.authorizeUse(scope, { type: "profile", profileId })
    : Effect.void;
  yield* allowProfile;
  const page = yield* decodeDetection(
    yield* invoke<unknown>("evaluate", { expression: signInDetectionScript }, tabId),
  ).pipe(
    Effect.mapError(
      () => new AccountsError({ reason: "unavailable", message: "The page could not be read." }),
    ),
  );
  if (!anySiteMatches(details.sites, page.origin))
    return yield* denied("This page isn't on one of the account's sites.");
  // Only the field asked for: another field's store may be locked or disconnected.
  const secretText = Effect.fn("AccountsAgent.fillSecret")(function* (field: "password" | "code") {
    const secret = field === "password" ? "password" : "totp";
    const value = (yield* accounts.resolveSecrets(account.accountId, [secret]))[secret];
    if (value === undefined) return undefined;
    return field === "password"
      ? Redacted.value(value)
      : yield* Effect.try({
          try: () => accountOtp(Redacted.value(value), now),
          catch: () =>
            new AccountsError({
              reason: "invalid-input",
              message: "The account's two-factor setup is invalid.",
            }),
        });
  });
  const found = { username: page.username, password: page.password, code: page.otp }[input.field];
  const selector = input.selector ?? found;
  if (!selector)
    return { filled: false, message: "No such field found. Pass its selector if you can see it." };
  const text =
    input.field === "username"
      ? details.username
      : input.field === "code" && input.code !== undefined
        ? input.code
        : yield* secretText(input.field);
  if (text === undefined)
    return { filled: false, message: `This account has no saved ${input.field}.` };
  // The store may have waited on a prompt: Off or a changed site since then stops the fill.
  yield* accounts.authorizeUse(
    scope,
    { type: "account", accountId: account.accountId },
    { since: account, origin: page.origin },
  );
  yield* allowProfile;
  // Checked and set with nothing in between, so two fills at once can't both pass.
  const lastPassword = passwordFills.get(account.accountId);
  if (input.field === "password") {
    if (lastPassword !== undefined && now - lastPassword < PASSWORD_FILL_GAP_MS)
      return {
        filled: false,
        message: "This password was filled moments ago. If the site refused it, tell the user.",
      };
    passwordFills.set(account.accountId, now);
  }
  yield* invoke(
    "accountType",
    {
      origin: page.origin,
      selector,
      text,
      clear: true,
      ...(input.field === "username" ? {} : { secret: true }),
    },
    tabId,
  ).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (input.field === "password") passwordFills.delete(account.accountId);
      }),
    ),
  );
  return { filled: true };
});
