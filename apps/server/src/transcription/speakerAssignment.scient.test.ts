import { describe, expect, it } from "vite-plus/test";
import {
  assignSpeakers,
  hasSpeakers,
  renameSpeaker,
  type SpeakerTurn,
} from "./speakerAssignment.ts";
import { chooseSpeakerEngine } from "./diarize.ts";

type Line = {
  id: string;
  start: number;
  end: number;
  speaker: string | null;
  needsReview?: boolean;
};
const line = (id: string, start: number, end: number): Line => ({ id, start, end, speaker: null });
const turn = (speaker: number, start: number, end: number): SpeakerTurn => ({
  speaker,
  start,
  end,
});

describe("assignSpeakers", () => {
  it("gives each line the voice that covers most of it, numbered by first appearance", () => {
    const result = assignSpeakers(
      [line("a", 0, 4), line("b", 4, 7), line("c", 7, 9)],
      // The diarizer's ids are arbitrary: voice 7 speaks first, so it is Speaker 1.
      [turn(7, 0, 4.2), turn(3, 4.2, 7), turn(7, 7, 9), turn(3, 8.8, 9)],
    );
    expect(result.map(({ speaker }) => speaker)).toEqual(["Speaker 1", "Speaker 2", "Speaker 1"]);
  });

  it("uses the nearest voice within 1.5 s for a line no turn covers", () => {
    const result = assignSpeakers(
      [line("a", 0, 2), line("b", 3, 4), line("c", 10, 11)],
      [turn(1, 0, 2), turn(2, 4.8, 6)],
    );
    // "b" is 1 s from voice 1 and 0.8 s from voice 2; "c" is 4 s from both, so it keeps "b"'s.
    expect(result.map(({ speaker }) => speaker)).toEqual(["Speaker 1", "Speaker 2", "Speaker 2"]);
  });

  it("leaves a line before any voice unlabelled rather than guessing", () => {
    const result = assignSpeakers([line("a", 0, 1), line("b", 5, 6)], [turn(1, 5, 6)]);
    expect(result.map(({ speaker }) => speaker)).toEqual([null, "Speaker 1"]);
  });

  it("flags a long line two voices share instead of splitting it", () => {
    const result = assignSpeakers(
      [line("long", 0, 10), line("short", 10, 13), line("one-sided", 13, 23)],
      [turn(1, 0, 5), turn(2, 5, 13), turn(1, 13, 20), turn(2, 20, 23)],
    );
    expect(result.map(({ needsReview }) => needsReview)).toEqual([true, undefined, undefined]);
    // Voice 2 covers 3 of "one-sided"'s 10 s: under the 35% share, so it is not flagged.
    expect(result[2]!.speaker).toBe("Speaker 1");
  });

  it("does not flag a short line two voices share", () => {
    const result = assignSpeakers([line("a", 0, 4)], [turn(1, 0, 2), turn(2, 2, 4)]);
    expect(result[0]!.needsReview).toBeUndefined();
  });

  it("returns the lines unchanged when nothing was heard", () => {
    const lines = [line("a", 0, 1)];
    expect(assignSpeakers(lines, [])).toEqual(lines);
  });
});

describe("renameSpeaker", () => {
  const lines = [
    { id: "a", speaker: "Speaker 1" },
    { id: "b", speaker: "Speaker 2" },
    { id: "c", speaker: "Speaker 1" },
  ];

  it("renames every line of that speaker", () => {
    expect(renameSpeaker(lines, "Speaker 1", " Dana ").map(({ speaker }) => speaker)).toEqual([
      "Dana",
      "Speaker 2",
      "Dana",
    ]);
  });

  it("merges into a speaker who already has that name", () => {
    expect(renameSpeaker(lines, "Speaker 2", "Speaker 1").map(({ speaker }) => speaker)).toEqual([
      "Speaker 1",
      "Speaker 1",
      "Speaker 1",
    ]);
  });

  it("keeps the lines for an empty name", () => {
    expect(renameSpeaker(lines, "Speaker 1", "  ")).toEqual(lines);
  });
});

it("hasSpeakers ignores blank labels", () => {
  expect(hasSpeakers([{ speaker: null }, { speaker: " " }])).toBe(false);
  expect(hasSpeakers([{ speaker: null }, { speaker: "Speaker 1" }])).toBe(true);
});

describe("chooseSpeakerEngine", () => {
  const both = ["nemotron", "pyannote"] as const;
  it("prefers Nemotron unless more than its voices are expected", () => {
    expect(chooseSpeakerEngine(undefined, both, undefined, 8)).toBe("nemotron");
    expect(chooseSpeakerEngine("auto", both, 8, 8)).toBe("nemotron");
    expect(chooseSpeakerEngine("auto", both, 9, 8)).toBe("pyannote");
  });
  it("uses the other engine automatically when one cannot run here", () => {
    expect(chooseSpeakerEngine("auto", ["pyannote"], undefined, 8)).toBe("pyannote");
    expect(chooseSpeakerEngine("auto", [], undefined, 8)).toBeUndefined();
  });
  it("keeps an explicit choice, and runs nothing when it is unavailable", () => {
    expect(chooseSpeakerEngine("pyannote", both, 2, 8)).toBe("pyannote");
    expect(chooseSpeakerEngine("pyannote", ["nemotron"], 2, 8)).toBeUndefined();
  });
});
