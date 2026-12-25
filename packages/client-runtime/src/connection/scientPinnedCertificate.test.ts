import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import { BearerConnectionTarget } from "./model.ts";
import { mergeLearnedRoutes } from "./routes.ts";
import {
  PinnedCertificateTrust,
  trustPairingCertificate,
  trustPinnedCertificate,
  type PinnedCertificate,
} from "./scientPinnedCertificate.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const FINGERPRINT = "ab".repeat(32);
const ADDRESS = "https://192.0.2.10:3443";
const PAIRING_URL = `${ADDRESS}/pair#token=PAIRCODE&cert=${FINGERPRINT}`;
const CONNECTION_ID = `bearer:${ENVIRONMENT_ID}:${ADDRESS}`;

/** A platform that can pin, and what it was asked to trust. */
const makePlatform = () => {
  const trusted: Array<PinnedCertificate> = [];
  return {
    trusted,
    trust: (certificate: PinnedCertificate) => Effect.sync(() => trusted.push(certificate) > 0),
  };
};

const pinnedProfile = new BearerConnectionProfile({
  connectionId: CONNECTION_ID,
  environmentId: ENVIRONMENT_ID,
  label: "Lab workstation",
  httpBaseUrl: `${ADDRESS}/`,
  wsBaseUrl: "wss://192.0.2.10:3443/",
  certificateFingerprint: FINGERPRINT,
});
const pinnedEntry: ConnectionCatalogEntry = {
  target: new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Lab workstation",
    connectionId: CONNECTION_ID,
  }),
  profile: Option.some(pinnedProfile),
  enabled: true,
};
const pinnedRoute = { target: pinnedEntry.target, profile: pinnedEntry.profile };

describe("trustPairingCertificate", () => {
  it.effect("trusts the certificate a pairing names, in its link or in the form's field", () =>
    Effect.gen(function* () {
      const inputs = [
        { pairingUrl: PAIRING_URL },
        // The Add environment form splits a pasted link into host, code and certificate.
        { certificateFingerprint: FINGERPRINT.toUpperCase() },
      ];
      for (const input of inputs) {
        const platform = makePlatform();

        const kept = yield* trustPairingCertificate(input, `${ADDRESS}/`, []).pipe(
          Effect.provideService(PinnedCertificateTrust, platform.trust),
        );

        expect(platform.trusted).toEqual([
          { httpBaseUrl: `${ADDRESS}/`, fingerprint: FINGERPRINT },
        ]);
        expect(kept).toEqual({ certificateFingerprint: FINGERPRINT });
      }
    }),
  );

  it.effect("refuses the link where the certificate cannot be checked or was not registered", () =>
    Effect.gen(function* () {
      const pair = trustPairingCertificate({ pairingUrl: PAIRING_URL }, `${ADDRESS}/`, []);

      // No platform layer: a browser or a mobile app.
      const unsupported = yield* pair.pipe(Effect.flip);
      expect(unsupported).toMatchObject({ _tag: "ConnectionBlockedError", reason: "unsupported" });
      expect(unsupported.message).toContain("only the Scient desktop app");

      // The desktop app refused the address, so nothing may be sent there.
      const refused = yield* pair.pipe(
        Effect.provideService(PinnedCertificateTrust, () => Effect.succeed(false)),
        Effect.flip,
      );
      expect(refused).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
    }),
  );

  it.effect("does not replace what a saved route trusts at that address", () =>
    Effect.gen(function* () {
      const platform = makePlatform();
      const otherCertificate = `${ADDRESS}/pair#token=PAIRCODE&cert=${"cd".repeat(32)}`;

      const error = yield* trustPairingCertificate(
        { pairingUrl: otherCertificate },
        `${ADDRESS}/`,
        [pinnedRoute],
      ).pipe(Effect.provideService(PinnedCertificateTrust, platform.trust), Effect.flip);

      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
      expect(platform.trusted).toEqual([]);
      // The same certificate again is the same trust: a fresh link for a saved machine works.
      yield* trustPairingCertificate({ pairingUrl: PAIRING_URL }, `${ADDRESS}/`, [
        pinnedRoute,
      ]).pipe(Effect.provideService(PinnedCertificateTrust, platform.trust));
      expect(platform.trusted).toHaveLength(1);
    }),
  );
});

describe("saved organization network routes", () => {
  it.effect("have their certificate trusted at their address before they connect", () =>
    Effect.gen(function* () {
      const platform = makePlatform();

      yield* trustPinnedCertificate(platform.trust, pinnedProfile);

      expect(platform.trusted).toEqual([{ httpBaseUrl: `${ADDRESS}/`, fingerprint: FINGERPRINT }]);
    }),
  );

  it("keep their certificate when the server reports the same address", () => {
    const routes = mergeLearnedRoutes({
      entry: pinnedEntry,
      activeRoute: pinnedRoute,
      reported: [{ httpBaseUrl: `${ADDRESS}/`, kind: "tailnet" }],
      allowInsecure: true,
    });

    expect(Option.getOrThrow(routes![0]!.profile)).toMatchObject({
      network: "tailscale",
      certificateFingerprint: FINGERPRINT,
    });
  });
});
