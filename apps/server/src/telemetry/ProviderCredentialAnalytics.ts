/**
 * Agent sign-ins as credentials: a finished sign-in, a status check or a failed turn that finds it
 * signed out, and the inventory of the sign-ins a person keeps. Only instances that sign in count;
 * API keys and custom endpoints are not agent sign-ins.
 *
 * @module ProviderCredentialAnalytics
 */
import type { AuthFailure } from "@scientfactory/analytics";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { rememberBounded } from "./BoundedMap.ts";
import {
  type Credential,
  type CredentialBrokenState,
  type CredentialDetector,
  type CredentialState,
  withCredentialAnalytics,
} from "./CredentialAnalytics.ts";

/** Auth types that hold a key or name an endpoint rather than an account sign-in. */
const KEY_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apiKey",
  "api_key",
  "customEndpoint",
  "bedrock",
  "gemini-api-key",
  "agent-platform",
  "none",
]);

const MAX_INSTANCES = 1_000;
/** How long a person's sign-out explains the signed-out status that follows it. */
const SIGN_OUT_WINDOW_MS = 2 * 60_000;

const AUTH_FAILURES: Record<AuthFailure, true> = {
  expired: true,
  revoked: true,
  wrong_account: true,
  plan: true,
  policy: true,
  invalid: true,
};

export function providerCredential(instanceId: string, driver: string): Credential {
  return { kind: "provider", id: instanceId, owner: driver };
}

/** When a person last signed out of each instance, by instance id. */
export const ProviderSignOuts = Context.Reference<Map<string, number>>(
  "t3/telemetry/ProviderSignOuts",
  { defaultValue: () => new Map() },
);

/** A person signed out: not a break. The sign-in leaves the ledger and the inventory. */
export const recordProviderSignOut = Effect.fn("ProviderCredentialAnalytics.signOut")(function* (
  instanceId: string,
  driver: string,
) {
  rememberBounded(
    yield* ProviderSignOuts,
    instanceId,
    yield* Clock.currentTimeMillis,
    MAX_INSTANCES,
  );
  yield* withCredentialAnalytics((credentials) =>
    credentials.forget(providerCredential(instanceId, driver)),
  );
});

export type ProviderCredentialAction =
  | {
      readonly type: "signedIn";
      readonly credential: Credential;
      readonly via: "person" | "provider";
    }
  | { readonly type: "working"; readonly credential: Credential }
  | {
      readonly type: "broke";
      readonly credential: Credential;
      readonly detectedBy: Extract<CredentialDetector, "status_probe" | "turn_failure">;
      readonly state: CredentialBrokenState;
    };

interface Instance {
  readonly driver: string;
  readonly usesSignIn: boolean;
  /** The last definite status; `unknown` keeps the one before it. */
  readonly auth: "authenticated" | "unauthenticated" | undefined;
  readonly operation: { readonly key: string; readonly status: string } | null;
  /** Seen signed in: a sign-in the person keeps, listed in the inventory. */
  readonly kept: boolean;
  /** A sign-in in Scient finished and its account has not shown up yet. */
  readonly awaitingAccount: boolean;
}

const TERMINAL_OPERATION = new Set(["connected", "failed", "cancelled"]);

/**
 * A sign-in in Scient counts once it finishes, by the person (`person`). An instance that comes
 * back signed in without one renewed or signed in on its own, outside Scient (`provider`).
 */
export function createProviderCredentialMapper() {
  const instances = new Map<string, Instance>();

  const observe = (
    providers: ReadonlyArray<ServerProvider>,
    signOuts: Map<string, number>,
    now: number,
  ): ReadonlyArray<ProviderCredentialAction> => {
    const actions: ProviderCredentialAction[] = [];
    const present = new Set<string>();
    for (const provider of providers.slice(0, MAX_INSTANCES)) {
      if (provider.probePending) continue;
      const id = String(provider.instanceId);
      const driver = String(provider.driver);
      present.add(id);
      const before = instances.get(id);
      const credential = providerCredential(id, driver);
      const usesSignIn =
        provider.auth.required !== false && !KEY_AUTH_TYPES.has(provider.auth.type ?? "");
      const auth = provider.auth.status === "unknown" ? before?.auth : provider.auth.status;
      const operation = provider.connection?.operation ?? null;
      const finished =
        before !== undefined &&
        operation !== null &&
        (operation.status === "connected" ||
          (operation.status === "failed" && operation.failedAfterSignIn === true)) &&
        !(
          before.operation?.key === operation.operationId &&
          TERMINAL_OPERATION.has(before.operation.status)
        );
      let kept = (before?.kept ?? false) || (auth === "authenticated" && usesSignIn);
      // First known signed in: the ledger learns of it, so a later run knows it signed in before.
      if (before?.auth === undefined && auth === "authenticated" && usesSignIn)
        actions.push({ type: "working", credential });
      let awaitingAccount = before?.awaitingAccount ?? false;
      if (finished) {
        actions.push({ type: "signedIn", credential, via: "person" });
        awaitingAccount = true;
      }
      if (before?.auth === "authenticated" && auth === "unauthenticated" && before.usesSignIn) {
        const signedOutAt = signOuts.get(id);
        if (signedOutAt !== undefined && now - signedOutAt <= SIGN_OUT_WINDOW_MS) {
          signOuts.delete(id);
          kept = false;
        } else {
          actions.push({
            type: "broke",
            credential,
            detectedBy: "status_probe",
            // The provider refused the sign-in with a closed authentication error (`auth.rejected`).
            state: provider.auth.rejected === true ? "rejected" : "signed_out",
          });
        }
      }
      if (
        before?.auth === "unauthenticated" &&
        auth === "authenticated" &&
        usesSignIn &&
        !awaitingAccount
      )
        actions.push({ type: "signedIn", credential, via: "provider" });
      if (auth === "authenticated") awaitingAccount = false;
      instances.set(id, {
        driver,
        usesSignIn,
        auth,
        operation:
          operation === null ? null : { key: operation.operationId, status: operation.status },
        kept,
        awaitingAccount,
      });
    }
    for (const id of instances.keys()) if (!present.has(id)) instances.delete(id);
    return actions;
  };

  /**
   * A finished turn of an instance that signs in: a completed one proves the sign-in works; a
   * failed one breaks it when its `authFailure` says what happened to the account.
   */
  const turn = (
    instanceId: string,
    outcome: { readonly completed: true } | { readonly authFailure: unknown },
  ): ProviderCredentialAction | undefined => {
    const instance = instances.get(instanceId);
    if (instance === undefined || !instance.usesSignIn) return undefined;
    const credential = providerCredential(instanceId, instance.driver);
    if ("completed" in outcome) return { type: "working", credential };
    const state = outcome.authFailure;
    return typeof state === "string" && Object.hasOwn(AUTH_FAILURES, state)
      ? { type: "broke", credential, detectedBy: "turn_failure", state: state as AuthFailure }
      : undefined;
  };

  const states = (): ReadonlyArray<CredentialState> => {
    const listed: CredentialState[] = [];
    for (const [id, instance] of instances)
      if (instance.kept && instance.usesSignIn)
        listed.push({
          credential: providerCredential(id, instance.driver),
          working: instance.auth === "authenticated",
        });
    return listed;
  };

  return { observe, turn, states, clear: () => instances.clear() };
}
