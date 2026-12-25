/**
 * Routes to an organization network listener. Its certificate is the server's own, so a saved
 * route keeps the certificate's fingerprint and the platform is told to trust exactly that
 * certificate at that address before anything is sent there.
 */
import { msg } from "gt-i18n";
import {
  normalizeCertificateFingerprint,
  readPairingCertificateFingerprint,
} from "@t3tools/shared/scientPinnedCertificate";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { translatableDetail } from "../errors/translatable.ts";
import type { ConnectionRoute } from "./catalog.ts";
import { ConnectionBlockedError } from "./model.ts";

export interface PinnedCertificate {
  readonly httpBaseUrl: string;
  /** SHA-256 of the certificate, 64 hex digits. */
  readonly fingerprint: string;
}

/** Tells the platform's network stack to accept this certificate at this address while the app runs. */
export type TrustPinnedCertificate = (certificate: PinnedCertificate) => Effect.Effect<void>;

/** Null where the platform cannot be told: a browser, or a mobile app. */
export class PinnedCertificateTrust extends Context.Reference<TrustPinnedCertificate | null>(
  "@t3tools/client-runtime/connection/scientPinnedCertificate/PinnedCertificateTrust",
  {
    defaultValue: () => null,
  },
) {}

/** The fingerprint a pairing input names, by itself or inside its link. */
export function pairingCertificateFingerprint(input: {
  readonly pairingUrl?: string;
  readonly certificateFingerprint?: string;
}): string | undefined {
  const fingerprint =
    input.certificateFingerprint === undefined
      ? input.pairingUrl === undefined
        ? null
        : readPairingCertificateFingerprint(input.pairingUrl)
      : normalizeCertificateFingerprint(input.certificateFingerprint);
  return fingerprint ?? undefined;
}

/** Runs before the first request to a route that names a certificate. */
export const trustPinnedCertificate = Effect.fn(
  "clientRuntime.connection.scientPinnedCertificate.trust",
)(function* (
  trust: TrustPinnedCertificate | null,
  route: { readonly httpBaseUrl: string; readonly certificateFingerprint?: string | undefined },
) {
  if (route.certificateFingerprint === undefined) return;
  if (trust === null) {
    return yield* new ConnectionBlockedError({
      reason: "unsupported",
      ...translatableDetail(
        msg(
          "This is an organization network route, which only the Scient desktop app can use. Open it there, or connect another way.",
        ),
      ),
    });
  }
  yield* trust({ httpBaseUrl: route.httpBaseUrl, fingerprint: route.certificateFingerprint });
});

/**
 * Trusts the certificate a pairing input names for `httpBaseUrl`, and returns what the saved
 * route keeps of it. Called before the first request, so the pairing code only reaches that server.
 */
export const trustPairingCertificate = Effect.fn(
  "clientRuntime.connection.scientPinnedCertificate.trustPairing",
)(function* (
  input: { readonly pairingUrl?: string; readonly certificateFingerprint?: string },
  httpBaseUrl: string,
) {
  const certificateFingerprint = pairingCertificateFingerprint(input);
  yield* trustPinnedCertificate(yield* PinnedCertificateTrust, {
    httpBaseUrl,
    certificateFingerprint,
  });
  return certificateFingerprint === undefined ? {} : { certificateFingerprint };
});

/** Whether a route leads to an organization network listener. */
export function isOrganizationNetworkRoute(route: ConnectionRoute): boolean {
  const profile = Option.getOrNull(route.profile);
  return (
    profile?._tag === "BearerConnectionProfile" && profile.certificateFingerprint !== undefined
  );
}
