import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
} from "./catalog.ts";
import { BearerConnectionTarget } from "./model.ts";
import { prepareBearerConnectionUpdate } from "./onboarding.ts";
import { connectionRouteLabelText, mergeLearnedRoutes } from "./routes.ts";
import {
  isOrganizationNetworkRoute,
  pairingCertificateFingerprint,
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
    trust: (certificate: PinnedCertificate) => Effect.sync(() => void trusted.push(certificate)),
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
  it.effect("trusts the certificate a link names and returns it for the saved route", () =>
    Effect.gen(function* () {
      const platform = makePlatform();

      const kept = yield* trustPairingCertificate({ pairingUrl: PAIRING_URL }, `${ADDRESS}/`).pipe(
        Effect.provideService(PinnedCertificateTrust, platform.trust),
      );

      expect(platform.trusted).toEqual([{ httpBaseUrl: `${ADDRESS}/`, fingerprint: FINGERPRINT }]);
      expect(kept).toEqual({ certificateFingerprint: FINGERPRINT });
    }),
  );

  it.effect("takes the certificate from the form's field when the link was split up", () =>
    Effect.gen(function* () {
      const platform = makePlatform();

      const kept = yield* trustPairingCertificate(
        { certificateFingerprint: FINGERPRINT.toUpperCase() },
        `${ADDRESS}/`,
      ).pipe(Effect.provideService(PinnedCertificateTrust, platform.trust));

      expect(platform.trusted).toEqual([{ httpBaseUrl: `${ADDRESS}/`, fingerprint: FINGERPRINT }]);
      expect(kept).toEqual({ certificateFingerprint: FINGERPRINT });
    }),
  );

  it.effect("refuses the link in an app that cannot check the certificate", () =>
    Effect.gen(function* () {
      // No platform layer: a browser or a mobile app.
      const error = yield* trustPairingCertificate({ pairingUrl: PAIRING_URL }, `${ADDRESS}/`).pipe(
        Effect.flip,
      );

      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "unsupported" });
      expect(error.message).toContain("only the Scient desktop app");
    }),
  );

  it.effect("leaves an ordinary link alone, on any platform", () =>
    Effect.gen(function* () {
      const platform = makePlatform();
      const link = { pairingUrl: "https://desk.example.com/pair#token=PAIRCODE" };

      expect(yield* trustPairingCertificate(link, "https://desk.example.com/")).toEqual({});
      expect(
        yield* trustPairingCertificate(link, "https://desk.example.com/").pipe(
          Effect.provideService(PinnedCertificateTrust, platform.trust),
        ),
      ).toEqual({});
      expect(platform.trusted).toEqual([]);
    }),
  );
});

describe("trustPinnedCertificate", () => {
  it.effect("trusts a saved route's certificate at its address", () =>
    Effect.gen(function* () {
      const platform = makePlatform();

      yield* trustPinnedCertificate(platform.trust, pinnedProfile);

      expect(platform.trusted).toEqual([{ httpBaseUrl: `${ADDRESS}/`, fingerprint: FINGERPRINT }]);
    }),
  );

  it.effect("blocks a saved route in an app that cannot check the certificate", () =>
    Effect.gen(function* () {
      const error = yield* trustPinnedCertificate(null, pinnedProfile).pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "unsupported" });
    }),
  );
});

describe("organization network routes", () => {
  it("are named for how they are reached", () => {
    expect(isOrganizationNetworkRoute(pinnedRoute)).toBe(true);
    expect(connectionRouteLabelText(pinnedRoute)).toBe("Organization network");
  });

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

  it.effect("keep their certificate when the address is edited: it is the server's", () =>
    Effect.gen(function* () {
      const registration = yield* prepareBearerConnectionUpdate({
        input: { environmentId: ENVIRONMENT_ID, httpBaseUrl: "https://10.8.0.4:3443" },
        entry: Option.some(pinnedEntry),
        credential: Option.some(new BearerConnectionCredential({ token: "session-token" })),
      });

      expect(registration.profile).toMatchObject({
        httpBaseUrl: "https://10.8.0.4:3443/",
        wsBaseUrl: "wss://10.8.0.4:3443/",
        certificateFingerprint: FINGERPRINT,
      });
    }),
  );
});

describe("pairingCertificateFingerprint", () => {
  it("reads the link, prefers an explicit value, and ignores what is not a fingerprint", () => {
    expect(pairingCertificateFingerprint({ pairingUrl: PAIRING_URL })).toBe(FINGERPRINT);
    expect(
      pairingCertificateFingerprint({
        pairingUrl: PAIRING_URL,
        certificateFingerprint: "CD".repeat(32),
      }),
    ).toBe("cd".repeat(32));
    expect(
      pairingCertificateFingerprint({ pairingUrl: `${ADDRESS}/pair#token=X` }),
    ).toBeUndefined();
    expect(pairingCertificateFingerprint({ certificateFingerprint: "abc" })).toBeUndefined();
    expect(pairingCertificateFingerprint({})).toBeUndefined();
  });
});
