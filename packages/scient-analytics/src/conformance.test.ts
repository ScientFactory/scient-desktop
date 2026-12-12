import { describe, expect, it } from "@effect/vitest";
import legacy from "../fixtures/contract-v3.json" with { type: "json" };
import previous from "../fixtures/contract-v4.json" with { type: "json" };
import revision5 from "../fixtures/contract-v5.json" with { type: "json" };
import revision6 from "../fixtures/contract-v6.json" with { type: "json" };
import revision7 from "../fixtures/contract-v7.json" with { type: "json" };
import revision8 from "../fixtures/contract-v8.json" with { type: "json" };
import revision9 from "../fixtures/contract-v9.json" with { type: "json" };
import revision10 from "../fixtures/contract-v10.json" with { type: "json" };
import revision11 from "../fixtures/contract-v11.json" with { type: "json" };
import fixture from "../fixtures/contract-v12.json" with { type: "json" };
import { buildAnalyticsConformanceFixture } from "./conformance.ts";
import { ANALYTICS_EVENT_NAMES, normalizeInheritedEvent } from "./contract.ts";
import { eventContractViolation, type PrivacyLevel } from "./wireContract.ts";

describe("analytics contract conformance corpus", () => {
  // The gateway runs the same check on this corpus; a case it rejects would be dropped there.
  it("accepts every case of the current corpus", () => {
    for (const entry of fixture.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("keeps accepting every earlier revision's complete corpus", () => {
    for (const older of [
      legacy,
      previous,
      revision5,
      revision6,
      revision7,
      revision8,
      revision9,
      revision10,
      revision11,
    ]) {
      for (const entry of older.cases)
        expect(
          eventContractViolation({
            ...entry,
            privacyLevel: entry.privacyLevel as PrivacyLevel,
            consentLevel: entry.consentLevel as PrivacyLevel,
          }),
          entry.case,
        ).toBeNull();
    }
  });

  it("matches every registered normalizer exactly", () => {
    expect(buildAnalyticsConformanceFixture()).toEqual(fixture);
    const names = new Set(fixture.cases.map((entry) => entry.name));
    for (const name of ANALYTICS_EVENT_NAMES) expect(names.has(name), name).toBe(true);
    expect(JSON.stringify(fixture)).not.toMatch(/PRIVATE-CONTENT|example\.invalid|\/private\//u);
  });

  it("normalizes every provider and keeps custom build labels and link-like models out", () => {
    for (const provider of [
      "codex",
      "claudeAgent",
      "antigravity",
      "droid",
      "cursor",
      "grok",
      "opencode",
      "pi",
      "scient",
      "omp",
      "muse",
      "acpRegistry",
    ]) {
      const result = normalizeInheritedEvent(
        "provider.turn.sent",
        {
          provider,
          model: "https://private.example.test/model",
        },
        { appVersion: "private-custom-build", buildChannel: "stable" },
      );
      expect(result?.properties).toMatchObject({
        provider,
        modelKey: "other",
        appVersion: "unknown",
      });
      expect(JSON.stringify(result)).not.toContain("private");
    }
  });

  it("enforces each event's consent threshold and records events without a normalizer", () => {
    for (const name of new Set(fixture.cases.map((entry) => entry.name))) {
      // An owner event needs a valid hash; contract.test.ts covers its rejection.
      if (["install.owner_observed", "install.account_observed"].includes(name)) continue;
      const result = normalizeInheritedEvent(
        name,
        {},
        { appVersion: "0.6.8", buildChannel: "stable" },
      );
      if (!result) throw new Error(`Missing normalizer for ${name}`);
      for (const reserved of [
        "source",
        "event_id",
        "distinct_id",
        "consent_level",
        "privacy_level",
        "identity_type",
        "productFirstSeenAt",
        "$session_id",
        "$insert_id",
      ]) {
        expect(Object.hasOwn(result.properties, reserved), `${name}: ${reserved}`).toBe(false);
      }
      expect(
        eventContractViolation({
          name: result.name,
          privacyLevel: result.privacyLevel,
          consentLevel: result.privacyLevel,
          properties: result.properties,
        }),
      ).toBeNull();
    }
    expect(
      normalizeInheritedEvent(
        "client.connected",
        {},
        { appVersion: "0.6.8", buildChannel: "stable" },
      ),
    ).toMatchObject({ name: "client.connected", privacyLevel: "product" });
  });
});
