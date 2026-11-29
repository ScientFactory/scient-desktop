import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getProviderStatusBannerKey } from "../../components/chat/ProviderStatusBanner";
import { cannotAnswerUntilSetUp, needsFirstModel } from "./modelSetupState";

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
    expect(cannotAnswerUntilSetUp(signedOut, "gpt-5.4")).toBe(true);
  });

  it("stays gated while browser sign-in is still in progress", () => {
    const signingIn: ServerProvider = {
      ...signedOut,
      connection: {
        methods: ["codex_browser"],
        canDisconnect: false,
        operation: {
          operationId: "op-1",
          method: "codex_browser",
          status: "waiting_for_browser",
          startedAt: "2026-11-29T00:00:00Z",
          finishedAt: null,
          message: "Finish signing in.",
        },
      },
    };
    expect(cannotAnswerUntilSetUp(signingIn, "gpt-5.4")).toBe(true);
  });

  it("is not assumed while the sign-in is only unknown", () => {
    expect(cannotAnswerUntilSetUp({ ...signedOut, auth: { status: "unknown" } }, "gpt-5.4")).toBe(
      false,
    );
  });

  it("exempts only the selected custom model, not unrelated built-in models", () => {
    const builtIn = { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null };
    const custom = { slug: "local", name: "Local", isCustom: true, capabilities: null };
    const mixed = { ...signedOut, models: [builtIn, custom] };
    expect(cannotAnswerUntilSetUp(mixed, "local")).toBe(false);
    expect(cannotAnswerUntilSetUp(mixed, "gpt-5.4")).toBe(true);
  });

  it("gates a ready native agent when no visible model is selected", () => {
    const readyScient: ServerProvider = {
      ...emptyScient,
      status: "ready",
      models: [{ slug: "local/llama", name: "Llama", isCustom: false, capabilities: null }],
    };
    expect(cannotAnswerUntilSetUp(readyScient, "")).toBe(true);
    expect(cannotAnswerUntilSetUp(readyScient, "local/llama")).toBe(false);
  });
});
