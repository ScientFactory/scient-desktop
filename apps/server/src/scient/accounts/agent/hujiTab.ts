import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type AccountSignInAsPersonInput,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import {
  HUJI_SIGN_IN_ORIGIN,
  automaticSignInOnHold,
  hujiSignInBlock,
  hujiTabLogin,
  loginSignIn,
} from "@t3tools/shared/scientAccountSignIn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { previewInvoker } from "./broker.ts";

/**
 * Why the person's own tab may not sign in to HUJI by itself now, or nothing. The tab must still be
 * theirs, on HUJI's sign-in, outside private windows, with no sign-in running in it. The login must
 * be the one `hujiTabLogin` picks for the tab's profile, its codes proven, with nothing holding its
 * sign-ins and none moments ago, as for a saved password the tab submits by itself.
 */
export const hujiTabRefusal = Effect.fn("AccountsAgent.hujiTabRefusal")(function* (
  input: Pick<AccountSignInAsPersonInput, "accountId" | "threadId" | "tabId">,
) {
  if (input.tabId === undefined) return "Choose the tab to sign in.";
  const accounts = yield* AccountsService;
  const attempts = yield* accounts.attempts;
  if (attempts.some(({ tabId, threadId }) => tabId === input.tabId && threadId === input.threadId))
    return "A sign-in is already running in this tab.";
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
    return "The tab is no longer on HUJI's sign-in.";
  const { accounts: rows } = yield* accounts.snapshot;
  const chosen = hujiTabLogin(rows, profileId);
  if (!chosen?.signsIn || chosen.account.accountId !== input.accountId)
    return "This HUJI login can't sign in here by itself.";
  const { newest } = loginSignIn(rows, chosen.account);
  const login = { secrets: chosen.account.secrets, ...(newest ? { signIn: newest } : {}) };
  if (
    hujiSignInBlock(chosen.account, newest) !== undefined ||
    automaticSignInOnHold(login, yield* Clock.currentTimeMillis, true)
  )
    return "HUJI sign-in is waiting for you.";
  return undefined;
});
