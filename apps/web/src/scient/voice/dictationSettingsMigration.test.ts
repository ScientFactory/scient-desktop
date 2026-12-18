import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  legacyDictationCatalogModel,
  planDictationSettingsMigration,
} from "./dictationSettingsMigration";

const LOCAL = EnvironmentId.make("environment-local");
const PRIMARY = EnvironmentId.make("environment-primary");
const CLOUD = EnvironmentId.make("environment-cloud");

type Settings = Parameters<typeof planDictationSettingsMigration>[0]["settings"];

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    voiceDictationEngine: "auto",
    voiceCatalogModelId: null,
    voiceCloudSelection: null,
    voiceLanguagePreference: "auto",
    speechLanguage: "auto",
    ...overrides,
  };
}

function plan(
  saved: Settings,
  overrides: Partial<Omit<Parameters<typeof planDictationSettingsMigration>[0], "settings">> = {},
) {
  return planDictationSettingsMigration({
    settings: saved,
    hasGrant: false,
    localEnvironmentId: LOCAL,
    primaryEnvironmentId: PRIMARY,
    legacyModelId: null,
    ...overrides,
  });
}

describe("legacy voice model selection", () => {
  it("maps Hebrew, including a Hebrew device preference with automatic language", () => {
    const model = "vladkens/ivrit-whisper-large-v3-turbo-gguf";
    expect(legacyDictationCatalogModel(true, "he", ["en"])).toBe(model);
    expect(legacyDictationCatalogModel(true, "auto", ["he", "en"])).toBe(model);
  });

  it("maps other languages to multilingual turbo and leaves fresh setup unpinned", () => {
    expect(legacyDictationCatalogModel(true, "fr", ["he"])).toBe(
      "handy-computer/whisper-large-v3-turbo-gguf",
    );
    expect(legacyDictationCatalogModel(false, "he", ["he"])).toBeNull();
  });
});

describe("dictation settings migration", () => {
  it("keeps automatic as the first-use choice and leaves fresh settings alone", () => {
    expect(plan(settings())).toEqual({});
  });

  it("turns dictation off when Scient had it off", () => {
    expect(plan(settings({ voiceDictationEngine: "off", voiceCatalogModelId: "m" }))).toEqual({
      destination: null,
    });
  });

  it("moves ChatGPT to the primary environment", () => {
    expect(plan(settings({ voiceDictationEngine: "chatgpt" }))).toEqual({
      destination: { kind: "chatgpt", environmentId: PRIMARY },
    });
    expect(
      plan(settings({ voiceDictationEngine: "chatgpt" }), { primaryEnvironmentId: null }),
    ).toEqual({});
  });

  it("moves a cloud engine with its environment", () => {
    expect(
      plan(
        settings({
          voiceDictationEngine: "cloud",
          voiceCloudSelection: { environmentId: CLOUD, engineId: "deepgram" },
        }),
      ),
    ).toEqual({ destination: { kind: "engine", environmentId: CLOUD, engineId: "deepgram" } });
    expect(plan(settings({ voiceDictationEngine: "cloud" }))).toEqual({});
  });

  it("moves a local model to this computer's environment", () => {
    expect(
      plan(settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-a" })),
    ).toEqual({
      destination: { kind: "environment", environmentId: LOCAL },
      localModelId: "model-a",
    });
    expect(plan(settings({ voiceDictationEngine: "local" }), { localEnvironmentId: null })).toEqual(
      {},
    );
  });

  it("selects the model from the first built-in setup when none was saved", () => {
    expect(
      plan(settings({ voiceDictationEngine: "local" }), { legacyModelId: "legacy-model" }),
    ).toEqual({
      destination: { kind: "environment", environmentId: LOCAL },
      localModelId: "legacy-model",
    });
  });

  it("keeps a saved model for automatic without choosing for the user", () => {
    expect(plan(settings({ voiceCatalogModelId: "model-a" }))).toEqual({
      localModelId: "model-a",
    });
  });

  it("copies the saved dictation language only when T3's language is automatic", () => {
    expect(plan(settings({ voiceLanguagePreference: "he" }))).toEqual({ speechLanguage: "he" });
    expect(
      plan(settings({ voiceLanguagePreference: "en", voiceExtendedLanguagePreference: "uk" })),
    ).toEqual({ speechLanguage: "uk" });
    expect(plan(settings({ voiceLanguagePreference: "he", speechLanguage: "fr" }))).toEqual({});
  });

  it("keeps a destination chosen since then", () => {
    expect(
      plan(settings({ voiceDictationEngine: "off", voiceLanguagePreference: "he" }), {
        hasGrant: true,
      }),
    ).toEqual({ speechLanguage: "he" });
  });
});
