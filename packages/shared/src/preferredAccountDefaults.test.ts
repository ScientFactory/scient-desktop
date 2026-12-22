import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, type ServerProviderModel } from "@t3tools/contracts";
import {
  applyAutomaticModelDefaults,
  getProviderOptionDescriptors,
  getProviderOptionCurrentValue,
  resolveAutomaticModel,
  resolveInstanceAutomaticModel,
  resolveSelectableModel,
} from "./model.ts";

const model = (slug: string, extra: Partial<ServerProviderModel> = {}): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...extra,
});
const reasoning = (id: string, levels = ["low", "medium", "high"]) => ({
  optionDescriptors: [
    {
      id,
      label: "Reasoning",
      type: "select" as const,
      currentValue: "medium",
      options: levels.map((level) => ({ id: level, label: level, isDefault: level === "medium" })),
    },
  ],
});
const cases = [
  ["scient", "openai-codex/gpt-6.3-astra", "openai-codex/gpt-6-luna", "thinkingLevel", "medium"],
  ["scient", "anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6", "thinkingLevel", "medium"],
  ["cursor", "grok-4.7", "auto", "reasoning", "high"],
  ["codex", "gpt-6.3-astra", "gpt-6-luna", "reasoningEffort", "medium"],
  ["claudeAgent", "claude-opus-5-6", "claude-sonnet-5-6", "effort", "medium"],
] as const;

describe("preferred account defaults", () => {
  it.each(cases)(
    "prefers %s %s with %s reasoning without replacing explicit choices",
    (kind, preferred, previous, id, reasoningDefault) => {
      const driver = ProviderDriverKind.make(kind);
      const input = [
        model(previous, { isDefault: true }),
        model(preferred, { capabilities: reasoning(id) }),
      ];
      const projected = applyAutomaticModelDefaults(driver, input);
      expect(resolveAutomaticModel(driver, input, {})).toBe(preferred);
      // A client follows what the server published.
      expect(resolveAutomaticModel(driver, projected)).toBe(preferred);
      expect(projected.filter((entry) => entry.isDefault).map((entry) => entry.slug)).toEqual([
        preferred,
      ]);
      const descriptor = projected[1]!.capabilities!.optionDescriptors![0]!;
      expect(getProviderOptionCurrentValue(descriptor)).toBe(reasoningDefault);
      expect(
        getProviderOptionCurrentValue(
          getProviderOptionDescriptors({
            caps: { optionDescriptors: [descriptor] },
            selections: [{ id, value: "low" }],
          })[0]!,
        ),
      ).toBe("low");
      expect(resolveSelectableModel(driver, previous, projected)).toBe(previous);
      expect(input[1]!.capabilities!.optionDescriptors![0]!.currentValue).toBe("medium");
    },
  );

  it.each(cases)("falls back when %s %s is unavailable or custom", (kind, preferred, previous) => {
    const driver = ProviderDriverKind.make(kind);
    for (const extra of [{ unavailableReason: "No access" }, { isCustom: true }]) {
      expect(
        resolveAutomaticModel(
          driver,
          [model(previous, { isDefault: true }), model(preferred, extra)],
          {},
        ),
      ).toBe(previous);
    }
    expect(resolveAutomaticModel(driver, [model(previous)])).toBe(previous);
    expect(
      resolveAutomaticModel(driver, [model(preferred), model(previous, { isDefault: true })], {}),
    ).toBe(preferred);
  });

  it("starts on the manifest's default, for a provider and for its Scient Agent subscription", () => {
    const codex = ProviderDriverKind.make("codex");
    const scient = ProviderDriverKind.make("scient");
    const next = { codex: "gpt-7", "openai-codex": "gpt-7" };
    const native = [model("gpt-6.3-astra", { isDefault: true }), model("openai.gpt-7")];
    const agent = [model("openai-codex/gpt-6.3-astra"), model("openai-codex/gpt-7")];
    expect(resolveAutomaticModel(codex, native, next)).toBe("openai.gpt-7");
    expect(resolveAutomaticModel(scient, agent, next)).toBe("openai-codex/gpt-7");
    // Not offered yet: the list decides.
    expect(resolveAutomaticModel(codex, native.slice(0, 1), next)).toBe("gpt-6.3-astra");
  });

  it("prefers a superseded model it lists to the smallest current one on an older Codex", () => {
    const codex = ProviderDriverKind.make("codex");
    const older = [
      model("gpt-6-luna"),
      model("gpt-6-astra", { isLegacy: true }),
      model("gpt-6.1-sol", { isLegacy: true }),
    ];
    expect(resolveAutomaticModel(codex, older, { codex: "gpt-6.3-astra" })).toBe("gpt-6.1-sol");
    expect(resolveAutomaticModel(codex, [...older, model("gpt-6.2-sol")], {})).toBe("gpt-6.2-sol");
  });

  it("keeps a good choice when the person hid the default or reordered accounts", () => {
    const published = applyAutomaticModelDefaults(ProviderDriverKind.make("scient"), [
      model("openai-codex/gpt-6-luna"),
      model("openai-codex/gpt-6.3-astra"),
      model("anthropic/claude-sonnet-5-6"),
      model("anthropic/claude-opus-5-5"),
      model("anthropic/claude-opus-5-6"),
    ]);
    const scient = ProviderDriverKind.make("scient");
    expect(published.find((entry) => entry.isDefault)?.slug).toBe("anthropic/claude-opus-5-6");
    // The person's order puts OpenAI first, though Anthropic holds the published default.
    expect(resolveAutomaticModel(scient, published)).toBe("openai-codex/gpt-6.3-astra");
    const withoutDefault = published.filter(
      (entry) => entry.slug.startsWith("anthropic/") && !entry.isDefault,
    );
    expect(resolveAutomaticModel(scient, withoutDefault)).toBe("anthropic/claude-opus-5-5");
    // Only Luna shows in the first account: the choice stays there.
    const byOrder = resolveInstanceAutomaticModel({
      driver: scient,
      models: published,
      preferences: {
        hiddenModels: ["openai-codex/gpt-6.3-astra"],
        modelOrder: ["openai-codex/gpt-6-luna", "openai-codex/gpt-6.3-astra"],
      },
    });
    expect(byOrder).toBe("openai-codex/gpt-6-luna");
  });

  it("follows the agent's own default when Scient has no list for its first account", () => {
    const scient = ProviderDriverKind.make("scient");
    const models = [model("groq/small"), model("openrouter/large", { isDefault: true })];
    expect(resolveAutomaticModel(scient, models, {})).toBe("openrouter/large");
    expect(resolveAutomaticModel(scient, applyAutomaticModelDefaults(scient, models))).toBe(
      "openrouter/large",
    );
  });

  it("takes the manifest's default while a cached catalog still marks it legacy", () => {
    const codex = ProviderDriverKind.make("codex");
    const cached = [model("gpt-6.3-astra"), model("gpt-6.2-sol", { isLegacy: true })];
    const next = { codex: "gpt-6.2-sol" };
    expect(resolveAutomaticModel(codex, cached, next)).toBe("gpt-6.2-sol");
    // Clients follow the published mark, unless the person hid that model.
    const published = applyAutomaticModelDefaults(codex, cached, next);
    const client = (hiddenModels: ReadonlyArray<string>) =>
      resolveInstanceAutomaticModel({
        driver: codex,
        models: published,
        preferences: { hiddenModels, modelOrder: [] },
      });
    expect(client([])).toBe("gpt-6.2-sol");
    expect(client(["gpt-6.2-sol"])).toBe("gpt-6.3-astra");
  });

  it("preserves account order when several preferred accounts are present", () => {
    const driver = ProviderDriverKind.make("scient");
    const anthropic = model("anthropic/claude-opus-5-6");
    const codex = model("openai-codex/gpt-6.3-astra");
    expect(resolveAutomaticModel(driver, [anthropic, codex])).toBe(anthropic.slug);
    const sonnet = model("anthropic/claude-sonnet-5-5", { isDefault: true });
    expect(resolveAutomaticModel(driver, [sonnet, codex])).toBe(sonnet.slug);
    expect(resolveAutomaticModel(driver, [codex, anthropic])).toBe(codex.slug);
  });

  it("keeps custom reasoning defaults and unsupported medium levels", () => {
    const driver = ProviderDriverKind.make("scient");
    for (const entry of [
      model("openai-codex/gpt-6.3-astra", {
        isCustom: true,
        capabilities: reasoning("thinkingLevel"),
      }),
      model("anthropic/claude-opus-5-6", {
        capabilities: reasoning("thinkingLevel", ["low", "high"]),
      }),
    ]) {
      expect(applyAutomaticModelDefaults(driver, [entry])[0]!.capabilities).toEqual(
        entry.capabilities,
      );
    }
  });

  it("keeps the provider default when the chosen reasoning level is unavailable", () => {
    const driver = ProviderDriverKind.make("codex");
    const entry = model("gpt-6.3-astra", {
      capabilities: reasoning("reasoningEffort", ["low", "high"]),
    });
    expect(applyAutomaticModelDefaults(driver, [entry])[0]!.capabilities).toEqual(
      entry.capabilities,
    );
  });
});
