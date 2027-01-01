import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import { msg } from "gt-react";
import { useContext, useSyncExternalStore } from "react";

import type { MessageResolver } from "~/i18n/messages";

import { OnboardingSignInContext } from "./onboardingSignIn";
import { openProviderSignInPageByHand } from "./providerSignInFlow";
import { type ProviderSignInOpening, useProviderSignInOpening } from "./providerSignInOpenings";
import {
  holdsSignInRequest,
  type ProviderSignInKey,
  subscribeToProviderSignIn,
} from "./providerSignInRequests";
import { isProviderSignInStartingHere } from "./providerSignInStarting";

/**
 * Distinguish an opening owned by this window from another client's sign-in or lost local
 * ownership. Mounted setup views own their opening failures instead of also emitting a toast.
 */
export function useProviderSignInBrowser(
  key: ProviderSignInKey,
  operation: ProviderConnectionOperation | null,
  providerName: string,
): {
  readonly opening: ProviderSignInOpening | null;
  readonly startedHere: boolean;
  readonly reopen: (target?: "default" | "chrome") => Promise<void>;
  readonly usingChrome: boolean;
} {
  const onboarding = useContext(OnboardingSignInContext);
  const { environmentId, instanceId } = key;
  const operationId = operation?.operationId ?? null;
  const requestId = operation?.signInRequestId;
  const url = operation?.authorizationUrl ?? null;
  const opening = useProviderSignInOpening(key, operationId);
  const readStartedHere = () => {
    const signInKey = { environmentId, instanceId };
    return requestId !== undefined
      ? holdsSignInRequest(signInKey, requestId)
      : isProviderSignInStartingHere(signInKey);
  };
  const startedHere = useSyncExternalStore(
    subscribeToProviderSignIn,
    readStartedHere,
    readStartedHere,
  );
  const reopen = async (target?: "default" | "chrome") => {
    if (operationId === null || url === null) return;
    await openProviderSignInPageByHand({
      key: { environmentId, instanceId },
      operationId,
      signInRequestId: requestId,
      chromeProfile:
        target === "default" ? undefined : target === "chrome" ? null : onboarding?.chromeProfile,
      antigravity: operation?.method === "antigravity_google",
      url,
      providerName,
    });
  };
  return { opening, startedHere, reopen, usingChrome: onboarding?.chromeProfile !== undefined };
}

/**
 * What a setup view can say about this window's opening of a sign-in page.
 * `notOpenedHere`: not opened here and not about to be, so the user opens it.
 */
export function providerSignInPageState(
  opening: ProviderSignInOpening | null,
  startedHere: boolean,
) {
  const failure = opening?.status === "failed" ? opening.error : null;
  return {
    failure,
    blocked: failure !== null && opening?.blocked === true,
    notOpenedHere: opening === null && !startedHere,
    opened: opening?.status === "opened",
  };
}

/**
 * The waiting view of a browser sign-in with the shared copy (Codex, Cursor).
 * `userMustOpen`: nothing is open here, or opening failed.
 */
export function browserSignInWaitingView(
  browser: ReturnType<typeof useProviderSignInBrowser>,
  operation: ProviderConnectionOperation | null,
  resolve: MessageResolver,
) {
  const page = providerSignInPageState(browser.opening, browser.startedHere);
  return {
    ...page,
    userMustOpen:
      operation?.authorizationUrlKind === "primary" &&
      (operation.status === "waiting_for_browser" ||
        operation.status === "waiting_for_device_code") &&
      (page.notOpenedHere || page.failure !== null),
    body: page.blocked
      ? resolve(msg("Open the sign-in page to continue."))
      : (page.failure ??
        (page.opened
          ? resolve(msg("Complete sign-in in your browser."))
          : page.notOpenedHere
            ? resolve(msg("Open the sign-in page to continue."))
            : resolve(msg("Opening the sign-in page in your browser…")))),
  };
}
