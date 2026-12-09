import { describe, expect, it } from "vite-plus/test";

import { buildVoiceDraftReplacement } from "./voiceComposerInsert.ts";

describe("buildVoiceDraftReplacement", () => {
  it("preserves intentional trailing whitespace in the draft", () => {
    expect(buildVoiceDraftReplacement("Existing draft\n", "more").replacement).toBe(
      "Existing draft\nmore",
    );
  });

  it("preserves transcript paragraphs and leaves an empty transcript unchanged", () => {
    expect(buildVoiceDraftReplacement("שלום", "עולם\n\nNext paragraph").replacement).toBe(
      "שלום עולם\n\nNext paragraph",
    );
    expect(buildVoiceDraftReplacement("Keep me\n\n", "  ").replacement).toBe("Keep me\n\n");
  });

  it("uses the draft current at transcription completion", () => {
    expect(buildVoiceDraftReplacement("Edited while recording", "dictated text")).toEqual({
      rangeStart: 0,
      rangeEnd: 22,
      replacement: "Edited while recording dictated text",
    });
  });
});
