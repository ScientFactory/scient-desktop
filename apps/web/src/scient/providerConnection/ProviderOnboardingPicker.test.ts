import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { readyProviderDefaultModel, readyProviderModelSelection } from "./ProviderOnboardingPicker";

const INSTANCE_ID = ProviderInstanceId.make("claudeAgent");

function entry(input: {
  readonly status: ServerProvider["status"];
  readonly models: ServerProvider["models"];
  readonly auth?: ServerProvider["auth"];
}) {
  return deriveProviderInstanceEntries([
    {
      instanceId: INSTANCE_ID,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: "2.1.170",
      status: input.status,
      auth: input.auth ?? { status: "authenticated", required: true },
      checkedAt: "2026-08-09T00:00:00.000Z",
      models: input.models,
      slashCommands: [],
      skills: [],
    },
  ])[0];
}

describe("readyProviderDefaultModel", () => {
  it("uses Scient's preferred model without selecting a hidden model or replacing a saved choice", () => {
    const provider = entry({
      status: "ready",
      models: [
        { slug: "openai-codex/gpt-6-astra", name: "Astra", isCustom: false, capabilities: null },
        { slug: "openai-codex/gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: null },
      ],
    });
    const scient = { ...provider!, driverKind: ProviderDriverKind.make("scient") };
    expect(readyProviderModelSelection(scient)?.model).toBe("openai-codex/gpt-6.1-sol");
    expect(readyProviderModelSelection(scient, null, ["openai-codex/gpt-6.1-sol"])?.model).toBe(
      "openai-codex/gpt-6-astra",
    );
    const saved = {
      instanceId: scient.instanceId,
      model: "openai-codex/gpt-6-astra",
      options: [{ id: "thinkingLevel", value: "low" }],
    };
    expect(readyProviderModelSelection(scient, saved)).toEqual(saved);
  });
  it("keeps a saved model hidden only by a curated default, not one the person hid", () => {
    const provider = entry({
      status: "ready",
      models: [
        { slug: "openai-codex/gpt-6.2-astra", name: "Astra", isCustom: false, capabilities: null },
        { slug: "openai-codex/gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: null },
      ],
    });
    const scient = { ...provider!, driverKind: ProviderDriverKind.make("scient") };
    const saved = { instanceId: scient.instanceId, model: "openai-codex/gpt-6.2-astra" };
    const curatedHidden = ["openai-codex/gpt-6.2-astra"];
    expect(readyProviderModelSelection(scient, saved, curatedHidden, [])).toEqual(saved);
    expect(
      readyProviderModelSelection(scient, saved, curatedHidden, ["openai-codex/gpt-6.2-astra"])
        ?.model,
    ).toBe("openai-codex/gpt-6.1-sol");
    // The person hid every other model: no automatic choice remains, the saved one still holds.
    const everyModel = ["openai-codex/gpt-6.2-astra", "openai-codex/gpt-6.1-sol"];
    expect(
      readyProviderModelSelection(scient, saved, everyModel, ["openai-codex/gpt-6.1-sol"]),
    ).toEqual(saved);
  });
  it("chooses in the account the person put first", () => {
    const provider = entry({
      status: "ready",
      models: ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"].map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        isDefault: slug.startsWith("anthropic/"),
        capabilities: null,
      })),
    });
    const scient = { ...provider!, driverKind: ProviderDriverKind.make("scient") };
    expect(readyProviderDefaultModel(scient)).toBe("anthropic/claude-opus-5-6");
    expect(readyProviderDefaultModel(scient, [], ["openai-codex/gpt-6.3-astra"])).toBe(
      "openai-codex/gpt-6.3-astra",
    );
  });
  it("prefers the provider's declared non-custom default", () => {
    expect(
      readyProviderDefaultModel(
        entry({
          status: "ready",
          models: [
            {
              slug: "custom-model",
              name: "Custom",
              isCustom: true,
              capabilities: null,
            },
            {
              slug: "claude-sonnet",
              name: "Claude Sonnet",
              isCustom: false,
              isDefault: true,
              capabilities: null,
            },
          ],
        }),
      ),
    ).toBe("claude-sonnet");
  });

  // A warning on a confirmed sign-in with models is usable, as in the composer's picker.
  it("does not hand an unready provider to the composer", () => {
    expect(
      readyProviderDefaultModel(
        entry({
          status: "warning",
          auth: { status: "unknown", required: true },
          models: [
            {
              slug: "claude-sonnet",
              name: "Claude Sonnet",
              isCustom: false,
              capabilities: null,
            },
          ],
        }),
      ),
    ).toBeNull();
  });
});
