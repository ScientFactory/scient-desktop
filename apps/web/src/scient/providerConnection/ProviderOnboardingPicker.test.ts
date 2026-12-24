import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { providerInstanceEntriesFor } from "../../providerInstances";
import { readyProviderDefaultModel, readyProviderModelSelection } from "./ProviderOnboardingPicker";

const INSTANCE_ID = ProviderInstanceId.make("claudeAgent");

function entry(input: {
  readonly status: ServerProvider["status"];
  readonly models: ServerProvider["models"];
  readonly auth?: ServerProvider["auth"];
  readonly driver?: string;
  readonly preferences?: {
    readonly hiddenModels?: ReadonlyArray<string>;
    readonly modelOrder?: ReadonlyArray<string>;
    readonly shownModels?: ReadonlyArray<string>;
  };
}) {
  return providerInstanceEntriesFor(
    [
      {
        instanceId: INSTANCE_ID,
        driver: ProviderDriverKind.make(input.driver ?? "claudeAgent"),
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
    ],
    {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: {
        [INSTANCE_ID]: { hiddenModels: [], modelOrder: [], ...input.preferences },
      },
    },
    null,
  )[0]!;
}

describe("readyProviderDefaultModel", () => {
  const agent = (
    slugs: ReadonlyArray<string>,
    preferences: NonNullable<Parameters<typeof entry>[0]["preferences"]> = {},
    extra: Record<string, Partial<ServerProvider["models"][number]>> = {},
  ) =>
    entry({
      driver: "scient",
      status: "ready",
      preferences,
      models: slugs.map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
        ...extra[slug],
      })),
    });
  const [astra, sol] = ["openai-codex/gpt-6-astra", "openai-codex/gpt-6.1-sol"] as const;

  it("uses Scient's preferred model without selecting a hidden model or replacing a saved choice", () => {
    expect(readyProviderModelSelection(agent([astra, sol]))?.model).toBe(sol);
    expect(readyProviderModelSelection(agent([astra, sol], { hiddenModels: [sol] }))?.model).toBe(
      astra,
    );
    const saved = {
      instanceId: INSTANCE_ID,
      model: astra,
      options: [{ id: "thinkingLevel", value: "low" }],
    };
    expect(readyProviderModelSelection(agent([astra, sol]), saved)).toEqual(saved);
  });
  it("keeps a saved model hidden only by a curated default, not one the person hid", () => {
    const saved = { instanceId: INSTANCE_ID, model: astra };
    const curated = agent([astra, sol], {}, { [astra]: { hiddenByDefault: true } });
    expect(readyProviderModelSelection(curated, saved)).toEqual(saved);
    expect(
      readyProviderModelSelection(agent([astra, sol], { hiddenModels: [astra] }), saved, [astra])
        ?.model,
    ).toBe(sol);
    // The person hid every other model: no automatic choice remains, the saved one still holds.
    expect(
      readyProviderModelSelection(agent([astra, sol], { hiddenModels: [sol] }), saved, [sol]),
    ).toEqual(saved);
    const noneShown = agent([astra, sol], { hiddenModels: [astra, sol] });
    expect(readyProviderModelSelection(noneShown)).toBeNull();
  });
  it("chooses in the account the person put first, among the models they show", () => {
    const [opus, latest] = ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"] as const;
    const extra = { [opus]: { isDefault: true }, [astra]: { hiddenByDefault: true } };
    expect(readyProviderDefaultModel(agent([opus, latest], {}, extra))).toBe(opus);
    const order = [latest, astra, opus];
    expect(readyProviderDefaultModel(agent([opus, latest], { modelOrder: order }, extra))).toBe(
      latest,
    );
    // They hid the newest and turned on one that is hidden by default.
    const older = { modelOrder: order, hiddenModels: [latest], shownModels: [astra] };
    expect(readyProviderDefaultModel(agent([opus, latest, astra], older, extra))).toBe(astra);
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
