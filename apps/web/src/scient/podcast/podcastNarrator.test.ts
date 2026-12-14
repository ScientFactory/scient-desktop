import {
  EnvironmentId,
  ProviderInstanceId,
  type CloudDictationChoice,
  type DesktopPodcastNarrator,
  type PodcastLanguage,
  type ProviderConnectionAccount,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";
import {
  podcastGrokInstance,
  podcastNarrationEngineForPlatform,
  podcastNarrationLanguages,
  podcastNarratorIssue,
  podcastSpeechProvider,
  resolvePodcastNarrator,
} from "./podcastNarrator";

const environmentId = EnvironmentId.make("podcast-test");
const phonon = ProviderInstanceId.make("scient");
const selection = { environmentId, provider: "openai", engineId: "speech" } as const;
const cloud = {
  podcastNarrationEngine: "cloud",
  podcastCloudSelection: selection,
} as const;
const connected = {
  id: selection.engineId,
  provider: selection.provider,
  model: "gpt-transcribe",
  origin: "https://api.openai.com",
} satisfies CloudDictationChoice;
const inventory = { choices: [connected], loading: false, failed: false };
const access = { hasProject: true, canNarrateRemotely: true };

describe("podcast narrator availability", () => {
  it("narrates with Phonon by default and never falls back to another narrator", () => {
    expect(resolvePodcastNarrator({}, environmentId, phonon)).toEqual({
      kind: "phonon",
      engineId: phonon,
    });
    expect(
      resolvePodcastNarrator({ podcastNarrationEngine: "auto" }, environmentId, undefined),
    ).toEqual({ kind: "phonon-unavailable" });
  });

  it.each([
    { preference: {}, instance: phonon, english: "phonon" },
    { preference: { podcastNarrationEngine: "auto" }, instance: undefined, english: "kokoro" },
  ] as const)(
    "lets desktop Automatic switch between $english and Hebrew",
    ({ preference, instance, english }) => {
      const installed: DesktopPodcastNarrator[] = [];
      const narratorFor = (language: PodcastLanguage) =>
        resolvePodcastNarrator(preference, environmentId, instance, undefined, {
          installed,
          kokoro: ["q8"],
          phonon: false,
          language,
        });
      expect(narratorFor("en").kind).toBe(english);
      expect(podcastNarrationLanguages(narratorFor)).toEqual(["en", "he"]);
      const hebrew = narratorFor("he");
      expect(hebrew).toEqual({ kind: "desktop", model: "chatterbox", installed: false });
      expect(podcastNarratorIssue(hebrew, "he", inventory, access)).toBe(
        "desktop-model-unavailable",
      );
      installed.push("chatterbox");
      expect(podcastNarratorIssue(narratorFor("he"), "he", inventory, access)).toBeNull();
      expect(narratorFor("en").kind).toBe(english);
    },
  );

  it("keeps language limits for explicit settings and Automatic without desktop models", () => {
    for (const podcastNarrationEngine of ["phonon", "local"] as const) {
      expect(
        podcastNarrationLanguages((language) =>
          resolvePodcastNarrator({ podcastNarrationEngine }, environmentId, phonon, undefined, {
            installed: ["chatterbox"],
            kokoro: ["q8"],
            phonon: false,
            language,
          }),
        ),
      ).toEqual(["en"]);
    }
    expect(
      podcastNarrationLanguages(() => resolvePodcastNarrator({}, environmentId, phonon)),
    ).toEqual(["en"]);
  });

  it.each([
    { podcastNarrationEngine: "local", podcastSpeechModel: "q8" },
    { podcastNarrationEngine: "chatterbox", podcastSpeechModel: "q8" },
    { podcastNarrationEngine: undefined, podcastSpeechModel: "fp32" },
  ] as const)("uses browser Automatic for a saved desktop preference %j", (desktop) => {
    const preference = Object.freeze({
      ...(desktop.podcastNarrationEngine === undefined
        ? {}
        : { podcastNarrationEngine: desktop.podcastNarrationEngine }),
      podcastSpeechModel: desktop.podcastSpeechModel,
      podcastCloudSelection: selection,
    });
    expect(
      podcastNarrationEngineForPlatform(
        desktop.podcastNarrationEngine,
        desktop.podcastSpeechModel,
        false,
      ),
    ).toBe("auto");
    expect(resolvePodcastNarrator(preference, environmentId, phonon, phonon)).toEqual({
      kind: "phonon",
      engineId: phonon,
    });
    expect(resolvePodcastNarrator(preference, environmentId, undefined, phonon)).toEqual({
      kind: "phonon-unavailable",
    });
    expect(
      podcastNarrationEngineForPlatform(
        desktop.podcastNarrationEngine,
        desktop.podcastSpeechModel,
        true,
      ),
    ).toBe(desktop.podcastNarrationEngine ?? "local");
  });

  it("honors legacy FP32 on desktop even when server Phonon is available", () => {
    const local = { installed: [], kokoro: ["fp32"], phonon: true, language: "en" } as const;
    const legacy = { podcastSpeechModel: "fp32" } as const;
    expect(resolvePodcastNarrator(legacy, environmentId, phonon, undefined, local)).toEqual({
      kind: "kokoro",
      model: "fp32",
      installed: true,
    });
    expect(
      resolvePodcastNarrator(legacy, environmentId, phonon, undefined, {
        ...local,
        kokoro: [],
      }),
    ).toEqual({ kind: "kokoro", model: "fp32", installed: false });
    expect(
      resolvePodcastNarrator(
        { ...legacy, podcastNarrationEngine: "auto" },
        environmentId,
        phonon,
        undefined,
        local,
      ).kind,
    ).toBe("phonon");
  });

  it("requires the configured cloud key in the active environment", () => {
    expect(resolvePodcastNarrator(cloud, EnvironmentId.make("other"), phonon)).toEqual({
      kind: "cloud-unselected",
    });
    const narrator = resolvePodcastNarrator(cloud, environmentId, phonon);
    expect(narrator).toEqual({ kind: "cloud", ...selection });
    expect(podcastNarratorIssue(narrator, "en", { ...inventory, loading: true }, access)).toBe(
      "checking-key",
    );
    expect(podcastNarratorIssue(narrator, "en", { ...inventory, failed: true }, access)).toBe(
      "key-check-failed",
    );
    expect(podcastNarratorIssue(narrator, "en", { ...inventory, choices: [] }, access)).toBe(
      "key-disconnected",
    );
    expect(
      podcastNarratorIssue(
        narrator,
        "en",
        {
          ...inventory,
          choices: [{ ...connected, reconnect: true }],
        },
        access,
      ),
    ).toBe("key-disconnected");
    expect(
      podcastNarratorIssue(
        narrator,
        "en",
        {
          ...inventory,
          choices: [{ ...connected, baseUrl: "https://example.com" }],
        },
        access,
      ),
    ).toBe("cloud-unsupported");
    expect(podcastNarratorIssue(narrator, "he", inventory, access)).toBeNull();
  });

  it("preserves an unsupported ChatGPT subscription selection instead of using Phonon", () => {
    const narrator = resolvePodcastNarrator(
      { podcastNarrationEngine: "chatgpt" },
      environmentId,
      phonon,
    );
    expect(podcastNarratorIssue(narrator, "en", inventory, access)).toBe("chatgpt-unsupported");
  });

  it("checks language support and access before using a narrator", () => {
    const automatic = resolvePodcastNarrator({}, environmentId, phonon);
    expect(podcastNarratorIssue(automatic, "fr", inventory, access)).toBe("language");
    const narrator = resolvePodcastNarrator(cloud, environmentId, phonon);
    expect(
      podcastNarratorIssue(narrator, "en", inventory, { ...access, canNarrateRemotely: false }),
    ).toBe("permission");
    expect(
      podcastNarratorIssue(
        { kind: "cloud", ...selection, provider: "xai" },
        "he",
        inventory,
        access,
      ),
    ).toBe("language");
  });

  it("narrates with the Grok sign-in only on a signed-in Scient Agent 0.2.0 or later", () => {
    const account = (id: string, connected: boolean) =>
      ({
        id,
        name: id,
        kind: "account",
        connected,
        canDisconnect: connected,
      }) as ProviderConnectionAccount;
    const agent = (version: string, accounts: ProviderConnectionAccount[]) =>
      ({
        instanceId: phonon,
        driver: "scient",
        enabled: true,
        installed: true,
        version,
        connection: { accounts },
      }) as unknown as ServerProvider;
    expect(podcastGrokInstance([agent("0.2.0", [account("xai-oauth", true)])])).toBe(phonon);
    expect(podcastGrokInstance([agent("0.1.13", [account("xai-oauth", true)])])).toBeUndefined();
    expect(podcastGrokInstance([agent("0.2.0", [account("xai-oauth", false)])])).toBeUndefined();
    // An xAI API key in the agent is not the sign-in; keys go through Cloud engines.
    expect(podcastGrokInstance([agent("0.2.0", [account("xai", true)])])).toBeUndefined();

    const preference = { podcastNarrationEngine: "grok" } as const;
    const grok = resolvePodcastNarrator(preference, environmentId, phonon, phonon);
    expect(grok).toEqual({ kind: "grok", engineId: phonon });
    expect(podcastNarratorIssue(grok, "en", inventory, access)).toBeNull();
    expect(podcastNarratorIssue(grok, "fr", inventory, access)).toBe("language");
    expect(podcastSpeechProvider(grok)).toBe("grok");
    const missing = resolvePodcastNarrator(preference, environmentId, phonon, undefined);
    expect(podcastNarratorIssue(missing, "en", inventory, access)).toBe("grok-unavailable");
  });
});
