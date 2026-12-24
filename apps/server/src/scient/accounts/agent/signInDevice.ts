import { AuthPreviewOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import { CLOUD_CONNECT_SUBJECT, type AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import type { PairingGrantStore } from "../../../auth/PairingGrantStore.ts";
import type { SignInDevice } from "./PrivateSignIns.ts";

/** A pairing link, the finish URL and a read-only session are each insufficient. */
export function trustedSignInDevice(
  session: AuthenticatedSession,
  grants: Pick<PairingGrantStore["Service"], "isConnectDeviceTrusted">,
): Effect.Effect<SignInDevice | undefined> {
  const { subject, sessionId, proofKeyThumbprint, scopes } = session;
  if (
    subject !== CLOUD_CONNECT_SUBJECT ||
    !proofKeyThumbprint ||
    !scopes.includes(AuthPreviewOperateScope) ||
    !scopes.includes(AuthSettingsWriteScope)
  ) {
    return Effect.undefined;
  }
  const trusted = Effect.suspend(() => grants.isConnectDeviceTrusted(proofKeyThumbprint)).pipe(
    Effect.orElseSucceed(() => false),
  );
  return trusted.pipe(
    Effect.map((allowed) => (allowed ? { sessionId, proofKeyThumbprint, trusted } : undefined)),
  );
}
