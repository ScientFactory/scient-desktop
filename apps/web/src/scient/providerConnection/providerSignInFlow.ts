/**
 * Bind automatic opening to this window's request ID and a server-granted current operation/URL
 * claim. Snapshots can recover a lost start reply after its view unmounts. Release IDs on definite
 * settlement/manual opening/expiry; unknown claim outcomes must remain retryable.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionOperation,
  ProviderSignInPageClaimInput,
  ProviderSignInPageClaimResult,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useSyncExternalStore } from "react";
import { randomUUID } from "../../lib/utils";

import {
  hasOpenedProviderSignInPage,
  openProviderSignInPage,
  resetProviderSignInOpeningsForTests,
} from "./providerSignInOpenings";
import {
  dropExpiredSignInRequests,
  finishDesktopReturn,
  holdNewSignInRequest,
  holdsAnySignInRequest,
  holdsSignInRequest,
  notifyProviderSignIn,
  type ProviderSignInKey,
  releaseSignInRequest,
  requestedChromeProfile,
  resetSignInRequestsForTests,
  signInKeyOf,
  subscribeToProviderSignIn,
} from "./providerSignInRequests";
import {
  beginProviderSignInStart,
  resetProviderSignInStartsForTests,
} from "./providerSignInStarting";

/** The server's claim command; a rejected promise is an unknown outcome. */
export type ProviderSignInPageClaimer = (
  environmentId: EnvironmentId,
  input: ProviderSignInPageClaimInput,
) => Promise<ProviderSignInPageClaimResult>;

let claimPage: ProviderSignInPageClaimer | null = null;
/** One claim in flight per operation; a later report asks again only after it settles. */
const claimsInFlight = new Set<string>();
// Keep this id out of snapshots and storage. Two windows can hold the same start id.
let openingId: string | undefined;

/** Registered by the app-level coordinator, which holds the command. */
export function setProviderSignInPageClaimer(claimer: ProviderSignInPageClaimer | null): void {
  claimPage = claimer;
  notifyProviderSignIn();
}

const readClaimerReady = () => claimPage !== null;

/** Whether the claim command is registered, so snapshots can be observed. */
export function useProviderSignInPageClaimerReady(): boolean {
  return useSyncExternalStore(subscribeToProviderSignIn, readClaimerReady, readClaimerReady);
}

function opensPage(
  operation: ProviderConnectionOperation,
): operation is ProviderConnectionOperation & { readonly authorizationUrl: string } {
  return (
    (operation.status === "waiting_for_browser" ||
      operation.status === "waiting_for_device_code") &&
    operation.authorizationUrlKind === "primary" &&
    operation.authorizationUrl !== undefined
  );
}

const TERMINAL_STATUSES = new Set<ProviderConnectionOperation["status"]>([
  "connected",
  "failed",
  "cancelled",
]);

/** Acts on a reply or snapshot showing an operation, if it carries an id this window holds. */
async function considerOwnOperation(
  key: ProviderSignInKey,
  operation: ProviderConnectionOperation,
  providerName: string,
  retry = true,
): Promise<void> {
  const requestId = operation.signInRequestId;
  if (requestId === undefined) return;
  if (TERMINAL_STATUSES.has(operation.status))
    finishDesktopReturn(key, requestId, operation.status === "connected");
  if (!holdsSignInRequest(key, requestId)) return;
  if (TERMINAL_STATUSES.has(operation.status)) {
    releaseSignInRequest(key, requestId);
    return;
  }
  if (!opensPage(operation)) return;
  // Opened here already, by hand or from an unstamped reply: nothing to claim.
  if (hasOpenedProviderSignInPage(key, operation.operationId)) {
    releaseSignInRequest(key, requestId);
    return;
  }
  const claimKey = `${signInKeyOf(key)}\u0000${operation.operationId}`;
  if (claimsInFlight.has(claimKey) || claimPage === null) return;
  claimsInFlight.add(claimKey);
  let result: ProviderSignInPageClaimResult | undefined;
  try {
    result = await claimPage(key.environmentId, {
      instanceId: key.instanceId,
      operationId: operation.operationId,
      signInRequestId: requestId,
      ...(operation.method === "antigravity_google"
        ? { openingId: (openingId ??= randomUUID()) }
        : {}),
    });
  } catch {
    // A snapshot may never arrive if only the reply was lost. Recheck ownership on retry.
    if (retry && operation.method === "antigravity_google") {
      setTimeout(() => void considerOwnOperation(key, operation, providerName, false), 1_000);
    }
  } finally {
    claimsInFlight.delete(claimKey);
  }
  if (result === undefined) return;
  // Released meanwhile: the operation ended, or the user opened the page by hand.
  const stillHeld = holdsSignInRequest(key, requestId);
  const chromeProfile = requestedChromeProfile(key, requestId);
  releaseSignInRequest(key, requestId);
  if (result.granted && stillHeld && !hasOpenedProviderSignInPage(key, operation.operationId)) {
    await openProviderSignInPage({
      key,
      operationId: operation.operationId,
      url: result.authorizationUrl,
      antigravity: operation.method === "antigravity_google",
      signInRequestId: requestId,
      chromeProfile,
      providerName,
    });
  }
}

/**
 * The user's own opening of an operation's page. It spends this window's id for
 * the operation, so a grant still on its way opens nothing more.
 */
export async function openProviderSignInPageByHand(input: {
  readonly key: ProviderSignInKey;
  readonly operationId: string;
  readonly signInRequestId: string | undefined;
  readonly url: string;
  readonly chromeProfile?: string | null | undefined;
  readonly antigravity?: boolean;
  readonly providerName: string;
}): Promise<void> {
  if (input.signInRequestId !== undefined) releaseSignInRequest(input.key, input.signInRequestId);
  await openProviderSignInPage(input);
}

/** Feeds the streamed provider snapshots of one environment. */
export function observeProviderSignInSnapshots(
  environmentId: EnvironmentId,
  providers: ReadonlyArray<ServerProvider>,
): void {
  dropExpiredSignInRequests();
  for (const provider of providers) {
    const key = { environmentId, instanceId: provider.instanceId };
    if (!holdsAnySignInRequest(key)) continue;
    const providerName = provider.displayName?.trim() || String(provider.driver);
    for (const operation of [
      provider.connection?.operation,
      provider.connection?.accountOperation,
    ]) {
      if (operation) void considerOwnOperation(key, operation, providerName);
    }
  }
}

function isServerRejection(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ProviderConnectionError"
  );
}

/**
 * Runs this window's start command with a fresh request id and opens the page
 * it leads to. A rejected start releases its id; an unknown outcome (a lost
 * reply) keeps it, so the stream can still open the page.
 */
export async function startProviderSignIn<T>(input: {
  readonly key: ProviderSignInKey;
  readonly providerName: string;
  readonly previousOperationId: string | null;
  readonly chromeProfile?: string | null | undefined;
  readonly onStartResult?:
    | ((operation: ProviderConnectionOperation | null | undefined) => void)
    | undefined;
  readonly start: (signInRequestId: string) => Promise<T>;
  readonly operationOf: (result: T) => ProviderConnectionOperation | null | undefined;
}): Promise<T> {
  dropExpiredSignInRequests();
  const requestId = holdNewSignInRequest(input.key, input.chromeProfile);
  const endStart = beginProviderSignInStart(input.key);
  let result: T;
  let operation: ProviderConnectionOperation | null | undefined;
  try {
    result = await input.start(requestId);
    operation = input.operationOf(result);
  } catch (error) {
    if (isServerRejection(error)) {
      finishDesktopReturn(input.key, requestId, false);
      releaseSignInRequest(input.key, requestId);
    }
    throw error;
  } finally {
    // Hand off to onboarding before releasing the starting state. A reply can
    // precede the first streamed operation, even if the dialog already closed.
    try {
      input.onStartResult?.(operation);
    } finally {
      endStart();
    }
  }
  if (operation?.signInRequestId !== undefined) {
    // A start joined to one already in flight shares that start's operation, so
    // its own id has nothing left to identify.
    if (operation.signInRequestId !== requestId) {
      finishDesktopReturn(input.key, requestId, false);
      releaseSignInRequest(input.key, requestId);
    }
    await considerOwnOperation(input.key, operation, input.providerName);
    return result;
  }
  // With no request ID we cannot attest that this attempt connected.
  finishDesktopReturn(input.key, requestId, false);
  // A server that does not stamp request ids has no claim either: the reply
  // alone identifies the operation, and only when it is new.
  releaseSignInRequest(input.key, requestId);
  if (
    operation &&
    operation.operationId !== input.previousOperationId &&
    opensPage(operation) &&
    !hasOpenedProviderSignInPage(input.key, operation.operationId)
  ) {
    await openProviderSignInPage({
      key: input.key,
      operationId: operation.operationId,
      url: operation.authorizationUrl,
      signInRequestId: requestId,
      chromeProfile: input.chromeProfile,
      providerName: input.providerName,
    });
  }
  return result;
}

/**
 * Test seam: replaces how pages open, the clock and the claim command, and
 * forgets what is held in memory. With `reload`, request ids come back from
 * session storage as after a renderer reload; otherwise it is cleared too.
 */
export function resetProviderSignInForTests(
  options: {
    readonly open?: (url: string) => Promise<void>;
    readonly now?: () => number;
    readonly reload?: boolean;
    readonly claim?: ProviderSignInPageClaimer | null;
  } = {},
): void {
  claimPage = options.claim ?? null;
  claimsInFlight.clear();
  openingId = undefined;
  resetProviderSignInOpeningsForTests(options.open);
  resetProviderSignInStartsForTests();
  resetSignInRequestsForTests(options);
  notifyProviderSignIn();
}
