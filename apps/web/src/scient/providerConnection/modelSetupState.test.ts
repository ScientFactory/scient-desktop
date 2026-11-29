import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getProviderStatusBannerKey } from "../../components/chat/ProviderStatusBanner";
import { cannotAnswerUntilSetUp, needsFirstModel, runsWithoutModel } from "./modelSetupState";

const emptyScient: ServerProvider = {
  instanceId: ProviderInstanceId.make("scient"),
  driver: ProviderDriverKind.make("scient"),
  enabled: true,
  installed: true,
  version: "0.2.0",
  status: "warning",
  auth: { status: "unknown", required: false },
  checkedAt: "2026-11-29T00:00:00Z",
  message: "Scient Agent has no models yet.",
  models: [],
  skills: [],
  slashCommands: [],
};
const codex: ServerProvider = {
  ...emptyScient,
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  auth: { status: "authenticated" },
};

describe("an agent with no model yet", () => {
  it("is a setup step, with no banner in the chat", () => {
    expect(needsFirstModel(emptyScient)).toBe(true);
    expect(cannotAnswerUntilSetUp(emptyScient)).toBe(true);
    expect(getProviderStatusBannerKey(emptyScient)).toBeNull();
  });

  it.each<[string, Partial<ServerProvider>]>([
    ["its models are still loading", { probePending: true }],
    ["an earlier check's models are kept", { modelsRetained: true }],
    ["its check failed", { status: "error" }],
    ["it is another agent's warning", { driver: codex.driver, auth: codex.auth }],
  ])("is not reported when %s", (_reason, overrides) => {
    expect(needsFirstModel({ ...emptyScient, ...overrides })).toBe(false);
  });

  it.each<[string, ServerProvider]>([
    ["a failed check", { ...emptyScient, status: "error" }],
    ["another agent's warning", codex],
    [
      "a version that does not work",
      {
        ...emptyScient,
        compatibilityAdvisory: {
          status: "broken",
          message: "Update Scient Agent.",
          recommendedVersion: null,
          recommendedRange: null,
        },
      },
    ],
  ])("keeps the banner for %s", (_reason, provider) => {
    expect(getProviderStatusBannerKey(provider)).not.toBeNull();
  });
});

describe("a message that cannot be answered", () => {
  const signedOut: ServerProvider = {
    ...codex,
    auth: { status: "unauthenticated" },
    connection: { methods: ["codex_browser"], canDisconnect: false, operation: null },
  };

  it("is certain once a provider with a sign-in reports it is signed out", () => {
    expect(cannotAnswerUntilSetUp(signedOut)).toBe(true);
  });

  it("is not assumed while the sign-in is only unknown", () => {
    expect(cannotAnswerUntilSetUp({ ...signedOut, auth: { status: "unknown" } })).toBe(false);
  });

  it("is not assumed when a custom model can answer without the account", () => {
    const custom = { slug: "local", name: "Local", isCustom: true, capabilities: null };
    expect(cannotAnswerUntilSetUp({ ...signedOut, models: [custom] })).toBe(false);
  });
});

describe("a command that needs no model", () => {
  const draft = {
    codexFeedback: false,
    freshSession: true,
    holdsOnlyText: true,
    scientFeedback: true,
    usageLimits: true,
  };

  it.each(["/usage-limits", "/clear ", "/fork", "/feedback", "/feedback I cannot connect a model"])(
    "runs %j",
    (prompt) => {
      expect(runsWithoutModel(prompt, draft)).toBe(true);
    },
  );

  it.each([
    "",
    "Plan the assay",
    "/side why?",
    "/plan the assay",
    "/clear the table",
    "/feedbacks",
  ])("leaves %j to a model", (prompt) => {
    expect(runsWithoutModel(prompt, draft)).toBe(false);
  });

  it("leaves a command with anything attached to a model, except Scient's feedback", () => {
    const attached = { ...draft, codexFeedback: true, holdsOnlyText: false };
    for (const prompt of ["/usage-limits", "/clear", "/fork", "/feedback-openai slow"]) {
      expect(runsWithoutModel(prompt, attached)).toBe(false);
    }
    expect(runsWithoutModel("/feedback slow", attached)).toBe(true);
  });

  it("leaves a command that is not offered here to a model", () => {
    expect(runsWithoutModel("/usage-limits", { ...draft, usageLimits: false })).toBe(false);
    expect(runsWithoutModel("/clear", { ...draft, freshSession: false })).toBe(false);
    expect(runsWithoutModel("/feedback-openai slow", draft)).toBe(false);
    expect(runsWithoutModel("/feedback-openai slow", { ...draft, codexFeedback: true })).toBe(true);
  });

  it("without Scient's feedback, leaves /feedback to Codex or a model", () => {
    const browser = { ...draft, scientFeedback: false };
    expect(runsWithoutModel("/feedback slow", browser)).toBe(false);
    expect(runsWithoutModel("/feedback slow", { ...browser, codexFeedback: true })).toBe(true);
  });
});
