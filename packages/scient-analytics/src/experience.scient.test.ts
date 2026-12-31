import { expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "./contract.ts";
import { eventContractViolation } from "./wireContract.ts";

it("keeps fixed dictation metadata while dropping content, raw audio, identifiers and arbitrary labels", () => {
  const event = normalizeInheritedEvent(
    "work.observed",
    {
      signal: "dictation",
      step: "queued",
      clips: 2,
      edit: "minor",
      languageGroup: "he",
      autoSend: true,
      clientOs: "Windows",
      route: "linked",
      transcribedOn: "local",
      switchedComputer: true,
      reason: "private",
      engineClass: "private",
      backend: "private",
      transcript: "private",
      vocabulary: "private",
      deviceName: "private",
      recording: "private",
      text: "private",
      audioMs: 18000,
      elapsedMs: 500,
      modelId: "private",
      collectionContext: "private",
      runRef: "private",
    },
    { appVersion: "0.6.27", buildChannel: "stable" },
  )!;
  expect(JSON.stringify(event)).not.toContain("private");
  expect(event.properties).toMatchObject({
    signal: "dictation",
    step: "queued",
    clips: 2,
    edit: "minor",
    languageGroup: "he",
    clientOs: "Windows",
    route: "linked",
    transcribedOn: "local",
    switchedComputer: true,
    autoSend: true,
    elapsedMs: 500,
    audioDurationBucket: "15-60s",
  });
  expect(event.properties).not.toHaveProperty("audioMs");
  expect(
    eventContractViolation({
      name: event.name,
      properties: event.properties,
      privacyLevel: event.privacyLevel,
      consentLevel: "product",
    }),
  ).toBeNull();
});
