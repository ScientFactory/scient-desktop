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
  it("continues accepting the complete revision 11 corpus", () => {
    for (const entry of revision11.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 10 corpus", () => {
    for (const entry of revision10.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 9 corpus", () => {
    for (const entry of revision9.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 8 corpus", () => {
    for (const entry of revision8.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 7 corpus", () => {
    for (const entry of revision7.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 6 corpus", () => {
    for (const entry of revision6.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 5 corpus", () => {
    for (const entry of revision5.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });
  it("continues accepting the complete revision 3 corpus", () => {
    for (const entry of legacy.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
  });

  it("continues accepting the complete revision 4 corpus", () => {
    for (const entry of previous.cases)
      expect(
        eventContractViolation({
          ...entry,
          privacyLevel: entry.privacyLevel as PrivacyLevel,
          consentLevel: entry.consentLevel as PrivacyLevel,
        }),
        entry.case,
      ).toBeNull();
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
    for (const entry of fixture.cases) {
      // An owner event needs a valid hash; contract.test.ts covers its rejection.
      if (["install.owner_observed", "install.account_observed"].includes(entry.name)) continue;
      const result = normalizeInheritedEvent(
        entry.name,
        {},
        { appVersion: "0.6.8", buildChannel: "stable" },
      );
      if (!result) throw new Error("Missing normalizer");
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
        expect(Object.hasOwn(result.properties, reserved)).toBe(false);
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
