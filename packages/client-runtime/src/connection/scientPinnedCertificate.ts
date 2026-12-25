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

/**
 * Tells the platform's network stack to accept this certificate at this address while the app
 * runs. False when it did not: the address is not one a certificate can be pinned for.
 */
export type TrustPinnedCertificate = (certificate: PinnedCertificate) => Effect.Effect<boolean>;

/** Null where the platform cannot be told: a browser, or a mobile app. */
export class PinnedCertificateTrust extends Context.Reference<TrustPinnedCertificate | null>(
  "@t3tools/client-runtime/connection/scientPinnedCertificate/PinnedCertificateTrust",
  {
    defaultValue: () => null,
  },
) {}

/** The fingerprint a pairing input names, by itself or inside its link. */
function pairingCertificateFingerprint(input: {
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
  const trusted = yield* trust({
    httpBaseUrl: route.httpBaseUrl,
    fingerprint: route.certificateFingerprint,
  });
  // Without the pin the route would run unencrypted, or under whatever certificate answers.
  if (!trusted) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        msg(
          "An organization network route needs an https address written in numbers, such as https://192.0.2.10:3443.",
        ),
      ),
    });
  }
});

const sameOrigin = (left: string, right: string): boolean => {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
};

/**
 * Trusts the certificate a pairing input names for `httpBaseUrl`, and returns what the saved
 * route keeps of it. Called before the first request, so the pairing code only reaches that server.
 * A link cannot change what a saved route trusts at that address: its live session would then
 * accept the link's certificate too.
 */
export const trustPairingCertificate = Effect.fn(
  "clientRuntime.connection.scientPinnedCertificate.trustPairing",
)(function* (
  input: { readonly pairingUrl?: string; readonly certificateFingerprint?: string },
  httpBaseUrl: string,
  savedRoutes: ReadonlyArray<ConnectionRoute>,
) {
  const certificateFingerprint = pairingCertificateFingerprint(input);
  if (
    certificateFingerprint !== undefined &&
    savedRoutes.some((route) => {
      const profile = Option.getOrNull(route.profile);
      return (
        profile?._tag === "BearerConnectionProfile" &&
        sameOrigin(profile.httpBaseUrl, httpBaseUrl) &&
        profile.certificateFingerprint !== certificateFingerprint
      );
    })
  ) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        msg(
          "That address is already saved with a different certificate. If the machine's Scient data was reset, remove the saved environment first, then use the new link.",
        ),
      ),
    });
  }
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
