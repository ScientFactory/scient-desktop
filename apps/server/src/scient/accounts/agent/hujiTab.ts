import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type AccountSignInAsPersonInput,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import {
  HUJI_SIGN_IN_ORIGIN,
  automaticSignInBlocks,
  hujiTabLogin,
  loginSignIn,
  signedInMomentsAgo,
} from "@t3tools/shared/scientAccountSignIn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { previewInvoker } from "./broker.ts";

/**
 * Why the person's HUJI tab may not sign in by itself now. `busy`: a sign-in already types there.
 * `denied`: nothing starts, and the tab gets the ID instead. Only their tab on HUJI, not private,
 * for `hujiTabLogin`'s proven login, with nothing in `automaticSignInBlocks` and none moments ago.
 */
export const hujiTabRefusal = Effect.fn("AccountsAgent.hujiTabRefusal")(function* (
  input: Pick<AccountSignInAsPersonInput, "accountId" | "threadId" | "tabId">,
) {
  const denied = (message: string) => ({ reason: "denied" as const, message });
  if (input.tabId === undefined) return denied("Choose the tab to sign in.");
  const accounts = yield* AccountsService;
  const attempts = yield* accounts.attempts;
  if (attempts.some(({ tabId, threadId }) => tabId === input.tabId && threadId === input.threadId))
    return { reason: "busy" as const, message: "A sign-in is already running in this tab." };
  const invoke = previewInvoker(yield* PreviewAutomationBroker, yield* AgentInvocationContext, {
    updateCurrentTab: false,
  });
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, input.tabId).pipe(
    Effect.option,
  );
  const tab = Option.getOrUndefined(status)?.tabs?.find(({ tabId }) => tabId === input.tabId);
  const profileId = tab?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  if (
    !tab ||
    tab.owner === "agent" ||
    URL.parse(tab.url ?? "")?.origin !== HUJI_SIGN_IN_ORIGIN ||
    profileId === INCOGNITO_BROWSER_PROFILE_ID
  )
    return denied("The tab is no longer on HUJI's sign-in.");
  const { accounts: rows } = yield* accounts.snapshot;
  const chosen = hujiTabLogin(rows, profileId);
  if (!chosen?.signsIn || chosen.account.accountId !== input.accountId)
    return denied("This HUJI login can't sign in here by itself.");
  const { account } = chosen;
  const nowMs = yield* Clock.currentTimeMillis;
  const { newest, oneSession } = loginSignIn(rows, account);
  const blocks = automaticSignInBlocks({
    account,
    newest,
    oneSession,
    renewAutomatically: yield* accounts.renewAutomatically,
    caller: "unattended",
    nowMs,
    siteBudget: yield* accounts.signInBudget(account.accountId),
  });
  if (blocks.length > 0 || signedInMomentsAgo(newest ? { signIn: newest } : {}, nowMs))
    return denied("HUJI sign-in is waiting for you.");
  return undefined;
});
