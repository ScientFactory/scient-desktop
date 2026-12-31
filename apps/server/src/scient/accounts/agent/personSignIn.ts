import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { QUIET_WAIT_MS } from "../../browser/HumanControl.ts";
import type { AgentInvocationScope } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import type { PersistentOpen } from "./persistentOpen.ts";
import { classifyProfilePage } from "./profileClassification.ts";

/** One agent call waits for the person as long as it waits for them to stop editing a tab. */
const PERSON_SIGN_IN_WAIT_MS = QUIET_WAIT_MS;
const LOOK_GAP = "500 millis";

export const personSignInKey = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;

// Only an explicit agent navigation replaces a request. A cross-site redirect may be
// an intermediate step at the identity provider.
export const retireReusedTab = Effect.fn("AccountsAgent.retireReusedTab")(function* (
  threadId: string,
  tabId: string,
  destination: string,
) {
  const accounts = yield* AccountsService;
  const { personSignIns } = yield* accounts.signInAttempts;
  const key = personSignInKey(threadId, tabId);
  const waiting = personSignIns.get(key);
  if (!waiting || waiting.requestedUrl === destination) return;
  personSignIns.delete(key);
  yield* accounts.clearNeedsYou("browser:" + tabId).pipe(Effect.ignore);
});

// Successful loads are delivered even when no agent call is observing this tab.
// A redirect to another identity provider or a failed load proves nothing.
export const observePersonSignIn = Effect.fn("AccountsAgent.observePersonSignIn")(function* (
  threadId: string,
  tabId: string,
  url: string,
  title: string,
) {
  const accounts = yield* AccountsService;
  const { personSignIns } = yield* accounts.signInAttempts;
  const key = personSignInKey(threadId, tabId);
  const waiting = personSignIns.get(key);
  if (!waiting) return;
  // A site may redirect www to its bare host. Accept that exact redirect for
  // retiring a notice only. Never broaden account matching or autofill.
  const requested = URL.parse(waiting.requestedUrl);
  const landed = URL.parse(url);
  if (requested && landed && requested.hostname === "www." + landed.hostname)
    requested.hostname = landed.hostname;
  if (
    !requested ||
    classifyProfilePage(requested.href, {
      finalUrl: url,
      title,
      passwordField: false,
      deniedText: false,
    }) !== "opens"
  )
    return;
  waiting.landed = true;
  personSignIns.delete(key);
  yield* accounts.clearNeedsYou("browser:" + tabId).pipe(Effect.ignore);
});

export const PERSON_SIGN_IN_PENDING =
  "The person hasn't finished signing in on this tab yet. Call preview_snapshot again to keep waiting, or work on other tabs. Don't ask them in chat or open another account.";

/**
 * Waits, within one call, while an agent's tab shows a sign-in page only the person can finish:
 * until it shows anything else (`done`), closes, or the wait ends (`waiting`). While waiting, the
 * tab is marked so the agent's next look there waits again.
 */
export const awaitPersonSignIn = Effect.fn("AccountsAgent.awaitPersonSignIn")(function* (
  invocation: AgentInvocationScope,
  input: {
    readonly tabId: PreviewTabId;
    readonly requestedUrl: string;
    readonly persistent?: PersistentOpen | undefined;
    /** Shorter when the call already spent part of its time. */
    readonly waitMs?: number;
  },
) {
  const broker = yield* PreviewAutomationBroker;
  const accounts = yield* AccountsService;
  const { personSignIns } = yield* accounts.signInAttempts;
  const key = personSignInKey(invocation.threadId, input.tabId);
  const needId = "browser:" + input.tabId;
  const previous = personSignIns.get(key);
  const first = !previous;
  const entry =
    previous?.requestedUrl === input.requestedUrl ? previous : { requestedUrl: input.requestedUrl };
  personSignIns.set(key, entry);
  if (first)
    yield* accounts
      .setNeedsYou({
        needId,
        browserTabId: input.tabId,
        threadId: invocation.threadId,
        name: "Browser",
        detail: "Finish signing in on the open page.",
      })
      .pipe(Effect.ignore);
  const clear = Effect.suspend(() =>
    personSignIns.get(key) === entry && personSignIns.delete(key)
      ? accounts.clearNeedsYou(needId).pipe(Effect.ignore)
      : Effect.void,
  );
  const deadline =
    (yield* Clock.currentTimeMillis) + Math.min(PERSON_SIGN_IN_WAIT_MS, input.waitMs ?? Infinity);
  for (;;) {
    const leftMs = deadline - (yield* Clock.currentTimeMillis);
    // Returns at once, or once the person pauses if they are typing in the tab.
    const seen = yield* broker
      .invoke<PreviewAutomationStatus>({
        scope: invocation,
        operation: "status",
        input: { waitForQuiet: true, ...input.persistent },
        tabId: input.tabId,
        timeoutMs: Math.max(1, leftMs),
        updateCurrentTab: false,
      })
      .pipe(Effect.result);
    if (seen._tag === "Failure" && seen.failure._tag === "PreviewAutomationTabNotFoundError") {
      yield* clear;
      return { outcome: "closed" as const };
    }
    // Losing an observation while a tab is hidden or the call expires is not a close.
    if (!entry.landed && personSignIns.get(key) !== entry) return { outcome: "closed" as const };
    if (seen._tag === "Failure" || seen.success.tabId !== input.tabId || !seen.success.url)
      return { outcome: "waiting" as const, status: undefined };
    const status = seen.success;
    const page = classifyProfilePage(input.requestedUrl, {
      finalUrl: status.url!,
      title: status.title ?? "",
      passwordField: false,
      deniedText: false,
    });
    if (page !== "sign-in" && !status.loading && status.control?.intervention !== "waiting") {
      yield* clear;
      return { outcome: "done" as const, status };
    }
    if ((yield* Clock.currentTimeMillis) >= deadline)
      return { outcome: "waiting" as const, status };
    yield* Effect.sleep(LOOK_GAP);
  }
});
