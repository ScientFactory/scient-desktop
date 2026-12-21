import { LegacyVoiceLanguagePreference } from "./voice.ts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AuthProvidersManageScope, AuthSettingsWriteScope } from "./auth.ts";
import {
  applyClientSettingsResets,
  CLIENT_SETTINGS_RESET_REVISION,
} from "./scientClientSettingsResets.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import {
  AntigravitySettings,
  ClaudeSettings,
  type ClientSettingsPatch,
  ClientSettingsSchema,
  CodexSettings,
  DEFAULT_CLIENT_SETTINGS,
  DroidSettings,
  isUnconfiguredDefaultInstanceEnabled,
  OmpSettings,
  requiredScopesForServerSettingsPatch,
  resolveProviderInstanceEnabled,
  ScientAgentSettings,
  ServerSettings,
  ServerSettingsPatch,
} from "./settings.ts";

// Scient settings contracts, kept beside upstream's settings.test.ts.
const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeDroidSettings = Schema.decodeUnknownSync(DroidSettings);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);

describe("ClientSettings typography defaults", () => {
  it("returns every saved font size to the defaults once", () => {
    const saved = { ...DEFAULT_CLIENT_SETTINGS, fontSizeInterface: 18, fontSizeCode: 16 };
    expect(applyClientSettingsResets(saved, 2)).toMatchObject({
      fontSizeInterface: 15,
      fontSizePrompt: 16,
      fontSizeCode: 14,
      fontSizeTerminal: 14,
    });
    expect(applyClientSettingsResets(saved, CLIENT_SETTINGS_RESET_REVISION)).toBe(saved);
  });
});

describe("ClientSettings voice language", () => {
  it("stores new languages alongside an automatic fallback for older apps", () => {
    const patch: ClientSettingsPatch = {
      voiceLanguagePreference: "auto",
      voiceExtendedLanguagePreference: "yue",
    };
    const readLegacy = Schema.decodeUnknownSync(
      Schema.Struct({ voiceLanguagePreference: LegacyVoiceLanguagePreference }),
    );
    expect(decodeClientSettings(patch).voiceExtendedLanguagePreference).toBe("yue");
    expect(readLegacy(patch)).toEqual({ voiceLanguagePreference: "auto" });
    expect(
      decodeClientSettings({
        voiceLanguagePreference: "he",
        voiceExtendedLanguagePreference: null,
      }).voiceExtendedLanguagePreference,
    ).toBeNull();
  });
});

describe("ServerSettingsPatch legacy provider compatibility", () => {
  it("decodes the old providers map for server translation but never re-encodes it", () => {
    const patch = decodeServerSettingsPatch({
      providers: { codex: { binaryPath: "/legacy/codex", opaque: { revision: 2 } } },
    });
    expect(patch.providers).toEqual({
      codex: { binaryPath: "/legacy/codex", opaque: { revision: 2 } },
    });
    expect(() => encodeServerSettingsPatch(patch)).toThrow(
      "The legacy providers patch is accepted from older clients only.",
    );
  });

  it("requires provider management scope for legacy provider patches", () => {
    const patch = decodeServerSettingsPatch({ providers: { codex: { enabled: false } } });
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthProvidersManageScope]);

    const mixedPatch = decodeServerSettingsPatch({
      providers: { codex: { enabled: false } },
      responseStreamingMode: "turn",
    });
    expect(requiredScopesForServerSettingsPatch(mixedPatch)).toEqual([
      AuthSettingsWriteScope,
      AuthProvidersManageScope,
    ]);
  });
});

describe("provider enabled defaults", () => {
  it.each([
    ["codex", CodexSettings],
    ["claudeAgent", ClaudeSettings],
    ["antigravity", AntigravitySettings],
    ["droid", DroidSettings],
    ["omp", OmpSettings],
    ["scient", ScientAgentSettings],
  ] as const)("keeps %s eligibility consistent with its config schema", (driver, schema) => {
    const enabled = Schema.decodeSync(schema)({}).enabled;
    expect(resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make(driver) })).toBe(
      enabled,
    );
    expect(isUnconfiguredDefaultInstanceEnabled(ProviderInstanceId.make(driver))).toBe(enabled);
  });
  // regression: 89974f96b6 fix(alignment): preserve Scient provider and lifecycle behavior
  it.each(["droid", "omp", "scient", "antigravity"])(
    "preserves explicit %s enablement and disables",
    (kind) => {
      const driver = ProviderDriverKind.make(kind);
      expect(resolveProviderInstanceEnabled({ driver, enabled: true })).toBe(true);
      expect(resolveProviderInstanceEnabled({ driver, enabled: false })).toBe(false);
      expect(resolveProviderInstanceEnabled({ driver, config: { enabled: true } })).toBe(true);
      expect(
        resolveProviderInstanceEnabled({ driver, enabled: true, config: { enabled: false } }),
      ).toBe(false);
      expect(
        resolveProviderInstanceEnabled({ driver, enabled: false, config: { enabled: true } }),
      ).toBe(false);
      expect(isUnconfiguredDefaultInstanceEnabled(ProviderInstanceId.make(`${kind}_work`))).toBe(
        false,
      );
    },
  );

  it("does not enable an unconfigured plugin instance by default", () => {
    expect(isUnconfiguredDefaultInstanceEnabled(ProviderInstanceId.make("ollama"))).toBe(false);
  });
});

describe("ServerSettings provider instance config", () => {
  it("preserves Scient driver configuration in the aligned instance map", () => {
    const droidId = ProviderInstanceId.make("droid");
    const config = decodeDroidSettings({ cloudSessionSync: false });
    const decoded = decodeServerSettings({
      providerInstances: {
        [droidId]: { driver: ProviderDriverKind.make("droid"), enabled: true, config },
      },
    });
    expect(decoded.providerInstances[droidId]?.config).toEqual(config);
    expect(decodeDroidSettings(decoded.providerInstances[droidId]?.config)).toMatchObject({
      cloudSessionSync: false,
    });
  });

  it("preserves the full instance map in a patch", () => {
    const droidId = ProviderInstanceId.make("droid");
    const config = { binaryPath: "droid", cloudSessionSync: false };
    const patch = decodeServerSettingsPatch({
      providerInstances: {
        [droidId]: { driver: ProviderDriverKind.make("droid"), config },
      },
    });
    expect(patch.providerInstances?.[droidId]?.config).toEqual(config);
  });
});

describe("ServerSettings scientific computing", () => {
  it("round-trips independent language preferences without installation state", () => {
    const settings = decodeServerSettings({
      scientificComputing: {
        schemaVersion: 1,
        languages: {
          python: { executable: " /opt/python/bin/python3 " },
          r: { executable: "" },
        },
      },
    });
    expect(settings.scientificComputing.languages).toEqual({
      python: { executable: "/opt/python/bin/python3" },
      r: { executable: "" },
    });
    expect(encodeServerSettings(settings).scientificComputing).toEqual(
      settings.scientificComputing,
    );
  });

  it("accepts a narrow per-language patch", () => {
    expect(
      decodeServerSettingsPatch({
        scientificComputing: {
          languages: { python: { executable: "" } },
        },
      }).scientificComputing,
    ).toEqual({ languages: { python: { executable: "" } } });
  });
});

describe("ServerSettings agent browser access", () => {
  it("preserves an explicit agent browser access opt-out", () => {
    expect(decodeServerSettings({ enableAgentBrowserAccess: false }).enableAgentBrowserAccess).toBe(
      false,
    );
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };
  it("accepts custom model entries for OMP instances", () => {
    const decodeOmpSettings = Schema.decodeUnknownSync(OmpSettings);
    expect(
      decodeOmpSettings({ customModels: [{ slug: "local", name: "Local", capabilities }] })
        .customModels,
    ).toEqual([{ slug: "local", name: "Local", capabilities }]);
    expect(decodeOmpSettings({}).customModels).toEqual([]);
  });
});

it("defaults expiring resets on, preserves opt-out on reload and requires provider management", () => {
  expect(decodeServerSettings({}).autoUseExpiringResets).toBe(true);
  const patch = decodeServerSettingsPatch({ autoUseExpiringResets: false });
  expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthProvidersManageScope]);
  expect(
    decodeServerSettings(encodeServerSettings(decodeServerSettings(patch))).autoUseExpiringResets,
  ).toBe(false);
});

describe("ClientSettings podcast narration", () => {
  it("keeps saved local and Phonon narrator choices", () => {
    const settings = decodeClientSettings({
      podcastNarrationEngine: "local",
      podcastSpeechModel: "fp32",
    });
    expect(settings.podcastNarrationEngine).toBe("local");
    expect(settings.podcastSpeechModel).toBe("fp32");
    expect(decodeClientSettings({ podcastNarrationEngine: "phonon" }).podcastNarrationEngine).toBe(
      "phonon",
    );
  });
});

describe("ClientSettings sidebar favorites", () => {
  it("starts empty for saved settings from before favorites and keeps the starred threads", () => {
    expect(decodeClientSettings({}).sidebarFavoriteThreads).toEqual([]);
    const starred = [
      { environmentId: "local", threadId: "thread-a" },
      { environmentId: "remote", threadId: "thread-a" },
    ];
    const encoded = encodeClientSettings(decodeClientSettings({ sidebarFavoriteThreads: starred }));
    expect(decodeClientSettings(encoded).sidebarFavoriteThreads).toEqual(starred);
  });
});
