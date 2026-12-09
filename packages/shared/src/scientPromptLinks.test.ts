import { describe, expect, it } from "vite-plus/test";
import { parseThreadLinkPrompt } from "./promptLinksCopy.ts";
import { buildScientNewThreadLink, scientPromptLinkAppPath } from "./scientPromptLinks.ts";

describe("Scient prompt-link producer and consumer", () => {
  it("builds an app link that carries the draft and model context without a hosted authority", () => {
    const prompt = "Review β results & methods\nDo not send yet";
    const link = buildScientNewThreadLink({
      prompt,
      repository: {
        host: "github.com",
        path: "ScientFactory/scient-desktop",
        url: "https://github.com/ScientFactory/scient-desktop",
      },
      provider: "scient",
      model: "research",
    });
    const path = scientPromptLinkAppPath(link);
    expect(path).not.toBeNull();
    expect(Object.fromEntries(new URL(path!, "https://app.invalid").searchParams)).toEqual({
      prompt,
      repo: "ScientFactory/scient-desktop",
      provider: "scient",
      model: "research",
    });
  });

  it("accepts only registered Scient app schemes or an explicitly owned web origin", () => {
    expect(scientPromptLinkAppPath("scient-next-dev://threads/env/thread?prompt=hi")).toBe(
      "/env/thread?prompt=hi",
    );
    for (const link of [
      "t3code://new?prompt=hi",
      "scient-unregistered://new?prompt=hi",
      "https://app.t3.codes/new?prompt=hi",
      "https://scient.example/new?prompt=hi",
    ])
      expect(scientPromptLinkAppPath(link)).toBeNull();
    expect(
      scientPromptLinkAppPath("https://scient.example/new?prompt=hi", "https://scient.example"),
    ).toBe("/new?prompt=hi");
    expect(
      scientPromptLinkAppPath("https://elsewhere.example/new?prompt=hi", "https://scient.example"),
    ).toBeNull();
  });

  it("keeps hidden-character refusal and prompt-only review errors branded Scient", () => {
    expect(parseThreadLinkPrompt("?prompt=%E2%80%8B")).toEqual({
      ok: false,
      error:
        "This prompt had only hidden characters, so it may be malicious. Scient did not open it.",
    });
    expect(parseThreadLinkPrompt("?prompt=a%E2%80%8Bb")).toEqual({
      ok: true,
      value: { text: "ab", hiddenCharacters: 1 },
    });
  });
});
