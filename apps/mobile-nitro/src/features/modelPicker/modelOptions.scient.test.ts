import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { buildModelOptions } from "./modelOptions.ts";

describe("automatic model", () => {
  it("marks the default among the models the person shows, in their account order", () => {
    const catalog = (
      driver: string,
      slugs: ReadonlyArray<string>,
      published: string,
      hiddenModels: ReadonlyArray<string>,
      modelOrder: ReadonlyArray<string>,
    ) =>
      ({
        providers: [
          {
            instanceId: driver,
            driver,
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            models: slugs.map((slug) => ({
              slug,
              name: slug,
              isCustom: false,
              isDefault: slug === published,
              capabilities: null,
            })),
          },
        ],
        settings: {
          providerInstances: {},
          projectSettingsOverrides: {},
          providerModelPreferences: { [driver]: { hiddenModels, modelOrder } },
        },
      }) as unknown as ServerConfig;
    const defaults = (config: ServerConfig) =>
      buildModelOptions(config, null, null)
        .filter((option) => option.isDefault)
        .map((option) => option.selection.model);

    const codex = ["gpt-6.3-astra", "gpt-6-luna", "gpt-6.2-sol"];
    expect(defaults(catalog("codex", codex, codex[0]!, [codex[0]!], []))).toEqual(["gpt-6.2-sol"]);
    const [opus, astra] = ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"] as const;
    expect(defaults(catalog("scient", [opus, astra], opus, [], [astra, opus]))).toEqual([astra]);
  });

  it("leaves the default to an account that can answer, when one can", () => {
    const account = (instanceId: string, extra: object) => ({
      instanceId,
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: ["claude-opus-5-6", "claude-sonnet-5-6"].map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        isDefault: slug === "claude-opus-5-6",
        capabilities: null,
      })),
      ...extra,
    });
    const timedOut = { status: "warning", auth: { status: "unknown" } };
    const defaults = (providers: ReadonlyArray<object>) => {
      const config = {
        providers,
        settings: {
          providerInstances: { claude_work: { driver: "claudeAgent", enabled: true } },
          projectSettingsOverrides: {},
          providerModelPreferences: {
            claudeAgent: { hiddenModels: ["claude-opus-5-6"], modelOrder: [] },
          },
        },
      } as unknown as ServerConfig;
      return buildModelOptions(config, null, null)
        .filter((option) => option.isDefault)
        .map((option) => option.key);
    };
    const work = account("claude_work", { status: "ready" });
    const workDefault = "claude_work:claude-opus-5-6";
    const ownDefault = "claudeAgent:claude-sonnet-5-6";
    expect(defaults([account("claudeAgent", timedOut), work])).toEqual([workDefault]);
    // Its earlier catalog is still offered.
    const retained = account("claudeAgent", { ...timedOut, modelsRetained: true });
    expect(defaults([retained, work])).toEqual([ownDefault, workDefault]);
    // Nothing is ready yet, as while the server starts.
    expect(defaults([account("claudeAgent", timedOut)])).toEqual([ownDefault]);
  });
});

describe("a model that cannot run", () => {
  const instanceId = ProviderInstanceId.make("scient");
  const gone = { instanceId, model: "ollama/llama" };
  const config = {
    providers: [
      {
        instanceId,
        driver: "scient",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "unknown", required: false },
        models: [
          { slug: "ollama/llama", unavailableReason: "No longer reported." },
          { slug: "ollama/qwen" },
        ].map((model) => ({ name: model.slug, isCustom: false, capabilities: null, ...model })),
      },
    ],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: {},
    },
  } as unknown as ServerConfig;

  it("is offered only on a thread that already uses it", () => {
    const slugs = (current: typeof gone | null) =>
      buildModelOptions(config, current, null).map((option) => option.selection.model);
    expect(slugs(null)).toEqual(["ollama/qwen"]);
    expect(slugs(gone)).toEqual(["ollama/llama", "ollama/qwen"]);
    expect(slugs(null)).toEqual(["ollama/qwen"]);
  });

  it.each(["thread", "picker"])(
    "keeps lists apart for a curated-hidden model, %s first",
    (first) => {
      const [provider] = config.providers;
      const models = [
        { slug: "ollama/llama", hiddenByDefault: true },
        { slug: "ollama/qwen", hiddenByDefault: false },
      ].map((model) => ({ name: model.slug, isCustom: false, capabilities: null, ...model }));
      // A new object, since lists are cached per config.
      const curated = {
        ...config,
        providers: [{ ...provider, models }],
      } as unknown as ServerConfig;
      const slugs = (current: typeof gone | null) =>
        buildModelOptions(curated, current, null).map((option) => option.selection.model);
      if (first === "thread") slugs(gone);
      expect(slugs(null)).toEqual(["ollama/qwen"]);
      expect(slugs(gone)).toEqual(["ollama/llama", "ollama/qwen"]);
    },
  );
});
