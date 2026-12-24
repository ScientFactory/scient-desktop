import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { getProviderStatusBannerKey } from "../../components/chat/ProviderStatusBanner";
import { cannotAnswerUntilSetUp, needsUsableModel } from "./modelSetupState";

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
    expect(needsUsableModel(emptyScient)).toBe(true);
    expect(cannotAnswerUntilSetUp(emptyScient)).toBe(true);
    expect(getProviderStatusBannerKey(emptyScient)).toBeNull();
  });

  it("is still a setup step while every listed model is unavailable", () => {
    const gone = {
      slug: "ollama/llama",
      name: "Llama",
      isCustom: false,
      capabilities: null,
      unavailableReason: "No longer reported as available by this provider.",
    };
    const listed = { ...emptyScient, models: [gone] };
    expect(cannotAnswerUntilSetUp(listed, "ollama/llama")).toBe(true);
    expect(getProviderStatusBannerKey(listed)).toBeNull();
    const { unavailableReason: _, ...running } = gone;
    expect(needsUsableModel({ ...listed, models: [gone, running] })).toBe(false);
  });

  it.each<[string, Partial<ServerProvider>]>([
    ["its models are still loading", { probePending: true }],
    [
      "an earlier check's models are kept",
      {
        modelsRetained: true,
        models: [{ slug: "ollama/llama", name: "Llama", isCustom: false, capabilities: null }],
      },
    ],
    ["its check failed", { status: "error" }],
    ["it is another agent's warning", { driver: codex.driver, auth: codex.auth }],
  ])("is not reported when %s", (_reason, overrides) => {
    expect(needsUsableModel({ ...emptyScient, ...overrides })).toBe(false);
  });
});

describe("a message that cannot be answered", () => {
  const missingScient: ServerProvider = {
    ...emptyScient,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Scient Agent is not installed or its executable could not be found.",
  };

  const signedOut: ServerProvider = {
    ...codex,
    auth: { status: "unauthenticated" },
    connection: { methods: ["codex_browser"], canDisconnect: false, operation: null },
  };

  it("is certain once a provider with a sign-in reports it is signed out", () => {
    expect(cannotAnswerUntilSetUp(signedOut, "gpt-5.4")).toBe(true);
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

  // Codex's managed runtime is missing: the check says so with a signed-out account.
  const missing: ServerProvider = {
    ...signedOut,
    installed: false,
    version: null,
    status: "warning",
    message: "Set up Codex to get started.",
    models: [{ slug: "local", name: "Local", isCustom: true, capabilities: null }],
  };

  it("is certain once a check finds the agent is not installed, even for a custom model", () => {
    expect(cannotAnswerUntilSetUp(missing, "gpt-5.4")).toBe(true);
    expect(cannotAnswerUntilSetUp(missing, "local")).toBe(true);
  });

  // A check that could not find the executable fails, with the sign-in unknown.
  const missingExecutable: ServerProvider = {
    ...codex,
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Claude Agent CLI (`claude`) was not found on PATH.",
    models: [{ slug: "claude-opus-4-6", name: "Opus 4.6", isCustom: false, capabilities: null }],
  };

  it("is certain once a check cannot find the agent's executable", () => {
    expect(cannotAnswerUntilSetUp(missingExecutable, "claude-opus-4-6")).toBe(true);
    expect(cannotAnswerUntilSetUp(missingScient, "")).toBe(true);
    expect(cannotAnswerUntilSetUp(missingScient)).toBe(true);
  });

  it.each<[string, Partial<ServerProvider>]>([
    ["it has not been checked yet", { auth: { status: "unknown" } }],
    ["its check is still running", { probePending: true }],
  ])("is not assumed for an agent that reads as not installed when %s", (_reason, overrides) => {
    expect(cannotAnswerUntilSetUp({ ...missing, ...overrides }, "gpt-5.4")).toBe(false);
  });

  // The agent may have been installed since the launch whose check found it missing.
  it.each<[string, ServerProvider, string]>([
    ["managed Codex", missing, "gpt-5.4"],
    ["Claude", missingExecutable, "claude-opus-4-6"],
  ])(
    "is not assumed from an earlier launch's check that %s was missing",
    (_agent, provider, model) => {
      expect(cannotAnswerUntilSetUp({ ...provider, statusFromCache: true }, model)).toBe(false);
    },
  );

  it("is not assumed for Grok Build, which answers without its optional CLI", () => {
    const cursor = { ...missingExecutable, driver: ProviderDriverKind.make("cursor") };
    expect(cannotAnswerUntilSetUp(cursor, "grok-build")).toBe(false);
  });
});
