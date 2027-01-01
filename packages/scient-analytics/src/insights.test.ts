import { describe, expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "./contract.ts";
import { eventContractViolation } from "./wireContract.ts";

const context = { appVersion: "0.6.10", buildChannel: "stable" } as const;
describe("product insight contract", () => {
  it("preserves Visual LaTeX categories but strips document content and identifiers", () => {
    for (const [name, properties] of [
      ["feature.viewed", { feature: "latex-visual" }],
      ["scient.operation.started", { operationKind: "latex-visual-edit", trigger: "user" }],
      ["scient.operation.completed", { operationKind: "latex-visual-edit", durationMs: 100 }],
      ["scient.operation.failed", { operationKind: "latex-visual-edit", failureClass: "unknown" }],
    ] as const) {
      const event = normalizeInheritedEvent(
        name,
        {
          ...properties,
          source: "\\documentclass{article} PRIVATE",
          path: "PRIVATE",
          file: "/Users/someone/PRIVATE.tex",
          text: "PRIVATE",
          error: "PRIVATE",
        },
        context,
      )!;
      expect(event.properties).toMatchObject(
        "feature" in properties
          ? { feature: "latex-visual" }
          : { operationKind: "latex-visual-edit" },
      );
      expect(JSON.stringify(event)).not.toContain("PRIVATE");
      expect(eventContractViolation({ ...event, consentLevel: event.privacyLevel })).toBeNull();
      expect(event.privacyLevel === "essential").toBe(name === "scient.operation.failed");
    }
  });

  it("rejects invalid usage and private model labels while naming the mixed-turn primary model", () => {
    for (const value of [-1, 0.5, Infinity, NaN, 1_000_000_001, "500"]) {
      const event = normalizeInheritedEvent(
        "provider.turn.usage",
        {
          model: "/private/hidden-model",
          usageStatus: "complete",
          inputTokens: value,
          outputTokens: 20,
        },
        context,
      )!;
      expect(event.properties.inputTokens).toBeUndefined();
      expect(event.properties.usageStatus).toBe("partial");
      expect(event.properties.modelKey).toBe("other");
    }
    expect(
      normalizeInheritedEvent("provider.turn.usage", {}, context)?.properties.usageStatus,
    ).toBe("unavailable");
    expect(
      normalizeInheritedEvent(
        "provider.turn.usage",
        { model: "gpt-5.6-sol", mainModel: "gpt-5.6-sol", modelCount: 2, mixedModels: true },
        context,
      )?.properties,
    ).toMatchObject({ modelKey: "gpt-5.6-sol", modelCount: 2 });
  });
  it("keeps UI categories but strips paths and free text", () => {
    for (const [name, key] of [
      ["panel.viewed", "category"],
      ["settings.viewed", "section"],
      ["feature.viewed", "feature"],
      ["usage.viewed", "metric"],
    ] as const) {
      for (const value of [
        "/Users/someone/PRIVATE",
        "a PRIVATE sentence",
        "https://PRIVATE.example",
        "PRIVATE@example.com",
      ]) {
        const event = normalizeInheritedEvent(
          name,
          { [key]: value, path: "PRIVATE", title: "PRIVATE" },
          context,
        )!;
        expect(event.properties[key]).toBe("other");
        expect(JSON.stringify(event)).not.toContain("PRIVATE");
        expect(
          eventContractViolation({
            name,
            properties: event.properties,
            privacyLevel: "product",
            consentLevel: "product",
          }),
        ).toBeNull();
      }
    }
  });
  it("keeps a file tab's type only when it is a known file type", () => {
    const fileType = (value?: unknown) =>
      normalizeInheritedEvent(
        "panel.viewed",
        { category: "file-preview", ...(value === undefined ? {} : { fileType: value }) },
        context,
      )?.properties.fileType;
    expect(fileType("CSV")).toBe("csv");
    expect(fileType("h5")).toBe("h5");
    expect(fileType("none")).toBe("none");
    for (const value of ["yaacovproject", "/Users/PRIVATE", "PRIVATE@example.com", 7])
      expect(fileType(value)).toBe("other");
    expect(fileType()).toBeUndefined();
  });
});

it("allows only the WhatsApp reply category and bounded elapsed time", () => {
  const fields = normalizeInheritedEvent(
    "feature.used",
    {
      feature: "whatsapp.reply",
      variant: "group",
      durationMs: 2100,
      chat: "identifier",
      phone: "1234",
      text: "secret",
      site: "example.org",
    },
    context,
  )?.properties;
  expect(fields).toEqual({
    feature: "whatsapp.reply",
    variant: "group",
    durationMs: 2100,
    appVersion: context.appVersion,
    buildChannel: context.buildChannel,
    contractRevision: expect.any(String),
  });
  const invalid = normalizeInheritedEvent(
    "feature.used",
    {
      feature: "whatsapp.reply",
      variant: "recipient",
      durationMs: -1,
    },
    context,
  )?.properties;
  expect(invalid).not.toHaveProperty("variant");
  expect(invalid).not.toHaveProperty("durationMs");
});
