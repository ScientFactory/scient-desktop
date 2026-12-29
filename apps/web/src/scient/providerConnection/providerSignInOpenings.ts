/**
 * What this window did about each operation's sign-in page: opening, opened or
 * failed. A failure shows in a mounted setup view of the instance, or else as a
 * toast with an action to open the page.
 */
import { useEffect, useSyncExternalStore } from "react";

import { getMessages, msg } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import { beginSignInMeasurement } from "./antigravitySignInAnalytics";
import { onboardingForRequest } from "./onboardingSignIn";
import {
  isChromeProfileUnavailable,
  isSignInPageBlocked,
  openProviderAuthorizationPage,
} from "./providerSignInPage";
import {
  notifyProviderSignIn,
  type ProviderSignInKey,
  signInKeyOf,
  subscribeToProviderSignIn,
} from "./providerSignInRequests";

export interface ProviderSignInOpening {
  readonly status: "opening" | "opened" | "failed";
  readonly error: string | null;
  /** The browser blocked the page: the user's own click opens it. */
  readonly blocked?: boolean;
}

const OPEN_FAILURE = msg(
  "Scient could not open the sign-in page in your browser. Try opening it again.",
);
const BLOCKED = msg("Your browser blocked the sign-in page. Open it to continue.");
const MAX_RETAINED_OPENINGS = 64;

const openings = new Map<string, ProviderSignInOpening>();
const surfaces = new Map<string, number>();
let openPage: typeof openProviderAuthorizationPage = openProviderAuthorizationPage;

const openingKeyOf = (key: ProviderSignInKey, operationId: string) =>
  `${signInKeyOf(key)}\u0000${operationId}`;

function setOpening(id: string, opening: ProviderSignInOpening) {
  openings.delete(id);
  openings.set(id, opening);
  while (openings.size > MAX_RETAINED_OPENINGS) {
    openings.delete(openings.keys().next().value!);
  }
  notifyProviderSignIn();
}

export function hasOpenedProviderSignInPage(key: ProviderSignInKey, operationId: string): boolean {
  return openings.has(openingKeyOf(key, operationId));
}

export async function openProviderSignInPage(input: {
  readonly key: ProviderSignInKey;
  readonly operationId: string;
  readonly url: string;
  readonly signInRequestId?: string | undefined;
  readonly chromeProfile?: string | null | undefined;
  readonly providerName: string;
  readonly antigravity?: boolean;
}): Promise<void> {
  const report = input.antigravity
    ? beginSignInMeasurement(input.key, input.operationId, "browser")
    : undefined;
  const id = openingKeyOf(input.key, input.operationId);
  setOpening(id, { status: "opening", error: null });
  try {
    if (input.chromeProfile !== undefined) await openPage(input.url, input.chromeProfile);
    else await openPage(input.url);
    setOpening(id, { status: "opened", error: null });
    report?.("opened");
  } catch (error) {
    // The native error can name the link or local paths; users see fixed guidance.
    const m = await getMessages();
    const blocked = isSignInPageBlocked(error);
    report?.(blocked ? "blocked" : isChromeProfileUnavailable(error) ? "unavailable" : "failed");
    setOpening(id, {
      status: "failed",
      error: m(blocked ? BLOCKED : OPEN_FAILURE),
      ...(blocked ? { blocked } : {}),
    });
    if (hasProviderSignInSurface(input.key)) return;
    const offerDefaultBrowser =
      isChromeProfileUnavailable(error) && !onboardingForRequest(input.signInRequestId);
    toastManager.add({
      type: blocked ? "warning" : "error",
      title: blocked
        ? m(msg`${{ provider: input.providerName }} sign-in page blocked`)
        : m(msg`${{ provider: input.providerName }} sign-in didn’t open`),
      actionProps: {
        children: offerDefaultBrowser
          ? m(msg("Open in default browser"))
          : m(msg({ context: "verb, opens the sign-in page" })`Open`),
        onClick: () => {
          const current = onboardingForRequest(input.signInRequestId);
          void openProviderSignInPage(
            offerDefaultBrowser
              ? { ...input, chromeProfile: undefined }
              : current
                ? { ...input, chromeProfile: current.chromeProfile }
                : input,
          );
        },
      },
    });
  }
}

/** Whether a setup view of the instance is on screen in this window. */
export function hasProviderSignInSurface(key: ProviderSignInKey): boolean {
  return (surfaces.get(signInKeyOf(key)) ?? 0) > 0;
}

/** Counts a mounted setup view of the instance, which shows its sign-in in place of a toast. */
export function useProviderSignInSurface(key: ProviderSignInKey): void {
  const { environmentId, instanceId } = key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts this surface in the sign-in openings registry until unmount
  useEffect(() => {
    const surface = signInKeyOf({ environmentId, instanceId });
    surfaces.set(surface, (surfaces.get(surface) ?? 0) + 1);
    notifyProviderSignIn();
    return () => {
      const left = (surfaces.get(surface) ?? 0) - 1;
      if (left > 0) surfaces.set(surface, left);
      else surfaces.delete(surface);
      notifyProviderSignIn();
    };
  }, [environmentId, instanceId]);
}

/** This window's opening of the operation's page, while a setup view shows it. */
export function useProviderSignInOpening(
  key: ProviderSignInKey,
  operationId: string | null,
): ProviderSignInOpening | null {
  const { environmentId, instanceId } = key;
  useProviderSignInSurface(key);
  // Each snapshot is the stored value itself, so memoized renders see every change.
  const read = () =>
    operationId === null
      ? null
      : (openings.get(openingKeyOf({ environmentId, instanceId }, operationId)) ?? null);
  return useSyncExternalStore(subscribeToProviderSignIn, read, read);
}

export function resetProviderSignInOpeningsForTests(open?: (url: string) => Promise<void>): void {
  openPage = open ?? openProviderAuthorizationPage;
  openings.clear();
  surfaces.clear();
}
