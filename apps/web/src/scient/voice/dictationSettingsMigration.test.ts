import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  type DictationMigrationIo,
  legacyDictationCatalogModel,
  markDictationModelChosen,
  migrateDictationSettings,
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

/** One computer across app starts: its storage, saved settings and speech environment persist. */
function computer(saved: Settings, selectedModel: string | null) {
  const stored = new Map<string, string>();
  const environment = { selected: selectedModel, busy: 0 };
  const select = vi.fn(async (modelId: string) => {
    if (environment.busy > 0) {
      environment.busy -= 1;
      throw new Error("Another model download is running.");
    }
    environment.selected = modelId;
  });
  const io: DictationMigrationIo = {
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
    settings: () => saved,
    setSpeechLanguage: async () => undefined,
    hasGrant: () => stored.has("grant"),
    chooseDestination: () => void stored.set("grant", "chosen"),
    hadLegacySelection: async () => false,
    preferredLanguages: () => ["en"],
    localEnvironmentId: LOCAL,
    primaryEnvironmentId: PRIMARY,
    localModels: { selected: async () => environment.selected, select },
  };
  return { io, environment, select };
}

describe("dictation settings migration across starts", () => {
  it("selects the saved local model on a later start when the environment was busy", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    device.environment.busy = 1;

    await migrateDictationSettings(device.io);
    expect(device.environment.selected).toBe("model-a");
    await migrateDictationSettings(device.io);

    expect(device.environment.selected).toBe("model-b");
  });

  it("never replaces a model the person chose after the migration", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    device.environment.busy = 1;

    await migrateDictationSettings(device.io);
    device.environment.selected = "model-c";
    await migrateDictationSettings(device.io);
    await migrateDictationSettings(device.io);

    expect(device.environment.selected).toBe("model-c");
    expect(device.select).toHaveBeenCalledOnce();
  });

  it("never replaces a model the person picks after the first read of the environment failed", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    const starting = async (): Promise<string | null> => {
      throw new Error("The environment is starting.");
    };
    await migrateDictationSettings({
      ...device.io,
      localModels: { selected: starting, select: device.select },
    });

    device.environment.selected = "model-c";
    markDictationModelChosen(device.io.storage);
    await migrateDictationSettings(device.io);
    await migrateDictationSettings(device.io);

    expect(device.environment.selected).toBe("model-c");
    expect(device.select).not.toHaveBeenCalled();
  });

  it("never selects over a model the person picks while the migration runs", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    const reading = Promise.withResolvers<string | null>();
    const running = migrateDictationSettings({
      ...device.io,
      localModels: { selected: () => reading.promise, select: device.select },
    });

    markDictationModelChosen(device.io.storage);
    reading.resolve("model-a");
    await running;
    await migrateDictationSettings(device.io);

    expect(device.select).not.toHaveBeenCalled();
  });
});

describe("dictation settings migration steps", () => {
  it("copies the language on a later start only while the person left it automatic", async () => {
    let saved = settings({ voiceLanguagePreference: "he" });
    const device = computer(saved, null);
    let busy = true;
    const setSpeechLanguage = vi.fn(async (_language: string): Promise<void> => {
      if (busy) throw new Error("Settings are busy.");
    });
    const io = { ...device.io, settings: () => saved, setSpeechLanguage };
    await migrateDictationSettings(io);
    saved = { ...saved, speechLanguage: "fr" };
    busy = false;
    await migrateDictationSettings(io);

    expect(setSpeechLanguage).toHaveBeenCalledOnce();
  });

  it("stops trying a model that never selects after a few starts", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    device.environment.busy = 100;

    for (let start = 0; start < 8; start += 1) await migrateDictationSettings(device.io);

    expect(device.select).toHaveBeenCalledTimes(5);
  });

  it("waits for this computer's environment without counting the start", async () => {
    const device = computer(
      settings({ voiceDictationEngine: "local", voiceCatalogModelId: "model-b" }),
      "model-a",
    );
    device.environment.busy = 1;
    await migrateDictationSettings(device.io);
    for (let start = 0; start < 6; start += 1)
      await migrateDictationSettings({ ...device.io, localModels: null });
    await migrateDictationSettings(device.io);

    expect(device.environment.selected).toBe("model-b");
  });
});
