import { expect, it } from "vite-plus/test";
import {
  captureElapsed,
  segmentDirection,
  transcriptParagraphs,
  unnamedSpeaker,
} from "./recordingPresentation";

it("resolves each caption from its strong script and uses language for neutral captions", () => {
  expect(segmentDirection("שלום עולם", "en")).toBe("rtl");
  expect(segmentDirection("مرحبا بالعالم", "auto")).toBe("rtl");
  expect(segmentDirection("An English quote", "he")).toBe("ltr");
  expect(segmentDirection("2026", "ar-EG")).toBe("rtl");
  expect(segmentDirection("אבג abcde", "en", "rtl")).toBe("rtl");
  expect(segmentDirection("שלום", "he", undefined, "ltr")).toBe("ltr");
});

it("groups connected cues by speaker, silence and direction while retaining source indexes", () => {
  const result = transcriptParagraphs(
    [
      { text: "ANA BELL: The Creative", start: 0, end: 2 },
      { text: "Commons license.", start: 2, end: 4 },
      { text: "שלום לכולם", start: 4, end: 7 },
      { text: "תודה", start: 9, end: 11 },
    ],
    ["ltr", "ltr", "rtl", "rtl"],
    false,
  );
  expect(result.rows).toEqual([0, 0, 1, 2]);
  expect(result.paragraphs[0]).toMatchObject({
    speaker: "ANA BELL",
    text: "The Creative Commons license.",
  });
});

it("marks identified speakers in timed lines only where they change", () => {
  const cues = [
    { text: "Good morning.", start: 0, end: 2, speaker: "Dana" },
    { text: "Shall we start?", start: 2, end: 4, speaker: "Dana" },
    { text: "Yes.", start: 4, end: 5, speaker: "Speaker 2" },
  ];
  const { paragraphs } = transcriptParagraphs(cues, ["ltr", "ltr", "ltr"], true);
  expect(paragraphs.map(({ speaker }) => speaker)).toEqual(["Dana", undefined, "Speaker 2"]);
  expect([unnamedSpeaker("Speaker 2"), unnamedSpeaker("Dana")]).toEqual([2, undefined]);
});

it("excludes time spent paused from the microphone timer", () => {
  const clock = { started: 100, elapsed: 0 };
  const paused = captureElapsed(clock, 2_100);
  expect(captureElapsed({ started: undefined, elapsed: paused }, 16_000)).toBe(2_000);
  expect(captureElapsed({ started: 16_000, elapsed: paused }, 17_000)).toBe(3_000);
});
