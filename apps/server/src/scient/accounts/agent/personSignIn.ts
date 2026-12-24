import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
  const { personSignIns } = yield* (yield* AccountsService).signInAttempts;
  const key = personSignInKey(invocation.threadId, input.tabId);
  personSignIns.set(key, { requestedUrl: input.requestedUrl });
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
      .pipe(Effect.option);
    const status = Option.getOrUndefined(seen);
    if (status?.tabId !== input.tabId || !status.url) {
      personSignIns.delete(key);
      return { outcome: "closed" as const };
    }
    const page = classifyProfilePage(input.requestedUrl, {
      finalUrl: status.url,
      title: status.title ?? "",
      passwordField: false,
      deniedText: false,
    });
    if (page !== "sign-in" && !status.loading && status.control?.intervention !== "waiting") {
      personSignIns.delete(key);
      return { outcome: "done" as const, status };
    }
    if ((yield* Clock.currentTimeMillis) >= deadline)
      return { outcome: "waiting" as const, status };
    yield* Effect.sleep(LOOK_GAP);
  }
});
