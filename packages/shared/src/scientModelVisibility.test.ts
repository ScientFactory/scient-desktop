import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveAutomaticModel } from "./model.ts";
import {
  markDefaultHiddenModels,
  resolveHiddenModels,
  type FeaturedModels,
} from "./scientModelVisibility.ts";

const model = (
  slug: string,
  extra: { isCustom?: boolean; aliases?: string[]; unavailableReason?: string } = {},
) => ({ slug, isCustom: false, ...extra });
const hiddenSlugs = (models: ReadonlyArray<{ slug: string; hiddenByDefault?: boolean }>) =>
  models.filter((entry) => entry.hiddenByDefault === true).map((entry) => entry.slug);

describe("curated agent defaults", () => {
  const featured: FeaturedModels = {
    accounts: {
      "openai-codex": [["gpt-6.3-astra", "gpt-6.2-astra"], "gpt-6.1-sol"],
      "antigravity-cli": ["claude-opus-5-5", ["gemini-helium", "gemini-4-hydrogen"]],
    },
    drivers: {
      antigravity: ["claude-opus-5-5", ["gemini-helium", "gemini-4-hydrogen"], "gemini-4-neon"],
    },
  };

  it("shows only featured models, the first available alternative, and uncurated accounts", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [
        model("openai-codex/gpt-6.3-astra"),
        model("openai-codex/gpt-6.2-astra"),
        // The agent adapter percent-encodes a bracketed variant.
        model(`openai-codex/${encodeURIComponent("gpt-6.1-sol[1m]")}`),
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

  it("keeps the predecessor when the successor is listed but unavailable", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [
        model("openai-codex/gpt-6.3-astra", { unavailableReason: "Not offered on this plan." }),
        model("openai-codex/gpt-6.2-astra"),
      ],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual(["openai-codex/gpt-6.3-astra"]);
  });

  it("never empties an account whose featured models were all renamed", () => {
    const marked = markDefaultHiddenModels(
      "scient",
      [model("openai-codex/gpt-7-sol"), model("openai-codex/gpt-7-luna")],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual([]);
  });

  it("keeps the bundled lists for an account without a usable featured match", () => {
    const marked = markDefaultHiddenModels(
      "omp",
      [
        // Oh My Pi's Antigravity account has no featured list.
        model("google-antigravity/gemini-3-flash"),
        model("google-antigravity/claude-opus-5-5-high"),
        // A featured list that names none of the account's models.
        model("openai-codex/gpt-7-sol"),
        model("openai-codex/gpt-6-sol"),
      ],
      featured,
    );
    expect(hiddenSlugs(marked)).toEqual([
      "google-antigravity/gemini-3-flash",
      "openai-codex/gpt-6-sol",
    ]);
  });

  it("never hides every usable model of a standalone driver", () => {
    const marked = markDefaultHiddenModels(
      "antigravity",
      [
        model("gemini-4-carbon"),
        model("gemini-3.8-flash"),
        model("gemini-helium", { unavailableReason: "Not offered on this plan." }),
      ],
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

  it("curates standalone Antigravity by family and leaves uncurated drivers alone", () => {
    expect(
      hiddenSlugs(
        markDefaultHiddenModels(
          "antigravity",
          [
            model("claude-opus-5-5"),
            model("gemini-helium"),
            model("gemini-4-hydrogen"),
            model("gemini-4-neon-high"),
            model("gemini-4-argon"),
          ],
          featured,
        ),
      ),
    ).toEqual(["gemini-4-hydrogen", "gemini-4-argon"]);
    expect(
      hiddenSlugs(
        markDefaultHiddenModels(
          "muse",
          [model("muse-spark-1.1"), model("muse-wonder-1.0")],
          featured,
        ),
      ),
    ).toEqual(["muse-spark-1.1"]);
    const codexModels = [model("gpt-6-sol")];
    expect(markDefaultHiddenModels("codex", codexModels, featured)).toBe(codexModels);
  });
});

describe("hidden models the picker applies", () => {
  it("never hides a favorite by default, only when the person hides it", () => {
    const models = [
      { ...model("openai-codex/gpt-6.2-astra"), hiddenByDefault: true },
      { ...model("openai-codex/gpt-6-sol"), hiddenByDefault: true },
    ];
    const favorites = ["openai-codex/gpt-6.2-astra", "openai-codex/gpt-6-sol"];
    expect(resolveHiddenModels("scient", models, undefined, favorites)).toEqual([]);
    expect(
      resolveHiddenModels(
        "scient",
        models,
        { hiddenModels: ["openai-codex/gpt-6-sol"], shownModels: [] },
        favorites,
      ),
    ).toEqual(["openai-codex/gpt-6-sol"]);
  });

  it("keeps a favorite saved under an alias on its model's row", () => {
    const models = [
      { ...model("gemini-4-argon", { aliases: ["antigravity-default"] }), hiddenByDefault: true },
      { ...model("antigravity-default"), hiddenByDefault: true },
      { ...model("gemini-4-neon", { aliases: ["antigravity-default"] }), hiddenByDefault: true },
    ];
    // The first row with the alias is the favorite's row; an exact slug would win over it.
    expect(
      resolveHiddenModels("antigravity", models.slice(0, 1), undefined, ["antigravity-default"]),
    ).toEqual([]);
    expect(resolveHiddenModels("antigravity", models, undefined, ["antigravity-default"])).toEqual([
      "gemini-4-argon",
      "gemini-4-neon",
    ]);
    expect(
      resolveHiddenModels("antigravity", [models[0]!, models[2]!], undefined, [
        "antigravity-default",
      ]),
    ).toEqual(["gemini-4-neon"]);
  });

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
