import { describe, expect, it } from "vite-plus/test";
import {
  ProviderInstanceId,
  type ModelConnectionReadiness,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  connectionKeyMissing,
  customModelPresetId,
  defaultModelAgents,
  droidDefaultReasoningLevels,
  modelConnectionStatusKind,
  modelTestAgents,
} from "./customModels";

const provider = {
  enabled: true,
  installed: true,
  probePending: false,
  status: "ready",
  auth: { status: "unknown" },
} satisfies Pick<ServerProvider, "enabled" | "installed" | "probePending" | "status" | "auth">;
const available: ModelConnectionReadiness = {
  connectionId: "c",
  modelId: "m",
  configurationKey: "key",
  state: "available",
  source: "agent",
};

describe("model connection presentation", () => {
  it("does not confuse unreported limits with an unavailable agent-native model", () => {
    expect(modelConnectionStatusKind(provider, available)).toBeUndefined();
    expect(modelConnectionStatusKind(provider, { ...available, state: "needs_setup" })).toBe(
      "needs-setup",
    );
    expect(modelConnectionStatusKind(provider, undefined)).toBe("checking");
    expect(modelConnectionStatusKind({ ...provider, probePending: true }, available)).toBe(
      "checking",
    );
  });
  it("knows a connection's key is missing whatever else the reporting agent's status says", () => {
    const missing = {
      ...available,
      connectionId: "lab",
      state: "needs_setup",
      reason: "credential",
    } satisfies ModelConnectionReadiness;
    // An agent that is also signed out is labelled by that, not by the key.
    const signedOut = {
      ...provider,
      auth: { status: "unauthenticated" as const },
      modelConnections: [missing],
    };
    expect(modelConnectionStatusKind(signedOut, missing)).toBe("check-agent");
    expect(connectionKeyMissing([signedOut], "lab")).toBe(true);
    const failing = { ...signedOut, status: "error" as const };
    expect(modelConnectionStatusKind(failing, missing)).toBe("check-agent");
    expect(connectionKeyMissing([failing], "lab")).toBe(true);
    expect(connectionKeyMissing([signedOut], "other")).toBe(false);
    expect(
      connectionKeyMissing(
        [{ ...provider, modelConnections: [{ ...available, connectionId: "lab" }] }],
        "lab",
      ),
    ).toBe(false);
    expect(connectionKeyMissing(undefined, "lab")).toBe(false);
  });
  it("says a saved key is missing instead of a generic setup state", () => {
    expect(
      modelConnectionStatusKind(provider, {
        ...available,
        state: "needs_setup",
        reason: "credential",
      }),
    ).toBe("missing-key");
  });
  it("distinguishes installation, disabled, authentication and probe failures", () => {
    expect(modelConnectionStatusKind({ ...provider, enabled: false }, available)).toBe("disabled");
    expect(modelConnectionStatusKind({ ...provider, installed: false }, undefined)).toBe(
      "not-installed",
    );
    expect(modelConnectionStatusKind({ ...provider, status: "error" }, undefined)).toBe(
      "check-agent",
    );
    expect(modelConnectionStatusKind({ ...provider, status: "error" }, available)).toBe(
      "check-agent",
    );
    expect(
      modelConnectionStatusKind({ ...provider, auth: { status: "unauthenticated" } }, undefined),
    ).toBe("check-agent");
  });
  it("classifies connections by exact endpoint and compatible protocol, never their display name", () => {
    const connection = {
      id: "shared",
      name: "Shared endpoint",
      baseUrl: "https://example.test/v1",
      protocol: "openai-completions" as const,
      credentialId: null,
      models: [],
    };
    expect(customModelPresetId({ ...connection, baseUrl: "https://api.x.ai/v1" })).toBe("spacexai");
    expect(customModelPresetId({ ...connection, name: "OpenAI" })).toBe("custom");
    expect(customModelPresetId({ ...connection, baseUrl: "https://api.openai.com/v1/" })).toBe(
      "openai",
    );
    expect(
      customModelPresetId({
        ...connection,
        baseUrl: "https://api.openai.com/v1",
        protocol: "anthropic-messages",
      }),
    ).toBe("custom");
    expect(
      customModelPresetId({ ...connection, baseUrl: "https://api.openai.com.attacker.test/v1" }),
    ).toBe("custom");
    expect(customModelPresetId({ ...connection, baseUrl: "https://api.openai.com/other" })).toBe(
      "custom",
    );
  });
});

describe("Droid default reasoning level", () => {
  const messages = "anthropic-messages" as const;

  it("lists the levels Droid applies as a model's default", () => {
    const levels = ["minimal", "low", "medium", "high", "xhigh", "max"];
    // Not a Claude model Droid knows as adaptive: budget thinking only.
    expect(
      droidDefaultReasoningLevels({ protocol: messages, modelId: "plain-anthropic", levels }),
    ).toEqual(["low", "medium", "high"]);
    expect(
      droidDefaultReasoningLevels({ protocol: messages, modelId: "claude-opus-4-6", levels }),
    ).toEqual(["low", "medium", "high", "max"]);
    expect(
      droidDefaultReasoningLevels({ protocol: messages, modelId: "claude-opus-4-7", levels }),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // Effort APIs: Droid sends the configured default, whichever it is.
    expect(
      droidDefaultReasoningLevels({ protocol: "openai-responses", modelId: "any", levels }),
    ).toEqual(levels);
  });
});

describe("custom model agents", () => {
  const agent = (id: string) => ({ id: ProviderInstanceId.make(id), name: id });
  const agents = [agent("pi"), agent("droid"), agent("omp"), agent("droid_work")];
  const enabled = new Set(["droid", "omp"]);
  const isEnabled = (id: ProviderInstanceId) => enabled.has(id);

  it("attaches a new model to enabled agents, or only to the agent it was opened from", () => {
    expect(defaultModelAgents({ agents, isEnabled })).toEqual(["droid", "omp"]);
    expect(
      defaultModelAgents({ agents, isEnabled, openedFrom: ProviderInstanceId.make("droid_work") }),
    ).toEqual(["droid_work"]);
    // An agent that is not in the list (not eligible) is ignored.
    expect(
      defaultModelAgents({ agents, isEnabled, openedFrom: ProviderInstanceId.make("codex") }),
    ).toEqual(["droid", "omp"]);
  });

  it("tests through enabled attached agents, the opening agent first", () => {
    const attached = ["pi", "omp", "droid"].map((id) => ProviderInstanceId.make(id));
    expect(modelTestAgents({ agents, attached, isEnabled }).map((a) => a.id)).toEqual([
      "droid",
      "omp",
    ]);
    expect(
      modelTestAgents({
        agents,
        attached,
        isEnabled,
        openedFrom: ProviderInstanceId.make("omp"),
      }).map((a) => a.id),
    ).toEqual(["omp", "droid"]);
    expect(
      modelTestAgents({ agents, attached: [ProviderInstanceId.make("pi")], isEnabled }),
    ).toEqual([]);
  });
});
