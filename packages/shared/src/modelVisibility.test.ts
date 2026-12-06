import { describe, expect, it } from "vite-plus/test";
import { resolveProviderModelPreferences, sortAgentModelsByAccount } from "./model.ts";

const models = [
  "anthropic/claude-opus-5-5",
  "anthropic/claude-sonnet-5-5",
  "openai-codex/gpt-6-luna",
  "google-antigravity/gemini-4-hydrogen",
].map((slug) => ({ slug }));

describe("curated native agent model visibility", () => {
  it("preserves saved preferences and groups an unset legacy order", () => {
    const saved = {
      hiddenModels: ["my/custom"],
      modelOrder: ["my/custom", "openai-codex/gpt-6-luna"],
      favoriteModels: ["my/custom"],
    };
    expect(resolveProviderModelPreferences("pi", models, saved)).toBe(saved);
    const reenabled = { hiddenModels: [], modelOrder: [] };
    expect(resolveProviderModelPreferences("pi", models, reenabled)).toEqual({
      hiddenModels: [],
      modelOrder: sortAgentModelsByAccount("pi", models).map((model) => model.slug),
    });
  });
});
