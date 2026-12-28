import { ComputeLanguageId } from "@t3tools/contracts/scient-compute";
import {
  DEFAULT_RECORDING_DEFAULTS,
  DEFAULT_SERVER_SETTINGS,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageAccountingSourceId } from "@t3tools/contracts/usageAccountingSourceId";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  createModelSelection,
  migrateLegacyModelPreferences,
  resolveHiddenModels,
} from "./model.ts";
import { applyServerSettingsPatch, isModelSelectionProviderEnabled } from "./serverSettings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);

describe("serverSettings helpers", () => {
  it("clears the previous recording model when selecting Transcribe or Automatic", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const transcribe = { kind: "chatgpt" as const, instanceId };
    const previous = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      recordingDefaults: {
        ...DEFAULT_RECORDING_DEFAULTS,
        language: "he",
        skipWords: true,
        models: { he: "old-local" },
        engines: { auto: { ...transcribe, model: "gpt-6.3-astra" }, he: transcribe },
      },
    });
    const next = { ...DEFAULT_RECORDING_DEFAULTS, engines: { auto: transcribe } };
    const changed = applyServerSettingsPatch(previous, { recordingDefaults: next });
    expect(changed.recordingDefaults).toEqual(next);
    const automatic = { ...DEFAULT_RECORDING_DEFAULTS, engines: {} };
    expect(
      applyServerSettingsPatch(changed, { recordingDefaults: automatic }).recordingDefaults,
    ).toEqual(automatic);
    expect(applyServerSettingsPatch(previous, {}).recordingDefaults).toEqual(
      previous.recordingDefaults,
    );
  });

  // regression: 89974f96b6 fix(alignment): preserve Scient provider and lifecycle behavior
  it.each([
    ["codex", true],
    ["droid", false],
  ] as const)("keeps fresh and configured %s selection eligibility consistent", (kind, enabled) => {
    const driver = ProviderDriverKind.make(kind);
    const instanceId = ProviderInstanceId.make(kind);
    const selection = createModelSelection(instanceId, "fixture-model");
    expect(isModelSelectionProviderEnabled(DEFAULT_SERVER_SETTINGS, selection)).toBe(enabled);
    const configured = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { [instanceId]: { driver, config: {} } },
    };
    expect(isModelSelectionProviderEnabled(configured, selection)).toBe(enabled);
    for (const explicitEnabled of [true, false]) {
      expect(
        isModelSelectionProviderEnabled(
          {
            ...configured,
            providerInstances: { [instanceId]: { driver, enabled: explicitEnabled, config: {} } },
          },
          selection,
        ),
      ).toBe(explicitEnabled);
    }
    const namedId = ProviderInstanceId.make(`${kind}_work`);
    const namedSelection = createModelSelection(namedId, "fixture-model");
    expect(isModelSelectionProviderEnabled(DEFAULT_SERVER_SETTINGS, namedSelection)).toBe(false);
    expect(
      isModelSelectionProviderEnabled(
        {
          ...configured,
          providerInstances: { [namedId]: { driver, config: {} } },
        },
        namedSelection,
      ),
    ).toBe(enabled);
  });

  it("keeps a language's other choices across narrow updates", () => {
    const python = ComputeLanguageId.make("python");
    const chosen = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      scientificComputing: {
        languages: {
          [python]: { executable: "/usr/bin/python3", selections: { host: "/usr/bin/python3" } },
        },
      },
    });
    expect(
      applyServerSettingsPatch(chosen, {
        scientificComputing: { languages: { [python]: { executable: "" } } },
      }).scientificComputing.languages[python],
    ).toEqual({ executable: "", selections: { host: "/usr/bin/python3" } });
  });

  it("upserts and removes usageAccountingSources per entry without clobbering", () => {
    const first = UsageAccountingSourceId.make("openrouter-a");
    const second = UsageAccountingSourceId.make("openrouter-b");
    const source = (label: string) => ({
      kind: "openrouter" as const,
      label,
      managementKey: "secret",
      enabled: true,
    });
    const current = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      usageAccountingSources: { [first]: source("First") },
    });
    const added = applyServerSettingsPatch(current, {
      usageAccountingSources: { [second]: source("Second") },
    });
    expect(Object.keys(added.usageAccountingSources)).toEqual([first, second]);
    const removed = applyServerSettingsPatch(added, {
      usageAccountingSources: { [first]: null },
    });
    expect(Object.keys(removed.usageAccountingSources)).toEqual([second]);
  });
});

describe("change-only model preferences for curated drivers", () => {
  const provider = ProviderInstanceId.make("scient_personal");
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [provider]: { driver: ProviderDriverKind.make("scient") } },
  };
  const model = (slug: string, hiddenByDefault: boolean) => ({
    slug,
    isCustom: false,
    hiddenByDefault,
  });

  it("stores only the person's switches, so a later curated default still reaches them", () => {
    const hidden = applyServerSettingsPatch(settings, {
      setModelsHidden: [{ provider, model: "anthropic/claude-sonnet-5-5", hidden: true }],
    });
    const shown = applyServerSettingsPatch(hidden, {
      setModelsHidden: [{ provider, model: "openai-codex/gpt-6.2-astra", hidden: false }],
    });
    expect(shown.providerModelPreferences?.[provider]).toEqual({
      hiddenModels: ["anthropic/claude-sonnet-5-5"],
      modelOrder: [],
      shownModels: ["openai-codex/gpt-6.2-astra"],
    });
    // The catalog later hides two more models by default; only the one not turned on hides.
    const catalog = [
      model("anthropic/claude-sonnet-5-5", false),
      model("openai-codex/gpt-6.2-astra", true),
      model("openai-codex/gpt-6-astra", true),
      model("anthropic/claude-opus-5-5", false),
    ];
    expect(
      resolveHiddenModels("scient", catalog, shown.providerModelPreferences?.[provider]),
    ).toEqual(["anthropic/claude-sonnet-5-5", "openai-codex/gpt-6-astra"]);
  });

  it("turns a default-hidden model back on after the person hid it again", () => {
    const slug = "openai-codex/gpt-6.2-astra";
    const toggled = [false, true, false].reduce(
      (current, hidden) =>
        applyServerSettingsPatch(current, { setModelsHidden: [{ provider, model: slug, hidden }] }),
      settings,
    );
    const record = toggled.providerModelPreferences?.[provider];
    expect(record).toEqual({ hiddenModels: [], modelOrder: [], shownModels: [slug] });
    expect(resolveHiddenModels("scient", [model(slug, true)], record)).toEqual([]);
  });

  it("ignores the complete list an older client sends for an absent record", () => {
    const changed = applyServerSettingsPatch(settings, {
      setModelsHidden: [
        {
          provider,
          model: "anthropic/claude-sonnet-5-5",
          hidden: true,
          initialPreferences: { hiddenModels: ["openai-codex/gpt-6-sol"], modelOrder: ["x"] },
        },
      ],
    });
    expect(changed.providerModelPreferences?.[provider]).toEqual({
      hiddenModels: ["anthropic/claude-sonnet-5-5"],
      modelOrder: [],
      shownModels: [],
    });
  });

  it("stores switches change-only when the same write adds the provider", () => {
    const team = ProviderInstanceId.make("scient_team");
    const switches = [
      { provider: team, model: "openai-codex/gpt-6.1-terra", hidden: true },
      { provider: team, model: "openai-codex/gpt-6.2-astra", hidden: false },
    ];
    const expected = {
      hiddenModels: ["openai-codex/gpt-6.1-terra"],
      modelOrder: [],
      shownModels: ["openai-codex/gpt-6.2-astra"],
    };
    // One settings patch that adds the provider.
    const patched = applyServerSettingsPatch(settings, {
      providerInstances: {
        ...settings.providerInstances,
        [team]: { driver: ProviderDriverKind.make("scient") },
      },
      setModelsHidden: switches,
    });
    expect(patched.providerModelPreferences?.[team]).toEqual(expected);
    // Survives the next load's migration.
    expect(migrateLegacyModelPreferences(patched).providerModelPreferences?.[team]).toEqual(
      expected,
    );
    // A provider change applied after the patch names the drivers the write leaves.
    const afterWrite = {
      ...settings.providerInstances,
      [team]: { driver: ProviderDriverKind.make("scient") },
    };
    expect(
      applyServerSettingsPatch(settings, { setModelsHidden: switches }, afterWrite)
        .providerModelPreferences?.[team],
    ).toEqual(expected);
    // The id once belonged to a Codex instance whose record remains: it converts, then switches.
    const reused = {
      ...settings,
      providerModelPreferences: {
        [team]: { hiddenModels: ["gpt-6-luna"], modelOrder: ["gpt-6.1-sol"] },
      },
    };
    const switched = applyServerSettingsPatch(reused, { setModelsHidden: switches }, afterWrite);
    expect(switched.providerModelPreferences?.[team]).toEqual({
      ...expected,
      hiddenModels: ["gpt-6-luna", ...expected.hiddenModels],
      modelOrder: ["gpt-6.1-sol"],
    });
    expect(migrateLegacyModelPreferences({ ...switched, providerInstances: afterWrite })).toEqual({
      ...switched,
      providerInstances: afterWrite,
    });
    // An imported complete list converts first, then the same write's switches apply.
    const imported = applyServerSettingsPatch(
      settings,
      {
        migrateModelPreferences: {
          providerModelPreferences: {
            [team]: { hiddenModels: ["openai-codex/gpt-6-sol", "x/y"], modelOrder: [] },
          },
        },
        setModelsHidden: switches,
      },
      afterWrite,
    );
    expect(imported.providerModelPreferences?.[team]).toEqual({
      ...expected,
      hiddenModels: ["x/y", ...expected.hiddenModels],
    });
  });

  it("converts an older client's imported complete list before applying a change", () => {
    const imported = applyServerSettingsPatch(settings, {
      migrateModelPreferences: {
        providerModelPreferences: {
          [provider]: {
            hiddenModels: ["openai-codex/gpt-6-sol", "openrouter/x-ai/grok-4.7"],
            modelOrder: ["openai-codex/gpt-6-sol", "openai-codex/gpt-5.6-sol"],
          },
        },
      },
      setModelsHidden: [{ provider, model: "anthropic/claude-haiku-5-5", hidden: true }],
    });
    expect(imported.providerModelPreferences?.[provider]).toEqual({
      hiddenModels: ["openrouter/x-ai/grok-4.7", "anthropic/claude-haiku-5-5"],
      modelOrder: ["openai-codex/gpt-6-sol", "openai-codex/gpt-5.6-sol"],
      shownModels: [],
    });
  });
});

describe("one-time migration of complete hidden lists", () => {
  const scient = ProviderInstanceId.make("scient");
  const antigravity = ProviderInstanceId.make("antigravity");
  const muse = ProviderInstanceId.make("muse");
  const codex = ProviderInstanceId.make("codex");

  it("keeps what the person chose and drops what may have been a default", () => {
    const scientOrder = ["anthropic/claude-opus-5-5", "openai-codex/gpt-6-sol"];
    const codexRecord = { hiddenModels: ["gpt-6-luna"], modelOrder: [] };
    const legacy: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerModelPreferences: {
        [scient]: {
          hiddenModels: [
            // Hidden by the 2026-11 default list.
            "openai-codex/gpt-5.6-sol",
            // Hidden by the October allowlist, never the person's own choice.
            "anthropic/claude-haiku-5-5",
            // Shown in every era, so hiding it was the person's choice.
            "anthropic/claude-opus-5-5",
            // Released after the allowlist: only the person could have hidden it.
            "openai-codex/gpt-6.3-astra",
            // Never curated: the person's choice.
            "openrouter/qwen/qwen4-max",
          ],
          modelOrder: scientOrder,
        },
        [antigravity]: { hiddenModels: ["gemini-3.1-pro", "custom-hide"], modelOrder: [] },
        [muse]: { hiddenModels: ["muse-spark-1.1"], modelOrder: [] },
        [codex]: codexRecord,
      },
    };
    const migrated = migrateLegacyModelPreferences(legacy);
    expect(migrated.providerModelPreferences?.[scient]).toEqual({
      hiddenModels: [
        "anthropic/claude-opus-5-5",
        "openai-codex/gpt-6.3-astra",
        "openrouter/qwen/qwen4-max",
      ],
      modelOrder: scientOrder,
      // Visible defaults such as GPT-6 Sol can't be told apart from models that appeared after
      // the list froze, so the new defaults apply.
      shownModels: [],
    });
    // Antigravity's defaults changed too; Muse's did not, so it keeps what the person saw.
    expect(migrated.providerModelPreferences?.[antigravity]).toEqual({
      hiddenModels: ["custom-hide"],
      modelOrder: [],
      shownModels: [],
    });
    const museRecord = migrated.providerModelPreferences?.[muse];
    expect(museRecord?.hiddenModels).toEqual([]);
    expect(museRecord?.shownModels).not.toContain("muse-spark-1.1");
    expect(museRecord?.shownModels).toContain("muse-spark-1.2");
    expect(migrated.providerModelPreferences?.[codex]).toBe(codexRecord);
    expect(migrateLegacyModelPreferences(migrated)).toBe(migrated);
  });
});

it("preserves legacy speech spellings and never reapplies an acknowledged import", () => {
  const before = decodeServerSettings({
    transcriptionWords: [
      { term: "c#", preferred: "C#", variants: ["see sharp"], language: "und", source: "user" },
      { term: "C#", language: "he", source: "user" },
    ],
  });
  const id = "a".repeat(64);
  const patch = decodeServerSettingsPatch({
    migrateLegacySpeechWords: {
      id,
      words: [
        { term: "C#", aliases: ["C sharp"] },
        { term: "שלום", aliases: ["שלם"] },
        { term: "<T>", aliases: ["{T}"] },
      ],
    },
  });
  const after = decodeServerSettings(encodeServerSettings(applyServerSettingsPatch(before, patch)));
  expect(after.transcriptionWords).toEqual([
    {
      term: "c#",
      preferred: "C#",
      variants: ["see sharp", "C sharp"],
      language: "und",
      source: "user",
    },
    { term: "C#", language: "he", source: "user" },
    { term: "שלום", preferred: "שלום", variants: ["שלם"], language: "und", source: "user" },
    { term: "<T>", preferred: "<T>", variants: ["{T}"], language: "und", source: "user" },
  ]);
  expect(after.legacySpeechWordsReceipts).toEqual([id]);
  const edited = { ...after, transcriptionWords: [] };
  expect(applyServerSettingsPatch(edited, patch).transcriptionWords).toEqual([]);
});
