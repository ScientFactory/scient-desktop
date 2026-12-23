import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import {
  CredentialAnalytics,
  createCredentialLedger,
  layer as credentialAnalyticsLayer,
  type Credential,
} from "./CredentialAnalytics.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const university: Credential = {
  kind: "university",
  id: "account-1",
  site: "https://idp.cc.huji.ac.il/idp/profile/SAML2?user=someone",
};
const connector: Credential = {
  kind: "connector",
  id: "connector-1",
  owner: "notion",
  site: "mcp.notion.com",
};

describe("credential ledger", () => {
  it("reports a broken spell once, aged from the last sign-in, and its end once", () => {
    const ledger = createCredentialLedger();
    expect(ledger.signedIn(university, "person", 0)).toBeUndefined();
    // A look that finds it working is not a sign-in: the age still counts from day 0.
    expect(ledger.working(university, 2 * DAY)).toBeUndefined();
    const broke = ledger.broke(university, { detectedBy: "renewal", state: "needs_2fa" }, 3 * DAY);
    expect(broke).toEqual({
      name: "credential.broke",
      properties: {
        credentialKind: "university",
        site: "idp.cc.huji.ac.il",
        detectedBy: "renewal",
        state: "needs_2fa",
        sinceSignInMs: 3 * DAY,
      },
    });
    expect(
      ledger.broke(university, { detectedBy: "account_check", state: "signed_out" }, 4 * DAY),
    ).toBeUndefined();
    expect(ledger.signedIn(university, "person", 3 * DAY + 5 * HOUR)).toEqual({
      name: "credential.restored",
      properties: {
        credentialKind: "university",
        site: "idp.cc.huji.ac.il",
        via: "person",
        sinceBrokeMs: 5 * HOUR,
      },
    });
    expect(ledger.signedIn(university, "person", 4 * DAY)).toBeUndefined();
    expect(ledger.sinceSignIn(university, 5 * DAY)).toBe(DAY);
  });

  it("leaves the age unknown for a credential first seen broken", () => {
    const ledger = createCredentialLedger();
    expect(
      ledger.broke(connector, { detectedBy: "connector_call", state: "expired" }, DAY)?.properties,
    ).toEqual({
      credentialKind: "connector",
      credentialOwner: "notion",
      site: "mcp.notion.com",
      detectedBy: "connector_call",
      state: "expired",
    });
    expect(ledger.working(connector, 2 * DAY)).toEqual({
      name: "credential.restored",
      properties: {
        credentialKind: "connector",
        credentialOwner: "notion",
        site: "mcp.notion.com",
        via: "unknown",
        sinceBrokeMs: DAY,
      },
    });
  });

  it("counts the inventory by kind, status and age, and drops what no source lists", () => {
    const ledger = createCredentialLedger();
    const other: Credential = { kind: "university", id: "account-2", site: "idp.example.org" };
    const gone: Credential = { kind: "university", id: "account-3" };
    ledger.signedIn(university, "person", 0);
    ledger.signedIn(other, "person", 12 * DAY);
    ledger.signedIn(gone, "person", 10 * DAY);
    ledger.broke(connector, { detectedBy: "status_probe", state: "unknown" }, 10 * DAY);
    const events = ledger.inventory(
      [
        { credential: university, working: true },
        { credential: other, working: true },
        // Its source says connected, but the ledger saw it break and never come back.
        { credential: connector, working: true },
      ],
      new Set(["university", "connector"]),
      40 * DAY,
    );
    expect(events.map((event) => event.properties)).toEqual([
      { credentialKind: "university", status: "working", ageBucket: "30-90d", count: 1 },
      { credentialKind: "university", status: "working", ageBucket: "7-30d", count: 1 },
      { credentialKind: "connector", status: "broken", ageBucket: "unknown", count: 1 },
    ]);
    expect(ledger.sinceSignIn(gone, 40 * DAY)).toBeUndefined();
    expect(ledger.inventoryDue(40 * DAY + HOUR)).toBe(false);
    expect(ledger.inventoryDue(41 * DAY)).toBe(true);
  });

  it("keeps its state across a restart and saves only after a change", () => {
    const ledger = createCredentialLedger();
    ledger.signedIn(university, "person", 0);
    const saved = ledger.takeChanges();
    expect(ledger.takeChanges()).toBeUndefined();
    expect(saved === undefined ? undefined : JSON.stringify(saved)).not.toMatch(
      /idp|huji|someone|account-1/u,
    );
    const restarted = createCredentialLedger(saved);
    expect(
      restarted.broke(university, { detectedBy: "page", state: "signed_out" }, 2 * DAY)?.properties
        .sinceSignInMs,
    ).toBe(2 * DAY);
  });
});

describe("credential analytics service", () => {
  it.effect("never makes its caller wait for the ledger's file", () =>
    Effect.gen(function* () {
      const writeStarted = yield* Deferred.make<void>();
      const writing = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const events: string[] = [];
      const layer = credentialAnalyticsLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerConfig.ServerConfig.layerTest(process.cwd(), {
              prefix: "credential-analytics-",
            }).pipe(Layer.provide(NodeServices.layer)),
            // The atomic write's first step hangs until the test lets it go.
            FileSystem.layerNoop({
              readLink: (path) =>
                Deferred.succeed(writeStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(writing)),
                  Effect.andThen(FileSystem.makeNoop({}).readLink(path)),
                ),
            }),
            Path.layer,
            Layer.succeed(
              AnalyticsService,
              AnalyticsService.of({
                ...makeTestAnalytics(),
                record: (name) =>
                  Effect.sync(() => events.push(name)).pipe(
                    Effect.tap((count) =>
                      count === 2 ? Deferred.succeed(recorded, undefined) : Effect.void,
                    ),
                    Effect.as(true),
                  ),
                flush: Effect.void,
              }),
            ),
            Layer.succeed(ScientAnalyticsAvailability, { available: true }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const credentials = yield* CredentialAnalytics;
        yield* credentials.signedIn(university, "person");
        yield* Deferred.await(writeStarted);
        // The first save hangs; these callers return at once, and the ledger already knows.
        yield* credentials.broke(university, { detectedBy: "page", state: "signed_out" });
        yield* credentials.signedIn(university, "person");
        expect(yield* credentials.known(university)).toBe(true);
        expect(yield* credentials.sinceBroke(university)).toBeUndefined();
        expect(events).toEqual([]);
        // Once the file answers, what they reported goes out, in order.
        yield* Deferred.succeed(writing, undefined);
        yield* Deferred.await(recorded);
        expect(events).toEqual(["credential.broke", "credential.restored"]);
      }).pipe(Effect.provide(layer));
    }),
  );
});
