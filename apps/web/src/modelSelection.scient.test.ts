import { chooseSeparateModel } from "@t3tools/client-runtime/provider-instance-settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DROID_DEFAULT_MODEL,
  OMP_DEFAULT_TEXT_GENERATION_MODEL,
  PI_DEFAULT_TEXT_GENERATION_MODEL,
  SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
} from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import {
  applyAutomaticModelDefaults,
  createModelSelection,
  markDefaultHiddenModels,
} from "@t3tools/shared/model";
import {
  deriveProviderInstanceEntries,
  getDefaultProviderInstanceModel,
} from "./providerInstances";
import {
  generationModelCandidates,
  getAppModelOptionsForInstance,
  getCustomModelOptionsByInstance,
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelection,
  resolveAppModelSelectionForInstance,
  resolveAppModelSelectionState,
  resolveEffectiveDefaultModelSelection,
} from "./modelSelection";

function dedicatedModelSeed(
  catalogs: Parameters<typeof generationModelCandidates>[0],
  preferred: ModelSelection,
  usable: (selection: ModelSelection) => boolean,
) {
  return chooseSeparateModel({
    candidates: [preferred, ...generationModelCandidates(catalogs)],
    shownTarget: "shown",
    targetsLacking: (selection) => (usable(selection) ? [] : ["shown"]),
  });
}

function provider(input: {
  provider?: ProviderDriverKind;
  instanceId: string;
  models?: ReadonlyArray<string>;
  supportsTextGeneration?: boolean;
}): ServerProvider {
  const driver =
    input.provider ??
    (input.instanceId.startsWith("claude_")
      ? ProviderDriverKind.make("claudeAgent")
      : ProviderDriverKind.make("codex"));
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver,
    ...(input.supportsTextGeneration === undefined
      ? {}
      : { supportsTextGeneration: input.supportsTextGeneration }),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: (input.models ?? []).map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

describe("saved choices under curated defaults", () => {
  const curated = (hidden: ReadonlyArray<string>): ServerProvider => {
    const base = provider({
      provider: ProviderDriverKind.make("scient"),
      instanceId: "scient",
      models: ["openai-codex/gpt-6.1-sol", "openai-codex/gpt-6.2-astra"],
    });
    return {
      ...base,
      models: base.models.map((model) => ({
        ...model,
        hiddenByDefault: hidden.includes(model.slug),
      })),
    };
  };
  const astra = createModelSelection(
    ProviderInstanceId.make("scient"),
    "openai-codex/gpt-6.2-astra",
  );

  it("keeps a saved default that only the curated list now hides", () => {
    const providers = [curated(["openai-codex/gpt-6.2-astra"])];
    expect(
      resolveEffectiveDefaultModelSelection(DEFAULT_UNIFIED_SETTINGS, providers, astra).model,
    ).toBe("openai-codex/gpt-6.2-astra");
    // A model the person hid is replaced, as before.
    const hidden: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerModelPreferences: {
        [astra.instanceId]: {
          hiddenModels: ["openai-codex/gpt-6.2-astra"],
          modelOrder: [],
          shownModels: [],
        },
      },
    };
    expect(resolveEffectiveDefaultModelSelection(hidden, providers, astra).model).toBe(
      "openai-codex/gpt-6.1-sol",
    );
  });

  it("keeps a saved text-generation model and lists it where it is chosen", () => {
    const providers = [curated(["openai-codex/gpt-6.2-astra"])];
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: astra,
    };
    expect(resolveAppModelSelectionState(settings, providers).model).toBe(
      "openai-codex/gpt-6.2-astra",
    );
    const listed = (byInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ slug: string }>>) =>
      byInstance.get(astra.instanceId)?.map((option) => option.slug);
    expect(
      listed(
        getTextGenerationModelOptionsByInstance(settings, providers, astra.instanceId, astra.model),
      ),
    ).toContain("openai-codex/gpt-6.2-astra");
    expect(
      listed(getCustomModelOptionsByInstance(settings, providers, astra.instanceId, astra.model)),
    ).toContain("openai-codex/gpt-6.2-astra");
    // Without a saved choice, the curated default still hides it.
    expect(listed(getCustomModelOptionsByInstance(settings, providers))).toEqual([
      "openai-codex/gpt-6.1-sol",
    ]);
  });

  it("falls back to a text-generation model only curated defaults hide before one the person hid", () => {
    const antigravity: ServerProvider = {
      ...provider({ provider: ProviderDriverKind.make("antigravity"), instanceId: "antigravity" }),
      models: [
        { slug: "gemini-4-neon", name: "Neon", isCustom: false, capabilities: {} },
        {
          slug: "gemini-4-argon",
          name: "Argon",
          isCustom: false,
          capabilities: {},
          hiddenByDefault: true,
        },
      ],
    };
    const hiding = (hiddenModels: string[]): UnifiedSettings => ({
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: createModelSelection(antigravity.instanceId, "gemini-4-neon"),
      providerModelPreferences: {
        [antigravity.instanceId]: { hiddenModels, modelOrder: [], shownModels: [] },
      },
    });
    // Neon is hidden by the person; Argon only by default, so it remains the fallback.
    expect(resolveAppModelSelectionState(hiding(["gemini-4-neon"]), [antigravity]).model).toBe(
      "gemini-4-argon",
    );
    // With both hidden by the person, the catalog's first model, as before curation.
    expect(
      resolveAppModelSelectionState(hiding(["gemini-4-neon", "gemini-4-argon"]), [antigravity])
        .model,
    ).toBe("gemini-4-neon");
  });

  // The server's automatic text generation expects these same picks (TextGeneration.scient.test.ts).
  const astra62 = "openai-codex/gpt-6.2-astra";
  const astra63 = "openai-codex/gpt-6.3-astra";
  const luna = "openai-codex/gpt-6-luna";
  it.each([
    { driver: "scient", slugs: [astra62, "xai-oauth/grok-4.7", astra63], expected: astra63 },
    {
      driver: "scient",
      slugs: [astra62, astra63, luna],
      record: { hiddenModels: [astra63], modelOrder: [], shownModels: [] },
      expected: luna,
    },
    {
      driver: "scient",
      slugs: [astra62, astra63, luna],
      record: { hiddenModels: [astra63], modelOrder: [], shownModels: [astra62] },
      expected: astra62,
    },
    {
      driver: "scient",
      slugs: [astra62, astra63, luna],
      record: { hiddenModels: [astra63], modelOrder: [], shownModels: [] },
      favorites: [astra62],
      expected: astra62,
    },
    {
      driver: "scient",
      slugs: [astra63, luna],
      record: { hiddenModels: [], modelOrder: [luna, astra63], shownModels: [] },
      expected: astra63,
    },
    { driver: "omp", slugs: ["local/keyless", "openai/unknown-price"], expected: "local/keyless" },
    {
      driver: "omp",
      slugs: [astra62, astra63, "openai/unknown-price", "local/keyless"],
      record: {
        hiddenModels: [astra63],
        modelOrder: ["local/keyless", "openai/unknown-price"],
        shownModels: [],
      },
      expected: "local/keyless",
    },
  ])("picks $expected as the automatic $driver text-generation model", (testCase) => {
    const base = provider({
      provider: ProviderDriverKind.make(testCase.driver),
      instanceId: testCase.driver,
      models: testCase.slugs,
    });
    const published: ServerProvider = {
      ...base,
      models: applyAutomaticModelDefaults(
        base.driver,
        markDefaultHiddenModels(base.driver, base.models, {
          accounts: { "openai-codex": [["gpt-6.3-astra", "gpt-6.2-astra"], "gpt-6-luna"] },
          drivers: {},
        }),
      ),
    };
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        base.instanceId,
        testCase.driver === "omp"
          ? OMP_DEFAULT_TEXT_GENERATION_MODEL
          : SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
      ),
      ...(testCase.record
        ? { providerModelPreferences: { [base.instanceId]: testCase.record } }
        : {}),
      favorites: (testCase.favorites ?? []).map((model) => ({ provider: base.instanceId, model })),
    };
    expect(resolveAppModelSelectionState(settings, [published]).model).toBe(testCase.expected);
  });

  it("seeds a dedicated model from another provider when the default shows no model", () => {
    const scient: ServerProvider = {
      ...provider({
        provider: ProviderDriverKind.make("scient"),
        instanceId: "scient",
        models: [astra63, astra62],
      }),
    };
    const published: ServerProvider = {
      ...scient,
      models: scient.models.map((model) => ({ ...model, hiddenByDefault: model.slug === astra62 })),
    };
    const muse = provider({
      provider: ProviderDriverKind.make("muse"),
      instanceId: "muse",
      models: ["muse-wonder-full-1.0", "muse-wonder-1.0"],
    });
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        scient.instanceId,
        SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
      ),
      providerModelPreferences: {
        [scient.instanceId]: { hiddenModels: [astra63], modelOrder: [], shownModels: [] },
      },
    };
    const providers = [published, muse];
    const defaultSelection = resolveAppModelSelectionState(settings, providers);
    expect(defaultSelection.model).toBe("");
    const catalogs = [{ settings, providers }];
    expect(dedicatedModelSeed(catalogs, defaultSelection, () => true)).toMatchObject({
      instanceId: muse.instanceId,
      model: "muse-wonder-full-1.0",
    });
    // Another environment lacks the provider's default; a model every one offers is the seed.
    expect(
      dedicatedModelSeed(
        catalogs,
        defaultSelection,
        (candidate) => candidate.model === "muse-wonder-1.0",
      ),
    ).toMatchObject({ instanceId: muse.instanceId, model: "muse-wonder-1.0" });
    // A usable default is the seed, as before; one another environment lacks gives way.
    const wonder = createModelSelection(muse.instanceId, "muse-wonder-1.0");
    const full = createModelSelection(muse.instanceId, "muse-wonder-full-1.0");
    const everywhere = (candidate: { model: string }) => candidate.model === "muse-wonder-1.0";
    expect(dedicatedModelSeed(catalogs, wonder, everywhere)).toBe(wonder);
    expect(dedicatedModelSeed(catalogs, full, everywhere)).toMatchObject(wonder);
  });

  it("seeds a dedicated model from another environment's catalog when the shown one lacks it", () => {
    // The shown environment offers Astra 6.3, so curation hides 6.2 there; the other lacks 6.3.
    const shown: ServerProvider = {
      ...provider({
        provider: ProviderDriverKind.make("scient"),
        instanceId: "scient",
        models: [astra62, astra63],
      }),
    };
    const shownPublished: ServerProvider = {
      ...shown,
      models: shown.models.map((model) => ({ ...model, hiddenByDefault: model.slug === astra62 })),
    };
    const other = provider({
      provider: ProviderDriverKind.make("scient"),
      instanceId: "scient",
      models: [astra62],
    });
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: createModelSelection(
        shown.instanceId,
        SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
      ),
    };
    const inBoth = (candidate: { model: string }) => candidate.model === astra62;
    const defaultSelection = resolveAppModelSelectionState(settings, [shownPublished]);
    expect(defaultSelection.model).toBe(astra63);
    for (const catalogs of [
      [
        { settings, providers: [shownPublished] },
        { settings, providers: [other] },
      ],
      [
        { settings, providers: [other] },
        { settings, providers: [shownPublished] },
      ],
    ]) {
      expect(dedicatedModelSeed(catalogs, defaultSelection, inBoth)).toMatchObject({
        instanceId: shown.instanceId,
        model: astra62,
      });
    }
    // Each environment's own visibility applies to its catalog: the other one stars 6.2.
    const starred: UnifiedSettings = {
      ...settings,
      favorites: [{ provider: shown.instanceId, model: astra62 }],
      providerModelPreferences: {
        [shown.instanceId]: { hiddenModels: [astra63], modelOrder: [], shownModels: [] },
      },
    };
    expect(
      dedicatedModelSeed(
        [
          { settings, providers: [shownPublished] },
          { settings: starred, providers: [shownPublished] },
        ],
        defaultSelection,
        inBoth,
      ),
    ).toMatchObject({ instanceId: shown.instanceId, model: astra62 });
  });

  it("keeps a picked model hidden only by a curated default, not one the person hid", () => {
    const providers = [curated(["openai-codex/gpt-6.2-astra"])];
    expect(
      resolveAppModelSelectionForInstance(
        astra.instanceId,
        DEFAULT_UNIFIED_SETTINGS,
        providers,
        astra.model,
        { preserveCuratedSelection: true },
      ),
    ).toBe("openai-codex/gpt-6.2-astra");
    expect(
      resolveAppModelSelectionForInstance(
        astra.instanceId,
        {
          ...DEFAULT_UNIFIED_SETTINGS,
          providerModelPreferences: {
            [astra.instanceId]: {
              hiddenModels: ["openai-codex/gpt-6.2-astra"],
              modelOrder: [],
              shownModels: [],
            },
          },
        },
        providers,
        astra.model,
        { preserveCuratedSelection: true },
      ),
    ).toBe("openai-codex/gpt-6.1-sol");
  });
});

// Native agents (Pi, OMP, Scient) share one selection branch; Scient also formats its slugs.
describe("native agent model selection", () => {
  it.each(["pi", "scient"])(
    "applies curated %s defaults without replacing saved visibility",
    (kind) => {
      const native = provider({
        provider: ProviderDriverKind.make(kind),
        instanceId: kind,
        models: [
          "google-antigravity/claude-opus-4-5",
          "google-antigravity/claude-opus-4-6",
          "google-antigravity/gemini-3.8-flash",
          "google-antigravity/gemini-3.1-pro",
          "anthropic/claude-haiku-4-5",
          "anthropic/claude-sonnet-5-5",
          "openai-codex/gpt-6-sol",
          "openai-codex/gpt-6.1-sol",
        ],
      });
      const entry = deriveProviderInstanceEntries([native])[0]!;
      const selected = getAppModelOptionsForInstance(
        DEFAULT_UNIFIED_SETTINGS,
        entry,
        "anthropic/claude-haiku-4-5",
      );
      expect(selected.map((model) => model.slug)).toEqual([
        "anthropic/claude-sonnet-5-5",
        "openai-codex/gpt-6.1-sol",
      ]);
      expect(
        resolveAppModelSelectionForInstance(
          entry.instanceId,
          DEFAULT_UNIFIED_SETTINGS,
          [native],
          "anthropic/claude-haiku-4-5",
        ),
      ).toBe("anthropic/claude-sonnet-5-5");
      expect(
        resolveAppModelSelection(
          native.driver,
          DEFAULT_UNIFIED_SETTINGS,
          [native],
          "anthropic/claude-haiku-4-5",
        ),
      ).toBe("anthropic/claude-sonnet-5-5");
      expect(
        resolveAppModelSelection(
          native.driver,
          DEFAULT_UNIFIED_SETTINGS,
          [{ ...native, models: native.models.slice(0, 1) }],
          null,
        ),
      ).toBe("");
      expect(
        resolveAppModelSelectionState(DEFAULT_UNIFIED_SETTINGS, [
          { ...native, models: native.models.slice(0, 1) },
        ]).model,
      ).toBe("");

      const saved = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerModelPreferences: { [entry.instanceId]: { hiddenModels: [], modelOrder: [] } },
      };
      expect(getAppModelOptionsForInstance(saved, entry).map((model) => model.slug)).toEqual([
        "anthropic/claude-haiku-4-5",
        "anthropic/claude-sonnet-5-5",
        "openai-codex/gpt-6-sol",
        "openai-codex/gpt-6.1-sol",
        "google-antigravity/claude-opus-4-5",
        "google-antigravity/claude-opus-4-6",
        "google-antigravity/gemini-3.8-flash",
        "google-antigravity/gemini-3.1-pro",
      ]);
    },
  );

  // regression: 3766d2d0fd fix(models): leave selection empty when all models are unavailable
  it.each(["pi", "claudeAgent"])(
    "does not invent a default when every %s model is unavailable",
    (kind) => {
      const driver = ProviderDriverKind.make(kind);
      const blocked: ServerProvider = {
        ...provider({ provider: driver, instanceId: kind }),
        models: [
          {
            slug: "native/blocked",
            name: "Blocked",
            isCustom: false,
            unavailableReason: "Account access required.",
            capabilities: null,
          },
        ],
      };
      expect(resolveAppModelSelection(driver, DEFAULT_UNIFIED_SETTINGS, [blocked], null)).toBe("");
    },
  );

  // regression: 8b55e253a2 fix(models): exclude known unavailable models from selection
  it.each(["pi"])(
    "excludes known unavailable %s models even when selected or configured as custom",
    (kind) => {
      const driver = ProviderDriverKind.make(kind);
      const entry: ServerProvider = {
        ...provider({ provider: driver, instanceId: kind }),
        models: [
          {
            slug: "native/blocked",
            name: "Blocked",
            isCustom: false,
            isDefault: true,
            unavailableReason: "Account access required.",
            capabilities: null,
          },
          { slug: "native/unknown", name: "Unverified", isCustom: false, capabilities: null },
        ],
      };
      const settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [entry.instanceId]: { driver, config: { customModels: ["native/blocked"] } },
        },
      };
      const projected = deriveProviderInstanceEntries([entry])[0]!;
      expect(
        getAppModelOptionsForInstance(settings, projected, "native/blocked").map(
          (option) => option.slug,
        ),
      ).toEqual(["native/unknown"]);
      expect(getDefaultProviderInstanceModel([entry], entry.instanceId)).toBe("native/unknown");
      // A saved selection is kept through catalog gaps, but not when Pi reports it unavailable.
      expect(
        resolveAppModelSelectionForInstance(entry.instanceId, settings, [entry], "native/blocked", {
          preserveUnavailableSelection: true,
        }),
      ).toBe("native/unknown");
    },
  );

  it.each(["droid", "pi"] as const)(
    "keeps %s discovered BYOK models selectable, scoped, hideable, and removable",
    (kind) => {
      const driver = ProviderDriverKind.make(kind);
      const nativeSlug = kind === "droid" ? "custom:personal" : "native/model";
      const connectedSlug = kind === "droid" ? "custom:scient-fixture" : "scient_fixture/model";
      const primary = provider({
        provider: driver,
        instanceId: kind,
        models: [nativeSlug, connectedSlug],
      });
      const other = provider({
        provider: driver,
        instanceId: `${kind}_other`,
        models: [nativeSlug],
      });
      const entries = deriveProviderInstanceEntries([primary, other]);
      const settings: UnifiedSettings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [primary.instanceId]: {
            driver,
            config: { customModels: [connectedSlug, "manual-only"] },
          },
        },
      };
      const options = getAppModelOptionsForInstance(settings, entries[0]!);
      expect(options.map((option) => option.slug)).toEqual([
        nativeSlug,
        connectedSlug,
        "manual-only",
      ]);
      expect(options.find((option) => option.slug === connectedSlug)?.isCustom).toBe(false);
      expect(resolveAppModelSelection(driver, settings, [primary, other], connectedSlug)).toBe(
        connectedSlug,
      );
      expect(
        getAppModelOptionsForInstance(settings, entries[1]!).map((option) => option.slug),
      ).toEqual([nativeSlug]);
      const hidden: UnifiedSettings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerModelPreferences: {
          [primary.instanceId]: { hiddenModels: [connectedSlug], modelOrder: [] },
        },
      };
      expect(
        getAppModelOptionsForInstance(hidden, entries[0]!).map((option) => option.slug),
      ).toEqual([nativeSlug]);
      expect(
        resolveAppModelSelectionForInstance(
          primary.instanceId,
          settings,
          [primary, other],
          connectedSlug,
        ),
      ).toBe(connectedSlug);
      const removed = deriveProviderInstanceEntries([
        { ...primary, models: primary.models.slice(0, 1) },
      ])[0]!;
      expect(
        getAppModelOptionsForInstance(DEFAULT_UNIFIED_SETTINGS, removed).map(
          (option) => option.slug,
        ),
      ).toEqual([nativeSlug]);
    },
  );

  it("resolves Droid's default marker to the model Droid reports, not the first listed", () => {
    const instanceId = ProviderInstanceId.make("droid");
    const base = provider({
      provider: ProviderDriverKind.make("droid"),
      instanceId,
      models: ["claude-fable-5.1", "gpt-6-sol"],
    });
    const droid = {
      ...base,
      models: base.models.map((model) =>
        model.slug === "gpt-6-sol" ? { ...model, isDefault: true } : model,
      ),
    };
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      textGenerationModelSelection: { instanceId, model: DROID_DEFAULT_MODEL },
    };

    // Settings shows the model the marker stands for; a new thread starts on it too.
    expect(resolveAppModelSelectionState(settings, [droid]).model).toBe("gpt-6-sol");
    expect(getDefaultProviderInstanceModel([droid], instanceId)).toBe("gpt-6-sol");
  });

  // regression: 234475659b fix(provider): resolve automatic Pi and OMP metadata models
  it.each([
    ["pi", PI_DEFAULT_TEXT_GENERATION_MODEL],
    ["scient", SCIENT_DEFAULT_TEXT_GENERATION_MODEL],
  ] as const)(
    "shows %s's automatic native model without changing stored settings",
    (driver, marker) => {
      const instanceId = ProviderInstanceId.make(`${driver}_work`);
      const base = provider({
        provider: ProviderDriverKind.make(driver),
        instanceId,
        models: ["openai/hosted", "local/team%2Fmodel"],
      });
      const discovered = {
        ...base,
        models: base.models.map((model) =>
          model.slug === "local/team%2Fmodel" ? { ...model, isDefault: true } : model,
        ),
      };
      const storedSelection = createModelSelection(instanceId, marker);
      const settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        textGenerationModelSelection: storedSelection,
      };
      expect(resolveAppModelSelectionState(settings, [discovered]).model).toBe(
        "local/team%2Fmodel",
      );
      expect(settings.textGenerationModelSelection).toBe(storedSelection);
      expect(getDefaultProviderInstanceModel([discovered], instanceId)).toBe("local/team%2Fmodel");
      expect(resolveAppModelSelectionState(settings, [{ ...discovered, models: [] }]).model).toBe(
        "",
      );
    },
  );
});
