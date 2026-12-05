import { EnvironmentId, ProviderInstanceId, type CloudDictationChoice } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";
import { podcastNarratorIssue, resolvePodcastNarrator } from "./podcastNarrator";

const environmentId = EnvironmentId.make("podcast-test");
const phonon = ProviderInstanceId.make("scient");
const selection = { environmentId, provider: "openai", engineId: "speech" } as const;
const cloud = {
  podcastNarrationEngine: "cloud",
  podcastSpeechModel: "q8",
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
  it("uses a local fallback in Automatic and preserves explicit choices", () => {
    expect(resolvePodcastNarrator({ podcastSpeechModel: "q4" }, environmentId, phonon)).toEqual({
      kind: "phonon",
      engineId: phonon,
      fallback: "q4",
    });
    expect(resolvePodcastNarrator({ podcastSpeechModel: "q4" }, environmentId, undefined)).toEqual({
      kind: "kokoro",
      model: "q4",
    });
    expect(
      resolvePodcastNarrator(
        { podcastNarrationEngine: "phonon", podcastSpeechModel: "q8" },
        environmentId,
        undefined,
      ),
    ).toEqual({ kind: "phonon-unavailable" });
    expect(
      resolvePodcastNarrator(
        { podcastNarrationEngine: "local", podcastSpeechModel: "fp32" },
        environmentId,
        phonon,
      ),
    ).toEqual({ kind: "kokoro", model: "fp32" });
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

  it("preserves an unsupported ChatGPT subscription selection instead of using local narration", () => {
    const narrator = resolvePodcastNarrator(
      { podcastNarrationEngine: "chatgpt", podcastSpeechModel: "q8" },
      environmentId,
      phonon,
    );
    expect(podcastNarratorIssue(narrator, "en", inventory, access)).toBe("chatgpt-unsupported");
  });

  it("checks language support and access before using a narrator", () => {
    const local = resolvePodcastNarrator({ podcastSpeechModel: "q8" }, environmentId, phonon);
    expect(podcastNarratorIssue(local, "fr", inventory, access)).toBe("language");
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
});
