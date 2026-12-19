import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveAutomaticModel } from "./model.ts";
import {
  markDefaultHiddenModels,
  resolveHiddenModels,
  type FeaturedAgentModels,
} from "./scientModelVisibility.ts";

const model = (slug: string, extra: { isCustom?: boolean; aliases?: string[] } = {}) => ({
  slug,
  isCustom: false,
  ...extra,
});
const hiddenSlugs = (models: ReadonlyArray<{ slug: string; hiddenByDefault?: boolean }>) =>
  models.filter((entry) => entry.hiddenByDefault === true).map((entry) => entry.slug);

describe("curated agent defaults", () => {
  const featured: FeaturedAgentModels = {
    "openai-codex": [["gpt-6.3-astra", "gpt-6.2-astra"], "gpt-6.1-sol"],
    "antigravity-cli": ["claude-opus-5-5", ["gemini-helium", "gemini-4-hydrogen"]],
  };

  it("shows only featured models, the first available alternative, and uncurated accounts", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [
        model("openai-codex/gpt-6.3-astra"),
        model("openai-codex/gpt-6.2-astra"),
        model("openai-codex/gpt-6.1-sol[1m]"),
        model("openai-codex/gpt-6-sol"),
        model("antigravity-cli/claude-opus-5-5"),
        model("antigravity-cli/gemini-4-hydrogen"),
        model("antigravity-cli/gemini-4-argon"),
        model("openrouter/qwen/qwen4-max"),
        model("openai-codex/my-finetune", { isCustom: true }),
      ],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual([
      "openai-codex/gpt-6.2-astra",
      "openai-codex/gpt-6-sol",
      "antigravity-cli/gemini-4-argon",
    ]);
  });

  it("swaps to the successor once the agent offers it", () => {
    const withHelium = markDefaultHiddenModels(
      "scient",
      [model("antigravity-cli/gemini-helium"), model("antigravity-cli/gemini-4-hydrogen")],
      featured,
    );
    expect(hiddenSlugs(withHelium)).toEqual(["antigravity-cli/gemini-4-hydrogen"]);
  });

  it("never empties an account whose featured models were all renamed", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [model("openai-codex/gpt-7-sol"), model("openai-codex/gpt-7-luna")],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual([]);
  });

  it("matches a featured model through an alias on the same account", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [model("openai-codex/astra-latest", { aliases: ["openai-codex/gpt-6.3-astra"] })],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual([]);
  });

  it("keeps the direct Antigravity list and leaves other drivers alone", () => {
    expect(
      hiddenSlugs(
        markDefaultHiddenModels(
          "antigravity",
          [model("gemini-3.8-flash"), model("gemini-helium")],
          featured,
        ),
      ),
    ).toEqual(["gemini-3.8-flash"]);
    const codexModels = [model("gpt-6-sol")];
    expect(markDefaultHiddenModels("codex", codexModels, featured)).toBe(codexModels);
  });
});

describe("hidden models the picker applies", () => {
  it("uses the bundled defaults when an older server publishes none", () => {
    expect(
      resolveHiddenModels(
        "scient",
        [model("anthropic/claude-opus-4-8"), model("anthropic/claude-opus-5-5")],
        undefined,
      ),
    ).toEqual(["anthropic/claude-opus-4-8"]);
  });

  it("reads a record saved before change-only storage as complete", () => {
    const saved = { hiddenModels: ["anthropic/claude-sonnet-5-5"], modelOrder: [] };
    expect(
      resolveHiddenModels(
        "scient",
        [{ ...model("anthropic/claude-opus-4-8"), hiddenByDefault: true }],
        saved,
      ),
    ).toBe(saved.hiddenModels);
  });
});

describe("automatic selection with curated defaults", () => {
  it("picks a model the picker shows by default when one is usable", () => {
    expect(
      resolveAutomaticModel(ProviderDriverKind.make("scient"), [
        { slug: "xai-oauth/grok-4.6", name: "Grok 4.6", hiddenByDefault: true, isDefault: true },
        { slug: "xai-oauth/grok-4.7", name: "Grok 4.7", hiddenByDefault: false },
      ]),
    ).toBe("xai-oauth/grok-4.7");
    expect(
      resolveAutomaticModel(ProviderDriverKind.make("scient"), [
        { slug: "antigravity-cli/gemini-4-hydrogen", name: "Hydrogen" },
        { slug: "antigravity-cli/gemini-helium", name: "Helium" },
      ]),
    ).toBe("antigravity-cli/gemini-helium");
    expect(
      resolveAutomaticModel(ProviderDriverKind.make("codex"), [
        { slug: "gpt-old", name: "Old", hiddenByDefault: true, isDefault: true },
      ]),
    ).toBe("gpt-old");
  });
});
